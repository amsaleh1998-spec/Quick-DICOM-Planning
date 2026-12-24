// The panoramic image computed in workers (src/panoWorker.ts). Where the page is cross-origin
// isolated (the installed app), one copy of the volume in shared memory is read by up to 4 workers,
// each a share of the columns; elsewhere one worker gets a copy. Very large volumes (over 256 MB)
// keep being sampled on the main thread, as before, rather than doubling their memory.

import type { CropSpec } from './render';
import type { Volume } from './volume';
import type { PanoMsg } from './panoWorker';

/** One image: its columns' geometry, computed on the main thread (cheap). */
export interface PanoJob {
  w: number;
  h: number;
  /** per column: valid (1/0), top point (3), slab direction (3) */
  cols: Float32Array;
  dp: [number, number, number];
  crop: CropSpec | null;
  thickness: number;
  samples: number;
  bg: number;
}

/** All the copies together (the open CBCT and its follow-ups: quick to switch). */
const MAX_COPIES = 640 * 1024 * 1024;

/** The workers' copy only up to this size (bytes); larger volumes stay on the main thread. */
const MAX_COPY = 256 * 1024 * 1024;

type Pending = { resolve: (a: Float32Array) => void; reject: (e: Error) => void };

export class PanoSampler {
  private workers: Worker[] = [];
  /** the volumes the workers have (last used last) and their size */
  private sent = new Map<number, number>();
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private broken = false;

  /** Workers can sample this volume (else: sample on the main thread). */
  usable(vol: Volume): boolean {
    if (this.broken) return false;
    if (!this.workers.length) this.start();
    if (!this.workers.length) return false;
    return vol.data.byteLength <= MAX_COPY;
  }

  private start() {
    const n = shareable() ? Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1)) : 1;
    for (let i = 0; i < n; i++) {
      try {
        const w = new Worker(new URL('./panoWorker.ts', import.meta.url), { type: 'module' });
        w.onmessage = (e: MessageEvent<{ id: number; out?: Float32Array; error?: string }>) => {
          const p = this.pending.get(e.data.id);
          if (!p) return;
          this.pending.delete(e.data.id);
          if (e.data.out) p.resolve(e.data.out);
          else p.reject(new Error(e.data.error ?? 'panoramic worker failed'));
        };
        w.onerror = (e) => {
          // (e.g. the worker script could not load): sample on the main thread from now on
          e.preventDefault();
          this.broken = true;
          for (const p of this.pending.values()) p.reject(new Error(e.message || 'panoramic worker failed'));
          this.pending.clear();
        };
        this.workers.push(w);
      } catch {
        break; // no workers here (e.g. opened from file://)
      }
    }
  }

  /** Hand the volume to the workers (once, while there is room for it). */
  private sendVolume(vol: Volume) {
    const had = this.sent.get(vol.id);
    this.sent.delete(vol.id);
    this.sent.set(vol.id, vol.data.byteLength);
    if (had !== undefined) return;
    let total = 0;
    for (const b of this.sent.values()) total += b;
    for (const [id, b] of this.sent) {
      if (total <= MAX_COPIES || id === vol.id) break;
      total -= b;
      this.sent.delete(id);
      for (const w of this.workers) w.postMessage({ type: 'drop', id } satisfies PanoMsg);
    }
    const base = { type: 'volume' as const, id: vol.id, dims: [vol.nx, vol.ny, vol.nz] as [number, number, number], spacing: [...vol.spacing] as [number, number, number] };
    if (shareable()) {
      // one copy in shared memory, read by every worker (the volume's own array stays as it is:
      // some browser APIs, e.g. Blob, refuse shared memory)
      const shared = new Int16Array(new SharedArrayBuffer(vol.data.byteLength));
      shared.set(vol.data);
      for (const w of this.workers) w.postMessage({ ...base, data: shared } satisfies PanoMsg);
    } else {
      const copy = vol.data.slice();
      this.workers[0].postMessage({ ...base, data: copy } satisfies PanoMsg, [copy.buffer]);
    }
  }

  /** The image's values (row by row, w × h). */
  async sample(vol: Volume, job: PanoJob): Promise<Float32Array> {
    this.sendVolume(vol);
    const n = this.workers.length;
    const parts: { i0: number; i1: number; p: Promise<Float32Array> }[] = [];
    for (let k = 0; k < n; k++) {
      const i0 = Math.floor((job.w * k) / n), i1 = Math.floor((job.w * (k + 1)) / n);
      if (i1 <= i0) continue;
      const id = this.nextId++;
      const p = new Promise<Float32Array>((resolve, reject) => this.pending.set(id, { resolve, reject }));
      const msg: PanoMsg = { type: 'job', id, volId: vol.id, i0, i1, h: job.h, cols: job.cols, dp: job.dp, crop: job.crop, thickness: job.thickness, samples: job.samples, bg: job.bg };
      this.workers[k].postMessage(msg);
      parts.push({ i0, i1, p });
    }
    const out = new Float32Array(job.w * job.h);
    for (const { i0, i1, p } of parts) {
      const part = await p;
      const cw = i1 - i0;
      for (let j = 0; j < job.h; j++) out.set(part.subarray(j * cw, (j + 1) * cw), j * job.w + i0);
    }
    return out;
  }
}

/** Shared memory between the page and its workers (only on a cross-origin isolated page). */
function shareable(): boolean {
  return typeof SharedArrayBuffer !== 'undefined' && (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated === true;
}

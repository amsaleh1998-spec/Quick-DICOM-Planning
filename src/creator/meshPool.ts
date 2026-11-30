// Runs the creator's mesh jobs in a few workers (src/creator/meshWorker.ts): one file per worker
// at a time, the others wait their turn, so many large STL files keep the page responsive.

import type { MeshJob, MeshResult } from './meshWorker';

type Pending = {
  job: MeshJob;
  onProgress: (f: number, stage: string) => void;
  resolve: (r: MeshResult) => void;
  reject: (e: Error) => void;
  /** the worker it runs in */
  w?: Worker;
};

const SIZE = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
const idle: Worker[] = [];
let made = 0;
const queue: Pending[] = [];
const running = new Map<number, Pending>();
let nextId = 1;

function worker(): Worker | null {
  const w = idle.pop();
  if (w) return w;
  if (made >= SIZE) return null;
  made++;
  const nw = new Worker(new URL('./meshWorker.ts', import.meta.url), { type: 'module' });
  nw.onmessage = (e: MessageEvent<{ id: number; progress?: number; stage?: string; error?: string } & Partial<MeshResult>>) => {
    const p = running.get(e.data.id);
    if (!p) return;
    if (e.data.progress !== undefined) return p.onProgress(e.data.progress, e.data.stage ?? '');
    running.delete(e.data.id);
    idle.push(nw);
    if (e.data.error) p.reject(new Error(e.data.error));
    else p.resolve(e.data as MeshResult);
    pump();
  };
  nw.onerror = (e) => {
    // a worker that failed: its jobs fail, it is replaced
    e.preventDefault();
    made--;
    for (const [id, p] of running)
      if (p.w === nw) {
        running.delete(id);
        p.reject(new Error(e.message || 'The mesh could not be processed.'));
      }
    pump();
  };
  return nw;
}

function pump() {
  while (queue.length) {
    const w = worker();
    if (!w) return;
    const p = queue.shift()!;
    p.w = w;
    running.set(p.job.id, p);
    w.postMessage(p.job, [p.job.buf]);
  }
}

/** Read and reduce one STL file in a worker. */
export function processStl(buf: ArrayBuffer, kind: MeshJob['kind'], L: number | null, onProgress: (f: number, stage: string) => void = () => {}): Promise<MeshResult> {
  return new Promise((resolve, reject) => {
    queue.push({ job: { id: nextId++, buf, kind, L }, onProgress, resolve, reject });
    pump();
  });
}

/** Jobs waiting or running. */
export const meshJobs = () => queue.length + running.size;

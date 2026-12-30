// The demo volume: a synthetic CBCT-like phantom so the app can be tried without data – a mandible
// (missing lower-left first molar, mandibular canals) and a maxilla with a palate whose teeth touch
// the lower teeth in occlusion, on a slightly tilted occlusal plane.
//
// It takes seconds to compute, so it is made in background workers, each a slab of slices, with
// progress (src/phantomWorker.ts); without workers on the main thread in chunks. Every voxel is the
// same whichever way it is made: the noise generator is wound forward to a slab's first voxel.

import { Volume, VolumeInfo } from './volume';

export const PHANTOM = { nx: 300, ny: 270, nz: 262, sp: 0.35 };

const INFO: VolumeInfo = {
  source: 'Demo phantom',
  patientName: 'Demo^Phantom',
  seriesDescription: 'Synthetic mandible',
  modality: 'CT',
};

/** The phantom's lower crest height (mm, along the tilted occlusal plane) and its tilt: z' = z − TILT (y − 40). */
export const PHANTOM_CREST = 38;
export const PHANTOM_TILT = 0.08;

/** A tooth of the phantom's lower arch: centre and width along the arch, side (−1 right, +1 left), type (0 central incisor … 6 second molar). */
export interface PhantomTooth {
  s: number;
  w: number;
  side: -1 | 1;
  type: number;
}

/**
 * The dental arch (a parabola in the axial plane, mm: x = x0 + t, y = yFront + k t²) sampled along
 * its length, and the lower teeth along it (the lower left first molar is missing).
 */
export function phantomArch() {
  const { nx, sp } = PHANTOM;
  const x0 = (nx * sp) / 2;
  const yFront = 20;
  const k = 0.064;
  const arch: { x: number; y: number; s: number }[] = [];
  let s = 0;
  for (let t = -31; t <= 31.0001; t += 0.25) {
    const p = { x: x0 + t, y: yFront + k * t * t, s: 0 };
    if (arch.length) {
      const q = arch[arch.length - 1];
      s += Math.hypot(p.x - q.x, p.y - q.y);
    }
    p.s = s;
    arch.push(p);
  }
  const archLen = s;
  const sMid = archLen / 2;
  // Teeth along the arch (centre position, mesio-distal width).
  const widths = [8.5, 6.5, 7.5, 7, 7, 10.5, 10];
  const teeth: PhantomTooth[] = [];
  for (const side of [-1, 1] as const) {
    let acc = 0;
    widths.forEach((w, idx) => {
      const c = acc + w / 2;
      acc += w + 0.4;
      // Missing lower-left first molar (patient left = +x).
      if (side === 1 && idx === 5) return;
      teeth.push({ s: sMid + side * c, w, side, type: idx });
    });
  }
  // where the missing tooth was (for the demo's implant)
  const gap = { s: sMid + widths.slice(0, 5).reduce((a, w) => a + w + 0.4, 0) + 10.5 / 2, w: 10.5 };
  return { x0, yFront, k, arch, archLen, sMid, teeth, gap, widths, archEndY: yFront + k * 31 * 31 };
}

/** The arch and the teeth along it: per axial pixel, the distance to the arch and the position on it. */
function layout() {
  const { nx, ny, sp } = PHANTOM;
  const { x0, yFront, k, arch, archLen, sMid, teeth, gap, archEndY } = phantomArch();

  // Per axial pixel: signed distance to the arch (+ = buccal/outside) and arch position.
  const dist = new Float32Array(nx * ny);
  const pos = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const x = i * sp;
      const y = j * sp;
      let best = 1e9;
      let bi = 0;
      for (let a = 0; a < arch.length; a += 2) {
        const dx = x - arch[a].x;
        const dy = y - arch[a].y;
        const d2 = dx * dx + dy * dy;
        if (d2 < best) {
          best = d2;
          bi = a;
        }
      }
      // refine
      for (let a = Math.max(0, bi - 2); a <= Math.min(arch.length - 1, bi + 2); a++) {
        const dx = x - arch[a].x;
        const dy = y - arch[a].y;
        const d2 = dx * dx + dy * dy;
        if (d2 < best) {
          best = d2;
          bi = a;
        }
      }
      const inside = y > yFront + k * (x - x0) * (x - x0);
      dist[j * nx + i] = Math.sqrt(best) * (inside ? -1 : 1);
      pos[j * nx + i] = arch[bi].s;
    }
  }
  // the upper teeth: all of them (the lower ones and the upper left first molar)
  const upper = [...teeth, gap];
  return { dist, pos, teeth, upper, archLen, sMid, archEndY };
}

/**
 * The voxels of slices z0 … z1 - 1 (`onSlices(n)`: n more slices done). The same values as made in
 * one go: the noise is wound forward to the first voxel of z0.
 */
export function phantomSlices(z0: number, z1: number, onSlices?: (n: number) => void): Int16Array {
  const { nx, ny, sp } = PHANTOM;
  const { dist, pos, teeth, upper, archLen, sMid, archEndY } = layout();
  const data = new Int16Array(nx * ny * (z1 - z0));

  let seed = 12345;
  const rnd = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return ((seed >>> 0) / 4294967296) * 2 - 1;
  };
  // one noise value per voxel before this slab
  for (let n = z0 * nx * ny; n > 0; n--) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
  }

  const crest = PHANTOM_CREST;
  // maxilla: crest of the upper alveolar process; upper crowns reach down to the lower ones
  const uCrest = crest + 18;
  for (let kz = z0; kz < z1; kz++) {
    for (let j = 0; j < ny; j++) {
      const y = j * sp;
      // Tilted occlusal plane (~4.5°) so re-orientation can be practised.
      const z = kz * sp - PHANTOM_TILT * (y - 40);
      const row = (kz - z0) * nx * ny + j * nx;
      // (the teeth only at these heights: tested once per row rather than per tooth)
      const lowerTeeth = z > crest - 13 && z < crest + 9;
      const upperTeeth = z > uCrest - 9 && z < uCrest + 13;
      for (let i = 0; i < nx; i++) {
        const d = dist[j * nx + i];
        const sa = pos[j * nx + i];
        let v = -1000;
        const endFade = sa < 1.5 || sa > archLen - 1.5;
        if (!endFade && Math.abs(d) < 14 && z > 4 && z < uCrest + 30) v = 40; // soft tissue
        if (d < 0 && y < archEndY && z > uCrest + 6 && z < uCrest + 20) v = 40; // tongue / palate soft tissue
        if (!endFade) {
          // Mandibular body: rounded box in (d, z).
          const hw = 5.5 - Math.max(0, z - 30) * 0.12;
          const bz0 = 12;
          const nd = Math.abs(d) / Math.max(1, hw);
          const nzc = (z - (bz0 + crest) / 2) / ((crest - bz0) / 2);
          const r = Math.pow(Math.pow(nd, 4) + Math.pow(Math.abs(nzc), 4), 0.25);
          if (r < 1) {
            const shell = (1 - r) * Math.min(hw, (crest - bz0) / 2);
            v = shell < 1.3 ? 1800 : 750;
            // Mandibular canal in the posterior region.
            const off = Math.abs(sa - sMid);
            if (off > 14) {
              const cz = 21 + (off - 14) * 0.08;
              if (Math.hypot(d + 0.5, z - cz) < 1.4) v = 120;
            }
          }
          // Teeth
          if (lowerTeeth)
            for (let t = 0; t < teeth.length; t++) {
              const ds = sa - teeth[t].s;
              const rw = teeth[t].w / 2;
              if (Math.abs(ds) > rw) continue;
              const rr = Math.hypot(ds / rw, d / 4.2);
              if (z >= crest) {
                // crown
                const bulge = 1 - Math.pow((z - crest - 3) / 6.5, 2) * 0.35;
                if (rr < 0.95 * bulge) v = rr > 0.95 * bulge - 0.28 ? 2900 : 2100;
                if (rr < 0.25 && z < crest + 4) v = 350;
              } else {
                // root, tapering into bone
                const taper = 0.75 - (crest - z) * 0.035;
                if (rr < taper) v = rr < 0.18 ? 350 : 2050;
                else if (rr < taper + 0.08) v = 200; // PDL space
              }
            }
        }
        if (!endFade && z > uCrest - 10) {
          // Maxillary alveolar process (upper arch ~1 mm more buccal), widening upwards.
          const ud = d - 1;
          const uhw = 5.5 + Math.max(0, z - uCrest - 6) * 0.18;
          const uz1 = uCrest + 24;
          const nd = Math.abs(ud) / uhw;
          const nzc = (z - (uCrest + uz1) / 2) / ((uz1 - uCrest) / 2);
          const r = Math.pow(Math.pow(nd, 4) + Math.pow(Math.abs(nzc), 4), 0.25);
          if (r < 1) {
            const shell = (1 - r) * Math.min(uhw, (uz1 - uCrest) / 2);
            v = shell < 1.2 ? 1700 : 700;
          }
          // Upper teeth (all present), crowns pointing down onto the lower teeth.
          if (upperTeeth)
            for (let t = 0; t < upper.length; t++) {
              const tc = upper[t];
              const ds = sa - tc.s;
              const rw = tc.w / 2;
              if (Math.abs(ds) > rw) continue;
              const rr = Math.hypot(ds / rw, ud / 4.4);
              if (z <= uCrest) {
                const bulge = 1 - Math.pow((uCrest - z - 3) / 6.5, 2) * 0.35;
                if (rr < 0.95 * bulge) v = rr > 0.95 * bulge - 0.28 ? 2900 : 2100;
                if (rr < 0.25 && z > uCrest - 4) v = 350;
              } else {
                const taper = 0.75 - (z - uCrest) * 0.035;
                if (rr < taper) v = rr < 0.18 ? 350 : 2050;
                else if (rr < taper + 0.08) v = 200;
              }
            }
        }
        // Hard palate between the arms of the upper arch.
        if (d < -4 && y < archEndY && z > uCrest + 14 && z < uCrest + 18) v = Math.abs(z - uCrest - 16) > 1.1 ? 1600 : 650;
        data[row + i] = v + Math.round(rnd() * 45);
      }
    }
    onSlices?.(1);
  }
  return data;
}

/** The demo volume, made here in one go (blocks for seconds – loadPhantom makes it in workers). */
export function createPhantom(): Volume {
  const { nx, ny, nz, sp } = PHANTOM;
  return new Volume([nx, ny, nz], [sp, sp, sp], phantomSlices(0, nz), { ...INFO });
}

/**
 * The demo volume, made in background workers – up to 4, each a slab of slices – so the page stays
 * responsive; `onProgress` gets 0 … 1. Without workers: here, in chunks between which the page can
 * show the progress.
 */
export async function loadPhantom(onProgress?: (f: number) => void): Promise<Volume> {
  const { nx, ny, nz, sp } = PHANTOM;
  const data = new Int16Array(nx * ny * nz);
  let done = 0;
  const step = (n: number) => {
    done += n;
    onProgress?.(done / nz);
  };
  const n = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
  const parts: Promise<void>[] = [];
  const workers: Worker[] = [];
  try {
    for (let k = 0; k < n; k++) {
      const a = Math.round((nz * k) / n), b = Math.round((nz * (k + 1)) / n);
      const w = new Worker(new URL('./phantomWorker.ts', import.meta.url), { type: 'module' });
      workers.push(w);
      parts.push(
        new Promise<void>((resolve, reject) => {
          w.onmessage = (e: MessageEvent<{ slices?: number; data?: Int16Array; error?: string }>) => {
            if (e.data.slices) step(e.data.slices);
            if (e.data.data) {
              data.set(e.data.data, a * nx * ny);
              resolve();
            }
            if (e.data.error) reject(new Error(e.data.error));
          };
          w.onerror = (e) => {
            e.preventDefault();
            reject(new Error(e.message || 'demo worker failed'));
          };
          w.postMessage({ z0: a, z1: b });
        }),
      );
    }
    await Promise.all(parts);
  } catch (e) {
    // no workers here (e.g. opened from file://): on the main thread, in chunks
    console.warn('[demo] made on the main thread', e);
    done = 0;
    for (let z = 0; z < nz; z += 16) {
      const z1 = Math.min(nz, z + 16);
      data.set(phantomSlices(z, z1), z * nx * ny);
      step(z1 - z);
      await new Promise((r) => setTimeout(r, 0));
    }
  } finally {
    for (const w of workers) w.terminate();
  }
  return new Volume([nx, ny, nz], [sp, sp, sp], data, { ...INFO });
}

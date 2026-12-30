// Panoramic resampling in a worker: the columns of the developed image, each a line down the
// curve's surface (averaged across the slab), so dragging a curve point or the slab slider does not
// hold up the page. The main thread sends the volume once (shared memory where the page allows it,
// else a copy) and then, per image, the geometry of every column; the samples come back.

import { CropSpec, Voxels, sampleLine } from './render';

export type PanoMsg =
  | { type: 'volume'; id: number; data: Int16Array; dims: [number, number, number]; spacing: [number, number, number] }
  | { type: 'drop'; id: number }
  | {
      type: 'job';
      id: number;
      volId: number;
      /** columns i0 .. i1 - 1 of an image h rows high */
      i0: number;
      i1: number;
      h: number;
      /** per column: valid, p0 (3), slab direction (3) – the column's top point and the normal */
      cols: Float32Array;
      dp: [number, number, number];
      crop: CropSpec | null;
      thickness: number;
      samples: number;
      bg: number;
    };

/** the volumes handed over (the open CBCT and its follow-ups) */
const vols = new Map<number, Voxels>();

self.onmessage = (e: MessageEvent<PanoMsg>) => {
  const m = e.data;
  if (m.type === 'volume') {
    const [nx, ny, nz] = m.dims;
    vols.set(m.id, { data: m.data, nx, ny, nz, spacing: m.spacing });
    return;
  }
  if (m.type === 'drop') return void vols.delete(m.id);
  const vol = vols.get(m.volId);
  if (!vol) {
    postMessage({ id: m.id, error: 'the volume is not here' });
    return;
  }
  const cw = m.i1 - m.i0;
  const out = new Float32Array(cw * m.h);
  const c = m.cols;
  for (let i = 0; i < cw; i++) {
    const k = (m.i0 + i) * 7;
    if (!c[k]) {
      for (let j = 0; j < m.h; j++) out[j * cw + i] = m.bg;
      continue;
    }
    const slab = m.samples > 1 ? { dir: [c[k + 4], c[k + 5], c[k + 6]] as [number, number, number], thickness: m.thickness, samples: m.samples, mode: 'avg' as const } : null;
    sampleLine(vol, out, i, cw, m.h, [c[k + 1], c[k + 2], c[k + 3]], m.dp, m.crop, slab, m.bg);
  }
  postMessage({ id: m.id, out }, [out.buffer]);
};

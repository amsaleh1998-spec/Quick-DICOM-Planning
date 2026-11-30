// The library creator's mesh work off the page: read an STL, weld it, tell its units and axis,
// and reduce it to the library's triangle budget (src/libraryMesh.ts), with progress.

import { readStl } from '../meshio';
import { MAX_TRIS } from '../libraryFormat';
import { decimate, detectAxis, unitsCheck } from '../libraryMesh';

export interface MeshJob {
  id: number;
  buf: ArrayBuffer;
  /** nominal length (implants, from the name) for the units check; null: unknown */
  L: number | null;
  kind: 'implant' | 'abutment';
}

export interface MeshResult {
  id: number;
  pos: Float32Array;
  idx: Uint32Array;
  /** triangles in the file */
  triangles: number;
  /** the file seems to be in other units: the factor to millimetres */
  units: { scale: number; name: string; extent: number } | null;
  /** detected axis (in the file), and whether the file is in the library frame already */
  axis: [number, number, number];
  inFrame: boolean;
}

self.onmessage = (e: MessageEvent<MeshJob>) => {
  const { id, buf, L, kind } = e.data;
  try {
    postMessage({ id, progress: 0.02, stage: 'Reading' });
    const m = readStl(buf);
    if (!m.idx.length) throw new Error('No triangles found in this file.');
    const triangles = m.idx.length / 3;
    // abutments: no nominal length; only the clear cases (metres, micrometres)
    const units = unitsCheck(m.pos, kind === 'implant' ? L : null);
    // reduce in millimetres (the error threshold is in mm²), then back to the file's units
    const s = units?.scale ?? 1;
    const mm = s === 1 ? m.pos : Float32Array.from(m.pos, (v) => v * s);
    postMessage({ id, progress: 0.1, stage: 'Reducing' });
    const r = decimate({ pos: mm, idx: m.idx }, MAX_TRIS, (f) => postMessage({ id, progress: 0.1 + 0.88 * f, stage: 'Reducing' }));
    const pos = s === 1 ? r.pos : Float32Array.from(r.pos, (v) => v / s);
    if (pos.length / 3 > 65535) throw new Error('This mesh could not be reduced enough (it has too many open edges).');
    const { axis, inFrame } = detectAxis(pos);
    const out: MeshResult = { id, pos: pos === m.pos ? pos.slice() : pos, idx: r.idx === m.idx ? r.idx.slice() : r.idx, triangles, units, axis, inFrame };
    postMessage(out, [out.pos.buffer, out.idx.buffer]);
  } catch (err) {
    postMessage({ id, error: (err as Error).message });
  }
};

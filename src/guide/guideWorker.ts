// The guide designer's heavy work, off the page: the passive model (blockout and offset), the
// suggested path of insertion, and building the guide's mesh – with progress.

import type { Vec3 } from '../math';
import { PassiveInput, passiveModel, suggestPath } from './engine/passive';
import { GuideSpec, buildGuide } from './engine/field';
import { Terrain, pathFrame } from './engine/terrain';
import { SeatOffsets, printReady, withSeatOffsets } from './engine/export';
import { CalibrationSeat, calibrationLayout } from './engine/calibration';

export type GuideJob =
  | { id: number; type: 'passive'; input: PassiveInput }
  | { id: number; type: 'suggest'; pos: Float32Array; idx: Uint32Array; start: Vec3; region: Vec3[] | null }
  | { id: number; type: 'build'; spec: GuideSpec; path: Vec3; Hp: Terrain }
  /** the guide for printing: seats widened by their offsets, in the file's coordinates (affine), watertight */
  | { id: number; type: 'export'; spec: GuideSpec; path: Vec3; Hp: Terrain; offsets: SeatOffsets; affine: number[] | null }
  /** a calibration piece for a seat: one seat per offset */
  | { id: number; type: 'calibration'; seat: CalibrationSeat; offsets: number[] };

self.onmessage = async (e: MessageEvent<GuideJob>) => {
  const job = e.data;
  const progress = (f: number, stage: string) => postMessage({ id: job.id, progress: f, stage });
  try {
    if (job.type === 'passive') {
      const pm = passiveModel(job.input, progress);
      const out = { id: job.id, result: { ...pm, H: undefined } };
      postMessage(out, [pm.mesh.pos.buffer, pm.mesh.idx.buffer, pm.undercut.buffer, pm.undercutTris.buffer]);
    } else if (job.type === 'suggest') {
      postMessage({ id: job.id, result: suggestPath(job.pos, job.idx, job.start, job.region) });
    } else if (job.type === 'export') {
      const g = await buildGuide(withSeatOffsets(job.spec, job.offsets), pathFrame(job.path), job.Hp, (f, st) => progress(0.9 * f, st));
      progress(0.92, 'Making it watertight');
      const r = printReady(g.pos, g.idx, job.affine);
      const result = { pos: r.pos, idx: r.idx, check: r.check, components: g.components };
      postMessage({ id: job.id, result }, [r.pos.buffer, r.idx.buffer]);
    } else if (job.type === 'calibration') {
      const L = calibrationLayout(job.seat, job.offsets);
      const g = await buildGuide(L.spec, L.frame, L.Hp, (f, st) => progress(0.9 * f, st));
      progress(0.92, 'Making it watertight');
      const r = printReady(g.pos, g.idx);
      const result = { pos: r.pos, idx: r.idx, check: r.check, components: g.components, size: L.size };
      postMessage({ id: job.id, result }, [r.pos.buffer, r.idx.buffer]);
    } else {
      const g = await buildGuide(job.spec, pathFrame(job.path), job.Hp, progress);
      const result = { pos: g.pos, idx: g.idx, tag: g.tag, components: g.components, volumes: g.volumes };
      postMessage({ id: job.id, result }, [g.pos.buffer, g.idx.buffer, g.tag.buffer]);
    }
  } catch (err) {
    postMessage({ id: job.id, error: (err as Error).message });
  }
};

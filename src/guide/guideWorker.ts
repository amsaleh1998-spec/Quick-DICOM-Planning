// The guide designer's heavy work, off the page: the passive model (blockout and offset), the
// suggested path of insertion, and building the guide's mesh – with progress.

import type { Vec3 } from '../math';
import { PassiveInput, passiveModel, suggestPath } from './engine/passive';
import { GuideSpec, buildGuide } from './engine/field';
import { Terrain, pathFrame } from './engine/terrain';

export type GuideJob =
  | { id: number; type: 'passive'; input: PassiveInput }
  | { id: number; type: 'suggest'; pos: Float32Array; idx: Uint32Array; start: Vec3; region: Vec3[] | null }
  | { id: number; type: 'build'; spec: GuideSpec; path: Vec3; Hp: Terrain };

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
    } else {
      const g = await buildGuide(job.spec, pathFrame(job.path), job.Hp, progress);
      const result = { pos: g.pos, idx: g.idx, tag: g.tag, components: g.components, volumes: g.volumes };
      postMessage({ id: job.id, result }, [g.pos.buffer, g.idx.buffer, g.tag.buffer]);
    }
  } catch (err) {
    postMessage({ id: job.id, error: (err as Error).message });
  }
};

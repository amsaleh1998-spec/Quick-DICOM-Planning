// Made-up follow-ups of the demo volume, to try the timeline without data: the same patient scanned
// again later – the head held differently, the mouth a little open, another grey scale – with a cyst
// in the lower jaw that grew.

import { Affine, applyV, axisAngle, compose, fromRot, invert } from './affine';
import type { Vec3 } from './math';
import { PHANTOM_CREST, PHANTOM_TILT } from './phantom';
import { Volume } from './volume';

const I = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const about = (c: Vec3, R: number[], t: Vec3 = [0, 0, 0]): Affine => compose(fromRot(I, [c[0] + t[0], c[1] + t[1], c[2] + t[2]]), compose(fromRot(R), fromRot(I, [-c[0], -c[1], -c[2]])));

export interface FollowUpSpec {
  /** head: nodding, turning, tilting (degrees) and its shift (mm) */
  nod: number;
  turn: number;
  tilt: number;
  shift: Vec3;
  /** how much further the mouth is open (degrees about the joints) */
  open: number;
  /** radius (mm) of the cyst in the lower jaw (0: none) */
  cyst: number;
  gain: number;
  offset: number;
  noise: number;
  spacing: number;
}

export const DEMO_FOLLOW_UPS: (FollowUpSpec & { text: string })[] = [
  { text: 'Demo: 6 months later', nod: 7, turn: -4, tilt: 2, shift: [3, -4, 2], open: 2.5, cyst: 3.2, gain: 0.85, offset: 70, noise: 60, spacing: 0.4 },
  { text: 'Demo: 1 year later', nod: -5, turn: 5, tilt: -3, shift: [-4, 3, 4], open: 3.5, cyst: 5, gain: 1, offset: 0, noise: 80, spacing: 0.4 },
];

/** Where the cyst is in the demo volume (mm). */
export const DEMO_CYST: Vec3 = [52.5 - 21, 20 + 0.064 * 21 * 21, PHANTOM_CREST - 13];

/** A follow-up of the demo volume, and where each jaw really is (follow-up -> demo volume). */
export function demoFollowUp(base: Volume, f: FollowUpSpec, text = 'Demo follow-up', onSlice?: (f: number) => void): { vol: Volume; upper: Affine; lower: Affine } {
  const rad = Math.PI / 180;
  const E = base.extent, C = base.center;
  const head = compose(about(C, axisAngle([0, 0, 1], f.turn * rad), f.shift), compose(about(C, axisAngle([0, 1, 0], f.tilt * rad)), about(C, axisAngle([1, 0, 0], f.nod * rad))));
  const jaw = about([C[0], E[1], PHANTOM_CREST + 45], axisAngle([1, 0, 0], f.open * rad));
  const upper = invert(head), lower = compose(invert(jaw), upper);
  // the lower teeth end where the two arches touch
  const split = PHANTOM_CREST + 8.4;
  const below = (p: Vec3) => p[2] - PHANTOM_TILT * (p[1] - 40) < split;
  const n = E.map((e) => Math.floor(e / f.spacing) + 1) as Vec3;
  const data = new Int16Array(n[0] * n[1] * n[2]);
  let s = 11;
  const noise = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296 - 0.5) * f.noise;
  const soft = 60;
  let o = 0;
  for (let k = 0; k < n[2]; k++) {
    for (let j = 0; j < n[1]; j++)
      for (let i = 0; i < n[0]; i++, o++) {
        const w: Vec3 = [i * f.spacing, j * f.spacing, k * f.spacing];
        const pl = applyV(lower, w), pu = applyV(upper, w);
        let v: number;
        if (below(pl)) {
          v = base.sample(pl);
          if (f.cyst && Math.hypot(pl[0] - DEMO_CYST[0], pl[1] - DEMO_CYST[1], (pl[2] - DEMO_CYST[2]) * 1.15) < f.cyst) v = Math.min(v, soft);
        } else v = below(pu) ? soft : base.sample(pu);
        data[o] = Math.round(v * f.gain + f.offset + noise());
      }
    onSlice?.((k + 1) / n[2]);
  }
  return { vol: new Volume(n, [f.spacing, f.spacing, f.spacing], data, { ...base.info, meta: undefined, patientAffine: undefined, seriesDescription: text, source: 'Demo follow-up' }), upper, lower };
}

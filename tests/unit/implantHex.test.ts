// A library abutment that leans is seated in its implant's hex: both meshes are drawn in one frame.
import { beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../src/app';
import { ArchCurve } from '../../src/curve';
import { createImplant, platformOf } from '../../src/implant';
import { ImplantIndex, LibAbutment, LibMesh, MeshFrame, abutmentId, implantFrame, meshWorld, setImplantIndex } from '../../src/implantLibrary';
import { Vec3, add, cross, dot, identityFrame, neg, normalize, scale, sub } from '../../src/math';

const rad = (d: number) => (d * Math.PI) / 180;
/** an abutment leaning `tilt`° towards `azimuth`° in its own frame */
const abutment = (name: string, tilt: number, azimuth: number): LibAbutment => ({
  name,
  sizes: null,
  angle: tilt,
  gingiva: 2,
  top: 5,
  axis: { p: [0, 0, 5], d: [Math.sin(rad(tilt)) * Math.cos(rad(azimuth)), Math.sin(rad(tilt)) * Math.sin(rad(azimuth)), Math.cos(rad(tilt))] },
});
const LEANING = [abutment('17 to 0', 17, 0), abutment('17 to 40', 17, 40), abutment('30 to 215', 30, 215)];
const index = {
  format: 'qdp-implant-library',
  brands: [{ name: 'Testco', systems: [{ name: 'Hex HX', file: 'x', sizes: [], abutments: [...LEANING, abutment('straight', 0, 0), abutment('nearly straight', 1, 70)] }] }],
} as unknown as ImplantIndex;

const AXES: Vec3[] = [[0, 0, -1], [0, 0, 1], normalize([0.3, 0.1, -1]), normalize([-0.4, 0.5, 1]), normalize([1, 0.2, 0.1]), normalize([0, 1, 0.05])];
const ROTATIONS = [0, 1, 30, 77, 90, 145, 180, 233, 270, 359];

/** The app's own methods on a plan without its page (its constructor listens to the window). */
function plan(curve: ArchCurve | null = null): App {
  return Object.assign(Object.create(App.prototype), { frame: identityFrame(), O: [0, 0, 0], curve }) as App;
}
const implant = (axis: Vec3) => createImplant([10, 20, 30], axis, 4.5, 10);
const lib = (name: string) => ({ id: abutmentId('Testco', 'Hex HX', name), name });

const close = (a: Vec3, b: Vec3) => a.forEach((v, k) => expect(v).toBeCloseTo(b[k], 9));
function sameFrame(a: MeshFrame, b: MeshFrame) {
  for (const k of ['o', 'e1', 'e2', 'e3'] as const) close(a[k], b[k]);
}
function rightHanded(f: MeshFrame) {
  for (const e of [f.e1, f.e2, f.e3]) expect(dot(e, e)).toBeCloseTo(1, 9);
  expect(dot(f.e1, f.e2)).toBeCloseTo(0, 9);
  close(cross(f.e1, f.e2), f.e3);
}

beforeEach(() => setImplantIndex(index));

describe('implant and library abutment', () => {
  it('share origin, e1, e2 and e3 for a leaning abutment, at every axis and rotation', () => {
    const arch = new ArchCurve([[-25, -10], [-15, 12], [0, 20], [15, 12], [25, -10]]);
    for (const app of [plan(), plan(arch)])
      for (const axis of AXES)
        for (const a of LEANING)
          for (const rotation of ROTATIONS) {
            const imp = implant(axis);
            imp.abutment = { angle: a.angle!, gingivalHeight: 2, rotation, lib: lib(a.name) };
            const f = app.implantMeshFrame(imp);
            sameFrame(f, app.abutmentFrame(imp)!);
            rightHanded(f);
            // only the turn is new: the platform and the axis are the implant's own
            close(f.o, platformOf(imp));
            close(f.e3, neg(imp.axis));
            // hiding the abutment changes nothing
            imp.abutmentHidden = true;
            sameFrame(app.implantMeshFrame(imp), f);
          }
  });

  it('leaves the implant in its own frame without one, with a generic MUA, a straight one, or its library missing', () => {
    const app = plan();
    for (const axis of AXES)
      for (const rotation of ROTATIONS) {
        const imp = implant(axis);
        const own = implantFrame(platformOf(imp), imp.axis);
        rightHanded(own);
        for (const ab of [
          null,
          { angle: 17, gingivalHeight: 2, rotation },
          { angle: 0, gingivalHeight: 2, rotation, lib: lib('straight') },
          { angle: 1, gingivalHeight: 2, rotation, lib: lib('nearly straight') },
          { angle: 17, gingivalHeight: 2, rotation, lib: lib('not in this library') },
        ]) {
          imp.abutment = ab;
          expect(app.hexFollowsAbutment(imp)).toBe(false);
          expect(app.implantMeshFrame(imp)).toEqual(own);
        }
      }
  });

  it('keeps the prosthetic axis: its own tilt, towards the rotation from buccal', () => {
    const app = plan();
    for (const axis of AXES)
      for (const a of LEANING)
        for (const rotation of ROTATIONS) {
          const imp = implant(axis);
          imp.abutment = { angle: a.angle!, gingivalHeight: 2, rotation, lib: lib(a.name) };
          // worked out here from the plan: buccal is -y without a curve, seen along the implant
          const up = neg(imp.axis);
          const buccal: Vec3 = [0, -1, 0];
          const B = normalize(sub(buccal, scale(up, dot(buccal, up))));
          const towards = add(scale(B, Math.cos(rad(rotation))), scale(cross(up, B), Math.sin(rad(rotation))));
          close(app.prostheticAxis(imp), add(scale(up, Math.cos(rad(a.angle!))), scale(towards, Math.sin(rad(a.angle!)))));
        }
  });

  it('places the mesh again when only the turn changes', () => {
    const m = { pos: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, -5]), idx: new Uint32Array([0, 1, 2]) } as LibMesh;
    const app = plan();
    const imp = implant([0, 0, -1]);
    imp.abutment = { angle: 17, gingivalHeight: 2, rotation: 0, lib: lib('17 to 0') };
    const w0 = meshWorld(imp, m, app.implantMeshFrame(imp));
    const first = Float32Array.from(w0);
    expect(meshWorld(imp, m, app.implantMeshFrame(imp))).toBe(w0); // (nothing changed: the same array)
    imp.abutment.rotation = 90;
    const w1 = meshWorld(imp, m, app.implantMeshFrame(imp));
    expect(w1).not.toBe(w0);
    expect(Math.hypot(w1[0] - first[0], w1[1] - first[1], w1[2] - first[2])).toBeCloseTo(Math.SQRT2, 5); // a quarter turn at 1 mm
    for (let k = 6; k < 9; k++) expect(w1[k]).toBeCloseTo(first[k], 5); // the apex, on the axis, stays
  });
});

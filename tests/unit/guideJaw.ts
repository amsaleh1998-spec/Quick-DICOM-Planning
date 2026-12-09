// The demo lower jaw (src/demoJaw.ts) as the guide tests' model: its passive model along the
// occlusal direction (path −z), and a tube over the edentulous space where the first molar was.
import { Vec3, normalize } from '../../src/math';
import { archAt, archProject } from '../../src/guide/engine/arch';
import { demoLowerJaw, DemoJaw } from '../../src/demoJaw';
import { passiveModel } from '../../src/guide/engine/passive';
import { DesignInput, HousingInput, suggestContacts, archOf, housingUV } from '../../src/guide/engine/design';
import { suggestMargin } from '../../src/guide/engine/margin';
import { teethOf } from '../../src/guide/engine/design';
import { NONE, PathFrame, Terrain, fromFrame, terrainAt, toFrame } from '../../src/guide/engine/terrain';
import type { BoreSpec, GuideMesh } from '../../src/guide/engine/field';

export interface JawScene {
  jaw: DemoJaw;
  fr: PathFrame;
  H: Terrain;
  Hp: Terrain;
  /** the tube over the gap */
  tube: HousingInput;
}

let cache: Promise<JawScene> | null = null;

/** The scene (made once per test file). */
export function jawScene(): Promise<JawScene> {
  cache ??= (async () => {
    const jaw = await demoLowerJaw();
    const pm = passiveModel({ pos: jaw.pos, idx: jaw.idx, path: [0, 0, -1], offset: 0.1, h: 0.2, region: null });
    // a tube 5 mm high, Ø5 outside, a Ø4 seat, its bottom 5 mm over the crest of the gap
    const c = jaw.gap.center;
    const tube: HousingInput = { a: [c[0], c[1], c[2] + 5], d: [0, 0, 1], h: 5, r: 2.5, inner: 2, key: 'sleeve:test' };
    return { jaw, fr: pm.frame, H: pm.H, Hp: pm.Hp, tube };
  })();
  return cache;
}

/** A design on the scene: the defaults the designer starts with. */
export function jawDesign(s: JawScene, kind: 'frame' | 'shell', over: Partial<DesignInput> = {}): DesignInput {
  const sites = (over.housings ?? [s.tube]).map((t) => housingUV(s.fr, t));
  const arch = archOf(s.Hp, null);
  const teeth = kind === 'frame' ? suggestContacts(s.Hp, arch, sites).map(([u, v]) => ({ u, v, depth: 3 })) : [];
  const margin = kind === 'shell' && arch ? suggestMargin(arch, s.Hp, teethOf(s.Hp), { below: 4, teeth: 2, sites }) ?? [] : [];
  return {
    kind,
    h: 0.2,
    fr: s.fr,
    Hp: s.Hp,
    arch: null,
    housings: [s.tube],
    wall: 1.2,
    teeth,
    paint: [],
    contactThickness: 2,
    bar: { width: 4, height: 2.5 },
    crossBars: [],
    margin,
    thickness: 2,
    windows: [],
    strokes: [],
    ...over,
  };
}

export const tubeTop = (t: HousingInput): Vec3 => [t.a[0] + t.d[0] * t.h, t.a[1] + t.d[1] * t.h, t.a[2] + t.d[2] * t.h];

/** An anchor pin's tube on the buccal side, mesial of the gap (a custom bore Ø 2.2), tilted 30° buccally. */
export function pinTube(s: JawScene): HousingInput {
  const arch = archOf(s.Hp, null)!;
  const [gu, gv] = housingUV(s.fr, s.tube);
  const g = archProject(arch, gu, gv);
  const sPin = g.s + (arch.len / 2 > g.s ? 15 : -15);
  const q = archAt(arch, sPin);
  const u = q.p[0] + q.n[0] * 7, v = q.p[1] + q.n[1] * 7;
  const w = terrainAt(s.Hp, u, v) + 3;
  const top = normalize([0.5 * q.n[0], 0.5 * q.n[1], 0.866]);
  const a = fromFrame(s.fr, u, v, w);
  const d = fromFrame(s.fr, top[0], top[1], top[2]);
  return { a, d, h: 4, r: 1.6, inner: 1.1, key: 'bore:2.2' };
}

// ---- checks on a built guide ----

export function closedAndOriented(idx: Uint32Array): boolean {
  const e = new Map<string, number>();
  for (let i = 0; i < idx.length; i += 3)
    for (let j = 0; j < 3; j++) {
      const k = `${idx[i + j]},${idx[i + ((j + 1) % 3)]}`;
      e.set(k, (e.get(k) ?? 0) + 1);
    }
  for (const [k, n] of e) {
    const [a, b] = k.split(',');
    if (n !== 1 || e.get(`${b},${a}`) !== 1) return false;
  }
  return true;
}

export interface GuideChecks {
  /** vertices under the passive model (more than 1 µm) */
  entered: number;
  /** fitting-surface vertices, and their largest distance from the passive model (mm) */
  fitting: number;
  fit: number;
  /** per bore: vertices on it, the largest radius error (mm), vertices inside it */
  bores: { n: number; rErr: number; inside: number }[];
  /** vertices inside a drill channel above its tube */
  inAccess: number;
}

export function checkGuide(g: GuideMesh, fr: PathFrame, Hp: Terrain, bores: BoreSpec[], access: BoreSpec[] = []): GuideChecks {
  let entered = 0, fitting = 0, fit = 0, inAccess = 0;
  for (let i = 0; i < g.tag.length; i++) {
    const q = toFrame(fr, g.pos, i * 3);
    const T = terrainAt(Hp, q[0], q[1]);
    if (T === NONE) continue;
    if (q[2] < T - 1e-3) entered++;
    if (g.tag[i] === 1) {
      fitting++;
      fit = Math.max(fit, Math.abs(q[2] - T));
    }
  }
  const radial = (p: Vec3, b: BoreSpec) => {
    const q = [p[0] - b.a[0], p[1] - b.a[1], p[2] - b.a[2]];
    const t = q[0] * b.d[0] + q[1] * b.d[1] + q[2] * b.d[2];
    return { t, r: Math.hypot(q[0] - t * b.d[0], q[1] - t * b.d[1], q[2] - t * b.d[2]) };
  };
  const out = bores.map((b) => {
    let n = 0, rErr = 0, inside = 0;
    for (let i = 0; i < g.tag.length; i++) {
      const p: Vec3 = [g.pos[i * 3], g.pos[i * 3 + 1], g.pos[i * 3 + 2]];
      const { r } = radial(p, b);
      if (r < b.r - 1e-3) inside++;
      if (g.tag[i] === 2 && Math.abs(r - b.r) < 0.05) {
        n++;
        rErr = Math.max(rErr, Math.abs(r - b.r));
      }
    }
    return { n, rErr, inside };
  });
  for (const b of access)
    for (let i = 0; i < g.tag.length; i++) {
      const { t, r } = radial([g.pos[i * 3], g.pos[i * 3 + 1], g.pos[i * 3 + 2]], b);
      if (t > 1e-3 && r < b.r - 1e-3) inAccess++;
    }
  return { entered, fitting, fit, bores: out, inAccess };
}

// Both guide types designed and built on the demo lower jaw (src/demoJaw.ts): the checks a person
// would make looking at them. A frame guide's contact surfaces cover the teeth clicked, its bars
// run along the arch on the model (never through the air or across the tongue space) and hold
// every housing from both sides; a shell guide's margin lies on the model, its shell is of even
// thickness; both are exact where it matters (fitting surface, bores, drill channels) and small
// enough for a slicer.
import { beforeAll, describe, expect, it } from 'vitest';
import { archProject } from '../../src/guide/engine/arch';
import { highestNear } from '../../src/guide/engine/connectors';
import { DesignInfo, archOf, designGuide, housingUV, teethOf, toothContact } from '../../src/guide/engine/design';
import { BuiltGuideMesh, GuideSpec, REDUCE, buildGuide, polygonDistance, shellPatch } from '../../src/guide/engine/field';
import { marginLine, suggestMargin } from '../../src/guide/engine/margin';
import { gridAt, maskDistance } from '../../src/guide/engine/sdf2d';
import { NONE, terrainAt, toFrame } from '../../src/guide/engine/terrain';
import { JawScene, checkGuide, closedAndOriented, jawDesign, jawScene, pinTube } from './guideJaw';

/** The triangle limit (REDUCE in field.ts: a 10 MB STL, which any slicer loads at once). */
const LIMIT = REDUCE.target;

let s: JawScene;
beforeAll(async () => {
  s = await jawScene();
}, 120_000);

/** Nodes of a mask, as (u, v). */
function nodesOf(mask: Uint8Array, s: JawScene): [number, number][] {
  const out: [number, number][] = [];
  for (let o = 0; o < mask.length; o++) if (mask[o]) out.push([s.Hp.u0 + (o % s.Hp.nu) * s.Hp.h, s.Hp.v0 + Math.floor(o / s.Hp.nu) * s.Hp.h]);
  return out;
}

/** The guide's vertices in the path frame. */
function framePts(g: BuiltGuideMesh, s: JawScene): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let i = 0; i < g.tag.length; i++) out.push(toFrame(s.fr, g.pos, i * 3) as [number, number, number]);
  return out;
}

/** 2D buckets of points (u, v) for "is there one within r". */
function buckets(pts: [number, number, number][], cell: number) {
  const m = new Map<string, [number, number, number][]>();
  for (const p of pts) {
    const k = `${Math.floor(p[0] / cell)},${Math.floor(p[1] / cell)}`;
    (m.get(k) ?? m.set(k, []).get(k)!).push(p);
  }
  return (u: number, v: number, r: number): [number, number, number][] => {
    const out: [number, number, number][] = [];
    const n = Math.ceil(r / cell);
    const iu = Math.floor(u / cell), iv = Math.floor(v / cell);
    for (let j = -n; j <= n; j++)
      for (let i = -n; i <= n; i++)
        for (const p of m.get(`${iu + i},${iv + j}`) ?? []) if (Math.hypot(p[0] - u, p[1] - v) <= r) out.push(p);
    return out;
  };
}

/** Distance from (u, v) to a polyline's (u, v). */
function toLine(pts: [number, number, number][], u: number, v: number): number {
  let best = Infinity;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [au, av] = pts[i], [bu, bv] = pts[i + 1];
    const du = bu - au, dv = bv - av;
    const L = du * du + dv * dv;
    const t = L > 0 ? Math.max(0, Math.min(1, ((u - au) * du + (v - av) * dv) / L)) : 0;
    best = Math.min(best, Math.hypot(au + t * du - u, av + t * dv - v));
  }
  return best;
}

function expectAccurate(g: BuiltGuideMesh, spec: GuideSpec, s: JawScene) {
  expect(closedAndOriented(g.idx)).toBe(true);
  expect(g.components).toBe(1);
  const c = checkGuide(g, s.fr, s.Hp, spec.bores, spec.access ?? []);
  expect(c.entered).toBe(0);
  expect(c.fitting).toBeGreaterThan(1000);
  expect(c.fit).toBeLessThan(0.05);
  for (const b of c.bores) {
    expect(b.n).toBeGreaterThan(100);
    expect(b.rErr).toBeLessThan(0.01);
    expect(b.inside).toBe(0);
  }
  expect(c.inAccess).toBe(0);
}

describe('a frame guide on the demo jaw', () => {
  let spec: GuideSpec, info: DesignInfo, g: BuiltGuideMesh;
  beforeAll(async () => {
    ({ spec, info } = designGuide(jawDesign(s, 'frame', { housings: [s.tube, pinTube(s)] })));
    g = await buildGuide(spec, s.fr, s.Hp);
  }, 120_000);

  it('is exact where it matters: on the passive model, never in it, true bores, drill channels clear, one closed piece', () => {
    expectAccurate(g, spec, s);
    // the housings' flat tops
    expect(g.tag.filter((t) => t === 4).length).toBeGreaterThan(50);
  });

  it('stays under the triangle limit', () => {
    console.log('frame triangles', g.rawTriangles, '→', g.idx.length / 3);
    expect(g.idx.length / 3).toBeLessThanOrEqual(LIMIT);
  });

  it('a contact surface made by clicking a tooth covers most of its occlusal surface, and stays on that tooth above its depth', () => {
    const m = teethOf(s.Hp);
    expect(m.teeth.length).toBeGreaterThanOrEqual(12);
    for (const t of m.teeth) {
      const r = toothContact(s.Hp, t.u, t.v, 3)!;
      expect(r.tooth.label).toBe(t.label);
      // the occlusal surface: the tooth's nodes within 1.5 mm of its top
      let occ = 0, cov = 0;
      for (let o = 0; o < r.mask.length; o++) {
        if (m.label[o] === t.label && s.Hp.H[o] >= t.top - 1.5) {
          occ++;
          if (r.mask[o]) cov++;
        }
        if (r.mask[o]) {
          // never on a neighbour, never below the depth (fossae within it filled in)
          expect(m.label[o] === t.label || m.label[o] === -1 || s.Hp.H[o] >= t.top - 3).toBe(true);
        }
      }
      expect(cov / occ).toBeGreaterThan(0.95);
    }
  });

  it('the built guide covers the occlusal surface of the teeth it holds, wrapping down no deeper than the depth', () => {
    const m = teethOf(s.Hp);
    const fit = framePts(g, s).filter((_, i) => g.tag[i] === 1);
    const near = buckets(fit, 0.5);
    const held = info.nodes.filter((n) => n.kind === 'contact');
    expect(held.length).toBeGreaterThanOrEqual(2);
    for (const n of held) {
      const t = m.teeth.find((t) => t.label === m.label[Math.round((n.u - s.Hp.u0) / s.Hp.h) + Math.round((n.v - s.Hp.v0) / s.Hp.h) * s.Hp.nu])!;
      let occ = 0, cov = 0, deepest = Infinity;
      for (let o = 0; o < m.label.length; o++) {
        if (m.label[o] !== t.label) continue;
        const u = s.Hp.u0 + (o % s.Hp.nu) * s.Hp.h, v = s.Hp.v0 + Math.floor(o / s.Hp.nu) * s.Hp.h;
        if (s.Hp.H[o] >= t.top - 1.5) {
          occ++;
          if (near(u, v, 0.4).length) cov++;
        }
      }
      // (where a bar or a housing rests on the model it may go lower: it rests there, it does not wrap)
      const sites = spec.tubes.map((x) => ({ q: toFrame(s.fr, x.a), R: x.r + (x.wall ?? 0) + 1.5 }));
      for (const p of fit) {
        const o = Math.round((p[0] - s.Hp.u0) / s.Hp.h) + Math.round((p[1] - s.Hp.v0) / s.Hp.h) * s.Hp.nu;
        if (m.label[o] !== t.label) continue;
        if (sites.some(({ q, R }) => Math.hypot(q[0] - p[0], q[1] - p[1]) < R)) continue;
        if (info.connectors.some((c) => toLine(c.pts, p[0], p[1]) < 4 / 2 + 1.5)) continue;
        deepest = Math.min(deepest, p[2]);
      }
      console.log('tooth', t.label, 'occlusal covered', ((100 * cov) / occ).toFixed(1), '% lowest fit', (t.top - deepest).toFixed(2), 'mm below its top');
      expect(cov / occ).toBeGreaterThan(0.9);
      // the fitting surface on the tooth goes no lower than the depth (3 mm) below its top
      // (beyond it, bars and housings may rest on the model, but they rest – they do not wrap)
      expect(t.top - deepest).toBeLessThan(3 + 0.3);
    }
  });

  it('every connector lies on the model, no farther above it than its own height plus 0.5 mm', () => {
    const { width, height } = { width: 4, height: 2.5 };
    // (inside a housing the bar is part of it, and the housing stands on the model)
    const sites = spec.tubes.map((t) => ({ q: toFrame(s.fr, t.a), R: t.r + (t.wall ?? 0) + 0.5 }));
    let worst = 0;
    for (const c of info.connectors)
      for (const [u, v, w] of c.pts) {
        if (sites.some(({ q, R }) => Math.hypot(q[0] - u, q[1] - v) < R)) continue;
        const top = highestNear(s.Hp, u, v, width / 2);
        expect(top).not.toBe(NONE);
        // the bar's underside above the highest point of the model under it
        worst = Math.max(worst, w - height / 2 - top);
      }
    console.log('connector underside, highest above the model', worst.toFixed(2), 'mm');
    expect(worst).toBeLessThan(height + 0.5);
  });

  it('no connector crosses the tongue space: every point over the model, near the arch', () => {
    const arch = archOf(s.Hp, null)!;
    let worst = 0;
    for (const c of info.connectors)
      for (const [u, v] of c.pts) {
        expect(terrainAt(s.Hp, u, v)).not.toBe(NONE);
        worst = Math.max(worst, Math.abs(archProject(arch, u, v).d));
      }
    console.log('connector farthest across the arch', worst.toFixed(2), 'mm');
    expect(worst).toBeLessThan(8);
  });

  it('a housing with neighbours on both sides is joined on both sides, and stays held if any one connector is taken away', () => {
    const n = info.nodes.length;
    const housings = info.nodes.map((x, i) => (x.kind === 'housing' ? i : -1)).filter((i) => i >= 0);
    expect(housings.length).toBe(2);
    for (const i of housings) {
      const deg = info.connectors.filter((c) => c.from === i || c.to === i).length;
      const neighbours = (i > 0 ? 1 : 0) + (i + 1 < n ? 1 : 0);
      expect(deg).toBe(neighbours);
    }
    // the gap's housing has contacts on both sides
    expect(info.oneSided.length + info.loose.length).toBe(0);
    // take each connector away: every housing that had two connectors still reaches a contact surface
    for (let cut = 0; cut < info.connectors.length; cut++) {
      const adj: number[][] = info.nodes.map(() => []);
      info.connectors.forEach((c, k) => {
        if (k === cut || c.from < 0) return;
        adj[c.from].push(c.to);
        adj[c.to].push(c.from);
      });
      for (const i of housings) {
        const seen = new Set([i]);
        const st = [i];
        let held = false;
        while (st.length) {
          const x = st.pop()!;
          if (info.nodes[x].kind === 'contact') held = true;
          for (const y of adj[x]) if (!seen.has(y)) seen.add(y), st.push(y);
        }
        expect(held).toBe(true);
      }
    }
  });

  it('an inspection window opens over a tooth, but never cuts a bar that holds a housing', async () => {
    const holdingTooth = info.nodes.find((x) => x.kind === 'contact')!;
    const d = designGuide(jawDesign(s, 'frame', { housings: [s.tube, pinTube(s)], windows: [[holdingTooth.u, holdingTooth.v]] }));
    expect(d.info.missedWindows).toEqual([]);
    const gw = await buildGuide(d.spec, s.fr, s.Hp);
    expect(gw.components).toBe(1);
    const pts = framePts(gw, s);
    const near = buckets(pts, 0.5);
    const holding = d.info.connectors.filter((c) => c.holds);
    let open = 0, stray = 0;
    // (its edge is rounded over 0.5 mm: the nodes well inside it)
    const wd = maskDistance(d.spec.windows!, { u0: s.Hp.u0, v0: s.Hp.v0, h: s.Hp.h, nu: s.Hp.nu, nv: s.Hp.nv });
    for (const [u, v] of nodesOf(d.spec.windows!, s)) {
      if (gridAt(wd, { u0: s.Hp.u0, v0: s.Hp.v0, h: s.Hp.h, nu: s.Hp.nu, nv: s.Hp.nv }, u, v) > -0.7) continue;
      const over = near(u, v, 0.3).filter((p) => p[2] > terrainAt(s.Hp, u, v) + 0.05);
      if (over.length === 0) open++;
      else stray++;
    }
    // every bar that holds a housing is whole: guide material at its top all along it
    // (inside a housing: the housing, with its bore)
    const hs = d.spec.tubes.map((t) => ({ q: toFrame(s.fr, t.a), R: t.r + (t.wall ?? 0) }));
    let missing = 0;
    for (const c of holding)
      for (const [u, v, w] of c.pts) {
        if (hs.some(({ q, R }) => Math.hypot(q[0] - u, q[1] - v) < R)) continue;
        if (!near(u, v, 1.5).some((p) => p[2] >= w)) missing++;
      }
    console.log('window: open', open, 'covered', stray, '; holding bars: points without material', missing);
    expect(open).toBeGreaterThan(50);
    expect(stray).toBe(0);
    expect(missing).toBe(0);
  }, 120_000);
});

describe('a shell guide on the demo jaw', () => {
  let spec: GuideSpec, g: BuiltGuideMesh;
  beforeAll(async () => {
    ({ spec } = designGuide(jawDesign(s, 'shell')));
    g = await buildGuide(spec, s.fr, s.Hp);
  }, 120_000);

  it('is exact where it matters, one closed piece', () => {
    expectAccurate(g, spec, s);
  });

  it('stays under the triangle limit, and so does a shell over the whole arch', async () => {
    console.log('shell triangles', g.rawTriangles, '→', g.idx.length / 3);
    expect(g.idx.length / 3).toBeLessThanOrEqual(LIMIT);
    const arch = archOf(s.Hp, null)!;
    const all = suggestMargin(arch, s.Hp, teethOf(s.Hp), { below: 4, teeth: 'all', sites: [housingUV(s.fr, s.tube)] })!;
    const ga = await buildGuide(designGuide(jawDesign(s, 'shell', { margin: all })).spec, s.fr, s.Hp);
    console.log('whole-arch shell triangles', ga.rawTriangles, '→', ga.idx.length / 3);
    expect(ga.components).toBe(1);
    expect(ga.idx.length / 3).toBeLessThanOrEqual(LIMIT);
  }, 180_000);

  it('the margin lies on the model: every point and the line between them, and it covers the teeth either side', () => {
    const m = spec.margin!;
    expect(m.length).toBeGreaterThan(8);
    // (each point on the model: its height that of the model there – on a tooth's steep side, the
    // blocked-out wall's, within a node's slope)
    for (const [u, v, w] of m) {
      const H = terrainAt(s.Hp, u, v);
      expect(H).not.toBe(NONE);
      expect(Math.abs(w - H)).toBeLessThan(0.3);
    }
    const line = marginLine(m, s.Hp);
    expect(line.off).toBe(0);
    // it covers the implant site and two teeth either side of it along the arch
    const arch = archOf(s.Hp, null)!;
    const [gu, gv] = housingUV(s.fr, s.tube);
    expect(polygonDistance(m, gu, gv)).toBeLessThan(-3);
    const sg = archProject(arch, gu, gv).s;
    const inside = teethOf(s.Hp).teeth.filter((t) => polygonDistance(m, t.u, t.v) < 0);
    expect(inside.filter((t) => archProject(arch, t.u, t.v).s < sg).length).toBeGreaterThanOrEqual(1);
    expect(inside.length).toBeGreaterThanOrEqual(3);
    // on both sides of the arch: buccal and lingual points
    const d = m.map(([u, v]) => archProject(arch, u, v).d);
    expect(Math.min(...d)).toBeLessThan(-2);
    expect(Math.max(...d)).toBeGreaterThan(2);
  });

  it('the shell is of even thickness away from the housings and its border (within 0.2 mm)', () => {
    const t = spec.thickness;
    const R = Math.max(...spec.tubes.map((x) => x.r + (x.wall ?? 0)));
    const sites = spec.tubes.map((x) => toFrame(s.fr, x.a));
    // the model's surface, densely: Hp sampled every 0.1 mm; the nearest point on it
    const nearest = (u: number, v: number, w: number): [number, number, number, number] => {
      let best = Infinity, c: [number, number, number] = [u, v, w];
      const r = t + 0.6;
      for (let dv = -r; dv <= r; dv += 0.1)
        for (let du = -r; du <= r; du += 0.1) {
          if (du * du + dv * dv > r * r) continue;
          const H = terrainAt(s.Hp, u + du, v + dv);
          if (H === NONE) continue;
          const d = Math.hypot(du, dv, w - H);
          if (d < best) (best = d), (c = [u + du, v + dv, H]);
        }
      return [best, ...c];
    };
    // (its border: the patch of model the shell covers – inside the margin, above its level)
    const g2 = { u0: s.Hp.u0, v0: s.Hp.v0, h: s.Hp.h, nu: s.Hp.nu, nv: s.Hp.nv };
    const { patch } = shellPatch(spec.margin!, s.Hp);
    const pm = new Uint8Array(patch.length);
    for (let o = 0; o < pm.length; o++) pm[o] = patch[o] > 0 ? 1 : 0;
    const pd = maskDistance(pm, g2);
    const pts = framePts(g, s);
    let n = 0, lo = Infinity, hi = -Infinity;
    const bad: string[] = [];
    // the outer surface: triangles of the free surface facing away from the model; at each one's
    // corners and centre, the distance to the model
    for (let f = 0; f < g.idx.length; f += 3) {
      const [a, b, c] = [g.idx[f], g.idx[f + 1], g.idx[f + 2]];
      if (g.tag[a] || g.tag[b] || g.tag[c]) continue;
      const A = pts[a], B = pts[b], C = pts[c];
      const e1 = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], e2 = [C[0] - A[0], C[1] - A[1], C[2] - A[2]];
      const nx = e1[1] * e2[2] - e1[2] * e2[1], ny = e1[2] * e2[0] - e1[0] * e2[2], nz = e1[0] * e2[1] - e1[1] * e2[0];
      const nl = Math.hypot(nx, ny, nz) || 1;
      const P: [number, number, number] = [(A[0] + B[0] + C[0]) / 3, (A[1] + B[1] + C[1]) / 3, (A[2] + B[2] + C[2]) / 3];
      for (const [u, v, w] of [P, A, B, C]) {
        if (gridAt(pd, g2, u, v) > -(t + 1)) continue;
        if (sites.some((q) => Math.hypot(q[0] - u, q[1] - v) < R + 3)) continue;
        const [d, cu, cv, cw] = nearest(u, v, w);
        // (in the path frame the guide's outside faces away from the model: +w is away from the jaw)
        const facing = ((u - cu) * nx + (v - cv) * ny + (w - cw) * nz) / (nl * (d || 1));
        if (facing < 0.7) continue;
        n++;
        lo = Math.min(lo, d);
        hi = Math.max(hi, d);
        if (Math.abs(d - t) > 0.2) bad.push(`${d.toFixed(2)}@${u.toFixed(1)},${v.toFixed(1)},${w.toFixed(1)}`);
      }
    }
    if (bad.length) console.log('off:', bad.slice(0, 20).join(' '));
    console.log('shell thickness at', n, 'points of the outer surface:', lo.toFixed(3), '–', hi.toFixed(3), 'mm; off by more than 0.2:', bad.length);
    expect(n).toBeGreaterThan(500);
    expect(bad).toEqual([]);
  }, 120_000);
});

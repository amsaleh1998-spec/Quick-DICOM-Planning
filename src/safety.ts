// The safety margin around implants: a zone the implant's outline widened by the margin (1.5 mm at
// first; on by default, switched and sized in the Implants panel, kept in this browser). Drawn in
// every view; flagged when two implants' zones overlap (they stand closer than twice the margin –
// 3 mm at 1.5 mm, the usual distance between implants), a tooth root lies in a zone, or a traced
// nerve comes closer than the margin.

import { Implant, apicalDiameterOf, platformOf } from './implant';
import type { LibMesh } from './implantLibrary';
import { Vec3, addScaled } from './math';
import { isTeethSegment, segmentDistance } from './guide/collisions';
import { basisOf } from './guide/tubeMesh';

export interface SafetySetting {
  on: boolean;
  /** the margin, mm */
  mm: number;
}

export const SAFETY_DEFAULT: SafetySetting = { on: true, mm: 1.5 };
export const SAFETY_MIN = 0.1;
export const SAFETY_MAX = 10;
const KEY = 'qdp.safetyMargin';

export const clampMargin = (mm: number) => Math.round(Math.min(SAFETY_MAX, Math.max(SAFETY_MIN, mm)) * 100) / 100;

export function loadSafety(): SafetySetting {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<SafetySetting> | null;
    if (s && typeof s.on === 'boolean' && typeof s.mm === 'number' && Number.isFinite(s.mm)) return { on: s.on, mm: clampMargin(s.mm) };
  } catch {
    /* storage unavailable or unreadable */
  }
  return { ...SAFETY_DEFAULT };
}

export function saveSafety(s: SafetySetting) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage unavailable */
  }
}

/** A nerve closer than this to an implant is flagged (mm): 2 mm, or the safety margin when it is on and wider. */
export const nerveLimit = (s: SafetySetting, fixed: number) => (s.on ? Math.max(fixed, s.mm) : fixed);

/** The implants that get a zone: implants (not anchor pins) that are shown. */
export const zoned = (imp: Implant) => !imp.pin && !imp.hidden;

/**
 * An outline about an implant's axis: radius r[i] at h = h0 + i·step, h measured along the axis
 * from the platform toward the apex (negative above the platform: a collar).
 */
export interface Profile {
  h0: number;
  step: number;
  r: Float32Array;
}

/** Profiles are sampled this finely (mm). */
const STEP = 0.05;

/** Radius of a profile at h (interpolated); -1 outside it. */
export function profileAt(p: Profile, h: number): number {
  const n = p.r.length;
  const t = (h - p.h0) / p.step;
  if (t < -1e-6 || t > n - 1 + 1e-6) return -1;
  if (n === 1) return p.r[0];
  const i = Math.min(n - 2, Math.max(0, Math.floor(t)));
  const f = Math.min(1, Math.max(0, t - i));
  return p.r[i] + (p.r[i + 1] - p.r[i]) * f;
}

export const profileEnd = (p: Profile) => p.h0 + (p.r.length - 1) * p.step;
const profileMax = (p: Profile) => p.r.reduce((a, b) => Math.max(a, b), 0);

/** A generic implant's outline: its platform radius tapering straight to its apical one. */
export function genericProfile(imp: Implant): Profile {
  const n = Math.max(1, Math.round(imp.length / STEP));
  const r0 = imp.diameter / 2, r1 = apicalDiameterOf(imp) / 2;
  const r = new Float32Array(n + 1);
  for (let i = 0; i <= n; i++) r[i] = r0 + ((r1 - r0) * i) / n;
  return { h0: 0, step: imp.length / n, r };
}

const meshProfiles = new WeakMap<LibMesh, Profile>();
/**
 * A library implant's outline from its mesh: at each height the widest the mesh is round its axis
 * (mesh z points from the apex to the platform: h = −z). Exact to the sampling – between two
 * heights a facet's radius is widest at one of its edges, and along an edge at an end of the stretch.
 */
export function meshProfile(m: LibMesh): Profile {
  const c = meshProfiles.get(m);
  if (c) return c;
  const P = m.pos, I = m.idx;
  let lo = Infinity, hi = -Infinity;
  for (let i = 2; i < P.length; i += 3) {
    lo = Math.min(lo, -P[i]);
    hi = Math.max(hi, -P[i]);
  }
  if (!(hi > lo)) {
    const p = { h0: 0, step: 1, r: new Float32Array([0]) };
    meshProfiles.set(m, p);
    return p;
  }
  const n = Math.max(1, Math.ceil((hi - lo) / STEP));
  const step = (hi - lo) / n;
  const r = new Float32Array(n + 1).fill(-1);
  const rad = (x: number, y: number) => Math.sqrt(x * x + y * y);
  const edge = (a: number, b: number) => {
    let ha = -P[a * 3 + 2], hb = -P[b * 3 + 2];
    if (ha > hb) {
      [a, b] = [b, a];
      [ha, hb] = [hb, ha];
    }
    const ax = P[a * 3], ay = P[a * 3 + 1], bx = P[b * 3], by = P[b * 3 + 1];
    const i0 = Math.max(0, Math.round((ha - lo) / step)), i1 = Math.min(n, Math.round((hb - lo) / step));
    if (hb - ha < 1e-9) {
      r[i0] = Math.max(r[i0], rad(ax, ay), rad(bx, by));
      return;
    }
    for (let i = i0; i <= i1; i++) {
      const hc = lo + i * step;
      const t0 = (Math.max(ha, hc - step / 2) - ha) / (hb - ha);
      const t1 = (Math.min(hb, hc + step / 2) - ha) / (hb - ha);
      const v = Math.max(rad(ax + (bx - ax) * t0, ay + (by - ay) * t0), rad(ax + (bx - ax) * t1, ay + (by - ay) * t1));
      if (v > r[i]) r[i] = v;
    }
  };
  for (let t = 0; t + 2 < I.length; t += 3) {
    edge(I[t], I[t + 1]);
    edge(I[t + 1], I[t + 2]);
    edge(I[t + 2], I[t]);
  }
  // (a closed surface leaves no height empty; just in case, from the neighbours)
  for (let i = 0; i <= n; i++) if (r[i] < 0) r[i] = Math.max(i > 0 ? r[i - 1] : 0, 0);
  const p = { h0: lo, step, r };
  meshProfiles.set(m, p);
  return p;
}

/**
 * An implant's zone: every point within the margin of its body – its outline widened by the
 * margin all round, the margin past its apex and above its platform, the ends rounded.
 */
export interface Zone {
  implant: Implant;
  /** the platform; h is measured from it along `axis` */
  origin: Vec3;
  /** unit axis, platform → apex */
  axis: Vec3;
  m: number;
  /** the implant's outline */
  body: Profile;
  /** the zone's outline (from the body's top − m to its bottom + m) */
  zone: Profile;
  /** the widest the zone is */
  rMax: number;
  /** middle of the zone on the axis, and half its length */
  center: Vec3;
  half: number;
}

/** The zone of an implant with outline `body` (its generic shape unless given) at margin m. */
export function zoneOf(imp: Implant, m: number, body: Profile = genericProfile(imp)): Zone {
  const lo = body.h0 - m, hi = profileEnd(body) + m;
  const n = Math.max(2, Math.ceil((hi - lo) / STEP));
  const step = (hi - lo) / n;
  const r = new Float32Array(n + 1);
  const nb = body.r.length;
  for (let i = 0; i <= n; i++) {
    const h = lo + i * step;
    // the widest of the body's radii within m along the axis, each widened by what the margin leaves across
    const j0 = Math.max(0, Math.ceil((h - m - body.h0) / body.step - 1e-6));
    const j1 = Math.min(nb - 1, Math.floor((h + m - body.h0) / body.step + 1e-6));
    let best = 0;
    for (let j = j0; j <= j1; j++) {
      const dh = h - (body.h0 + j * body.step);
      const v = body.r[j] + Math.sqrt(Math.max(0, m * m - dh * dh));
      if (v > best) best = v;
    }
    r[i] = best;
  }
  const zone = { h0: lo, step, r };
  const origin = platformOf(imp);
  return { implant: imp, origin, axis: imp.axis, m, body, zone, rMax: profileMax(zone), center: addScaled(origin, imp.axis, (lo + hi) / 2), half: (hi - lo) / 2 };
}

export interface SafetyConflict {
  kind: 'implant' | 'root' | 'nerve';
  /** what comes too close, for messages */
  with: string;
  /** surface-to-surface distance, mm (0: touching or inside); NaN for a root (found by sampling) */
  d: number;
}

/** Distance from a point (h along, rho across the axis) to the solid an outline turns out (0 inside), no further than `cap`. */
function profileDistance(p: Profile, h: number, rho: number, cap: number): number {
  const inner = profileAt(p, h);
  if (inner >= 0 && rho <= inner) return 0;
  const n = p.r.length;
  let best = cap;
  const k = Math.min(n - 1, Math.max(0, Math.round((h - p.h0) / p.step)));
  // outward from the nearest height, stopping once the axial distance alone is too far
  for (let dir = -1; dir <= 1; dir += 2)
    for (let j = dir < 0 ? k : k + 1; j >= 0 && j < n; j += dir) {
      const dh = Math.abs(h - (p.h0 + j * p.step));
      if (dh >= best) break;
      const d = Math.hypot(dh, Math.max(0, rho - p.r[j]));
      if (d < best) best = d;
    }
  return best;
}

/**
 * The closest distance between two implants' bodies, surface to surface, following their outlines
 * (generic shapes unless given). Past `limit` a lower bound is enough and returned at once.
 */
export function implantGap(a: Implant, b: Implant, pa: Profile = genericProfile(a), pb: Profile = genericProfile(b), limit = Infinity): number {
  // the same answer whichever way round
  if (a.id > b.id) [a, b, pa, pb] = [b, a, pb, pa];
  const oa = platformOf(a), ob = platformOf(b);
  const lb =
    segmentDistance(addScaled(oa, a.axis, pa.h0), addScaled(oa, a.axis, profileEnd(pa)), addScaled(ob, b.axis, pb.h0), addScaled(ob, b.axis, profileEnd(pb))) -
    profileMax(pa) -
    profileMax(pb);
  if (lb >= limit) return lb;
  const [e1, e2] = basisOf(a.axis);
  // a point of A's surface (height h, radius r, angle t) and its distance to B
  const dist = (h: number, r: number, t: number) => {
    const c = Math.cos(t) * r, s = Math.sin(t) * r;
    const x = oa[0] + a.axis[0] * h + e1[0] * c + e2[0] * s - ob[0];
    const y = oa[1] + a.axis[1] * h + e1[1] * c + e2[1] * s - ob[1];
    const z = oa[2] + a.axis[2] * h + e1[2] * c + e2[2] * s - ob[2];
    const hb = x * b.axis[0] + y * b.axis[1] + z * b.axis[2];
    return profileDistance(pb, hb, Math.sqrt(Math.max(0, x * x + y * y + z * z - hb * hb)), Infinity);
  };
  const n = pa.r.length;
  let best = Infinity, bi = 0, bt = 0;
  // A's surface at sample i: its side (radius r) and, at the ends and steps of the outline, the faces
  const radii = (i: number, stride: number) => {
    const r = pa.r[i];
    const out = [r];
    if (i === 0 || i === n - 1) for (let q = 0; q < 4; q++) out.push((r * q) / 4);
    const nx = pa.r[Math.min(n - 1, i + stride)];
    if (Math.abs(nx - r) > 0.1) for (let q = 1; q < 4; q++) out.push(r + ((nx - r) * q) / 4);
    return out;
  };
  const scan = (i0: number, i1: number, stride: number, t0: number, t1: number, nt: number) => {
    for (let i = i0; ; i = Math.min(i1, i + stride)) {
      const h = pa.h0 + i * pa.step;
      for (const r of radii(i, stride))
        for (let k = 0; k < nt; k++) {
          const t = t0 + ((t1 - t0) * k) / nt;
          const d = dist(h, r, t);
          if (d < best) [best, bi, bt] = [d, i, t];
        }
      if (i >= i1) break;
    }
  };
  // coarse: every 0.5 mm along A, 24 round it; then finely round the closest point found
  scan(0, n - 1, Math.max(1, Math.round(0.5 / pa.step)), 0, 2 * Math.PI, 24);
  if (best <= 0) return 0;
  const w = Math.round(0.75 / pa.step), da = (2 * Math.PI * 2) / 24;
  const c = bt;
  scan(Math.max(0, bi - w), Math.min(n - 1, bi + w), 1, c - da, c + da, 16);
  if (best <= 0) return 0;
  // refine along the outline and round the axis
  let span = 1, dt = (2 * Math.PI) / 96;
  for (let it = 0; it < 10; it++) {
    for (const di of [-span, 0, span])
      for (const dk of [-dt, 0, dt]) {
        const i = Math.min(n - 1, Math.max(0, bi + di));
        const d = dist(pa.h0 + i * pa.step, pa.r[i], bt + dk);
        if (d < best) [best, bi, bt] = [d, i, bt + dk];
      }
    dt /= 2;
  }
  return Math.max(0, best);
}

const sameProfile = (a: Profile, b: Profile) => a === b || (a.h0 === b.h0 && a.step === b.step && a.r.length === b.r.length && a.r.every((v, i) => v === b.r[i]));
interface Gap {
  pose: string;
  pa: Profile;
  pb: Profile;
  d: number;
}
/** The gaps worked out last, by the two implants: only a pair in which one moved or changed is measured again. */
const gaps = new WeakMap<Implant, WeakMap<Implant, Gap>>();
function gapBetween(a: Implant, b: Implant, pa: Profile, pb: Profile, limit: number): number {
  if (a.id > b.id) [a, b, pa, pb] = [b, a, pb, pa];
  const pose = [...a.center, ...a.axis, a.length, ...b.center, ...b.axis, b.length, limit].join(',');
  let of = gaps.get(a);
  if (!of) gaps.set(a, (of = new WeakMap()));
  const c = of.get(b);
  if (c && c.pose === pose && sameProfile(c.pa, pa) && sameProfile(c.pb, pb)) return c.d;
  const d = implantGap(a, b, pa, pb, limit);
  of.set(b, { pose, pa, pb, d });
  return d;
}

/** What the plan's labels say lies at a point (a segment id; 0 = none). */
export interface LabelSource {
  segments: { id: number; name: string; voxels?: number; ai?: { cls: number } }[];
  labels: unknown;
  gs: number[];
  labelAt(x: number, y: number, z: number): number;
}

/** The name of a teeth segment lying in the zone (sampled at the label grid's spacing), or null. */
export function rootInZone(seg: LabelSource, z: Zone): string | null {
  const teeth = seg.segments.filter((s) => s.voxels && isTeethSegment(s));
  if (!teeth.length || !seg.labels) return null;
  const ids = new Set(teeth.map((s) => s.id));
  const step = Math.max(0.2, Math.min(...seg.gs) * 0.75);
  const [e1, e2] = basisOf(z.axis);
  const at = (c: Vec3, x: number, y: number) => {
    const p = addScaled(addScaled(c, e1, x), e2, y);
    const l = seg.labelAt(p[0], p[1], p[2]);
    return ids.has(l) ? teeth.find((s) => s.id === l)!.name : null;
  };
  const lo = z.zone.h0, len = profileEnd(z.zone) - lo;
  const n = Math.max(1, Math.ceil(len / step));
  for (let i = 0; i <= n; i++) {
    const h = lo + (len * i) / n;
    const r = Math.max(0, profileAt(z.zone, h));
    const c = addScaled(z.origin, z.axis, h);
    // its outline (where a neighbour first comes in), then the disc inside on a grid round the axis
    const na = Math.max(12, Math.ceil((2 * Math.PI * r) / step));
    for (let j = 0; j < na; j++) {
      const hit = at(c, r * Math.cos((2 * Math.PI * j) / na), r * Math.sin((2 * Math.PI * j) / na));
      if (hit) return hit;
    }
    const K = Math.floor(r / step);
    for (let a = -K; a <= K; a++)
      for (let b = -K; b <= K; b++) {
        if ((a * a + b * b) * step * step > r * r) continue;
        const hit = at(c, a * step, b * step);
        if (hit) return hit;
      }
  }
  return null;
}

/**
 * Everything that comes inside an implant's zone (with the margin `m`): another implant's zone, a
 * tooth root, a nerve (`nerves`: each traced nerve's name and its surface distance to the implant).
 */
export function safetyConflicts(
  implants: Implant[],
  seg: LabelSource,
  imp: Implant,
  m: number,
  nerves: { name: string; d: number }[] = [],
  profileOf: (imp: Implant) => Profile = genericProfile,
): SafetyConflict[] {
  if (imp.pin) return [];
  const out: SafetyConflict[] = [];
  for (const n of nerves) if (n.d < m) out.push({ kind: 'nerve', with: `the nerve ${n.name}`, d: Math.max(0, n.d) });
  for (const o of implants) {
    if (o === imp || o.pin) continue;
    const d = gapBetween(imp, o, profileOf(imp), profileOf(o), 2 * m);
    if (d < 2 * m) out.push({ kind: 'implant', with: `implant ${o.name}`, d });
  }
  const root = rootInZone(seg, zoneOf(imp, m, profileOf(imp)));
  if (root) out.push({ kind: 'root', with: `a tooth root (${root})`, d: NaN });
  return out;
}

/** A sentence for an implant's conflicts. */
export function safetyText(list: SafetyConflict[], m: number): string {
  return list
    .map((c) =>
      c.kind === 'root'
        ? `A tooth root lies within the ${fmt(m)} mm safety margin (${c.with.replace(/^a tooth root \((.*)\)$/, '$1')}).`
        : c.kind === 'nerve'
          ? `${c.d <= 0 ? 'Touches' : `${fmt(c.d)} mm from`} ${c.with}: inside the ${fmt(m)} mm safety margin.`
          : `${fmt(c.d)} mm from ${c.with}: closer than ${fmt(2 * m)} mm (the two safety margins overlap).`,
    )
    .join(' ');
}

const fmt = (x: number) => (Math.round(x * 10) / 10).toFixed(1);

/** A zone's surface as a mesh (world coordinates): its outline turned round the axis, the ends closed. */
export function zoneMesh(z: Zone, segments = 48): { pos: Float32Array; idx: Uint32Array } {
  const Z = z.zone;
  const lo = Z.h0, hi = profileEnd(Z);
  const rings = Math.max(2, Math.ceil((hi - lo) / 0.15)) + 1;
  const [e1, e2] = basisOf(z.axis);
  const pos = new Float32Array((rings * segments + 2) * 3);
  let v = 0;
  const put = (p: Vec3) => {
    pos[v++] = p[0];
    pos[v++] = p[1];
    pos[v++] = p[2];
  };
  for (let i = 0; i < rings; i++) {
    const h = lo + ((hi - lo) * i) / (rings - 1);
    const r = Math.max(0, profileAt(Z, h));
    const c = addScaled(z.origin, z.axis, h);
    for (let k = 0; k < segments; k++) {
      const t = (2 * Math.PI * k) / segments;
      put(addScaled(addScaled(c, e1, r * Math.cos(t)), e2, r * Math.sin(t)));
    }
  }
  const top = rings * segments, bottom = top + 1;
  put(addScaled(z.origin, z.axis, lo));
  put(addScaled(z.origin, z.axis, hi));
  const idx: number[] = [];
  for (let i = 0; i + 1 < rings; i++)
    for (let k = 0; k < segments; k++) {
      const a = i * segments + k, b = i * segments + ((k + 1) % segments);
      idx.push(a, b + segments, b, a, a + segments, b + segments);
    }
  const last = (rings - 1) * segments;
  for (let k = 0; k < segments; k++) {
    const k1 = (k + 1) % segments;
    idx.push(top, k1, k, bottom, last + k, last + k1);
  }
  return { pos, idx: new Uint32Array(idx) };
}

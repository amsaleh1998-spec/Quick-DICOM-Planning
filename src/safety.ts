// The safety margin around implants: a zone the implant's body widened by the margin (1.5 mm at
// first; on by default, switched and sized in the Implants panel, kept in this browser). Drawn in
// every view; flagged when two implants' zones overlap (they stand closer than twice the margin –
// 3 mm at 1.5 mm, the usual distance between implants), a tooth root lies in a zone, or a traced
// nerve comes closer than the margin.

import { Implant, apexOf, apicalDiameterOf, platformOf } from './implant';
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
 * An implant's zone: from its platform to the margin past its apex, its radius the body's plus the
 * margin (r0 at the platform end, r1 at the far end) – a cone like the body's, drawn and tested as one.
 */
export interface Zone {
  implant: Implant;
  center: Vec3;
  /** unit axis, platform → apex */
  axis: Vec3;
  half: number;
  r0: number;
  r1: number;
  /** the body inside it (axial half length and radii, about the same axis, same centre as the implant) */
  body: { center: Vec3; half: number; r0: number; r1: number };
}

export function zoneOf(imp: Implant, m: number): Zone {
  const p = platformOf(imp);
  const len = imp.length + m;
  return {
    implant: imp,
    center: addScaled(p, imp.axis, len / 2),
    axis: imp.axis,
    half: len / 2,
    r0: imp.diameter / 2 + m,
    r1: apicalDiameterOf(imp) / 2 + m,
    body: { center: imp.center, half: imp.length / 2, r0: imp.diameter / 2, r1: apicalDiameterOf(imp) / 2 },
  };
}

export interface SafetyConflict {
  kind: 'implant' | 'root' | 'nerve';
  /** what comes too close, for messages */
  with: string;
  /** surface-to-surface distance, mm (0: touching or inside); NaN for a root (found by sampling) */
  d: number;
}

/** The closest distance between two implants' bodies, surface to surface (their widest radius: on the safe side). */
export function implantGap(a: Implant, b: Implant): number {
  return Math.max(0, segmentDistance(platformOf(a), apexOf(a), platformOf(b), apexOf(b)) - a.diameter / 2 - b.diameter / 2);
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
  const start = addScaled(z.center, z.axis, -z.half);
  const at = (c: Vec3, x: number, y: number) => {
    const p = addScaled(addScaled(c, e1, x), e2, y);
    const l = seg.labelAt(p[0], p[1], p[2]);
    return ids.has(l) ? teeth.find((s) => s.id === l)!.name : null;
  };
  const n = Math.max(1, Math.ceil((2 * z.half) / step));
  for (let i = 0; i <= n; i++) {
    const t = (2 * z.half * i) / n;
    const r = z.r0 + ((z.r1 - z.r0) * t) / (2 * z.half);
    const c = addScaled(start, z.axis, t);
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
export function safetyConflicts(implants: Implant[], seg: LabelSource, imp: Implant, m: number, nerves: { name: string; d: number }[] = []): SafetyConflict[] {
  if (imp.pin) return [];
  const out: SafetyConflict[] = [];
  for (const n of nerves) if (n.d < m) out.push({ kind: 'nerve', with: `the nerve ${n.name}`, d: Math.max(0, n.d) });
  for (const o of implants) {
    if (o === imp || o.pin) continue;
    const d = implantGap(imp, o);
    if (d < 2 * m) out.push({ kind: 'implant', with: `implant ${o.name}`, d });
  }
  const root = rootInZone(seg, zoneOf(imp, m));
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

/** Radius of a cone at axial coordinate h (−half … half, r0 at −half). */
export const coneRadius = (half: number, r0: number, r1: number, h: number) => r0 + ((r1 - r0) * (h + half)) / (2 * half || 1);

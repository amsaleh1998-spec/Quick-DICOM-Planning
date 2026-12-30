// What a guide tube runs into: another tube, the surface it would sit on (an aligned intraoral
// scan), or a neighbouring tooth – a teeth segment of the CBCT, or a wax-up tooth other than the
// implant's own. Checked against the tube's outer cylinder; cached until the plan changes.

import type { App } from '../app';
import { isTeethClass } from '../ai/aiClasses';
import { Implant, tubeEnds } from '../implant';
import { scanWorld } from '../scans';
import { toothOfName } from '../teeth';
import { toothWorld } from '../waxup/waxup';
import { Vec3, addScaled, dot, sub } from '../math';
import { basisOf } from './tubeMesh';

export interface TubeCollision {
  kind: 'tube' | 'scan' | 'tooth';
  /** what it runs into, for messages */
  with: string;
}

/** A finite cylinder: bottom centre, unit axis, length and radius. */
export interface Cyl {
  a: Vec3;
  d: Vec3;
  h: number;
  r: number;
}

export function tubeCylinder(imp: Implant): Cyl | null {
  const e = tubeEnds(imp);
  return e && imp.tube ? { a: e.bottom, d: e.up, h: imp.tube.height, r: imp.tube.outer / 2 } : null;
}

/** Whether a point lies inside a cylinder (shrunk by `tol` so touching surfaces do not count). */
export function inCylinder(c: Cyl, x: number, y: number, z: number, tol = 0.05): boolean {
  const qx = x - c.a[0], qy = y - c.a[1], qz = z - c.a[2];
  const t = qx * c.d[0] + qy * c.d[1] + qz * c.d[2];
  if (t < tol || t > c.h - tol) return false;
  const rx = qx - t * c.d[0], ry = qy - t * c.d[1], rz = qz - t * c.d[2];
  const r = c.r - tol;
  return rx * rx + ry * ry + rz * rz < r * r;
}

/** Shortest distance between two segments p0-p1 and q0-q1. */
export function segmentDistance(p0: Vec3, p1: Vec3, q0: Vec3, q1: Vec3): number {
  const d1 = sub(p1, p0), d2 = sub(q1, q0), r = sub(p0, q0);
  const a = dot(d1, d1), e = dot(d2, d2), f = dot(d2, r);
  let s = 0, t = 0;
  if (a < 1e-12 && e < 1e-12) return Math.hypot(...r);
  if (a < 1e-12) t = Math.min(1, Math.max(0, f / e));
  else {
    const c = dot(d1, r);
    if (e < 1e-12) s = Math.min(1, Math.max(0, -c / a));
    else {
      const b = dot(d1, d2), den = a * e - b * b;
      s = den > 1e-12 ? Math.min(1, Math.max(0, (b * f - c * e) / den)) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = Math.min(1, Math.max(0, -c / a));
      } else if (t > 1) {
        t = 1;
        s = Math.min(1, Math.max(0, (b - c) / a));
      }
    }
  }
  const cp = addScaled(p0, d1, s), cq = addScaled(q0, d2, t);
  return Math.hypot(cp[0] - cq[0], cp[1] - cq[1], cp[2] - cq[2]);
}

/**
 * Whether two cylinders overlap: their surfaces are sampled (rings along each), and a sample of one
 * inside the other counts – exact enough for tubes a few mm long (0.25 mm steps).
 */
export function cylindersOverlap(c1: Cyl, c2: Cyl): boolean {
  // far apart: no
  if (segmentDistance(c1.a, addScaled(c1.a, c1.d, c1.h), c2.a, addScaled(c2.a, c2.d, c2.h)) >= c1.r + c2.r) return false;
  const inside = (p: Cyl, q: Cyl) => {
    const [e1, e2] = basisOf(p.d);
    const nh = Math.max(2, Math.ceil(p.h / 0.25)), na = Math.max(12, Math.ceil((2 * Math.PI * p.r) / 0.25));
    for (let i = 0; i <= nh; i++) {
      const c = addScaled(p.a, p.d, (p.h * i) / nh);
      // the surface, and (on the end faces) the area inside it
      for (const f of i === 0 || i === nh ? [1, 0.66, 0.33, 0] : [1])
        for (let j = 0; j < na; j++) {
          const t = (2 * Math.PI * j) / na;
          const x = addScaled(addScaled(c, e1, p.r * f * Math.cos(t)), e2, p.r * f * Math.sin(t));
          if (inCylinder(q, x[0], x[1], x[2], 0)) return true;
        }
    }
    return false;
  };
  return inside(c1, c2) || inside(c2, c1);
}

/** A cylinder's axis-aligned bounding box. */
function cylBox(c: Cyl): { min: Vec3; max: Vec3 } {
  const b = addScaled(c.a, c.d, c.h);
  const min: Vec3 = [0, 0, 0], max: Vec3 = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    const ext = c.r * Math.sqrt(Math.max(0, 1 - c.d[k] * c.d[k]));
    min[k] = Math.min(c.a[k], b[k]) - ext;
    max[k] = Math.max(c.a[k], b[k]) + ext;
  }
  return { min, max };
}

/** Any of these points (xyz…) inside the cylinder? */
function pointsInside(c: Cyl, pos: Float32Array): boolean {
  const { min, max } = cylBox(c);
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    if (x < min[0] || y < min[1] || z < min[2] || x > max[0] || y > max[1] || z > max[2]) continue;
    if (inCylinder(c, x, y, z)) return true;
  }
  return false;
}

/** Segments that are teeth: the automatic segmentation's teeth, or ones named so. */
export const isTeethSegment = (s: { name: string; ai?: { cls: number } }) => (s.ai ? isTeethClass(s.ai.cls) : false) || /\b(teeth|tooth|zahn|zähne|dent)/i.test(s.name);

/** Whether a teeth segment fills part of the cylinder (sampled at the label grid's spacing). */
function teethInside(app: App, c: Cyl): string | null {
  const seg = app.seg;
  const teeth = seg.segments.filter((s) => s.voxels && isTeethSegment(s));
  if (!teeth.length || !seg.labels) return null;
  const ids = new Set(teeth.map((s) => s.id));
  const step = Math.max(0.2, Math.min(...seg.gs) * 0.75);
  const [e1, e2] = basisOf(c.d);
  const r = c.r - 0.05;
  for (let t = 0.05; t <= c.h - 0.05; t += step)
    for (let x = -r; x <= r; x += step)
      for (let y = -r; y <= r; y += step) {
        if (x * x + y * y > r * r) continue;
        const p = addScaled(addScaled(addScaled(c.a, c.d, t), e1, x), e2, y);
        const l = seg.labelAt(p[0], p[1], p[2]);
        if (ids.has(l)) return teeth.find((s) => s.id === l)!.name;
      }
  return null;
}

/** Everything an implant's guide tube runs into. */
export function tubeCollisions(app: App, imp: Implant): TubeCollision[] {
  const c = tubeCylinder(imp);
  if (!c) return [];
  const out: TubeCollision[] = [];
  for (const o of app.implants) {
    if (o === imp) continue;
    const oc = tubeCylinder(o);
    if (oc && cylindersOverlap(c, oc)) out.push({ kind: 'tube', with: `the guide tube of ${o.name}` });
  }
  for (const s of app.scans) {
    if (!s.transform || s.kind === 'waxup' || s.kind === 'denture') continue;
    const w = scanWorld(s);
    if (w && pointsInside(c, w.pos)) out.push({ kind: 'scan', with: `the scan “${s.name}”` });
  }
  const own = toothOfName(imp.name);
  for (const t of app.wax.shown()) {
    if (t.fdi === own) continue;
    if (pointsInside(c, toothWorld(t).pos)) out.push({ kind: 'tooth', with: `tooth ${t.fdi} (wax-up)` });
  }
  const seg = teethInside(app, c);
  if (seg) out.push({ kind: 'tooth', with: `a tooth (${seg})` });
  return out;
}

/** A sentence for a list of collisions. */
export function collisionText(list: TubeCollision[]): string {
  return list.length ? `The guide tube runs into ${list.map((c) => c.with).join(', ')}.` : '';
}

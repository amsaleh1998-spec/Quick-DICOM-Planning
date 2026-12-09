// Anchor pins: what they come close to – a nerve, a tooth root, an implant – flagged the way
// implants near nerves are.

import type { App } from '../app';
import { Implant, apexOf, platformOf } from '../implant';
import { NERVE_SAFETY_MM } from '../nerve';
import { addScaled } from '../math';
import { basisOf } from './tubeMesh';
import { isTeethSegment, segmentDistance } from './collisions';

/** A pin closer than this to an implant or a tooth root is flagged (mm, surface to surface). */
export const PIN_SAFETY_MM = 1;

export interface PinWarning {
  kind: 'nerve' | 'root' | 'implant';
  /** what it comes close to */
  with: string;
  /** surface distance (mm; 0: touching or inside) */
  d: number;
}

/** The pins of a plan. */
export const pinsOf = (app: { implants: Implant[] }) => app.implants.filter((i) => i.pin);

/** Whether a teeth segment lies within `margin` of the pin's part in bone (sampled at the label grid). */
function nearRoot(app: App, pin: Implant, margin: number): string | null {
  const seg = app.seg;
  const teeth = seg.segments.filter((s) => s.voxels && isTeethSegment(s));
  if (!teeth.length || !seg.labels) return null;
  const ids = new Set(teeth.map((s) => s.id));
  const step = Math.max(0.2, Math.min(...seg.gs) * 0.75);
  const [e1, e2] = basisOf(pin.axis);
  const r = pin.diameter / 2 + margin;
  const tip = apexOf(pin);
  const depth = pin.pin?.depth ?? pin.length;
  for (let t = 0; t <= depth + margin; t += step)
    for (let x = -r; x <= r; x += step)
      for (let y = -r; y <= r; y += step) {
        if (x * x + y * y > r * r) continue;
        const p = addScaled(addScaled(addScaled(tip, pin.axis, -t + margin), e1, x), e2, y);
        const l = seg.labelAt(p[0], p[1], p[2]);
        if (ids.has(l)) return teeth.find((s) => s.id === l)!.name;
      }
  return null;
}

/** Everything a pin comes too close to. */
export function pinWarnings(app: App, pin: Implant): PinWarning[] {
  const out: PinWarning[] = [];
  for (const { nerve, d } of app.nerveDistances(pin)) if (d < NERVE_SAFETY_MM) out.push({ kind: 'nerve', with: nerve.name, d: Math.max(0, d) });
  for (const imp of app.implants) {
    if (imp === pin || imp.pin) continue;
    const d = segmentDistance(platformOf(pin), apexOf(pin), platformOf(imp), apexOf(imp)) - pin.diameter / 2 - imp.diameter / 2;
    if (d < PIN_SAFETY_MM) out.push({ kind: 'implant', with: `implant ${imp.name}`, d: Math.max(0, d) });
  }
  const root = nearRoot(app, pin, PIN_SAFETY_MM);
  if (root) out.push({ kind: 'root', with: `a tooth root (${root})`, d: 0 });
  return out;
}

/** A sentence for a pin's warnings. */
export function pinWarningText(list: PinWarning[]): string {
  return list.map((w) => (w.kind === 'root' ? `Within ${PIN_SAFETY_MM} mm of ${w.with}.` : `${w.d <= 0 ? 'Touches' : `${w.d.toFixed(1)} mm from`} ${w.kind === 'nerve' ? 'the nerve' : ''} ${w.with}.`.replace(/\s+/g, ' '))).join(' ');
}

// The dental arch as seen from occlusal, one circle per tooth with its FDI number outside the arch:
// the Implants panel's tooth chart (one jaw) and the Waxup panel's (both jaws, upper above with its
// front up, lower below with its front down). Patient right on the left, as in the panoramic.

import type { Jaw } from '../waxup/library';
import { TOOTH_WIDTH, jawTeeth } from '../teeth';

export interface ChartTooth {
  /** class(es) for its state, e.g. 'cur', 'taken', 'on', 'sel' */
  cls: string;
  /** shown on hover */
  title: string;
  /** reachable with Tab */
  focusable?: boolean;
  pressed?: boolean;
}

export interface ArchBox {
  /** left / top of the arch's box in the drawing, and its size */
  x: number;
  y: number;
  w: number;
  h: number;
  /** half-axes of the ellipse the teeth sit on */
  rx: number;
  ry: number;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/**
 * One jaw's teeth along an elliptical arch, spaced by their widths – set along its length (not its
 * angle), so that they sit as close at the front as at the sides. Each tooth also gets an invisible
 * hit area: as wide as its share of the arch and 48 units across it (an ellipse turned along the
 * arch's normal), so the click targets are as large as the drawing allows.
 */
export function archTeeth(jaw: Jaw, box: ArchBox, tooth: (fdi: number) => ChartTooth): string {
  const order = jawTeeth(jaw);
  // (drawn widths: halfway between the real ones and an even spacing, so the incisors' numbers have room)
  const w = order.map((t) => (TOOTH_WIDTH[jaw][(t % 10) - 1] + 8) / 2);
  const up = jaw === 'upper';
  const cx = box.x + box.w / 2;
  const cy = up ? box.y + box.h - 28 : box.y + 28;
  const span = Math.PI * 0.52;
  const N = 240;
  const at = (phi: number) => ({ x: cx + box.rx * Math.sin(phi), y: cy + (up ? -1 : 1) * box.ry * Math.cos(phi), phi });
  const len = [0];
  for (let k = 1; k <= N; k++) {
    const a = at(-span + (2 * span * (k - 1)) / N), b = at(-span + (2 * span * k) / N);
    len.push(len[k - 1] + Math.hypot(b.x - a.x, b.y - a.y));
  }
  const total = w.reduce((a, b) => a + b, 0);
  let acc = 0;
  const pos = order.map((_, i) => {
    const target = ((acc + w[i] / 2) / total) * len[N];
    acc += w[i];
    let k = 1;
    while (k < N && len[k] < target) k++;
    const f = (target - len[k - 1]) / Math.max(1e-6, len[k] - len[k - 1]);
    return at(-span + (2 * span * (k - 1 + f)) / N);
  });
  const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
  return order
    .map((t, i) => {
      const p = pos[i];
      const near = Math.min(i > 0 ? dist(p, pos[i - 1]) : Infinity, i < order.length - 1 ? dist(p, pos[i + 1]) : Infinity);
      const r = Math.max(4.5, near * 0.45);
      // number outside the arch
      const ox = Math.sin(p.phi), oy = (up ? -1 : 1) * Math.cos(p.phi);
      const lx = p.x + ox * (r + 9), ly = p.y + oy * (r + 9) + 3.5;
      const s = tooth(t);
      return (
        `<g class="tooth ${s.cls}" data-tooth="${t}" role="button" tabindex="${s.focusable === false ? -1 : 0}" aria-label="Tooth ${t}" aria-pressed="${!!s.pressed}"><title>${esc(s.title)}</title>` +
        `<ellipse class="hit" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" rx="${(near / 2).toFixed(1)}" ry="24" transform="rotate(${((Math.atan2(oy, ox) * 180) / Math.PI - 90).toFixed(1)} ${p.x.toFixed(1)} ${p.y.toFixed(1)})"/>` +
        `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${r.toFixed(1)}"/>` +
        `<text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="middle">${t}</text></g>`
      );
    })
    .join('');
}

// The demo's made-up lower-jaw scan: a realistic model to design guides on – crowns where the
// phantom has teeth (with cusps, widest above the gum), gaps between them, a gum line, and the
// edentulous space of the missing lower left first molar. An open surface (a scan), every edge
// between at most two triangles, of a scan's size.
import { describe, expect, it } from 'vitest';
import { demoLowerJaw } from '../../src/demoJaw';
import { PHANTOM_CREST, PHANTOM_TILT, phantomArch } from '../../src/phantom';

const jawP = demoLowerJaw();

/** Arch position, signed distance across it (+ buccal) and height above the crest of a world point. */
function archCoords() {
  const A = phantomArch();
  return (x: number, y: number, z: number) => {
    let best = Infinity, s = 0, side = 1;
    for (let a = 0; a + 1 < A.arch.length; a++) {
      const p = A.arch[a], q = A.arch[a + 1];
      const ex = q.x - p.x, ey = q.y - p.y;
      const t = Math.max(0, Math.min(1, ((x - p.x) * ex + (y - p.y) * ey) / (ex * ex + ey * ey)));
      const d2 = (x - p.x - t * ex) ** 2 + (y - p.y - t * ey) ** 2;
      if (d2 < best) (best = d2), (s = p.s + t * (q.s - p.s)), (side = y > A.yFront + A.k * (x - A.x0) ** 2 ? -1 : 1);
    }
    return { s, d: side * Math.sqrt(best), zc: z - PHANTOM_TILT * (y - 40) - PHANTOM_CREST };
  };
}

describe('demo lower-jaw scan', () => {
  it('is a scan-sized open surface without overlaps', async () => {
    const jaw = await jawP;
    const nt = jaw.idx.length / 3;
    expect(nt).toBeGreaterThan(150_000);
    expect(nt).toBeLessThan(400_000);
    const count = new Map<string, number>();
    for (let t = 0; t < jaw.idx.length; t += 3)
      for (let j = 0; j < 3; j++) {
        const a = jaw.idx[t + j], b = jaw.idx[t + ((j + 1) % 3)];
        const k = a < b ? `${a},${b}` : `${b},${a}`;
        count.set(k, (count.get(k) ?? 0) + 1);
      }
    let open = 0, over = 0;
    for (const c of count.values()) (c === 1 ? open++ : c > 2 ? over++ : 0);
    expect(over).toBe(0);
    expect(open).toBeGreaterThan(100); // (open at its lower edge, as a scan)
  }, 60_000);

  it('has crowns with cusps where the phantom has teeth, gaps between them, and the first molar missing', async () => {
    const jaw = await jawP;
    const at = archCoords();
    const P = jaw.pos;
    const pts: { s: number; d: number; zc: number }[] = [];
    for (let i = 0; i < P.length; i += 3) pts.push(at(P[i], P[i + 1], P[i + 2]));
    const top = (s0: number, s1: number, dmax = 3) => Math.max(...pts.filter((p) => p.s >= s0 && p.s <= s1 && Math.abs(p.d) < dmax).map((p) => p.zc));
    // every tooth rises 8–10 mm above the crest; the molars have cusps (their middle lower than their cusps)
    for (const t of jaw.teeth) {
      const h = top(t.s - t.w / 4, t.s + t.w / 4);
      expect(h, `tooth at ${t.s.toFixed(1)}`).toBeGreaterThan(8.3);
      expect(h).toBeLessThan(10.2);
      if (t.type >= 3) expect(top(t.s - 0.3, t.s + 0.3, 0.3)).toBeLessThan(h - 0.6);
    }
    // between neighbouring teeth the surface goes down to the gum (a gap, not a contact)
    const sorted = [...jaw.teeth].sort((a, b) => a.s - b.s);
    for (let k = 0; k + 1 < sorted.length; k++) {
      const a = sorted[k], b = sorted[k + 1];
      if (b.s - b.w / 2 - (a.s + a.w / 2) > 1) continue;
      const mid = (a.s + a.w / 2 + b.s - b.w / 2) / 2;
      expect(top(mid - 0.12, mid + 0.12, 0.8), `gap at ${mid.toFixed(1)}`).toBeLessThan(4.5);
    }
    // the missing lower left first molar: only gum there, a couple of mm over the crest
    expect(top(jaw.gap.s - 3, jaw.gap.s + 3)).toBeLessThan(2.5);
    expect(top(jaw.gap.s - 3, jaw.gap.s + 3)).toBeGreaterThan(0.8);
    // a crown is widest above the gum (its height of contour) and narrower towards it: an undercut
    const molar = jaw.teeth.find((t) => t.type === 6)!;
    const extent = (z0: number, z1: number) => Math.max(...pts.filter((p) => p.zc >= z0 && p.zc <= z1 && Math.abs(p.d) < 1 && Math.abs(p.s - molar.s) < molar.w).map((p) => Math.abs(p.s - molar.s)));
    expect(extent(2.7, 3.3) - extent(1.6, 2.0)).toBeGreaterThan(0.12);
  }, 60_000);
});

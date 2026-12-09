// Shared steps of the surgical guide's browser tests: a plan with an implant and a pin with guide
// tubes on a made-up scan; 3D screen points; the guide's state.
import { type Page } from '@playwright/test';
import { constants as zlibConstants, inflateSync } from 'node:zlib';
import { clickView, expect, importTestLibrary, openDemo, syntheticLowerScan } from './fixtures';

export async function plan(page: Page) {
  await openDemo(page);
  await page.keyboard.press('2');
  for (const [x, y] of [[0.22, 0.72], [0.27, 0.45], [0.38, 0.3], [0.5, 0.26], [0.62, 0.3], [0.73, 0.45], [0.78, 0.72]]) await clickView(page, 'planAxial', x, y);
  await page.keyboard.press('Enter');
  // an implant with a guide tube, and a pin with one
  await page.click('#btn-add-lower');
  await clickView(page, 'pano', 0.45, 0.55);
  await expect.poll(() => page.evaluate(() => window.app.implants.length)).toBe(1);
  await page.locator('#tube-box > summary').click();
  await page.check('#tube-on');
  await page.click('#btn-add-pin');
  await clickView(page, 'pano', 0.6, 0.5);
  await expect.poll(() => page.evaluate(() => window.app.implants.length)).toBe(2);
  await expect(page.locator('#tube-on-label')).toHaveText('Guide tube on this pin');
  await page.check('#tube-on');
  await expect.poll(() => page.evaluate(() => window.app.implants.filter((i: { tube?: unknown }) => i.tube).length)).toBe(2);
  await syntheticLowerScan(page);
}

/** An implant with a tube around a library sleeve, a library pin with its sleeve's tube, a made-up scan. */
export async function planWithSleeves(page: Page) {
  await openDemo(page);
  await importTestLibrary(page);
  await page.keyboard.press('2');
  for (const [x, y] of [[0.22, 0.72], [0.27, 0.45], [0.38, 0.3], [0.5, 0.26], [0.62, 0.3], [0.73, 0.45], [0.78, 0.72]]) await clickView(page, 'planAxial', x, y);
  await page.keyboard.press('Enter');
  await page.click('#btn-add-lower');
  await clickView(page, 'pano', 0.45, 0.55);
  await expect.poll(() => page.evaluate(() => window.app.implants.length)).toBe(1);
  await page.selectOption('#imp-brand', 'Testco');
  await page.selectOption('#imp-system', 'Taper TX');
  await page.selectOption('#imp-size', '4.5 × 10 mm');
  await page.locator('#tube-box > summary').click();
  await page.check('#tube-on');
  await expect.poll(() => page.locator('#tube-kind option').allTextContents()).toContain('Guided 5.0');
  await page.selectOption('#tube-kind', { label: 'Guided 5.0' });
  await page.click('#btn-add-pin');
  await clickView(page, 'pano', 0.6, 0.5);
  await expect.poll(() => page.evaluate(() => window.app.implants.length)).toBe(2);
  await expect(page.locator('#tube-on-label')).toHaveText('Guide tube on this pin');
  await page.check('#tube-on');
  await expect.poll(() => page.locator('#pin-kind option').allTextContents()).toContain('Fixation 2.0 (Ø2 × 20)');
  await page.selectOption('#pin-kind', { label: 'Fixation 2.0 (Ø2 × 20)' });
  await expect.poll(() => page.evaluate(() => window.app.implants.map((i: { tube?: { sleeve?: { name: string } } }) => i.tube?.sleeve?.name))).toEqual(['Guided 5.0', 'Pin sleeve 2.0']);
  await syntheticLowerScan(page);
}

/** Screen point (page pixels) of a world point in the 3D view. */
export async function screenOf(page: Page, w: number[]) {
  return page.evaluate((w) => {
    const a = window.app;
    const s = (a.view3d as unknown as { projectPoint(w: number[]): number[] | null }).projectPoint(w);
    const r = a.view3d.el.getBoundingClientRect();
    return { x: r.x + s![0], y: r.y + s![1] };
  }, w);
}

/** Tops of two crowns of the made-up scan, apart from each other (world). */
export const crownTops = (page: Page) =>
  page.evaluate(() => {
    const a = window.app;
    const sc = a.scans[a.scans.length - 1];
    const P = sc.mesh.pos;
    const up = a.frame[2];
    const tops: number[][] = [];
    const idx = [...Array(P.length / 3).keys()].sort((x, y) => P[y * 3] * up[0] + P[y * 3 + 1] * up[1] + P[y * 3 + 2] * up[2] - (P[x * 3] * up[0] + P[x * 3 + 1] * up[1] + P[x * 3 + 2] * up[2]));
    for (const i of idx) {
      const p = [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];
      if (tops.every((t) => Math.hypot(t[0] - p[0], t[1] - p[1], t[2] - p[2]) > 6)) tops.push(p);
      if (tops.length === 3) break;
    }
    return tops;
  });

export const guideVersion = (page: Page) => page.evaluate(() => (window.app.guideView.guide ? window.app.guideView.version : -1));
export const buildStatus = (page: Page) => page.locator('#guide-build-status');


/**
 * The built guide measured in the page: vertices under the passive model (more than 1 µm), vertices
 * inside a tube's bore, its pieces.
 */
export const measureGuide = (page: Page) =>
  page.evaluate(() => {
    const a = window.app;
    const g = a.guideDesigner.guide() as { pos: Float32Array; tag: Uint8Array; components: number } | null;
    const pm = a.guideDesigner.passive() as { frame: { U: number[]; V: number[]; W: number[] }; Hp: { u0: number; v0: number; h: number; nu: number; nv: number; H: Float32Array } };
    if (!g || !pm) return null;
    const { U, V, W } = pm.frame;
    const T = pm.Hp;
    const at = (u: number, v: number) => {
      const x = (u - T.u0) / T.h, y = (v - T.v0) / T.h;
      const i = Math.floor(x), j = Math.floor(y);
      if (i < 0 || j < 0 || i >= T.nu - 1 || j >= T.nv - 1) return -Infinity;
      const fx = x - i, fy = y - j;
      const c = [T.H[i + j * T.nu], T.H[i + 1 + j * T.nu], T.H[i + (j + 1) * T.nu], T.H[i + 1 + (j + 1) * T.nu]];
      if (c.some((q) => q === -Infinity)) return -Infinity;
      return c[0] * (1 - fx) * (1 - fy) + c[1] * fx * (1 - fy) + c[2] * (1 - fx) * fy + c[3] * fx * fy;
    };
    const dot = (p: number[], q: number[]) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
    let entered = 0;
    const P = g.pos;
    for (let i = 0; i < P.length; i += 3) {
      const p = [P[i], P[i + 1], P[i + 2]];
      const H = at(dot(p, U), dot(p, V));
      if (H !== -Infinity && dot(p, W) < H - 1e-3) entered++;
    }
    // the bores: each tube's axis and inner radius
    const bores = a.implants
      .filter((i: { tube?: unknown }) => i.tube)
      .map((imp: { center: number[]; axis: number[]; length: number; tube: { inner: number }; pin?: { depth: number } | null }) => ({ c: imp.center, d: imp.axis, r: imp.tube.inner / 2 }));
    let inBore = 0;
    for (let i = 0; i < P.length; i += 3)
      for (const b of bores) {
        const q = [P[i] - b.c[0], P[i + 1] - b.c[1], P[i + 2] - b.c[2]];
        const t = dot(q, b.d);
        if (Math.hypot(q[0] - t * b.d[0], q[1] - t * b.d[1], q[2] - t * b.d[2]) < b.r - 1e-3) inBore++;
      }
    return { entered, inBore, components: g.components, vertices: P.length / 3 };
  });

/** The text of a PDF (its deflated streams, inflated). */
export function pdfText(buf: Buffer): string {
  const s = buf.toString('latin1');
  let out = '';
  const re = /stream\r?\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const start = m.index + m[0].length;
    const end = s.indexOf('endstream', start);
    if (end < 0) break;
    try {
      out += inflateSync(buf.subarray(start, end), { finishFlush: zlibConstants.Z_SYNC_FLUSH }).toString('latin1');
    } catch {
      /* not deflated (images …) */
    }
    re.lastIndex = end + 'endstream'.length;
  }
  return out;
}

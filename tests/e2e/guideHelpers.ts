// Shared steps of the surgical guide's browser tests: a plan with an implant and a pin with guide
// tubes on the demo's lower-jaw scan; 3D screen points; the guide's state.
import { type Page } from '@playwright/test';
import { constants as zlibConstants, inflateSync } from 'node:zlib';
import { addDemoScan, clickView, expect, importTestLibrary, openDemo } from './fixtures';

/**
 * Places on the demo's lower-jaw scan (world, mm): the edentulous space (its centre on the crest),
 * and the tops of teeth along the arch (by arch position: 106 next to the gap mesially, 126 the
 * molar distal of it, then 99 and 91 further mesial, 28 a molar on the other side).
 */
export const JAW = {
  gap: [75.807, 54.767, 39.181],
  tooth: { 126: [80.72, 66.6, 49.18], 106: [73.93, 45.85, 47.7], 99: [71.06, 38.74, 47.15], 91: [66.65, 32.75, 47.1], 28: [27.87, 54.37, 48.27] } as Record<number, number[]>,
};

/**
 * The implant upright in the gap, its platform 0.5 mm under the crest; the pin (if any) on the
 * buccal side 15 mm mesial, tilted 30°, in the bone with its tube out over the gum (as in the unit
 * tests).
 */
export async function placeOnJaw(page: Page) {
  await page.evaluate((g) => {
    const a = window.app;
    const imp = a.implants.find((i: { pin?: unknown }) => !i.pin);
    imp.axis = [0, 0, -1];
    imp.center = [g[0], g[1], g[2] - 0.5 - imp.length / 2];
    const pin = a.implants.find((i: { pin?: unknown }) => i.pin);
    if (pin) {
      const n = [0.917, -0.4];
      const ax = [-0.5 * n[0], -0.5 * n[1], -0.866];
      // its tube's bottom at B (3 mm clear of the model), 17 mm out from its entry point
      const B = [74.955, 38.44, 47.436];
      const depth = pin.pin?.depth ?? pin.length;
      const entry = B.map((c, k) => c + ax[k] * 17);
      pin.axis = ax;
      pin.center = entry.map((c: number, k: number) => c - ax[k] * (pin.length / 2 - depth));
      if (pin.tube) pin.tube.offset = 17;
    }
    a.changed();
  }, JAW.gap);
}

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
  await placeOnJaw(page);
  await addDemoScan(page);
}

/** The implant alone, with a tube, on the demo scan. */
export async function planImplant(page: Page) {
  await openDemo(page);
  await page.keyboard.press('2');
  for (const [x, y] of [[0.22, 0.72], [0.27, 0.45], [0.38, 0.3], [0.5, 0.26], [0.62, 0.3], [0.73, 0.45], [0.78, 0.72]]) await clickView(page, 'planAxial', x, y);
  await page.keyboard.press('Enter');
  await page.click('#btn-add-lower');
  await clickView(page, 'pano', 0.45, 0.55);
  await expect.poll(() => page.evaluate(() => window.app.implants.length)).toBe(1);
  await page.locator('#tube-box > summary').click();
  await page.check('#tube-on');
  await placeOnJaw(page);
  await addDemoScan(page);
}

/** Go to a step of the guide designer (0 model … 5 export). */
export async function goStep(page: Page, n: number) {
  await page.click(`#guide-steps button[data-step="${n}"]`);
  await expect(page.locator(`.guide-step[data-step="${n}"]`)).toBeVisible();
}

/** The guide built and nothing pending. */
export async function settled(page: Page) {
  await page.waitForTimeout(300);
  await expect(page.locator('#guide-progress-row')).toBeHidden({ timeout: 120_000 });
  await expect.poll(() => page.evaluate(() => !!window.app.guideView.guide), { timeout: 120_000 }).toBe(true);
}

/** Click a world point in the 3D view. */
export async function click3d(page: Page, w: number[], opts: { button?: 'left' | 'right' } = {}) {
  const s = await screenOf(page, w);
  await page.mouse.click(s.x, s.y, opts);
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
  await placeOnJaw(page);
  await addDemoScan(page);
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

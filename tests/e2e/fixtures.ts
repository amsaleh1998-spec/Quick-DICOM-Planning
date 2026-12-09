// Shared helpers of the browser tests: generated test files, a page that fails the test on any
// script error, and small helpers to reach the app state.
import { test as base, expect, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeTestSeries } from '../../scripts/make-test-dicom.mjs';
import { abutmentMesh, implantMesh, makeTestImplantLibrary } from '../../scripts/make-test-implant-library.mjs';
import { stlBytes, tubeMesh } from '../../src/stl';
import type { Vec3 } from '../../src/math';

const dir = join(tmpdir(), `qdp-e2e-${process.pid}`);

/** The synthetic DICOM series (50 slices, made-up patient TEST^Loader) as files on disk. */
export function dicomFiles(): string[] {
  const d = join(dir, 'dicom');
  mkdirSync(d, { recursive: true });
  return makeTestSeries().map((f) => {
    const p = join(d, f.name);
    writeFileSync(p, f.data);
    return p;
  });
}

/** The made-up implant library (brand Testco) as a .qdplib file on disk. */
export function implantLibraryFile(library = 1): string {
  mkdirSync(dir, { recursive: true });
  const p = join(dir, `testco-implant-library-v${library}.qdplib`);
  writeFileSync(p, makeTestImplantLibrary({ library }));
  return p;
}

/** A mesh (vertex lists) as STL bytes, optionally moved: x' = R x + t. */
function meshStl(m: { pos: number[][]; idx: number[][] }, name: string, R: number[][] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]], t: number[] = [0, 0, 0]) {
  const p = m.pos.map((v) => [0, 1, 2].map((k) => R[k][0] * v[0] + R[k][1] * v[1] + R[k][2] * v[2] + t[k]));
  return stlBytes(Float32Array.from(m.idx.flatMap((f) => f.flatMap((i) => p[i]))), name);
}

/**
 * Made-up implant and abutment STL files laid out as the library creator (and the build script)
 * read them: Testco/Implants/Creator CX/<d x L mm>.stl, Testco/Abutments/Creator CX/<name>.stl.
 * "4 x 12 mm.stl" is not in the library frame: on its side, its platform 20 mm away from the origin.
 */
export function implantStlFolder(): string {
  const root = join(dir, 'stl-folder');
  const imp = join(root, 'Testco', 'Implants', 'Creator CX');
  const ab = join(root, 'Testco', 'Abutments', 'Creator CX');
  mkdirSync(imp, { recursive: true });
  mkdirSync(ab, { recursive: true });
  for (const [d, L] of [[4, 10], [4.5, 10], [5, 12]]) writeFileSync(join(imp, `${d} x ${L} mm.stl`), meshStl(implantMesh(d, L), `${d}x${L}`));
  // on its side (the axis along +y), moved
  writeFileSync(join(imp, '4 x 12 mm.stl'), meshStl(implantMesh(4, 12), '4x12', [[1, 0, 0], [0, 0, 1], [0, -1, 0]], [5, 20, -3]));
  // (an ASCII name: the test browser's folder upload does not read non-ASCII file names; “17 deg” reads as 17°)
  writeFileSync(join(ab, 'Angled 17 deg GH3.stl'), meshStl(abutmentMesh(3, 17), 'abutment'));
  return root;
}

/** Import the test implant library (kept in the browser for the rest of the test). */
export async function importTestLibrary(page: Page, library = 1) {
  await page.setInputFiles('#lib-input', implantLibraryFile(library));
  await page.waitForFunction((v) => !!document.getElementById('lib-status')?.textContent?.includes(`Version ${v} · imported`), library);
}

/** A small arch-shaped surface (a tube along a U) as an STL file, like an intraoral scan. */
export function archStl(name = 'upper-arch.stl'): string {
  mkdirSync(dir, { recursive: true });
  const path: Vec3[] = [];
  for (let t = 0; t <= 1.0001; t += 0.05) {
    const a = Math.PI * (1 - t);
    path.push([25 * Math.cos(a), 20 * Math.sin(a), 2 * Math.sin(3 * a)]);
  }
  const p = join(dir, name);
  writeFileSync(p, stlBytes(tubeMesh(path, 3, 16), 'arch'));
  return p;
}

declare global {
  interface Window {
    // the app instance (exposed by the page for tests and debugging)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    app: any;
  }
}

export const test = base.extend<{ errors: string[] }>({
  errors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('dialog', (d) => void d.accept());
      // The 3D view renders up to 900,000 pixels a frame; with no graphics card (as on the test
      // machines) that is most of the tests' time, and no test looks at those pixels – picking and
      // dragging work on the geometry. Render it small in the tests.
      await page.addInitScript(() => {
        const id = setInterval(() => {
          const v3d = (window as unknown as { app?: { view3d?: { constructor: { pixelBudget: number } } } }).app?.view3d;
          if (!v3d) return;
          v3d.constructor.pixelBudget = 120_000;
          clearInterval(id);
        }, 20);
      });
      await use(errors);
      expect(errors, 'no script errors in the page').toEqual([]);
    },
    { auto: true },
  ],
});
export { expect };

/** Point at a fraction of a view: `view` is a property path of the app, e.g. 'planAxial' or 'crossViews.1'. */
export async function inView(page: Page, view: string, fx: number, fy: number): Promise<[number, number]> {
  // a view moving to a new tile (e.g. the axial view growing while a curve is drawn) is pointed at where it lands;
  // the layout follows a change on the next frame, so let that frame pass first
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.waitForFunction((path) => {
    const v = path.split('.').reduce((o, k) => o[k], window.app);
    return !(v.el as HTMLElement).getAnimations().some((a) => a.playState === 'running');
  }, view);
  const r = await page.evaluate((path) => {
    const v = path.split('.').reduce((o, k) => o[k], window.app);
    const b = (v.el as HTMLElement).getBoundingClientRect();
    return [b.x, b.y, b.width, b.height];
  }, view);
  return [r[0] + r[2] * fx, r[1] + r[3] * fy];
}

export async function clickView(page: Page, view: string, fx: number, fy: number) {
  const [x, y] = await inView(page, view, fx, fy);
  await page.mouse.click(x, y);
}

/** Open the demo volume from the start screen. */
export async function openDemo(page: Page) {
  await page.goto('./');
  await page.click('[data-act="demo"]');
  await page.waitForFunction(() => !!window.app.vol);
}

/**
 * A made-up intraoral scan of the lower jaw, made in the page along the panoramic curve: a gum ridge
 * 1.5 mm above the first implant's platform with crowns every 8 mm (a gap at the implants), leaning
 * buccally, aligned
 * (in the CBCT's coordinates). Returns the scan's id.
 */
export async function syntheticLowerScan(page: Page): Promise<number> {
  return page.evaluate(() => {
    const a = window.app;
    const curve = a.curve!;
    const F = a.frame, O = a.O;
    const imp = a.implants.find((i: { pin?: unknown }) => !i.pin) ?? a.implants[0];
    const P = imp.center.map((c: number, k: number) => c - (imp.axis[k] * imp.length) / 2);
    const q = [P[0] - O[0], P[1] - O[1], P[2] - O[2]];
    const c0 = q[0] * F[2][0] + q[1] * F[2][1] + q[2] * F[2][2] + 1.5;
    const sImps = a.implants.map((i: { center: number[] }) => {
      const r = [i.center[0] - O[0], i.center[1] - O[1], i.center[2] - O[2]];
      return curve.nearest(r[0] * F[0][0] + r[1] * F[0][1] + r[2] * F[0][2], r[0] * F[1][0] + r[1] * F[1][1] + r[2] * F[1][2]).s;
    });
    const L = curve.length;
    const ds = 0.4, dt = 0.4, T = 7;
    const ns = Math.floor(L / ds), nt = Math.round((2 * T) / dt);
    const pos: number[] = [];
    for (let i = 0; i <= ns; i++) {
      const s = i * ds;
      const cp = curve.at(s);
      for (let j = 0; j <= nt; j++) {
        const t = -T + j * dt;
        const h = 1.5 * Math.cos((Math.PI * t) / (2 * T));
        // crowns every 8 mm, none within 5 mm of an implant, leaning buccally (an undercut under
        // their buccal side when the guide comes straight down)
        const k = Math.round(s / 8);
        const sc = k * 8;
        let crown = 0;
        if (!sImps.some((x: number) => Math.abs(x - sc) < 5)) {
          const e = 1 - ((s - sc) / 3.6) ** 2 - (t / 4.2) ** 2;
          if (e > 0) crown = 6 * Math.sqrt(e);
        }
        const tt = t + 0.45 * crown;
        const fa = cp.p[0] + cp.n[0] * tt, fb = cp.p[1] + cp.n[1] * tt, fc = c0 + h + crown;
        pos.push(O[0] + fa * F[0][0] + fb * F[1][0] + fc * F[2][0], O[1] + fa * F[0][1] + fb * F[1][1] + fc * F[2][1], O[2] + fa * F[0][2] + fb * F[1][2] + fc * F[2][2]);
      }
    }
    const idx: number[] = [];
    for (let i = 0; i < ns; i++)
      for (let j = 0; j < nt; j++) {
        const v = i * (nt + 1) + j;
        idx.push(v, v + 1, v + nt + 1, v + 1, v + nt + 2, v + nt + 1);
      }
    const id = 900 + a.scans.length;
    a.scans.push({
      id,
      name: 'Lower jaw (made up)',
      kind: 'lower',
      fileName: 'lower.stl',
      mesh: { pos: Float32Array.from(pos), idx: Uint32Array.from(idx), col: null },
      transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0],
      placement: { method: 'original' },
      color: [178, 210, 242],
      vertexColors: false,
      opacity: 1,
      visible: true,
    });
    a.changed();
    return id;
  });
}

/**
 * Open the Guide panel, unlocked: the module is behind a password while it is under development
 * (unlocked, it stays so until the tab is closed – also across reloads).
 */
export async function openGuide(page: Page) {
  await page.click('button[data-panel="guide"]');
  await expect(page.locator('#panel-guide')).toBeVisible();
  if (await page.locator('#guide-lock').isVisible()) {
    await page.fill('#guide-lock-pw', '2255');
    await page.press('#guide-lock-pw', 'Enter');
  }
  await expect(page.locator('#guide-main')).toBeVisible();
}

/** The demo's made-up lower-jaw scan (Scans panel → Demo scan), aligned; returns its id. */
export async function addDemoScan(page: Page): Promise<number> {
  if (!(await page.locator('#panel-scans').isVisible())) await page.click('button[data-panel="scans"]');
  await page.click('#btn-demo-scan');
  await expect.poll(() => page.evaluate(() => window.app.scans.some((s: { fileName: string }) => s.fileName === 'demo-lower-jaw.stl')), { timeout: 60_000 }).toBe(true);
  return page.evaluate(() => window.app.scans.find((s: { fileName: string }) => s.fileName === 'demo-lower-jaw.stl').id);
}

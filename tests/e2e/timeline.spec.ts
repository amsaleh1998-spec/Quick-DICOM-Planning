// Several CBCTs of one patient: added as files, aligned on a jaw or by hand, switched with [ and ],
// undone, turned with the open one, saved and opened again. The scans are made up (the demo's jaws).
import { type Page } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeTestSeries } from '../../scripts/make-test-dicom.mjs';
import { applyV } from '../../src/affine';
import { DEMO_CYST, type FollowUpSpec, demoFollowUp } from '../../src/demoFollowUp';
import type { Vec3 } from '../../src/math';
import { createPhantom } from '../../src/phantom';
import { readZip } from '../../src/zip';
import { expect, test } from './fixtures';

const STILL: FollowUpSpec = { nod: 0, turn: 0, tilt: 0, shift: [0, 0, 0], open: 0, cyst: 2, gain: 1, offset: 0, noise: 30, spacing: 0.65 };
const LATER: FollowUpSpec = { ...STILL, nod: 5, turn: -4, tilt: 2, shift: [3, -3, 2], open: 3, cyst: 3.5, gain: 0.9, offset: 40 };
const LAST: FollowUpSpec = { ...STILL, nod: -4, turn: 3, tilt: -2, shift: [-2, 2, 3], open: 2, cyst: 5 };

let first: string[], later: string[], last: string[], stranger: string[], top: string[];
/** from this height (mm) the scan `top` begins: above the lower teeth */
const TOP_FROM = 53.3;
const truth: Record<string, ReturnType<typeof demoFollowUp>> = {};

test.beforeAll(() => {
  const phantom = createPhantom();
  const dir = join(tmpdir(), `qdp-timeline-${process.pid}`);
  const series = (key: string, spec: FollowUpSpec, studyDate: string, no: number, patient?: { name: string; id: string }, from = 0) => {
    const f = (truth[key] = demoFollowUp(phantom, spec));
    const { vol } = f, sp = spec.spacing;
    const d = join(dir, key);
    mkdirSync(d, { recursive: true });
    const at = (v: number) => Math.round(v / sp);
    // (`from`: a small field of view that begins this far up)
    const k0 = at(from);
    return makeTestSeries({
      cols: vol.nx, rows: vol.ny, slices: vol.nz - k0, ps: sp, dz: sp, studyDate, prefix: key, uid: `1.2.826.0.1.3680043.8.498.7${no}`,
      description: `Made-up ${key}`, patient,
      voxel: (x: number, y: number, z: number) => vol.data[((at(z) + k0) * vol.ny + at(y)) * vol.nx + at(x)],
    } as unknown as Parameters<typeof makeTestSeries>[0]).map((s) => {
      const p = join(d, s.name);
      writeFileSync(p, s.data);
      return p;
    });
  };
  first = series('first', STILL, '20240310', 1);
  later = series('later', LATER, '20240912', 2);
  last = series('last', LAST, '20250315', 3);
  stranger = series('stranger', LAST, '20250315', 4, { name: 'Other^Person', id: 'PAT-9' });
  top = series('top', LATER, '20241101', 5, undefined, TOP_FROM);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => ((window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined));
  await page.goto('./');
  await page.setInputFiles('#file-input', first);
  await page.waitForFunction(() => !!window.app.vol);
  await page.click('#rail [data-panel="timeline"]');
});

/** Wait for the automatic alignment. */
async function aligned(page: Page) {
  await expect(page.locator('#fu-result')).toContainText('bone surface', { timeout: 60_000 });
  await expect(page.locator('.fu-busy')).toBeHidden();
}
async function addOn(page: Page, files: string[], jaw: 'upper' | 'lower') {
  await page.setInputFiles('#tl-files', files);
  await page.click(`.fu-jaws [data-how="${jaw}"]`, { timeout: 30_000 });
  await aligned(page);
  await expect(page.locator('#fu-result')).toContainText(jaw === 'upper' ? 'Maxilla on maxilla' : 'Mandible on mandible');
  await page.click('#fu-keep');
  await expect(page.locator('.fu-window')).toHaveCount(0);
}
/** How far (mm) follow-up `i` puts the cyst from its place in the open CBCT. */
async function cystOff(page: Page, i: number, key: string) {
  const T = (await page.evaluate((k) => window.app.times.followUps[k].T, i)) as Parameters<typeof applyV>[0];
  // where the cyst is in the follow-up's own world: from its true position
  const own = inverse(truth[key].lower, DEMO_CYST);
  const p = applyV(T, own);
  return Math.hypot(...p.map((x, k) => x - DEMO_CYST[k]));
}
/** The point that a rigid transform brings to p. */
function inverse(T: ArrayLike<number>, p: Vec3): Vec3 {
  const d = [p[0] - T[3], p[1] - T[7], p[2] - T[11]];
  return [0, 1, 2].map((c) => T[c] * d[0] + T[4 + c] * d[1] + T[8 + c] * d[2]) as Vec3;
}

test('follow-ups are aligned on the chosen jaw and switched with the brackets', async ({ page }) => {
  test.setTimeout(150_000);
  await expect(page.locator('.timeline-bar')).toBeHidden();
  // adding asks for a folder first; Enter opens it – also while the curve is being drawn, which Enter ends otherwise
  expect(await page.evaluate(() => !!window.app.drawing)).toBe(true);
  // (listening before the key is pressed: started together, the event can be missed)
  const asked = page.waitForEvent('filechooser', { timeout: 30_000 });
  await page.click('#btn-tl-add');
  await expect(page.locator('.follow-up .primary')).toHaveText('Folder…');
  await expect(page.locator('.fu-folder')).toBeFocused();
  await page.keyboard.press('Enter');
  expect(await (await asked).element().getAttribute('id')).toBe('tl-folder');
  await expect(page.locator('.follow-up')).toHaveCount(0);
  expect(await page.evaluate(() => !!window.app.drawing)).toBe(true);
  // the later one first: they are put in order by date
  await addOn(page, last, 'lower');
  await addOn(page, later, 'lower');
  await expect(page.locator('.tl-chip b')).toHaveText(['T0', 'T1', 'T2']);
  await expect(page.locator('.tl-chip span')).toHaveText(['2024-03-10', '+6 months', '+1 year']);
  expect(await cystOff(page, 0, 'last')).toBeLessThan(0.5);
  expect(await cystOff(page, 1, 'later')).toBeLessThan(0.5);
  await expect(page.locator('.tl-chip.on b')).toHaveText('T1');

  // [ and ]: the same place in another CBCT; they stop at the ends
  await page.keyboard.press(']');
  await expect(page.locator('.tl-chip.on b')).toHaveText('T2');
  await page.keyboard.press(']');
  await expect(page.locator('.tl-chip.on b')).toHaveText('T2');
  await expect(page.locator('#status-msg')).toContainText('T2 is the last CBCT');
  await page.keyboard.press('[');
  await page.keyboard.press('[');
  await expect(page.locator('.tl-chip.on b')).toHaveText('T0');
  // the cyst (radius 2, 3.5, 5 mm): bone 3 and 4.3 mm from its centre goes one after the other
  const at = (d: number) => page.evaluate(([x, y, z, r]) => window.app.times.valueAt([x, y, z - r]), [...DEMO_CYST, d]);
  const soft = 200;
  const seen: boolean[][] = [];
  for (let i = 0; i < 3; i++) {
    seen.push([(await at(2.6)) < soft, (await at(3.9)) < soft]);
    await page.keyboard.press(']');
  }
  expect(seen).toEqual([[false, false], [true, false], [true, true]]);
  // … also with the focus on a slider, but not while a name is typed
  await page.locator('#tl-name').fill('One year');
  await page.keyboard.press('[');
  await expect(page.locator('.tl-chip.on b')).toHaveText('T2');
  await page.locator('#tl-name').fill('One year');
  await page.keyboard.press('Enter');
  await expect(page.locator('.tl-chip b')).toHaveText(['T0', 'T1', 'One year']);

  // a ruler belongs to the CBCT it was made on
  await page.evaluate(() => {
    const a = window.app;
    a.addMeasurement('plane', [30, 40, 25]).b = [30, 47, 25];
    a.changed();
  });
  await expect(page.locator('#tl-list li').nth(2)).toContainText('7.0 mm');
  expect(await page.evaluate(() => window.app.measurements.map((m: unknown) => window.app.measurementShown(m)))).toEqual([true]);
  await page.keyboard.press('[');
  expect(await page.evaluate(() => window.app.measurements.map((m: unknown) => window.app.measurementShown(m)))).toEqual([false]);

  // turning the open CBCT and applying it takes the others along
  await page.keyboard.press(']');
  const [cyst, id] = await page.evaluate(async (p) => {
    const a = window.app;
    a.X = [...p];
    a.rotateAroundView(0, [0, 0, 1], 0.15);
    await a.applyCropAndRotation(() => {});
    a.changed();
    return [a.X, a.times.shownId];
  }, DEMO_CYST);
  expect(id).toBeGreaterThan(0);
  expect(Math.hypot(...DEMO_CYST.map((x, k) => x - cyst[k]))).toBeGreaterThan(1);
  const near = (d: number) => page.evaluate(([x, y, z, r]) => window.app.times.valueAt([x, y, z - r]), [...cyst, d]);
  expect([(await near(2.6)) < soft, (await near(3.9)) < soft]).toEqual([true, true]);

  // saved with the project, and there again
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.click('#btn-save-project')]);
  const file = test.info().outputPath('timeline.qdp');
  await dl.saveAs(file);
  const T = await page.evaluate(() => window.app.times.followUps.map((f: { T: number[] }) => Array.from(f.T)));
  await page.goto('./');
  await page.setInputFiles('#project-input', file);
  await page.waitForFunction(() => window.app.times.followUps.length === 2, null, { timeout: 60_000 });
  await expect(page.locator('.tl-chip b')).toHaveText(['T0', 'T1', 'One year']);
  await expect(page.locator('.tl-chip.on b')).toHaveText('T0');
  expect(await page.evaluate(() => window.app.times.followUps.map((f: { T: number[] }) => Array.from(f.T)))).toEqual(T);
  await page.keyboard.press(']');
  expect([(await near(2.6)) < soft, (await near(3.9)) < soft]).toEqual([true, false]);
  // … the ruler still on the last one only
  const ruler = () => page.evaluate(() => window.app.measurements.map((m: unknown) => window.app.measurementShown(m)));
  expect(await ruler()).toEqual([false]);
  await page.keyboard.press(']');
  await expect.poll(ruler).toEqual([true]);
});

test('another jaw, by hand, undo, and what does not fit', async ({ page }) => {
  test.setTimeout(150_000);
  // another patient's data: said before anything is added
  await page.setInputFiles('#tl-files', stranger);
  await expect(page.locator('.fu-warn')).toContainText('Is this the same patient?');
  await expect(page.locator('.fu-warn')).toContainText('PAT-9');
  await page.keyboard.press('Escape');
  await expect(page.locator('.follow-up')).toHaveCount(0);
  expect(await page.evaluate(() => window.app.times.active)).toBe(false);
  // the same scan again
  await page.setInputFiles('#tl-files', first);
  await expect(page.locator('.fu-warn')).toContainText('the same scan as T0');
  await page.click('.fu-cancel');

  // two dates in the files: both are offered
  await page.setInputFiles('#tl-files', [...first, ...later]);
  await expect(page.locator('.fu-studies li')).toHaveCount(2);
  await expect(page.locator('.fu-studies input').first()).not.toBeChecked(); // (already open)
  await page.click('.fu-go');
  await page.click('.follow-up [data-how="hand"]');
  await expect(page.locator('#fu-result')).toContainText('Move the new CBCT');
  await expect(page.locator('.fu-busy')).toBeHidden({ timeout: 30_000 });
  // drag in the axial slice, arrow keys, undo
  const T = () => page.evaluate(() => Array.from((document.querySelector('.modal-backdrop') as unknown as { fu: { T: number[] } }).fu.T));
  const start = await T();
  const box = (await page.locator('.fu-pane').first().boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 30, y + 10, { steps: 4 });
  await page.mouse.up();
  const dragged = await T();
  expect(dragged[3] - start[3]).toBeGreaterThan(3);
  expect(dragged[11]).toBeCloseTo(start[11], 6);
  await page.keyboard.press('Shift+ArrowLeft');
  expect((await T())[3]).toBeCloseTo(dragged[3] - 1, 5);
  await page.click('#fu-undo');
  expect((await T())[3]).toBeCloseTo(dragged[3], 6);
  await page.click('#fu-undo');
  expect(await T()).toEqual(start);
  // turned around the crosshair
  await page.click('[data-tool="turn"]');
  await page.mouse.move(x + 80, y);
  await page.mouse.down();
  await page.mouse.move(x + 80, y + 12, { steps: 4 });
  await page.mouse.up();
  expect(Math.abs((await T())[1])).toBeGreaterThan(0.05);
  await page.click('#fu-undo');
  // from there onto the maxilla
  await page.click('[data-fine="upper"]');
  await aligned(page);
  await expect(page.locator('#fu-result')).toContainText('Maxilla on maxilla');
  const own = inverse(truth.later.upper, [31, 48, 66]);
  const p = applyV((await T()) as Parameters<typeof applyV>[0], own);
  expect(Math.hypot(p[0] - 31, p[1] - 48, p[2] - 66)).toBeLessThan(0.5);
  await page.click('#fu-keep');
  await expect(page.locator('#tl-list li')).toHaveCount(2);
  await expect(page.locator('#tl-list')).toContainText('aligned on the maxilla');

  // the editing tools work on the open CBCT: it is shown for them
  await expect(page.locator('.tl-chip.on b')).toHaveText('T1');
  await page.evaluate(() => window.app.setSegTool('brush'));
  await expect(page.locator('.tl-chip.on b')).toHaveText('T0');
  await page.evaluate(() => window.app.setSegTool(null));

  // align it again, on the other jaw; cancel keeps it as it was
  await page.keyboard.press(']');
  const kept = await page.evaluate(() => Array.from(window.app.times.followUps[0].T));
  await page.click('#btn-tl-align');
  await expect(page.locator('.fu-busy')).toBeHidden({ timeout: 30_000 });
  await page.click('.fu-window [data-jaw="lower"]');
  await aligned(page);
  await page.click('#fu-cancel');
  expect(await page.evaluate(() => Array.from(window.app.times.followUps[0].T))).toEqual(kept);

  // removed and brought back
  await page.click('#btn-tl-remove');
  await expect(page.locator('.timeline-bar')).toBeHidden();
  await page.keyboard.press('Control+z');
  await expect(page.locator('.timeline-bar')).toBeVisible();
  expect(await page.evaluate(() => Array.from(window.app.times.followUps[0].T))).toEqual(kept);

  // an automatic segmentation is of the open CBCT: shown when it is done
  await page.keyboard.press(']');
  await expect(page.locator('.tl-chip.on b')).toHaveText('T1');
  await page.evaluate(() => {
    const a = window.app, n = a.seg.nx * a.seg.ny * a.seg.nz;
    a.applyAiSegmentation({ cls: new Uint8Array(n), margin: new Uint8Array(n), counts: [n, 0, 0, 0, 0, 0] }, 'made-up');
  });
  await expect(page.locator('.tl-chip.on b')).toHaveText('T0');
});

test('a scan that shows one jaw only says so, and aligns on the jaw it has', async ({ page }) => {
  test.setTimeout(150_000);
  const T = () => page.evaluate(() => Array.from((document.querySelector('.modal-backdrop') as unknown as { fu: { T: number[] } }).fu.T));
  await page.setInputFiles('#tl-files', top);
  // the mandible is asked for, and the scan begins above the lower teeth
  await page.click('.fu-jaws [data-how="lower"]', { timeout: 30_000 });
  await expect(page.locator('#fu-result')).toContainText(/Too little of the mandible is in both scans|No match found on the mandible/, { timeout: 60_000 });
  await expect(page.locator('#fu-result')).toContainText('Try the maxilla');
  await expect(page.locator('.fu-busy')).toBeHidden();
  // … nothing was moved: still middle on middle, unturned
  const before = await T();
  expect([before[0], before[5], before[10]]).toEqual([1, 1, 1]);
  await page.locator('.sa-tabs[aria-label="Align automatically on"] button', { hasText: 'Maxilla' }).click();
  await aligned(page);
  await expect(page.locator('#fu-result')).toContainText('Maxilla on maxilla');
  // a point of the upper jaw comes to lie where it is in the open CBCT
  const at = Math.round(TOP_FROM / LATER.spacing) * LATER.spacing;
  const P: Vec3 = [52, 30, 66];
  const own = inverse(truth.top.upper, P);
  const p = applyV((await T()) as Parameters<typeof applyV>[0], [own[0], own[1], own[2] - at]);
  expect(Math.hypot(...p.map((x, k) => x - P[k]))).toBeLessThan(0.5);
  await page.click('#fu-keep');
  await expect(page.locator('.fu-window')).toHaveCount(0);
  await expect(page.locator('#panel-timeline')).toContainText('aligned on the maxilla');
});

/** The DICOM series in an exported ZIP, by folder, each opened on its own – with its values at patient positions. */
async function series(page: Page, path: string, at: Vec3[]) {
  const dir = `${path}-unpacked`, byFolder = new Map<string, string[]>();
  const b = readFileSync(path);
  for (const [name, data] of await readZip(b.buffer.slice(b.byteOffset, b.byteOffset + b.length) as ArrayBuffer)) {
    const [, folder, file] = name.split('/');
    mkdirSync(join(dir, folder), { recursive: true });
    writeFileSync(join(dir, folder, file), data);
    byFolder.set(folder, [...(byFolder.get(folder) ?? []), join(dir, folder, file)]);
  }
  const read = async ([folder, files]: [string, string[]]) => {
    const p = await page.context().newPage();
    await p.goto('./');
    await p.setInputFiles('#file-input', files);
    await p.waitForFunction(() => !!window.app.vol);
    const v = await p.evaluate((list) => {
      const v = window.app.vol!, A = v.info.patientAffine!;
      const uid = (t: string) => v.info.meta!.find((m: { tag: string }) => m.tag === t)?.value;
      const values = list.map((q: number[]) => {
        const d = [q[0] - A[3], q[1] - A[7], q[2] - A[11]];
        return v.sample([0, 1, 2].map((c) => A[c] * d[0] + A[4 + c] * d[1] + A[8 + c] * d[2]) as [number, number, number]);
      });
      return { dims: v.dims as number[], affine: A, name: v.info.patientName, id: v.info.patientId, frame: uid('0020,0052'), study: uid('0020,000D'), values };
    }, at);
    await p.close();
    return { folder, ...v };
  };
  return Promise.all([...byFolder].map(read));
}

test('the aligned CBCTs are exported as DICOM in the open one’s coordinates', async ({ page }) => {
  test.setTimeout(150_000);
  await expect(page.locator('#btn-tl-export')).toBeHidden();
  await addOn(page, stranger, 'lower'); // (filed under another name and ID)
  const points: Vec3[] = [[30, 48, 25], [52, 21, 28], [73, 48, 25], [40, 40, 45], [60, 30, 20]];
  // what the app shows of the follow-up there, on the follow-up's own grey scale
  const shown = await page.evaluate((list) => list.map((p: number[]) => window.app.times.valueAt(p)), points);

  // from the panel: all on one grid
  await page.click('#btn-tl-export');
  await expect(page.locator('.export-timeline [data-id]')).toHaveCount(2);
  await expect(page.locator('#et-size')).toContainText('2 CBCTs');
  const grid = (await page.locator('#et-size').innerText()).match(/(\d+) × (\d+) × (\d+)/)!.slice(1).map(Number);
  await page.check('#et-who');
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 90_000 }), page.click('#et-go')]);
  expect(dl.suggestedFilename()).toMatch(/_aligned_DICOM\.zip$/);
  await expect(page.locator('#status-msg')).toContainText('Exported T0, T1 as DICOM');
  const A = await page.evaluate(() => window.app.vol!.info.patientAffine!);
  const at = points.map((p) => applyV(A, p));
  const [a, b] = await series(page, (await dl.path())!, at);
  expect([a.folder, b.folder]).toEqual(['T0_20240310', 'T1_20250315']);
  expect(a.dims).toEqual(grid);
  expect(b.dims).toEqual(grid);
  b.affine.forEach((x: number, i: number) => expect(x).toBeCloseTo(a.affine[i], 5));
  // the same patient and the same frame of reference, another study
  expect([b.name, b.id]).toEqual([a.name, a.id]);
  expect(b.frame).toBe(a.frame);
  expect(b.study).not.toBe(a.study);
  // the follow-up shows at each place of the open CBCT what the app shows there
  b.values.forEach((v, i) => expect(Math.abs(v - shown[i])).toBeLessThan(120));

  // from the Export menu: the follow-up alone, its own voxels
  await page.click('#btn-export-menu');
  await page.click('#btn-export-dicom');
  await page.uncheck('.export-timeline [data-id="0"]');
  await page.check('[name="et-how"][value="own"]');
  await expect(page.locator('#et-area')).toBeDisabled();
  await expect(page.locator('#et-size')).toContainText('1 CBCT ');
  const [dl2] = await Promise.all([page.waitForEvent('download', { timeout: 90_000 }), page.click('#et-go')]);
  const own = await series(page, (await dl2.path())!, at);
  expect(own.map((v) => v.folder)).toEqual(['T1_20250315']);
  expect([...own[0].dims].sort()).toEqual([...truth.stranger.vol.dims].sort());
  expect(own[0].id).toBe('PAT-9');
  own[0].values.forEach((v, i) => expect(Math.abs(v - shown[i])).toBeLessThan(5));
});

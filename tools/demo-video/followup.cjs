// The timeline (follow-up CBCTs of one patient), scene by scene (see scenes.cjs for the implant demo
// and dual.cjs for the dual scan): a CBCT is opened and its panoramic curve drawn, a second CBCT of
// the same patient is added and aligned on the maxilla by the app, the two are compared slice for
// slice, and both are exported as DICOM in the same coordinates.

const path = require('path');
const fs = require('fs');
const { plan } = require('./lib/plan-followup.cjs');

const series = (cfg, name) => { const d = path.join(cfg.dataDir, name); return fs.readdirSync(d).filter((f) => f.endsWith('.dcm')).sort().map((f) => path.join(d, f)); };
const loadedIdle = (page) => page.evaluate(() => !!window.app.vol && document.getElementById('loading').classList.contains('hidden'));
const viewRect = (page, view) => page.evaluate((view) => { const b = view.split('.').reduce((o, k) => o[k], window.app).el.getBoundingClientRect(); return [b.x, b.y, b.width, b.height]; }, view);
const TILES = [['pano', 'pano'], ['cs1', 'crossViews.0'], ['cs2', 'crossViews.1'], ['cs3', 'crossViews.2'], ['tang', 'tang'], ['plan3d', 'view3d'], ['planAxialTile', 'planAxial']];
const tiles = async (st) => { for (const [name, v] of TILES) await st.rect(name, await viewRect(st.page, v)); await st.rect('viewport', '#viewport'); };
/** A point of the panoramic: `s` mm along the curve, at the height of its level line. */
const panoAt = (page, s) => page.evaluate((s) => { const a = window.app, v = a.pano, b = v.el.getBoundingClientRect(); return [b.x + v.xOf(s ?? a.crossS(1)), b.y + v.yOf(a.focusC)]; }, s);
const smooth = (t) => t * t * (3 - 2 * t);

/** The first CBCT is dropped on the welcome screen; its details (the study's date) in the header. */
async function topen(st, cfg) {
  st.begin('topen');
  await st.rect('dropzone', '.start-drop');
  const desk = [st.W + 150, st.H - 170]; // beside the window: where the folder comes from
  await st.page.mouse.move(st.W - 4, st.H - 4);
  st.x = desk[0];
  st.y = desk[1];
  await st.hold(0.9);
  const zone = await st.point('.start-drop');
  await st.dragFiles(series(cfg, plan.first), desk, [zone[0] + 30, zone[1] + 10], { dur: 1.2, label: plan.first });
  st.mark('topen.dropped');
  await st.realtime(loadedIdle, { label: 'load', every: 120 });
  st.mark('topen.loaded');
  await st.rect('viewport', '#viewport');
  await st.rect('chip', '#patient-chip');
  await st.hold(1.0);
  // the scan's details: when it was made
  await st.click('#patient-chip', { after: 0.5 });
  st.mark('topen.details');
  await st.rect('details', '#pop-patient');
  await st.moveTo({ sel: '#pop-patient', fx: 0.78, fy: 0.42 }, { dur: 0.5 });
  await st.hold(2.4);
  await st.click('#patient-chip', { dur: 0.5, after: 0.2 });
  st.mark('topen.closed');
  await st.hold(0.5);
  st.log.info = { ...(st.log.info ?? {}), study: await st.page.evaluate(() => document.getElementById('patient-date').textContent) };
  console.log('  header:', st.log.info.study);
}

/** Plan: up to the upper teeth, the panoramic curve clicked along the maxillary arch, the section line to the molars. */
async function tcurve(st) {
  st.begin('tcurve');
  const page = st.page;
  // (a CBCT opens in Plan, ready for the curve; after a session in Reorient: the Plan tab first)
  if (await page.evaluate(() => window.app.mode !== 'plan')) await st.click('.tabs [data-mode="plan"]');
  await st.hold(0.5);
  const r = await viewRect(page, 'planAxial');
  await st.rect('planArea', r);
  await st.rect('planTiles', '#viewport');
  st.mark('tcurve.open');
  await st.moveTo([r[0] + r[2] * 0.52, r[1] + r[3] * 0.56], { dur: 0.6 });
  await st.wheel(plan.levelNotches, { dur: 1.8 });
  st.mark('tcurve.level');
  await st.hold(0.5);
  const pts = await page.evaluate((arch) => { const v = window.app.planAxial, b = v.el.getBoundingClientRect(); return arch.map((ab) => { const q = v.fromAB(ab); return [b.x + q[0], b.y + q[1]]; }); }, plan.arch);
  for (const [i, p] of pts.entries()) await st.click(p, { dur: i ? 0.3 : 0.55, after: 0.06 });
  st.mark('tcurve.clicked');
  await st.key('Enter', { after: 0 });
  st.mark('tcurve.drawn');
  await st.hold(1.8);
  st.mark('tcurve.settled');
  await tiles(st);
  const c = await page.evaluate(() => (window.app.curve ? +window.app.curve.length.toFixed(1) : null));
  console.log('  curve:', c, 'mm, level', await page.evaluate(() => +window.app.focusC.toFixed(1)));
  if (!c) throw new Error('no curve');
  // the section line to the upper right molars
  const from = await panoAt(page), to = await panoAt(page, plan.stops[0]);
  await st.moveTo(from, { dur: 0.8 });
  await st.hold(0.3);
  await st.press();
  await st.frame();
  await st.dragMove([from, to], { dur: 1.8, ease: smooth });
  await st.release();
  st.mark('tcurve.molars');
  await st.hold(1.2);
}

/** Timeline panel -> Add a CBCT…: the second CBCT's folder, which jaw should match. */
async function tadd(st, cfg) {
  st.begin('tadd');
  const page = st.page;
  await tiles(st);
  await st.click('#rail [data-panel="timeline"]', { after: 0.6 });
  await st.rect('sidebar', '#sidebar');
  await st.rect('panel', '#panel-timeline');
  st.mark('tadd.panel');
  await st.hold(0.5);
  await st.click('#btn-tl-add', { after: 0.6 });
  st.mark('tadd.source');
  await st.rect('sourceDialog', await page.evaluate(() => { const b = document.querySelector('.fu-folder').closest('.modal').getBoundingClientRect(); return [b.x, b.y, b.width, b.height]; }));
  await st.hold(0.6);
  // the folder is chosen in the system's dialog (not part of the page: the edit shows a picture of one)
  const chooser = page.waitForEvent('filechooser', { timeout: 30_000 });
  await st.click('.fu-folder', { after: 0 });
  await (await chooser).setFiles(path.join(cfg.dataDir, plan.second));
  st.mark('tadd.chosen');
  await st.realtime((page) => page.evaluate(() => !!document.querySelector('.fu-jaws')), { label: 'second', every: 150 });
  st.mark('tadd.jaws');
  await st.rect('jawDialog', await page.evaluate(() => { const b = document.querySelector('.fu-jaws').closest('.modal').getBoundingClientRect(); return [b.x, b.y, b.width, b.height]; }));
  st.log.info = { ...(st.log.info ?? {}), jaws: await page.evaluate(() => document.querySelector('.fu-jaws').closest('.modal').textContent.replace(/\s+/g, ' ').trim().slice(0, 260)) };
  console.log('  jaw dialog:', st.log.info.jaws);
  await st.moveTo({ sel: '.fu-jaws [data-how="upper"]', fx: 0.5, fy: 0.5 }, { dur: 0.9 });
  await st.hold(1.6);
}

/** Maxilla to maxilla: the app finds the position; the three slices are scrolled to check it; added to the timeline. */
async function talign(st) {
  st.begin('talign');
  const page = st.page;
  await st.click('.fu-jaws [data-how="upper"]', { after: 0 });
  st.mark('talign.start');
  await st.realtime((page) => page.evaluate(() => { const b = document.querySelector('.modal.fu-window .fu-busy'); return !!b && !b.classList.contains('hidden'); }), { label: 'prepare', every: 150, timeout: 120_000 });
  await st.rect('alignWindow', '.modal.fu-window');
  await st.rect('alignPanes', '.modal.fu-window .fu-panes');
  await st.realtime((page) => page.evaluate(() => document.querySelector('.modal.fu-window .fu-busy').classList.contains('hidden') && document.getElementById('fu-result').textContent.length > 5), { label: 'align', every: 250, timeout: 900_000 });
  st.mark('talign.aligned');
  st.log.info = { ...(st.log.info ?? {}), aligned: await page.evaluate(() => document.getElementById('fu-result').textContent) };
  console.log('  aligned:', st.log.info.aligned);
  await st.rect('alignResult', '#fu-result');
  await st.hold(1.2);
  // through the slices: the two scans on each other
  const panes = await page.evaluate(() => [...document.querySelectorAll('.modal.fu-window .fu-pane')].map((e) => { const b = e.getBoundingClientRect(); return [b.x, b.y, b.width, b.height]; }));
  for (const [i, n] of [[0, 14], [1, -12], [2, 10]]) {
    const p = panes[i];
    await st.moveTo([p[0] + p[2] * 0.5, p[1] + p[3] * 0.55], { dur: 0.6 });
    await st.wheel(n, { dur: 1.2 });
    await st.wheel(-n, { dur: 1.2 });
    await st.hold(0.2);
  }
  st.mark('talign.checked');
  await st.hold(0.3);
  await st.click('#fu-keep', { after: 0 });
  await st.realtime((page) => page.evaluate(() => !document.querySelector('.modal.fu-window') && window.app.times.points().length > 1 && document.getElementById('loading').classList.contains('hidden')), { label: 'added', every: 150 });
  st.mark('talign.added');
  await tiles(st);
  await st.rect('timeBar', '.timeline-bar');
  await st.rect('panel', '#panel-timeline');
  await st.rect('sidebar', '#sidebar');
  await st.moveTo({ sel: '#tl-list', fx: 0.7, fy: 0.75 }, { dur: 0.8 });
  await st.hold(2.0);
  console.log('  timeline:', await page.evaluate(() => JSON.stringify(window.app.times.points().map((p) => ({ label: p.label, date: p.vol.info.studyDate, on: p.followUp?.on })))));
}

/** [ and ]: the first CBCT and the second at the same place, at the molars and a little further along the arch. */
async function tcompare(st) {
  st.begin('tcompare');
  const page = st.page;
  await tiles(st);
  await st.rect('timeBar', '.timeline-bar');
  const shown = () => page.evaluate(() => window.app.times.shownPoint()?.label ?? '');
  const sw = async (k, hold) => {
    await st.key(k, { after: 0 });
    st.log.events.push({ i: st.log.frames.length, type: 'time', label: await shown() });
    await st.hold(hold);
  };
  // first with the chips of the bar, so that it is seen where the switch is
  const chips = await page.evaluate(() => [...document.querySelectorAll('.timeline-bar button')].filter((b) => /^T\d/.test(b.textContent.trim())).map((b) => { const r = b.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }));
  await st.click(chips[0], { dur: 0.8, after: 0 });
  st.log.events.push({ i: st.log.frames.length, type: 'time', label: await shown() });
  st.mark('tcompare.first');
  await st.hold(1.6);
  await st.click(chips[1], { dur: 0.4, after: 0 });
  st.log.events.push({ i: st.log.frames.length, type: 'time', label: await shown() });
  await st.hold(1.4);
  // then with the keys, looking at the sections
  const cs = await viewRect(page, 'crossViews.1');
  await st.moveTo([cs[0] + cs[2] * 0.5, cs[1] + cs[3] * 0.86], { dur: 0.8 });
  st.mark('tcompare.close');
  await st.hold(0.8);
  for (const [k, h] of [['[', 2.0], [']', 2.0], ['[', 1.6], [']', 2.0]]) await sw(k, h);
  st.mark('tcompare.second');
  // further along the arch: the floor of the sinus
  const from = await panoAt(page), to = await panoAt(page, plan.stops[1]);
  await st.moveTo(from, { dur: 0.8 });
  await st.hold(0.2);
  await st.press();
  await st.frame();
  await st.dragMove([from, to], { dur: 1.3, ease: smooth });
  await st.release();
  st.mark('tcompare.moved');
  await st.hold(0.5);
  const tg = await viewRect(page, 'tang');
  await st.moveTo([tg[0] + tg[2] * 0.2, tg[1] + tg[3] * 0.86], { dur: 0.8 });
  st.mark('tcompare.sinus');
  await st.hold(0.6);
  for (const [k, h] of [['[', 2.0], [']', 2.0], ['[', 1.6], [']', 2.2]]) await sw(k, h);
  st.mark('tcompare.end');
  await st.hold(0.4);
}

/** Export aligned DICOM…: both CBCTs in the coordinates of the first, a folder each in one ZIP. */
async function texport(st, cfg) {
  st.begin('texport');
  const page = st.page;
  await st.rect('sidebar', '#sidebar');
  await st.rect('panel', '#panel-timeline');
  await st.rect('exportButton', '#btn-tl-export');
  await st.click('#btn-tl-export', { dur: 0.9, after: 0.6 });
  st.mark('texport.dialog');
  await st.rect('exportDialog', await page.evaluate(() => { const b = document.getElementById('et-go').closest('.modal').getBoundingClientRect(); return [b.x, b.y, b.width, b.height]; }));
  await st.moveTo({ sel: '#et-go', fx: -3.2, fy: -9.6 }, { dur: 0.7 });
  await st.hold(2.6);
  const got = page.waitForEvent('download', { timeout: 900_000 });
  await st.click('#et-go', { dur: 0.8, after: 0 });
  st.mark('texport.go');
  let file = null;
  got.then(async (dl) => { file = dl.suggestedFilename(); await dl.saveAs(path.join(cfg.outDir, 'export.zip')); });
  await st.realtime(() => Promise.resolve(!!file && fs.existsSync(path.join(cfg.outDir, 'export.zip'))).then((ok) => ok && page.evaluate(() => /Exported/.test(document.getElementById('status-msg').textContent))), { label: 'export', every: 250, timeout: 900_000 });
  st.mark('texport.done');
  await st.rect('status', '#status-msg');
  st.log.info = { ...(st.log.info ?? {}), exported: file, status: await page.evaluate(() => document.getElementById('status-msg').textContent) };
  console.log('  exported:', file, '|', st.log.info.status);
  await st.moveTo({ sel: '#status-msg', fx: 0.5, fy: -1.6 }, { dur: 0.8 });
  await st.hold(2.0);
}

module.exports = { topen, tcurve, tadd, talign, tcompare, texport };

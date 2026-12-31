// Planning report (PDF): an overview of the planning views, the implant list and one page per
// implant with its data and the views centred on it (cross-sections, axial, tangential, 3D,
// panoramic). Made in the browser (jsPDF, loaded when a report is made).

import type { jsPDF as JsPdf } from 'jspdf';
import { formatDicomDate, formatPatientName } from '../dicomMeta';
import { Implant, abutmentLabel, apexOf, apicalDiameterOf, isTapered, platformOf } from '../implant';
import { addScaled } from '../math';
import { findModel } from '../implantLibrary';
import type { View } from '../views/View';
import { deliverFile } from './save';
import { setMode } from './layout';
import { app, hideLoading, setStatus, showLoading } from './shell';
import { testingUnlocked } from './testingLock';

const PAGE = { w: 297, h: 210, m: 7 };
const BAND = { y: 34, h: 9 };
const FOOT_Y = 193;
const INK: [number, number, number] = [24, 30, 40];
const MUTED: [number, number, number] = [110, 118, 132];
const BAND_FILL: [number, number, number] = [222, 227, 235];
const FOOT_FILL: [number, number, number] = [19, 26, 38];

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
async function settle() {
  await nextFrame();
  await nextFrame();
  await new Promise((r) => setTimeout(r, 120));
  // every view's image for what it shows now (the panoramic is computed in workers)
  for (let t = 0; t < 100 && !app.views.every((v) => v.ready); t++) await nextFrame();
}

const mm = (v: number, d = 2) => `${v.toFixed(d)} mm`;

/** What the report says about an implant: label / value rows in sections. */
/** The surgical guide's part of the report: its design, and each export with its seat offsets. */
export function guideSections(): { title: string; rows: [string, string][] }[] {
  const g = app.guidePlan;
  // (the guide module is locked while it is under development: its plan is not reported)
  if (!g || !testingUnlocked()) return [];
  const base = g.base ? (g.base.kind === 'scan' ? `Intraoral scan: ${app.scans.find((s) => s.id === g.base!.id)?.name ?? '(removed)'}` : `Segment ${g.base.id}`) : '–';
  const tilt = g.path ? `${((Math.acos(Math.min(1, Math.abs(g.path[2]))) * 180) / Math.PI).toFixed(1)}° from the scan's z axis` : '–';
  const design: [string, string][] = [
    ['Type', g.type === 'shell' ? 'Shell guide' : g.type === 'frame' ? 'Frame guide' : 'Not chosen'],
    ['Sits on', base],
    ['Offset (clearance)', `${g.offset.toFixed(2)} mm`],
    ['Path of insertion', tilt],
  ];
  // (a plan saved by an earlier version is brought up to date when the designer loads; until then, what it holds)
  const n = <T,>(a: T[] | undefined) => (a ?? []).length;
  if (g.type === 'frame')
    design.push(
      ['Contact surfaces', `${n(g.teeth)} teeth clicked (${(g.depth ?? 3).toFixed(1)} mm below the cusps), ${n(g.paint)} painted strokes, ${(g.contactThickness ?? 2).toFixed(1)} mm thick`],
      ['Bars', g.bar && 'width' in g.bar ? `${g.bar.width.toFixed(1)} × ${g.bar.height.toFixed(1)} mm (width × height), along the arch` : '–'],
    );
  if (g.type === 'shell') design.push(['Margin', `${g.margin.length} points`], ['Thickness', `${g.thickness.toFixed(1)} mm`]);
  design.push(['Housings', `wall ${(g.wall ?? 1.2).toFixed(1)} mm round each tube`]);
  design.push(['Finishing', `${n(g.crossBars)} bars by hand, ${n(g.windows)} inspection windows, ${n(g.strokes)} freeform strokes`]);
  const out = [{ title: 'Design', rows: design }];
  const ex = g.exports ?? [];
  if (!ex.length) out.push({ title: 'Exports', rows: [['', 'Not exported yet.']] });
  for (const e of ex.slice(-3).reverse())
    out.push({
      title: `Exported ${new Date(e.date).toLocaleString()}`,
      rows: [
        ['File', e.file],
        ['Coordinates', e.coords],
        ['Mesh', `${e.triangles.toLocaleString()} triangles, ${e.watertight ? 'watertight' : 'NOT watertight'}`],
        ...e.seats.map(
          (s) =>
            [`${s.name} (${s.kind === 'bore' ? 'bore' : `${s.kind} sleeve`})`, `nominal Ø${s.nominal.toFixed(2)}, offset ${s.offset >= 0 ? '+' : '-'}${Math.abs(s.offset).toFixed(2)} mm on the diameter, exported Ø${(s.nominal + s.offset).toFixed(2)} mm`] as [string, string],
        ),
      ],
    });
  return out;
}

export function implantSections(imp: Implant): { title: string; rows: [string, string][] }[] {
  const out: { title: string; rows: [string, string][] }[] = [];
  const model = imp.lib ? findModel(imp.lib.id) : null;
  if (imp.pin) {
    // an anchor pin: its size and depth, its tube, what it comes close to
    out.push({
      title: 'Anchor pin',
      rows: [
        ['Type', imp.pin.lib ? `${imp.pin.lib.name} (implant library)` : 'Custom'],
        ['Diameter', mm(imp.diameter)],
        ['Length', mm(imp.length)],
        ['Depth in bone', mm(imp.pin.depth)],
      ],
    });
  } else if (model) {
    out.push({
      title: 'Implant',
      rows: [
        ['Library range', model.brand.name],
        ['System', model.system.name],
        ['Size', model.size.label],
        ['Length', mm(model.size.L)],
        ['Diameter', mm(model.size.d)],
        ['Length in bone (measured)', mm(imp.length)],
        ['Widest / apex Ø (measured)', `${imp.diameter.toFixed(2)} / ${apicalDiameterOf(imp).toFixed(2)} mm`],
      ],
    });
  } else {
    out.push({
      title: 'Implant',
      rows: [
        ['Type', isTapered(imp) ? 'Generic, tapered' : 'Generic, cylindrical'],
        ['Length', mm(imp.length)],
        ['Diameter (platform)', mm(imp.diameter)],
        ...(isTapered(imp) ? ([['Diameter (apex)', mm(apicalDiameterOf(imp))]] as [string, string][]) : []),
      ],
    });
  }
  const ab = imp.abutment;
  if (!imp.pin) out.push({
    title: 'Abutment',
    rows: ab
      ? [
          ...(ab.lib
            ? ([
                ['Type', `${ab.lib.name} (from the implant library)`],
                ['Angulation', `${ab.angle}°`],
                ['Gingival height', mm(ab.gingivalHeight, 1)],
                ['Rotation (0° = buccal)', `${ab.rotation}°`],
                ...(app.hexFollowsAbutment(imp) ? [['Implant hex', 'Place it turned to match the planned multi-unit direction: the plan depends on it']] : []),
              ] as [string, string][])
            : ([
                ['Type', `Generic MUA, ${ab.angle ? `angled ${ab.angle}°` : 'straight 0°'}`],
                ['Gingival height', mm(ab.gingivalHeight, 1)],
                ...(ab.angle ? ([['Rotation (0° = buccal)', `${ab.rotation}°`]] as [string, string][]) : []),
              ] as [string, string][])),
        ]
      : [['Type', 'None']],
  });
  const t = imp.tube;
  if (t) {
    const hits = app.tubeCollisions(imp);
    out.push({
      title: 'Guide tube',
      rows: [
        ...(t.sleeve
          ? ([
              ['Type', `Built around the sleeve ${t.sleeve.name} (implant library)`],
              ['Sleeve', `bore ${mm(t.sleeve.inner, 2)}, outer ${mm(t.sleeve.outer, 2)}, ${mm(t.sleeve.height, 1)} high`],
              ['Seat diameter (nominal)', mm(t.inner, 2)],
            ] as [string, string][])
          : ([
              ['Type', 'Custom (bore in the guide)'],
              ['Bore diameter', mm(t.inner, 2)],
            ] as [string, string][])),
        ['Outer diameter', mm(t.outer, 2)],
        ['Height', mm(t.height, 1)],
        [imp.pin ? 'Pin entry (bone) to tube bottom' : 'Implant platform to tube bottom', mm(t.offset, 1)],
        ...(hits.length ? ([['Collision', `runs into ${hits.map((h) => h.with).join(', ')}`]] as [string, string][]) : []),
      ],
    });
  }
  const pos: [string, string][] = [
    ['Jaw', app.implantJaw(imp) === 'upper' ? 'Maxilla' : 'Mandible'],
    ['Inclination from vertical', `${app.implantTilt(imp).toFixed(1)}°`],
  ];
  if (ab) {
    const d = app.prostheticAxis(imp);
    const up = app.frame[2];
    const t = (Math.acos(Math.min(1, Math.abs(d[0] * up[0] + d[1] * up[1] + d[2] * up[2]))) * 180) / Math.PI;
    pos.push(['Abutment axis from vertical', `${t.toFixed(1)}°`]);
  }
  for (const r of app.angleTable()) {
    if (r.a !== imp && r.b !== imp) continue;
    const other = r.a === imp ? r.b : r.a;
    pos.push([`Angle to ${other.name}`, `${r.implant.toFixed(1)}°${r.abutment !== null ? ` (abutments ${r.abutment.toFixed(1)}°)` : ''}`]);
  }
  const lim = imp.pin ? 2 : app.nerveLimit();
  for (const { nerve, d } of app.nerveDistances(imp)) pos.push([`Distance to ${nerve.name}`, d <= 0 ? 'touches the nerve!' : `${mm(d, 1)}${d < lim ? ` (< ${lim} mm)` : ''}`]);
  if (!imp.pin && app.safety.on) {
    const hits = app.safetyConflicts(imp);
    const m = app.safety.mm;
    pos.push([
      `Safety margin (${mm(m, 1)})`,
      hits.length
        ? hits
            .map((h) =>
              h.kind === 'root'
                ? `${h.with} inside it`
                : h.kind === 'nerve'
                  ? `${h.d <= 0 ? 'touches' : mm(h.d, 1)} ${h.d <= 0 ? '' : 'from '}${h.with}: inside it`
                  : `${mm(h.d, 1)} from ${h.with} (< ${mm(2 * m, 1)}: the margins overlap)`,
            )
            .join('; ')
        : 'clear',
    ]);
  }
  if (imp.pin) for (const w of app.pinWarnings(imp).filter((x) => x.kind !== 'nerve')) pos.push(['Close to', `${w.with}${w.d > 0 ? ` (${mm(w.d, 1)})` : ''} < 1 mm`]);
  out.push({ title: 'Position', rows: pos });
  return out;
}

/** Overview: every planning view where it is on screen, as one image. */
function captureLayout(): HTMLCanvasElement | null {
  const layout = app.planAxial.el.parentElement;
  if (!layout) return null;
  const L = layout.getBoundingClientRect();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const c = document.createElement('canvas');
  c.width = Math.round(L.width * dpr);
  c.height = Math.round(L.height * dpr);
  const g = c.getContext('2d')!;
  g.fillStyle = '#0b0f17';
  g.fillRect(0, 0, c.width, c.height);
  for (const v of app.views) {
    if (!v.visible || v.el.parentElement !== layout) continue;
    const img = v.capture();
    if (!img) continue;
    const r = v.el.getBoundingClientRect();
    g.drawImage(img, (r.x - L.x) * dpr, (r.y - L.y) * dpr, r.width * dpr, r.height * dpr);
  }
  return c;
}

/** Aspect ratios (width / height) of the image boxes on an implant page. */
const SQUARE = 1;
const WIDE = 2.03;

/**
 * One view for an implant page: enlarged to the whole layout while it is drawn, then cut to the
 * box's shape – around the implant (`around`: how much of the view, from the implant's length or
 * a width in mm when it is seen end-on), or the middle of the view (`whole`).
 */
async function shot(v: View, imp: Implant, aspect: number, how: 'along' | 'endOn' | 'whole'): Promise<HTMLCanvasElement | null> {
  const wasMax = v.el.classList.contains('max');
  if (!wasMax) app.toggleMaximize(v, false);
  await settle();
  const c = v.capture();
  const W = v.el.clientWidth, H = v.el.clientHeight;
  let cx = W / 2, cy = H / 2, h = H;
  if (how !== 'whole') {
    const a = v.screenPoint(platformOf(imp)), b = v.screenPoint(apexOf(imp));
    if (a && b) {
      cx = (a[0] + b[0]) / 2;
      cy = (a[1] + b[1]) / 2;
      if (how === 'along') h = Math.max(Math.hypot(a[0] - b[0], a[1] - b[1]) * 2.6, 140);
      else {
        // seen from above: 36 mm across
        const e = v.screenPoint(addScaled(imp.center, app.frame[0], 18));
        h = e ? Math.max(2 * Math.hypot(e[0] - cx, e[1] - cy), 140) : H;
      }
    }
  }
  if (!wasMax) app.toggleMaximize(v, false);
  if (!c) return null;
  // the crop, in the view and then in the captured image
  h = Math.min(h, H, W / aspect);
  const w = h * aspect;
  const x0 = Math.min(Math.max(0, cx - w / 2), W - w), y0 = Math.min(Math.max(0, cy - h / 2), H - h);
  const k = c.width / Math.max(1, W);
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(w * k));
  out.height = Math.max(1, Math.round(h * k));
  out.getContext('2d')!.drawImage(c, x0 * k, y0 * k, w * k, h * k, 0, 0, out.width, out.height);
  return out;
}

interface ImplantShots {
  imp: Implant;
  cross: (HTMLCanvasElement | null)[];
  axial: HTMLCanvasElement | null;
  tang: HTMLCanvasElement | null;
  v3d: HTMLCanvasElement | null;
  pano: HTMLCanvasElement | null;
}

/** Make the report (resolves to the PDF bytes). */
export async function makeReport(progress: (f: number, text: string) => void): Promise<ArrayBuffer> {
  const vol = app.vol!;
  // the planning layout with every view in its cell; put back afterwards
  const saved = {
    mode: app.mode,
    maxed: app.views.find((v) => v.el.classList.contains('max')) ?? null,
    selected: app.selectedId,
    s: app.s,
    focusC: app.focusC,
    tang: app.tangAngle,
    time: app.times.shownId,
    overlay: app.times.overlay,
  };
  app.times.overlay = false;
  app.times.shownId = 0; // (the report shows the CBCT the plan is made on)
  const shots: ImplantShots[] = [];
  let overview: HTMLCanvasElement | null = null;
  try {
    if (app.mode !== 'plan') setMode('plan');
    if (saved.maxed) app.toggleMaximize(saved.maxed, false);
    await settle();
    progress(0.05, 'Capturing the views…');
    overview = captureLayout();
    const list = app.implants.filter((i) => !i.hidden);
    for (let k = 0; k < list.length; k++) {
      const imp = list[k];
      progress(0.1 + (0.7 * k) / Math.max(1, list.length), `Capturing ${imp.name}…`);
      app.selectImplant(imp.id, true);
      app.tangAngle = 0;
      app.changed();
      await settle();
      const cross: (HTMLCanvasElement | null)[] = [];
      for (const v of app.crossViews) cross.push(await shot(v, imp, SQUARE, 'along'));
      shots.push({
        imp,
        cross,
        axial: await shot(app.planAxial, imp, SQUARE, 'endOn'),
        tang: await shot(app.tang, imp, WIDE, 'along'),
        v3d: await shot(app.view3d, imp, SQUARE, 'whole'),
        pano: await shot(app.pano, imp, WIDE, 'whole'),
      });
    }
  } finally {
    app.selectImplant(saved.selected, false);
    app.s = saved.s;
    app.focusC = saved.focusC;
    app.tangAngle = saved.tang;
    app.times.shownId = saved.time;
    app.times.overlay = saved.overlay;
    if (saved.maxed) app.toggleMaximize(saved.maxed, false);
    if (saved.mode !== 'plan') setMode(saved.mode);
    app.changed();
  }

  progress(0.85, 'Writing the PDF…');
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4', compress: true });
  const info = vol.info;
  const patient = {
    name: formatPatientName(info.patientName) || '–',
    birth: formatDicomDate(info.birthDate) || '–',
    id: info.patientId?.trim() || '–',
  };
  const printed = new Date();
  const pages: ((pdf: JsPdf) => void)[] = [];

  // overview
  pages.push((pdf) => {
    frame(pdf, 'Overview');
    if (overview) image(pdf, overview, PAGE.m, BAND.y + BAND.h + 3, PAGE.w - 2 * PAGE.m, FOOT_Y - (BAND.y + BAND.h + 3) - 3);
  });
  // implant list
  pages.push((pdf) => {
    frame(pdf, 'Implant list');
    implantTable(pdf);
  });
  // the surgical guide: its design and the offsets it was exported with
  const guide = guideSections();
  if (guide.length)
    pages.push((pdf) => {
      frame(pdf, 'Surgical guide');
      guidePage(pdf, guide);
    });
  // one page per implant
  for (const s of shots)
    pages.push((pdf) => {
      frame(pdf, 'Implant details');
      implantPage(pdf, s);
    });

  pages.forEach((draw, i) => {
    if (i) doc.addPage();
    draw(doc);
    footer(doc, i + 1, pages.length);
  });
  progress(1, 'Done');
  return doc.output('arraybuffer');

  // ---- page parts -----------------------------------------------------------------

  /**
   * Text that may hold any script: the PDF's built-in Helvetica has Western characters only, so a
   * name in Cyrillic, Arabic, Greek, Chinese … is drawn with the system's fonts (which also join
   * Arabic letters and set right-to-left text in order) and placed as a sharp image.
   */
  function textAny(pdf: JsPdf, s: string, x: number, y: number, align: 'left' | 'right' | 'center' = 'left') {
    if (/^[\x20-\x7e\xa0-\xff\u2013\u2014\u2018\u2019\u201c\u201d\u2022\u2026°·×]*$/.test(s)) {
      pdf.text(s, x, y, align === 'left' ? undefined : { align });
      return;
    }
    const pt = pdf.getFontSize();
    const k = 10; // canvas px per pt (sharp when printed)
    const bold = pdf.getFont().fontStyle === 'bold';
    const font = `${bold ? '600 ' : ''}${pt * k}px Helvetica, Arial, 'Segoe UI', 'Noto Sans', 'Noto Sans Arabic', 'Noto Sans CJK SC', sans-serif`;
    const c = document.createElement('canvas');
    const g = c.getContext('2d')!;
    g.font = font;
    const m = g.measureText(s);
    const asc = Math.ceil(m.actualBoundingBoxAscent || pt * k * 0.8) + 2;
    const desc = Math.ceil(m.actualBoundingBoxDescent || pt * k * 0.25) + 2;
    c.width = Math.max(1, Math.ceil(m.width) + 4);
    c.height = asc + desc;
    g.font = font;
    g.fillStyle = pdf.getTextColor() || '#000';
    g.fillText(s, 2, asc);
    const mm = 25.4 / 72 / k; // mm per canvas px
    const w = c.width * mm;
    const x0 = align === 'right' ? x - w : align === 'center' ? x - w / 2 : x;
    pdf.addImage(c.toDataURL('image/png'), 'PNG', x0 - 2 * mm, y - asc * mm, w, c.height * mm);
  }

  function frame(pdf: JsPdf, title: string) {
    pdf.setDrawColor(...BAND_FILL);
    pdf.setLineWidth(0.3);
    pdf.rect(PAGE.m, PAGE.m, PAGE.w - 2 * PAGE.m, PAGE.h - 2 * PAGE.m);
    pdf.setTextColor(...INK);
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(12);
    pdf.text('Quick DICOM Planning', PAGE.m + 4, PAGE.m + 8);
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(9);
    pdf.setTextColor(...MUTED);
    pdf.text('Implant planning report', PAGE.m + 4, PAGE.m + 14);
    textAny(pdf, `Scan: ${info.seriesDescription?.trim() || 'CBCT'}`, PAGE.m + 4, PAGE.m + 19);
    pdf.setTextColor(...INK);
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(10);
    const px = 90;
    pdf.text('Patient data', px, PAGE.m + 8);
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(9);
    textAny(pdf, `Name: ${patient.name}`, px, PAGE.m + 14);
    pdf.text(`Date of birth: ${patient.birth}`, px, PAGE.m + 19);
    textAny(pdf, `Patient ID: ${patient.id}`, px, PAGE.m + 24);
    pdf.setTextColor(...MUTED);
    textAny(pdf, `Implants: ${app.implants.filter((i) => !i.hidden).map((i) => i.name).join(', ') || 'none'}`, 180, PAGE.m + 14);
    pdf.setFillColor(...BAND_FILL);
    pdf.rect(PAGE.m, BAND.y, PAGE.w - 2 * PAGE.m, BAND.h, 'F');
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(13);
    pdf.text(title, PAGE.w / 2, BAND.y + 6.3, { align: 'center' });
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(8);
    pdf.setTextColor(...MUTED);
    pdf.text(`${app.implants.filter((i) => !i.hidden).length} implants`, PAGE.w - PAGE.m - 3, BAND.y + 6, { align: 'right' });
  }

  function footer(pdf: JsPdf, n: number, total: number) {
    const y = FOOT_Y;
    pdf.setFillColor(...FOOT_FILL);
    pdf.rect(PAGE.m, y, PAGE.w - 2 * PAGE.m, PAGE.h - PAGE.m - y, 'F');
    pdf.setTextColor(200, 210, 225);
    pdf.setFontSize(6.2);
    pdf.setFont('helvetica', 'normal');
    const disclaimer =
      'For demonstration and educational purposes only - not for clinical use. This report shows a plan made in Quick DICOM Planning, a demonstration ' +
      'and teaching tool using open-source or generic libraries only; it is not a medical device and must not be used for diagnosis or treatment planning. ' +
      'Images are not for diagnostic use.';
    pdf.text(pdf.splitTextToSize(disclaimer, 190), PAGE.m + 3, y + 3.6);
    pdf.setTextColor(255, 255, 255);
    pdf.setFontSize(8);
    pdf.setFont('helvetica', 'bold');
    pdf.text(`Printed: ${printed.toLocaleString()}`, PAGE.w - PAGE.m - 3, y + 4.5, { align: 'right' });
    pdf.setFont('helvetica', 'normal');
    pdf.text(`Page ${n} of ${total}`, PAGE.w - PAGE.m - 3, y + 8.5, { align: 'right' });
  }

  function image(pdf: JsPdf, c: HTMLCanvasElement | null, x: number, y: number, w: number, h: number) {
    pdf.setFillColor(0, 0, 0);
    pdf.rect(x, y, w, h, 'F');
    if (!c || !c.width || !c.height) {
      pdf.setTextColor(...MUTED);
      pdf.setFontSize(8);
      pdf.text('not shown', x + w / 2, y + h / 2, { align: 'center' });
      return;
    }
    const k = Math.min(w / c.width, h / c.height);
    const iw = c.width * k, ih = c.height * k;
    pdf.addImage(c.toDataURL('image/jpeg', 0.9), 'JPEG', x + (w - iw) / 2, y + (h - ih) / 2, iw, ih);
  }

  function guidePage(pdf: JsPdf, sections: { title: string; rows: [string, string][] }[]) {
    let y = BAND.y + BAND.h + 8;
    const x0 = PAGE.m + 4;
    for (const sec of sections) {
      if (y > FOOT_Y - 14) break;
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(10);
      pdf.setTextColor(...INK);
      pdf.text(sec.title, x0, y);
      y += 5.5;
      pdf.setFontSize(9);
      for (const [k, v] of sec.rows) {
        if (y > FOOT_Y - 4) break;
        pdf.setFont('helvetica', 'normal');
        pdf.setTextColor(...MUTED);
        textAny(pdf, k, x0 + 2, y);
        pdf.setTextColor(...INK);
        const lines = pdf.splitTextToSize(v, 175) as string[];
        lines.forEach((l, i) => textAny(pdf, l, x0 + 95, y + i * 4.4));
        y += 4.4 * Math.max(1, lines.length) + 0.8;
      }
      y += 4;
    }
    pdf.setFontSize(7.5);
    pdf.setTextColor(...MUTED);
    pdf.text('Seat offsets are on the diameter and change only the exported guide; the plan keeps the nominal sleeves.', x0, Math.min(y + 2, FOOT_Y - 3));
  }

  function implantTable(pdf: JsPdf) {
    const cols: [string, number, 'left' | 'right'][] = [
      ['Position', 30, 'left'],
      ['Library range', 30, 'left'],
      ['System / model', 58, 'left'],
      ['Size', 32, 'left'],
      ['Length', 20, 'right'],
      ['Ø 1', 18, 'right'],
      ['Ø 2', 18, 'right'],
      ['Abutment', 50, 'left'],
      ['Inclination', 27, 'right'],
    ];
    let y = BAND.y + BAND.h + 4;
    const x0 = PAGE.m + 2;
    const rowH = 8;
    const row = (cells: string[], head: boolean) => {
      if (head) {
        pdf.setFillColor(...BAND_FILL);
        pdf.rect(x0, y, PAGE.w - 2 * PAGE.m - 4, rowH, 'F');
      }
      pdf.setFont('helvetica', head ? 'bold' : 'normal');
      pdf.setFontSize(9);
      pdf.setTextColor(...INK);
      let x = x0;
      cells.forEach((c, i) => {
        const [, w, al] = cols[i];
        const t = pdf.splitTextToSize(c, w - 3)[0] ?? '';
        pdf.text(t, al === 'right' ? x + w - 2 : x + 2, y + 5.4, { align: al });
        x += w;
      });
      pdf.setDrawColor(...BAND_FILL);
      pdf.line(x0, y + rowH, PAGE.w - PAGE.m - 2, y + rowH);
      y += rowH;
    };
    row(cols.map((c) => c[0]), true);
    const list = app.implants.filter((i) => !i.hidden);
    if (!list.length) {
      pdf.setTextColor(...MUTED);
      pdf.text('No implants in the plan.', x0 + 2, y + 6);
      return;
    }
    for (const imp of list) {
      const m = imp.lib ? findModel(imp.lib.id) : null;
      const ab = imp.abutment;
      row(
        [
          imp.name,
          imp.pin ? 'Anchor pin' : m ? m.brand.name : 'Generic',
          imp.pin ? (imp.pin.lib?.name ?? 'Custom') : m ? m.system.name : isTapered(imp) ? 'Tapered' : 'Cylindrical',
          m ? m.size.label : `${imp.diameter.toFixed(1)} × ${imp.length.toFixed(1)} mm`,
          mm(m ? m.size.L : imp.length),
          mm(m ? m.size.d : imp.diameter),
          mm(m ? imp.diameter : apicalDiameterOf(imp)),
          ab ? abutmentLabel(ab) : '–',
          `${app.implantTilt(imp).toFixed(1)}°`,
        ],
        false,
      );
    }
    pdf.setFontSize(7.5);
    pdf.setTextColor(...MUTED);
    pdf.text(
      'Ø 1: nominal diameter (library implants) or platform diameter. Ø 2: widest measured diameter in bone (library implants) or apex diameter. ' +
        'Abutments: generic multi-unit abutments (MUA), or those of an imported implant library, by name.',
      x0 + 2,
      y + 6,
    );
  }

  function implantPage(pdf: JsPdf, s: ImplantShots) {
    const top = BAND.y + BAND.h + 3;
    // left: the data
    const lx = PAGE.m + 3, lw = 88;
    let y = top + 3;
    pdf.setTextColor(...INK);
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(11);
    pdf.text('Position:', lx, y + 2);
    pdf.text(s.imp.name, lx + lw, y + 2, { align: 'right' });
    y += 6;
    for (const sec of implantSections(s.imp)) {
      pdf.setDrawColor(...BAND_FILL);
      pdf.line(lx, y, lx + lw, y);
      y += 4.6;
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(10);
      pdf.text(sec.title, lx, y);
      y += 4.8;
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(8.6);
      for (const [k, v] of sec.rows) {
        pdf.setTextColor(...INK);
        pdf.text(k, lx, y);
        const warn = /nerve|< \d+(\.\d+)? mm|runs into|inside it|margins overlap/.test(v);
        if (warn) pdf.setTextColor(200, 60, 40);
        const vv = pdf.splitTextToSize(v, lw - pdf.getTextWidth(k) - 4);
        pdf.text(vv, lx + lw, y, { align: 'right' });
        y += 4.4 * Math.max(1, vv.length);
      }
      y += 1;
    }
    // right: the views, centred on this implant
    const rx = PAGE.m + 100, rw = PAGE.w - PAGE.m - 3 - rx;
    const gap = 2;
    const rh = (FOOT_Y - 3 - top - 2 * gap) / 3;
    const cw = (rw - 2 * gap) / 3;
    s.cross.forEach((c, i) => image(pdf, c, rx + i * (cw + gap), top, cw, rh));
    image(pdf, s.axial, rx, top + rh + gap, cw, rh);
    image(pdf, s.tang, rx + cw + gap, top + rh + gap, 2 * cw + gap, rh);
    image(pdf, s.v3d, rx, top + 2 * (rh + gap), cw, rh);
    image(pdf, s.pano, rx + cw + gap, top + 2 * (rh + gap), 2 * cw + gap, rh);
  }
}

/** File name for the report: the patient and the date. */
export function reportName(): string {
  const info = app.vol?.info;
  const who = formatPatientName(info?.patientName).replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_|_$/g, '') || 'patient';
  const d = new Date();
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return `${who}_planning_report_${date}.pdf`;
}

let busy = false;
/** Make the PDF report and save it (Export → Planning report; this module loads on that click). */
export async function exportReport() {
  if (busy) return;
  busy = true;
  try {
    const bytes = await makeReport((f, text) => showLoading(text, f));
    hideLoading();
    const ok = await deliverFile(new Blob([bytes], { type: 'application/pdf' }), reportName(), { description: 'PDF report', accept: { 'application/pdf': ['.pdf'] } });
    if (ok) setStatus(`Planning report saved (${app.implants.filter((i) => !i.hidden).length} implants).`);
  } catch (e) {
    hideLoading();
    setStatus(`The report could not be made: ${(e as Error).message}`, true);
  } finally {
    busy = false;
  }
}

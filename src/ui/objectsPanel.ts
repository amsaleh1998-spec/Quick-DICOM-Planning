// Objects: every surface of the scene in one list on the right, each with an eye to show / hide it
// (bone, segments, intraoral scans, waxup, implants, abutments, prosthetic axes, nerves). The list
// can be hidden to a thin strip and made wider or narrower; both are remembered.

import { isToothClass, jawOfClass } from '../ai/aiClasses';
import type { Segment } from '../segment';
import { $, EYE, EYE_OFF, app, escapeHtml, rgbCss } from './shell';
import { GUIDE_COLOR, PASSIVE_COLOR, UNDERCUT_COLOR } from '../guide/guidePlan';

const KEY = 'qdp.objects';
const MIN_W = 180;
const MAX_W = 480;

interface Saved {
  open: boolean;
  width: number;
}
function load(): Saved {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Saved | null;
    if (s && typeof s.open === 'boolean' && s.width >= MIN_W && s.width <= MAX_W) return s;
  } catch {
    /* defaults */
  }
  return { open: true, width: 230 };
}
const state = load();
const save = () => {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* not remembered */
  }
};

const panel = $('objects');
const groups = $('obj-groups');
const toggle = $<HTMLButtonElement>('obj-toggle');

// In a narrow window (under NARROW px) the list starts hidden, leaving the views the room; shown
// there, it stays shown until the window is wide again (not remembered: the choice for wide windows is).
const NARROW = 1280;
let narrowOpen = false;
const narrow = () => window.innerWidth < NARROW;
const isOpen = () => (narrow() ? narrowOpen : state.open);

function layout() {
  const open = isOpen();
  panel.classList.toggle('collapsed', !open);
  panel.style.width = open ? `${state.width}px` : '';
  toggle.title = open ? 'Hide the objects list' : 'Show the objects list';
  toggle.setAttribute('aria-expanded', String(open));
}
layout();
toggle.onclick = () => {
  if (narrow()) narrowOpen = !narrowOpen;
  else {
    state.open = !state.open;
    save();
  }
  layout();
  app.requestRender();
};
let wasNarrow = narrow();
window.addEventListener('resize', () => {
  if (narrow() === wasNarrow) return;
  wasNarrow = narrow();
  narrowOpen = false;
  layout();
  app.requestRender();
});
// a click on the thin strip opens it too
panel.addEventListener('click', (e) => {
  if (!isOpen() && e.target === panel) toggle.click();
});

// resize by dragging the left edge
const grip = $('obj-resize');
grip.addEventListener('pointerdown', (e) => {
  if (!isOpen()) return;
  e.preventDefault();
  grip.setPointerCapture(e.pointerId);
  const x0 = e.clientX;
  const w0 = state.width;
  panel.classList.add('resizing');
  const move = (ev: PointerEvent) => {
    state.width = Math.round(Math.min(MAX_W, Math.max(MIN_W, w0 - (ev.clientX - x0))));
    layout();
  };
  const up = () => {
    grip.removeEventListener('pointermove', move);
    grip.removeEventListener('pointerup', up);
    grip.removeEventListener('pointercancel', up);
    panel.classList.remove('resizing');
    save();
    app.requestRender();
  };
  grip.addEventListener('pointermove', move);
  grip.addEventListener('pointerup', up);
  grip.addEventListener('pointercancel', up);
});
grip.addEventListener('dblclick', () => {
  state.width = 230;
  save();
  layout();
});

// ---- the list ----------------------------------------------------------------------

interface Item {
  key: string;
  name: string;
  info?: string;
  color?: [number, number, number];
  visible: boolean;
  set(v: boolean): void;
  select?(): void;
  /** not switched by the group's own eye (abutments, prosthetic axes) */
  own?: boolean;
}
interface Group {
  key: string;
  title: string;
  items: Item[];
}

function collect(): Group[] {
  const out: Group[] = [];
  if (!app.vol) return out;
  const segs = app.seg.segments;
  const single = (g: Segment) => !!g.ai && isToothClass(g.ai.cls);
  out.push({
    key: 'bone',
    title: 'CBCT',
    items: [
      ...(segs.length
        ? [
            {
              key: 'scan',
              name: 'Whole scan (3D)',
              info: `${Math.round(app.vr.lo)}+`,
              color: [233, 222, 200] as [number, number, number],
              visible: app.seg3dMode === 'scan',
              set: (v: boolean) => (app.seg3dMode = v ? 'scan' : 'both'),
            },
            {
              // the scan around the segments (Segments + scan)
              key: 'bone',
              name: 'Rest of the scan (3D)',
              info: `${Math.round(app.vr.lo)}+`,
              color: [233, 222, 200] as [number, number, number],
              visible: app.seg3dMode === 'both',
              set: (v: boolean) => (app.seg3dMode = v ? 'both' : 'segments'),
            },
          ]
        : [
            {
              key: 'bone',
              name: 'Bone surface (3D)',
              info: `${Math.round(app.vr.lo)}+`,
              color: [233, 222, 200] as [number, number, number],
              visible: app.showUnsegmented,
              set: (v: boolean) => (app.showUnsegmented = v),
            },
          ]),
    ],
  });
  if (segs.length)
    out.push({
      key: 'segments',
      title: 'Segments',
      items: [
        // (single teeth: one line per jaw; each tooth is in the Segments panel)
        ...(['upper', 'lower'] as const).flatMap((j) => {
          const teeth = segs.filter((g) => single(g) && jawOfClass(g.ai!.cls) === j);
          return teeth.length
            ? [{ key: `teeth-${j}`, name: j === 'upper' ? 'Upper teeth' : 'Lower teeth', info: String(teeth.length), color: teeth[0].color, visible: teeth.some((g) => g.visible), set: (v: boolean) => teeth.forEach((g) => (g.visible = v)) }]
            : [];
        }),
        ...segs.filter((g) => !single(g)).map((g) => ({
          key: `seg${g.id}`,
          name: g.name,
          info: g.ai ? 'AI' : undefined,
          color: g.color,
          visible: g.visible,
          set: (v: boolean) => (g.visible = v),
          select: () => app.selectSegment(g.id),
        })),
      ],
    });
  if (app.scans.length)
    out.push({
      key: 'scans',
      title: 'Intraoral scans',
      items: app.scans.map((s) => ({
        key: `scan${s.id}`,
        name: s.name,
        info: s.transform ? undefined : 'not placed',
        color: s.color,
        visible: s.visible,
        set: (v) => (s.visible = v),
        select: () => (app.activeScanId = s.id),
      })),
    });
  const wax = app.wax;
  const jaws = (['upper', 'lower'] as const).filter((j) => wax.model.teeth.some((t) => t.jaw === j));
  if (jaws.length)
    out.push({
      key: 'waxup',
      title: 'Waxup',
      items: jaws.map((j) => ({
        key: `wax-${j}`,
        name: j === 'upper' ? 'Upper teeth' : 'Lower teeth',
        info: String(wax.model.teeth.filter((t) => t.jaw === j).length),
        color: wax.color,
        visible: wax.visible[j],
        set: (v) => (wax.visible[j] = v),
      })),
    });
  const realImplants = app.implants.filter((i) => !i.pin);
  if (realImplants.length) {
    const items: Item[] = realImplants.map((imp) => ({
      key: `imp${imp.id}`,
      name: imp.name,
      info: imp.lib ? imp.lib.id.split(' / ').slice(1).join(' ') : `Ø${imp.diameter.toFixed(1)} × ${imp.length.toFixed(1)}`,
      color: [64, 214, 128],
      visible: !imp.hidden,
      set: (v) => (imp.hidden = !v),
      select: () => {
        app.selectImplant(imp.id, true);
        app.openImplantsPanel();
      },
    }));
    const withAb = realImplants.filter((i) => i.abutment);
    if (withAb.length)
      items.push({
        key: 'abutments',
        name: withAb.some((i) => i.abutment!.lib) ? 'Abutments' : 'Abutments (MUA)',
        info: String(withAb.length),
        color: [140, 180, 230],
        visible: withAb.some((i) => !i.abutmentHidden),
        set: (v) => withAb.forEach((i) => (i.abutmentHidden = !v)),
        own: true,
      });
    items.push({
      key: 'axes',
      name: 'Prosthetic axes',
      color: [232, 121, 249],
      visible: app.implants.some((i) => i.showProstheticAxis),
      set: (v) => app.implants.forEach((i) => (i.showProstheticAxis = v)),
      own: true,
    });
    out.push({ key: 'implants', title: 'Implants', items });
  }
  // anchor pins (surgical guide)
  const pins = app.implants.filter((i) => i.pin);
  if (pins.length)
    out.push({
      key: 'pins',
      title: 'Anchor pins',
      items: pins.map((p) => ({
        key: `imp${p.id}`,
        name: p.name,
        info: `Ø${p.diameter.toFixed(1)} × ${p.length.toFixed(0)}`,
        color: [176, 156, 255],
        visible: !p.hidden,
        set: (v) => (p.hidden = !v),
        select: () => {
          app.selectImplant(p.id, true);
          app.openImplantsPanel();
        },
      })),
    });
  // the surgical guide: the guide itself, its passive model, its tubes and sleeves
  const withTube = app.implants.filter((i) => i.tube);
  const gv = app.guideView;
  if (withTube.length || gv.passive || gv.guide) {
    const select = (imp: (typeof withTube)[number]) => () => {
      app.selectImplant(imp.id, true);
      app.openImplantsPanel();
    };
    const openGuide = () => app.openGuidePanel();
    const items: Item[] = [];
    if (gv.guide)
      items.push({ key: 'guidemesh', name: 'Guide', info: app.guidePlan?.type === 'shell' ? 'shell' : 'frame', color: GUIDE_COLOR, visible: gv.showGuide, set: (v) => (gv.showGuide = v), select: openGuide });
    if (gv.passive)
      items.push({ key: 'passive', name: 'Passive model', info: `+${app.guidePlan?.offset ?? 0} mm`, color: PASSIVE_COLOR, visible: gv.showPassive, set: (v) => (gv.showPassive = v), select: openGuide });
    if (gv.undercuts)
      items.push({ key: 'undercuts', name: 'Undercuts', color: UNDERCUT_COLOR, visible: gv.showUndercuts, set: (v) => (gv.showUndercuts = v), select: openGuide });
    items.push(...withTube.map((imp): Item => ({
      key: `tube${imp.id}`,
      name: `Guide tube ${imp.name}`,
      info: imp.tube!.sleeve ? `for ${imp.tube!.sleeve.name}` : `Ø${imp.tube!.inner}/${imp.tube!.outer}`,
      color: [255, 146, 92],
      visible: !imp.tubeHidden,
      set: (v) => (imp.tubeHidden = !v),
      select: select(imp),
    })));
    for (const imp of withTube.filter((i) => i.tube!.sleeve))
      items.push({
        key: `sleeve${imp.id}`,
        name: `Sleeve ${imp.name}`,
        info: `Ø${imp.tube!.sleeve!.inner}/${imp.tube!.sleeve!.outer}`,
        color: [188, 196, 210],
        visible: !imp.sleeveHidden,
        set: (v) => (imp.sleeveHidden = !v),
        select: select(imp),
      });
    out.push({ key: 'guide', title: 'Surgical guide', items });
  }
  const nerves = app.nerves.filter((n) => n.pts.length >= 2);
  if (nerves.length)
    out.push({
      key: 'nerves',
      title: 'Nerves',
      items: nerves.map((n) => ({
        key: `nerve${n.id}`,
        name: n.name,
        color: [255, 214, 10],
        visible: n.visible,
        set: (v) => (n.visible = v),
        select: () => app.selectNerve(n.id),
      })),
    });
  return app.guideWorkspace ? inGuideWorkspace(out) : out;
}

/**
 * In the guide workspace the 3D view hides the CBCT's surface, the other scans and the waxup (the
 * guide designer's switches): their eyes show that, and switching one on switches its kind on there.
 */
function inGuideWorkspace(groups: Group[]): Group[] {
  const gv = app.guideView;
  const base = app.guidePlan?.base;
  for (const g of groups) {
    if (g.key === 'bone' || g.key === 'segments') {
      if (app.cbct3dShown()) continue;
      g.items = g.items.map((it) => ({
        ...it,
        visible: false,
        set: (v: boolean) => {
          if (!v) return;
          gv.showCbct = true;
          if (!it.visible) it.set(true);
        },
      }));
    } else if ((g.key === 'scans' || g.key === 'waxup') && !gv.showOthers) {
      g.items = g.items.map((it) =>
        base?.kind === 'scan' && it.key === `scan${base.id}`
          ? it
          : {
              ...it,
              visible: false,
              set: (v: boolean) => {
                if (!v) return;
                gv.showOthers = true;
                if (!it.visible) it.set(true);
              },
            },
      );
    }
  }
  return groups;
}

let current: Group[] = [];
const eye = (on: boolean, title: string, attrs: string) =>
  `<button class="vis-btn${on ? '' : ' off'}" ${attrs} title="${title}" aria-pressed="${on}">${on ? EYE : EYE_OFF}</button>`;

export function refreshObjects() {
  // before a scan is open there is nothing to list: the start screen gets the room
  if (panel.classList.contains('hidden') !== !app.vol) {
    panel.classList.toggle('hidden', !app.vol);
    app.requestRender();
  }
  current = collect();
  const html = current.length
    ? current
        .map((g) => {
          const anyOn = g.items.some((i) => !i.own && i.visible);
          const rows = g.items
            .map(
              (i) =>
                `<li class="${i.visible ? '' : 'off'}">${eye(i.visible, i.visible ? 'Hide' : 'Show', `data-k="${i.key}"`)}` +
                `<span class="swatch" style="background:${rgbCss(i.color ?? [150, 150, 150])}"></span>` +
                `<span class="nm" data-sel="${i.select ? i.key : ''}">${escapeHtml(i.name)}</span>` +
                (i.info ? `<span class="dim">${escapeHtml(i.info)}</span>` : '') +
                `</li>`,
            )
            .join('');
          return (
            `<section class="obj-group"><div class="obj-gh">${eye(anyOn, anyOn ? 'Hide all' : 'Show all', `data-g="${g.key}"`)}<b>${escapeHtml(g.title)}</b>` +
            `<span class="dim">${g.items.filter((i) => !i.own).length}</span></div><ul>${rows}</ul></section>`
          );
        })
        .join('')
    : `<p class="muted small">Open a scan – its bone surface, segments, scans, waxup, implants and nerves are listed here.</p>`;
  if (groups.dataset.html !== html) {
    groups.innerHTML = html;
    groups.dataset.html = html;
  }
}

groups.addEventListener('click', (e) => {
  const t = e.target as HTMLElement;
  const btn = t.closest<HTMLButtonElement>('button.vis-btn');
  if (btn?.dataset.k) {
    const it = current.flatMap((g) => g.items).find((i) => i.key === btn.dataset.k);
    if (it) {
      it.set(!it.visible);
      app.changed();
    }
    return;
  }
  if (btn?.dataset.g) {
    const g = current.find((x) => x.key === btn.dataset.g);
    if (g) {
      const on = !g.items.some((i) => !i.own && i.visible);
      for (const i of g.items) if (!i.own) i.set(on);
      app.changed();
    }
    return;
  }
  const sel = t.closest<HTMLElement>('[data-sel]')?.dataset.sel;
  if (sel) current.flatMap((g) => g.items).find((i) => i.key === sel)?.select?.();
  app.changed();
});

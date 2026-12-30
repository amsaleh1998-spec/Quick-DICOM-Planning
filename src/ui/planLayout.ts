// ② Plan's tiles can be resized: dividers between the axial view and the panoramic, between the two
// rows, and in the bottom row before the tangential and the 3D view (the cross-sections share the
// rest). Drag one to move it; a double-click puts it back. The sizes are remembered.
//
// The layout stays one CSS grid (the curve-drawing layout and maximising work on it as before): the
// sizes become its columns, rows and areas, set as custom properties on #layout-plan.

import { $, app } from './shell';

const KEY = 'qdp.planLayout';

interface Sizes {
  /** height of the top row (share of the layout) */
  top: number;
  /** width of the axial view in the top row */
  axial: number;
  /** width of the tangential view in the bottom row */
  tang: number;
  /** width of the 3D view in the bottom row */
  v3d: number;
}

/**
 * The bottom row: the tangential view – the one implants are planned in most – is the widest of the
 * slices (about 1.4 × a cross-section), the 3D view about a quarter of the row (it had a fifth).
 */
export const DEFAULT_SIZES: Sizes = { top: 0.46, axial: 0.28, tang: 0.24, v3d: 0.26 };
/** the earlier default tangential width: a layout saved with it gets the new one */
const OLD_TANG = 0.16;
const LIMITS: Record<keyof Sizes, [number, number]> = { top: [0.25, 0.72], axial: [0.15, 0.6], tang: [0.1, 0.4], v3d: [0.12, 0.6] };
/** each cross-section keeps at least this share of the bottom row */
const MIN_CROSS = 0.08;

function load(): Sizes {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Sizes> | null;
    if (s) {
      const out = { ...DEFAULT_SIZES };
      for (const k of Object.keys(LIMITS) as (keyof Sizes)[]) if (typeof s[k] === 'number' && Number.isFinite(s[k])) out[k] = s[k]!;
      // (the tangential view never resized by hand: the new, wider default)
      if (Math.abs(out.tang - OLD_TANG) < 1e-6) out.tang = DEFAULT_SIZES.tang;
      return fit(out);
    }
  } catch {
    /* defaults */
  }
  return { ...DEFAULT_SIZES };
}

/** Within the limits, and the cross-sections not squeezed out. */
function fit(s: Sizes): Sizes {
  const c = (k: keyof Sizes, v: number) => Math.min(LIMITS[k][1], Math.max(LIMITS[k][0], v));
  const out = { top: c('top', s.top), axial: c('axial', s.axial), tang: c('tang', s.tang), v3d: c('v3d', s.v3d) };
  const over = out.tang + out.v3d - (1 - 3 * MIN_CROSS);
  if (over > 0) out.v3d -= over;
  return out;
}

const sizes = load();
const save = () => {
  try {
    localStorage.setItem(KEY, JSON.stringify(sizes));
  } catch {
    /* not remembered */
  }
};

const layout = $('layout-plan');

/** Columns, rows and areas of the grid from the sizes. */
export function gridOf(s: Sizes): { cols: string; rows: string; areas: string } {
  const c = (1 - s.tang - s.v3d) / 3;
  const bottom = [c, 2 * c, 3 * c, 3 * c + s.tang];
  // every edge of either row is a column line (edges closer than 0.2 % merge)
  const lines = [0, s.axial, ...bottom, 1].sort((a, b) => a - b).filter((x, i, a) => i === 0 || x - a[i - 1] > 0.002);
  const tracks = lines.slice(1).map((x, i) => [lines[i], x]);
  const at = (edges: number[], names: string[], mid: number) => names[edges.filter((e) => e <= mid).length];
  const row1 = tracks.map(([a, b]) => at([s.axial], ['pax', 'pano'], (a + b) / 2));
  const row2 = tracks.map(([a, b]) => at(bottom, ['cs1', 'cs2', 'cs3', 'tang', 'v3d'], (a + b) / 2));
  return {
    cols: tracks.map(([a, b]) => `minmax(0, ${((b - a) * 100).toFixed(3)}fr)`).join(' '),
    rows: `minmax(0, ${(s.top * 100).toFixed(3)}fr) minmax(0, ${((1 - s.top) * 100).toFixed(3)}fr)`,
    areas: `"${row1.join(' ')}" "${row2.join(' ')}"`,
  };
}

function apply() {
  const g = gridOf(sizes);
  layout.style.setProperty('--plan-cols', g.cols);
  layout.style.setProperty('--plan-rows', g.rows);
  layout.style.setProperty('--plan-areas', g.areas);
  placeDividers();
}

// ---- dividers ---------------------------------------------------------------------------------
type Which = 'axial' | 'top' | 'tang' | 'v3d';
const TITLES: Record<Which, string> = {
  axial: 'Drag to resize the axial view and the panoramic · double-click: default sizes',
  top: 'Drag to resize the rows · double-click: default sizes',
  tang: 'Drag to resize the tangential view and the cross-sections · double-click: default sizes',
  v3d: 'Drag to resize the 3D view · double-click: default sizes',
};
const dividers = new Map<Which, HTMLElement>();
for (const w of ['axial', 'top', 'tang', 'v3d'] as Which[]) {
  const d = document.createElement('div');
  d.className = `plan-divider ${w === 'top' ? 'horizontal' : 'vertical'}`;
  d.dataset.divider = w;
  d.title = TITLES[w];
  d.setAttribute('role', 'separator');
  d.setAttribute('aria-orientation', w === 'top' ? 'horizontal' : 'vertical');
  layout.append(d);
  dividers.set(w, d);
  d.addEventListener('pointerdown', (e) => startDrag(e, w, d));
  d.addEventListener('dblclick', () => {
    sizes[w] = DEFAULT_SIZES[w];
    if (w === 'tang' || w === 'v3d') Object.assign(sizes, { tang: DEFAULT_SIZES.tang, v3d: DEFAULT_SIZES.v3d });
    Object.assign(sizes, fit(sizes));
    save();
    apply();
    app.requestRender();
  });
}

/** The dividers over the gaps between the tiles (none while one view is maximised or a curve is drawn). */
function placeDividers() {
  const off = layout.classList.contains('compact') || layout.classList.contains('has-max') || layout.classList.contains('drawing-curve') || layout.classList.contains('hidden');
  for (const d of dividers.values()) d.classList.toggle('hidden', off);
  if (off) return;
  const r = (el: HTMLElement) => ({ x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight });
  const ax = r(app.planAxial.el);
  const tg = r(app.tang.el);
  const v3 = r(app.view3d.el);
  const set = (w: Which, x: number, y: number, wd: number, h: number) => Object.assign(dividers.get(w)!.style, { left: `${x}px`, top: `${y}px`, width: `${wd}px`, height: `${h}px` });
  const G = 8; // grab width, centred on the 3 px gap
  set('axial', ax.x + ax.w + 1.5 - G / 2, ax.y, G, ax.h);
  set('top', 0, ax.y + ax.h + 1.5 - G / 2, layout.clientWidth, G);
  set('tang', tg.x - 1.5 - G / 2, tg.y, G, tg.h);
  set('v3d', v3.x - 1.5 - G / 2, v3.y, G, v3.h);
}

function startDrag(e: PointerEvent, w: Which, d: HTMLElement) {
  if (e.button !== 0) return;
  e.preventDefault();
  d.setPointerCapture(e.pointerId);
  d.classList.add('dragging');
  layout.classList.add('resizing');
  const move = (ev: PointerEvent) => {
    const L = layout.getBoundingClientRect();
    const fx = (ev.clientX - L.left) / L.width;
    const fy = (ev.clientY - L.top) / L.height;
    if (w === 'axial') sizes.axial = fx;
    else if (w === 'top') sizes.top = fy;
    else if (w === 'v3d') sizes.v3d = 1 - fx;
    else sizes.tang = 1 - sizes.v3d - fx;
    Object.assign(sizes, fit(sizes));
    apply();
    app.requestRender();
  };
  const up = () => {
    d.removeEventListener('pointermove', move);
    d.removeEventListener('pointerup', up);
    d.removeEventListener('pointercancel', up);
    d.classList.remove('dragging');
    layout.classList.remove('resizing');
    save();
  };
  d.addEventListener('pointermove', move);
  d.addEventListener('pointerup', up);
  d.addEventListener('pointercancel', up);
}

// Little room (under COMPACT_W wide – a small window with the side panel open): a simpler layout of
// three rows (style.css, #layout-plan.compact), with no dividers.
const COMPACT_W = 720;
function fitCompact() {
  const w = layout.clientWidth;
  if (w) layout.classList.toggle('compact', w < COMPACT_W);
}

apply();
fitCompact();
// the tiles move with the window, the side panels and the layout's classes
new ResizeObserver(() => {
  fitCompact();
  placeDividers();
}).observe(layout);
new MutationObserver(() => placeDividers()).observe(layout, { attributes: true, attributeFilter: ['class'] });

/** After the views changed tile (e.g. the 3D view moved in): the dividers follow. */
export function refreshPlanLayout() {
  placeDividers();
}

// (tests and debugging)
(window as unknown as { planLayout: { sizes: Sizes } }).planLayout = { sizes };

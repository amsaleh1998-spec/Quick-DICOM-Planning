// The strip above the views once a patient has more than one CBCT: the time points from the first to
// the last, the shown one highlighted. Click one, or step with ‹ › – on the keyboard with [ and ].
// "Transparency" lays the shown one over another: a second line then has its slider.
// (Used by the desktop page and the phone page.)

import './timelineBar.css';
import type { App } from './app';
import { formatDicomDate } from './dicomMeta';
import { TimePoint, dicomDay, sinceText } from './timeline';

const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** "2025-03-01 · +6 months": its date and the time since the first CBCT with a date. */
export function whenText(points: TimePoint[], p: TimePoint): { date: string; since: string } {
  const day = dicomDay(p.vol.info.studyDate);
  const first = points.map((q) => dicomDay(q.vol.info.studyDate)).find((d) => d !== null);
  return { date: p.vol.info.studyDate ? formatDicomDate(p.vol.info.studyDate) : '', since: day !== null && first !== undefined && first !== null && day !== first ? sinceText(first, day) : '' };
}

export function mountTimelineBar(app: App, host: HTMLElement, onAdd: (() => void) | null): () => void {
  const el = document.createElement('div');
  el.className = 'timeline-bar hidden';
  el.setAttribute('role', 'toolbar');
  el.setAttribute('aria-label', 'Timeline: the CBCTs of this patient');
  host.prepend(el);
  let html = '';
  const over = document.createElement('div');
  over.className = 'timeline-over hidden';
  over.setAttribute('role', 'group');
  over.setAttribute('aria-label', 'Transparency: one CBCT over another');
  over.innerHTML =
    '<label class="tl-mix"><span class="tl-mix-name"></span><input type="range" min="0" max="100" step="1" aria-label="Transparency of the CBCT on top" /><output></output></label>' +
    '<span class="tl-alone muted"></span>' +
    '<label class="tl-under">over <select aria-label="The CBCT underneath" title="The CBCT underneath"></select></label>' +
    '<button class="tl-off" title="Transparency off" aria-label="Transparency off">✕</button>';
  el.after(over);
  const part = <T extends HTMLElement>(s: string) => over.querySelector<T>(s)!;
  const slider = part<HTMLInputElement>('input'), under = part<HTMLSelectElement>('select');
  slider.oninput = () => app.times.setOpacity(1 - Number(slider.value) / 100);
  slider.onpointerup = () => slider.blur(); // (the arrow keys go on turning the slices)
  slider.ondblclick = () => app.times.setOpacity(0.5);
  under.onchange = () => {
    app.setUnder(Number(under.value));
    under.blur();
  };
  part<HTMLButtonElement>('.tl-off').onclick = () => app.setOverlay(false);
  let options = '';
  const refreshOver = (pts: TimePoint[], id: number) => {
    const on = pts.length > 1 && app.times.overlay;
    over.classList.toggle('hidden', !on);
    host.classList.toggle('has-overlay', on);
    if (!on) return;
    const top = pts.find((p) => p.id === id)!;
    const u = app.times.underPoint()!;
    const two = u.id !== id;
    const pct = Math.round((1 - app.times.opacity) * 100);
    part('.tl-mix').classList.toggle('hidden', !two);
    part('.tl-alone').classList.toggle('hidden', two);
    part('.tl-alone').textContent = `${top.label} alone – choose another CBCT to see it over ${top.label}`;
    part('.tl-mix-name').textContent = `${top.label} transparency`;
    over.querySelector('.tl-mix')!.setAttribute('title', `0 %: only ${top.label} · 100 %: only ${u.label} · double-click: half and half`);
    part('output').textContent = `${pct} %`;
    if (Number(slider.value) !== pct) slider.value = String(pct);
    const opts = pts.map((p) => `<option value="${p.id}">${esc(p.label)}</option>`).join('');
    if (opts !== options) under.innerHTML = options = opts;
    under.value = String(u.id);
    part('.tl-under').classList.toggle('hidden', !two);
  };
  el.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button');
    if (!b) return;
    if (b.dataset.step) app.stepTime(Number(b.dataset.step) as -1 | 1);
    else if (b.dataset.time) app.showTime(Number(b.dataset.time));
    else if (b.dataset.overlay) app.setOverlay(!app.times.overlay);
    else onAdd?.();
    // (the brackets keep working, and Space does not press the button again)
    b.blur();
  });
  return () => {
    const pts = app.times.points();
    const on = app.times.active && pts.length > 1;
    el.classList.toggle('hidden', !on);
    host.classList.toggle('has-timeline', on);
    const id = app.times.shown()?.id ?? 0;
    refreshOver(on ? pts : [], id);
    if (!on) return void (html = el.innerHTML = '');
    const at = pts.findIndex((p) => p.id === id);
    const chip = (p: TimePoint) => {
      const w = whenText(pts, p);
      const sub = [w.date, w.since].filter(Boolean).join(' · ');
      const what = p.followUp ? '' : ' – the CBCT the plan is made on';
      return `<button class="tl-chip ${p.id === id ? 'on' : ''}" data-time="${p.id}" aria-pressed="${p.id === id}" title="${esc(`${p.label}${sub ? ` (${sub})` : ''}${what}`)}"><b>${esc(p.label)}</b>${sub ? `<span>${esc(w.since || w.date)}</span>` : ''}</button>`;
    };
    const next =
      `<button class="tl-step" data-step="-1" ${at <= 0 ? 'disabled' : ''} title="The CBCT before ( [ )" aria-label="The CBCT before">‹</button>` +
      `<div class="tl-chips">${pts.map(chip).join('')}</div>` +
      `<button class="tl-step" data-step="1" ${at >= pts.length - 1 ? 'disabled' : ''} title="The CBCT after ( ] )" aria-label="The CBCT after">›</button>` +
      `<span class="tl-keys muted"><kbd>[</kbd> <kbd>]</kbd> switch</span>` +
      `<button class="tl-overlay ${app.times.overlay ? 'on' : ''}" data-overlay="1" aria-pressed="${app.times.overlay}" title="See two CBCTs at once: the shown one over another, as transparent as you like">Transparency</button>` +
      (onAdd ? '<button class="tl-add" title="Add another CBCT of this patient">+ CBCT</button>' : '');
    if (next === html) return;
    el.innerHTML = html = next;
    el.querySelector('.tl-chip.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };
}

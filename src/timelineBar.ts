// The strip above the views once a patient has more than one CBCT: the time points from the first to
// the last, the shown one highlighted. Click one, or step with ‹ › – on the keyboard with [ and ].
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
  el.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button');
    if (!b) return;
    if (b.dataset.step) app.stepTime(Number(b.dataset.step) as -1 | 1);
    else if (b.dataset.time) app.showTime(Number(b.dataset.time));
    else onAdd?.();
    // (the brackets keep working, and Space does not press the button again)
    b.blur();
  });
  return () => {
    const pts = app.times.points();
    const on = app.times.active && pts.length > 1;
    el.classList.toggle('hidden', !on);
    host.classList.toggle('has-timeline', on);
    if (!on) return void (html = el.innerHTML = '');
    const id = app.times.shown()?.id ?? 0;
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
      (onAdd ? '<button class="tl-add" title="Add another CBCT of this patient">+ CBCT</button>' : '');
    if (next === html) return;
    el.innerHTML = html = next;
    el.querySelector('.tl-chip.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };
}

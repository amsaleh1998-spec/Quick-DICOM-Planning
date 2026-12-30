// Instructions that would otherwise only be a hover tooltip (which touch screens never show): a
// control marked data-howto puts its tooltip into the status bar when it is clicked or tapped – the
// ruler, the segment and nerve tools, the waxup's drag modes, the input settings … – so whoever
// picks a tool reads how to use it. The text is the control's title, or data-howto="…" when that is
// too long for one line.

import { setStatus } from './shell';

document.addEventListener(
  'click',
  (e) => {
    const el = (e.target as Element | null)?.closest<HTMLElement>('[data-howto]');
    if (!el || (el as HTMLButtonElement).disabled) return;
    // a shorter version for the one-line status bar where the tooltip is long
    const text = el.dataset.howto || el.getAttribute('title');
    // (after the control's own handler; an error it reported stays)
    if (text) setTimeout(() => document.getElementById('status-msg')?.classList.contains('error') || setStatus(text), 0);
  },
  true,
);

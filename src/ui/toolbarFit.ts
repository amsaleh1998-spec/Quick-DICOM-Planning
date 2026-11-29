// The top bar stays one row at any window width: what does not fit moves into a "More" menu (⋯) –
// window / level first, then Clear, then the ruler – and comes back when there is room again.

import { bindPopover } from './popover';
import { $ } from './shell';

const bar = $('toolbar');
const more = $<HTMLButtonElement>('btn-more');
const pop = $('pop-more');
const slot = $('more-items');

/** What may move into the menu, in the order it does. */
const ITEMS = [$('wl-group'), $('btn-clear-measure'), $('btn-ruler')];
/** where each belongs in the bar */
const homes = ITEMS.map((el) => {
  const mark = document.createComment(`(${el.id || el.className} goes here)`);
  el.before(mark);
  return mark;
});

bindPopover(more, pop, { align: 'right' });

const overflows = () => bar.scrollWidth > bar.clientWidth + 1;

/** Put everything back, then move items into the menu until the bar fits. */
export function fitToolbar() {
  ITEMS.forEach((el, i) => homes[i].after(el));
  more.classList.add('hidden');
  if (!overflows()) return;
  more.classList.remove('hidden');
  for (const el of ITEMS) {
    if (el.classList.contains('hidden')) continue; // (not shown anyway, e.g. window / level with no scan)
    slot.append(el);
    if (!overflows()) break;
  }
  // nothing visible left in the menu: no button for it
  more.classList.toggle('hidden', !ITEMS.some((el) => el.parentElement === slot && !el.classList.contains('hidden')));
}

let pending = 0;
const later = () => {
  cancelAnimationFrame(pending);
  pending = requestAnimationFrame(fitToolbar);
};
new ResizeObserver(later).observe(bar);
// (a scan opened or closed shows or hides window / level: the bar's content changes width)
new MutationObserver(later).observe(ITEMS[0], { attributes: true, attributeFilter: ['class'] });
fitToolbar();

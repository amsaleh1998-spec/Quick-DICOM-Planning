// Small steps of the selected waxup tooth: the arrow keys (along the tooth direction nearest to the
// arrow in the view last used) and the step buttons of the Waxup panel. The editor that makes them
// (src/views/waxupEdit.ts) loads with the panel.

import type { WaxStep } from '../views/waxupEdit';
import { app } from './shell';

const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
let last = 0;

/** Steps made quickly one after the other are undone together. */
function stepStarts() {
  const now = performance.now();
  if (now - last > 1000) app.commitHistory();
  last = now;
}

/** Arrow key with a tooth selected (Shift: larger steps, Ctrl: turn / size). True: the key was used. */
export function nudgeTooth(e: KeyboardEvent): boolean {
  const dir = ARROWS[e.key];
  const w = app.wax;
  if (!dir || e.altKey || !w.editing || w.selected === null || app.ruler || app.drawing?.length) return false;
  if (document.querySelector('.modal-backdrop:not([style*="display: none"])')) return false;
  const v = app.activeView?.waxSteps ?? app.view3d.waxSteps;
  if (!v) return false;
  e.preventDefault();
  stepStarts();
  v.nudge(dir, e.shiftKey ? 0.5 : 0.1, e.ctrlKey || e.metaKey);
  return true;
}

/** A step button of the panel. */
export function stepTooth(kind: WaxStep, v: number) {
  stepStarts();
  app.view3d.waxSteps?.step(kind, v);
}

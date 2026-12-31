// Testing panel: the lock screen, the list of the tools inside, and the tool that is open.

import { $, app } from './shell';
import { rail, setMode } from './layout';
import { openTestingTool, testing, testingUnlocked, unlockTesting } from './testingLock';

$('testing-lock-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const pw = $<HTMLInputElement>('testing-lock-pw');
  const ok = unlockTesting(pw.value);
  pw.value = '';
  $('testing-lock-error').classList.toggle('hidden', ok);
  if (!ok) return pw.focus();
  testing.onChange();
  app.changed();
});

$('btn-testing-guide').onclick = () => {
  // (the guide is designed in ② Plan: its tools work on the implants and the 3D view there)
  if (app.mode !== 'plan') {
    setMode('plan');
    rail.select('testing');
  }
  openTestingTool('guide');
  app.changed();
};
$('btn-testing-back').onclick = () => {
  openTestingTool(null);
  app.changed();
};

export function refreshTesting() {
  const open = testingUnlocked();
  const tool = testing.tool === 'guide' && app.mode !== 'plan' ? null : testing.tool;
  $('testing-lock').classList.toggle('hidden', open);
  $('testing-main').classList.toggle('hidden', !open);
  if (rail.current !== 'testing' || !rail.open) $('testing-lock-error').classList.add('hidden');
  $('testing-home').classList.toggle('hidden', !!tool);
  $('testing-head').classList.toggle('hidden', !tool);
  $('guide-main').classList.toggle('hidden', tool !== 'guide');
}

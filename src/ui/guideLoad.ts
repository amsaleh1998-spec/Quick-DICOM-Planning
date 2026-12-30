// The guide designer (src/guide/designer.ts) loads when it is first opened in the Testing panel, or
// when a project with a guide is opened – not with the page. The guide's plan is saved and undone
// without it. While the Testing module is locked (testingLock.ts) it never loads.

import { feature, retryable } from './lazy';
import { $, app } from './shell';
import { testingUnlocked } from './testingLock';
import { allLibrarySleeves } from '../implantLibrary';

let mod: typeof import('../guide/designer') | null = null;
const designer = retryable(() => import('../guide/designer'));
let failed = false;

export function loadGuideDesigner(): Promise<typeof import('../guide/designer')> {
  if (!testingUnlocked()) return Promise.reject(new Error('locked'));
  failed = false;
  return feature('the guide designer', designer).then(
    (m) => {
      if (!mod) {
        mod = m;
        m.initDesigner(app);
        app.changed(); // (its panel shown)
      }
      return m;
    },
    (e) => {
      failed = true;
      throw e;
    },
  );
}

/** The panel's part of the app's refresh; a plan without its designer loaded loads it (its meshes). */
export function refreshGuide(panelOpen: boolean) {
  const open = testingUnlocked();
  // what reaches the designer from elsewhere: the guide export, calibration pieces
  $('btn-export-guide').classList.toggle('hidden', !open);
  $('btn-tube-calibration').classList.toggle('hidden', !open);
  $('btn-lib-calibration').classList.toggle('hidden', !open || !allLibrarySleeves().length);
  // the guide workspace: the panel open on a guide (the 3D view shows what the guide is designed on)
  const ws = open && panelOpen && !!app.guidePlan && !!mod;
  if (ws !== app.guideWorkspace) {
    app.guideWorkspace = ws;
    app.requestRender();
  }
  if (!open) return;
  if (mod) mod.refreshDesigner(panelOpen);
  else if (!failed && (panelOpen || app.guidePlan)) loadGuideDesigner().catch(() => {});
}

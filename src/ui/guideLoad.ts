// The guide designer (src/guide/designer.ts) loads when the Guide panel is first opened, or when a
// project with a guide is opened – not with the page. The guide's plan is saved and undone without it.

import { feature, retryable } from './lazy';
import { app } from './shell';

let mod: typeof import('../guide/designer') | null = null;
const designer = retryable(() => import('../guide/designer'));
let failed = false;

export function loadGuideDesigner(): Promise<typeof import('../guide/designer')> {
  failed = false;
  return feature('the guide designer', designer).then(
    (m) => {
      if (!mod) {
        mod = m;
        m.initDesigner(app);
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
  if (mod) mod.refreshDesigner(panelOpen);
  else if (!failed && (panelOpen || app.guidePlan)) loadGuideDesigner().catch(() => {});
}

// The waxup's editing (src/views/waxupEdit.ts) and its panel (src/ui/waxupPanel.ts) load when the
// Waxup panel is first opened, or when a project with waxup teeth is opened – not with the page.
// Its model, drawing, saving and export (src/waxup/) always load: teeth show without it.

import { setWaxEditorClass } from '../views/waxEditorClass';
import { feature, retryable } from './lazy';
import { app } from './shell';

let panel: typeof import('./waxupPanel') | null = null;
const editorModule = retryable(() => import('../views/waxupEdit'));
const panelModule = retryable(() => import('./waxupPanel'));
let failed = false;

/** Load the waxup editing and panel (once). */
export function loadWaxup(): Promise<void> {
  failed = false;
  return feature('the waxup', async () => {
    const [editor, p] = await Promise.all([editorModule(), panelModule()]);
    setWaxEditorClass(editor.WaxupEditor);
    panel = p;
  }).then(
    () => app.changed(),
    (e) => {
      failed = true; // (tried again when the panel is opened again)
      throw e;
    },
  );
}

/** The panel's part of the app's refresh: loads it when it is needed. */
export function refreshWaxup() {
  if (panel) panel.refreshWaxupPanel();
  else if (!failed && (app.wax.editing || app.wax.model.teeth.length)) loadWaxup().catch(() => {});
}

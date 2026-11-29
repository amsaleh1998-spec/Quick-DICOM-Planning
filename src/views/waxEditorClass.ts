// The waxup's mouse editing (src/views/waxupEdit.ts) loads with the Waxup panel, not with the page
// (src/ui/waxLoad.ts brings both in): until then the views have no editor, and the teeth only show.

import type { WaxupEditor } from './waxupEdit';

let editorClass: typeof WaxupEditor | null = null;

/** The editor class once loaded (null before). */
export function waxEditorClass(): typeof WaxupEditor | null {
  return editorClass;
}

export function setWaxEditorClass(c: typeof WaxupEditor) {
  editorClass = c;
}

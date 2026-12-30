// The mesh viewers on screen (the scan alignment and the mesh editor – both loaded when first used):
// kept here, in the part that always loads, so the SpaceMouse can drive them without loading them.

import type { SpaceMouseTarget } from './spacemouse';

export interface OpenViewer extends SpaceMouseTarget {
  el: HTMLElement;
}

export const meshViewers = {
  /** viewers currently on screen (the SpaceMouse drives the one under the pointer) */
  active: new Set<OpenViewer>(),
  /** the 3Dconnexion driver also sends wheel events while the cap moves: ignore them meanwhile */
  wheelBlockedUntil: 0,
};

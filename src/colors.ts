// Colours shared by the views (canvas drawing) and the interface (CSS): kept here once. The CSS
// gets them as custom properties on the page's root (e.g. var(--curve)) when this loads.

/** the panoramic curve: its line in the axial view, the panoramic's title, the curve list */
export const CURVE_COLOR = '#4fb3ff';

if (typeof document !== 'undefined') document.documentElement.style.setProperty('--curve', CURVE_COLOR);

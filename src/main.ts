// Desktop interface. Each part lives in src/ui/ (one module per panel or area); this file only
// wires the top bar together and redraws everything when the app state changes.

import { bindPopover } from './ui/popover';
import { showHelp } from './ui/help';
import { $, app, setStatus } from './ui/shell';
import { retryable, withFeature } from './ui/lazy';
import { guidePanelOpen, refreshLayout } from './ui/layout';
import { renderRecent, saveProject } from './ui/files';
import './ui/install';
import { refreshPatient } from './ui/patient';
import { openTrackpadGuide, refreshSettings } from './ui/settings';
import { refreshOffline } from './ui/offlineUi';
import { IS_DESKTOP } from './desktop';
import { initDesktop } from './ui/desktopUi';
import { refreshReorientPanel } from './ui/reorientPanel';
import { refreshCurvePanel } from './ui/curvePanel';
import { refreshImplantsPanel } from './ui/implantsPanel';
import { refreshWaxup } from './ui/waxLoad';
import { refreshGuide } from './ui/guideLoad';
import { refreshGingiva } from './ui/gingivaPanel';
import { refreshTesting } from './ui/testingPanel';
import { refreshSegmentsPanel } from './ui/segmentsPanel';
import { refreshNervesPanel } from './ui/nervesPanel';
import { refreshTimeline } from './ui/timelinePanel';
import { refreshScanUi } from './ui/scansPanel';
import { refreshViewSettings } from './ui/viewSettings';
import { refreshUndo } from './ui/undoUi';
import { refreshObjects } from './ui/objectsPanel';
import './ui/keyboard';
import './ui/toolbarFit';
import './ui/howto';
import './ui/libraryPanel';

// ---- top bar -------------------------------------------------------------------
bindPopover($('btn-open-menu'), $('pop-open'), { onOpen: () => void renderRecent() });
bindPopover($('btn-export-menu'), $('pop-export'));
bindPopover($('patient-chip'), $('pop-patient'));
bindPopover($('btn-settings'), $('pop-settings'), { align: 'right', onOpen: () => void refreshOffline() });
$('btn-export-save').onclick = () => saveProject();
// the PDF report (with its PDF library) loads on the first click
const report = retryable(() => import('./ui/report'));
$('btn-export-report').onclick = () => {
  if (!app.vol) {
    setStatus('Open a CBCT first.', true);
    return;
  }
  withFeature('the PDF report', report, (m) => m.exportReport());
};
$('btn-help').onclick = () => showHelp({ trackpadGuide: openTrackpadGuide });

// window / level
const wlGroup = $('wl-group'); // (in the bar, or in its More menu when the window is narrow)
const ww = $<HTMLInputElement>('ww');
const wc = $<HTMLInputElement>('wc');
app.onWindowChange = () => {
  if (document.activeElement !== ww) ww.value = String(Math.round(app.wl.width));
  if (document.activeElement !== wc) wc.value = String(Math.round(app.wl.center));
};
ww.oninput = () => app.setWindow(app.wl.center, Number(ww.value) || 1);
wc.oninput = () => app.setWindow(Number(wc.value) || 0, app.wl.width);
$('btn-auto-wl').onclick = () => app.autoWindow();

// ruler
$('btn-ruler').onclick = () => app.setRuler(!app.ruler);
$('btn-clear-measure').onclick = () => app.clearMeasurements();

// Keep pinch / ctrl+wheel from zooming the whole page (and Safari's page pinch)
window.addEventListener('wheel', (e) => e.ctrlKey && e.preventDefault(), { passive: false });
for (const g of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(g, (e) => e.preventDefault());

// offline support + installability (production build only; the dev server reloads too often)
// (the Windows app has everything installed with it: no service worker)
if ('serviceWorker' in navigator && import.meta.env.PROD && !IS_DESKTOP) {
  navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('Service worker not registered', e));
}

void initDesktop();

// ---- state -> UI -----------------------------------------------------------------
/** Sliders are filled up to their thumb (style.css): keep that in step with their values. */
function syncSliders() {
  for (const r of document.querySelectorAll<HTMLInputElement>('input[type="range"]')) {
    const min = Number(r.min || 0), max = Number(r.max || 100);
    r.style.setProperty('--fill', `${max > min ? ((Number(r.value) - min) / (max - min)) * 100 : 0}%`);
  }
}
document.addEventListener('input', (e) => (e.target as HTMLElement).matches?.('input[type="range"]') && syncSliders(), true);

function refreshUi() {
  refreshLayout();
  refreshPatient();
  refreshSettings();
  refreshUndo();
  $('btn-ruler').classList.toggle('active', app.ruler);
  // no scan open yet: nothing to measure, no window / level to set
  $('btn-ruler').toggleAttribute('disabled', !app.vol);
  $('btn-clear-measure').toggleAttribute('disabled', !app.measurements.length);
  wlGroup.classList.toggle('hidden', !app.vol);
  refreshViewSettings();
  refreshReorientPanel();
  refreshCurvePanel();
  refreshWaxup();
  refreshGingiva();
  refreshTesting();
  refreshGuide(guidePanelOpen());
  refreshImplantsPanel();
  refreshSegmentsPanel();
  refreshNervesPanel();
  refreshScanUi();
  refreshTimeline();
  refreshObjects();
  syncSliders();
}
app.onStateChange = refreshUi;

refreshUi();
app.onWindowChange();
app.requestRender();

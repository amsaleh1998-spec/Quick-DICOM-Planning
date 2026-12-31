import { Timeline } from './timeline';
import { ArchCurve } from './curve';
import { Cylinder, GuideTube, Implant, LibAbutmentPlacement, MUA_ANGLES, PIN_DEFAULT, SLEEVE_TUBE_WALL, TUBE_DEFAULT, apexOf, createImplant, tubeEnds, implantParts, platformOf, setApicalDiameter, setImplantAxis, setImplantLength } from './implant';
import { LibMesh, MeshFrame, abutmentLeans, abutmentsFor, anySleeve, findAbutment, findModel, findPin, findSleeve, implantFrame, libraryShape, meshOf, meshRadius, meshWorld, pinSleeveId, sleevesFor } from './implantLibrary';
import {
  Frame,
  Vec2,
  Vec3,
  add,
  clamp,
  cross,
  deg,
  dot,
  fromFrame,
  identityFrame,
  length,
  neg,
  normalize,
  perpendicular,
  rotateFrame,
  scale,
  sub,
  toFrame,
  addScaled,
} from './math';
import { NERVE_SAFETY_MM, Nerve, createNerve, implantNerveDistance, insertNervePoint } from './nerve';
import { Scan, scansKey } from './scans';
import { Profile, SafetyConflict, SafetySetting, Zone, clampMargin, genericProfile, loadSafety, meshProfile, nerveLimit, safetyConflicts, saveSafety, zoneOf, zoned } from './safety';
import { TubeCollision, tubeCollisions } from './guide/collisions';
import { GuidePlan, newGuideView } from './guide/guidePlan';
import { PinWarning, pinWarnings } from './guide/pins';
import { TriMesh, basisOf, hollowCylinder } from './guide/tubeMesh';
import { CropSpec } from './render';
import { AiLayer, Cut, SEGMENT_PRESETS, Segment, Segmentation, segmentInSlices } from './segment';
import { DS_LABELS, DsLabel } from './ai/dsPlan';
import { TEETH_LABELS } from './ai/teethPlan';
import { AiJawName, LOWER_TEETH, UPPER_TEETH, isTeethModelClass, isToothClass, jawOfClass, mergeAi } from './ai/aiClasses';
import { canalCentrelines } from './ai/canal';
import { Volume, composeAffine, resampleVolume } from './volume';
import type { History } from './history';
import { planHistory } from './planHistory';
import { flipFrom } from './ui/motion';
import { nameForTooth } from './teeth';
import { WaxState } from './waxup/waxApp';
import { invert as invertAffine } from './affine';
import { MprView } from './views/MprView';
import { View3D } from './views/View3D';
import { CrossView, PanoView, PlanAxialView, TangView } from './views/PlanViews';
import { IS_MAC, Pt, View, ViewState, newViewState } from './views/View';

export type Mode = 'mpr' | 'plan';
export type MprTool = 'navigate' | 'rotate' | 'crop';
export type Jaw = 'upper' | 'lower';

/** A panoramic curve plus the view state that belongs to it. */
export interface CurveSlot {
  id: number;
  name: string;
  curve: ArchCurve;
  /** navigation remembered while another curve is active */
  nav: { s: number; focusC: number; panoOffset: number; panoVs: ViewState | null };
}
let nextCurveId = 1;
/** Segmentation / nerve tools: region growing, separation cut, nerve tracing. */
export type SegTool = 'grow' | 'cut' | 'nerve';

export interface Measurement {
  id: number;
  /** 'plane' rulers live on planar slices, 'pano' rulers on the panoramic surface */
  kind: 'plane' | 'pano';
  a: Vec3;
  b: Vec3;
  /** the follow-up CBCT it was measured on (none: the open one) */
  time?: number;
  /** measured from one CBCT to another: the one its other end is on (0: the open one) – shown on both */
  timeB?: number;
}
/** The CBCTs a ruler belongs to (0: the open one). */
export function measurementTimes(m: Measurement): number[] {
  const a = m.time ?? 0;
  return m.timeB === undefined || m.timeB === a ? [a] : [a, m.timeB];
}
let nextMeasurementId = 1;

const INPUT_KEY = 'qdp.input';
function loadInputPreference(): 'mouse' | 'trackpad' {
  try {
    const v = localStorage.getItem(INPUT_KEY);
    if (v === 'mouse' || v === 'trackpad') return v;
  } catch {
    /* storage unavailable */
  }
  return IS_MAC ? 'trackpad' : 'mouse';
}
export function saveInputPreference(v: 'mouse' | 'trackpad') {
  try {
    localStorage.setItem(INPUT_KEY, v);
  } catch {
    /* storage unavailable */
  }
}
export type RenderMode = 'surface' | 'translucent' | 'mip';

/** The guide designer's interaction in the 3D view: rays through the pointer (world). */
export interface GuideTool {
  down(o: Vec3, d: Vec3, e: PointerEvent): boolean;
  move(o: Vec3, d: Vec3, e: PointerEvent): void;
  up(o: Vec3, d: Vec3, moved: boolean): void;
  /** a click (no drag) that `down` left to the view: true when the tool took it */
  click(o: Vec3, d: Vec3): boolean;
  /** a right click (no drag) */
  rightClick(o: Vec3, d: Vec3): void;
  /** the cursor over the view (null: the view's own) */
  hover(o: Vec3, d: Vec3): string | null;
  /** draw on the 3D view's overlay (`project`: world -> view pixels) */
  draw(o: CanvasRenderingContext2D, project: (w: Vec3) => [number, number] | null): void;
  /** a tool of the guide's is on (clicks on the model are the tool's: implants are not picked) */
  active(): boolean;
}

export class App {
  vol: Volume | null = null;
  /** the follow-up CBCTs aligned on this one, and which of them is shown */
  readonly times = new Timeline(
    () => this.vol,
    () => this.changed(),
  );
  /** Origin of the planning/crop frame (volume centre). */
  O: Vec3 = [0, 0, 0];
  /** Orientation frame, changed by Ctrl+Alt rotation in the MPR views. */
  frame: Frame = identityFrame();
  /** In-plane offset angle of each MPR view (keeps the dragged view steady). */
  psi: [number, number, number] = [0, 0, 0];
  /** MPR crosshair (world mm). */
  X: Vec3 = [0, 0, 0];
  crop = { min: [0, 0, 0] as Vec3, max: [0, 0, 0] as Vec3 };
  /** True once the user edited the crop box; otherwise it follows rotations. */
  cropEdited = false;
  wl = { center: 0, width: 1 };
  mode: Mode = 'mpr';
  mprTool: MprTool = 'navigate';

  // planning
  /** the ACTIVE panoramic curve (the panoramic, cross-sections and tangential view follow it) */
  curve: ArchCurve | null = null;
  /** all panoramic curves, e.g. one for the maxilla and one for the mandible */
  curves: CurveSlot[] = [];
  activeCurveId: number | null = null;
  /** true while drawing an additional curve (false = (re)drawing the active one) */
  private drawingNew = false;
  drawing: Vec2[] | null = null;
  /** arc length of the middle cross-section */
  s = 0;
  /** height (frame z) of the axial level / focus */
  focusC = 0;
  crossSpacing = 1;
  /** panoramic shows either a thick slab or a thin slice */
  panoMode: 'slab' | 'slice' = 'slab';
  panoSlab = 12;
  panoSlice = 1;
  panoOffset = 0;
  tangAngle = 0;
  implants: Implant[] = [];
  selectedId: number | null = null;
  /** the side panel shown (set by the UI; saved with projects) */
  currentPanel: () => string | null = () => null;
  /** implant placement in progress (which jaw) */
  placing: Jaw | null = null;
  /** what is being placed: an implant, or an anchor pin */
  placingPin = false;
  /** Set when a press lands on an implant (a click elsewhere deselects it). */
  implantPressed = false;
  /** Show the Implants panel (set by the interface; after a click on an implant). */
  openImplantsPanel: () => void = () => {};
  /** shows the surgical guide in the Testing panel (set by the layout) */
  openGuidePanel: () => void = () => {};
  /** ruler tool active */
  ruler = false;
  measurements: Measurement[] = [];
  /** ruler waiting for its second click (and the view it was started in) */
  pendingMeasurement: { m: Measurement; view: object } | null = null;
  /** measurement under the mouse (Delete removes it) */
  hoverMeasurementId: number | null = null;
  /** measurement clicked last (Delete / Backspace removes it, also when the mouse has moved on) */
  selectedMeasurementId: number | null = null;
  /** what right-drag does */
  rightDrag: 'zoom' | 'wl' = 'zoom';
  /** mouse-wheel events are ignored until then (the SpaceMouse driver also emits wheel events) */
  wheelBlockedUntil = 0;
  /** simplified phone UI: touch gestures instead of mouse interactions */
  touchUi = false;
  /** pointing device: trackpad mode maps two-finger gestures to navigation */
  input: 'mouse' | 'trackpad' = loadInputPreference();
  defaultDiameter = 4;
  /** new implants are tapered (apex 1 mm narrower than the platform) */
  defaultTapered = true;
  defaultLength = 10;
  /** library model of new implants ("Brand / System / size"); null = generic (the values above) */
  defaultModel: string | null = null;
  /** new implants copy the axis of the selected implant */
  placeParallel = true;
  /** the safety margin around implants (a preference kept in this browser, not in the plan) */
  safety: SafetySetting = loadSafety();

  /** 3D rendering settings */
  vr = { mode: 'surface' as RenderMode, lo: 0, hi: 0 };

  /** intraoral scans / surface models placed in the CBCT */
  scans: Scan[] = [];
  /** waxup: library teeth set up on the arch (the Waxup panel) */
  readonly wax = new WaxState();
  /** the surgical guide's plan (saved, undone); null: none started */
  guidePlan: GuidePlan | null = null;
  /** what the guide designer shows (computed from the plan) */
  readonly guideView = newGuideView();
  /** the guide designer's tools in the 3D view (set by it while its panel is open) */
  guideTool: GuideTool | null = null;
  /** the guide plan changed from outside the designer (undo, a project): it computes again */
  onGuideRestored: () => void = () => {};
  /**
   * The guide workspace: the guide designer is open on a guide. The 3D view then shows what the guide
   * is designed on – the model it sits on, the guide, tubes, sleeves and pins: the CBCT's surface, the
   * other scans (an opposing jaw) and the waxup are hidden unless switched on (guideView.showCbct,
   * showOthers). Set by the guide designer.
   */
  guideWorkspace = false;
  /** The CBCT's surface (bone, segments) in 3D. */
  cbct3dShown(): boolean {
    if (!this.guideWorkspace || this.guideView.showCbct) return true;
    // (a guide on a segment is designed on the CBCT's surface itself)
    return this.guidePlan?.base?.kind === 'segment';
  }
  /** A scan or the waxup in 3D: in the guide workspace the scan the guide sits on (unless hidden), the others only when switched on. */
  shownIn3d(scan: Scan | 'waxup'): boolean {
    if (!this.guideWorkspace) return true;
    const b = this.guidePlan?.base;
    if (scan !== 'waxup' && b?.kind === 'scan' && b.id === scan.id) return this.guideView.showBase;
    return this.guideView.showOthers;
  }
  /** the guide designer's results, once it has loaded (for the export and the tests) */
  guideDesigner: { pick(o: Vec3, d: Vec3): Vec3 | null; guide(): unknown; passive(): unknown } | null = null;
  /** draw scan outlines in the 2D views */
  showScanContours = true;
  /** scan selected in the side panel */
  activeScanId: number | null = null;

  // segmentation & nerve tracing
  readonly seg = new Segmentation();
  nerves: Nerve[] = [];
  /** segment that clicks are added to */
  activeSegId: number | null = null;
  /** nerve being traced / edited */
  activeNerveId: number | null = null;
  segTool: SegTool | null = null;
  /** separation cut being drawn (points in the view it was started in) */
  cutDraft: { view: View; pts: Vec3[] } | null = null;
  /** half thickness of new cuts (mm); null = through the whole volume */
  cutDepth: number | null = null;
  /** 3D: render bone that belongs to no segment */
  showUnsegmented = true;
  /** 3D: the segments (and, as chosen, the bone outside them) – or false: the whole scan as before segmenting */
  show3dSegments = true;
  /** tint segments in the 2D slices */
  showSegOverlay = true;
  /** draw the blue panoramic curve (+ slab bounds, R/L) in the axial plan view */
  showCurveAxial = true;
  /** draw the blue curve / level / slab guide lines in the cross-sections */
  showCurveCross = false;

  activeView: View | null = null;
  readonly mprViews: MprView[];
  readonly planAxial: PlanAxialView;
  readonly pano: PanoView;
  readonly crossViews: CrossView[];
  readonly tang: TangView;
  readonly view3d: View3D;
  readonly views: View[];

  /** UI hooks set by main.ts */
  onStateChange: () => void = () => {};
  onWindowChange: () => void = () => {};
  onCursor: (text: string) => void = () => {};
  onStatus: (msg: string, error?: boolean) => void = () => {};
  /** a panoramic curve has just been drawn (the next step is placing implants) */
  onCurveDrawn: () => void = () => {};
  /** show / hide a busy overlay (null hides it) */
  onBusy: (text: string | null) => void = () => {};

  private renderPending = false;
  private uiPending = false;

  constructor() {
    // every gesture (click, drag) is one undo step: commit when it starts and once it has ended
    window.addEventListener(
      'pointerdown',
      () => {
        this.pointersDown++;
        this.commitHistory();
      },
      true,
    );
    // a choice made without a pointer (a select or a box changed from the keyboard) is a step of its
    // own too: what was pending before it is committed first (this runs before the control's handler)
    window.addEventListener(
      'change',
      (e) => {
        const t = e.target as HTMLElement | null;
        if (t instanceof HTMLSelectElement || (t instanceof HTMLInputElement && (t.type === 'checkbox' || t.type === 'radio'))) this.commitHistory();
      },
      true,
    );
    const up = () => {
      this.pointersDown = Math.max(0, this.pointersDown - 1);
      // after the gesture's own handlers (pointerup, click) have run
      setTimeout(() => this.pointersDown === 0 && this.commitHistory(), 0);
    };
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    this.mprViews = [new MprView(this, 0), new MprView(this, 1), new MprView(this, 2)];
    this.planAxial = new PlanAxialView(this);
    this.pano = new PanoView(this);
    const crossVs = newViewState();
    this.crossViews = [new CrossView(this, 0, crossVs), new CrossView(this, 1, crossVs), new CrossView(this, 2, crossVs)];
    this.tang = new TangView(this);
    this.view3d = new View3D(this);
    this.views = [...this.mprViews, this.planAxial, this.pano, ...this.crossViews, this.tang, this.view3d];
    this.history = planHistory(this);
  }

  // ---- scheduling -----------------------------------------------------------

  requestRender() {
    if (this.renderPending) return;
    this.renderPending = true;
    requestAnimationFrame(() => {
      this.renderPending = false;
      this.keyPass++;
      this.inRenderPass = true;
      try {
        for (const v of this.views) v.render();
      } finally {
        this.inRenderPass = false;
      }
    });
  }

  // The change keys below (implants, segments, scans, waxup) are compared by every view each frame.
  // Nothing changes the plan while the views draw, so within one render pass each is made once and
  // shared; outside a pass (tests, the report) it is made afresh.
  private keyPass = 0;
  private inRenderPass = false;
  private keyMemo = new Map<string, { pass: number; key: string }>();
  private memoKey(name: string, make: () => string): string {
    if (!this.inRenderPass) return make();
    const m = this.keyMemo.get(name);
    if (m && m.pass === this.keyPass) return m.key;
    const key = make();
    this.keyMemo.set(name, { pass: this.keyPass, key });
    return key;
  }

  /** State changed: re-render and refresh the side panel. */
  changed() {
    this.scheduleCommit();
    this.requestRender();
    if (this.uiPending) return;
    this.uiPending = true;
    requestAnimationFrame(() => {
      this.uiPending = false;
      this.onStateChange();
    });
  }

  // ---- volume ---------------------------------------------------------------

  setVolume(vol: Volume) {
    this.vol = vol;
    this.times.clear();
    this.projectFile = null; // another scan: saved to a new file
    this.projectPath = null;
    this.O = vol.center;
    this.frame = identityFrame();
    this.psi = [0, 0, 0];
    this.X = vol.center;
    this.resetCrop();
    const w = vol.info.defaultWindow ?? vol.autoWindow();
    this.wl = { ...w };
    this.vr.lo = Math.round(vol.boneThreshold());
    this.vr.hi = vol.max;
    this.curve = null;
    this.curves = [];
    this.activeCurveId = null;
    this.drawing = null;
    this.implants = [];
    this.selectedId = null;
    this.placing = null;
    this.measurements = [];
    this.pendingMeasurement = null;
    this.hoverMeasurementId = null;
    this.s = 0;
    this.focusC = 0;
    this.panoOffset = 0;
    this.tangAngle = 0;
    this.seg.reset(vol);
    this.nerves = [];
    this.scans = [];
    this.wax.clear();
    this.guidePlan = null;
    Object.assign(this.guideView, newGuideView(), { version: this.guideView.version + 1 });
    this.showUnsegmented = true;
    this.show3dSegments = true;
    this.activeSegId = null;
    this.activeNerveId = null;
    this.segTool = null;
    this.cutDraft = null;
    this.fitAll();
    this.onWindowChange();
    this.resetHistory();
    this.markSaved(); // a freshly opened scan has nothing to save yet
    this.changed();
  }

  fitAll() {
    const fitted = new Set<object>();
    for (const v of this.views) {
      v.invalidate();
      if (fitted.has(v.vs)) continue;
      fitted.add(v.vs);
      v.vs.fitted = false;
    }
    this.requestRender();
  }

  setWindow(center: number, width: number) {
    this.wl.center = center;
    this.wl.width = Math.max(1, width);
    this.onWindowChange();
    this.requestRender();
  }

  autoWindow() {
    if (!this.vol) return;
    const w = this.vol.autoWindow();
    this.setWindow(w.center, w.width);
  }

  // ---- MPR orientation ------------------------------------------------------

  rotateAroundView(orient: number, n: Vec3, angle: number) {
    this.frame = rotateFrame(this.frame, n, angle);
    this.psi[orient] -= angle;
    if (!this.cropEdited) this.resetCrop();
    this.changed();
  }

  /** Make every MPR view show the rotated frame axis-aligned. */
  straightenViews() {
    this.psi = [0, 0, 0];
    this.changed();
  }

  resetRotation() {
    this.frame = identityFrame();
    this.psi = [0, 0, 0];
    if (!this.cropEdited) this.resetCrop();
    this.changed();
  }

  viewTiltDeg(orient: number): number {
    const n = this.mprViews[orient].basis().n;
    const ref: Vec3[] = [
      [0, 0, 1],
      [0, 1, 0],
      [-1, 0, 0],
    ];
    return deg(Math.acos(clamp(Math.abs(dot(n, ref[orient])), 0, 1)));
  }

  // ---- crop -----------------------------------------------------------------

  private fullCropBox(): { min: Vec3; max: Vec3 } {
    const min: Vec3 = [Infinity, Infinity, Infinity];
    const max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const c of this.vol!.corners()) {
      const f = toFrame(c, this.O, this.frame);
      for (let a = 0; a < 3; a++) {
        min[a] = Math.min(min[a], f[a]);
        max[a] = Math.max(max[a], f[a]);
      }
    }
    return { min, max };
  }

  resetCrop() {
    if (!this.vol) return;
    const b = this.fullCropBox();
    this.crop = { min: b.min, max: b.max };
    this.cropEdited = false;
    this.changed();
  }

  cropIsFull(): boolean {
    if (!this.vol) return true;
    const b = this.fullCropBox();
    for (let a = 0; a < 3; a++) {
      if (this.crop.min[a] > b.min[a] + 0.01 || this.crop.max[a] < b.max[a] - 0.01) return false;
    }
    return true;
  }

  cropSpec(): CropSpec | null {
    if (!this.vol) return null;
    return { origin: this.O, frame: this.frame, min: this.crop.min, max: this.crop.max };
  }

  /**
   * Bake rotation + crop into a new resampled volume. Curve, implants and
   * crosshair are transformed so the plan stays in place.
   */
  async applyCropAndRotation(onProgress: (f: number) => void) {
    const vol = this.vol;
    if (!vol) return;
    let sp = vol.minSpacing;
    const size = (sp0: number) =>
      [0, 1, 2].reduce((acc, a) => acc * (Math.floor((this.crop.max[a] - this.crop.min[a]) / sp0) + 1), 1);
    while (size(sp) > 300_000_000) sp *= 1.25;
    const R = this.frame;
    const min = this.crop.min.slice() as Vec3;
    const corner0 = fromFrame(min, this.O, R);
    const nv = await resampleVolume(vol, this.O, R, min, this.crop.max, sp, onProgress);
    const toNew = (p: Vec3): Vec3 => {
      const q = sub(p, corner0);
      return [dot(q, R[0]), dot(q, R[1]), dot(q, R[2])];
    };
    const dirToNew = (d: Vec3): Vec3 => [dot(d, R[0]), dot(d, R[1]), dot(d, R[2])];
    const O2 = nv.center;
    const X2 = toNew(this.X);
    const implants = this.implants.map((imp) => ({ ...imp, center: toNew(imp.center), axis: normalize(dirToNew(imp.axis)) }));
    const measurements = this.measurements.map((m) => ({ ...m, a: toNew(m.a), b: toNew(m.b) }));
    this.saveCurveNav();
    const toNewAB = (p: Vec2): Vec2 => [p[0] - min[0] - O2[0], p[1] - min[1] - O2[1]];
    const toNewC = (c: number) => c - min[2] - O2[2];
    const curveSlots = this.curves.map((sl) => ({
      ...sl,
      curve: new ArchCurve(sl.curve.ctrl.map(toNewAB)),
      nav: { ...sl.nav, focusC: toNewC(sl.nav.focusC), panoVs: null },
    }));
    const activeCurveId = this.activeCurveId;
    const focus = toNewC(this.focusC);
    const { s, selectedId, wl } = this;
    const vr = { ...this.vr };
    const tCrop = (c: CropSpec | null): CropSpec | null =>
      c && { origin: toNew(c.origin), frame: c.frame.map(dirToNew) as Frame, min: c.min, max: c.max };
    const segments: Segment[] = this.seg.segments.map((g) => ({
      ...g,
      seeds: g.seeds.map((d) => ({ ...d, p: toNew(d.p), crop: tCrop(d.crop) })),
    }));
    const cuts: Cut[] = this.seg.cuts.map((c) =>
      c.kind === 'plane'
        ? { ...c, pts: c.pts.map(toNew), u: dirToNew(c.u), v: dirToNew(c.v), n: dirToNew(c.n) }
        : { ...c, O: toNew(c.O), F: c.F.map(dirToNew) as Frame },
    );
    const nerves = this.nerves.map((n) => ({ ...n, pts: n.pts.map(toNew) }));
    // scans and the AI result: world_new = R·(world_old − corner0)
    const oldToNew = [
      R[0][0], R[0][1], R[0][2], -(R[0][0] * corner0[0] + R[0][1] * corner0[1] + R[0][2] * corner0[2]),
      R[1][0], R[1][1], R[1][2], -(R[1][0] * corner0[0] + R[1][1] * corner0[1] + R[1][2] * corner0[2]),
      R[2][0], R[2][1], R[2][2], -(R[2][0] * corner0[0] + R[2][1] * corner0[1] + R[2][2] * corner0[2]),
    ];
    const scans = this.scans;
    for (const sc of scans) if (sc.transform) sc.transform = composeAffine(oldToNew, sc.transform);
    // waxup teeth and the arch new teeth are set up on
    const wax = this.wax.model;
    const teeth = wax.teeth;
    const placement = wax.placement;
    const newToOld = invertAffine(oldToNew);
    for (const t of teeth) t.T = composeAffine(oldToNew, t.T);
    for (const pl of Object.values(placement)) {
      pl.O = toNew(pl.O);
      pl.F = pl.F.map(dirToNew) as Frame;
      pl.adjust = composeAffine(oldToNew, composeAffine(pl.adjust, newToOld));
    }
    const oldAi = this.seg.ai;
    const ai: AiLayer | null = oldAi && { ...oldAi, toWorld: composeAffine(oldToNew, oldAi.toWorld ?? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]) };
    const { activeSegId, activeNerveId, showUnsegmented, show3dSegments, showSegOverlay, cutDepth } = this;

    const times = { list: Timeline.moved(this.times.followUps, oldToNew, composeAffine), order: this.times.order, name: this.times.baseName, shown: this.times.shownId, overlay: this.times.overlay, underId: this.times.underId, opacity: this.times.opacity };
    const { projectFile, projectPath } = this; // the same plan: still saved to its file
    this.setVolume(nv);
    this.times.restore(times.list, times.order, times.name);
    this.times.shownId = times.shown;
    Object.assign(this.times, { overlay: times.overlay, underId: times.underId, opacity: times.opacity });
    this.projectFile = projectFile;
    this.projectPath = projectPath;
    this.X = X2;
    this.implants = implants;
    this.measurements = measurements;
    this.selectedId = selectedId;
    this.curves = curveSlots;
    this.activeCurveId = activeCurveId;
    this.curve = this.activeSlot()?.curve ?? null;
    this.s = s;
    this.focusC = focus;
    this.wl = wl;
    this.vr = vr;
    Object.assign(this, { activeSegId, activeNerveId, showUnsegmented, show3dSegments, showSegOverlay, cutDepth });
    this.restoreSegmentation(segments, cuts, nerves, ai);
    this.scans = scans;
    wax.teeth = teeth;
    wax.placement = placement;
    this.resetHistory(); // coordinates changed: earlier states no longer apply
    this.savedKey = null; // the resampled volume itself is a change worth saving
    this.onWindowChange();
    this.fitAll();
    this.changed();
  }

  // ---- planning -------------------------------------------------------------

  setMode(m: Mode) {
    this.mode = m;
    if (m === 'plan' && this.vol && this.focusC === 0 && !this.curve) {
      // start the axial level at the crosshair height
      this.focusC = toFrame(this.X, this.O, this.frame)[2];
    }
    this.changed();
  }

  /** Start drawing: `asNew` adds another curve, otherwise the active curve is (re)drawn. */
  startDrawing(asNew = false) {
    this.drawingNew = asNew || !this.curve;
    this.drawing = [];
    this.placing = null;
    this.segTool = null;
    this.cutDraft = null;
    this.changed();
  }

  cancelDrawing() {
    this.drawing = null;
    this.changed();
  }

  finishCurve() {
    const d = this.drawing;
    this.drawing = null;
    if (d && d.length >= 2) {
      // run from patient right (-a) to patient left (+a)
      if (d[0][0] > d[d.length - 1][0]) d.reverse();
      if (this.drawingNew) this.addCurve(d);
      else this.setCurve(d, false);
      this.s = this.curve!.length / 2;
      this.panoOffset = 0;
      this.pano.vs.fitted = false;
      this.drawingNew = false;
      this.changed();
      this.onCurveDrawn();
      return;
    }
    this.drawingNew = false;
    this.changed();
  }

  /** Replace the active curve's points (creates the first curve when there is none). */
  setCurve(ctrl: Vec2[], _interactive: boolean) {
    const slot = this.activeSlot();
    if (!slot) {
      this.addCurve(ctrl);
      return;
    }
    const prevLen = this.curve?.length;
    this.curve = slot.curve = new ArchCurve(ctrl);
    if (prevLen !== undefined) this.s = clamp(this.s, 0, this.curve.length);
    this.changed();
  }

  activeSlot(): CurveSlot | null {
    return this.curves.find((c) => c.id === this.activeCurveId) ?? null;
  }

  private defaultCurveName(): string {
    const used = new Set(this.curves.map((c) => c.name));
    for (let n = this.curves.length + 1; ; n++) if (!used.has(`Curve ${n}`)) return `Curve ${n}`;
  }

  /** Add a new curve and make it active (its view starts at the current axial level). */
  addCurve(ctrl: Vec2[], name?: string): CurveSlot {
    // the user usually scrolls to the new jaw's level before adding the curve:
    // keep the previous curve's own level
    this.saveCurveNav(true);
    const curve = new ArchCurve(ctrl);
    const slot: CurveSlot = {
      id: nextCurveId++,
      name: name ?? this.defaultCurveName(),
      curve,
      nav: { s: curve.length / 2, focusC: this.focusC, panoOffset: 0, panoVs: null },
    };
    this.curves.push(slot);
    this.activeCurveId = slot.id;
    this.curve = curve;
    this.s = curve.length / 2;
    this.panoOffset = 0;
    this.pano.vs.fitted = false;
    this.changed();
    return slot;
  }

  /** Remember the active curve's navigation (level, position, panoramic offset & zoom). */
  private saveCurveNav(keepLevel = false) {
    const slot = this.activeSlot();
    if (slot) slot.nav = { s: this.s, focusC: keepLevel ? slot.nav.focusC : this.focusC, panoOffset: this.panoOffset, panoVs: { ...this.pano.vs } };
  }

  /** Switch the panoramic, cross-sections and tangential view to another curve. */
  activateCurve(id: number) {
    if (id === this.activeCurveId) return;
    const slot = this.curves.find((c) => c.id === id);
    if (!slot) return;
    this.saveCurveNav();
    this.activeCurveId = id;
    this.curve = slot.curve;
    this.s = clamp(slot.nav.s, 0, slot.curve.length);
    this.focusC = slot.nav.focusC;
    this.panoOffset = slot.nav.panoOffset;
    if (slot.nav.panoVs) Object.assign(this.pano.vs, slot.nav.panoVs);
    else this.pano.vs.fitted = false;
    this.drawing = null;
    this.changed();
  }

  renameCurve(id: number, name: string) {
    const slot = this.curves.find((c) => c.id === id);
    if (!slot) return;
    slot.name = name.trim().slice(0, 40) || slot.name;
    this.changed();
  }

  deleteCurve(id: number) {
    const idx = this.curves.findIndex((c) => c.id === id);
    if (idx < 0) return;
    this.curves.splice(idx, 1);
    if (this.activeCurveId === id) {
      const next = this.curves[Math.min(idx, this.curves.length - 1)];
      this.activeCurveId = null;
      this.curve = null;
      if (next) {
        // restore the remaining curve's own view
        this.activeCurveId = next.id;
        this.curve = next.curve;
        this.s = clamp(next.nav.s, 0, next.curve.length);
        this.focusC = next.nav.focusC;
        this.panoOffset = next.nav.panoOffset;
        if (next.nav.panoVs) Object.assign(this.pano.vs, next.nav.panoVs);
        else this.pano.vs.fitted = false;
      }
    }
    this.changed();
  }

  /** Delete the active curve (the next one, if any, becomes active). */
  clearCurve() {
    this.drawing = null;
    if (this.activeCurveId !== null) this.deleteCurve(this.activeCurveId);
    else this.changed();
  }

  /** The curve an implant belongs to: closest in the axial plane and in height to the curve's level. */
  curveForImplant(imp: Implant): CurveSlot | null {
    if (this.curves.length === 0) return null;
    this.saveCurveNav();
    const f = toFrame(imp.center, this.O, this.frame);
    let best: CurveSlot | null = null;
    let bestScore = Infinity;
    for (const sl of this.curves) {
      const d = sl.curve.nearest(f[0], f[1]).dist;
      const score = d + Math.abs(f[2] - sl.nav.focusC);
      if (score < bestScore) {
        bestScore = score;
        best = sl;
      }
    }
    return best;
  }

  /** Project restore: all curves and which one is active. */
  restoreCurves(list: { name: string; ctrl: Vec2[]; nav?: Partial<CurveSlot['nav']> }[], activeIndex: number) {
    this.curves = list.map((c) => {
      const curve = new ArchCurve(c.ctrl);
      return {
        id: nextCurveId++,
        name: c.name,
        curve,
        nav: { s: c.nav?.s ?? curve.length / 2, focusC: c.nav?.focusC ?? this.focusC, panoOffset: c.nav?.panoOffset ?? 0, panoVs: c.nav?.panoVs ?? null },
      };
    });
    const active = this.curves[Math.max(0, Math.min(activeIndex, this.curves.length - 1))];
    this.activeCurveId = active?.id ?? null;
    this.curve = active?.curve ?? null;
  }

  /** Undo / redo: the curves as they were (same ids keep their own navigation). */
  restoreCurveList(list: [number, string, Vec2[]][]) {
    this.drawing = null;
    const old = new Map(this.curves.map((c) => [c.id, c]));
    const prevActive = this.activeCurveId;
    this.curves = list.map(([id, name, ctrl]) => {
      const o = old.get(id);
      const curve = o && JSON.stringify(o.curve.ctrl) === JSON.stringify(ctrl) ? o.curve : new ArchCurve(ctrl);
      return { id, name, curve, nav: o?.nav ?? { s: curve.length / 2, focusC: this.focusC, panoOffset: 0, panoVs: null } };
    });
    nextCurveId = Math.max(nextCurveId, ...list.map((c) => c[0] + 1));
    const active = this.curves.find((c) => c.id === prevActive) ?? this.curves[this.curves.length - 1] ?? null;
    this.activeCurveId = active?.id ?? null;
    this.curve = active?.curve ?? null;
    if (active && active.id !== prevActive) {
      this.s = clamp(active.nav.s, 0, active.curve.length);
      this.focusC = active.nav.focusC;
      this.panoOffset = active.nav.panoOffset;
      this.pano.vs.fitted = false;
    } else if (this.curve) this.s = clamp(this.s, 0, this.curve.length);
    this.changed();
  }

  /** Curves for saving: current navigation of the active curve included. */
  curvesForSave(): { list: { name: string; ctrl: Vec2[]; nav: CurveSlot['nav'] }[]; active: number } {
    this.saveCurveNav();
    return {
      list: this.curves.map((c) => ({ name: c.name, ctrl: c.curve.ctrl, nav: c.nav })),
      active: Math.max(0, this.curves.findIndex((c) => c.id === this.activeCurveId)),
    };
  }

  /** Thickness actually used for the panoramic reconstruction. */
  panoThickness() {
    return this.panoMode === 'slab' ? this.panoSlab : this.panoSlice;
  }

  setPanoMode(m: 'slab' | 'slice') {
    this.panoMode = m;
    this.changed();
  }

  crossS(k: number) {
    return this.s + (k - 1) * this.crossSpacing;
  }

  /**
   * Plane of cross-section k: across the curve at crossS(k), at the axial level. With an implant
   * selected, the cross-sections follow its axis: they lean mesio-distally with it so that the
   * whole implant lies in them, and the one at the implant's position goes through it. The screen
   * stays upright (an implant tilted buccally shows that tilt). u: buccal -> lingual, v: down.
   */
  crossPlane(k: number): { center: Vec3; u: Vec3; v: Vec3 } | null {
    const curve = this.curve;
    if (!curve) return null;
    const F = this.frame;
    const cpW = (c: { p: [number, number] }) => fromFrame([c.p[0], c.p[1], this.focusC], this.O, F);
    const horiz = (d: [number, number]) => add(scale(F[0], d[0]), scale(F[1], d[1]));
    const cp = curve.at(this.crossS(k));
    const nW = horiz(cp.n);
    const sel = this.selectedImplant();
    if (!sel || sel.hidden) return { center: cpW(cp), u: neg(nW), v: neg(F[2]) };
    const A = dot(sel.axis, F[2]) >= 0 ? sel.axis : neg(sel.axis);
    // normal of a plane containing the axis, as close as possible to the curve's direction
    const across = (t: Vec3) => {
      const T = sub(t, scale(A, dot(t, A)));
      return Math.hypot(T[0], T[1], T[2]) < 1e-3 ? null : normalize(T);
    };
    const Tk = across(horiz(cp.t));
    if (!Tk) return { center: cpW(cp), u: neg(nW), v: neg(F[2]) };
    // in the plane: up as close to the patient's vertical as it gets (the implant keeps its
    // bucco-lingual tilt on screen), buccal -> lingual across it
    const up = normalize(sub(F[2], scale(Tk, dot(F[2], Tk))));
    const N = normalize(sub(sub(nW, scale(up, dot(nW, up))), scale(Tk, dot(nW, Tk))));
    // through the implant where the curve passes it (and parallel to that offset elsewhere)
    const f = toFrame(sel.center, this.O, F);
    const ci = curve.at(curve.nearest(f[0], f[1]).s);
    const Ti = across(horiz(ci.t)) ?? Tk;
    const shift = dot(sub(sel.center, cpW(ci)), Ti);
    return { center: addScaled(cpW(cp), Tk, shift), u: neg(N), v: neg(up) };
  }

  /** Move the cross-sections along the curve by `step` mm (default: the cross-section spacing). */
  moveAlongCurve(dir: number, step = this.crossSpacing) {
    if (!this.curve) return;
    this.s = clamp(this.s + dir * step, 0, this.curve.length);
    this.changed();
  }

  selectedImplant(): Implant | null {
    return this.implants.find((i) => i.id === this.selectedId) ?? null;
  }

  /** Tangential plane: pivot point, vertical axis and current horizontal direction. */
  tangentialPlane(): { pivot: Vec3; axis: Vec3; h: Vec3 } | null {
    const F = this.frame;
    const sel = this.selectedImplant();
    let pivot: Vec3;
    let axis: Vec3;
    let tRef: Vec3;
    if (sel) {
      pivot = sel.center;
      axis = dot(sel.axis, F[2]) >= 0 ? sel.axis : neg(sel.axis);
      if (this.curve) {
        const f = toFrame(pivot, this.O, F);
        const cp = this.curve.at(this.curve.nearest(f[0], f[1]).s);
        tRef = add(scale(F[0], cp.t[0]), scale(F[1], cp.t[1]));
      } else tRef = F[0];
    } else if (this.curve) {
      const cp = this.curve.at(this.s);
      pivot = fromFrame([cp.p[0], cp.p[1], this.focusC], this.O, F);
      axis = F[2];
      tRef = add(scale(F[0], cp.t[0]), scale(F[1], cp.t[1]));
    } else return null;
    let T = sub(tRef, scale(axis, dot(tRef, axis)));
    if (Math.hypot(T[0], T[1], T[2]) < 1e-3) T = cross(axis, F[1]);
    T = normalize(T);
    const N = cross(axis, T);
    const a = (this.tangAngle * Math.PI) / 180;
    return { pivot, axis, h: normalize(add(scale(T, Math.cos(a)), scale(N, Math.sin(a)))) };
  }

  startPlacing(jaw: Jaw, pin = false) {
    this.placing = jaw;
    this.placingPin = pin;
    this.ruler = false;
    this.drawing = null;
    this.segTool = null;
    this.cutDraft = null;
    this.changed();
  }

  /** Apical direction for an upper (apex up) or lower (apex down) implant. */
  apicalDirection(jaw: Jaw): Vec3 {
    return jaw === 'lower' ? neg(this.frame[2]) : this.frame[2];
  }

  /** Place a new implant of the jaw being placed with its centre at w. */
  placeImplantAt(w: Vec3) {
    if (this.placingPin) return this.placePinAt(w);
    const jaw = this.placing ?? 'lower';
    const apical = this.apicalDirection(jaw);
    const ref = this.selectedImplant();
    let axis = apical;
    let sameJaw = false;
    if (this.placeParallel && ref) {
      sameJaw = dot(ref.axis, apical) >= 0;
      axis = sameJaw ? ref.axis : neg(ref.axis);
    }
    const imp = createImplant(w, normalize(axis), this.defaultDiameter, this.defaultLength);
    if (this.defaultTapered) setApicalDiameter(imp, Math.round((imp.diameter - 1) * 10) / 10);
    if (this.defaultModel && findModel(this.defaultModel)) {
      // the default model, centred where the generic implant would be
      this.applyModel(imp, this.defaultModel);
      imp.center = w;
    }
    // named after the tooth it replaces (from where it sits on the arch); changed in the panel's chart
    imp.name = nameForTooth(this, imp);
    if (sameJaw && ref?.abutment) imp.abutment = { ...ref.abutment };
    // the prosthetic axis is shown from the start (a parallel implant takes its reference's choice)
    imp.showProstheticAxis = sameJaw && ref ? ref.showProstheticAxis : true;
    this.implants.push(imp);
    this.placing = null;
    this.tangAngle = 0;
    this.selectImplant(imp.id, true);
  }

  /** Place a new anchor pin of the jaw being placed, entering the bone at w (custom; the last library pin chosen). */
  placePinAt(w: Vec3) {
    const jaw = this.placing ?? 'lower';
    const axis = normalize(this.apicalDirection(jaw));
    const { diameter, length, depth } = PIN_DEFAULT;
    // entering at w, `depth` deep: its centre is that far along, less half its length
    const pin = createImplant(addScaled(w, axis, depth - length / 2), axis, diameter, length);
    pin.pin = { depth, lib: null };
    pin.name = `Pin ${this.implants.filter((i) => i.pin).length + 1}`;
    pin.showProstheticAxis = false;
    this.implants.push(pin);
    this.placing = null;
    this.placingPin = false;
    if (this.lastPin && findPin(this.lastPin)) this.setPinLib(pin, this.lastPin);
    this.selectImplant(pin.id, true);
  }
  /** the library pin chosen last: new pins get it */
  lastPin: string | null = null;

  /**
   * Make a pin a library pin (its diameter and length, its tube built around its sleeve) or custom
   * again (null: it keeps its size; its tube becomes a custom one). The point where it enters the
   * bone stays where it is.
   */
  setPinLib(pin: Implant, id: string | null) {
    if (!pin.pin) return;
    const entry = addScaled(apexOf(pin), pin.axis, -pin.pin.depth);
    if (id === null) {
      pin.pin = { ...pin.pin, lib: null };
      if (pin.tube?.sleeve) this.setTubeSleeve(pin, null);
    } else {
      const f = findPin(id);
      if (!f) return;
      pin.diameter = f.pin.diameter;
      pin.apicalDiameter = null;
      pin.length = f.pin.length;
      const depth = Math.min(pin.pin.depth, f.pin.length);
      pin.pin = { depth, lib: { id, name: f.pin.name } };
      pin.center = addScaled(entry, pin.axis, depth - f.pin.length / 2);
      if (!pin.tube) pin.tube = { ...TUBE_DEFAULT };
      this.setTubeSleeve(pin, pinSleeveId(id));
    }
    this.lastPin = id;
    this.changed();
  }

  /** Change how deep a pin goes into the bone (its entry point moves, its tip stays). */
  setPinDepth(pin: Implant, depth: number) {
    if (!pin.pin) return;
    pin.pin = { ...pin.pin, depth: Math.max(0.5, Math.min(depth, pin.length)) };
    this.changed();
  }

  /** Switch the safety margin on or off, or change it (mm); kept in this browser. */
  setSafety(s: Partial<SafetySetting>) {
    const next = { on: s.on ?? this.safety.on, mm: clampMargin(s.mm ?? this.safety.mm) };
    if (next.on === this.safety.on && next.mm === this.safety.mm) return;
    this.safety = next;
    saveSafety(next);
    this.changed();
  }

  /** How close to a nerve an implant may come before it is flagged (mm): 2 mm, or a wider safety margin while it is on. */
  nerveLimit(): number {
    return nerveLimit(this.safety, NERVE_SAFETY_MM);
  }

  /** An implant's outline round its axis: its library mesh's, or its generic shape's. */
  implantProfile(imp: Implant): Profile {
    const m = imp.lib ? meshOf(imp.lib.id) : null;
    return m ? meshProfile(m) : genericProfile(imp);
  }

  private zoneCache = new WeakMap<Implant, { key: string; zone: Zone }>();
  /** The zones of the safety margin (none while it is off). */
  safetyZones(): Zone[] {
    if (!this.safety.on) return [];
    const m = this.safety.mm;
    return this.implants.filter(zoned).map((imp) => {
      const key = JSON.stringify([imp.center, imp.axis, imp.length, imp.diameter, imp.apicalDiameter, imp.lib?.id, imp.lib ? libraryShape(imp.lib.id) : 0, m]);
      const c = this.zoneCache.get(imp);
      if (c && c.key === key) return c.zone;
      const zone = zoneOf(imp, m, this.implantProfile(imp));
      this.zoneCache.set(imp, { key, zone });
      return zone;
    });
  }

  private safetyCache = new Map<number, { key: string; list: SafetyConflict[] }>();
  /** What comes inside an implant's safety margin: another implant's margin, a tooth root (none while it is off). */
  safetyConflicts(imp: Implant): SafetyConflict[] {
    if (!this.safety.on || imp.pin) return [];
    const key = this.implantsKey() + this.segKey();
    const c = this.safetyCache.get(imp.id);
    if (c && c.key === key) return c.list;
    const nerves = this.nerveDistances(imp).map(({ nerve, d }) => ({ name: nerve.name, d }));
    const list = safetyConflicts(this.implants, this.seg, imp, this.safety.mm, nerves, (i) => this.implantProfile(i));
    this.safetyCache.set(imp.id, { key, list });
    return list;
  }

  private pinWarnCache = new Map<number, { key: string; list: PinWarning[] }>();
  /** What an anchor pin comes too close to: a nerve, a tooth root, an implant. */
  pinWarnings(pin: Implant): PinWarning[] {
    if (!pin.pin) return [];
    const key = this.implantsKey() + this.segKey();
    const c = this.pinWarnCache.get(pin.id);
    if (c && c.key === key) return c.list;
    const list = pinWarnings(this, pin);
    this.pinWarnCache.set(pin.id, { key, list });
    return list;
  }

  /**
   * Make an implant a library model (null: generic again, keeping its size). The platform stays
   * where it is; diameter, apex and length become the model's measured ones.
   */
  applyModel(imp: Implant, id: string | null) {
    if (!id) {
      imp.lib = null;
      this.keepFittingAbutment(imp);
      this.keepFittingSleeve(imp);
      return;
    }
    const f = findModel(id);
    if (!f) return;
    const p = platformOf(imp);
    const sz = f.size;
    imp.length = sz.len;
    imp.diameter = sz.dia;
    imp.apicalDiameter = sz.apex < sz.dia - 0.05 ? sz.apex : null;
    imp.center = addScaled(p, imp.axis, sz.len / 2);
    imp.lib = { id, top: sz.top };
    meshOf(id); // start loading its mesh
    this.keepFittingAbutment(imp);
    this.keepFittingSleeve(imp);
  }

  /**
   * After a change of model: a library abutment that does not fit the new one becomes a generic MUA
   * of its angulation and gingival height (only abutments of the model's own system and size fit).
   */
  private keepFittingAbutment(imp: Implant) {
    const ab = imp.abutment;
    if (!ab?.lib) return;
    // (with its library not here, it cannot be checked: it stays as it is)
    if (!findAbutment(ab.lib.id)) return;
    if (!this.abutmentChoices(imp).some((c) => c.id === ab.lib!.id)) ab.lib = null;
  }

  /** Whether a library model's mesh is loaded (starts loading it if not). */
  libraryMeshLoaded(id: string): boolean {
    return !!meshOf(id);
  }

  selectImplant(id: number | null, snap: boolean) {
    const changed = this.selectedId !== id;
    this.selectedId = id;
    const imp = this.selectedImplant();
    if (imp && snap && this.curve) {
      const f = toFrame(imp.center, this.O, this.frame);
      this.s = this.curve.nearest(f[0], f[1]).s;
      this.focusC = f[2];
    }
    if (changed) this.tangAngle = 0;
    this.changed();
  }

  deleteImplant(id: number) {
    this.implants = this.implants.filter((i) => i.id !== id);
    if (this.selectedId === id) this.selectedId = null;
    this.changed();
  }

  implantChanged(_imp: Implant | null, final = false) {
    this.followSelected();
    this.changed();
    if (final) this.commitHistory();
  }

  // ---- undo / redo (see planHistory.ts) ------------------------------------------

  private history!: History;
  private commitTimer = 0;
  private pointersDown = 0;

  /** while true, nothing is recorded: a change made in several parts becomes one step */
  private historyHeld = false;

  /** Record the changes since the last commit as one undo step. */
  commitHistory() {
    clearTimeout(this.commitTimer);
    if (this.historyHeld) return;
    this.history?.commit();
  }

  /** Edits outside a gesture (typing, sliders, keys) become a step once they have settled. */
  private scheduleCommit() {
    clearTimeout(this.commitTimer);
    this.commitTimer = window.setTimeout(() => {
      if (this.pointersDown > 0) this.scheduleCommit(); // still dragging
      else this.commitHistory();
    }, 400);
  }

  /** the plan as it was last saved or opened; null = changed in a way the plan text does not show */
  private savedKey: string | null = null;
  /** The project file the plan was saved to or opened from (Chrome / Edge): Save writes to it again. */
  projectFile: FileSystemFileHandle | null = null;
  /** The same in the Windows app, for a project it was handed (double-clicked) or saved by path. */
  projectPath: string | null = null;

  /** The current plan is what is in the project file (just saved or opened). */
  markSaved() {
    this.savedKey = this.history?.stateKey() ?? null;
    this.changed();
  }

  /** Something outside the plan history changed (e.g. the patient's name). */
  markUnsaved() {
    this.savedKey = null;
    this.changed();
  }

  /** The plan has changes that are not in a project file yet (the demo volume never counts). */
  get unsaved(): boolean {
    return !!this.vol && this.vol.info.source !== 'Demo phantom' && (this.savedKey === null || this.history.stateKey() !== this.savedKey);
  }

  /** Start a new history (new scan, project opened, coordinates changed). */
  resetHistory() {
    clearTimeout(this.commitTimer);
    this.history?.reset();
  }

  get undoCount() {
    return this.history.undoCount;
  }
  get redoCount() {
    return this.history.redoCount;
  }

  /** Undo the last change of the plan; returns what it changed, or null when there is nothing to undo. */
  undo(): string[] | null {
    clearTimeout(this.commitTimer);
    this.drawing = null;
    this.cutDraft = null;
    this.cancelPendingMeasurement();
    return this.history.undo();
  }

  redo(): string[] | null {
    clearTimeout(this.commitTimer);
    this.drawing = null;
    this.cutDraft = null;
    this.cancelPendingMeasurement();
    return this.history.redo();
  }

  // ---- timeline (follow-up CBCTs) -----------------------------------------------

  /** Show the CBCT before (-1) / after (+1) the one shown. */
  stepTime(d: -1 | 1) {
    if (!this.times.active) return;
    if (this.times.step(d)) this.afterTimeShown();
    else this.onStatus(`${this.times.shownPoint()?.label ?? ''} is the ${d < 0 ? 'first' : 'last'} CBCT of the timeline.`);
  }

  showTime(id: number) {
    if (this.times.show(id)) this.afterTimeShown();
  }

  private afterTimeShown() {
    // (picking segments and tracing nerves work on the open CBCT)
    if (this.times.shown() && this.segTool) this.setSegToolOff();
    if (this.selectedMeasurementId !== null && !this.measurementShown(this.measurements.find((m) => m.id === this.selectedMeasurementId))) this.selectedMeasurementId = null;
    this.hoverMeasurementId = null;
    this.onTimeShown();
  }
  private setSegToolOff() {
    this.segTool = null;
    this.cutDraft = null;
  }
  /** The transparency mode: the shown CBCT over another one. */
  setOverlay(on: boolean) {
    this.times.setOverlay(on);
    this.afterTimeShown();
  }
  /** Which CBCT lies under the shown one. */
  setUnder(id: number) {
    this.times.setUnder(id);
    this.afterTimeShown();
  }
  /** Back to the open CBCT, for what works on its own grey values. */
  toPlanned(why: string) {
    if (!this.times.shown() && !this.times.under()) return;
    this.times.shownId = 0;
    this.times.overlay = false;
    this.onStatus(`Back to ${this.times.shownPoint()?.label ?? 'the open CBCT'}, the CBCT the plan is made on. ${why}`);
    this.changed();
  }
  /**
   * Rulers belong to the CBCT they were measured on – from one CBCT to another, to both. One that
   * waits for its second point is always there: the other CBCT may be where it ends.
   */
  measurementShown(m: Measurement | undefined): boolean {
    if (!m) return false;
    if (m === this.pendingMeasurement?.m) return true;
    const ids = this.times.visibleIds();
    return measurementTimes(m).some((t) => ids.includes(t));
  }
  /** "T0 – T1" for a ruler from one CBCT to another, in the timeline's order; '' for the others. */
  measurementSpan(m: Measurement): string {
    const on = measurementTimes(m);
    if (on.length < 2) return '';
    return this.times.points().filter((p) => on.includes(p.id)).map((p) => (p.label.length > 14 ? `${p.label.slice(0, 13)}…` : p.label)).join(' – ');
  }
  /** The CBCT a ruler's second point is put on now. */
  endMeasurement(m: Measurement) {
    const ids = this.times.visibleIds(); // (the one under first)
    const from = m.time ?? 0;
    const to = [...ids].reverse().find((id) => id !== from) ?? from;
    if (to === from) delete m.timeB;
    else m.timeB = to;
  }
  onTimeShown: () => void = () => {};

  // ---- implant visibility -------------------------------------------------------

  setImplantHidden(id: number, hidden: boolean) {
    const imp = this.implantById(id);
    if (!imp) return;
    imp.hidden = hidden;
    if (hidden && this.selectedId === id) this.selectedId = null; // nothing invisible stays editable
    this.changed();
  }

  setAbutmentHidden(id: number, hidden: boolean) {
    const imp = this.implantById(id);
    if (!imp) return;
    imp.abutmentHidden = hidden;
    this.changed();
  }

  showAllImplants() {
    for (const i of this.implants) {
      i.hidden = false;
      i.abutmentHidden = false;
    }
    this.changed();
  }

  /**
   * Keep the cross-sections on the selected implant: whenever it moves (or its
   * shape changes) the middle cross-section jumps to its position on the curve.
   * Scrolling the cross-sections afterwards is still free.
   */
  followSelected() {
    const imp = this.selectedImplant();
    if (!imp || !this.curve) return;
    const f = toFrame(imp.center, this.O, this.frame);
    this.s = clamp(this.curve.nearest(f[0], f[1]).s, 0, this.curve.length);
  }

  /** Rename an implant (empty names fall back to "Implant <id>"). */
  renameImplant(id: number, name: string) {
    const imp = this.implantById(id);
    if (!imp) return;
    imp.name = name.trim().slice(0, 40) || `Implant ${id}`;
    this.changed();
  }

  implantById(id: number | null) {
    return this.implants.find((i) => i.id === id) ?? null;
  }

  /** Make the implant parallel to the frame's vertical axis (rotating around its platform). */
  uprightImplant(id: number) {
    const imp = this.implantById(id);
    if (!imp) return;
    setImplantAxis(imp, dot(imp.axis, this.frame[2]) >= 0 ? this.frame[2] : neg(this.frame[2]));
    this.followSelected();
    this.changed();
  }

  /** Make implant `id` parallel to implant `refId` (rotating around its platform). */
  makeParallel(id: number, refId: number) {
    const imp = this.implantById(id);
    const ref = this.implantById(refId);
    if (!imp || !ref || imp === ref) return;
    setImplantAxis(imp, ref.axis.slice() as Vec3);
    this.followSelected();
    this.changed();
  }

  /** Swap platform and apex. */
  flipImplant(id: number) {
    const imp = this.implantById(id);
    if (!imp) return;
    imp.axis = neg(imp.axis);
    this.followSelected();
    this.changed();
  }

  setLength(id: number, length: number) {
    const imp = this.implantById(id);
    if (!imp) return;
    setImplantLength(imp, length);
    this.followSelected();
    this.changed();
  }

  /** Buccal direction at the implant (curve normal), used as 0° for abutment rotation. */
  private buccalAt(imp: Implant): Vec3 {
    const F = this.frame;
    if (this.curve) {
      const f = toFrame(imp.center, this.O, F);
      const cp = this.curve.at(this.curve.nearest(f[0], f[1]).s);
      return add(scale(F[0], cp.n[0]), scale(F[1], cp.n[1]));
    }
    return neg(F[1]);
  }

  /** In-plane basis around the implant's coronal direction: [up, buccal, mesial-ish]. */
  private abutmentBasis(imp: Implant): [Vec3, Vec3, Vec3] {
    const up = neg(imp.axis);
    const b0 = this.buccalAt(imp);
    let B = sub(b0, scale(up, dot(b0, up)));
    B = Math.hypot(B[0], B[1], B[2]) < 1e-3 ? perpendicular(up) : normalize(B);
    return [up, B, cross(up, B)];
  }

  /**
   * A library abutment's mesh frame in the world (null: none, a generic MUA, or its library is not
   * here – then it is drawn as a generic MUA of its angulation and height). The mesh's z is the
   * implant's coronal direction; it is turned around it so that the direction its head leans (its
   * prosthetic axis, seen from above) points at `rotation` (0 = buccal), as the generic MUA's does.
   */
  abutmentFrame(imp: Implant): (MeshFrame & { id: string }) | null {
    const ab = imp.abutment;
    if (!ab?.lib) return null;
    const f = findAbutment(ab.lib.id);
    if (!f) return null;
    const [up, B, M] = this.abutmentBasis(imp);
    const r = (ab.rotation * Math.PI) / 180;
    const T = add(scale(B, Math.cos(r)), scale(M, Math.sin(r)));
    const Tp = cross(up, T);
    const d = f.abutment.axis.d;
    const hl = Math.hypot(d[0], d[1]);
    const [hx, hy] = abutmentLeans(f.abutment) ? [d[0] / hl, d[1] / hl] : [1, 0];
    return { id: ab.lib.id, o: platformOf(imp), e1: sub(scale(T, hx), scale(Tp, hy)), e2: add(scale(T, hy), scale(Tp, hx)), e3: up };
  }

  /** The implant's hex follows its abutment: a library abutment that leans (and is in the library here). */
  hexFollowsAbutment(imp: Implant): boolean {
    const f = imp.abutment?.lib ? findAbutment(imp.abutment.lib.id) : null;
    return !!f && abutmentLeans(f.abutment);
  }

  /**
   * The implant's mesh frame in the world, the same for every view and export. A library abutment is
   * stored seated in its implants' connection, so with one that leans the implant is drawn in the
   * abutment's frame: it turns with it, also while the abutment is hidden. Otherwise its own frame.
   */
  implantMeshFrame(imp: Implant): MeshFrame {
    return (this.hexFollowsAbutment(imp) && this.abutmentFrame(imp)) || implantFrame(platformOf(imp), imp.axis);
  }

  /** Where a library abutment sits, for its outline and prosthetic axis (null: not a library one here). */
  libAbutmentPlacement(imp: Implant): LibAbutmentPlacement | null {
    const fr = this.abutmentFrame(imp);
    if (!fr) return null;
    const a = findAbutment(fr.id)!.abutment;
    const w = (v: readonly number[]): Vec3 => add(add(scale(fr.e1, v[0]), scale(fr.e2, v[1])), scale(fr.e3, v[2]));
    const m = meshOf(fr.id);
    return { o: fr.o, up: fr.e3, height: Math.max(0.5, a.top), radius: m ? meshRadius(m) : 2.4, axisStart: add(fr.o, w(a.axis.p)), axisDir: normalize(w(a.axis.d)) };
  }

  /** A library abutment's mesh in the world, when it is shown and loaded. */
  abutmentMesh(imp: Implant): { pos: Float32Array; idx: Uint32Array; mesh: LibMesh; frame: MeshFrame } | null {
    if (imp.hidden || imp.abutmentHidden) return null;
    const fr = this.abutmentFrame(imp);
    const m = fr ? meshOf(fr.id) : null;
    return fr && m ? { pos: meshWorld(imp.abutment!, m, fr), idx: m.idx, mesh: m, frame: fr } : null;
  }

  // ---- guide tubes (surgical guide) ---------------------------------------------

  private tubeMeshes = new WeakMap<Implant, { key: string; mesh: TriMesh }>();

  /** An implant's guide tube as a world mesh (null: none, or hidden). */
  tubeMesh(imp: Implant): TriMesh | null {
    const t = imp.tube;
    const e = tubeEnds(imp);
    if (!t || !e || imp.hidden || imp.tubeHidden) return null;
    const key = JSON.stringify([t, e.bottom, e.up]);
    const c = this.tubeMeshes.get(imp);
    if (c && c.key === key) return c.mesh;
    const mesh = hollowCylinder(e.bottom, e.up, t.height, t.inner / 2, t.outer / 2, 64);
    this.tubeMeshes.set(imp, { key, mesh });
    return mesh;
  }

  /** Give an implant a guide tube (the defaults, or the last one set), change it, or remove it (null). */
  setTube(imp: Implant, tube: Partial<GuideTube> | null) {
    if (tube === null) imp.tube = null;
    else {
      const base = imp.tube ?? this.lastTube ?? TUBE_DEFAULT;
      const t = { ...base, ...tube };
      // a bore narrower than the outside (at least 0.4 mm of wall)
      t.inner = Math.max(0.5, Math.min(t.inner, 20));
      t.outer = Math.max(t.inner + 0.4, Math.min(t.outer, 25));
      t.height = Math.max(0.5, Math.min(t.height, 30));
      t.offset = Math.max(-10, Math.min(t.offset, 40));
      imp.tube = t;
      if (!imp.pin) this.lastTube = { ...t };
    }
    this.changed();
  }
  /** the tube set last: new tubes start from it */
  lastTube: GuideTube | null = null;

  /** The library sleeves that fit an implant (its model's; none for a generic implant). */
  sleeveChoices(imp: Implant) {
    if (imp.pin) {
      // a library pin: its own sleeve
      const id = imp.pin.lib ? pinSleeveId(imp.pin.lib.id) : null;
      const sleeve = id ? anySleeve(id) : null;
      return id && sleeve ? [{ id, sleeve }] : [];
    }
    return imp.lib ? sleevesFor(imp.lib.id) : [];
  }

  /**
   * Build an implant's tube around a library sleeve (its seat and height; the allowed platform
   * distance nearest the current one; an outer Ø that leaves a wall around it), or make it custom
   * again (null: the drill's bore is then the sleeve's).
   */
  setTubeSleeve(imp: Implant, id: string | null) {
    const cur = imp.tube ?? this.lastTube ?? TUBE_DEFAULT;
    if (id === null) {
      if (!imp.tube?.sleeve) return;
      const sl = imp.tube.sleeve;
      imp.tube = { inner: sl.inner, outer: imp.tube.outer, height: imp.tube.height, offset: imp.tube.offset, sleeve: null };
    } else {
      const v = anySleeve(id);
      if (!v) return;
      const offsets = v.offsets.length ? v.offsets : [cur.offset];
      const offset = offsets.reduce((a, b) => (Math.abs(b - cur.offset) < Math.abs(a - cur.offset) ? b : a));
      imp.tube = {
        inner: v.outer,
        outer: Math.max(cur.sleeve ? cur.outer : 0, +(v.outer + 2 * SLEEVE_TUBE_WALL).toFixed(2)),
        height: v.height,
        offset,
        sleeve: { id, name: v.name, inner: v.inner, outer: v.outer, height: v.height },
      };
    }
    if (!imp.pin) this.lastTube = { ...imp.tube };
    this.changed();
  }

  /** The platform distances an implant's sleeve allows (none: a custom tube, or not in the library). */
  sleeveOffsets(imp: Implant): number[] {
    const id = imp.tube?.sleeve?.id;
    return id ? (anySleeve(id)?.offsets ?? []) : [];
  }

  /** A library sleeve its implant's (new) model does not fit: the tube becomes a custom one of the same place. */
  private keepFittingSleeve(imp: Implant) {
    const sl = imp.tube?.sleeve;
    if (!sl || !findSleeve(sl.id) || imp.pin) return; // (not in the catalogue, or a pin's: kept as it is)
    if (!imp.lib || !sleevesFor(imp.lib.id).some((c) => c.id === sl.id)) this.setTubeSleeve(imp, null);
  }

  private sleeveMeshes = new WeakMap<Implant, { key: string; mesh: TriMesh }>();

  /** An implant's sleeve as a world mesh: its library shape, or a hollow cylinder of its size. */
  sleeveMesh(imp: Implant): TriMesh | null {
    const sl = imp.tube?.sleeve;
    const e = tubeEnds(imp);
    if (!sl || !e || imp.hidden || imp.sleeveHidden) return null;
    const shape = meshOf(sl.id);
    const key = JSON.stringify([sl, e.bottom, e.up, !!shape]);
    const c = this.sleeveMeshes.get(imp);
    if (c && c.key === key) return c.mesh;
    let mesh: TriMesh;
    if (shape) {
      // its own frame: axis z, bottom at z = 0 -> the tube's bottom, along the implant's coronal direction
      const [e1, e2] = basisOf(e.up);
      const pos = new Float32Array(shape.pos.length);
      for (let i = 0; i < pos.length; i += 3) {
        const x = shape.pos[i], y = shape.pos[i + 1], z = shape.pos[i + 2];
        for (let k = 0; k < 3; k++) pos[i + k] = e.bottom[k] + e1[k] * x + e2[k] * y + e.up[k] * z;
      }
      mesh = { pos, idx: shape.idx };
    } else mesh = hollowCylinder(e.bottom, e.up, sl.height, sl.inner / 2, sl.outer / 2, 64);
    this.sleeveMeshes.set(imp, { key, mesh });
    return mesh;
  }

  private collisionCache = new Map<number, { key: string; list: TubeCollision[] }>();

  /** What an implant's guide tube runs into: other tubes, the scan it sits on, neighbouring teeth. */
  tubeCollisions(imp: Implant): TubeCollision[] {
    if (!imp.tube) return [];
    const key = this.implantsKey() + this.scansKey() + this.seg.version + this.waxKey();
    const c = this.collisionCache.get(imp.id);
    if (c && c.key === key) return c.list;
    const list = tubeCollisions(this, imp);
    this.collisionCache.set(imp.id, { key, list });
    return list;
  }

  /** The library abutments that fit an implant (its model's; none for a generic implant). */
  abutmentChoices(imp: Implant) {
    return imp.lib ? abutmentsFor(imp.lib.id) : [];
  }

  /**
   * Choose an implant's abutment: none, the generic MUA, or a library abutment of its model (its
   * angulation and gingival height are kept with it). The rotation stays.
   */
  setAbutment(imp: Implant, choice: 'none' | 'generic' | { id: string }) {
    const rotation = imp.abutment?.rotation ?? 0;
    if (choice === 'none') imp.abutment = null;
    else if (choice === 'generic') imp.abutment = { angle: imp.abutment?.lib ? 0 : (imp.abutment?.angle ?? 0), gingivalHeight: imp.abutment?.lib ? 2 : (imp.abutment?.gingivalHeight ?? 2), rotation, lib: null };
    else {
      const f = findAbutment(choice.id);
      if (!f) return;
      const a = f.abutment;
      const tilt = Math.round((Math.acos(Math.max(-1, Math.min(1, a.axis.d[2]))) * 1800) / Math.PI) / 10;
      imp.abutment = { angle: a.angle ?? tilt, gingivalHeight: a.gingiva ?? Math.max(0.5, Math.min(6, a.top - 2.5)), rotation, lib: { id: choice.id, name: a.name } };
      meshOf(choice.id); // start loading its mesh
    }
    this.changed();
  }

  /** Coronal direction of the abutment head. */
  abutmentDir(imp: Implant): Vec3 | null {
    const ab = imp.abutment;
    if (!ab) return null;
    const lib = this.libAbutmentPlacement(imp);
    if (lib) return lib.axisDir;
    const [up, B, M] = this.abutmentBasis(imp);
    const r = (ab.rotation * Math.PI) / 180;
    const t = (ab.angle * Math.PI) / 180;
    const d = add(scale(B, Math.cos(r)), scale(M, Math.sin(r)));
    return normalize(add(scale(up, Math.cos(t)), scale(d, Math.sin(t))));
  }

  /** Pick MUA angulation and rotation so the abutment points as vertically as possible. */
  autoAlignAbutment(id: number) {
    const imp = this.implantById(id);
    if (!imp || !imp.abutment) return;
    const [up, B, M] = this.abutmentBasis(imp);
    const F2 = this.frame[2];
    const target = dot(F2, up) >= 0 ? F2 : neg(F2);
    const tilt = deg(Math.acos(clamp(dot(target, up), -1, 1)));
    const tp = sub(target, scale(up, dot(target, up)));
    // (a library abutment's angulation is its own: only its rotation is chosen)
    if (!this.abutmentFrame(imp)) imp.abutment.angle = MUA_ANGLES.reduce((best, a) => (Math.abs(a - tilt) < Math.abs(best - tilt) ? a : best), 0);
    if (Math.hypot(tp[0], tp[1], tp[2]) > 1e-4) {
      imp.abutment.rotation = Math.round(((deg(Math.atan2(dot(tp, M), dot(tp, B))) % 360) + 360) % 360);
    }
    this.changed();
  }

  /** Cylinders of all implants and abutments. */
  allParts(): Cylinder[] {
    return this.implants.flatMap((imp) => implantParts(imp, this.abutmentDir(imp), this.libAbutmentPlacement(imp)));
  }

  /** Direction the prosthesis "sees": abutment head axis or implant coronal axis. */
  prostheticAxis(imp: Implant): Vec3 {
    return this.abutmentDir(imp) ?? neg(imp.axis);
  }

  /** Pairwise angles between implants (and their abutments). */
  angleTable(): { a: Implant; b: Implant; implant: number; abutment: number | null }[] {
    const out: { a: Implant; b: Implant; implant: number; abutment: number | null }[] = [];
    for (let i = 0; i < this.implants.length; i++) {
      for (let j = i + 1; j < this.implants.length; j++) {
        const a = this.implants[i];
        const b = this.implants[j];
        if (a.pin || b.pin || this.implantJaw(a) !== this.implantJaw(b)) continue;
        const hasAb = !!(a.abutment || b.abutment);
        out.push({
          a,
          b,
          implant: this.implantAngle(a, b),
          abutment: hasAb ? deg(Math.acos(clamp(Math.abs(dot(this.prostheticAxis(a), this.prostheticAxis(b))), 0, 1))) : null,
        });
      }
    }
    return out;
  }

  /** Changes to the scans that affect drawing. */
  scansKey(): string {
    return this.memoKey('scans', () => scansKey(this.scans) + this.showScanContours);
  }

  /** Changes to the waxup that affect drawing. */
  waxKey(): string {
    return this.memoKey('wax', () => this.wax.key());
  }

  implantsKey(): string {
    return this.memoKey('implants', () => this.makeImplantsKey());
  }

  private makeImplantsKey(): string {
    const hasAb = this.implants.some((i) => i.abutment);
    // a library mesh arriving changes how the implant (and its abutment) is drawn
    const shapes = this.implants.map((i) => [i.lib ? libraryShape(i.lib.id) : 0, i.abutment?.lib ? libraryShape(i.abutment.lib.id) : 0]);
    return JSON.stringify([this.implants, this.selectedId, hasAb ? [this.curve?.ctrl, this.frame] : 0, shapes, this.safety]);
  }

  // ---- segmentation -----------------------------------------------------------

  /** Switch the segmentation / nerve tool (null = off). */
  setSegTool(t: SegTool | null) {
    this.cutDraft = null;
    this.segTool = t;
    if (t) {
      this.toPlanned('The segment and nerve tools work on it.');
      this.cancelPendingMeasurement();
      this.ruler = false;
      this.placing = null;
      this.drawing = null;
    }
    this.changed();
  }

  activeSegment(): Segment | null {
    return this.seg.segmentById(this.activeSegId);
  }

  /** Create a segment from a preset (index into SEGMENT_PRESETS) and wait for a click on it. */
  newSegment(preset: number) {
    if (!this.vol) return;
    const p = SEGMENT_PRESETS[preset] ?? SEGMENT_PRESETS[SEGMENT_PRESETS.length - 1];
    const seg = this.seg.addSegment(p.name, p.color, p.opacity ?? 1);
    if (!seg) {
      this.onStatus('Too many segments – delete some first.', true);
      return;
    }
    this.activeSegId = seg.id;
    this.setSegTool('grow');
    const tip =
      p.name === 'Tooth'
        ? 'raise the lower 3D threshold until the tooth stands out from the bone'
        : p.name === 'Implant'
          ? 'raise the lower 3D threshold until only the metal remains'
          : 'set the 3D thresholds first so it is separated from its neighbours';
    this.onStatus(`${seg.name}: click on it in the 3D view or in any slice (${tip}).`);
  }

  selectSegment(id: number | null) {
    this.activeSegId = id;
    this.changed();
  }

  /** Run a slow job behind the busy overlay, then refresh. */
  private busy(text: string, fn: () => void) {
    this.onBusy(text);
    setTimeout(() => {
      try {
        fn();
      } catch (e) {
        console.error(e);
        this.onStatus((e as Error).message, true);
      } finally {
        this.onBusy(null);
        this.changed();
      }
    }, 30);
  }

  /** Region-grow the active segment from world point w with the current 3D thresholds. */
  growAt(w: Vec3) {
    if (!this.vol) return;
    let seg = this.activeSegment();
    if (!seg) {
      seg = this.seg.addSegment('Segment');
      if (!seg) return;
      this.activeSegId = seg.id;
    }
    const target = seg;
    const lo = this.vr.lo;
    const hi = Math.max(this.vr.lo + 1, this.vr.hi);
    const c = this.cropSpec();
    const crop: CropSpec | null =
      c && !this.cropIsFull()
        ? { origin: [...c.origin] as Vec3, frame: c.frame.map((a) => [...a]) as Frame, min: [...c.min] as Vec3, max: [...c.max] as Vec3 }
        : null;
    this.busy(`Segmenting ${target.name}…`, () => {
      const r = this.seg.grow(target, w, lo, hi, crop);
      if (r.added) {
        const cm3 = (target.voxels * this.seg.voxelVolume) / 1000;
        this.onStatus(`${target.name}: ${cm3.toFixed(2)} cm³. Click more parts to add them, or draw a cut if it leaked into a neighbour.`);
      } else this.onStatus(r.message ?? 'Nothing was added.', true);
    });
  }

  /** Grow every segment again (after cuts, deletions or threshold changes). */
  rebuildSegments(text = 'Updating segmentation…') {
    this.busy(text, () => this.seg.rebuild());
  }

  deleteSegment(id: number) {
    this.seg.removeSegment(id);
    if (this.activeSegId === id) this.activeSegId = null;
    if (this.segTool === 'grow' && !this.activeSegment()) this.segTool = null;
    this.rebuildSegments();
  }

  /** Remove all seeds of a segment (keeps the entry, ready for new clicks). */
  clearSegment(id: number) {
    const s = this.seg.segmentById(id);
    if (!s) return;
    s.seeds = [];
    delete s.ai;
    if (!this.seg.segments.some((g) => g.ai)) this.seg.setAi(null);
    this.rebuildSegments();
  }

  /** Re-grow a segment with the current 3D thresholds. */
  regrowSegment(id: number) {
    const s = this.seg.segmentById(id);
    if (!s || !s.seeds.length) return;
    const hi = Math.max(this.vr.lo + 1, this.vr.hi);
    for (const d of s.seeds) {
      d.lo = this.vr.lo;
      d.hi = hi;
    }
    this.rebuildSegments(`Re-growing ${s.name}…`);
  }

  /**
   * Tinted in the slices: the segment's own setting (by default only the nerve canals), and the
   * segment being clicked together with "Click to add", so the clicks can be seen.
   */
  segmentInSlices(s: Segment): boolean {
    return segmentInSlices(s) || (this.segTool === 'grow' && s.id === this.activeSegId);
  }

  setSegmentInSlices(id: number, on: boolean) {
    const s = this.seg.segmentById(id);
    if (!s) return;
    s.slices = on;
    if (on) this.showSegOverlay = true; // (the switch for all of them)
    this.changed();
  }

  /** What the 3D view shows once there are segments. */
  get seg3dMode(): 'segments' | 'both' | 'scan' {
    return !this.show3dSegments ? 'scan' : this.showUnsegmented ? 'both' : 'segments';
  }
  set seg3dMode(m: 'segments' | 'both' | 'scan') {
    this.show3dSegments = m !== 'scan';
    if (m !== 'scan') this.showUnsegmented = m === 'both';
  }

  setSegmentVisible(id: number, visible: boolean) {
    const s = this.seg.segmentById(id);
    if (!s) return;
    s.visible = visible;
    this.changed();
  }

  startCut() {
    if (!this.vol) return;
    this.setSegTool('cut');
    this.onStatus('Click points along the gap in a slice or in the panoramic (crossing the contact), double-click or Enter to finish.');
  }

  addCutPoint(view: View, w: Vec3) {
    if (!this.cutDraft || this.cutDraft.view !== view) this.cutDraft = { view, pts: [] };
    const pts = this.cutDraft.pts;
    // the clicks of a double click land on the same spot: keep one point
    const last = pts[pts.length - 1];
    if (last && length(sub(w, last)) < 3 * view.vs.scale) return;
    pts.push(w);
    this.requestRender();
  }

  finishCut() {
    const d = this.cutDraft;
    this.cutDraft = null;
    if (!d || d.pts.length < 2) {
      this.onStatus('A cut needs at least two points.', true);
      this.changed();
      return;
    }
    const c = d.view.makeCut(d.pts, this.cutDepth);
    if (!c) return;
    this.seg.addCut(c);
    this.segTool = null;
    this.rebuildSegments('Applying cut…');
  }

  deleteCut(id: number) {
    this.seg.removeCut(id);
    this.rebuildSegments();
  }

  /** Replace segments, cuts and nerves (project load, resampling) and rebuild the labels. */
  restoreSegmentation(segments: Segment[], cuts: Cut[], nerves: Nerve[], ai: AiLayer | null = null) {
    this.seg.restore(segments, cuts);
    this.seg.setAi(ai);
    this.nerves = nerves;
    if (!this.seg.segmentById(this.activeSegId)) this.activeSegId = null;
    if (!nerves.some((n) => n.id === this.activeNerveId)) this.activeNerveId = null;
    if (segments.some((s) => s.seeds.length || (s.ai && ai))) this.rebuildSegments('Rebuilding segmentation…');
    else this.changed();
  }

  /**
   * Show an automatic segmentation. `only`: the classes computed (one jaw) – the others keep what an
   * earlier run found; null = the whole result replaces the earlier one.
   */
  /**
   * A segmented mandibular canal is turned into nerve paths (one per side, as "Nerves from the
   * canal" does) and then removed – the nerves are what planning uses. `done` gets the sides traced
   * once that has run (the canal stays a segment when no path could be made from it).
   */
  applyAiSegmentation(
    res: { cls: Uint8Array; margin: Uint8Array; counts: number[] },
    model: string,
    only: number[] | null = null,
    done?: (nerves: ('right' | 'left')[]) => void,
  ): Segment[] {
    // teeth that are segments of their own stay, instead of that jaw's teeth in one piece
    const single = new Set<AiJawName>();
    for (const g of this.seg.segments) if (g.ai && isToothClass(g.ai.cls)) single.add(jawOfClass(g.ai.cls)!);
    const owns = (c: number) => (only ? only.includes(c) : DS_LABELS.some((l) => l.cls === c));
    const labels = DS_LABELS.filter((l) => owns(l.cls) && !(l.cls === UPPER_TEETH && single.has('upper')) && !(l.cls === LOWER_TEETH && single.has('lower')));
    return this.placeAi(res, model, labels, owns, () => 20, done);
  }

  /**
   * Segments of the single teeth, the pulp, crowns and implants from the teeth model's result (classes
   * as in src/ai/aiClasses.ts). They take the place of the jaw's teeth in one piece; the jaws and
   * canals of an earlier run stay, and so do the teeth of a jaw this run did not see.
   */
  applyTeethSegmentation(res: { cls: Uint8Array; margin: Uint8Array; counts: number[] }, model: string, done?: () => void): Segment[] {
    const least = (c: number) => (isToothClass(c) ? 15 : 2) / this.seg.voxelVolume; // (mm³: less is noise)
    const jaws = new Set<AiJawName>();
    for (const l of TEETH_LABELS) if (isToothClass(l.cls) && (res.counts[l.cls] ?? 0) >= least(l.cls)) jaws.add(jawOfClass(l.cls)!);
    if (!jaws.size) return [];
    const owns = (c: number) => {
      const jaw = jawOfClass(c);
      return (isTeethModelClass(c) || c === UPPER_TEETH || c === LOWER_TEETH) && (!jaw || jaws.has(jaw));
    };
    return this.placeAi(res, model, TEETH_LABELS.filter((l) => owns(l.cls)), owns, least, done);
  }

  /** Put a run's result in place: the classes it `owns` are replaced, `labels` become segments. */
  private placeAi(
    res: { cls: Uint8Array; margin: Uint8Array; counts: number[] },
    model: string,
    labels: DsLabel[],
    owns: (c: number) => boolean,
    least: (c: number) => number,
    done?: (nerves: ('right' | 'left')[]) => void,
  ): Segment[] {
    this.toPlanned('The segments are made on it.');
    const seg = this.seg;
    // segments, nerves from the canal and the canal's removal: one undo step
    this.commitHistory();
    this.historyHeld = true;
    const teethRun = labels.some((l) => isTeethModelClass(l.cls));
    const others = seg.segments.filter((g) => g.ai && !owns(g.ai.cls));
    const { cls, margin, counts } = mergeAi(others.length ? seg.aiLabels() : null, res, owns, (c) => !teethRun && isTeethModelClass(c));
    const models = [...new Set([...others.map((g) => g.ai!.model), model])].join(' + ');
    for (const s of seg.segments.filter((g) => g.ai && owns(g.ai.cls))) seg.removeSegment(s.id);
    seg.setAi({ model: models, created: new Date().toISOString(), nx: seg.nx, ny: seg.ny, nz: seg.nz, gs: [...seg.gs], cls, margin, toWorld: null });
    const added: Segment[] = [];
    for (const l of labels) {
      if ((counts[l.cls] ?? 0) < least(l.cls)) continue; // nothing (or only noise) found
      const g = seg.addSegment(l.name, l.color, l.opacity);
      if (!g) break;
      g.color = [...l.color];
      g.ai = { cls: l.cls, model };
      added.push(g);
    }
    if (!seg.segments.some((g) => g.ai)) seg.setAi(null);
    // the AI segments cover the jaws: show them, without the remaining (unsegmented) bone, in 3D
    else {
      this.showUnsegmented = false;
      this.show3dSegments = true;
    }
    this.activeSegId = null;
    const canal = added.find((g) => g.ai?.cls === 5);
    this.busy('Showing the automatic segmentation…', () => {
      let sides: ('right' | 'left')[] = [];
      try {
        seg.rebuild();
        if (canal) {
          sides = this.nervesFromCanal(canal.id);
          if (sides.length) {
            seg.removeSegment(canal.id);
            seg.rebuild();
          }
        }
      } finally {
        this.historyHeld = false;
      }
      done?.(sides);
    });
    return added;
  }

  /**
   * Nerve paths along an automatically segmented mandibular canal (one per side). Sides that
   * already have a traced nerve are left alone. Returns the sides created.
   */
  nervesFromCanal(segId: number): ('right' | 'left')[] {
    const seg = this.seg;
    // midline: centre of the mandible (or of the scan)
    const mand = seg.segments.find((g) => g.ai?.cls === 2);
    let midX = this.vol ? this.vol.extent[0] / 2 : 0;
    if (mand && seg.labels) {
      let sx = 0, n = 0;
      for (let k = 0, idx = 0; k < seg.nz; k++)
        for (let j = 0; j < seg.ny; j++)
          for (let i = 0; i < seg.nx; i++, idx++)
            if (seg.labels[idx] === mand.id) {
              sx += i;
              n++;
            }
      if (n) midX = (sx / n) * seg.gs[0];
    }
    const made: ('right' | 'left')[] = [];
    for (const l of canalCentrelines(seg, segId, midX)) {
      let nv = this.nerves.find((x) => x.side === l.side);
      if (nv && nv.pts.length >= 2) continue;
      if (!nv) {
        nv = createNerve(l.side);
        this.nerves.push(nv);
      }
      nv.pts = l.pts;
      nv.diameter = l.diameter;
      nv.visible = true;
      made.push(l.side);
    }
    this.changed();
    return made;
  }

  // ---- nerve tracing ------------------------------------------------------------

  activeNerve(): Nerve | null {
    return this.nerves.find((n) => n.id === this.activeNerveId) ?? null;
  }

  /** Start (or continue) tracing the nerve of one side. */
  traceNerve(side: 'right' | 'left') {
    if (!this.vol) return;
    let n = this.nerves.find((x) => x.side === side);
    if (!n) {
      n = createNerve(side);
      this.nerves.push(n);
    }
    n.visible = true;
    this.activeNerveId = n.id;
    this.setSegTool('nerve');
    this.onStatus(`${n.name}: click the centre of the canal on cross-sections or the panoramic, in any order (mental foramen → mandibular foramen).`);
  }

  selectNerve(id: number | null) {
    this.activeNerveId = id;
    this.changed();
  }

  /** Add a point to the active nerve; returns its index (or -1). */
  addNervePoint(w: Vec3): number {
    const n = this.activeNerve();
    if (!n) return -1;
    const i = insertNervePoint(n.pts, w);
    this.changed();
    return i;
  }

  /** Move a nerve control point (while dragging). */
  moveNervePoint(n: Nerve, idx: number, w: Vec3) {
    n.pts[idx] = w;
    this.requestRender();
  }

  deleteNervePoint(id: number, idx: number) {
    const n = this.nerves.find((x) => x.id === id);
    if (!n) return;
    n.pts.splice(idx, 1);
    this.changed();
  }

  deleteNerve(id: number) {
    this.nerves = this.nerves.filter((n) => n.id !== id);
    if (this.activeNerveId === id) {
      this.activeNerveId = null;
      if (this.segTool === 'nerve') this.segTool = null;
    }
    this.changed();
  }

  /** Distance between the implant and each traced nerve (surface to surface, mm). */
  nerveDistances(imp: Implant): { nerve: Nerve; d: number }[] {
    return this.nerves.filter((n) => n.pts.length >= 2).map((nerve) => ({ nerve, d: implantNerveDistance(imp, nerve) }));
  }

  /** Changes that affect segmentation / nerve drawing. */
  segKey(): string {
    return this.memoKey('seg', () => this.makeSegKey());
  }

  private makeSegKey(): string {
    const s = this.seg;
    return JSON.stringify([
      s.version,
      s.segments.map((g) => [g.id, g.visible, g.color, g.voxels, g.opacity ?? 1, this.segmentInSlices(g)]),
      s.cuts.map((c) => c.id),
      this.showSegOverlay,
      this.showUnsegmented,
      this.show3dSegments,
      this.nerves.map((n) => [n.pts, n.diameter, n.visible]),
    ]);
  }

  // ---- measurements -----------------------------------------------------------

  addMeasurement(kind: 'plane' | 'pano', w: Vec3): Measurement {
    const m: Measurement = { id: nextMeasurementId++, kind, a: w, b: w };
    // (with two CBCTs over each other: from the one under to the one over it)
    const [from] = this.times.visibleIds();
    if (from) m.time = from;
    this.measurements.push(m);
    return m;
  }

  deleteMeasurement(id: number) {
    this.measurements = this.measurements.filter((m) => m.id !== id);
    if (this.pendingMeasurement?.m.id === id) this.pendingMeasurement = null;
    if (this.hoverMeasurementId === id) this.hoverMeasurementId = null;
    if (this.selectedMeasurementId === id) this.selectedMeasurementId = null;
    this.changed();
  }

  /** Select a measurement (null: none). */
  selectMeasurement(id: number | null) {
    if (this.selectedMeasurementId === id) return;
    this.selectedMeasurementId = id;
    this.requestRender();
  }

  /** Drop a ruler that only has its first point. */
  cancelPendingMeasurement() {
    const p = this.pendingMeasurement;
    if (!p) return;
    this.pendingMeasurement = null;
    this.deleteMeasurement(p.m.id);
  }

  /** Replace all measurements (project restore). */
  setMeasurements(ms: Measurement[]) {
    this.measurements = ms;
    this.pendingMeasurement = null;
    this.hoverMeasurementId = null;
    this.selectedMeasurementId = null;
    nextMeasurementId = Math.max(nextMeasurementId, ...ms.map((m) => m.id + 1));
    this.changed();
  }

  clearMeasurements() {
    this.measurements = [];
    this.pendingMeasurement = null;
    this.hoverMeasurementId = null;
    this.changed();
  }

  setRuler(on: boolean) {
    this.cancelPendingMeasurement();
    this.ruler = on;
    if (on) {
      this.placing = null;
      this.drawing = null;
      this.segTool = null;
      this.cutDraft = null;
    }
    this.changed();
  }

  /** Toggle a view between its grid cell and filling the whole layout. */
  /** `animate`: the view grows out of its tile (when people ask for it; not for automatic layout changes). */
  toggleMaximize(v: View, animate = true) {
    const layout = v.el.parentElement;
    if (!layout) return;
    const was = v.el.classList.contains('max');
    const before = v.el.getBoundingClientRect();
    layout.querySelectorAll('.view.max').forEach((e) => e.classList.remove('max'));
    layout.classList.toggle('has-max', !was);
    if (!was) v.el.classList.add('max');
    // it grows out of its tile, and goes back into it
    if (animate) flipFrom(v.el, before);
    this.requestRender();
  }

  /** Implant inclination relative to the frame's vertical axis (degrees). */
  implantTilt(imp: Implant) {
    return deg(Math.acos(clamp(Math.abs(dot(imp.axis, this.frame[2])), 0, 1)));
  }

  /** Angle between two implants' axes. */
  implantAngle(a: Implant, b: Implant) {
    return deg(Math.acos(clamp(Math.abs(dot(a.axis, b.axis)), 0, 1)));
  }

  /** Upper implants have their apex pointing up. */
  implantJaw(imp: Implant): Jaw {
    return dot(imp.axis, this.frame[2]) >= 0 ? 'upper' : 'lower';
  }

  // ---- status -----------------------------------------------------------------

  reportCursor(view: View, p: Pt | null) {
    if (!p || !this.vol) {
      this.onCursor('');
      return;
    }
    const w = view.worldAt(p);
    if (!w) {
      this.onCursor('');
      return;
    }
    const num = (v: number) => (Number.isNaN(v) ? '—' : String(Math.round(v)));
    const u = this.times.under();
    const v = u
      ? this.times.points().filter((q) => this.times.visibleIds().includes(q.id)).map((q) => `${q.label} ${num(this.times.pointValue(q, w))}`).join(' / ')
      : num(this.times.valueAt(w));
    const f = toFrame(w, this.O, this.frame);
    const segName = this.seg.segmentById(this.seg.labelAt(w[0], w[1], w[2]))?.name;
    this.onCursor(
      `${view.title}  ·  x ${f[0].toFixed(1)}  y ${f[1].toFixed(1)}  z ${f[2].toFixed(1)} mm  ·  value ${v}` +
        (segName ? `  ·  ${segName}` : ''),
    );
  }
}

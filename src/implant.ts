import { Vec3, addScaled, neg } from './math';
import type { ImplantModel } from './implantLibrary';

/**
 * An abutment: the generic multi-unit abutment (MUA), or one of the implant model's library (`lib`).
 * A library abutment keeps its angulation and gingival height here too, so that a plan opened
 * without its library still shows it – as a generic MUA of that shape, as implants fall back to
 * generic shapes.
 */
export interface Abutment {
  /** angulation relative to the implant axis (0, 17, 30° for the generic MUA) */
  angle: number;
  /** gingival (collar) height in mm */
  gingivalHeight: number;
  /** rotation of the angled head around the implant axis, degrees (0 = buccal) */
  rotation: number;
  /** a library abutment: its id ("Range / System / abutment: name") and name */
  lib?: { id: string; name: string } | null;
}

/**
 * A guide tube: the cylinder in a surgical guide that leads the drill, on the implant's axis. Custom
 * tubes have a bore of their own (`inner`); stage 2 adds tubes built around a library sleeve.
 */
/** A library guide sleeve in a tube: its id and name, and its size (kept, as abutments keep theirs). */
export interface GuideSleeve {
  id: string;
  name: string;
  /** the sleeve's bore (the drill's) and outer diameter, and its height */
  inner: number;
  outer: number;
  height: number;
}

export interface GuideTube {
  /** bore diameter, mm: the drill's (custom tube) or the sleeve's seat (= the sleeve's outer Ø) */
  inner: number;
  /** outer diameter, mm */
  outer: number;
  /** length along the axis, mm */
  height: number;
  /** distance along the implant axis from the implant platform to the tube's BOTTOM end (the end facing the gum), mm */
  offset: number;
  /** built around a library sleeve (its seat, height and allowed distances); null / absent: custom */
  sleeve?: GuideSleeve | null;
}

export const TUBE_DEFAULT: GuideTube = { inner: 2.2, outer: 5, height: 5, offset: 5 };

/**
 * An anchor (fixation) pin: an `Implant` with this set – placed freely by position and direction,
 * its diameter and length those of the implant, its depth how far it goes into the bone. Its guide
 * tube's distance is measured from where it enters the bone (not from a platform).
 */
export interface AnchorPin {
  /** from where it enters the bone to its tip, mm */
  depth: number;
  /** a pin of the implant library (with its sleeve); null: custom */
  lib?: { id: string; name: string } | null;
}

export const PIN_DEFAULT = { diameter: 1.5, length: 15, depth: 8 };

/**
 * Where a library abutment sits (computed by the app from the library): its mesh frame in the world,
 * height and radius (for picking and as its outline), and its prosthetic axis.
 */
export interface LibAbutmentPlacement {
  o: Vec3;
  /** coronal direction of the implant (the mesh's z) */
  up: Vec3;
  height: number;
  radius: number;
  axisStart: Vec3;
  axisDir: Vec3;
}

/** How an abutment is named in lists, the report and exports. */
export function abutmentLabel(ab: Abutment): string {
  return ab.lib ? ab.lib.name : `MUA ${ab.angle}°, GH ${ab.gingivalHeight} mm`;
}

/** Generic MUA profile (mm): narrow at the implant, widest at the gingiva, tapering to the top. */
export const MUA_BASE_DIAMETER = 3.5; // at the implant platform
export const MUA_DIAMETER = 4.8; // at gingival level
export const MUA_HEAD_HEIGHT = 2.5; // protrusion above the gingival level
export const MUA_TOP_DIAMETER = 3; // most coronal part of the abutment
/** Prosthetic axis drawn from the top of the MUA (screw channel / path of insertion). */
export const PROSTHETIC_AXIS_DIAMETER = 3;
export const PROSTHETIC_AXIS_LENGTH = 15;
export const MUA_ANGLES = [0, 17, 30];
export const MUA_HEIGHTS = [1, 2, 3, 4, 5];

export interface Implant {
  id: number;
  name: string;
  /** centre of the cylinder (world mm) */
  center: Vec3;
  /** unit axis direction pointing from the platform (coronal) towards the apex */
  axis: Vec3;
  /** diameter at the platform (coronal) */
  diameter: number;
  /** diameter at the apex for tapered implants; null = same as `diameter` (cylindrical) */
  apicalDiameter: number | null;
  length: number;
  abutment: Abutment | null;
  /** draw the Ø3 × 15 mm prosthetic axis (from the MUA top, or from the platform without an MUA) */
  showProstheticAxis: boolean;
  /** hidden implants (with their abutment and axis) are not drawn and cannot be clicked */
  hidden: boolean;
  /** hide only the abutment (MUA) */
  abutmentHidden: boolean;
  /** implant model from the imported library (its measured dimensions are the ones above); null = generic */
  lib?: ImplantModel | null;
  /** the guide tube on its axis (surgical guide); null = none */
  tube?: GuideTube | null;
  /** an anchor pin, not an implant (surgical guide) */
  pin?: AnchorPin | null;
  /** hide only the guide tube */
  tubeHidden?: boolean;
  /** hide only its sleeve */
  sleeveHidden?: boolean;
}

export const MIN_APICAL_DIAMETER = 1.5;
/** longest implant that can be planned (zygomatic implants: ~30–57.5 mm) */
export const MAX_IMPLANT_LENGTH = 60;

export function apicalDiameterOf(imp: Implant): number {
  return imp.apicalDiameter ?? imp.diameter;
}

export function isTapered(imp: Implant): boolean {
  return imp.apicalDiameter !== null && imp.apicalDiameter < imp.diameter;
}

/** Implant radius at axial coordinate h (0 = centre, + = towards the apex). */
export function implantRadiusAt(imp: Implant, h: number): number {
  const t = Math.min(1, Math.max(0, (h + imp.length / 2) / imp.length));
  return (imp.diameter + (apicalDiameterOf(imp) - imp.diameter) * t) / 2;
}

/** Set the platform diameter; a tapered apex is kept no wider than the platform. */
export function setCoronalDiameter(imp: Implant, d: number) {
  imp.diameter = d;
  if (imp.apicalDiameter !== null && imp.apicalDiameter > d) imp.apicalDiameter = d;
}

/** Set the apical diameter (makes the implant tapered); clamped to [1.5, platform]. */
export function setApicalDiameter(imp: Implant, d: number) {
  imp.apicalDiameter = Math.min(imp.diameter, Math.max(MIN_APICAL_DIAMETER, d));
}

/**
 * A cylinder or truncated cone used for drawing / hit testing. Radius r0 is at
 * centre - axis*half, r1 at centre + axis*half.
 */
export interface Cylinder {
  center: Vec3;
  /** unit axis */
  axis: Vec3;
  /** largest radius (for bounds) */
  radius: number;
  r0: number;
  r1: number;
  half: number;
  /** 'prosthetic' = prosthetic axis guide (drawn translucent, not clickable); 'tube' = guide tube (hollow: `rIn`) */
  kind: 'implant' | 'abutment' | 'prosthetic' | 'tube' | 'sleeve';
  /** inner (bore) radius of a hollow part (guide tubes) */
  rIn?: number;
  implant: Implant;
  /** a library abutment's outline: picking only, its mesh is what is drawn */
  libAbutment?: boolean;
}

/** Part along `dir` from point `from`, `len` long, radius rStart → rEnd. */
function cone(from: Vec3, dir: Vec3, len: number, rStart: number, rEnd: number, kind: Cylinder['kind'], implant: Implant): Cylinder {
  return {
    center: addScaled(from, dir, len / 2),
    axis: dir,
    radius: Math.max(rStart, rEnd),
    r0: rStart,
    r1: rEnd,
    half: len / 2,
    kind,
    implant,
  };
}

/** Radius of a part at axial coordinate h (0 = centre). */
export function radiusAt(c: Cylinder, h: number): number {
  const t = c.half > 0 ? (h + c.half) / (2 * c.half) : 0.5;
  return c.r0 + (c.r1 - c.r0) * Math.min(1, Math.max(0, t));
}

let nextId = 1;

/** Make sure new implants get ids above the restored ones. */
export function reserveImplantIds(maxId: number) {
  nextId = Math.max(nextId, maxId + 1);
}

export function createImplant(center: Vec3, axis: Vec3, diameter = 4, length = 10): Implant {
  const id = nextId++;
  return { id, name: `Implant ${id}`, center, axis, diameter, apicalDiameter: null, length, abutment: null, showProstheticAxis: false, hidden: false, abutmentHidden: false, lib: null, tube: null };
}

/** Centre of the implant platform (coronal end). */
export function platformOf(imp: Implant): Vec3 {
  return addScaled(imp.center, imp.axis, -imp.length / 2);
}

export function apexOf(imp: Implant): Vec3 {
  return addScaled(imp.center, imp.axis, imp.length / 2);
}

/** Change the length keeping the platform fixed (only the apical part grows/shrinks). */
export function setImplantLength(imp: Implant, length: number) {
  const p = platformOf(imp);
  imp.length = length;
  imp.center = addScaled(p, imp.axis, length / 2);
}

/** Set a new axis, rotating the implant around its platform. */
export function setImplantAxis(imp: Implant, axis: Vec3) {
  const p = platformOf(imp);
  imp.axis = axis;
  imp.center = addScaled(p, axis, imp.length / 2);
}

/**
 * Cylinders making up the implant and its abutment. `abutmentDir` is the coronal direction of the
 * abutment head (computed by the app); `lib`: where a library abutment sits (null: the generic MUA).
 */
export function implantParts(imp: Implant, abutmentDir: Vec3 | null, lib: LibAbutmentPlacement | null = null): Cylinder[] {
  if (imp.hidden) return [];
  const r = imp.diameter / 2;
  const ra = apicalDiameterOf(imp) / 2; // r0 = platform end, r1 = apex end
  const parts: Cylinder[] = [
    { center: imp.center, axis: imp.axis, radius: Math.max(r, ra), r0: r, r1: ra, half: imp.length / 2, kind: 'implant', implant: imp },
  ];
  const up = neg(imp.axis);
  // the abutment sits on the connection: the platform, or the top of a tissue-level collar / head
  const p = addScaled(platformOf(imp), up, imp.lib?.top ?? 0);
  // where the prosthetic axis starts and which way it points
  let axisStart = p;
  let axisDir = up;
  const ab = imp.abutment;
  if (ab && lib) {
    // a library abutment: its outline for picking (the mesh is drawn), the axis from its screw channel
    if (!imp.abutmentHidden) parts.push({ ...cone(lib.o, lib.up, lib.height, lib.radius, lib.radius, 'abutment', imp), libAbutment: true });
    axisStart = lib.axisStart;
    axisDir = lib.axisDir;
  } else if (ab) {
    const gh = ab.gingivalHeight;
    // transmucosal collar: Ø3.5 at the implant -> Ø4.8 at the gingiva
    if (!imp.abutmentHidden) parts.push(cone(p, up, gh, MUA_BASE_DIAMETER / 2, MUA_DIAMETER / 2, 'abutment', imp));
    // head: 2.5 mm above the gingiva, Ø4.8 -> Ø3 (follows the abutment angulation)
    const dir = abutmentDir ?? up;
    const gingiva = addScaled(p, up, gh);
    if (!imp.abutmentHidden) parts.push(cone(gingiva, dir, MUA_HEAD_HEIGHT, MUA_DIAMETER / 2, MUA_TOP_DIAMETER / 2, 'abutment', imp));
    axisStart = addScaled(gingiva, dir, MUA_HEAD_HEIGHT);
    axisDir = dir;
  }
  // the guide tube: on the implant axis, its bottom `offset` above the platform (drawn from its mesh;
  // this outline is for picking)
  const tube = imp.tube;
  const ref = tubeReference(imp);
  if (tube && !imp.tubeHidden) parts.push({ ...cone(addScaled(ref, up, tube.offset), up, tube.height, tube.outer / 2, tube.outer / 2, 'tube', imp), rIn: tube.inner / 2 });
  const sl = tube?.sleeve;
  if (tube && sl && !imp.sleeveHidden) parts.push({ ...cone(addScaled(ref, up, tube.offset), up, sl.height, sl.outer / 2, sl.outer / 2, 'sleeve', imp), rIn: sl.inner / 2 });
  if (imp.showProstheticAxis) {
    // prosthetic axis: Ø3, 15 mm from the top of the MUA (or from the implant platform)
    const pr = PROSTHETIC_AXIS_DIAMETER / 2;
    parts.push(cone(axisStart, axisDir, PROSTHETIC_AXIS_LENGTH, pr, pr, 'prosthetic', imp));
  }
  return parts;
}

export const IMPLANT_COLOR: [number, number, number] = [64, 214, 128];
export const IMPLANT_SELECTED_COLOR: [number, number, number] = [255, 184, 28];
export const ABUTMENT_COLOR: [number, number, number] = [140, 180, 230];
export const ABUTMENT_SELECTED_COLOR: [number, number, number] = [200, 225, 255];
export const PROSTHETIC_COLOR: [number, number, number] = [232, 121, 249];
/** anchor pins */
export const PIN_COLOR: [number, number, number] = [176, 156, 255];
export const PIN_SELECTED_COLOR: [number, number, number] = [222, 212, 255];
export const TUBE_COLOR: [number, number, number] = [255, 146, 92];
export const TUBE_SELECTED_COLOR: [number, number, number] = [255, 200, 166];
/** metal guide sleeves */
export const SLEEVE_COLOR: [number, number, number] = [188, 196, 210];
export const SLEEVE_SELECTED_COLOR: [number, number, number] = [226, 232, 242];
/** wall of a tube built around a sleeve (outer Ø = the sleeve's + 2 × this), mm */
export const SLEEVE_TUBE_WALL = 1.2;
/** collisions are outlined in this colour */
export const COLLISION_COLOR: [number, number, number] = [255, 64, 64];

/** Where a pin enters the bone: `depth` back from its tip. */
export function pinEntry(imp: Implant): Vec3 {
  return addScaled(apexOf(imp), imp.axis, -(imp.pin?.depth ?? imp.length));
}

/** What a guide tube's distance is measured from: an implant's platform, a pin's entry point. */
export const tubeReference = (imp: Implant): Vec3 => (imp.pin ? pinEntry(imp) : platformOf(imp));

/** Where a guide tube lies: its bottom centre and its coronal direction. */
export function tubeEnds(imp: Implant): { bottom: Vec3; top: Vec3; up: Vec3 } | null {
  const t = imp.tube;
  if (!t) return null;
  const up = neg(imp.axis);
  const bottom = addScaled(tubeReference(imp), up, t.offset);
  return { bottom, top: addScaled(bottom, up, t.height), up };
}

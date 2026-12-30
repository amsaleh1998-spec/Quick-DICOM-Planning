// The surgical guide's plan – what is saved with the project and undone: what it sits on, the
// offset and the path of insertion (the passive model), its type and design (contact surfaces,
// bars, margin, thickness, windows), and the finishing edits. Everything computed from it (the passive model, the
// guide's mesh) is made again from the plan by the guide designer (src/guide/designer.ts, loaded
// when needed) and only shown here.

import type { Vec3 } from '../math';
import type { TriMesh } from './tubeMesh';

export interface GuideStroke {
  mode: 'add' | 'remove' | 'smooth';
  /** world points along the stroke */
  pts: Vec3[];
  r: number;
}

export interface GuidePlan {
  /** what it sits on: an aligned intraoral scan or a segment (by id) */
  base: { kind: 'scan' | 'segment'; id: number } | null;
  /** clearance between guide and model, mm */
  offset: number;
  /** path of insertion: the direction the guide moves as it is seated (world, unit); null until set */
  path: Vec3 | null;
  /** grid step of the passive model and the guide, mm */
  h: number;
  /** frame guide (contact surfaces joined by bars along the arch) or shell guide (a shell inside a margin); null: not chosen yet */
  type: 'frame' | 'shell' | null;
  /** implants and pins whose tubes are in the guide (ids); null: all with a tube */
  members: number[] | null;
  /** the housing round every tube: its wall (mm) */
  wall: number;
  /** frame guide: teeth clicked (a point on each, world) – a contact surface over each, `depth` below its cusps */
  teeth: { p: Vec3; depth: number }[];
  /** frame guide: contact surface painted (or rubbed out) with a brush, on teeth or soft tissue (world points) */
  paint: { pts: Vec3[]; r: number; erase: boolean }[];
  /** frame guide: how deep a clicked tooth's contact surface reaches below its cusps (the next click's), and its thickness */
  depth: number;
  contactThickness: number;
  /** the bars: width and height (frame connectors, a shell's bridges, bars added by hand) */
  bar: { width: number; height: number };
  /** bars routed by hand (a cross-arch bar): the points clicked, world */
  crossBars: Vec3[][];
  /** shell guide: the margin (points on the passive model, world) and the thickness */
  margin: Vec3[];
  thickness: number;
  /** shell guide: what the suggested margin covers – how far below the cusps, how many teeth each side of the tubes (or the whole arch) */
  suggest: { below: number; teeth: number | 'all' };
  /** inspection windows: teeth clicked (a point on each, world) */
  windows: Vec3[];
  /** finishing: freeform strokes */
  strokes: GuideStroke[];
  /** the guide's exports, latest last (what was exported with which seat offsets – for the report) */
  exports?: GuideExportRecord[];
}

/** A guide exported for printing: when, which file, and the offset of each kind of seat. */
export interface GuideExportRecord {
  date: string;
  file: string;
  coords: string;
  /** offsets on the diameter, mm */
  seats: { name: string; kind: 'implant' | 'pin' | 'bore'; nominal: number; offset: number }[];
  triangles: number;
  watertight: boolean;
}

export function newGuidePlan(): GuidePlan {
  return {
    base: null,
    offset: 0.1,
    path: null,
    h: 0.2,
    type: null,
    members: null,
    wall: 1.2,
    teeth: [],
    paint: [],
    depth: 3,
    contactThickness: 2,
    bar: { width: 4, height: 2.5 },
    crossBars: [],
    margin: [],
    thickness: 2,
    suggest: { below: 4, teeth: 2 },
    windows: [],
    strokes: [],
  };
}

/**
 * A plan as saved by an earlier version, brought up to date: contact points become teeth clicked
 * (their contact surfaces), soft-tissue areas painted contact surface, bars by hand bars routed by
 * hand. Only when the designer loads (a locked module leaves the saved plan as it is).
 */
export function upgradeGuidePlan(p: GuidePlan): GuidePlan {
  const old = p as GuidePlan & { contacts?: Vec3[]; areas?: Vec3[][]; pad?: unknown; bars?: [Vec3, Vec3][]; bar?: { radius?: number } };
  const d = newGuidePlan();
  for (const k of Object.keys(d) as (keyof GuidePlan)[]) if (old[k] === undefined) (old as unknown as Record<string, unknown>)[k] = d[k];
  if (old.contacts) {
    if (!p.teeth.length) p.teeth = old.contacts.map((c) => ({ p: c, depth: d.depth }));
    delete old.contacts;
  }
  if (old.areas) {
    for (const a of old.areas) if (a.length >= 2) p.paint.push({ pts: [...a, a[0]], r: 2, erase: false });
    delete old.areas;
  }
  if (old.bars) {
    for (const b of old.bars) p.crossBars.push([b[0], b[1]]);
    delete old.bars;
  }
  if (old.bar && (old.bar as { radius?: number }).radius !== undefined) p.bar = { ...d.bar };
  delete old.pad;
  return p;
}

/** What the designer shows (computed; never saved). */
export interface GuideView {
  /** the offset passive model (world) */
  passive: TriMesh | null;
  /** the contact surfaces and the inspection windows, over the passive model (world) */
  contact: TriMesh | null;
  windows: TriMesh | null;
  /** the base's undercuts (its triangles under the blockout, facing away from the guide) */
  undercuts: TriMesh | null;
  /** the guide (world), with its state */
  guide: TriMesh | null;
  /** the path arrow's anchor (centre of the model's top, world) */
  anchor: Vec3 | null;
  showPassive: boolean;
  showUndercuts: boolean;
  showGuide: boolean;
  /** in the guide workspace: the scan the guide sits on; the CBCT's surface, the other scans and the waxup (hidden at first) */
  showBase: boolean;
  showCbct: boolean;
  showOthers: boolean;
  /** bumped whenever a mesh changes (redraw keys) */
  version: number;
}

export function newGuideView(): GuideView {
  return { passive: null, contact: null, windows: null, undercuts: null, guide: null, anchor: null, showPassive: true, showUndercuts: true, showGuide: true, showBase: true, showCbct: false, showOthers: false, version: 0 };
}

export const PASSIVE_COLOR: [number, number, number] = [150, 214, 196];
export const UNDERCUT_COLOR: [number, number, number] = [255, 92, 92];
export const GUIDE_COLOR: [number, number, number] = [246, 238, 214];
export const CONTACT_COLOR: [number, number, number] = [92, 176, 255];
export const WINDOW_COLOR: [number, number, number] = [255, 196, 64];

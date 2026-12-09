// The surgical guide's plan – what is saved with the project and undone: what it sits on, the
// offset and the path of insertion (the passive model), its type and design (contacts, areas,
// margin, thickness), and the finishing edits. Everything computed from it (the passive model, the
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
  /** frame guide (pads and bars) or shell guide (a margin); null: not chosen yet */
  type: 'frame' | 'shell' | null;
  /** implants and pins whose tubes are in the guide (ids); null: all with a tube */
  members: number[] | null;
  /** frame guide: contact points on the teeth, soft-tissue areas (world polygons) */
  contacts: Vec3[];
  areas: Vec3[][];
  pad: { radius: number; thickness: number };
  bar: { radius: number };
  /** shell guide: the margin (a closed line on the model, world) and the thickness */
  margin: Vec3[];
  thickness: number;
  /** finishing: freeform strokes and bars added by hand */
  strokes: GuideStroke[];
  bars: [Vec3, Vec3][];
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
    contacts: [],
    areas: [],
    pad: { radius: 2.5, thickness: 1.5 },
    bar: { radius: 1.2 },
    margin: [],
    thickness: 2,
    strokes: [],
    bars: [],
  };
}

/** What the designer shows (computed; never saved). */
export interface GuideView {
  /** the offset passive model (world) */
  passive: TriMesh | null;
  /** the base's undercuts (its triangles under the blockout, facing away from the guide) */
  undercuts: TriMesh | null;
  /** the guide (world), with its state */
  guide: TriMesh | null;
  /** the path arrow's anchor (centre of the model's top, world) */
  anchor: Vec3 | null;
  showPassive: boolean;
  showUndercuts: boolean;
  showGuide: boolean;
  /** in the guide workspace: the CBCT's surface, the other scans and the waxup (hidden at first) */
  showCbct: boolean;
  showOthers: boolean;
  /** bumped whenever a mesh changes (redraw keys) */
  version: number;
}

export function newGuideView(): GuideView {
  return { passive: null, undercuts: null, guide: null, anchor: null, showPassive: true, showUndercuts: true, showGuide: true, showCbct: false, showOthers: false, version: 0 };
}

export const PASSIVE_COLOR: [number, number, number] = [150, 214, 196];
export const UNDERCUT_COLOR: [number, number, number] = [255, 92, 92];
export const GUIDE_COLOR: [number, number, number] = [246, 238, 214];

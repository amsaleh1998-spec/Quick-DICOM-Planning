// The library creator's library: ranges -> systems -> sizes, abutments and guide sleeves, as people edit them
// (plain data, no DOM: the creator's UI shows and changes it; tested in tests/unit/creator.test.ts).
//
// Sizes keep their mesh as read (reduced, in the file's own frame) and the corrections that bring
// it into the library frame; what the app needs (zp, len, dia, apex, top) is measured from the
// corrected mesh, as scripts/make-implant-library.py measures it. Abutments are in the frame of
// their implants' files: they take the corrections of the size they were checked against (`ref`),
// and are moved to its platform – as the script does with the first size they fit. Abutments read
// from a library file are in the platform frame already (`ref` null).

import {
  AbutmentEntry,
  PinEntry,
  SleeveEntry,
  ImplantMeasure,
  PlainMesh,
  ProstheticAxis,
  SizeEntry,
  SystemContent,
  abutmentAxis,
  decodeSystem,
  inflateSystem,
  libraryEntries,
  measureImplant,
  sizeLabel,
} from '../libraryFormat';
import { Affine3, Corrections, NO_CORRECTIONS, applyAffine, correctionTransform } from '../libraryMesh';

export interface CSize {
  uid: number;
  prefix: string;
  /** nominal diameter / length */
  d: number;
  L: number;
  /** a label of its own (e.g. kept beside another of the same size); null: from prefix, d, L */
  label: string | null;
  mesh: PlainMesh;
  corr: Corrections;
  /** where it came from (file name, or the library file) */
  source: string;
  /** triangles in the source file (before reducing) */
  triangles?: number;
  /** what the units check said of the file */
  unitsNote?: string;
  /** the file was not in the library frame: its axis was detected */
  axisNote?: string;
}

export interface CAbutment {
  uid: number;
  name: string;
  angle: number | null;
  gingiva: number | null;
  /** sizes (uids) it fits; null = all of its system */
  fits: number[] | null;
  /**
   * 'file': in the frame of its implants' files – it takes the corrections and the platform of the
   * size it is checked on (`ref`, else the first it fits); 'platform': in the library frame already
   */
  frame: 'file' | 'platform';
  /** the size it is checked on (null: the first it fits) */
  ref: number | null;
  mesh: PlainMesh;
  /** its prosthetic axis as set by hand (platform frame); null: derived from the mesh */
  axis: ProstheticAxis | null;
  source: string;
}

/** A guide sleeve: its size, the platform distances it allows, the sizes it fits, optionally its shape. */
export interface CSleeve {
  uid: number;
  name: string;
  /** sizes (uids) it fits; null = all of its system */
  fits: number[] | null;
  inner: number;
  outer: number;
  height: number;
  /** platform -> sleeve bottom (mm) */
  offsets: number[];
  /** its shape in its own frame (axis z, bottom at z = 0); null: drawn as a plain tube */
  mesh: PlainMesh | null;
  source: string;
}

export interface CSystem {
  uid: number;
  name: string;
  sizes: CSize[];
  abutments: CAbutment[];
  sleeves: CSleeve[];
}

/** An anchor pin of a range, with the sleeve that guides it. */
export interface CPin {
  uid: number;
  name: string;
  diameter: number;
  length: number;
  sleeve: { name: string; inner: number; outer: number; height: number; offsets: number[] };
  source: string;
}

export interface CRange {
  uid: number;
  name: string;
  systems: CSystem[];
  /** anchor pins (format 3) */
  pins: CPin[];
}

/** A new pin with sensible starting values (Ø 1.5 × 15 mm, its sleeve a 5 mm tube). */
export const newPin = (name: string): CPin => ({
  uid: uid(),
  name,
  diameter: 1.5,
  length: 15,
  sleeve: { name: 'Pin sleeve', inner: 1.55, outer: 3, height: 5, offsets: [2, 3, 4] },
  source: '',
});

export const pinEntry = (p: CPin): PinEntry => ({
  name: p.name.trim(),
  diameter: p.diameter,
  length: p.length,
  sleeve: { ...p.sleeve, name: p.sleeve.name.trim(), offsets: [...p.sleeve.offsets].sort((a, b) => a - b) },
});

export interface CLibrary {
  ranges: CRange[];
  /** the highest library version it was made from (0: new); saving writes a higher one */
  base: number;
}

let uidNext = 1;
export const uid = () => uidNext++;

export const newLibrary = (): CLibrary => ({ ranges: [], base: 0 });

export const labelOf = (s: CSize) => s.label ?? sizeLabel(s.prefix, s.d, s.L);

// ---- measured and placed (cached by mesh and corrections) ---------------------------------------

const corrected = new WeakMap<PlainMesh, { key: string; T: Affine3; pos: Float32Array; m: ImplantMeasure }>();

function sizeGeometry(s: CSize) {
  const key = JSON.stringify(s.corr) + '|' + s.L;
  let c = corrected.get(s.mesh);
  if (!c || c.key !== key) {
    const T = correctionTransform(s.mesh.pos, s.corr);
    const pos = applyAffine(s.mesh.pos, T);
    // corrected by hand (axis or platform level): the platform is at z = 0; as in the file: measured
    // as the build script measures it
    const known = s.corr.axis !== 'file' || s.corr.platform !== 0 ? 0 : null;
    c = { key, T, pos, m: measureImplant(pos, s.L, known) };
    corrected.set(s.mesh, c);
  }
  return c;
}

/** A size's mesh in the library's file frame (corrected; its platform at `zp`, normally 0). */
export const sizePositions = (s: CSize) => sizeGeometry(s).pos;
/** What the app needs of a size, measured on its corrected mesh. */
export const sizeMeasure = (s: CSize) => sizeGeometry(s).m;

export const sizeEntry = (s: CSize): SizeEntry => ({ label: labelOf(s), prefix: s.prefix, d: s.d, L: s.L, ...sizeMeasure(s) });

/** The size an abutment is checked against: its `ref`, or the first it fits. */
export function refSize(a: CAbutment, sys: CSystem): CSize | null {
  const fits = (s: CSize) => !a.fits || a.fits.includes(s.uid);
  return sys.sizes.find((s) => s.uid === a.ref) ?? sys.sizes.find(fits) ?? null;
}

const placed = new WeakMap<PlainMesh, { key: string; pos: Float32Array }>();

/** An abutment's mesh in the platform frame. */
export function abutmentPositions(a: CAbutment, sys: CSystem): Float32Array {
  if (a.frame === 'platform') return a.mesh.pos as Float32Array;
  const r = refSize(a, sys);
  if (!r) return a.mesh.pos as Float32Array;
  const g = sizeGeometry(r);
  const key = g.key + '|' + r.uid + '|' + g.m.zp;
  let c = placed.get(a.mesh);
  if (!c || c.key !== key) {
    const pos = applyAffine(a.mesh.pos, g.T);
    for (let i = 2; i < pos.length; i += 3) pos[i] -= g.m.zp;
    c = { key, pos };
    placed.set(a.mesh, c);
  }
  return c.pos;
}

const derived = new WeakMap<Float32Array, ProstheticAxis>();
/** An abutment's prosthetic axis: as set, or derived from its mesh. */
export function axisOf(a: CAbutment, sys: CSystem): ProstheticAxis {
  if (a.axis) return a.axis;
  const pos = abutmentPositions(a, sys);
  let d = derived.get(pos);
  if (!d) derived.set(pos, (d = abutmentAxis({ pos, idx: a.mesh.idx })));
  return d;
}

export function abutmentEntry(a: CAbutment, sys: CSystem): AbutmentEntry {
  const pos = abutmentPositions(a, sys);
  let top = -Infinity;
  for (let i = 2; i < pos.length; i += 3) top = Math.max(top, pos[i]);
  const fits = a.fits && sys.sizes.filter((s) => a.fits!.includes(s.uid)).map(labelOf);
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  const ax = axisOf(a, sys);
  return { name: a.name, sizes: fits, angle: a.angle, gingiva: a.gingiva, top: r3(top), axis: { p: ax.p.map(r3) as ProstheticAxis['p'], d: ax.d.map((v) => Math.round(v * 1e5) / 1e5) as ProstheticAxis['d'] } };
}

export function sleeveEntry(v: CSleeve, sys: CSystem): SleeveEntry {
  const fits = v.fits && sys.sizes.filter((s) => v.fits!.includes(s.uid)).map(labelOf);
  return { name: v.name.trim(), sizes: fits, inner: v.inner, outer: v.outer, height: v.height, offsets: [...v.offsets].sort((a, b) => a - b), shape: !!v.mesh };
}

/** A new sleeve with sensible starting values (a 5 mm high sleeve for a pilot drill). */
export const newSleeve = (name: string): CSleeve => ({ uid: uid(), name, fits: null, inner: 2.3, outer: 4, height: 5, offsets: [2, 4, 6], mesh: null, source: '' });

// ---- checks ---------------------------------------------------------------------------------

/** What stops the library from being saved (empty: nothing). */
export function problems(lib: CLibrary): string[] {
  const out: string[] = [];
  const dup = (names: string[]) => names.filter((n, i) => names.indexOf(n) !== i);
  if (!lib.ranges.some((r) => r.systems.some((s) => s.sizes.length) || r.pins.length)) out.push('The library has no implants yet.');
  for (const n of dup(lib.ranges.map((r) => r.name.trim()))) out.push(`Two ranges are called “${n}”.`);
  for (const r of lib.ranges) {
    if (!r.name.trim()) out.push('A range has no name.');
    for (const n of dup(r.pins.map((p) => p.name.trim()))) out.push(`${r.name}: two pins are called “${n}”.`);
    for (const p of r.pins) {
      if (!p.name.trim()) out.push(`${r.name}: a pin has no name.`);
      if (!(p.diameter > 0 && p.length > 0)) out.push(`${r.name} / ${p.name}: a pin needs a diameter and a length.`);
      const v = p.sleeve;
      if (!(v.inner >= p.diameter && v.outer > v.inner && v.height > 0)) out.push(`${r.name} / ${p.name}: its sleeve needs a bore at least the pin's diameter, narrower than its outside, and a height.`);
    }
    for (const n of dup(r.systems.map((s) => s.name.trim()))) out.push(`${r.name}: two systems are called “${n}”.`);
    for (const s of r.systems) {
      const where = `${r.name} / ${s.name}`;
      if (!s.name.trim()) out.push(`${r.name}: a system has no name.`);
      if (!s.sizes.length && s.abutments.length) out.push(`${where}: abutments but no implants.`);
      for (const n of dup(s.sizes.map(labelOf))) out.push(`${where}: two sizes are called “${n}”.`);
      for (const n of dup(s.abutments.map((a) => a.name.trim()))) out.push(`${where}: two abutments are called “${n}”.`);
      for (const z of s.sizes) if (!(z.d > 0 && z.L > 0)) out.push(`${where} / ${labelOf(z)}: diameter and length are needed.`);
      for (const n of dup(s.sleeves.map((v) => v.name.trim()))) out.push(`${where}: two sleeves are called “${n}”.`);
      for (const v of s.sleeves) {
        if (!v.name.trim()) out.push(`${where}: a sleeve has no name.`);
        if (!(v.inner > 0 && v.outer > v.inner && v.height > 0)) out.push(`${where} / ${v.name}: a sleeve needs a bore narrower than its outside, and a height.`);
        if (!v.offsets.length) out.push(`${where} / ${v.name}: give the platform distances the sleeve allows.`);
        if (v.fits && !v.fits.some((u) => s.sizes.some((z) => z.uid === u))) out.push(`${where} / ${v.name}: it fits no size.`);
      }
      for (const a of s.abutments) {
        if (!a.name.trim()) out.push(`${where}: an abutment has no name.`);
        if (a.fits && !a.fits.some((u) => s.sizes.some((z) => z.uid === u))) out.push(`${where} / ${a.name}: it fits no size.`);
      }
    }
  }
  return out;
}

// ---- writing ---------------------------------------------------------------------------------

/** The library's systems as the file writer takes them. */
export function contents(lib: CLibrary): { name: string; systems: SystemContent[]; pins: PinEntry[] }[] {
  return lib.ranges.map((r) => ({
    name: r.name.trim(),
    pins: r.pins.map(pinEntry),
    systems: r.systems
      .filter((s) => s.sizes.length)
      .map((s) => ({
        range: r.name.trim(),
        name: s.name.trim(),
        sizes: s.sizes.map((z) => ({ entry: sizeEntry(z), mesh: { pos: sizePositions(z), idx: z.mesh.idx } })),
        abutments: s.abutments.map((a) => ({ entry: abutmentEntry(a, s), mesh: { pos: abutmentPositions(a, s), idx: a.mesh.idx } })),
        sleeves: s.sleeves.map((v) => ({ entry: sleeveEntry(v, s), mesh: v.mesh })),
      })),
  }));
}

/** The library file's entries (index.json first), as version `version`. */
export const libraryFileEntries = (lib: CLibrary, version: number) => libraryEntries(version, contents(lib));

/** The version a save writes: above what it was made from and what is in use. */
export const nextVersion = (lib: CLibrary, installed: number | null) => Math.max(lib.base, installed ?? 0) + 1;

// ---- reading ---------------------------------------------------------------------------------

/** A library file's contents (its index and files, as src/implantLibrary.ts reads them) to edit. */
export async function fromLibraryFile(
  index: { library?: number; brands: { name: string; systems: { name: string; file: string }[]; pins?: PinEntry[] }[] },
  files: Map<string, Uint8Array>,
  source: string,
): Promise<CLibrary> {
  const lib: CLibrary = { ranges: [], base: index.library ?? 1 };
  for (const b of index.brands) {
    const range: CRange = {
      uid: uid(),
      name: b.name,
      systems: [],
      pins: (b.pins ?? []).map((p) => ({ uid: uid(), name: p.name, diameter: p.diameter, length: p.length, sleeve: { ...p.sleeve, offsets: [...(p.sleeve.offsets ?? [])] }, source })),
    };
    for (const s of b.systems) {
      const raw = await inflateSystem(files.get(s.file)!);
      const dec = decodeSystem(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer);
      const sys: CSystem = { uid: uid(), name: s.name, sizes: [], abutments: [], sleeves: [] };
      const byLabel = new Map<string, number>();
      for (const z of dec.sizes) {
        const size: CSize = {
          uid: uid(),
          prefix: z.entry.prefix ?? '',
          d: z.entry.d,
          L: z.entry.L,
          label: z.entry.label !== sizeLabel(z.entry.prefix ?? '', z.entry.d, z.entry.L) ? z.entry.label : null,
          mesh: { pos: z.mesh.pos, idx: Uint32Array.from(z.mesh.idx) },
          corr: { ...NO_CORRECTIONS },
          source,
        };
        byLabel.set(z.entry.label, size.uid);
        sys.sizes.push(size);
      }
      for (const a of dec.abutments)
        sys.abutments.push({
          uid: uid(),
          name: a.entry.name,
          angle: a.entry.angle,
          gingiva: a.entry.gingiva,
          fits: a.entry.sizes ? a.entry.sizes.map((l) => byLabel.get(l)).filter((u): u is number => u !== undefined) : null,
          frame: 'platform',
          ref: null,
          mesh: { pos: a.mesh.pos, idx: Uint32Array.from(a.mesh.idx) },
          axis: a.entry.axis,
          source,
        });
      for (const v of dec.sleeves)
        sys.sleeves.push({
          uid: uid(),
          name: v.entry.name,
          fits: v.entry.sizes ? v.entry.sizes.map((l) => byLabel.get(l)).filter((u): u is number => u !== undefined) : null,
          inner: v.entry.inner,
          outer: v.entry.outer,
          height: v.entry.height,
          offsets: [...v.entry.offsets],
          mesh: v.mesh ? { pos: v.mesh.pos, idx: Uint32Array.from(v.mesh.idx) } : null,
          source,
        });
      range.systems.push(sys);
    }
    lib.ranges.push(range);
  }
  return lib;
}

// ---- merging ---------------------------------------------------------------------------------

export type Resolution = 'keep' | 'replace' | 'both';
export interface Conflict {
  kind: 'size' | 'abutment' | 'sleeve' | 'pin';
  range: string;
  system: string;
  /** the size's label / the abutment's name */
  name: string;
}

/** A name not in `taken`: "name (2)", "name (3)" … */
export function freeName(name: string, taken: Set<string>): string {
  for (let k = 2; ; k++) {
    const n = `${name} (${k})`;
    if (!taken.has(n)) return n;
  }
}

/**
 * Merge `incoming` into `lib` (changed in place): ranges and systems by name; where both hold the
 * same size (by label) or the same abutment (by name) `decide` says what to do – keep the one in
 * `lib`, replace it, or keep both (the incoming one under a new name). Abutments of the incoming
 * library keep fitting their sizes, whichever is kept. Returns how many items came in.
 */
export async function mergeLibrary(lib: CLibrary, incoming: CLibrary, decide: (c: Conflict) => Promise<Resolution>): Promise<{ added: number; replaced: number; kept: number }> {
  const n = { added: 0, replaced: 0, kept: 0 };
  lib.base = Math.max(lib.base, incoming.base);
  for (const ir of incoming.ranges) {
    let r = lib.ranges.find((x) => x.name.trim() === ir.name.trim());
    if (!r) {
      lib.ranges.push(ir);
      n.added += ir.systems.reduce((k, s) => k + s.sizes.length + s.abutments.length + s.sleeves.length, 0) + ir.pins.length;
      continue;
    }
    for (const ip of ir.pins) {
      const same = r.pins.find((x) => x.name.trim() === ip.name.trim());
      if (!same) {
        r.pins.push(ip);
        n.added++;
        continue;
      }
      const how = await decide({ kind: 'pin', range: r.name, system: '', name: ip.name });
      if (how === 'keep') n.kept++;
      else if (how === 'replace') {
        Object.assign(same, { ...ip, uid: same.uid });
        n.replaced++;
      } else {
        r.pins.push({ ...ip, name: freeName(ip.name, new Set(r.pins.map((x) => x.name))) });
        n.added++;
      }
    }
    for (const is of ir.systems) {
      const s = r.systems.find((x) => x.name.trim() === is.name.trim());
      if (!s) {
        r.systems.push(is);
        n.added += is.sizes.length + is.abutments.length + is.sleeves.length;
        continue;
      }
      // sizes: incoming uid -> the uid it is in the merged system
      const map = new Map<number, number>();
      for (const iz of is.sizes) {
        const same = s.sizes.find((z) => labelOf(z) === labelOf(iz));
        if (!same) {
          s.sizes.push(iz);
          map.set(iz.uid, iz.uid);
          n.added++;
          continue;
        }
        const how = await decide({ kind: 'size', range: r.name, system: s.name, name: labelOf(iz) });
        if (how === 'keep') {
          map.set(iz.uid, same.uid);
          n.kept++;
        } else if (how === 'replace') {
          // the same uid: the abutments that fitted it fit the new one
          Object.assign(same, { ...iz, uid: same.uid });
          map.set(iz.uid, same.uid);
          n.replaced++;
        } else {
          const taken = new Set(s.sizes.map(labelOf));
          s.sizes.push({ ...iz, label: freeName(labelOf(iz), taken) });
          map.set(iz.uid, iz.uid);
          n.added++;
        }
      }
      for (const ia of is.abutments) {
        const a: CAbutment = { ...ia, fits: ia.fits && ia.fits.map((u) => map.get(u) ?? u), ref: ia.ref === null ? null : (map.get(ia.ref) ?? ia.ref) };
        const same = s.abutments.find((x) => x.name.trim() === ia.name.trim());
        if (!same) {
          s.abutments.push(a);
          n.added++;
          continue;
        }
        const how = await decide({ kind: 'abutment', range: r.name, system: s.name, name: ia.name });
        if (how === 'keep') n.kept++;
        else if (how === 'replace') {
          Object.assign(same, { ...a, uid: same.uid });
          n.replaced++;
        } else {
          a.name = freeName(a.name, new Set(s.abutments.map((x) => x.name)));
          s.abutments.push(a);
          n.added++;
        }
      }
      for (const iv of is.sleeves) {
        const v: CSleeve = { ...iv, fits: iv.fits && iv.fits.map((u) => map.get(u) ?? u) };
        const same = s.sleeves.find((x) => x.name.trim() === iv.name.trim());
        if (!same) {
          s.sleeves.push(v);
          n.added++;
          continue;
        }
        const how = await decide({ kind: 'sleeve', range: r.name, system: s.name, name: iv.name });
        if (how === 'keep') n.kept++;
        else if (how === 'replace') {
          Object.assign(same, { ...v, uid: same.uid });
          n.replaced++;
        } else {
          v.name = freeName(v.name, new Set(s.sleeves.map((x) => x.name)));
          s.sleeves.push(v);
          n.added++;
        }
      }
    }
  }
  return n;
}

// ---- editing helpers -------------------------------------------------------------------------

/** Move an item one place up (-1) or down (+1) in its list. */
export function move<T>(list: T[], item: T, dir: -1 | 1) {
  const i = list.indexOf(item), j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
}

/**
 * Remove a size: abutments that fitted only it then fit nothing (the checks say so); one checked
 * on it is placed on another it fits – or, with none left, stays where it was, in the platform frame.
 */
export function removeSize(sys: CSystem, s: CSize) {
  for (const v of sys.sleeves) if (v.fits) v.fits = v.fits.filter((u) => u !== s.uid);
  for (const a of sys.abutments) {
    if (a.frame === 'file' && refSize(a, sys) === s) {
      const rest = { ...sys, sizes: sys.sizes.filter((z) => z !== s) };
      if (!refSize({ ...a, ref: null }, rest)) {
        a.mesh = { pos: abutmentPositions(a, sys).slice(), idx: a.mesh.idx };
        a.frame = 'platform';
      }
    }
    if (a.ref === s.uid) a.ref = null;
    if (a.fits) a.fits = a.fits.filter((u) => u !== s.uid);
  }
  sys.sizes = sys.sizes.filter((z) => z !== s);
}

/** Find a range by name or add it; a system in it likewise. */
export function rangeNamed(lib: CLibrary, name: string): CRange {
  let r = lib.ranges.find((x) => x.name === name);
  if (!r) lib.ranges.push((r = { uid: uid(), name, systems: [], pins: [] }));
  return r;
}
export function systemNamed(r: CRange, name: string): CSystem {
  let s = r.systems.find((x) => x.name === name);
  if (!s) r.systems.push((s = { uid: uid(), name, sizes: [], abutments: [], sleeves: [] }));
  return s;
}

/** Counts, for lists. */
export const countOf = (lib: CLibrary) => {
  let systems = 0, sizes = 0, abutments = 0, sleeves = 0, pins = 0;
  for (const r of lib.ranges) pins += r.pins.length;
  for (const r of lib.ranges)
    for (const s of r.systems) {
      systems++;
      sizes += s.sizes.length;
      abutments += s.abutments.length;
      sleeves += s.sleeves.length;
    }
  return { ranges: lib.ranges.length, systems, sizes, abutments, sleeves, pins };
};

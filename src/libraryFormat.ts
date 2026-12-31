// The implant library file (.qdplib) – what its three writers share: the app's library creator,
// scripts/make-implant-library.py and scripts/make-test-implant-library.mjs (tests). Everything
// here is plain arithmetic and bytes (no DOM), so it runs in the page, in a worker and in node.
//
// A library file is a ZIP:
//   index.json            {format: 'qdp-implant-library', version, library, quant, brands: [
//                           {name, systems: [{name, file, bytes, sizes: [...], abutments?: [...]}]}]}
//   systems/<slug>.qdpi   one per system, zlib-deflated: 'QDPI', uint32 format version, uint32 header
//                         length, header JSON, then per size and per abutment int16 positions
//                         (1/QUANT mm) and uint16 triangle indices.
//
// Format version 1: implants only. Version 2 adds abutments: per system, in index.json and in the
// system file's header. Version 3 adds guide sleeves per system (the metal inserts of a surgical
// guide: inner / outer diameter, height, the platform distances they allow, optionally a shape), and
// anchor pins per range (in index.json only: diameter, length and the sleeve they are guided by). A
// reader of version 3 reads versions 1 and 2 unchanged.
//
// Mesh frame: the implant platform at the origin, its axis along z, coronal = +z (apex at
// z = -len). Implant positions are stored in their file's frame and `zp` (the platform level there)
// is subtracted when read; abutment positions are stored in the platform frame itself – an
// abutment is seated in the connection exactly as its STL was, in the frame of its implants. A
// sleeve's shape is in its own frame: its axis along z, its bottom at z = 0 (it is placed at the
// platform distance chosen in planning).

export const LIBRARY_FORMAT = 'qdp-implant-library';
/** the format version written now (readers accept 1 to 3) */
export const FORMAT_VERSION = 3;
/** positions in 1/QUANT mm (int16: ±65 mm) */
export const QUANT = 500;
/** meshes are reduced to at most this many triangles (fine enough to show the threads) */
export const MAX_TRIS = 5000;

/** What is measured on an implant mesh (in its file frame; see measureImplant). */
export interface ImplantMeasure {
  /** platform level in the file */
  zp: number;
  /** length platform -> apex */
  len: number;
  /** widest diameter of the part in bone */
  dia: number;
  /** diameter near the apex (enlarged so the cone platform -> apex encloses the part in bone) */
  apex: number;
  /** height of the connection above the platform (tissue-level collars, ball heads) */
  top: number;
}

export interface SizeEntry extends ImplantMeasure {
  label: string;
  prefix: string;
  /** nominal diameter / length */
  d: number;
  L: number;
}

/** Where the prosthetic axis starts (the screw channel's opening) and which way it points. */
export interface ProstheticAxis {
  p: [number, number, number];
  d: [number, number, number];
}

export interface AbutmentEntry {
  name: string;
  /** labels of the sizes it fits; null = every size of its system */
  sizes: string[] | null;
  /** angulation (°) and gingival height (mm), when known */
  angle: number | null;
  gingiva: number | null;
  /** highest point above the platform (mm) */
  top: number;
  axis: ProstheticAxis;
}

/**
 * A guide sleeve (format 3): the metal insert of a surgical guide that leads the drill. Its platform
 * distances are measured along the implant axis from the implant platform to the sleeve's bottom.
 */
export interface SleeveEntry {
  name: string;
  /** labels of the sizes it fits; null = every size of its system */
  sizes: string[] | null;
  /** bore (drill) and outer diameter, height (mm) */
  inner: number;
  outer: number;
  height: number;
  /** the platform distances it allows (mm, platform -> sleeve bottom), ascending */
  offsets: number[];
  /** a shape is stored with it (its own frame: axis z, bottom at z = 0) */
  shape?: boolean;
}

/**
 * An anchor (fixation) pin of a range (format 3): its diameter and length, and the sleeve that guides
 * it in the guide (its distances measured from where the pin enters the bone).
 */
export interface PinEntry {
  name: string;
  diameter: number;
  length: number;
  sleeve: { name: string; inner: number; outer: number; height: number; offsets: number[] };
}

export interface SystemEntry {
  name: string;
  file: string;
  bytes?: number;
  sizes: SizeEntry[];
  abutments?: AbutmentEntry[];
  sleeves?: SleeveEntry[];
}

export interface LibraryIndex {
  format?: string;
  version?: number;
  library?: number;
  quant?: number;
  brands: { name: string; systems: SystemEntry[]; pins?: PinEntry[] }[];
}

/** A mesh: xyz per vertex, three vertex indices per triangle. */
export interface PlainMesh {
  pos: Float32Array;
  idx: Uint32Array | Uint16Array;
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * What the app needs of an implant mesh, measured exactly as scripts/make-implant-library.py does
 * (`L`: the nominal length, which tells a file whose origin is inside the implant; `platformAt`: the
 * platform level when it is known – the library creator's corrections put it at 0).
 */
export function measureImplant(pos: ArrayLike<number>, L: number, platformAt: number | null = null): ImplantMeasure {
  const n = pos.length / 3;
  let zmin = Infinity, zmax = -Infinity;
  for (let i = 0; i < n; i++) {
    const z = pos[i * 3 + 2];
    if (z < zmin) zmin = z;
    if (z > zmax) zmax = z;
  }
  let zp = Math.min(0, zmax);
  // some libraries put the origin inside the implant: the whole mesh is the nominal length, so the
  // platform is its top
  if (Math.abs(zmax - zmin - L) < 0.3 && Math.abs(-zmin - L) > 0.5) zp = zmax;
  // (the library creator: where its corrections put the platform)
  if (platformAt !== null) zp = platformAt;
  const length = zp - zmin;
  let rBone = 0, rAll = 0, rApex = 0;
  const nearApex = zmin + Math.min(1.5, length * 0.2);
  for (let i = 0; i < n; i++) {
    const z = pos[i * 3 + 2];
    const r = Math.hypot(pos[i * 3], pos[i * 3 + 1]);
    if (r > rAll) rAll = r;
    if (z <= zp + 1e-6 && r > rBone) rBone = r;
    if (z <= nearApex && r > rApex) rApex = r;
  }
  const dia = 2 * (rBone > 0 ? rBone : rAll);
  let apex = 2 * rApex;
  // the cone from the widest diameter at the platform to `apex` must enclose the whole part in bone
  const r0 = dia / 2;
  for (let i = 0; i < n; i++) {
    const z = pos[i * 3 + 2];
    if (z > zp + 1e-6) continue;
    const t = (zp - z) / Math.max(length, 1e-6);
    if (t > 0.02) apex = Math.max(apex, 2 * ((Math.hypot(pos[i * 3], pos[i * 3 + 1]) - r0 * (1 - t)) / t));
  }
  return { zp: r3(zp), len: r3(length), dia: r3(dia), apex: r3(Math.min(apex, dia)), top: r3(zmax - zp) };
}

/**
 * The prosthetic axis of an abutment mesh (platform frame): its top face – the largest group of
 * triangles, facing up (n·z > 0.3), with the whole mesh below their plane (within 0.02 mm), whose
 * normals agree within 5° – gives the direction (their area-weighted normal) and the start (their
 * area-weighted centre; a screw channel's hole leaves it in the middle). No such face: straight up
 * from the top. scripts/make-implant-library.py computes the same.
 */
export function abutmentAxis(m: PlainMesh): ProstheticAxis {
  const { pos, idx } = m;
  const nv = pos.length / 3;
  const T = idx.length / 3;
  let zmax = -Infinity;
  for (let i = 0; i < nv; i++) zmax = Math.max(zmax, pos[i * 3 + 2]);
  type C = { n: [number, number, number]; c: [number, number, number]; a: number };
  const cand: C[] = [];
  for (let t = 0; t < T; t++) {
    const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-12 || nz / len <= 0.3) continue;
    const n: [number, number, number] = [nx / len, ny / len, nz / len];
    const plane = n[0] * pos[a] + n[1] * pos[a + 1] + n[2] * pos[a + 2];
    let s = -Infinity;
    for (let i = 0; i < nv; i++) s = Math.max(s, n[0] * pos[i * 3] + n[1] * pos[i * 3 + 1] + n[2] * pos[i * 3 + 2]);
    if (s - plane > 0.02) continue;
    cand.push({ n, a: len / 2, c: [(pos[a] + pos[b] + pos[c]) / 3, (pos[a + 1] + pos[b + 1] + pos[c + 1]) / 3, (pos[a + 2] + pos[b + 2] + pos[c + 2]) / 3] });
  }
  const cos5 = Math.cos((5 * Math.PI) / 180);
  let best = -1, bestArea = 0;
  for (let i = 0; i < cand.length; i++) {
    let area = 0;
    for (const o of cand) if (cand[i].n[0] * o.n[0] + cand[i].n[1] * o.n[1] + cand[i].n[2] * o.n[2] > cos5) area += o.a;
    if (area > bestArea + 1e-12) [best, bestArea] = [i, area];
  }
  if (best < 0) {
    // straight up from the middle of the highest vertices
    let x = 0, y = 0, k = 0;
    for (let i = 0; i < nv; i++)
      if (pos[i * 3 + 2] > zmax - 0.2) {
        x += pos[i * 3];
        y += pos[i * 3 + 1];
        k++;
      }
    return { p: [r3(x / k), r3(y / k), r3(zmax)], d: [0, 0, 1] };
  }
  const ref = cand[best].n;
  const d = [0, 0, 0], p = [0, 0, 0];
  let A = 0;
  for (const o of cand) {
    if (ref[0] * o.n[0] + ref[1] * o.n[1] + ref[2] * o.n[2] <= cos5) continue;
    for (let k = 0; k < 3; k++) {
      d[k] += o.n[k] * o.a;
      p[k] += o.c[k] * o.a;
    }
    A += o.a;
  }
  const dl = Math.hypot(d[0], d[1], d[2]);
  return { p: [r3(p[0] / A), r3(p[1] / A), r3(p[2] / A)], d: [r3(d[0] / dl), r3(d[1] / dl), r3(d[2] / dl)] };
}

/** Angulation of a prosthetic axis against the implant axis (°, one decimal). */
export const axisAngle = (a: ProstheticAxis) => Math.round((Math.acos(Math.max(-1, Math.min(1, a.d[2] / Math.hypot(...a.d)))) * 1800) / Math.PI) / 10;

// ---- names ------------------------------------------------------------------------------------

/** An implant file name: "[prefix ]<d> x <L> mm.stl". */
export const SIZE_NAME = /^(?:(.*?)\s+)?(\d+(?:[.,]\d+)?)\s*[x×]\s*(\d+(?:[.,]\d+)?)\s*mm\.stl$/i;

/** Range / system / prefix / nominal size from a path laid out as <Range>/Implants/<System>/<[prefix ]d x L mm>.stl. */
export function parseImplantPath(path: string): { range: string; system: string; prefix: string; d: number; L: number } | null {
  const parts = path.split(/[\\/]/).filter(Boolean);
  const m = SIZE_NAME.exec(parts[parts.length - 1] ?? '');
  const at = parts.lastIndexOf('Implants');
  const range = at > 0 ? clean(parts[at - 1]) : '';
  const system = at >= 0 && at + 2 < parts.length ? clean(parts[at + 1]) : parts.length >= 2 ? clean(parts[parts.length - 2]) : '';
  if (!m) return null;
  return { range, system, prefix: m[1] ?? '', d: Number(m[2].replace(',', '.')), L: Number(m[3].replace(',', '.')) };
}

/**
 * An abutment file: <Range>/Abutments/<System>/[<platform prefix>/]<name>.stl. The name may give the
 * angulation ("17°", "17 deg") and the gingival height ("GH 2", "GH2.5"). A sub-folder below the
 * system names the platform prefix (NC, RC …) whose sizes it fits; otherwise it fits them all.
 */
export function parseAbutmentPath(path: string): { range: string; system: string; prefix: string | null; name: string; angle: number | null; gingiva: number | null } {
  const parts = path.split(/[\\/]/).filter(Boolean);
  const file = parts[parts.length - 1] ?? '';
  const name = clean(file.replace(/\.stl$/i, ''));
  const at = parts.lastIndexOf('Abutments');
  const range = at > 0 ? clean(parts[at - 1]) : '';
  const system = at >= 0 && at + 2 < parts.length ? clean(parts[at + 1]) : '';
  const prefix = at >= 0 && at + 3 < parts.length ? clean(parts[at + 2]) : null;
  const a = /(\d+(?:[.,]\d+)?)\s*(?:°|deg)/i.exec(name);
  const g = /\bGH\s*(\d+(?:[.,]\d+)?)/i.exec(name);
  return { range, system, prefix, name, angle: a ? Number(a[1].replace(',', '.')) : null, gingiva: g ? Number(g[1].replace(',', '.')) : null };
}

/** A sleeve file: <Range>/Sleeves/<System>/[<prefix>/]<name>.json (a sub-folder: the sizes with that prefix). */
export function parseSleevePath(path: string): { range: string; system: string; prefix: string | null; name: string } {
  const parts = path.split(/[\\/]/).filter(Boolean);
  const name = clean((parts[parts.length - 1] ?? '').replace(/\.json$/i, ''));
  const at = parts.lastIndexOf('Sleeves');
  return {
    range: at > 0 ? clean(parts[at - 1]) : '',
    system: at >= 0 && at + 2 < parts.length ? clean(parts[at + 1]) : '',
    prefix: at >= 0 && at + 3 < parts.length ? clean(parts[at + 2]) : null,
    name,
  };
}

/** Folder / file names: "#U00e9" escapes and " _ " for " / " (as the script reads them). */
export function clean(name: string): string {
  return name.replace(/#U([0-9a-fA-F]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))).replace(/ _ /g, ' / ');
}

/** The label of a size ("RC 4.1 × 10 mm"). */
export const sizeLabel = (prefix: string, d: number, L: number) => `${prefix ? prefix + ' ' : ''}${+d.toFixed(3)} × ${+L.toFixed(3)} mm`;

/** File name of a system in the library ("systems/<range>-<system>.qdpi"). */
export function systemSlug(range: string, system: string): string {
  return (
    'systems/' +
    `${range}-${system}`
      .toLowerCase()
      .replace(/\+/g, ' plus')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') +
    '.qdpi'
  );
}

// ---- the system file ----------------------------------------------------------------------------

/**
 * The system file's bytes before compression. `sizes` in their file frame (with their `zp`),
 * `abutments` in the platform frame.
 */
export function encodeSystem(
  range: string,
  system: string,
  sizes: { entry: SizeEntry; mesh: PlainMesh }[],
  abutments: { entry: AbutmentEntry; mesh: PlainMesh }[] = [],
  sleeves: { entry: SleeveEntry; mesh: PlainMesh | null }[] = [],
): Uint8Array {
  const blobs: Uint8Array[] = [];
  let offset = 0;
  const pack = (m: PlainMesh) => {
    const nv = m.pos.length / 3, nt = m.idx.length / 3;
    if (nv > 65535) throw new Error('A mesh has too many vertices for the library file (reduce it first).');
    const q = new Int16Array(nv * 3);
    for (let i = 0; i < q.length; i++) q[i] = Math.max(-32768, Math.min(32767, Math.round(m.pos[i] * QUANT)));
    const ix = Uint16Array.from(m.idx);
    const blob = new Uint8Array(q.byteLength + ix.byteLength);
    blob.set(new Uint8Array(q.buffer), 0);
    blob.set(new Uint8Array(ix.buffer), q.byteLength);
    const at = offset;
    blobs.push(blob);
    offset += blob.length;
    return { nv, nt, offset: at };
  };
  const sizeHead = sizes.map((s) => ({ ...s.entry, ...pack(s.mesh) }));
  const abHead = abutments.map((a) => ({ ...a.entry, ...pack(a.mesh) }));
  const slHead = sleeves.map((v) => ({ ...v.entry, shape: !!v.mesh, ...(v.mesh ? pack(v.mesh) : {}) }));
  const header = new TextEncoder().encode(
    JSON.stringify({
      format: 'QDPI',
      brand: range,
      system,
      quant: QUANT,
      sizes: sizeHead,
      ...(abutments.length ? { abutments: abHead } : {}),
      ...(sleeves.length ? { sleeves: slHead } : {}),
    }),
  );
  const out = new Uint8Array(12 + header.length + offset);
  out.set([0x51, 0x44, 0x50, 0x49], 0); // QDPI
  const dv = new DataView(out.buffer);
  dv.setUint32(4, sleeves.length ? 3 : abutments.length ? 2 : 1, true);
  dv.setUint32(8, header.length, true);
  out.set(header, 12);
  let o = 12 + header.length;
  for (const b of blobs) {
    out.set(b, o);
    o += b.length;
  }
  return out;
}

/**
 * A system file, opened: its header, and its meshes unpacked when asked for (implants still in their
 * file frame, with zp). A detailed system holds tens of megabytes of them, and a plan needs a few.
 */
export function openSystem(buf: ArrayBuffer): {
  brand: string;
  system: string;
  sizes: { entry: SizeEntry; unpack: () => PlainMesh }[];
  abutments: { entry: AbutmentEntry; unpack: () => PlainMesh }[];
  sleeves: { entry: SleeveEntry; unpack: (() => PlainMesh) | null }[];
} {
  const dv = new DataView(buf);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== 'QDPI') throw new Error('Not an implant library file');
  const hlen = dv.getUint32(8, true);
  type Packed = { nv: number; nt: number; offset: number };
  const h = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 12, hlen))) as {
    brand: string;
    system: string;
    quant: number;
    sizes: (SizeEntry & Packed)[];
    abutments?: (AbutmentEntry & Packed)[];
    sleeves?: (SleeveEntry & Partial<Packed>)[];
  };
  const base = 12 + hlen;
  const quant = h.quant || QUANT;
  const unpack = (p: Packed) => {
    // (checked now, not when the mesh is needed)
    if (base + p.offset + p.nv * 6 + p.nt * 6 > buf.byteLength) throw new Error('An implant library file is incomplete');
    return () => mesh(p);
  };
  const mesh = (p: Packed): PlainMesh => {
    const q = new Int16Array(buf.slice(base + p.offset, base + p.offset + p.nv * 6));
    const pos = new Float32Array(p.nv * 3);
    for (let i = 0; i < pos.length; i++) pos[i] = q[i] / quant;
    return { pos, idx: new Uint16Array(buf.slice(base + p.offset + p.nv * 6, base + p.offset + p.nv * 6 + p.nt * 6)) };
  };
  const strip = <T extends Packed>(e: T) => {
    const { nv, nt, offset, ...rest } = e;
    void nv, nt, offset;
    return rest;
  };
  return {
    brand: h.brand,
    system: h.system,
    sizes: h.sizes.map((s) => ({ entry: strip(s) as SizeEntry, unpack: unpack(s) })),
    abutments: (h.abutments ?? []).map((a) => ({ entry: { ...strip(a), sizes: a.sizes ?? null, angle: a.angle ?? null, gingiva: a.gingiva ?? null } as AbutmentEntry, unpack: unpack(a) })),
    sleeves: (h.sleeves ?? []).map((v) => {
      const { nv, nt, offset, ...rest } = v;
      const entry = { ...rest, sizes: v.sizes ?? null, offsets: v.offsets ?? [], shape: !!v.shape } as SleeveEntry;
      return { entry, unpack: v.shape && nv !== undefined ? unpack({ nv, nt: nt!, offset: offset! }) : null };
    }),
  };
}

/** A system file, decoded: header and every mesh. */
export function decodeSystem(buf: ArrayBuffer): {
  brand: string;
  system: string;
  sizes: { entry: SizeEntry; mesh: PlainMesh }[];
  abutments: { entry: AbutmentEntry; mesh: PlainMesh }[];
  sleeves: { entry: SleeveEntry; mesh: PlainMesh | null }[];
} {
  const s = openSystem(buf);
  return {
    brand: s.brand,
    system: s.system,
    sizes: s.sizes.map(({ entry, unpack }) => ({ entry, mesh: unpack() })),
    abutments: s.abutments.map(({ entry, unpack }) => ({ entry, mesh: unpack() })),
    sleeves: s.sleeves.map(({ entry, unpack }) => ({ entry, mesh: unpack ? unpack() : null })),
  };
}

// ---- the library file ---------------------------------------------------------------------------

async function zlib(data: Uint8Array, mode: 'compress' | 'decompress'): Promise<Uint8Array> {
  const s = mode === 'compress' ? new CompressionStream('deflate') : new DecompressionStream('deflate');
  const out = new Blob([data as BlobPart]).stream().pipeThrough(s as unknown as TransformStream<Uint8Array, Uint8Array>);
  return new Uint8Array(await new Response(out).arrayBuffer());
}
export const deflateSystem = (raw: Uint8Array) => zlib(raw, 'compress');
export const inflateSystem = (data: Uint8Array) => zlib(data, 'decompress');

/** One system as the writers hand it in. */
export interface SystemContent {
  range: string;
  name: string;
  sizes: { entry: SizeEntry; mesh: PlainMesh }[];
  abutments: { entry: AbutmentEntry; mesh: PlainMesh }[];
  sleeves?: { entry: SleeveEntry; mesh: PlainMesh | null }[];
}

/**
 * Write a library file: index.json and one deflated system file per system (ranges and systems in
 * the order given). Returns the ZIP's entries; `zipEntries` from src/zip.ts makes the file.
 */
export async function libraryEntries(
  library: number,
  ranges: { name: string; systems: SystemContent[]; pins?: PinEntry[] }[],
): Promise<{ index: LibraryIndex; entries: { name: string; data: Uint8Array }[] }> {
  const entries: { name: string; data: Uint8Array }[] = [];
  const used = new Set<string>();
  const index: LibraryIndex = { format: LIBRARY_FORMAT, version: FORMAT_VERSION, library, quant: QUANT, brands: [] };
  for (const r of ranges) {
    const systems: SystemEntry[] = [];
    for (const s of r.systems) {
      if (!s.sizes.length) continue;
      let file = systemSlug(r.name, s.name);
      for (let k = 2; used.has(file); k++) file = file.replace(/(-\d+)?\.qdpi$/, `-${k}.qdpi`);
      used.add(file);
      const sleeves = s.sleeves ?? [];
      const data = await deflateSystem(encodeSystem(r.name, s.name, s.sizes, s.abutments, sleeves));
      entries.push({ name: file, data });
      systems.push({
        name: s.name,
        file,
        bytes: data.length,
        sizes: s.sizes.map((z) => z.entry),
        ...(s.abutments.length ? { abutments: s.abutments.map((a) => a.entry) } : {}),
        ...(sleeves.length ? { sleeves: sleeves.map((v) => ({ ...v.entry, shape: !!v.mesh })) } : {}),
      });
    }
    const pins = r.pins ?? [];
    if (systems.length || pins.length) index.brands.push({ name: r.name, systems, ...(pins.length ? { pins } : {}) });
  }
  entries.unshift({ name: 'index.json', data: new TextEncoder().encode(JSON.stringify(index)) });
  return { index, entries };
}

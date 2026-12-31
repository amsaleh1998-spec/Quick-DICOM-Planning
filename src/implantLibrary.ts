// Implant libraries: implant models (open-source or generic) in a library file (.qdplib, built by
// scripts/make-implant-library.py) that people import from their computer – no library is included
// with the app. The catalogue (ranges, "brands" in the file format -> systems -> sizes with their
// measured dimensions) is loaded at
// start from what was imported; the meshes of a system when one of its implants is used.
//
// Mesh coordinates: the implant platform at the origin, the axis along z, coronal = +z, the apex at
// z = -len. Parts above the platform (tissue-level collars, ball heads) have z > 0 up to `top`.
//
// Abutments (format version 2, src/libraryFormat.ts): a system may hold abutments, each seated in
// the connection in that same frame, fitting all of the system's sizes or some of them, with its
// prosthetic axis (where the screw channel opens, and its direction). They are loaded with the
// system's implants.

import { Vec3, cross, normalize, perpendicular, scale } from './math';
import { AbutmentEntry, FORMAT_VERSION, LIBRARY_FORMAT, PinEntry, PlainMesh, SleeveEntry, openSystem } from './libraryFormat';
import { isZip, readZip } from './zip';

export interface LibSize {
  label: string;
  prefix: string;
  /** nominal diameter / length (from the model's file name) */
  d: number;
  L: number;
  /** measured: platform level in the file, length platform -> apex, widest diameter in bone, apex diameter, connection height */
  zp: number;
  len: number;
  dia: number;
  apex: number;
  top: number;
}
/** An abutment of a system (see src/libraryFormat.ts). */
export type LibAbutment = AbutmentEntry;
/** A guide sleeve of a system (format 3, see src/libraryFormat.ts). */
export type LibSleeve = SleeveEntry;
export interface LibSystem {
  name: string;
  file: string;
  /** size of the system file (bytes) */
  bytes?: number;
  sizes: LibSize[];
  /** format version 2: abutments seated in the system's connection */
  abutments?: LibAbutment[];
  /** format version 3: guide sleeves */
  sleeves?: LibSleeve[];
}
export interface LibBrand {
  name: string;
  systems: LibSystem[];
  /** format version 3: anchor pins with their sleeves */
  pins?: PinEntry[];
}
export interface ImplantIndex {
  /** library version: goes up with every update of the library */
  library?: number;
  brands: LibBrand[];
}
/** The library as imported into this browser. */
export interface InstalledLibrary {
  library: number;
  bytes: number;
  systems: number;
  /** ISO date of the import */
  date: string;
  /** the file it came from */
  file?: string;
}
/** What a catalogue holds. */
export interface LibrarySummary {
  library: number;
  bytes: number;
  systems: number;
  brands: number;
}
export interface LibMesh {
  pos: Float32Array;
  idx: Uint32Array;
}
/** What an implant remembers of its library model. */
export interface ImplantModel {
  /** "Brand / System / label" */
  id: string;
  /** connection height above the platform (where an abutment sits) */
  top: number;
}

export const modelId = (brand: string, system: string, label: string) => `${brand} / ${system} / ${label}`;
/** An abutment's id: "Range / System / abutment: name". */
export const abutmentId = (brand: string, system: string, name: string) => `${brand} / ${system} / abutment: ${name}`;
/** A sleeve's id: "Range / System / sleeve: name". */
export const sleeveId = (brand: string, system: string, name: string) => `${brand} / ${system} / sleeve: ${name}`;

let index: ImplantIndex | null = null;
let indexLoading: Promise<ImplantIndex> | null = null;

// ---- the imported library (Cache Storage) -------------------------------------------------------
//
// The library is not on the website: people import a library file (.qdplib) from their computer.
// It is kept in this browser (one store per library version), and the catalogue and the meshes
// come from there – instantly, also offline. A library file is a ZIP: index.json (the catalogue,
// with its library version) and one deflated QDPI binary per system (systems/<name>.qdpi).

const STORE_PREFIX = 'qdp-implant-library-v';
/** Where the files of the imported library are kept (keys of the store, never fetched). */
const BASE = './implant-library/';
const INDEX_KEY = BASE + 'index.json';
/** Written last into a store: a store without it is an unfinished import. */
const META_KEY = BASE + '__installed.json';
const hasCaches = () => typeof caches !== 'undefined';
// (the Windows app's page is app://quickdicom/, and the browser's cache storage takes http(s) keys
// only: there they are made under the website's address – names in the store, never fetched)
const abs = (u: string) => new URL(u, location.protocol === 'app:' ? 'https://quickdicom.app/' : location.href).href;

/** The imported library in use (null: none – generic implants only). */
let local: { meta: InstalledLibrary; store: string } | null = null;

export function summarize(ix: ImplantIndex): LibrarySummary {
  let bytes = 0, systems = 0;
  for (const b of ix.brands)
    for (const s of b.systems) {
      bytes += s.bytes ?? 0;
      systems++;
    }
  return { library: ix.library ?? 1, bytes, systems, brands: ix.brands.length };
}

/** The newest complete import in this browser. */
async function findInstalled(): Promise<{ meta: InstalledLibrary; store: string } | null> {
  if (!hasCaches()) return null;
  const names = (await caches.keys()).filter((n) => n.startsWith(STORE_PREFIX));
  names.sort((a, b) => Number(b.slice(STORE_PREFIX.length)) - Number(a.slice(STORE_PREFIX.length)));
  for (const store of names) {
    const r = await caches.match(abs(META_KEY), { cacheName: store });
    if (r) return { meta: (await r.json()) as InstalledLibrary, store };
  }
  return null;
}

export function installedLibrary(): InstalledLibrary | null {
  return local?.meta ?? null;
}

/** A library file, read and checked (not installed yet). */
export interface LibraryFile {
  index: ImplantIndex;
  summary: LibrarySummary;
  files: Map<string, Uint8Array>;
  name: string;
}

/** Read a library file (.qdplib) and check that it is complete. */
export async function readLibraryFile(file: File): Promise<LibraryFile> {
  const buf = await file.arrayBuffer();
  if (!isZip(buf)) throw new Error(`“${file.name}” is not an implant library file.`);
  const entries = await readZip(buf);
  const raw = entries.get('index.json');
  let index: ImplantIndex & { format?: string };
  try {
    index = JSON.parse(new TextDecoder().decode(raw)) as ImplantIndex & { format?: string };
  } catch {
    throw new Error(`“${file.name}” is not an implant library file.`);
  }
  if (!raw || index.format !== LIBRARY_FORMAT || !Array.isArray(index.brands)) throw new Error(`“${file.name}” is not an implant library file.`);
  if ((index as { version?: number }).version !== undefined && (index as { version?: number }).version! > FORMAT_VERSION)
    throw new Error(`“${file.name}” was made by a newer version of Quick DICOM Planning – update the app (reload the page) to import it.`);
  for (const b of index.brands) for (const s of b.systems) if (!entries.has(s.file)) throw new Error(`The library file is incomplete: ${b.name} / ${s.name} is missing.`);
  return { index, summary: summarize(index), files: entries, name: file.name };
}

/**
 * Install a library file in this browser (a new store for its version); the store of any other
 * version goes once the new one is complete. `onProgress`: share done (0..1).
 */
export async function installLibrary(lib: LibraryFile, onProgress: (f: number) => void = () => {}): Promise<InstalledLibrary> {
  if (!hasCaches()) throw new Error('This browser cannot keep the implant library.');
  const store = STORE_PREFIX + lib.summary.library;
  await caches.delete(store); // an unfinished earlier try
  const cache = await caches.open(store);
  const systems = lib.index.brands.flatMap((b) => b.systems);
  for (let i = 0; i < systems.length; i++) {
    const data = lib.files.get(systems[i].file)!;
    await cache.put(abs(BASE + systems[i].file), new Response(data as BlobPart, { headers: { 'Content-Type': 'application/octet-stream' } }));
    onProgress((i + 1) / systems.length);
  }
  await cache.put(abs(INDEX_KEY), new Response(JSON.stringify(lib.index), { headers: { 'Content-Type': 'application/json' } }));
  const meta: InstalledLibrary = { library: lib.summary.library, bytes: lib.summary.bytes, systems: lib.summary.systems, date: new Date().toISOString(), file: lib.name };
  await cache.put(abs(META_KEY), new Response(JSON.stringify(meta), { headers: { 'Content-Type': 'application/json' } }));
  // complete: drop the others
  for (const n of await caches.keys()) if (n.startsWith(STORE_PREFIX) && n !== store) await caches.delete(n);
  // ask the browser to keep it when space runs low
  void navigator.storage?.persist?.().catch(() => false);
  local = { meta, store };
  useIndex(lib.index);
  return meta;
}

/** The library imported into this browser, as its file's contents (to edit it in the library creator). */
export async function installedLibraryFile(): Promise<LibraryFile | null> {
  if (!local || !hasCaches()) return null;
  const cache = await caches.open(local.store);
  const ir = await cache.match(abs(INDEX_KEY));
  if (!ir) return null;
  const ix = (await ir.json()) as ImplantIndex;
  const files = new Map<string, Uint8Array>();
  for (const b of ix.brands)
    for (const s of b.systems) {
      const r = await cache.match(abs(BASE + s.file));
      if (!r) throw new Error(`The imported library is incomplete: ${b.name} / ${s.name} is missing – import its file again.`);
      files.set(s.file, new Uint8Array(await r.arrayBuffer()));
    }
  return { index: ix, summary: summarize(ix), files, name: local.meta.file ?? 'implant library' };
}

/** Remove the imported library from this browser: generic implants only, until one is imported again. */
export async function removeInstalledLibrary() {
  local = null; // first: nothing reads from it any more
  index = null;
  indexLoading = null;
  dropMeshes();
  if (hasCaches()) for (const n of await caches.keys()) if (n.startsWith(STORE_PREFIX)) await caches.delete(n);
  onMeshesLoaded();
}

/** Switch to another catalogue (an import): meshes of the old one are dropped. */
function useIndex(ix: ImplantIndex) {
  index = ix;
  indexLoading = Promise.resolve(ix);
  dropMeshes();
  failed.clear();
  onMeshesLoaded();
}
/** Called when a system's meshes arrive (the app redraws). */
export let onMeshesLoaded: () => void = () => {};
export function setOnMeshesLoaded(f: () => void) {
  onMeshesLoaded = f;
}

/** The catalogue of the imported library (rejects when none is imported). */
export function loadImplantIndex(): Promise<ImplantIndex> {
  indexLoading ??= (async () => {
    const d = await findInstalled().catch(() => null);
    const r = d ? await caches.match(abs(INDEX_KEY), { cacheName: d.store }) : undefined;
    if (!d || !r) throw new Error('No implant library imported');
    local = d;
    return (index = (await r.json()) as ImplantIndex);
  })().catch((e) => {
    indexLoading = null;
    throw e;
  });
  return indexLoading;
}
export function implantIndex(): ImplantIndex | null {
  return index;
}
export function setImplantIndex(ix: ImplantIndex) {
  index = ix;
}

interface Lookup {
  models: Map<string, { brand: LibBrand; system: LibSystem; size: LibSize }>;
  abutments: Map<string, { brand: LibBrand; system: LibSystem; abutment: LibAbutment }>;
  sleeves: Map<string, { brand: LibBrand; system: LibSystem; sleeve: LibSleeve }>;
}
/** A catalogue's entries by id (asked for many times a frame, and a library can hold thousands). */
const lookups = new WeakMap<ImplantIndex, Lookup>();
function lookup(): Lookup | null {
  if (!index) return null;
  let l = lookups.get(index);
  if (!l) {
    l = { models: new Map(), abutments: new Map(), sleeves: new Map() };
    const add = <T>(m: Map<string, T>, id: string, v: T) => void (m.has(id) || m.set(id, v)); // (the first of a name)
    for (const brand of index.brands)
      for (const system of brand.systems) {
        for (const size of system.sizes) add(l.models, modelId(brand.name, system.name, size.label), { brand, system, size });
        for (const abutment of system.abutments ?? []) add(l.abutments, abutmentId(brand.name, system.name, abutment.name), { brand, system, abutment });
        for (const sleeve of system.sleeves ?? []) add(l.sleeves, sleeveId(brand.name, system.name, sleeve.name), { brand, system, sleeve });
      }
    lookups.set(index, l);
  }
  return l;
}

/** Brand, system and abutment of an abutment id (catalogue loaded). */
export const findAbutment = (id: string) => lookup()?.abutments.get(id) ?? null;

/** The library abutments that fit an implant model (its system's, for all its sizes or its own). */
export function abutmentsFor(modelIdOf: string): { id: string; abutment: LibAbutment }[] {
  const f = findModel(modelIdOf);
  if (!f) return [];
  return (f.system.abutments ?? [])
    .filter((a) => !a.sizes || a.sizes.includes(f.size.label))
    .map((abutment) => ({ id: abutmentId(f.brand.name, f.system.name, abutment.name), abutment }));
}

/** Brand, system and sleeve of a sleeve id (catalogue loaded). */
export const findSleeve = (id: string) => lookup()?.sleeves.get(id) ?? null;

/** A pin's id: "Range / pin: name"; its sleeve's: "Range / pin: name / sleeve". */
export const pinId = (brand: string, name: string) => `${brand} / pin: ${name}`;
export const pinSleeveId = (pin: string) => `${pin} / sleeve`;

/** The library's anchor pins. */
export function libraryPins(): { id: string; brand: string; pin: PinEntry }[] {
  return (index?.brands ?? []).flatMap((b) => (b.pins ?? []).map((pin) => ({ id: pinId(b.name, pin.name), brand: b.name, pin })));
}
export const findPin = (id: string) => libraryPins().find((p) => p.id === id) ?? null;

/** Any sleeve by id: a system's, or an anchor pin's (as a sleeve fitting that pin). */
export function anySleeve(id: string): LibSleeve | null {
  const s = findSleeve(id);
  if (s) return s.sleeve;
  const p = libraryPins().find((x) => pinSleeveId(x.id) === id);
  return p ? { name: p.pin.sleeve.name, sizes: null, inner: p.pin.sleeve.inner, outer: p.pin.sleeve.outer, height: p.pin.sleeve.height, offsets: p.pin.sleeve.offsets } : null;
}

/** Every sleeve of the library: the systems' (for implants) and the anchor pins' (calibration pieces). */
export function allLibrarySleeves(): { id: string; label: string; kind: 'implant' | 'pin'; inner: number; outer: number; height: number }[] {
  const out: { id: string; label: string; kind: 'implant' | 'pin'; inner: number; outer: number; height: number }[] = [];
  for (const brand of index?.brands ?? [])
    for (const system of brand.systems)
      for (const v of system.sleeves ?? []) out.push({ id: sleeveId(brand.name, system.name, v.name), label: `${brand.name} ${system.name}: ${v.name}`, kind: 'implant', inner: v.inner, outer: v.outer, height: v.height });
  for (const p of libraryPins()) out.push({ id: pinSleeveId(p.id), label: `${p.brand} pin ${p.pin.name}: ${p.pin.sleeve.name}`, kind: 'pin', inner: p.pin.sleeve.inner, outer: p.pin.sleeve.outer, height: p.pin.sleeve.height });
  return out;
}

/** The library sleeves that fit an implant model (its system's, for all its sizes or its own). */
export function sleevesFor(modelIdOf: string): { id: string; sleeve: LibSleeve }[] {
  const f = findModel(modelIdOf);
  if (!f) return [];
  return (f.system.sleeves ?? [])
    .filter((v) => !v.sizes || v.sizes.includes(f.size.label))
    .map((sleeve) => ({ id: sleeveId(f.brand.name, f.system.name, sleeve.name), sleeve }));
}

/** Brand, system and size of a model id (catalogue loaded). */
export const findModel = (id: string) => lookup()?.models.get(id) ?? null;

// ---- meshes -----------------------------------------------------------------------------------

/** Meshes in use or used lately, unpacked. */
const meshes = new Map<string, { mesh: LibMesh; used: number }>();
/** Loaded systems, by file: their meshes still packed (used last at the end). */
const packed = new Map<string, { bytes: number; unpack: Map<string, () => LibMesh> }>();
/** Memory kept for packed systems and for unpacked meshes: over it, those unused for longest go (and load again when needed). */
const lowMemory = typeof navigator !== 'undefined' && ((navigator as { deviceMemory?: number }).deviceMemory ?? 8) < 8;
const PACKED_BYTES = lowMemory ? 80e6 : 200e6;
const MESH_BYTES = lowMemory ? 60e6 : 150e6;
const packedBytes = () => [...packed.values()].reduce((s, p) => s + p.bytes, 0);
const meshBytes = (m: LibMesh) => m.pos.byteLength + m.idx.byteLength;

function dropMeshes() {
  meshes.clear();
  packed.clear();
  systemLoads.clear();
}

/** Keep a loaded system; older ones go when it is too much. */
function keepSystem(file: string, bytes: number, unpack: Map<string, () => LibMesh>) {
  packed.delete(file);
  packed.set(file, { bytes, unpack });
  for (const f of [...packed.keys()]) {
    if (f === file || packedBytes() <= PACKED_BYTES) break;
    packed.delete(f);
    systemLoads.delete(f);
  }
}

/** A mesh of a loaded system, unpacked now (null: its system is not loaded). */
function unpackMesh(file: string, id: string): LibMesh | null {
  const s = packed.get(file);
  const mesh = s?.unpack.get(id)?.();
  if (!s || !mesh) return null;
  packed.delete(file); // (used last)
  packed.set(file, s);
  meshes.set(id, { mesh, used: performance.now() });
  let total = 0;
  for (const m of meshes.values()) total += meshBytes(m.mesh);
  for (const [k, m] of [...meshes].sort((a, b) => a[1].used - b[1].used)) {
    if (total <= MESH_BYTES || k === id) break;
    meshes.delete(k);
    total -= meshBytes(m.mesh);
  }
  return mesh;
}
const systemLoads = new Map<string, Promise<void>>();
/** Systems whose file could not be loaded, and when (retried after a while). */
const failed = new Map<string, number>();
const RETRY_MS = 15_000;

/**
 * The meshes of a system file (the decompressed binary) by id, each unpacked when asked for, in the
 * platform frame: its implant sizes (model ids) and, from format version 2, its abutments (abutment ids).
 */
export function parseSystem(buf: ArrayBuffer): Map<string, () => LibMesh> {
  const d = openSystem(buf);
  const out = new Map<string, () => LibMesh>();
  const plain = (unpack: () => PlainMesh, zp = 0) => (): LibMesh => {
    const { pos, idx } = unpack();
    for (let i = 2; i < pos.length; i += 3) pos[i] -= zp;
    return { pos: pos as Float32Array, idx: Uint32Array.from(idx) };
  };
  for (const s of d.sizes) out.set(modelId(d.brand, d.system, s.entry.label), plain(s.unpack, s.entry.zp));
  for (const a of d.abutments) out.set(abutmentId(d.brand, d.system, a.entry.name), plain(a.unpack));
  // sleeves with a shape (in their own frame: axis z, bottom at z = 0)
  for (const v of d.sleeves) if (v.unpack) out.set(sleeveId(d.brand, d.system, v.entry.name), plain(v.unpack));
  return out;
}

async function inflate(data: ArrayBuffer): Promise<ArrayBuffer> {
  const out = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Response(out).arrayBuffer();
}

/** Load the meshes of a system from the imported library (once). */
export function loadSystem(system: LibSystem): Promise<void> {
  let p = systemLoads.get(system.file);
  if (!p) {
    p = (async () => {
      // (match with cacheName only looks: it never creates a store that was just removed)
      const r = local ? await caches.match(abs(BASE + system.file), { cacheName: local.store }) : undefined;
      if (!r) throw new Error(`Implant library file missing (${system.file})`);
      return inflate(await r.arrayBuffer());
    })()
      .then((buf) => {
        if (systemLoads.get(system.file) !== p) return; // another library was imported meanwhile
        keepSystem(system.file, buf.byteLength, parseSystem(buf));
        onMeshesLoaded();
      })
      .catch((e) => {
        systemLoads.delete(system.file);
        failed.set(system.file, performance.now());
        onMeshesLoaded(); // drawn as a generic shape meanwhile
        throw e;
      });
    failed.delete(system.file);
    systemLoads.set(system.file, p);
  }
  return p;
}

/** The mesh of a model or abutment if loaded; otherwise starts loading it (and returns null for now). */
export function meshOf(id: string): LibMesh | null {
  const m = meshes.get(id);
  if (m) {
    m.used = performance.now();
    return m.mesh;
  }
  const f = findModel(id) ?? findAbutment(id) ?? findSleeve(id);
  const now = f && unpackMesh(f.system.file, id);
  if (now) return now;
  if (f && performance.now() - (failed.get(f.system.file) ?? -Infinity) > RETRY_MS) void loadSystem(f.system).catch(() => {});
  return null;
}

/**
 * How a library model is drawn: its mesh, nothing yet ('pending' – the mesh is on its way, a
 * fraction of a second), or a generic shape ('none': not in the catalogue, or its file could not
 * be loaded).
 */
export function libraryShape(id: string): 'mesh' | 'pending' | 'none' {
  if (meshOf(id)) return 'mesh';
  const f = findModel(id) ?? findAbutment(id) ?? findSleeve(id);
  if (!f) return 'none';
  return performance.now() - (failed.get(f.system.file) ?? -Infinity) > RETRY_MS ? 'pending' : 'none';
}

/** Load these systems in the background, as far as they fit in memory (switching between them is then instant). */
export function preloadSystems(systems: LibSystem[]) {
  void (async () => {
    for (const s of systems) {
      if (packedBytes() > PACKED_BYTES * 0.6) return;
      await loadSystem(s).catch(() => {});
    }
  })();
}

/** A mesh's frame in the world: origin and the images of its x, y and z axes. */
export interface MeshFrame {
  o: Vec3;
  e1: Vec3;
  e2: Vec3;
  e3: Vec3;
}
/** An implant mesh's own frame: platform at `platform`, apex along `axis`, its turn around the axis arbitrary. */
export function implantFrame(platform: Vec3, axis: Vec3): MeshFrame {
  const e3 = scale(axis, -1);
  const e1 = normalize(perpendicular(e3));
  const e2 = cross(e3, e1);
  return { o: platform, e1, e2, e3 };
}

/** The abutment's head leans: turning the abutment around the implant changes where it points. */
export const abutmentLeans = (a: LibAbutment) => Math.hypot(a.axis.d[0], a.axis.d[1]) > 0.02;

/** World vertices of a library mesh in a given frame (cached per owner and frame) – implants and abutments. */
const frameCache = new WeakMap<object, { key: string; m: LibMesh; pos: Float32Array }>();
export function meshWorld(owner: object, m: LibMesh, f: MeshFrame): Float32Array {
  const key = [f.o, f.e1, f.e2, f.e3].map((v) => v.join(',')).join('|');
  const c = frameCache.get(owner);
  if (c && c.key === key && c.m === m) return c.pos;
  const p = m.pos;
  const out = new Float32Array(p.length);
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i], y = p[i + 1], z = p[i + 2];
    for (let k = 0; k < 3; k++) out[i + k] = f.o[k] + f.e1[k] * x + f.e2[k] * y + f.e3[k] * z;
  }
  frameCache.set(owner, { key, m, pos: out });
  return out;
}

/** Largest distance of a mesh's vertices from its z axis (mm). */
const radii = new WeakMap<LibMesh, number>();
export function meshRadius(m: LibMesh): number {
  let r = radii.get(m);
  if (r === undefined) {
    r = 0;
    for (let i = 0; i < m.pos.length; i += 3) r = Math.max(r, m.pos[i] * m.pos[i] + m.pos[i + 1] * m.pos[i + 1]);
    radii.set(m, (r = Math.sqrt(r)));
  }
  return r;
}

// ---- sizes -----------------------------------------------------------------------------------

/**
 * The size of a system nearest to a nominal diameter and length (as the model's name gives them).
 * `change`: the dimension being chosen, `from`: the current size. Changing the length keeps the
 * diameter and platform line (NC / RC …) when the system has that length for them; changing the
 * diameter keeps the length when it can.
 */
export function nearestSize(system: LibSystem, d: number, L: number, change: 'd' | 'L' | null = null, from?: LibSize): LibSize {
  let pool = system.sizes;
  if (change === 'L') {
    const same = pool.filter((s) => s.d === (from?.d ?? d) && (!from || s.prefix === from.prefix));
    if (same.length) pool = same;
  } else if (change === 'd') {
    const same = pool.filter((s) => s.L === (from?.L ?? L));
    if (same.length) pool = same;
  }
  const [wd, wl] = change === 'd' ? [1, 0.05] : change === 'L' ? [0.05, 1] : [3, 1];
  let best = pool[0];
  let bs = Infinity;
  for (const s of pool) {
    const sc = Math.abs(s.d - d) * wd + Math.abs(s.L - L) * wl;
    if (sc < bs) [bs, best] = [sc, s];
  }
  return best;
}

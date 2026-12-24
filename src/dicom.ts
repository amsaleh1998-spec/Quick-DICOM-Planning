import * as dicomParser from 'dicom-parser';
import type { DataSet } from 'dicom-parser';
import { dicomText } from './dicomText';
import { CODEC_NAMES, CodecKind, FrameMeta, TRANSFER_SYNTAX_CODECS, decodeFrame } from './codecs';
import { DecodePool } from './decodePool';
import { Vec3, cross, dot, normalize } from './math';
import { Volume, VolumeInfo } from './volume';
import { extractMeta } from './dicomMeta';

const UNCOMPRESSED = new Set([
  '1.2.840.10008.1.2', // implicit VR little endian
  '1.2.840.10008.1.2.1', // explicit VR little endian
  '1.2.840.10008.1.2.2', // explicit VR big endian (retired)
]);

let MAX_VOXELS = 260_000_000;

/** Larger series are downsampled on load (lower on phones to fit their memory). */
export function setMaxVoxels(n: number) {
  MAX_VOXELS = n;
}

/**
 * Files read again while a volume is built: a compressed multi-frame file is parsed once for all its
 * frames (the last few files are kept), an uncompressed frame is read from the file as just its bytes.
 */
class FileCache {
  private kept = new Map<File, Promise<{ ds: DataSet; pixelEl: dicomParser.Element }>>();

  parsed(file: File) {
    let p = this.kept.get(file);
    if (!p) {
      p = file.arrayBuffer().then((buf) => {
        const parsed = parseAny(new Uint8Array(buf));
        const pixelEl = parsed?.ds.elements.x7fe00010;
        if (!parsed || !pixelEl) throw new Error(`"${file.name}" could not be read again (changed or moved?)`);
        return { ds: parsed.ds, pixelEl };
      });
      this.kept.set(file, p);
      while (this.kept.size > 4) this.kept.delete(this.kept.keys().next().value!);
    }
    return p;
  }
}

interface Slice {
  seriesUid: string;
  position: Vec3 | null;
  instance: number;
  rows: number;
  cols: number;
  /**
   * The frame's values, read from its file when needed – nothing of the file is kept meanwhile, so
   * reading a folder holds no more than a few files at a time (compressed frames: the worker pool).
   */
  decode: (pool: DecodePool | null, files: FileCache) => Promise<Float32Array>;
  /** compression of the frame, if any */
  codec: CodecKind | null;
  rowDir: Vec3;
  colDir: Vec3;
  pixelSpacing: [number, number]; // [between rows (y), between columns (x)]
  sliceThickness: number;
  spacingBetween: number;
  info: VolumeInfo;
  /** the file it came from */
  file: File;
}

/** A patient found in the files – when a folder mixes several, the user chooses one. */
export interface PatientGroup {
  name?: string;
  id?: string;
  birthDate?: string;
  sex?: string;
  studyDate?: string;
  /** its volumes (largest first) */
  series: { description: string; slices: number; rows: number; cols: number }[];
  /** every file with images of this patient */
  files: File[];
  /** a small greyscale picture of the middle slice of its largest volume */
  preview: () => Promise<{ width: number; height: number; data: Uint8ClampedArray } | null>;
}

/** A volume among several from different days (the largest of its day). */
export interface StudyGroup {
  studyDate: string;
  description: string;
  slices: number;
}

export interface LoadOptions {
  /** Called when the files hold scans of more than one patient: the index to open, or null to cancel. */
  choosePatient?: (patients: PatientGroup[]) => Promise<number | null>;
  /** Called when the files hold volumes from more than one day (without it the largest one is taken): the index to open, or null to cancel. */
  chooseStudy?: (studies: StudyGroup[]) => Promise<number | null>;
}

/** Thrown when the user cancels the choice of patient. */
export class LoadCancelled extends Error {
  constructor() {
    super('Nothing opened.');
    this.name = 'AbortError';
  }
}

/** Patients are told apart by ID, name and birth date (whatever the files carry). */
const patientKey = (s: Slice) => [s.info.patientId ?? '', (s.info.patientName ?? '').trim().toUpperCase(), s.info.birthDate ?? ''].join('|');

async function slicePreview(series: Slice[]): Promise<{ width: number; height: number; data: Uint8ClampedArray } | null> {
  try {
    const ordered = series.every((s) => s.position) ? [...series].sort((a, b) => a.position![2] - b.position![2]) : [...series].sort((a, b) => a.instance - b.instance);
    const s = ordered[Math.floor(ordered.length / 2)];
    const px = await s.decode(null, new FileCache());
    // window from the 2nd to the 99.5th percentile
    const sample: number[] = [];
    for (let i = 0; i < px.length; i += Math.max(1, Math.floor(px.length / 4000))) sample.push(px[i]);
    sample.sort((a, b) => a - b);
    const lo = sample[Math.floor(sample.length * 0.02)], hi = sample[Math.floor(sample.length * 0.995)];
    const k = Math.min(1, 128 / Math.max(s.rows, s.cols));
    const width = Math.max(1, Math.round(s.cols * k)), height = Math.max(1, Math.round(s.rows * k));
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const v = px[Math.min(s.rows - 1, Math.floor(y / k)) * s.cols + Math.min(s.cols - 1, Math.floor(x / k))];
        const g = hi > lo ? ((v - lo) / (hi - lo)) * 255 : 0;
        const o = (y * width + x) * 4;
        data[o] = data[o + 1] = data[o + 2] = g;
        data[o + 3] = 255;
      }
    return { width, height, data };
  } catch {
    return null;
  }
}

/** Free text (names, descriptions): in the file's character set (Russian, Arabic, Chinese …). */
function text(ds: DataSet, tag: string): string | undefined {
  try {
    return dicomText(ds, tag);
  } catch {
    return str(ds, tag);
  }
}

function str(ds: DataSet, tag: string): string | undefined {
  try {
    return ds.string(tag)?.trim();
  } catch {
    return undefined;
  }
}

function floats(ds: DataSet | undefined, tag: string): number[] | undefined {
  if (!ds) return undefined;
  const s = str(ds, tag);
  if (!s) return undefined;
  const v = s.split('\\').map(Number);
  return v.every((x) => Number.isFinite(x)) ? v : undefined;
}

function firstItem(ds: DataSet | undefined, tag: string): DataSet | undefined {
  return ds?.elements[tag]?.items?.[0]?.dataSet;
}

/** Find a tag either at top level or inside the (shared) functional group sequences. */
function lookupFloats(ds: DataSet, tag: string, groupSeqs: string[]): number[] | undefined {
  const direct = floats(ds, tag);
  if (direct) return direct;
  const shared = firstItem(ds, 'x52009229');
  for (const g of groupSeqs) {
    const v = floats(firstItem(shared, g), tag);
    if (v) return v;
  }
  const perFrame = firstItem(ds, 'x52009230');
  for (const g of groupSeqs) {
    const v = floats(firstItem(perFrame, g), tag);
    if (v) return v;
  }
  return undefined;
}

const IMPLICIT_LE = '1.2.840.10008.1.2';
const EXPLICIT_LE = '1.2.840.10008.1.2.1';
const EXPLICIT_BE = '1.2.840.10008.1.2.2';
const VRS = new Set(
  'AE AS AT CS DA DS DT FD FL IS LO LT OB OD OF OL OV OW PN SH SL SQ SS ST SV TM UC UI UL UN UR US UT UV'.split(' '),
);

/** Files that are certainly not DICOM (macOS metadata, thumbnails …) – skipped without parsing. */
export function isIgnorableFile(name: string): boolean {
  const base = name.split('/').pop() ?? name;
  return base.startsWith('._') || base === '.DS_Store' || base === 'Thumbs.db' || /\.(jpe?g|png|gif|bmp|txt|xml|html?|pdf|exe|dll|ini|inf|db|js|css|json|zip|qdp)$/i.test(base);
}

const hasPart10Prefix = (b: Uint8Array) => b.length > 132 && b[128] === 0x44 && b[129] === 0x49 && b[130] === 0x43 && b[131] === 0x4d; // "DICM"

/**
 * Guess the encoding of a "raw" DICOM file (no 128-byte preamble / DICM marker,
 * as written by many scanners, often without a file extension). A DICOM data
 * set starts with a small, even group number (0000–0028); explicit-VR files
 * carry a two-letter VR code in bytes 4–5.
 */
function sniffRawSyntax(b: Uint8Array): string | null {
  if (b.length < 16) return null;
  const groupLE = b[0] | (b[1] << 8);
  const groupBE = (b[0] << 8) | b[1];
  const plausible = (g: number) => g <= 0x0028 && g % 2 === 0;
  const vr = String.fromCharCode(b[4], b[5]);
  if (VRS.has(vr)) {
    if (plausible(groupLE)) return EXPLICIT_LE;
    if (plausible(groupBE)) return EXPLICIT_BE;
  }
  return plausible(groupLE) ? IMPLICIT_LE : null;
}

/** Parse a DICOM file with or without the Part 10 header; returns data set + transfer syntax. */
function parseAny(bytes: Uint8Array): { ds: DataSet; ts: string } | null {
  if (hasPart10Prefix(bytes)) {
    try {
      const ds = dicomParser.parseDicom(bytes);
      return { ds, ts: str(ds, 'x00020010') ?? IMPLICIT_LE };
    } catch {
      // fall through: try the data set after the header as a raw stream
    }
  }
  const sniffed = sniffRawSyntax(bytes);
  if (!sniffed) return null;
  // try the sniffed syntax first, then the other little-endian flavour
  const order = sniffed === IMPLICIT_LE ? [IMPLICIT_LE, EXPLICIT_LE] : [sniffed, IMPLICIT_LE];
  for (const ts of order) {
    try {
      const ds = dicomParser.parseDicom(bytes, { TransferSyntaxUID: ts });
      if (ds.elements.x7fe00010 || ds.elements.x00280010) return { ds, ts };
    } catch {
      /* try next */
    }
  }
  return null;
}

/** Values of an uncompressed frame: a typed-array conversion (one call), byte by byte only for big endian. */
function rawToValues(buf: ArrayBuffer, n: number, bits: number, signed: boolean, bigEndian: boolean): Float32Array {
  const res = new Float32Array(n);
  const size = bits / 8;
  const m = Math.min(n, Math.floor(buf.byteLength / size));
  if (!bigEndian && LITTLE_ENDIAN_HOST) {
    if (bits === 8) res.set(signed ? new Int8Array(buf, 0, m) : new Uint8Array(buf, 0, m));
    else if (bits === 16) res.set(signed ? new Int16Array(buf, 0, m) : new Uint16Array(buf, 0, m));
    else if (bits === 32) res.set(signed ? new Int32Array(buf, 0, m) : new Uint32Array(buf, 0, m));
    else throw new Error(`Unsupported BitsAllocated=${bits}`);
    return res;
  }
  const dv = new DataView(buf);
  const le = !bigEndian;
  if (bits === 8) for (let i = 0; i < m; i++) res[i] = signed ? dv.getInt8(i) : dv.getUint8(i);
  else if (bits === 16) for (let i = 0; i < m; i++) res[i] = signed ? dv.getInt16(i * 2, le) : dv.getUint16(i * 2, le);
  else if (bits === 32) for (let i = 0; i < m; i++) res[i] = signed ? dv.getInt32(i * 4, le) : dv.getUint32(i * 4, le);
  else throw new Error(`Unsupported BitsAllocated=${bits}`);
  return res;
}
const LITTLE_ENDIAN_HOST = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

/**
 * The image frames of a file, without their pixels: where they are (read when the volume is built)
 * – the file's bytes are not kept.
 */
function parseFile(file: File, buffer: ArrayBuffer): Slice[] {
  const name = file.name;
  const bytes = new Uint8Array(buffer);
  const parsed = parseAny(bytes);
  if (!parsed) return [];
  const { ds } = parsed;
  const pixelEl = ds.elements.x7fe00010;
  if (!pixelEl) return [];
  const ts = parsed.ts;
  const codec: CodecKind | null = TRANSFER_SYNTAX_CODECS[ts] ?? null;
  if (!codec && (!UNCOMPRESSED.has(ts) || pixelEl.encapsulatedPixelData)) {
    throw new Error(
      `"${name}" uses a compression that is not supported yet (transfer syntax ${ts}). Supported: uncompressed, ${Object.values(CODEC_NAMES)
        .filter((v, i, a) => a.indexOf(v) === i)
        .join(', ')}. Convert e.g. with "gdcmconv --raw".`,
    );
  }
  const rows = ds.uint16('x00280010') ?? 0;
  const cols = ds.uint16('x00280011') ?? 0;
  if (!rows || !cols) return [];
  const bits = ds.uint16('x00280100') ?? 16;
  const bitsStored = ds.uint16('x00280101') ?? bits;
  const signed = (ds.uint16('x00280103') ?? 0) === 1;
  const spp = ds.uint16('x00280002') ?? 1;
  if (spp !== 1) return []; // colour images (e.g. screenshots) are skipped
  const frames = parseInt(str(ds, 'x00280008') ?? '1', 10) || 1;
  const photometric = str(ds, 'x00280004') ?? 'MONOCHROME2';
  const invert = photometric === 'MONOCHROME1';

  const rescale = lookupFloats(ds, 'x00281053', ['x00289145']);
  const intercept = lookupFloats(ds, 'x00281052', ['x00289145']);
  const slope = rescale?.[0] ?? 1;
  const inter = intercept?.[0] ?? 0;
  const spacing = lookupFloats(ds, 'x00280030', ['x00289110']) ?? [1, 1];
  const thickness = lookupFloats(ds, 'x00180050', ['x00289110'])?.[0] ?? 0;
  const between = lookupFloats(ds, 'x00180088', ['x00289110'])?.[0] ?? 0;
  const orient = lookupFloats(ds, 'x00200037', ['x00209116']) ?? [1, 0, 0, 0, 1, 0];
  const rowDir = normalize([orient[0], orient[1], orient[2]]);
  const colDir = normalize([orient[3], orient[4], orient[5]]);
  const wc = floats(ds, 'x00281050')?.[0];
  const ww = floats(ds, 'x00281051')?.[0];

  const info: VolumeInfo = {
    source: name,
    patientName: text(ds, 'x00100010'),
    patientId: text(ds, 'x00100020'),
    birthDate: str(ds, 'x00100030'),
    sex: str(ds, 'x00100040'),
    seriesDescription: text(ds, 'x0008103e'),
    studyDate: str(ds, 'x00080020'),
    modality: str(ds, 'x00080060'),
    institution: text(ds, 'x00080080'),
    manufacturer: text(ds, 'x00080070'),
    model: text(ds, 'x00081090'),
    defaultWindow: wc !== undefined && ww !== undefined && ww > 1 ? { center: wc, width: ww } : undefined,
  };

  const seriesUid = (str(ds, 'x0020000e') ?? 'unknown') + (frames > 1 ? `#${name}` : '');
  const instance = parseInt(str(ds, 'x00200013') ?? '0', 10) || 0;
  const bigEndian = ts === '1.2.840.10008.1.2.2';
  const frameBytes = rows * cols * (bits / 8);
  const perFrameSeq = ds.elements.x52009230?.items;
  const topPos = floats(ds, 'x00200032');

  const out: Slice[] = [];
  for (let f = 0; f < frames; f++) {
    let position: Vec3 | null = null;
    const pf = perFrameSeq?.[f]?.dataSet;
    const pfPos = floats(firstItem(pf, 'x00209113'), 'x00200032');
    if (pfPos) position = [pfPos[0], pfPos[1], pfPos[2]];
    else if (topPos && frames === 1) position = [topPos[0], topPos[1], topPos[2]];
    // where the frame's bytes are in the file (uncompressed)
    const offset = pixelEl.dataOffset + f * frameBytes;
    const length = Math.max(0, Math.min(frameBytes, bytes.byteLength - pixelEl.dataOffset - f * frameBytes));
    const rescale = (res: Float32Array) => {
      if (slope === 1 && inter === 0 && !invert) return res;
      for (let i = 0; i < res.length; i++) {
        const v = res[i] * slope + inter;
        res[i] = invert ? -v : v;
      }
      return res;
    };
    const meta: FrameMeta = { rows, cols, bitsAllocated: bits, bitsStored, signed };
    const decodeCompressed = async (pool: DecodePool | null, files: FileCache) => {
      const { ds: fds, pixelEl: el } = await files.parsed(file);
      // a copy: the worker takes ownership of the bytes
      const frame = encapsulatedFrame(fds, el, f, frames, codec!).slice();
      const stored = pool ? await pool.decode(codec!, frame, meta) : await decodeFrame(codec!, frame, meta);
      return rescale(stored);
    };
    const decode = async () => rescale(rawToValues(await file.slice(offset, offset + length).arrayBuffer(), rows * cols, bits, signed, bigEndian));
    out.push({
      seriesUid,
      position,
      instance: frames > 1 ? f : instance,
      rows,
      cols,
      decode: codec ? decodeCompressed : decode,
      codec,
      rowDir,
      colDir,
      pixelSpacing: [spacing[0], spacing[1] ?? spacing[0]],
      sliceThickness: thickness,
      spacingBetween: between,
      info,
      file,
    });
  }
  return out;
}

/** Bytes of one frame of encapsulated (compressed) pixel data. */
function encapsulatedFrame(ds: DataSet, el: dicomParser.Element, f: number, frames: number, codec: CodecKind): Uint8Array {
  const frags = el.fragments ?? [];
  if (frames === 1) return dicomParser.readEncapsulatedPixelDataFromFragments(ds, el, 0, frags.length);
  if ((el.basicOffsetTable?.length ?? 0) === frames) return dicomParser.readEncapsulatedImageFrame(ds, el, f);
  if (frags.length === frames) return dicomParser.readEncapsulatedPixelDataFromFragments(ds, el, f, 1);
  if (codec.startsWith('jpeg')) return dicomParser.readEncapsulatedImageFrame(ds, el, f, dicomParser.createJPEGBasicOffsetTable(ds, el));
  throw new Error('Cannot locate the frames of this multi-frame compressed image (no offset table).');
}

export interface LoadProgress {
  (stage: string, fraction: number): void;
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

/** Map a direction to its dominant patient axis: returns [axis index, sign]. */
function dominantAxis(v: Vec3): [number, number] {
  const a = [Math.abs(v[0]), Math.abs(v[1]), Math.abs(v[2])];
  const i = a[0] >= a[1] && a[0] >= a[2] ? 0 : a[1] >= a[2] ? 1 : 2;
  return [i, Math.sign(v[i]) || 1];
}

/** How many files are read at the same time. */
const READ_AT_ONCE = 8;

/** Run `fn` for every index, `n` at a time (in any order). */
async function eachAtOnce(count: number, n: number, fn: (i: number) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, count) }, async () => {
      while (next < count) await fn(next++);
    }),
  );
}

export async function loadDicomFiles(files: File[], progress: LoadProgress, opts: LoadOptions = {}): Promise<Volume> {
  // 1. the headers: several files read at once, each dropped as soon as it is parsed (only where the
  // frames are is kept) – the pixels are read in step 2, for the series that is opened
  const perFile: Slice[][] = new Array(files.length);
  let compressedError: Error | null = null;
  let ignored = 0;
  let read = 0;
  await eachAtOnce(files.length, READ_AT_ONCE, async (i) => {
    const f = files[i];
    // Any file name is accepted (many scanners write DICOM files without an extension).
    if (f.size < 64 || isIgnorableFile(f.webkitRelativePath || f.name)) {
      ignored++;
    } else {
      try {
        const got = parseFile(f, await f.arrayBuffer());
        if (!got.length) ignored++;
        perFile[i] = got;
      } catch (e) {
        compressedError = e as Error;
      }
    }
    if (++read % 20 === 0) {
      progress('Reading files', read / files.length);
      await tick();
    }
  });
  // (in the files' order, whatever order they were read in: the same series is chosen every time)
  const slices = perFile.flat().filter(Boolean);
  if (!slices.length) {
    throw compressedError ?? new Error(`No DICOM images found in the selected files (${files.length} checked).`);
  }

  // Pick the series with the most slices of the most common size.
  const groups = new Map<string, Slice[]>();
  for (const s of slices) {
    const key = `${s.seriesUid}|${s.rows}x${s.cols}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(s);
  }
  let candidates = [...groups.values()];
  // several patients in the files (a mixed-up folder): the user chooses whose scan to open
  const byPatient = new Map<string, Slice[][]>();
  for (const g of candidates.filter((g) => g.length >= 2)) {
    const k = patientKey(g[0]);
    if (!byPatient.has(k)) byPatient.set(k, []);
    byPatient.get(k)!.push(g);
  }
  if (byPatient.size > 1 && opts.choosePatient) {
    const keys = [...byPatient.keys()];
    const list: PatientGroup[] = keys.map((k) => {
      const vols = byPatient.get(k)!.sort((a, b) => b.length - a.length);
      const i0 = vols[0][0].info;
      const own = new Set<File>();
      for (const s of slices) if (s.file && patientKey(s) === k) own.add(s.file);
      return {
        name: i0.patientName,
        id: i0.patientId,
        birthDate: i0.birthDate,
        sex: i0.sex,
        studyDate: i0.studyDate,
        series: vols.map((v) => ({ description: v[0].info.seriesDescription ?? '', slices: v.length, rows: v[0].rows, cols: v[0].cols })),
        files: [...own],
        preview: () => slicePreview(vols[0]),
      };
    });
    progress('Reading files', 1);
    const pick = await opts.choosePatient(list);
    if (pick === null) throw new LoadCancelled();
    candidates = byPatient.get(keys[pick])!;
  }
  let series = candidates.sort((a, b) => b.length - a.length)[0];
  if (opts.chooseStudy) {
    // the largest volume of each day (scouts and single images aside), from the first day to the last
    const days = new Map<string, Slice[]>();
    for (const g of candidates) {
      const d = g[0].info.studyDate ?? '';
      if (g.length >= Math.max(2, series.length * 0.2) && !days.has(d)) days.set(d, g);
    }
    if (days.size > 1) {
      const keys = [...days.keys()].sort();
      progress('Reading files', 1);
      const pick = await opts.chooseStudy(keys.map((d) => ({ studyDate: d, description: days.get(d)![0].info.seriesDescription ?? '', slices: days.get(d)!.length })));
      if (pick === null) throw new LoadCancelled();
      series = days.get(keys[pick])!;
    }
  }
  if (series.length < 2) throw new Error('Need a volume (at least 2 slices); found only single images.');

  const ref = series[0];
  const normal = normalize(cross(ref.rowDir, ref.colDir));
  const hasPos = series.every((s) => s.position);
  if (hasPos) series.sort((a, b) => dot(a.position!, normal) - dot(b.position!, normal));
  else series.sort((a, b) => a.instance - b.instance);

  // Slice spacing from positions (median), falling back to header values.
  let dz = 0;
  if (hasPos) {
    const diffs: number[] = [];
    for (let i = 1; i < series.length; i++) diffs.push(dot(series[i].position!, normal) - dot(series[i - 1].position!, normal));
    diffs.sort((a, b) => a - b);
    dz = diffs[diffs.length >> 1];
    // Drop exact duplicates (same position twice).
    if (diffs.some((d) => Math.abs(d) < 1e-4)) {
      const uniq: Slice[] = [];
      for (const s of series) {
        if (!uniq.length || Math.abs(dot(s.position!, normal) - dot(uniq[uniq.length - 1].position!, normal)) > 1e-4) uniq.push(s);
      }
      series = uniq;
    }
  }
  if (!(dz > 1e-4)) dz = ref.spacingBetween || ref.sliceThickness || 1;

  const cols = ref.cols;
  const rows = ref.rows;
  let ni = cols;
  let nj = rows;
  let nk = series.length;
  let step = 1;
  while ((ni / step) * (nj / step) * (nk / step) > MAX_VOXELS) step++;
  ni = Math.floor(cols / step);
  nj = Math.floor(rows / step);
  nk = Math.floor(series.length / step);

  // Index axes: i along rows (rowDir), j along columns (colDir), k along the normal.
  // Reorder so that the stored volume is axis-aligned with LPS patient axes.
  const dirs: Vec3[] = [ref.rowDir, ref.colDir, normal];
  const map = dirs.map(dominantAxis); // index axis -> [patient axis, sign]
  const used = new Set(map.map((m) => m[0]));
  if (used.size !== 3) {
    // Degenerate/oblique; keep native index order.
    map[0] = [0, 1];
    map[1] = [1, 1];
    map[2] = [2, 1];
  }
  const nativeDims = [ni, nj, nk];
  const nativeSpacing = [ref.pixelSpacing[1] * step, ref.pixelSpacing[0] * step, dz * step];
  const dims: [number, number, number] = [0, 0, 0];
  const spacing: Vec3 = [1, 1, 1];
  for (let a = 0; a < 3; a++) {
    dims[map[a][0]] = nativeDims[a];
    spacing[map[a][0]] = nativeSpacing[a];
  }
  const strides = [1, dims[0], dims[0] * dims[1]];
  // For native index (i,j,k): out = base + i*si + j*sj + k*sk
  let base = 0;
  const st = [0, 0, 0];
  for (let a = 0; a < 3; a++) {
    const [ax, sign] = map[a];
    st[a] = sign * strides[ax];
    if (sign < 0) base += (dims[ax] - 1) * strides[ax];
  }

  const data = new Int16Array(dims[0] * dims[1] * dims[2]);
  let clipped = false;
  const place = (k: number, px: Float32Array) => {
    const kOff = base + k * st[2];
    for (let j = 0; j < nj; j++) {
      const jOff = kOff + j * st[1];
      for (let i = 0; i < ni; i++) {
        let v: number;
        if (step === 1) v = px[j * cols + i];
        else {
          // box-average in-plane when downsampling
          let acc = 0;
          for (let b = 0; b < step; b++) for (let a = 0; a < step; a++) acc += px[(j * step + b) * cols + i * step + a];
          v = acc / (step * step);
        }
        v = Math.round(v);
        if (v > 32767) {
          v = 32767;
          clipped = true;
        } else if (v < -32768) {
          v = -32768;
          clipped = true;
        }
        data[jOff + i * st[0]] = v;
      }
    }
  };
  // 2. the pixels of the chosen series, read from the files again: uncompressed frames as just their
  // bytes (converted in one typed-array call), compressed ones decoded in parallel workers
  const compressed = series.find((s) => s.codec)?.codec ?? null;
  const fileCache = new FileCache();
  if (!compressed) {
    let done = 0;
    await eachAtOnce(nk, READ_AT_ONCE, async (k) => {
      place(k, await series[k * step].decode(null, fileCache));
      if (++done % 8 === 0) {
        progress('Building volume', done / nk);
        await tick();
      }
    });
  } else {
    // compressed: decode in parallel workers, a few frames in flight per worker
    const pool = new DecodePool();
    const label = `Decompressing ${CODEC_NAMES[compressed]}`;
    try {
      let done = 0;
      await eachAtOnce(nk, pool.size * 2, async (k) => {
        place(k, await series[k * step].decode(pool, fileCache));
        if (++done % 4 === 0) progress(label, done / nk);
      });
    } finally {
      pool.dispose();
    }
  }
  if (clipped) console.warn('Some voxel values were clipped to the 16-bit range.');
  // the series' first file once more, for its DICOM tags (the tags viewer)
  let meta: VolumeInfo['meta'];
  try {
    const first = parseAny(new Uint8Array(await series[0].file.arrayBuffer()));
    if (first) meta = extractMeta(first.ds);
  } catch (e) {
    console.warn('Could not read DICOM metadata', e);
  }
  // world (mm) -> DICOM patient coordinates. Native voxel (i,j,k) sits at
  // P0 + i·ns0·rowDir + j·ns1·colDir + k·ns2·normal; the stored index on patient axis map[a][0]
  // is native[a] (sign +) or dims-1-native[a] (sign -), and world = stored index × spacing.
  let patientAffine: number[] | undefined;
  if (hasPos) {
    // in-plane box averaging moves the voxel centre by (step-1)/2 source pixels
    const half = (step - 1) / 2;
    const P0: Vec3 = [0, 1, 2].map(
      (c) => series[0].position![c] + half * (ref.pixelSpacing[1] * ref.rowDir[c] + ref.pixelSpacing[0] * ref.colDir[c]),
    ) as Vec3;
    const R = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    const t: Vec3 = [P0[0], P0[1], P0[2]];
    for (let a = 0; a < 3; a++) {
      const [ax, sign] = map[a];
      for (let c = 0; c < 3; c++) {
        R[c * 3 + ax] = sign * dirs[a][c];
        if (sign < 0) t[c] += (dims[ax] - 1) * spacing[ax] * dirs[a][c];
      }
    }
    patientAffine = [R[0], R[1], R[2], t[0], R[3], R[4], R[5], t[1], R[6], R[7], R[8], t[2]];
  }
  const info = {
    ...ref.info,
    meta,
    patientAffine,
    source: `${series.length} slices${step > 1 ? ` (downsampled ×${step})` : ''}${ignored ? ` · ${ignored} other file${ignored > 1 ? 's' : ''} ignored` : ''}`,
  };
  return new Volume(dims, spacing, data, info);
}

/** Recursively collect files from a drag & drop DataTransfer (supports folders). */
export async function filesFromDataTransfer(dt: DataTransfer): Promise<File[]> {
  const entries: FileSystemEntry[] = [];
  for (const item of Array.from(dt.items)) {
    const e = item.webkitGetAsEntry?.();
    if (e) entries.push(e);
  }
  if (!entries.length) return Array.from(dt.files);
  const out: File[] = [];
  const walk = async (entry: FileSystemEntry): Promise<void> => {
    if (entry.isFile) {
      const f = await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej));
      out.push(f);
    } else if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
        if (!batch.length) break;
        for (const c of batch) await walk(c);
      }
    }
  };
  for (const e of entries) await walk(e);
  return out;
}

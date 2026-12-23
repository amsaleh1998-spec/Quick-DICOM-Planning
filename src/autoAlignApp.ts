// The automatic alignment inside the app: the CBCT surface of each jaw (the segmented teeth, else the
// segmented jaw, else the grey values around the bite), the search in the worker, the fine-tuning on
// the CBCT's own edges, and the names of the teeth that match.

import type { App } from './app';
import type { Vec3 } from './math';
import { Affine, apply } from './affine';
import { vertexNormals } from './meshio';
import { KdTree, thinPoints } from './register';
import { Scan, originalTransform, scanNormals } from './scans';
import { fillCavities, isoSurface, smoothMesh } from './stl';
import type { Segment } from './segment';
import { AutoAlignInput, AutoAlignResult, Jaw, JawFit, JawSurface, isSure, onSurface } from './autoAlign';
import { biteGrid, bitePlane, crownsInCbct, refineOnEdges } from './alignTargets';

export interface CbctSurface {
  /** the segment it is made of; null: the grey values around the bite */
  segment: Segment | null;
  label: string;
  pos: Float32Array;
  nrm: Float32Array;
  idx: Uint32Array;
}

export interface MatchedTooth {
  fdi: number;
  /** middle of the crown's top (world) */
  p: Vec3;
  /** share of its crown on the CBCT's (0…1) */
  fit: number;
}

export interface AutoResult {
  jaw: Jaw;
  T: Affine;
  fit: JawFit;
  sure: boolean;
  surface: CbctSurface;
  /** the scan's crowns (its own coordinates): what was matched */
  crowns: Float32Array;
}

/** Spacing of the surface and of its points (mm): fine enough for the search, the edges do the rest. */
const GRID = 0.32;
const THIN = 0.5;

/** The segment that shows a jaw's crowns best: its automatic teeth, else one named after its teeth, else after the jaw. */
export function jawSegment(app: App, jaw: Jaw): Segment | null {
  const list = app.seg.segments.filter((s) => s.voxels > 0);
  const ai = list.find((s) => s.ai?.cls === (jaw === 'upper' ? 3 : 4));
  if (ai) return ai;
  const named = jaw === 'upper' ? /maxill|upper|oberk/i : /mandib|lower|unterk/i;
  // (the automatic jaws are bone only; a canal is no jaw)
  const own = list.filter((s) => !s.ai && named.test(s.name) && !/canal|nerv/i.test(s.name));
  return own.find((s) => /teeth|tooth|dent|zähn/i.test(s.name)) ?? own[0] ?? null;
}

const teethOnly = (s: Segment | null) => s?.ai?.cls === 3 || s?.ai?.cls === 4;

async function surfaceOf(app: App, segment: Segment | null, bite: number, progress: (f: number) => void): Promise<CbctSurface | null> {
  const vol = app.vol!;
  const step = Math.max(1, Math.round(GRID / vol.minSpacing));
  const g = segment ? app.seg.segmentField(segment, step) : biteGrid(vol, app.frame[2], bite, vol.boneThreshold(), GRID);
  if (!g) return null;
  fillCavities(g);
  const m = await isoSurface(g, (f) => progress(0.8 * f));
  if (!m.idx.length) return null;
  await smoothMesh(m, 10, 0.5, -0.53, (f) => progress(0.8 + 0.2 * f));
  return { segment, label: segment ? `Segment: ${segment.name}` : 'CBCT around the bite', pos: m.pos, idx: m.idx, nrm: vertexNormals(m.pos, m.idx) };
}

function search(input: AutoAlignInput, progress: (f: number) => void, signal: AbortSignal): Promise<AutoAlignResult> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('./alignWorker.ts', import.meta.url), { type: 'module' });
    const end = () => w.terminate();
    signal.addEventListener('abort', () => (end(), reject(new Error('cancelled'))), { once: true });
    w.onmessage = (e: MessageEvent<{ progress?: number; result?: AutoAlignResult; error?: string }>) => {
      if (e.data.progress !== undefined) return progress(e.data.progress);
      end();
      if (e.data.result) resolve(e.data.result);
      else reject(new Error(e.data.error));
    };
    w.onerror = (e) => (e.preventDefault(), end(), reject(new Error(e.message || 'The alignment could not be computed.')));
    w.postMessage(input);
  });
}

/**
 * Find where a scan belongs in the CBCT: its jaw and its position. Null when the scan shows no crowns
 * or the CBCT no surface. `sure` is false when no place fits clearly better than the others.
 */
export async function autoAlignScan(app: App, scan: Scan, onProgress: (f: number, what: string) => void, signal: AbortSignal): Promise<AutoResult | null> {
  const vol = app.vol!;
  const up = app.frame[2];
  const pause = () => new Promise((r) => setTimeout(r, 0));
  onProgress(0, 'Looking for the teeth in the CBCT…');
  await pause();
  const bite = bitePlane(vol, up);
  const starts = [...app.scans.filter((s) => s !== scan && s.transform).map((s) => s.transform!), originalTransform(vol.info.patientAffine)];
  const made = new Map<Segment | null, CbctSurface | null>();
  const attempt = async (segs: Record<Jaw, Segment | null>, thorough: boolean, from: number, to: number) => {
    const at = (f: number) => from + (to - from) * f;
    const surfaces = {} as Record<Jaw, CbctSurface | null>;
    const jaws: JawSurface[] = [];
    for (const [i, jaw] of (['upper', 'lower'] as Jaw[]).entries()) {
      const seg = segs[jaw];
      if (!made.has(seg)) made.set(seg, await surfaceOf(app, seg, bite, (f) => onProgress(at((i + f) * 0.15), 'Looking for the teeth in the CBCT…')));
      if (signal.aborted) throw new Error('cancelled');
      const s = (surfaces[jaw] = made.get(seg)!);
      if (!s) continue;
      const thin = thinPoints(s.pos, s.nrm, THIN);
      // (teeth only: there is no bone to tell the crowns from)
      if (teethOnly(seg)) jaws.push({ jaw, ...thin });
      else {
        const crowns = crownsInCbct(vol, thin, jaw, up, bite, THIN);
        if (crowns.pts.length >= 300) jaws.push({ jaw, ...thin, crowns });
      }
      await pause();
    }
    if (!jaws.length) return null;
    const what = 'Finding the same teeth in the scan and in the CBCT…';
    onProgress(at(0.3), what);
    const r = await search({ pos: scan.mesh.pos, nrm: scanNormals(scan.mesh), jaws, up, starts, thorough }, (f) => onProgress(at(0.3 + 0.7 * f), f > 0.5 ? 'Few teeth to go by – searching more thoroughly…' : what), signal);
    return r.fits.length ? { r, surfaces } : null;
  };
  const segs = { upper: jawSegment(app, 'upper'), lower: jawSegment(app, 'lower') };
  const some = !!(segs.upper || segs.lower);
  let best = await attempt(segs, !some, 0, some ? 0.5 : 1);
  // a segment without its crowns, or of the other jaw only: the grey values themselves
  if (some && !(best && isSure(best.r.fits))) {
    const plain = await attempt({ upper: null, lower: null }, true, 0.5, 1);
    if (plain && (!best || isSure(plain.r.fits) || plain.r.fits[0].score > best.r.fits[0].score)) best = plain;
  }
  if (!best) return null;
  const { fits, crowns } = best.r;
  const fit = fits[0];
  onProgress(1, 'Fine-tuning…');
  await pause();
  const e = refineOnEdges(vol, crowns, fit.T);
  // (kept when most crowns have an edge and it is a fine-tuning, not another place)
  const T = e.used > 0.35 * (crowns.pos.length / 3) && moved(fit.T, e.T, crowns.pos) < 0.8 ? e.T : fit.T;
  let surface = best.surfaces[fit.jaw]!;
  // the grey values around the bite show both jaws, bone and streaks: only what lies at the scan's teeth
  if (!surface.segment) surface = { ...surface, ...nearCrowns(surface, crowns.pos, T) };
  return { jaw: fit.jaw, T, fit, sure: isSure(fits), surface, crowns: crowns.pos };
}

/** The part of a surface within a few mm of the placed crowns. */
function nearCrowns(s: CbctSurface, crowns: Float32Array, T: Affine): Pick<CbctSurface, 'pos' | 'nrm' | 'idx'> {
  const REACH = 2.5;
  const at = new Float32Array(crowns.length);
  const q = [0, 0, 0];
  for (let i = 0; i < crowns.length; i += 3) apply(T, crowns[i], crowns[i + 1], crowns[i + 2], q), at.set(q, i);
  const tree = new KdTree(at);
  const n = s.pos.length / 3;
  const to = new Int32Array(n).fill(-1);
  const pos: number[] = [], nrm: number[] = [];
  for (let v = 0; v < n; v++) {
    const i = v * 3;
    if (tree.nearest(s.pos[i], s.pos[i + 1], s.pos[i + 2], REACH * REACH) < 0) continue;
    to[v] = pos.length / 3;
    pos.push(s.pos[i], s.pos[i + 1], s.pos[i + 2]);
    nrm.push(s.nrm[i], s.nrm[i + 1], s.nrm[i + 2]);
  }
  const idx: number[] = [];
  for (let t = 0; t < s.idx.length; t += 3) {
    const a = to[s.idx[t]], b = to[s.idx[t + 1]], c = to[s.idx[t + 2]];
    if (a >= 0 && b >= 0 && c >= 0) idx.push(a, b, c);
  }
  return { pos: Float32Array.from(pos), nrm: Float32Array.from(nrm), idx: Uint32Array.from(idx) };
}

/** Mean distance between where two positions put the points. */
function moved(A: Affine, B: Affine, pos: Float32Array): number {
  const a = [0, 0, 0], b = [0, 0, 0];
  let s = 0, n = 0;
  for (let i = 0; i < pos.length; i += 30, n++) {
    apply(A, pos[i], pos[i + 1], pos[i + 2], a);
    apply(B, pos[i], pos[i + 1], pos[i + 2], b);
    s += Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  }
  return s / Math.max(1, n);
}

/**
 * The scan's teeth (by their numbers) and how well each lies on the CBCT's. Empty for a section of an
 * arch: its teeth cannot be told apart by their place in the arch.
 */
export async function matchedTeeth(app: App, scan: Scan, r: AutoResult): Promise<MatchedTooth[]> {
  const [{ ensureLibrary }, { readArch }] = await Promise.all([import('./waxup/library'), import('./waxup/archScan')]);
  const lib = await ensureLibrary();
  const P = scan.mesh.pos, N = scanNormals(scan.mesh);
  const pos = new Float32Array(P.length);
  const q = [0, 0, 0];
  for (let i = 0; i < P.length; i += 3) apply(r.T, P[i], P[i + 1], P[i + 2], q), pos.set(q, i);
  const reading = readArch({ lib, F: app.frame, scans: { [r.jaw]: [{ pos, idx: scan.mesh.idx }] } });
  const jr = reading?.jaws[r.jaw];
  if (!reading || !jr || jr.teeth.length < 6 || !jr.teeth.some((t) => [1, 4].includes(Math.floor(t.fdi / 10))) || !jr.teeth.some((t) => [2, 3].includes(Math.floor(t.fdi / 10)))) return [];
  const { O, F } = reading.frame;
  const sg = r.jaw === 'lower' ? 1 : -1;
  // the vertices of each crown: along the arch between its contacts, across it within its width, near its top
  const own = jr.teeth.map(() => [] as number[]);
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i] - O[0], y = pos[i + 1] - O[1], z = pos[i + 2] - O[2];
    const [a, b, h] = [0, 1, 2].map((k) => x * F[k][0] + y * F[k][1] + z * F[k][2]);
    if ((h - jr.level(a, b)) * sg < -5.5) continue;
    const c = jr.curve.nearest(a, b);
    const k = jr.teeth.findIndex((t) => c.s >= t.s0 && c.s <= t.s1);
    if (k >= 0 && c.dist < 9) own[k].push(i);
  }
  const thin = thinPoints(r.surface.pos, r.surface.nrm, THIN);
  const tree = new KdTree(thin.pts);
  return jr.teeth.flatMap((t, k) => {
    const v = own[k].filter((_, i) => i % Math.max(1, Math.floor(own[k].length / 400)) === 0);
    if (v.length < 30) return [];
    const c = { pos: new Float32Array(v.length * 3), nrm: new Float32Array(v.length * 3) };
    v.forEach((i, o) => (c.pos.set(P.subarray(i, i + 3), o * 3), c.nrm.set(N.subarray(i, i + 3), o * 3)));
    // the label: on the crown's highest point near its middle
    const mid = jr.curve.position((t.s0 + t.s1) / 2);
    const top = jr.level(mid[0], mid[1]) + sg * t.top;
    return [{ fdi: t.fdi, p: [0, 1, 2].map((m) => O[m] + mid[0] * F[0][m] + mid[1] * F[1][m] + top * F[2][m]) as Vec3, fit: onSurface(c, r.T, tree, thin.nrm) }];
  });
}

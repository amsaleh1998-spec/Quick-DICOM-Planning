// The ideal tooth position inside the app: which scans belong to which jaw, the arch read from them
// (kept until a scan is moved, edited or added), and the operations the interface calls – set new
// teeth up, put teeth into their ideal position, find the missing ones.

import type { App } from '../app';
import { Vec3, dot, length, sub } from '../math';
import { Affine, applyV } from '../affine';
import { Scan, geometryKey, guessJaw, scanWorld } from '../scans';
import { ArchReading, ArchSurvey, Surface, nameArch, surveyArch, upOf } from './archScan';
import { IdealTooth, PlacedTooth, idealTeeth } from './idealPose';
import { Jaw, jawOf, jawOrder, loadedLibrary } from './library';
import { JawPlacement, WaxTooth, toothKey } from './waxup';
import { toothPin } from './chain';

/** Which way a scan's surface faces along the head's vertical: +1 up (a lower jaw), -1 down, 0 closed all round. */
function facing(app: App, s: Scan): number {
  const w = scanWorld(s);
  if (!w) return 0;
  const n = w.nrm.length / 3;
  const step = Math.max(1, Math.floor(n / 20000));
  let sum = 0, len = 0;
  for (let i = 0; i < n; i += step) {
    const d: Vec3 = [w.nrm[i * 3], w.nrm[i * 3 + 1], w.nrm[i * 3 + 2]];
    sum += dot(d, app.frame[2]);
    len += length(d);
  }
  return len ? sum / len : 0;
}

const jawCache = new WeakMap<Scan, { key: string; jaw: Jaw | null }>();
/** The jaw a placed scan shows: by its kind or name, else by the way its teeth point. */
function jawOfScan(app: App, s: Scan): Jaw | null {
  if (!s.transform || s.kind === 'waxup' || s.kind === 'denture') return null;
  const key = `${geometryKey(s)}|${s.kind}|${s.name}|${app.frame[2].join()}`;
  const c = jawCache.get(s);
  if (c?.key === key) return c.jaw;
  const f = facing(app, s);
  const faces: Jaw | null = f > 0.12 ? 'lower' : f < -0.12 ? 'upper' : null;
  const named = s.kind === 'upper' || s.kind === 'lower' ? s.kind : (guessJaw(s.name) ?? guessJaw(s.fileName));
  // (a scan clearly facing the other way was given the wrong kind)
  const jaw = Math.abs(f) > 0.4 ? faces : (named ?? faces);
  jawCache.set(s, { key, jaw });
  return jaw;
}

/** The placed scans of each jaw (hidden ones only when no other shows that jaw). */
export function jawScans(app: App): Record<Jaw, Scan[]> {
  const out: Record<Jaw, Scan[]> = { upper: [], lower: [] };
  for (const s of app.scans) {
    const jaw = jawOfScan(app, s);
    if (jaw) out[jaw].push(s);
  }
  for (const jaw of ['upper', 'lower'] as Jaw[]) if (out[jaw].some((s) => s.visible)) out[jaw] = out[jaw].filter((s) => s.visible);
  return out;
}

// ---- reading, kept ------------------------------------------------------------------------------

let kept: { key: string; survey: ArchSurvey | null } | null = null;
let named: { key: string; survey: ArchSurvey; reading: ArchReading } | null = null;

const surveyKey = (app: App, js: Record<Jaw, Scan[]>) => [...js.upper.map((s) => `u${geometryKey(s)}`), ...js.lower.map((s) => `l${geometryKey(s)}`), app.frame.flat().join()].join('|');

/** Whether the scans have been read already (reading them takes about a second). */
export function scansRead(app: App): boolean {
  return !!kept && kept.key === surveyKey(app, jawScans(app));
}

/** The arch in the jaw scans, with the waxup's teeth (and `more`) taken for the missing ones. Null: no scans to go by. */
export function readingOf(app: App, more: number[] = [], bare = false): ArchReading | null {
  const lib = app.wax.model.lib ?? loadedLibrary();
  if (!lib) return null;
  const js = jawScans(app);
  if (!js.upper.length && !js.lower.length) return null;
  const key = surveyKey(app, js);
  if (kept?.key !== key) {
    const surf = (list: Scan[]): Surface[] => list.map((s) => ({ pos: scanWorld(s)!.pos, idx: s.mesh.idx }));
    kept = { key, survey: surveyArch({ lib, F: app.frame, scans: { upper: surf(js.upper), lower: surf(js.lower) } }) };
  }
  if (!kept.survey) return null;
  const wanted = bare ? more : [...app.wax.model.teeth.map((t) => t.fdi), ...more];
  const nk = [...new Set(wanted)].sort().join();
  if (named?.key !== nk || named.survey !== kept.survey) named = { key: nk, survey: kept.survey, reading: nameArch(kept.survey, lib, wanted) };
  return named.reading;
}

const placedOf = (t: WaxTooth): PlacedTooth => ({ fdi: t.fdi, T: t.T, pos: t.pos, idx: t.idx });

/** Ideal positions of teeth (the waxup's other teeth stay where they are). Null: no scans to go by. */
export function idealOf(app: App, fdis: number[]): IdealTooth[] | null {
  const m = app.wax.model;
  const lib = m.lib ?? loadedLibrary();
  const reading = readingOf(app, fdis);
  if (!lib || !reading) return null;
  const set = new Set(fdis);
  const shapes = new Map(m.teeth.filter((t) => set.has(t.fdi) && t.geo).map((t) => [t.fdi, t.pos]));
  return idealTeeth(fdis, { lib, reading, placed: m.teeth.filter((t) => !set.has(t.fdi)).map(placedOf), shapes });
}

let one: { key: string; T: Affine | null } | null = null;
/** Ideal position of one tooth for a drag to snap to – only when the scans have been read already. */
export function idealNow(app: App, t: WaxTooth): Affine | null {
  if (!scansRead(app)) return null;
  const m = app.wax.model;
  const key = `${kept!.key}|${t.fdi}|${t.geo}.${t.ver ?? 0}|${m.teeth.filter((x) => x !== t).map((x) => x.fdi + toothKey(x)).join(';')}`;
  if (one?.key !== key) one = { key, T: idealOf(app, [t.fdi])?.[0]?.T ?? null };
  return one.T;
}

/** How a jaw's teeth stand on the arch read from the scans (for teeth reset or added later, and the mirror plane). */
export function placementFromScans(app: App, jaw: Jaw): JawPlacement | null {
  const r = readingOf(app);
  if (!r) return null;
  const { curve, at } = r.jaws[jaw];
  const [a, b] = jaw === 'upper' ? [11, 21] : [41, 31];
  return {
    O: [...r.frame.O] as Vec3,
    F: r.frame.F.map((v) => [...v]) as JawPlacement['F'],
    ctrl: curve.ctrl.map((p) => [p[0], p[1]]),
    sMid: (at.get(a)! + at.get(b)!) / 2,
    level: 0,
    buccal: 0,
    scale: 1,
    adjust: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0],
  };
}

// ---- operations ------------------------------------------------------------------------------------

/** Put teeth of the waxup into their ideal position. Null: no scans to go by. */
export function positionTeeth(app: App, fdis: number[]): IdealTooth[] | null {
  const m = app.wax.model;
  const found = idealOf(app, fdis);
  if (!found) return null;
  for (const q of found) {
    const t = m.tooth(q.fdi);
    if (t) t.T = q.T;
  }
  // the jaw stands on the scans now (midline of the symmetry, teeth reset later)
  for (const jaw of new Set(found.map((q) => jawOf(q.fdi)))) m.placement[jaw] = placementFromScans(app, jaw) ?? m.placement[jaw];
  return found;
}

/** The waxup's teeth that may move: all but the pinned ones. */
export const freeTeeth = (app: App) => app.wax.model.teeth.filter((t) => !app.wax.pins.has(toothPin(t.fdi))).map((t) => t.fdi);

/**
 * Teeth missing in the scans (without the wisdom teeth), where the scan shows an empty stretch with
 * room for them. Null: no scans to go by.
 */
export function missingTeeth(app: App): number[] | null {
  const r = readingOf(app, [], true);
  if (!r) return null;
  const out: number[] = [];
  const js = jawScans(app);
  for (const jaw of ['upper', 'lower'] as Jaw[]) {
    const j = r.jaws[jaw];
    if (!js[jaw].length || !j.field) continue;
    const there = new Set(j.teeth.map((t) => t.fdi));
    const order = jawOrder(jaw).filter((f) => f % 10 !== 8);
    const lib = app.wax.model.lib ?? loadedLibrary()!;
    const gaps = order.filter((f) => !there.has(f));
    if (!gaps.length) continue;
    const found = idealTeeth(gaps, { lib, reading: r, placed: [] });
    for (const q of found) {
      const c = applyV(q.T, lib.teeth.get(q.fdi)!.centroid);
      const d = sub(c, r.frame.O);
      const a = dot(d, r.frame.F[0]), b = dot(d, r.frame.F[1]), z = upOf(jaw) * dot(d, r.frame.F[2]);
      // the scan shows the place, and nothing as high as a crown stands on it
      const h = j.field.at(a, b);
      const room = q.width > 0.68;
      if (h === h && (j.teeth.length === 0 || upOf(jaw) * h < z + 1) && room) out.push(q.fdi);
    }
  }
  return out;
}

/** What a jaw's teeth were positioned by, for the status line. */
export function describe(found: IdealTooth[]): string {
  const touch = found.filter((t) => t.contact).length;
  const known = found.filter((t) => t.contact !== null).length;
  const n = found.length;
  const what = n === 1 ? `Tooth ${found[0].fdi}` : n <= 6 ? `Teeth ${found.map((t) => t.fdi).sort().join(', ')}` : `${n} teeth`;
  const at = { between: 'between its neighbours', end: 'beside its neighbour', tooth: 'in the place of the scanned tooth', arch: 'on the arch of the opposing jaw' };
  const site = n === 1 ? at[found[0].site] : 'on the arch of the scans';
  const ant = !known ? 'no antagonist there to close onto' : n === 1 ? (touch ? 'touching the antagonist' : 'clear of the antagonist') : `${touch} touching the antagonist`;
  return `${what} set ${site}, ${ant}`;
}

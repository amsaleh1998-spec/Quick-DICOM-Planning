// The CBCTs of one patient over time: the open one (the plan is made on it) and any number of
// follow-ups, each aligned on it. One of them is shown at a time; everything planned stays where it is.
//
// A follow-up keeps its own voxels – nothing is resampled: the views sample it through its position
// (its world -> the open CBCT's), and its grey values are brought to the open CBCT's scale, so the
// same window shows the same tissue in the same grey.

import { Affine, apply, applyV, invert, rotV } from './affine';
import type { Frame, Vec3 } from './math';
import type { CropSpec, SlabSpec } from './render';
import type { Volume } from './volume';

/** How a follow-up was aligned: on a jaw (found automatically) or by hand. */
export type AlignedOn = 'upper' | 'lower' | 'hand';

export interface FollowUp {
  id: number;
  /** a name of its own (null: T0, T1 … by its place in the timeline) */
  name: string | null;
  vol: Volume;
  /** its world (mm) -> the open CBCT's (replaced, never changed in place) */
  T: Affine;
  on: AlignedOn;
  /** false: kept although the automatic alignment was not sure */
  sure: boolean;
  /** grey value here = gain × grey value in the open CBCT + offset */
  gain: number;
  offset: number;
}

export interface TimePoint {
  /** 0 = the open CBCT */
  id: number;
  label: string;
  vol: Volume;
  followUp: FollowUp | null;
}

/** What the views sample: a CBCT and where it is. */
export interface ShownImage {
  vol: Volume;
  /** the open CBCT's world -> this one's (null: it is the open one) */
  inv: Affine | null;
  gain: number;
  offset: number;
}

export const BASE = 0;
let nextId = 1;

/** Days since 1970 of a DICOM date (YYYYMMDD); null when there is none. */
export function dicomDay(d: string | undefined): number | null {
  const m = /^(\d{4})[.-]?(\d{2})[.-]?(\d{2})/.exec(d?.trim() ?? '');
  if (!m) return null;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(t) ? null : Math.round(t / 86_400_000);
}

/** "6 months later" in short: the time from the first CBCT, e.g. "+6 months", "+1 year", "+12 days". */
export function sinceText(from: number, to: number): string {
  const d = to - from;
  const s = d < 0 ? '−' : '+';
  const n = Math.abs(d);
  const unit = (v: number, u: string) => `${s}${v} ${u}${v === 1 ? '' : 's'}`;
  if (n < 45) return unit(n, 'day');
  const months = Math.round(n / 30.44);
  if (months < 12) return unit(months, 'month');
  const y = Math.floor(months / 12), rest = months % 12;
  return rest ? `${s}${y} y ${rest} mo` : unit(y, 'year');
}

export class Timeline {
  followUps: FollowUp[] = [];
  /** the ids from the first to the last (BASE = the open CBCT) */
  order: number[] = [BASE];
  baseName: string | null = null;
  shownId = BASE;
  private memo: { key: string; image: ShownImage } | null = null;

  constructor(
    private base: () => Volume | null,
    private changed: () => void,
  ) {}

  clear() {
    this.followUps = [];
    this.order = [BASE];
    this.baseName = null;
    this.shownId = BASE;
    this.memo = null;
  }

  /** There is more than the open CBCT. */
  get active(): boolean {
    return this.followUps.length > 0;
  }

  points(): TimePoint[] {
    const base = this.base();
    if (!base) return [];
    return this.order.flatMap((id, i): TimePoint[] => {
      const f = id === BASE ? null : this.byId(id);
      if (id !== BASE && !f) return [];
      return [{ id, label: (f ? f.name : this.baseName) || `T${i}`, vol: f ? f.vol : base, followUp: f }];
    });
  }

  byId(id: number): FollowUp | null {
    return this.followUps.find((f) => f.id === id) ?? null;
  }

  /** The follow-up shown; null while the open CBCT is. */
  shown(): FollowUp | null {
    return this.shownId === BASE ? null : this.byId(this.shownId);
  }
  shownPoint(): TimePoint | null {
    return this.points().find((p) => p.id === (this.shown() ? this.shownId : BASE)) ?? null;
  }

  show(id: number): boolean {
    if (id === this.shownId || (id !== BASE && !this.byId(id))) return false;
    this.shownId = id;
    this.changed();
    return true;
  }

  /** The one before (-1) / after (+1); false at the ends. */
  step(d: -1 | 1): boolean {
    const i = this.order.indexOf(this.shown() ? this.shownId : BASE) + d;
    return i >= 0 && i < this.order.length && this.show(this.order[i]);
  }

  /** Add a follow-up at its place by date (without a date: at the end). */
  add(f: Omit<FollowUp, 'id'>): FollowUp {
    const n: FollowUp = { ...f, id: nextId++ };
    this.followUps = [...this.followUps, n];
    const day = dicomDay(f.vol.info.studyDate);
    const days = this.order.map((id) => dicomDay((id === BASE ? this.base() : this.byId(id)?.vol)?.info.studyDate));
    let at = this.order.length;
    if (day !== null) {
      const later = days.findIndex((d) => d !== null && d > day);
      if (later >= 0) at = later;
    }
    this.order = [...this.order.slice(0, at), n.id, ...this.order.slice(at)];
    return n;
  }

  update(id: number, p: Partial<Omit<FollowUp, 'id' | 'vol'>>) {
    this.followUps = this.followUps.map((f) => (f.id === id ? { ...f, ...p } : f));
    this.changed();
  }

  rename(id: number, name: string) {
    const n = name.trim() || null;
    if (id === BASE) this.baseName = n;
    else return this.update(id, { name: n });
    this.changed();
  }

  remove(id: number) {
    this.followUps = this.followUps.filter((f) => f.id !== id);
    this.order = this.order.filter((o) => o !== id);
    if (this.shownId === id) this.shownId = BASE;
    this.changed();
  }

  /** Earlier (-1) or later (+1) in the timeline. */
  move(id: number, d: -1 | 1) {
    const i = this.order.indexOf(id), j = i + d;
    if (i < 0 || j < 0 || j >= this.order.length) return;
    const o = this.order.slice();
    [o[i], o[j]] = [o[j], o[i]];
    this.order = o;
    this.changed();
  }

  /** Replace everything (undo, a project). */
  restore(list: FollowUp[], order: number[], baseName: string | null) {
    this.followUps = list;
    const ids = new Set([BASE, ...list.map((f) => f.id)]);
    this.order = order.filter((id, i) => ids.has(id) && order.indexOf(id) === i);
    for (const id of ids) if (!this.order.includes(id)) this.order.push(id);
    this.baseName = baseName;
    if (!ids.has(this.shownId)) this.shownId = BASE;
    nextId = Math.max(nextId, ...list.map((f) => f.id + 1));
  }

  /** The open CBCT was turned / cropped: `M` moves its old world to the new one. */
  static moved(list: FollowUp[], M: Affine, compose: (a: Affine, b: Affine) => Affine): FollowUp[] {
    return list.map((f) => ({ ...f, T: compose(M, f.T) }));
  }

  // ---- drawing ----------------------------------------------------------------------------------

  /** Changes whenever another image has to be sampled ('' = the open CBCT). */
  key(): string {
    const f = this.shown();
    return f ? `${f.id}:${f.vol.id}:${f.T.join(',')}:${f.gain}:${f.offset}` : '';
  }

  /** The CBCT to draw. */
  image(): ShownImage | null {
    const f = this.shown();
    const base = this.base();
    if (!f) return base && { vol: base, inv: null, gain: 1, offset: 0 };
    const key = this.key();
    if (this.memo?.key !== key) this.memo = { key, image: { vol: f.vol, inv: invert(f.T), gain: f.gain, offset: f.offset } };
    return this.memo.image;
  }

  /** The shown CBCT's own grey value at a point of the open CBCT's world. */
  valueAt(w: Vec3, bg = NaN): number {
    const im = this.image();
    return im ? im.vol.sample(im.inv ? applyV(im.inv, w) : w, bg) : bg;
  }
}

// ---- the open CBCT's world seen from a follow-up's --------------------------------------------------

export const cropThrough = (M: Affine, c: CropSpec | null): CropSpec | null =>
  c && { ...c, origin: applyV(M, c.origin), frame: c.frame.map((f) => rotV(M, f)) as Frame };

export const slabThrough = (M: Affine, s: SlabSpec | null): SlabSpec | null => s && { ...s, dir: rotV(M, s.dir) };

/** Sampled values to the open CBCT's grey scale. */
export function toBaseGrey(im: Pick<ShownImage, 'gain' | 'offset'>, out: Float32Array) {
  if (im.gain === 1 && im.offset === 0) return;
  const k = 1 / im.gain;
  for (let i = 0; i < out.length; i++) out[i] = (out[i] - im.offset) * k;
}

/** Panoramic columns (valid, top point, slab direction) through a transform. */
export function columnsThrough(M: Affine, cols: Float32Array): Float32Array {
  const out = cols.slice();
  const p = [0, 0, 0];
  for (let i = 0; i < out.length; i += 7) {
    if (!out[i]) continue;
    apply(M, cols[i + 1], cols[i + 2], cols[i + 3], p);
    out.set(p, i + 1);
    out.set(rotV(M, [cols[i + 4], cols[i + 5], cols[i + 6]]), i + 4);
  }
  return out;
}

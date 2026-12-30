// The timeline of a patient's CBCTs: order, names, stepping, and what is sampled of a follow-up.
import { describe, expect, it } from 'vitest';
import { axisAngle, compose, fromRot, applyV } from '../../src/affine';
import type { Vec3 } from '../../src/math';
import { FollowUp, Timeline, columnsThrough, dicomDay, sinceText, toBaseGrey } from '../../src/timeline';
import { blendToBytes } from '../../src/render';
import type { Volume } from '../../src/volume';
import { makeVolume } from './helpers';

const vol = (date?: string, f: (p: Vec3) => number = () => 0): Volume => {
  const v = makeVolume([20, 20, 20], 1, f);
  v.info.studyDate = date;
  return v;
};
const ID = fromRot([1, 0, 0, 0, 1, 0, 0, 0, 1]);
const follow = (v: Volume, p: Partial<FollowUp> = {}) => ({ name: null, vol: v, T: ID, on: 'upper' as const, sure: true, gain: 1, offset: 0, ...p });
const make = (base: Volume) => {
  let n = 0;
  const t = new Timeline(() => base, () => n++);
  return { t, changes: () => n };
};

describe('timeline', () => {
  it('sorts the CBCTs by study date and names them T0, T1 …', () => {
    const { t } = make(vol('20240310'));
    expect(t.active).toBe(false);
    const year = t.add(follow(vol('20250312')));
    const half = t.add(follow(vol('20240915')));
    const before = t.add(follow(vol('20230101')));
    const undated = t.add(follow(vol()));
    expect(t.order).toEqual([before.id, 0, half.id, year.id, undated.id]);
    expect(t.points().map((p) => p.label)).toEqual(['T0', 'T1', 'T2', 'T3', 'T4']);
    t.rename(half.id, ' After surgery ');
    t.rename(0, 'Start');
    expect(t.points().map((p) => p.label)).toEqual(['T0', 'Start', 'After surgery', 'T3', 'T4']);
    t.rename(half.id, '');
    expect(t.points()[2].label).toBe('T2');
    t.move(undated.id, -1);
    expect(t.order).toEqual([before.id, 0, half.id, undated.id, year.id]);
    t.move(before.id, -1); // (already the first)
    expect(t.order[0]).toBe(before.id);
  });

  it('steps from one to the next and stops at the ends', () => {
    const { t, changes } = make(vol('20240310'));
    const a = t.add(follow(vol('20240915'))), b = t.add(follow(vol('20250312')));
    expect(t.step(-1)).toBe(false);
    expect(t.step(1) && t.shown()?.id).toBe(a.id);
    expect(t.step(1) && t.shown()?.id).toBe(b.id);
    expect(t.step(1)).toBe(false);
    expect(changes()).toBe(2);
    // removing the shown one shows the open CBCT again
    t.remove(b.id);
    expect(t.shown()).toBeNull();
    expect(t.key()).toBe('');
    // what undo brings back; unknown ids and repeats in the order are left out
    t.restore([b, a], [b.id, 0, 999, b.id], 'X');
    expect(t.order).toEqual([b.id, 0, a.id]);
    expect(t.points().map((p) => p.label)).toEqual(['T0', 'X', 'T2']);
  });

  it('gives the time between two dates', () => {
    const d = (s: string) => dicomDay(s)!;
    expect(sinceText(d('20240310'), d('20240322'))).toBe('+12 days');
    expect(sinceText(d('20240310'), d('20240910'))).toBe('+6 months');
    expect(sinceText(d('20240310'), d('20250312'))).toBe('+1 year');
    expect(sinceText(d('20240310'), d('20260308'))).toBe('+2 years');
    expect(sinceText(d('20240310'), d('20250910'))).toBe('+1 y 6 mo');
    expect(sinceText(d('20240310'), d('20240309'))).toBe('−1 day');
    expect(dicomDay('')).toBeNull();
    expect(dicomDay(undefined)).toBeNull();
  });

  it('samples a follow-up at the same place, in the open CBCT’s greys', () => {
    // a scale along x in the follow-up; its world lies 3 mm further left and turned
    const f = vol(undefined, (p) => 100 * p[0]);
    const T = compose(fromRot(axisAngle([0, 0, 1], 0.2), [3, 1, 0]), ID);
    const { t } = make(vol());
    const a = t.add(follow(f, { T, gain: 2, offset: 50 }));
    t.show(a.id);
    expect(t.valueAt(applyV(T, [7, 9, 5]))).toBeCloseTo(700, 0);
    const v = new Float32Array([250, 50]);
    toBaseGrey(t.image()!, v);
    expect([...v]).toEqual([100, 0]);
    // turning the open CBCT moves the follow-ups with it
    const M = fromRot(axisAngle([1, 0, 0], 0.1), [0, 5, 2]);
    const [m] = Timeline.moved(t.followUps, M, compose);
    applyV(m.T, [7, 9, 5]).forEach((x, k) => expect(x).toBeCloseTo(applyV(M, applyV(T, [7, 9, 5]))[k], 6));
  });

  it('takes panoramic columns through a transform (invalid ones stay)', () => {
    const T = fromRot([0, -1, 0, 1, 0, 0, 0, 0, 1], [1, 2, 3]);
    const out = columnsThrough(T, new Float32Array([1, 10, 20, 30, 1, 0, 0, 0, 5, 5, 5, 0, 0, 0]));
    expect([...out]).toEqual([1, -19, 12, 33, 0, 1, 0, 0, 5, 5, 5, 0, 0, 0]);
  });
});

describe('one CBCT over another', () => {
  it('the shown one lies over the first, or over the one picked; there are always two', () => {
    const { t } = make(vol('20240310'));
    const a = t.add(follow(vol('20240915'))), b = t.add(follow(vol('20250312')));
    expect(t.images()).toHaveLength(1);
    // on while the first is shown: the next comes over it
    t.setOverlay(true);
    expect([t.shownId, t.under()?.id]).toEqual([a.id, 0]);
    expect(t.images().map((im) => im.vol)).toEqual([a.vol, t.points()[0].vol]);
    expect(t.visibleIds()).toEqual([0, a.id]);
    // back to the first: that one alone, until another is shown
    t.show(0);
    expect(t.under()).toBeNull();
    expect(t.images()).toHaveLength(1);
    t.show(b.id);
    t.setUnder(a.id);
    expect([t.shownId, t.under()?.id]).toEqual([b.id, a.id]);
    // the shown one picked to lie under: they change places
    t.setUnder(b.id);
    expect([t.shownId, t.under()?.id]).toEqual([a.id, b.id]);
    // fully solid: the other one is not sampled, and the key says so
    const key = t.key();
    t.setOpacity(1.4);
    expect(t.opacity).toBe(1);
    expect(t.images()).toHaveLength(1);
    expect(t.key()).not.toBe(key);
    // the one underneath removed: over the first again; the last follow-up gone: off
    t.setOpacity(0.5);
    t.remove(b.id);
    expect(t.under()?.id).toBe(0);
    t.remove(a.id);
    expect(t.overlay).toBe(false);
    t.setOverlay(true);
    expect(t.overlay).toBe(false);
  });

  it('with the open CBCT as the last of the timeline, it lies over the one before', () => {
    const { t } = make(vol('20240310'));
    const before = t.add(follow(vol('20230101')));
    t.setOverlay(true);
    expect([t.shownId, t.under()?.id]).toEqual([0, before.id]);
    expect(t.key()).toContain('|over|');
  });

  it('mixes the two through the same window', () => {
    const out = new Uint8ClampedArray(12);
    // (black below the window, white above it – before they are mixed)
    blendToBytes(new Float32Array([1000, -5000, 500, 0, 9000, 500]), out, 500, 1000, 0.25);
    expect([out[0], out[4], out[8]]).toEqual([64, 191, 128]);
    expect([out[3], out[7], out[11]]).toEqual([255, 255, 255]);
  });
});

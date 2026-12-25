"""The edit of the timeline video (see edit.py for the implant demo and for what the pieces are).

A title card, then the app over the whole frame; the camera goes where the pointer works. No
captions but the date of the CBCT that is shown while the two are compared, and a ring around what
is compared; the system's folder dialog and the exported ZIP (neither is part of the page) are
illustrations over the app.

  python3 edit_followup.py <capture dir> [...] --out timeline.mp4 [--vo lines.json] [--scale 0.5] [--stills DIR --times 3,12.5]
"""
import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import cards
import engine

engine.WINDOW_W = 1920  # the app's window over the whole frame
engine.RADIUS = 0

from edit import grow, load, paced, union
from engine import FPS, Camera, Movie, Timeline, view_of

# the example: what its two CBCTs are called here (their folders, their study dates)
FOLDER = 'Timeline Demo'
SCANS = [('CBCT 2026-07', '450 DICOM files'), ('CBCT 2026-12', '296 DICOM files')]
DATES = {'T0': ('T0 · July 2026', 'July 2026'), 'T1': ('T1 · December 2026', 'December 2026')}
ZIP_FOLDERS = [('T0_20260715', 'DICOM files, as it was'), ('T1_20261215', 'DICOM files, aligned to T0')]
# parts of the video that are not scenes of the recording (held, not slowed, for a voiceover)
# where to look in the middle cross-section while the two are compared: (x, y) as fractions of its tile, radius in app pixels
ROOTS = (0.46, 0.462, 20)  # between the buccal and the palatal root of the first molar: the furcation
SINUS = (0.50, 0.345, 24)  # the floor of the sinus above them: its membrane
FIXED = ('intro', 'picker', 'jaws', 'zip', 'outro')


def ring(cap, cam, k0, x, y, r):
    """A note: a ring around the app pixel (x, y), drawn where the camera shows it."""
    def note(frame, k, n):
        lay = engine.Layout(cap.w, cap.h, cam.at(k0 + k))
        a = min(engine.ease_out(k / 14.0), engine.ease_out((n - k) / 10.0))
        px, py = lay.pt(x, y)
        engine.draw_ring(frame, px, py, r * lay.s * (1.25 - 0.25 * engine.ease_out(k / 18.0)), 0.9 * a, color=(255, 205, 96), width=4)
    return note


def build(S, pace=None):
    pace = pace or {}
    tl = Timeline()
    WIDE = engine.WIDE
    cam = Camera(WIDE)
    mv = Movie(tl, cam)
    mv.drag_icon = 'folder'
    mv.starts = {}

    def at(sc, f, start=0):
        return tl.at(sc.cap, min(f, sc.b - 1), start)

    def begin(name):
        mv.starts[name] = tl.n
        tl.slow = pace.get(name, {}).get('slow', 1.0)
        return tl.n

    def more(name):
        return pace.get(name, {}).get('pad', 0)

    def pre(sc, name, xfade=0):
        d = pace.get(name, {}).get('pre', 0)
        if d > 0:
            tl.still(sc.cap, sc.a, d, xfade=xfade)

    def pad(sc, name):
        if more(name) > 0:
            tl.still(sc.cap, sc.b - 1, more(name))

    # ---- the title --------------------------------------------------------------------------------------
    begin('intro')
    tl.card(cards.titled('Timeline', 'CBCTs of one patient, compared at the same place.'), 2.8 + more('intro'))

    # ---- the first CBCT is dropped in; when it was made --------------------------------------------
    if 'topen' in S:
        s = S['topen']
        t0 = begin('topen')
        pre(s, 'topen', xfade=18)
        la, lb, _ = s.lapse('load')
        tl.clip(s.cap, s.a, la, 1.0)
        tl.lapse(s.cap, min(la + 1, lb), lb, 1.3)
        tl.clip(s.cap, lb + 1, s.b, 1.0)
        pad(s, 'topen')
        cam.cut(t0, WIDE)
        cam.to(at(s, s.drops[0], t0) - 6, view_of(grow(s.r('dropzone'), 150, 110), fill=0.9, zmax=1.55), move=60)
        cam.to(at(s, s.m('loaded'), t0) + 34, WIDE, move=40)
        c = s.after('loaded')  # the header's chip: the scan's details
        cam.to(at(s, c, t0) + 44, view_of(grow(union(s.r('chip'), s.r('details')), 70, 30), fill=0.8, zmax=2.3), move=44)
        cam.to(at(s, s.m('closed'), t0) + 34, WIDE, move=38)

    # ---- the panoramic curve; to the molars -----------------------------------------------------------
    if 'tcurve' in S:
        s = S['tcurve']
        t0 = begin('tcurve')
        pre(s, 'tcurve')
        tl.clip(s.cap, s.a, s.b, [(s.a, 1.0), (s.m('level') + s.d(40), 1.5), (s.m('drawn'), 1.0)])  # (the clicks along the arch a little faster)
        pad(s, 'tcurve')
        cam.to(at(s, s.m('open'), t0) + 44, view_of(s.r('planArea'), fill=0.98, zmax=1.5), move=44)
        cam.to(at(s, s.m('drawn'), t0) + 50, WIDE, move=46)
        cam.to(at(s, s.m('settled'), t0) + 50, view_of(s.r('viewport'), fill=1.0, zmax=1.28), move=44)

    # ---- the timeline panel: a second CBCT of the patient ---------------------------------------------
    if 'tadd' in S:
        s = S['tadd']
        t0 = begin('tadd')
        c = s.clicks  # 0 Timeline, 1 Add a CBCT…, 2 Folder…
        la, lb, _ = s.lapse('second')
        tl.clip(s.cap, s.a, la, 1.0)
        cam.to(at(s, c[0], t0) + 36, view_of([s.r('sidebar')[0] - 70, 0, 640, 360], fill=1.0, zmax=2.2), move=44)
        cam.to(at(s, s.m('source'), t0) + 36, view_of(grow(s.r('sourceDialog'), 110, 90), fill=0.9, zmax=1.9), move=40)
        # the system's folder dialog
        p0 = begin('picker')
        tl.still(s.cap, la, 3.3 + more('picker'))
        mv.notes.append((p0, tl.n, cards.folder_pick(FOLDER, SCANS, 1)))
        mv.hide_cursor.append((p0, tl.n))
        cam.to(p0 + 30, WIDE, move=30)
        # which jaw
        j0 = begin('jaws')
        tl.lapse(s.cap, min(la + 1, lb), lb, 0.7, xfade=10)
        tl.clip(s.cap, lb + 1, s.b, 1.0)
        pad(s, 'jaws')
        cam.to(at(s, s.m('jaws'), j0) + 40, view_of(grow(s.r('jawDialog'), 70, 60), fill=0.92, zmax=1.9), move=40)

    # ---- aligned by the app, checked, added -----------------------------------------------------------
    if 'talign' in S:
        s = S['talign']
        t0 = begin('talign')
        c = s.clicks  # 0 Maxilla to maxilla, 1 Add to the timeline
        pa, pb, _ = s.lapse('prepare')
        la, lb, _ = s.lapse('align')
        tl.clip(s.cap, s.a, pa, 1.0)
        tl.lapse(s.cap, pa, pb, 0.5)
        mv.badge(*tl.lapse(s.cap, la, lb, 2.8))
        t1 = tl.n
        tl.clip(s.cap, lb + 1, s.b, 1.0)
        pad(s, 'talign')
        win = s.r('alignWindow')
        whole = view_of(grow(win, 12, 12), fill=1.0, zmax=1.3)
        cam.to(at(s, pa, t0) + 30, whole, move=40)
        # the legend and the first slice, close; then the three slices while they are scrolled
        cam.to(t1 + 50, view_of([win[0] - 16, win[1] - 16, 900, 506], fill=1.0, zmax=1.9), move=46)
        scroll = s.m('aligned') + s.d(60 * 4.0)
        cam.to(at(s, scroll, t0) + 44, whole, move=44)
        cam.to(at(s, s.m('added'), t0) + 30, WIDE, move=30)
        # the timeline it is now on: the panel and the bar above the views
        bar, panel = s.r('timeBar'), s.r('panel')
        cam.to(at(s, s.m('added'), t0) + 100, view_of([panel[0] - 80, 0, 680, 383], fill=1.0, zmax=2.1), move=46)

    # ---- the two at the same place --------------------------------------------------------------------
    if 'tcompare' in S:
        s = S['tcompare']
        t0 = begin('tcompare')
        ev = [e for e in s.cap.events if e['type'] == 'time' and s.a <= e['i'] < s.b]
        tl.clip(s.cap, s.a, s.b, 1.0)
        pad(s, 'tcompare')
        views = view_of(union(s.r('timeBar'), s.r('viewport')), fill=1.0, zmax=1.28)
        sections = view_of(grow(union(s.r('cs1'), s.r('cs2'), s.r('cs3'), s.r('tang')), 6, 6), fill=1.0, zmax=2.05)
        cs = [s.r('cs1'), s.r('cs2'), s.r('cs3')]
        tg = s.r('tang')

        def close(x0, x1, fy):
            """A close view of the section tiles from x0 to x1, around the height fy of a tile (0 its top, 1 its bottom)."""
            w = x1 - x0
            h = w * 9 / 16
            return view_of([x0, cs[0][1] + cs[0][3] * fy - h / 2, w, h], fill=1.0, zmax=2.7)

        molar = close(cs[0][0] - 30, cs[2][0] + cs[2][2] + 30, ROOTS[1])
        sinus = close(cs[1][0] - 20, tg[0] + tg[2] * 0.78, SINUS[1])
        cam.to(t0 + 44, views, move=44)
        cam.to(at(s, s.m('close'), t0) + 30, sections, move=46)
        cam.to(at(s, s.m('furc'), t0) + 40, molar, move=44)
        cam.to(at(s, s.m('sinus'), t0) + 40, sinus, move=44)
        # what to look at: a ring in the middle section, from the closer look on
        for mark, nxt, (fx, fy, r) in (('furc', 'sinus', ROOTS), ('sinus', 'end', SINUS)):
            k0, k1 = at(s, s.m(mark), t0) + 44, at(s, s.m(nxt), t0) - 2
            mv.notes.append((k0, k1, ring(s.cap, cam, k0, cs[1][0] + cs[1][2] * fx, cs[1][1] + cs[1][3] * fy, r)))
        # which CBCT is shown, in words
        for e, nxt in zip(ev, ev[1:] + [None]):
            k0 = at(s, e['i'], t0)
            k1 = at(s, nxt['i'], t0) - 3 if nxt else tl.n - 2
            if e['label'] in DATES and k1 - k0 > 20:
                mv.caption(k0 + 2, k1, *DATES[e['label']])

    # ---- both exported as DICOM -----------------------------------------------------------------------
    if 'texport' in S:
        s = S['texport']
        t0 = begin('texport')
        c = s.clicks  # 0 Export aligned DICOM…, 1 Export
        la, lb, _ = s.lapse('export')
        tl.clip(s.cap, s.a, la, 1.0)
        mv.badge(*tl.lapse(s.cap, min(la + 1, lb), lb, 2.4))
        t1 = tl.n
        tl.clip(s.cap, lb + 1, s.b, 1.0)
        pad(s, 'texport')
        panel = s.r('panel')
        cam.to(at(s, c[0], t0), view_of([panel[0] - 80, 60, 760, 428], fill=1.0, zmax=2.0), move=50)
        cam.to(at(s, s.m('dialog'), t0) + 40, view_of(grow(s.r('exportDialog'), 90, 50), fill=0.94, zmax=1.75), move=40)
        cam.to(at(s, c[1], t0) + 50, WIDE, move=40)
        cam.to(t1 + 50, view_of([0, s.cap.h - 420, 1000, 420 + 40], fill=1.0, zmax=1.7), move=44)
        # what the ZIP holds
        z0 = begin('zip')
        tl.still(s.cap, s.b - 1, 3.4 + more('zip'))
        name = (s.cap.log.get('info') or {}).get('exported') or 'aligned_DICOM.zip'
        mv.notes.append((z0, tl.n, cards.folder_list(name, ZIP_FOLDERS)))
        mv.hide_cursor.append((z0, tl.n))
        cam.to(z0 + 34, WIDE, move=34)

    begin('outro')
    tl.slow = 1.0
    tl.card(cards.outro_followup, 4.2 + more('outro'), xfade=18)
    return mv


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('caps', nargs='+')
    ap.add_argument('--out', default='timeline.mp4')
    ap.add_argument('--scale', type=float, default=1.0)
    ap.add_argument('--only', default=None)
    ap.add_argument('--stills', default=None)
    ap.add_argument('--every', type=int, default=30)
    ap.add_argument('--times', default=None)
    ap.add_argument('--crf', type=int, default=16)
    ap.add_argument('--preset', default='slow')
    ap.add_argument('--vo', default=None, help='lines.json of a voiceover (voice.py): the video is paced for it; writes <out>.vo.json')
    a = ap.parse_args()
    S, _ = load(a.caps, a.only)
    if a.vo:
        import json
        vo = json.load(open(a.vo))
        # (slower only where a line needs it; the illustrations and the closing card are held, not slowed)
        mv, sch, pace = paced(S, None, vo['lines'], vo.get('holds'), base=1.0, most=1.25, build=lambda S, _, p: build(S, p), fixed=FIXED)
        for n, p in pace.items():
            print(f"  pace {n:8s} x{p['slow']:.2f}  +{p['pad']:.1f} s")
        for l in sch:
            print(f"  {l['start']:6.2f} s (+{l['late']:.1f})  {l['text']}")
        json.dump(dict(seconds=mv.tl.n / FPS, starts={k: v / FPS for k, v in mv.starts.items()}, lines=sch), open((a.stills or a.out) + '.vo.json', 'w'), indent=1)
    else:
        mv = build(S)
    print(f'{mv.tl.n} frames = {mv.tl.n / FPS:.1f} s')
    for name, k in sorted(mv.starts.items(), key=lambda kv: kv[1]):
        print(f'  {k / FPS:6.2f} s  {name}')
    if a.stills:
        os.makedirs(a.stills, exist_ok=True)
        ks = [int(float(t) * FPS) for t in a.times.split(',')] if a.times else range(0, mv.tl.n, a.every)
        for k in ks:
            mv.still(min(k, mv.tl.n - 1), os.path.join(a.stills, f'{k:05d}.jpg'), a.scale)
    else:
        mv.render(a.out, scale=a.scale, crf=a.crf, preset=a.preset)
        print('wrote', a.out)


if __name__ == '__main__':
    main()

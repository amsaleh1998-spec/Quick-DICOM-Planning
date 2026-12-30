// The parts of the plan that undo / redo covers (see history.ts): implants, curves, rulers, nerves,
// segments, scans and the waxup. Not covered: how the scan is viewed – navigation, window / level,
// 3D thresholds, show / hide, selection – and the orientation of the volume (applying a crop /
// rotation starts a new history).

import type { App, Measurement } from './app';
import { Channel, History } from './history';
import { Implant, reserveImplantIds } from './implant';
import type { Vec2 } from './math';
import type { MeshData } from './meshio';
import { Nerve, reserveNerveIds } from './nerve';
import { Scan, meshId, reserveScanIds } from './scans';
import type { AiLayer, Cut, Segment } from './segment';
import type { Affine } from './affine';
import type { FollowUp } from './timeline';
import type { Volume } from './volume';
import type { WaxTooth, Waxup } from './waxup/waxup';

type SavedImplant = Omit<Implant, 'hidden' | 'abutmentHidden' | 'tubeHidden' | 'sleeveHidden'>;
type SavedNerve = Omit<Nerve, 'visible'>;
type SavedSegment = Omit<Segment, 'visible' | 'voxels' | 'slices'>;
type SavedScan = Omit<Scan, 'mesh' | 'visible'>;

function implants(app: App): Channel {
  // show / hide is not part of the history: remembered per implant across undo / redo
  const vis = new Map<number, { hidden: boolean; abutmentHidden: boolean; tubeHidden: boolean; sleeveHidden: boolean }>();
  return {
    label: 'implants',
    key: () => JSON.stringify(app.implants.map(({ hidden: _h, abutmentHidden: _a, tubeHidden: _t, sleeveHidden: _s, ...rest }): SavedImplant => rest)),
    restore(key) {
      for (const i of app.implants) vis.set(i.id, { hidden: i.hidden, abutmentHidden: i.abutmentHidden, tubeHidden: !!i.tubeHidden, sleeveHidden: !!i.sleeveHidden });
      const list = JSON.parse(key) as SavedImplant[];
      app.implants = list.map((i) => ({ ...i, hidden: vis.get(i.id)?.hidden ?? false, abutmentHidden: vis.get(i.id)?.abutmentHidden ?? false, tubeHidden: vis.get(i.id)?.tubeHidden ?? false, sleeveHidden: vis.get(i.id)?.sleeveHidden ?? false }));
      reserveImplantIds(Math.max(0, ...app.implants.map((i) => i.id)));
      if (!app.implantById(app.selectedId)) app.selectedId = null;
      if (app.placing) app.placing = null;
      app.followSelected();
      app.changed();
    },
  };
}

function curves(app: App): Channel {
  return {
    label: 'panoramic curve',
    key: () => JSON.stringify(app.curves.map((c) => [c.id, c.name, c.curve.ctrl])),
    restore: (key) => app.restoreCurveList(JSON.parse(key) as [number, string, Vec2[]][]),
  };
}

function measurements(app: App): Channel {
  return {
    label: 'measurement',
    // a ruler with only its first point is not a step yet
    key: () => JSON.stringify(app.measurements.filter((m) => m.id !== app.pendingMeasurement?.m.id)),
    restore: (key) => app.setMeasurements(JSON.parse(key) as Measurement[]),
  };
}

function nerves(app: App): Channel {
  return {
    label: 'nerve',
    key: () => JSON.stringify(app.nerves.map(({ visible: _v, ...rest }): SavedNerve => rest)),
    restore(key) {
      const vis = new Map(app.nerves.map((n) => [n.id, n.visible]));
      app.nerves = (JSON.parse(key) as SavedNerve[]).map((n) => ({ ...n, visible: vis.get(n.id) ?? true }));
      reserveNerveIds(Math.max(0, ...app.nerves.map((n) => n.id)));
      if (!app.activeNerve()) {
        app.activeNerveId = null;
        if (app.segTool === 'nerve') app.segTool = null;
      }
      app.changed();
    },
  };
}

function segments(app: App): Channel {
  // automatic segmentation results are large: kept by reference, named by a token in the key
  const layers = new Map<number, AiLayer>();
  const tokens = new WeakMap<AiLayer, number>();
  let nextToken = 1;
  const token = (a: AiLayer | null) => {
    if (!a) return 0;
    let t = tokens.get(a);
    if (!t) {
      t = nextToken++;
      tokens.set(a, t);
      layers.set(t, a);
    }
    return t;
  };
  type State = { s: SavedSegment[]; c: Cut[]; ai: number };
  // what the label voxels depend on (name, colour and opacity changes need no rebuild)
  const structure = (st: State) => JSON.stringify([st.s.map((g) => [g.id, g.seeds, g.ai ?? null]), st.c, st.ai]);
  const state = (): State => ({
    s: app.seg.segments.map(({ visible: _v, voxels: _n, slices: _s, ...rest }) => rest),
    c: app.seg.cuts,
    ai: token(app.seg.ai),
  });
  return {
    label: 'segmentation',
    key: () => JSON.stringify(state()),
    restore(key) {
      const st = JSON.parse(key) as State;
      const seg = app.seg;
      const vis = new Map(seg.segments.map((g) => [g.id, g.visible]));
      const inSlices = new Map(seg.segments.map((g) => [g.id, g.slices]));
      if (structure(st) === structure(state())) {
        for (const saved of st.s) {
          const g = seg.segmentById(saved.id);
          if (!g) continue;
          g.name = saved.name;
          g.color = saved.color;
          if (saved.opacity === undefined) delete g.opacity;
          else g.opacity = saved.opacity;
        }
        app.changed();
      } else {
        const ai = st.ai ? layers.get(st.ai) ?? null : null;
        const list: Segment[] = st.s
          .filter((g) => !g.ai || ai)
          .map((g) => {
            const out: Segment = { ...g, visible: vis.get(g.id) ?? true, voxels: 0 };
            const sl = inSlices.get(g.id);
            if (sl !== undefined) out.slices = sl;
            return out;
          });
        seg.restore(list, st.c);
        seg.setAi(ai);
        app.rebuildSegments('Updating segmentation…');
      }
      if (!seg.segmentById(app.activeSegId)) {
        app.activeSegId = null;
        if (app.segTool === 'grow') app.segTool = null;
      }
    },
  };
}

function scans(app: App): Channel {
  // meshes are kept by reference (by mesh id), so a deleted scan can come back and an edited
  // mesh (replaced, never changed in place) can be undone
  const meshes = new Map<number, MeshData>();
  return {
    label: 'scan',
    key() {
      for (const s of app.scans) meshes.set(meshId(s.mesh), s.mesh);
      return JSON.stringify(app.scans.map(({ mesh, visible: _v, ...rest }) => ({ ...rest, meshRef: meshId(mesh) })));
    },
    restore(key) {
      const old = new Map(app.scans.map((s) => [s.id, s]));
      app.scans = (JSON.parse(key) as (SavedScan & { meshRef: number })[])
        .filter((m) => meshes.has(m.meshRef))
        .map(({ meshRef, ...m }) => {
          const mesh = meshes.get(meshRef)!;
          const s = old.get(m.id);
          if (s) return Object.assign(s, m, { mesh });
          return { ...m, mesh, visible: true };
        });
      reserveScanIds(Math.max(0, ...app.scans.map((s) => s.id)));
      if (!app.scans.some((s) => s.id === app.activeScanId)) app.activeScanId = null;
      app.changed();
    },
  };
}

function waxup(app: App): Channel {
  // sculpted shapes are kept by reference: every stroke works on a fresh copy (see beginGeometryEdit)
  const shapes = new Map<number, { pos: Float32Array; idx: Uint32Array }>();
  type Saved = { teeth: [number, number, Affine][]; placement: Waxup['placement']; abrasion: Waxup['abrasion'] };
  return {
    label: 'waxup',
    key() {
      const m = app.wax.model;
      for (const t of m.teeth) if (t.geo) shapes.set(t.geo, { pos: t.pos, idx: t.idx });
      const st: Saved = { teeth: m.teeth.map((t) => [t.fdi, t.geo, t.T]), placement: m.placement, abrasion: m.abrasion };
      return JSON.stringify(st);
    },
    restore(key) {
      const m = app.wax.model;
      const st = JSON.parse(key) as Saved;
      const old = new Map(m.teeth.map((t) => [t.fdi, t]));
      m.teeth = st.teeth
        .filter(([fdi, geo]) => m.lib?.teeth.has(fdi) && (!geo || shapes.has(geo)))
        .map(([fdi, geo, T]) => {
          const tpl = m.template(fdi);
          const t: WaxTooth = old.get(fdi) ?? { fdi, jaw: tpl.jaw, pos: tpl.pos, idx: tpl.idx, T, geo };
          t.T = T;
          t.geo = geo;
          const sh = geo ? shapes.get(geo)! : null;
          t.pos = sh ? sh.pos : tpl.pos;
          t.idx = sh ? sh.idx : tpl.idx;
          t.ver = (t.ver ?? 0) + 1;
          return t;
        });
      m.placement = st.placement;
      m.abrasion = { ...{ anterior: 0, posterior: 0 }, ...st.abrasion };
      if (!m.tooth(app.wax.selected)) app.wax.selected = null;
      app.changed();
    },
  };
}

function guide(app: App): Channel {
  return {
    label: 'surgical guide',
    key: () => JSON.stringify(app.guidePlan),
    restore(key) {
      app.guidePlan = JSON.parse(key);
      app.onGuideRestored();
      app.changed();
    },
  };
}

function timeline(app: App): Channel {
  // the CBCTs themselves are kept by reference: a removed follow-up can come back
  const vols = new Map<number, Volume>();
  type Saved = { list: (Omit<FollowUp, 'vol'> & { volRef: number })[]; order: number[]; name: string | null };
  return {
    label: 'timeline',
    key() {
      const t = app.times;
      for (const f of t.followUps) vols.set(f.vol.id, f.vol);
      const st: Saved = { list: t.followUps.map(({ vol, ...f }) => ({ ...f, volRef: vol.id })), order: t.order, name: t.baseName };
      return JSON.stringify(st);
    },
    restore(key) {
      const st = JSON.parse(key) as Saved;
      app.times.restore(
        st.list.filter((f) => vols.has(f.volRef)).map(({ volRef, ...f }) => ({ ...f, vol: vols.get(volRef)! })),
        st.order,
        st.name,
      );
      app.changed();
    },
  };
}

export function planHistory(app: App): History {
  return new History({
    guide: guide(app),
    implants: implants(app),
    curves: curves(app),
    measurements: measurements(app),
    nerves: nerves(app),
    segments: segments(app),
    scans: scans(app),
    waxup: waxup(app),
    timeline: timeline(app),
  });
}

// The library creator's library: open a library file, write it again unchanged, merge another into
// it with conflicts (keep / replace / both), and the abutments in their implants' file frame.
import { describe, expect, it } from 'vitest';
import { makeTestImplantLibrary } from '../../scripts/make-test-implant-library.mjs';
import { readLibraryFile } from '../../src/implantLibrary';
import { NO_CORRECTIONS } from '../../src/libraryMesh';
import { writeZip } from '../../src/zip';
import {
  CLibrary,
  Conflict,
  Resolution,
  abutmentEntry,
  abutmentPositions,
  contents,
  countOf,
  fromLibraryFile,
  labelOf,
  libraryFileEntries,
  mergeLibrary,
  nextVersion,
  problems,
  removeSize,
  sizeMeasure,
  uid,
} from '../../src/creator/model';

const asFile = (bytes: Uint8Array, name = 'lib.qdplib') => new File([bytes as BlobPart], name);
const open = async (bytes: Uint8Array): Promise<CLibrary> => {
  const f = await readLibraryFile(asFile(bytes));
  return fromLibraryFile(f.index, f.files, f.name);
};
const save = async (lib: CLibrary, version: number) => {
  const { entries } = await libraryFileEntries(lib, version);
  return new Uint8Array(await (await writeZip(entries)).arrayBuffer());
};

describe('open and save', () => {
  it('a library file opened and saved again holds the same catalogue, a version higher', async () => {
    const bytes = makeTestImplantLibrary({ library: 3 });
    const before = await readLibraryFile(asFile(bytes));
    const lib = await open(bytes);
    expect(lib.base).toBe(3);
    expect(problems(lib)).toEqual([]);
    const v = nextVersion(lib, 2);
    expect(v).toBe(4);
    const after = await readLibraryFile(asFile(await save(lib, v)));
    expect(after.summary.library).toBe(4);
    expect(after.index.brands.map((b) => b.name)).toEqual(before.index.brands.map((b) => b.name));
    for (let i = 0; i < before.index.brands.length; i++)
      for (let j = 0; j < before.index.brands[i].systems.length; j++) {
        const a = before.index.brands[i].systems[j], b = after.index.brands[i].systems[j];
        expect(b.name).toBe(a.name);
        expect(b.sizes.map((s) => s.label)).toEqual(a.sizes.map((s) => s.label));
        // measured again from the meshes: as the generator measured them (1/500 mm steps)
        for (let k = 0; k < a.sizes.length; k++)
          for (const key of ['zp', 'len', 'dia', 'apex', 'top'] as const) expect(Math.abs(b.sizes[k][key] - a.sizes[k][key])).toBeLessThan(0.005);
        expect(b.abutments?.map((x) => [x.name, x.sizes, x.angle, x.gingiva])).toEqual(a.abutments?.map((x) => [x.name, x.sizes, x.angle, x.gingiva]));
        for (let k = 0; k < (a.abutments?.length ?? 0); k++) {
          expect(b.abutments![k].top).toBeCloseTo(a.abutments![k].top, 2);
          for (let c = 0; c < 3; c++) {
            expect(b.abutments![k].axis.p[c]).toBeCloseTo(a.abutments![k].axis.p[c], 2);
            expect(b.abutments![k].axis.d[c]).toBeCloseTo(a.abutments![k].axis.d[c], 3);
          }
        }
      }
  });

  it('the checks: empty library, duplicate names, abutments that fit nothing', async () => {
    expect(problems({ ranges: [], base: 0 })).toEqual(['The library has no implants yet.']);
    const lib = await open(makeTestImplantLibrary());
    const sys = lib.ranges[0].systems.find((s) => s.abutments.length)!;
    sys.sizes[1].label = labelOf(sys.sizes[0]);
    sys.abutments[1].name = sys.abutments[0].name;
    const angled = sys.abutments.find((a) => a.fits)!;
    for (const s of sys.sizes.filter((z) => angled.fits!.includes(z.uid))) removeSize(sys, s);
    const p = problems(lib);
    expect(p.some((x) => /two sizes are called/.test(x))).toBe(true);
    expect(p.some((x) => /two abutments are called/.test(x))).toBe(true);
    expect(p.some((x) => /it fits no size/.test(x))).toBe(true);
  });
});

describe('merge', () => {
  it('new ranges and systems come in; the same size or abutment asks: keep, replace, keep both', async () => {
    const lib = await open(makeTestImplantLibrary({ library: 2 }));
    const other = await open(makeTestImplantLibrary({ library: 5 }));
    // the other library: one size changed (a mark in its mesh) and one new system
    const sysO = other.ranges[0].systems.find((s) => s.abutments.length)!;
    const marked = sysO.sizes[0];
    marked.mesh = { pos: marked.mesh.pos.map((v) => v * 1.0) as Float32Array, idx: marked.mesh.idx };
    (marked as { source: string }).source = 'other';
    other.ranges[0].systems.push({ uid: uid(), name: 'Extra', sizes: [{ ...sysO.sizes[1], uid: uid() }], abutments: [], sleeves: [] });
    const before = countOf(lib);
    const asked: Conflict[] = [];
    // sizes: the first replaced, the second kept twice, the rest kept; abutments: both kept twice
    let sizeN = 0;
    const decide = async (c: Conflict): Promise<Resolution> => {
      asked.push(c);
      if (c.kind === 'abutment') return 'both';
      if (c.kind !== 'size') return 'keep';
      sizeN++;
      if (c.system !== sysO.name) return 'keep';
      return sizeN === 1 ? 'replace' : sizeN === 2 ? 'both' : 'keep';
    };
    const n = await mergeLibrary(lib, other, decide);
    const after = countOf(lib);
    const sys = lib.ranges[0].systems.find((s) => s.name === sysO.name)!;
    // every size and abutment of the other library was asked about
    expect(asked.filter((c) => c.kind === 'abutment').map((c) => c.name)).toEqual(sysO.abutments.map((a) => a.name));
    expect(asked.filter((c) => c.kind === 'size').length).toBe(countOf(other).sizes - 1);
    expect(after.systems).toBe(before.systems + 1);
    expect(after.sizes).toBe(before.sizes + 1 /* kept both */ + 1 /* Extra */);
    expect(after.abutments).toBe(before.abutments + sysO.abutments.length);
    expect(n.replaced).toBe(1);
    expect(sys.sizes[0].source).toBe('other'); // replaced
    expect(sys.sizes.map(labelOf)).toContain(`${labelOf(sysO.sizes[1])} (2)`);
    expect(sys.abutments.map((a) => a.name)).toContain(`${sysO.abutments[0].name} (2)`);
    // the incoming abutment with a size list fits the merged system's sizes of those labels
    const inAngled = sys.abutments.find((a) => a.name === `${sysO.abutments.find((x) => x.fits)!.name} (2)`)!;
    const labels = inAngled.fits!.map((u) => labelOf(sys.sizes.find((z) => z.uid === u)!));
    expect(labels.sort()).toEqual(abutmentEntry(sysO.abutments.find((x) => x.fits)!, sysO).sizes!.sort());
    expect(lib.base).toBe(5);
    expect(nextVersion(lib, 3)).toBe(6);
    expect(problems(lib)).toEqual([]);
  });

  it('“apply to all” is the caller’s: one answer for every conflict', async () => {
    const lib = await open(makeTestImplantLibrary());
    const other = await open(makeTestImplantLibrary());
    const before = countOf(lib);
    const n = await mergeLibrary(lib, other, async () => 'keep');
    expect(countOf(lib)).toEqual(before);
    expect(n.kept).toBe(before.sizes + before.abutments + before.sleeves + before.pins);
  });
});

describe('abutments in their implants’ file frame', () => {
  it('take the corrections and the platform of the size they are checked against', async () => {
    const lib = await open(makeTestImplantLibrary());
    const sys = lib.ranges[0].systems.find((s) => s.abutments.length)!;
    const size = sys.sizes[0];
    const ab = sys.abutments[0];
    const seated = abutmentEntry(ab, sys);
    // the same pair as a file 2 mm lower and upside down: both meshes moved the same way
    const shift = (p: ArrayLike<number>) => Float32Array.from(p, (v, i) => (i % 3 === 2 ? -v - 2 : i % 3 === 1 ? -v : v));
    size.mesh = { pos: shift(size.mesh.pos), idx: size.mesh.idx };
    ab.mesh = { pos: shift(ab.mesh.pos), idx: ab.mesh.idx };
    ab.frame = 'file';
    ab.ref = size.uid;
    // unflipped: wrong; flipped: the implant is back (platform at 2 mm) and so is the abutment
    size.corr = { ...NO_CORRECTIONS, flip: true };
    expect(sizeMeasure(size).zp).toBeCloseTo(2, 2);
    const e = abutmentEntry(ab, sys);
    expect(e.top).toBeCloseTo(seated.top, 2);
    for (let c = 0; c < 3; c++) expect(e.axis.p[c]).toBeCloseTo(seated.axis.p[c], 2);
    let zmin = Infinity;
    const pos = abutmentPositions(ab, sys);
    for (let i = 2; i < pos.length; i += 3) zmin = Math.min(zmin, pos[i]);
    expect(zmin).toBeCloseTo(0, 2);
    // and it is written so
    const c = contents(lib)[0].systems.find((s) => s.name === sys.name)!;
    expect(c.abutments[0].entry.top).toBeCloseTo(seated.top, 2);
  });
});

describe('sleeves in the creator', () => {
  it('open, edit and save: entries, fits and shapes come back', async () => {
    const lib = await open(makeTestImplantLibrary({ library: 2 }));
    const sys = lib.ranges[0].systems.find((s) => s.sleeves.length)!;
    expect(sys.sleeves.map((v) => [v.name, v.offsets, !!v.mesh, v.fits?.length ?? null])).toEqual([
      ['Pilot 2.3', [2, 4, 6], false, null],
      ['Guided 5.0', [4, 6], true, 8],
    ]);
    sys.sleeves[0].offsets = [3, 1];
    const again = await open(await save(lib, 3));
    const s2 = again.ranges[0].systems.find((s) => s.sleeves.length)!;
    expect(s2.sleeves[0].offsets).toEqual([1, 3]);
    expect(s2.sleeves[1].mesh!.pos.length).toBe(sys.sleeves[1].mesh!.pos.length);
    expect(s2.sleeves[1].fits!.map((u) => labelOf(s2.sizes.find((z) => z.uid === u)!))).toEqual(sys.sleeves[1].fits!.map((u) => labelOf(sys.sizes.find((z) => z.uid === u)!)));
  });
  it('checks: a bore wider than the outside, no platform distances', async () => {
    const lib = await open(makeTestImplantLibrary());
    const sys = lib.ranges[0].systems.find((s) => s.sleeves.length)!;
    sys.sleeves[0].inner = 5;
    sys.sleeves[1].offsets = [];
    const p = problems(lib);
    expect(p.some((x) => /bore narrower than its outside/.test(x))).toBe(true);
    expect(p.some((x) => /platform distances/.test(x))).toBe(true);
  });
  it('merging asks about the same sleeve too', async () => {
    const lib = await open(makeTestImplantLibrary());
    const other = await open(makeTestImplantLibrary());
    const asked: string[] = [];
    await mergeLibrary(lib, other, async (c) => (asked.push(`${c.kind}:${c.name}`), c.kind === 'sleeve' ? 'both' : 'keep'));
    expect(asked.filter((x) => x.startsWith('sleeve:'))).toEqual(['sleeve:Pilot 2.3', 'sleeve:Guided 5.0']);
    expect(lib.ranges[0].systems.find((s) => s.sleeves.length)!.sleeves.map((v) => v.name)).toEqual(['Pilot 2.3', 'Guided 5.0', 'Pilot 2.3 (2)', 'Guided 5.0 (2)']);
  });
});

describe('anchor pins in the creator', () => {
  it('open, edit, save; checked; merged', async () => {
    const lib = await open(makeTestImplantLibrary());
    const r = lib.ranges[0];
    expect(r.pins.map((p) => [p.name, p.sleeve.offsets])).toEqual([
      ['Fixation 1.5', [2, 3, 4]],
      ['Fixation 2.0', [3, 5]],
    ]);
    r.pins[0].length = 12;
    const again = await open(await save(lib, 3));
    expect(again.ranges[0].pins[0].length).toBe(12);
    r.pins[1].sleeve.inner = 1;
    expect(problems(lib).some((x) => /its sleeve needs a bore at least the pin's diameter/.test(x))).toBe(true);
    const other = await open(makeTestImplantLibrary());
    const asked: string[] = [];
    await mergeLibrary(again, other, async (c) => (asked.push(`${c.kind}:${c.name}`), 'keep'));
    expect(asked.filter((x) => x.startsWith('pin:'))).toEqual(['pin:Fixation 1.5', 'pin:Fixation 2.0']);
  });
});

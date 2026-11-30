// The implant library file and its three writers: the app (src/libraryFormat.ts, used by the
// library creator), the test generator (scripts/make-test-implant-library.mjs) and the build script
// (scripts/make-implant-library.py). Files of format version 1 (before abutments) still read.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TEST_ABUTMENTS, abutmentMesh, makeTestImplantLibrary } from '../../scripts/make-test-implant-library.mjs';
import { abutmentId, modelId, parseSystem, readLibraryFile } from '../../src/implantLibrary';
import {
  AbutmentEntry,
  LibraryIndex,
  SizeEntry,
  SystemContent,
  abutmentAxis,
  axisAngle,
  decodeSystem,
  inflateSystem,
  libraryEntries,
  measureImplant,
  parseAbutmentPath,
  parseImplantPath,
} from '../../src/libraryFormat';
import { readStl } from '../../src/meshio';
import { stlBytes } from '../../src/stl';
import { writeZip } from '../../src/zip';

const asFile = (bytes: Uint8Array, name = 'lib.qdplib') => new File([bytes as BlobPart], name);
const flat = (a: number[][]) => Float32Array.from(a.flat());

/** The systems of a library file, decoded (meshes as stored). */
async function contents(bytes: Uint8Array): Promise<{ index: LibraryIndex; systems: SystemContent[] }> {
  const lib = await readLibraryFile(asFile(bytes));
  const systems: SystemContent[] = [];
  for (const b of lib.index.brands)
    for (const s of b.systems) {
      const d = decodeSystem((await inflateSystem(lib.files.get(s.file)!)).buffer as ArrayBuffer);
      systems.push({ range: b.name, name: s.name, sizes: d.sizes, abutments: d.abutments });
    }
  return { index: lib.index as LibraryIndex, systems };
}

describe('implant library format', () => {
  it('a version 1 file (made before abutments) reads unchanged', async () => {
    const v1 = await readLibraryFile(asFile(makeTestImplantLibrary({ format: 1 })));
    const v2 = await readLibraryFile(asFile(makeTestImplantLibrary()));
    expect((v1.index as LibraryIndex).version).toBe(1);
    expect(v1.index.brands[0].systems.every((s) => !s.abutments)).toBe(true);
    // the implants are the same in both
    expect(v1.index.brands[0].systems.map((s) => s.sizes)).toEqual(v2.index.brands[0].systems.map((s) => s.sizes));
    const sys = v1.index.brands[0].systems[0];
    const meshes = parseSystem((await inflateSystem(v1.files.get(sys.file)!)).buffer as ArrayBuffer);
    expect(meshes.size).toBe(sys.sizes.length);
    expect(meshes.get(modelId('Testco', 'Taper TX', '4 × 10 mm'))).toBeTruthy();
  });

  it('a newer format than the app knows is refused with a clear message', async () => {
    const entries = [{ name: 'index.json', data: new TextEncoder().encode(JSON.stringify({ format: 'qdp-implant-library', version: 99, library: 1, brands: [] })) }];
    const bytes = new Uint8Array(await (await writeZip(entries)).arrayBuffer());
    await expect(readLibraryFile(asFile(bytes))).rejects.toThrow(/newer version/);
  });

  it('abutments: in the catalogue with the sizes they fit, their meshes loaded with the system', async () => {
    const lib = await readLibraryFile(asFile(makeTestImplantLibrary()));
    const taper = lib.index.brands[0].systems.find((s) => s.name === 'Taper TX')!;
    expect(taper.abutments!.map((a) => a.name)).toEqual(TEST_ABUTMENTS.map((a) => a.name));
    expect(taper.abutments![0].sizes).toBeNull();
    expect(taper.abutments![1].sizes).toContain('4.5 × 10 mm');
    expect(taper.abutments![1].sizes).not.toContain('4 × 10 mm');
    const meshes = parseSystem((await inflateSystem(lib.files.get(taper.file)!)).buffer as ArrayBuffer);
    const m = meshes.get(abutmentId('Testco', 'Taper TX', 'Angled 17° GH3'))!;
    expect(m.idx.length).toBeGreaterThan(0);
    // seated on the platform: nothing below it
    let zmin = Infinity;
    for (let i = 2; i < m.pos.length; i += 3) zmin = Math.min(zmin, m.pos[i]);
    expect(zmin).toBeCloseTo(0, 2);
  });

  it('the prosthetic axis derived from an abutment mesh is its exact axis', () => {
    for (const [gh, angle] of [[2, 0], [3, 17], [1, 30]]) {
      const a = abutmentMesh(gh, angle);
      const got = abutmentAxis({ pos: flat(a.pos), idx: Uint32Array.from(a.idx.flat()) });
      for (let k = 0; k < 3; k++) {
        expect(got.p[k]).toBeCloseTo(a.axis.p[k], 2);
        expect(got.d[k]).toBeCloseTo(a.axis.d[k], 2);
      }
      expect(axisAngle(got)).toBeCloseTo(angle, 0);
    }
  });

  it('round trip: what the app writes reads back the same', async () => {
    const original = await contents(makeTestImplantLibrary({ library: 4 }));
    const ranges = [{ name: 'Testco', systems: original.systems }];
    const { entries } = await libraryEntries(5, ranges);
    const bytes = new Uint8Array(await (await writeZip(entries)).arrayBuffer());
    const again = await contents(bytes);
    expect(again.index.library).toBe(5);
    expect(again.index.version).toBe(2);
    const strip = (ix: LibraryIndex) => ix.brands.map((b) => ({ ...b, systems: b.systems.map(({ bytes, file, ...s }) => (void bytes, void file, s)) }));
    expect(strip(again.index)).toEqual(strip(original.index));
    for (let i = 0; i < original.systems.length; i++) {
      expect(again.systems[i].sizes.map((s) => s.entry)).toEqual(original.systems[i].sizes.map((s) => s.entry));
      for (let k = 0; k < original.systems[i].sizes.length; k++) expect(again.systems[i].sizes[k].mesh.pos).toEqual(original.systems[i].sizes[k].mesh.pos);
      expect(again.systems[i].abutments.map((a) => a.entry)).toEqual(original.systems[i].abutments.map((a) => a.entry));
    }
  });

  it('measures like the generator (and the script) does', async () => {
    const { systems } = await contents(makeTestImplantLibrary());
    for (const s of systems)
      for (const z of s.sizes) {
        const m = measureImplant(z.mesh.pos, z.entry.L);
        expect(m.len).toBeCloseTo(z.entry.len, 2);
        expect(m.dia).toBeCloseTo(z.entry.dia, 2);
        expect(m.apex).toBeCloseTo(z.entry.apex, 2);
        expect(m.top).toBeCloseTo(z.entry.top, 2);
      }
  });

  it('file names: range, system and size from the folder layout; abutment angulation and gingival height', () => {
    expect(parseImplantPath('Libs/Testco/Implants/Taper TX/RC 4.1 x 10 mm.stl')).toEqual({ range: 'Testco', system: 'Taper TX', prefix: 'RC', d: 4.1, L: 10 });
    expect(parseImplantPath('Taper TX/3,5 x 8 mm.stl')).toEqual({ range: '', system: 'Taper TX', prefix: '', d: 3.5, L: 8 });
    expect(parseImplantPath('notes.stl')).toBeNull();
    expect(parseAbutmentPath('Testco/Abutments/Taper TX/RC/Angled 17° GH3.stl')).toEqual({ range: 'Testco', system: 'Taper TX', prefix: 'RC', name: 'Angled 17° GH3', angle: 17, gingiva: 3 });
    expect(parseAbutmentPath('Testco/Abutments/Taper TX/Straight GH 2.5.stl')).toMatchObject({ prefix: null, angle: null, gingiva: 2.5 });
  });
});

// ---- the Python build script writes the same library -------------------------------------------

let hasNumpy = false;
try {
  execFileSync('python3', ['-c', 'import numpy'], { stdio: 'ignore' });
  hasNumpy = true;
} catch {
  /* no Python with numpy: the CI installs it */
}

describe.runIf(hasNumpy)('scripts/make-implant-library.py', () => {
  it('builds from STL files what the app builds from them', async () => {
    // a folder tree as the script (and the creator's file-name reading) expects
    const root = mkdtempSync(join(tmpdir(), 'qdp-lib-'));
    const { systems } = await contents(makeTestImplantLibrary());
    const taper = systems.find((s) => s.name === 'Taper TX')!;
    const stl = (pos: ArrayLike<number>, idx: ArrayLike<number>) => {
      const soup = new Float32Array(idx.length * 3);
      for (let i = 0; i < idx.length; i++) for (let k = 0; k < 3; k++) soup[i * 3 + k] = pos[idx[i] * 3 + k];
      return stlBytes(soup, 'test');
    };
    const files: { path: string; bytes: Uint8Array }[] = [];
    // two platform lines: NC for Ø 3.5, RC for Ø 4.5
    for (const z of taper.sizes.filter((s) => s.entry.L === 10 && (s.entry.d === 3.5 || s.entry.d === 4.5)))
      files.push({ path: `Testco/Implants/Taper TX/${z.entry.d === 3.5 ? 'NC' : 'RC'} ${z.entry.d} x 10 mm.stl`, bytes: stl(z.mesh.pos, z.mesh.idx) });
    const straight = abutmentMesh(2, 0), angled = abutmentMesh(3, 17);
    files.push({ path: 'Testco/Abutments/Taper TX/Straight GH2.stl', bytes: stl(flat(straight.pos), straight.idx.flat()) });
    files.push({ path: 'Testco/Abutments/Taper TX/RC/Angled 17° GH3.stl', bytes: stl(flat(angled.pos), angled.idx.flat()) });
    for (const f of files) {
      mkdirSync(join(root, f.path, '..'), { recursive: true });
      writeFileSync(join(root, f.path), f.bytes);
    }
    const out = join(root, 'out.qdplib');
    execFileSync('python3', ['scripts/make-implant-library.py', root, out, '--library-version', '3'], { stdio: 'ignore' });
    const py = await contents(new Uint8Array(readFileSync(out)));

    // the app, from the same files: read, measure, abutment axis and fit by the file names
    const sizes: { entry: SizeEntry; mesh: { pos: Float32Array; idx: Uint32Array } }[] = [];
    for (const f of files.filter((f) => f.path.includes('/Implants/'))) {
      const m = readStl(f.bytes.slice().buffer as ArrayBuffer);
      const p = parseImplantPath(f.path)!;
      sizes.push({ entry: { label: `${p.prefix} ${p.d} × ${p.L} mm`, prefix: p.prefix, d: p.d, L: p.L, ...measureImplant(m.pos, p.L) }, mesh: m });
    }
    const abutments: AbutmentEntry[] = files
      .filter((f) => f.path.includes('/Abutments/'))
      .map((f) => {
        const m = readStl(f.bytes.slice().buffer as ArrayBuffer);
        const p = parseAbutmentPath(f.path);
        const axis = abutmentAxis(m);
        let top = -Infinity;
        for (let i = 2; i < m.pos.length; i += 3) top = Math.max(top, m.pos[i]);
        return { name: p.name, sizes: p.prefix ? sizes.filter((s) => s.entry.prefix === p.prefix).map((s) => s.entry.label) : null, angle: p.angle ?? axisAngle(axis), gingiva: p.gingiva, top: Math.round(top * 1000) / 1000, axis };
      });

    const pySys = py.index.brands[0].systems[0];
    expect(py.index.version).toBe(2);
    expect(py.index.library).toBe(3);
    expect(pySys.name).toBe('Taper TX');
    expect(pySys.sizes.map((s) => s.label)).toEqual(sizes.map((s) => s.entry.label));
    for (let i = 0; i < sizes.length; i++)
      for (const k of ['zp', 'len', 'dia', 'apex', 'top', 'd', 'L'] as const) expect(pySys.sizes[i][k]).toBeCloseTo(sizes[i].entry[k], 2);
    expect(pySys.abutments!.map((a) => a.name).sort()).toEqual(abutments.map((a) => a.name).sort());
    for (const a of abutments) {
      const p = pySys.abutments!.find((x) => x.name === a.name)!;
      expect(p.sizes).toEqual(a.sizes);
      expect(p.angle).toBeCloseTo(a.angle!, 1);
      expect(p.gingiva).toBe(a.gingiva);
      expect(p.top).toBeCloseTo(a.top, 2);
      for (let k = 0; k < 3; k++) {
        expect(p.axis.p[k]).toBeCloseTo(a.axis.p[k], 2);
        expect(p.axis.d[k]).toBeCloseTo(a.axis.d[k], 2);
      }
    }
    // and its abutment meshes come out of the app's reader in the platform frame
    const meshes = parseSystem((await inflateSystem(py.systems[0] ? (await readLibraryFile(asFile(new Uint8Array(readFileSync(out))))).files.get(pySys.file)! : new Uint8Array())).buffer as ArrayBuffer);
    expect(meshes.get(abutmentId('Testco', 'Taper TX', 'Straight GH2'))).toBeTruthy();
  });
});

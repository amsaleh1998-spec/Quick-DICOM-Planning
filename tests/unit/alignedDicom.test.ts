// The CBCTs of a timeline exported as DICOM in the open one's coordinates and read back: the same place
// has the same value in each – on one grid at the same voxel, with the original voxels at the same
// patient position.
import { describe, expect, it } from 'vitest';
import { type Affine, applyV, axisAngle, compose, fromRot, invert } from '../../src/affine';
import { alignedDescription, asPatientOf, commonBox, commonFrame, inPlace, onGrid, otherPatientData } from '../../src/alignedDicom';
import { loadDicomFiles } from '../../src/dicom';
import { type DicomExportOptions, type DicomSource, dicomFiles } from '../../src/dicomWrite';
import type { Vec3 } from '../../src/math';
import { Volume, type VolumeInfo, applyAffine } from '../../src/volume';

/** Made-up anatomy: a smooth field over the open CBCT's world (mm). */
const field = (p: Vec3) => 400 + 300 * Math.sin(p[0] / 5) + 250 * Math.cos(p[1] / 6) + 200 * Math.sin(p[2] / 4 + p[0] / 9);
const make = (dims: Vec3, sp: Vec3, info: Partial<VolumeInfo>, value: (w: Vec3) => number) => {
  const d = new Int16Array(dims[0] * dims[1] * dims[2]);
  let o = 0;
  for (let k = 0; k < dims[2]; k++) for (let j = 0; j < dims[1]; j++) for (let i = 0; i < dims[0]; i++) d[o++] = Math.round(value([i * sp[0], j * sp[1], k * sp[2]]));
  return new Volume(dims, sp, d, { source: 'made up', modality: 'CT', ...info });
};
const uid = (tag: string, value: string) => ({ tag, vr: 'UI', name: tag, value });
// (the open CBCT was itself turned before: its axes are not the patient's)
const TURNED = compose(fromRot([1, 0, 0, 0, 1, 0, 0, 0, 1], [-12, 30, 55]), fromRot(axisAngle([0, 0, 1], 0.2)));
const base = make([50, 44, 36], [0.5, 0.5, 0.6], { patientName: 'Made^Up', patientId: 'A1', birthDate: '19700101', sex: 'F', studyDate: '20240101', seriesDescription: 'First', patientAffine: TURNED, meta: [uid('0020,000D', '1.2.3.1'), uid('0020,0052', '1.2.3.9')] }, field);
// the follow-up: the head turned and shifted, other voxels, partly outside the open one
const T: Affine = compose(fromRot([1, 0, 0, 0, 1, 0, 0, 0, 1], [6, -3, 4]), compose(fromRot(axisAngle([1, 0, 0], 0.17)), fromRot(axisAngle([0, 0, 1], -0.12))));
const later = make([48, 52, 40], [0.4, 0.4, 0.4], { patientName: 'Made^Upp', patientId: 'B7', birthDate: '19700101', sex: 'F', studyDate: '20240801', seriesDescription: 'Second', patientAffine: fromRot([1, 0, 0, 0, 1, 0, 0, 0, 1], [500, 500, 500]), meta: [uid('0020,000D', '1.2.3.2'), uid('0020,0052', '1.2.3.8')] }, (w) => field(applyV(T, w)));
const both = [{ vol: base, T: null }, { vol: later, T }];

async function read(src: DicomSource, opts: DicomExportOptions = {}) {
  const files: File[] = [];
  for await (const f of dicomFiles(src, opts)) files.push(new File([f.data as BlobPart], f.name));
  return loadDicomFiles(files, () => {});
}
const tag = (v: Volume, t: string) => v.info.meta!.find((m) => m.tag === t)?.value;
const patientOf = (v: Volume, i: number, j: number, k: number) => applyAffine(v.info.patientAffine!, [i * v.spacing[0], j * v.spacing[1], k * v.spacing[2]]);
/** The value the anatomy has at a patient position. */
const truth = (p: Vec3) => field(applyV(invert(TURNED), p));

describe('aligned CBCTs as DICOM', () => {
  it('on one grid: the same voxel is the same place in each, and the open CBCT’s voxels are untouched', async () => {
    const box = commonBox(base, both, 'all');
    // it holds the open CBCT and every corner of the other
    expect(Math.max(...box.from)).toBeLessThanOrEqual(0);
    for (const c of later.corners()) {
      const w = applyV(T, c);
      for (let a = 0; a < 3; a++) {
        expect(w[a]).toBeGreaterThan((box.from[a] - 0.01) * base.spacing[a]);
        expect(w[a]).toBeLessThan((box.from[a] + box.dims[a] - 1 + 0.01) * base.spacing[a]);
      }
    }
    const frameUid = commonFrame(base);
    const [a, b] = [await read(onGrid(base, both[0], box), { frameUid }), await read(onGrid(base, both[1], box), { frameUid })];
    expect(a.dims).toEqual(box.dims);
    expect(b.dims).toEqual(a.dims);
    expect(b.spacing).toEqual(a.spacing);
    b.info.patientAffine!.forEach((x, i) => expect(x).toBeCloseTo(a.info.patientAffine![i], 6));
    let inBase = 0, inLater = 0, worst = 0;
    for (let k = 0, o = 0; k < a.nz; k++)
      for (let j = 0; j < a.ny; j++)
        for (let i = 0; i < a.nx; i++, o++) {
          const [x, y, z] = [i + box.from[0], j + box.from[1], k + box.from[2]];
          const inside = x >= 0 && y >= 0 && z >= 0 && x < base.nx && y < base.ny && z < base.nz;
          if (a.data[o] !== (inside ? base.data[x + base.nx * (y + base.ny * z)] : Math.max(base.min, -1000))) throw new Error(`voxel ${i} ${j} ${k} of the open CBCT changed`);
          if (inside) inBase++;
          const w = applyV(invert(T), [x * base.spacing[0], y * base.spacing[1], z * base.spacing[2]]);
          if (w.every((v, c) => v > 0.01 && v < later.extent[c] - 0.01)) {
            inLater++;
            worst = Math.max(worst, Math.abs(b.data[o] - truth(patientOf(b, i, j, k))));
          }
        }
    expect(inBase).toBe(base.data.length);
    expect(inLater).toBeGreaterThan(20_000);
    expect(worst).toBeLessThan(8); // (of a range of 1500: rounding and interpolation)
    // the same coordinates by name too; each its own study
    for (const v of [a, b]) expect(tag(v, '0020,0052')).toBe('1.2.3.9');
    expect([tag(a, '0020,000D'), tag(b, '0020,000D')]).toEqual(['1.2.3.1', '1.2.3.2']);
    expect(tag(a, '0020,000E')).not.toBe(tag(b, '0020,000E'));
    expect([a.info.studyDate, b.info.studyDate]).toEqual(['20240101', '20240801']);
  });

  it('only what the open CBCT shows: exactly its own grid', async () => {
    const box = commonBox(base, both, 'open');
    expect(box).toEqual({ from: [0, 0, 0], dims: base.dims });
    const b = await read(onGrid(base, both[1], box));
    b.info.patientAffine!.forEach((x, i) => expect(x).toBeCloseTo(TURNED[i], 6));
  });

  it('original voxels: none changes, the position does', async () => {
    const b = await read(inPlace(base, both[1]));
    expect(b.data.length).toBe(later.data.length);
    expect([b.min, b.max]).toEqual([later.min, later.max]);
    let worst = 0;
    for (let k = 0; k < b.nz; k += 3) for (let j = 0; j < b.ny; j += 3) for (let i = 0; i < b.nx; i += 3) worst = Math.max(worst, Math.abs(b.data[i + b.nx * (j + b.ny * k)] - truth(patientOf(b, i, j, k))));
    expect(worst).toBeLessThan(1);
    // … and the open CBCT stays where it is
    expect(inPlace(base, both[0]).info.patientAffine).toEqual(TURNED);
  });

  it('files them under one patient when asked, and names the time point', () => {
    expect(otherPatientData(base.info, later.info)).toBe(true);
    const one = asPatientOf(base.info, later.info);
    expect([one.patientName, one.patientId, one.studyDate]).toEqual(['Made^Up', 'A1', '20240801']);
    expect(otherPatientData(base.info, one)).toBe(false);
    expect(alignedDescription('T1', false, later.info)).toBe('T1 aligned - Second (Quick DICOM Planning)');
    const long = alignedDescription('After the operation, 6 months, control', false, { ...later.info, seriesDescription: 'x'.repeat(80) });
    expect(long.length).toBeLessThanOrEqual(64);
    expect(long).toMatch(/\(Quick DICOM Planning\)$/);
  });
});

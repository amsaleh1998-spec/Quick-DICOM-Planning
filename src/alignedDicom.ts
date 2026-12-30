// The CBCTs of a timeline as DICOM series that lie on each other in other software: every one in the
// open CBCT's patient coordinates, as aligned. Two ways:
//
// - One grid for all: every CBCT sampled on the open one's axes and voxel size, over the same box – the
//   same image number shows the same place, so they match also in software that does not look at the
//   images' position and direction. The open CBCT's own voxels lie on that grid and are copied as they are.
// - The original voxels: nothing is resampled, only the position and direction written in the files change.
//
// Grey values stay each scan's own (the app only matches them for showing). No page access (tests).

import { IDENTITY, type Affine, applyV, invert } from './affine';
import { type DicomSource, metaValue, newUid, slicesOf } from './dicomWrite';
import type { Vec3 } from './math';
import { type Volume, type VolumeInfo, composeAffine, trilinear } from './volume';

/** A CBCT and where it is: its world -> the open CBCT's (null: it is the open one). */
export interface Placed {
  vol: Volume;
  T: Affine | null;
}

/** A box on the open CBCT's voxel grid: its first voxel (may be negative) and size. */
export interface VoxelBox {
  from: Vec3;
  dims: Vec3;
}

/** The open CBCT's own box, or the one that holds all of `all` as well. */
export function commonBox(base: Volume, all: Placed[], area: 'open' | 'all'): VoxelBox {
  const lo: Vec3 = [0, 0, 0], hi: Vec3 = [base.nx - 1, base.ny - 1, base.nz - 1];
  if (area === 'all')
    for (const p of all) {
      if (!p.T) continue;
      for (const c of p.vol.corners()) {
        const w = applyV(p.T, c);
        for (let a = 0; a < 3; a++) {
          const i = w[a] / base.spacing[a];
          // (a corner that lies on a voxel up to rounding does not add another)
          lo[a] = Math.min(lo[a], Math.floor(i + 1e-3));
          hi[a] = Math.max(hi[a], Math.ceil(i - 1e-3));
        }
      }
    }
  return { from: lo, dims: [0, 1, 2].map((a) => hi[a] - lo[a] + 1) as Vec3 };
}

/** The grey value written where a CBCT shows nothing: air. */
const air = (v: Volume) => Math.max(v.min, Math.min(-1000, v.max));

/** A CBCT on the box's voxels. */
export function onGrid(base: Volume, p: Placed, box: VoxelBox): DicomSource {
  const [nx, ny, nz] = box.dims, sp = base.spacing, { vol } = p;
  const out = new Int16Array(nx * ny);
  const bg = air(vol);
  const origin = [0, 1, 2].map((a) => box.from[a] * sp[a]) as Vec3;
  const shift: Affine = [1, 0, 0, origin[0], 0, 1, 0, origin[1], 0, 0, 1, origin[2]];
  const info: VolumeInfo = { ...vol.info, patientAffine: composeAffine(base.info.patientAffine ?? IDENTITY, shift) };
  let slice: (k: number) => Int16Array;
  if (!p.T) {
    // the open CBCT: its voxels as they are, air around them
    const [fx, fy, fz] = box.from;
    slice = (k) => {
      out.fill(bg);
      const z = k + fz;
      if (z < 0 || z >= vol.nz) return out;
      for (let j = Math.max(0, -fy); j < ny && j + fy < vol.ny; j++) {
        const from = Math.max(0, fx), to = Math.min(vol.nx, fx + nx);
        const o = vol.nx * (j + fy + vol.ny * z);
        out.set(vol.data.subarray(o + from, o + to), nx * j + from - fx);
      }
      return out;
    };
  } else {
    const M = invert(p.T), s = vol.spacing;
    // steps in the CBCT's own voxels along the box's axes, and where its first voxel is
    const step = (a: number) => [0, 1, 2].map((r) => (M[r * 4 + a] * sp[a]) / s[r]);
    const di = step(0), dj = step(1), dk = step(2);
    const o0 = applyV(M, origin).map((v, r) => v / s[r]);
    const { data, nx: X, ny: Y, nz: Z } = vol;
    slice = (k) => {
      let o = 0;
      for (let j = 0; j < ny; j++) {
        const x = o0[0] + dj[0] * j + dk[0] * k, y = o0[1] + dj[1] * j + dk[1] * k, z = o0[2] + dj[2] * j + dk[2] * k;
        for (let i = 0; i < nx; i++) out[o++] = Math.round(trilinear(data, X, X * Y, X - 1, Y - 1, Z - 1, x + di[0] * i, y + di[1] * i, z + di[2] * i, bg));
      }
      return out;
    };
  }
  return { nx, ny, nz, spacing: [...sp] as Vec3, info, slice };
}

/** A CBCT's own voxels, placed in the open CBCT's patient coordinates. */
export function inPlace(base: Volume, p: Placed): DicomSource {
  const A = base.info.patientAffine;
  const info: VolumeInfo = { ...p.vol.info, patientAffine: p.T ? composeAffine(A ?? IDENTITY, p.T) : A };
  return { ...slicesOf(p.vol), info };
}

/** The frame of reference all of them share: the open CBCT's (a new one when it has none). */
export const commonFrame = (base: Volume) => metaValue(base.info, '0020,0052') ?? newUid();

const WHO = ['patientName', 'patientId', 'birthDate', 'sex'] as const;

/** Whether a CBCT is filed under another name, ID, date of birth or sex than the open one. */
export const otherPatientData = (base: VolumeInfo, info: VolumeInfo) => WHO.some((k) => (base[k] ?? '').trim() !== (info[k] ?? '').trim());

/** The same scan filed under the open CBCT's patient. */
export function asPatientOf(base: VolumeInfo, info: VolumeInfo): VolumeInfo {
  const out = { ...info };
  for (const k of WHO) out[k] = base[k];
  return out;
}

/** "T1 aligned - CBCT Head (Quick DICOM Planning)": the time point always readable, 64 characters at most. */
export function alignedDescription(label: string, open: boolean, info: VolumeInfo): string {
  const head = `${label}${open ? '' : ' aligned'}`.slice(0, 30), tail = ' (Quick DICOM Planning)';
  const own = info.seriesDescription?.trim() || 'CBCT';
  return `${head} - ${own.slice(0, 64 - head.length - 3 - tail.length).trim()}${tail}`;
}

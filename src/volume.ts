import { Frame, Vec3, fromFrame } from './math';

let nextVolumeId = 1;

export interface VolumeInfo {
  /** DICOM person name: Last^First^Middle */
  patientName?: string;
  patientId?: string;
  birthDate?: string;
  sex?: string;
  seriesDescription?: string;
  studyDate?: string;
  modality?: string;
  institution?: string;
  manufacturer?: string;
  model?: string;
  source: string;
  defaultWindow?: { center: number; width: number };
  /** all attributes of the series' first file, for the DICOM tag viewer */
  meta?: import('./dicomMeta').MetaEntry[];
  /**
   * Maps this volume's world coordinates (mm) to the original DICOM patient coordinates
   * (LPS, mm, as in ImagePositionPatient): 3×4 row-major [R | t], p = R·w + t.
   * Missing when the series has no position information (or for the demo phantom).
   */
  patientAffine?: number[];
}

/** Apply a 3×4 row-major affine to a point. */
export function applyAffine(m: number[], p: Vec3): Vec3 {
  return [
    m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3],
    m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7],
    m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11],
  ];
}

/** a ∘ b (first b, then a), both 3×4 row-major. */
export function composeAffine(a: number[], b: number[]): number[] {
  const out = new Array<number>(12);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4; c++) {
      let v = c === 3 ? a[r * 4 + 3] : 0;
      for (let k = 0; k < 3; k++) v += a[r * 4 + k] * b[k * 4 + c];
      out[r * 4 + c] = v;
    }
  }
  return out;
}

/** Determinant of the 3×3 part (negative = mirroring). */
export function affineDet(m: number[]): number {
  return (
    m[0] * (m[5] * m[10] - m[6] * m[9]) - m[1] * (m[4] * m[10] - m[6] * m[8]) + m[2] * (m[4] * m[9] - m[5] * m[8])
  );
}

/**
 * Scalar volume on a regular grid. World coordinates (mm) are simply
 * index * spacing, axes aligned with the patient (LPS: +x = patient left,
 * +y = posterior, +z = superior) after loading.
 */
export class Volume {
  readonly id = nextVolumeId++;
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  readonly spacing: Vec3;
  readonly data: Int16Array;
  min = 0;
  max = 0;
  info: VolumeInfo;

  constructor(dims: [number, number, number], spacing: Vec3, data: Int16Array, info: VolumeInfo) {
    [this.nx, this.ny, this.nz] = dims;
    if (this.nx < 2 || this.ny < 2 || this.nz < 2) throw new Error('Volume needs at least 2 voxels along every axis');
    this.spacing = spacing;
    this.data = data;
    this.info = info;
    this.updateRange();
  }

  updateRange() {
    let mn = 32767;
    let mx = -32768;
    const d = this.data;
    for (let i = 0; i < d.length; i++) {
      const v = d[i];
      if (v < mn) mn = v;
      if (v > mx) mx = v;
    }
    this.min = mn;
    this.max = mx;
  }

  get dims(): [number, number, number] {
    return [this.nx, this.ny, this.nz];
  }

  /** Physical size of the volume (mm, from first to last voxel centre). */
  get extent(): Vec3 {
    return [(this.nx - 1) * this.spacing[0], (this.ny - 1) * this.spacing[1], (this.nz - 1) * this.spacing[2]];
  }

  get center(): Vec3 {
    const e = this.extent;
    return [e[0] / 2, e[1] / 2, e[2] / 2];
  }

  get minSpacing(): number {
    return Math.min(this.spacing[0], this.spacing[1], this.spacing[2]);
  }

  /** The 8 corners of the volume in world coordinates. */
  corners(): Vec3[] {
    const e = this.extent;
    const out: Vec3[] = [];
    for (let i = 0; i < 8; i++) out.push([i & 1 ? e[0] : 0, i & 2 ? e[1] : 0, i & 4 ? e[2] : 0]);
    return out;
  }

  /** Trilinear sample at a world position; returns `bg` outside. */
  sample(p: Vec3, bg = this.min): number {
    const x = p[0] / this.spacing[0];
    const y = p[1] / this.spacing[1];
    const z = p[2] / this.spacing[2];
    return trilinear(this.data, this.nx, this.nx * this.ny, this.nx - 1, this.ny - 1, this.nz - 1, x, y, z, bg);
  }

  /**
   * Threshold separating bone/teeth from soft tissue for 3D rendering:
   * Otsu on the whole histogram (air vs. tissue), then Otsu again above it.
   */
  boneThreshold(): number {
    const d = this.data;
    const bins = 1024;
    const lo = this.min;
    const range = Math.max(1, this.max - this.min);
    const hist = new Float64Array(bins);
    const step = Math.max(1, Math.floor(d.length / 2_000_000));
    for (let i = 0; i < d.length; i += step) hist[Math.min(bins - 1, Math.floor(((d[i] - lo) / range) * bins))]++;
    const otsu = (from: number) => {
      let total = 0;
      let sum = 0;
      for (let b = from; b < bins; b++) {
        total += hist[b];
        sum += b * hist[b];
      }
      let wB = 0;
      let sumB = 0;
      let best = 0;
      let bt = from;
      for (let b = from; b < bins; b++) {
        wB += hist[b];
        if (!wB) continue;
        const wF = total - wB;
        if (!wF) break;
        sumB += b * hist[b];
        const mB = sumB / wB;
        const mF = (sum - sumB) / wF;
        const between = wB * wF * (mB - mF) * (mB - mF);
        if (between > best) {
          best = between;
          bt = b;
        }
      }
      return bt;
    };
    const t1 = otsu(0);
    const t2 = otsu(t1 + 1);
    return lo + ((t2 + 0.5) / bins) * range;
  }

  /** Window from histogram percentiles – CBCT grey values are rarely calibrated HU. */
  autoWindow(): { center: number; width: number } {
    const d = this.data;
    const bins = 4096;
    const lo = this.min;
    const range = Math.max(1, this.max - this.min);
    const hist = new Uint32Array(bins);
    const step = Math.max(1, Math.floor(d.length / 2_000_000));
    let n = 0;
    for (let i = 0; i < d.length; i += step) {
      hist[Math.min(bins - 1, Math.floor(((d[i] - lo) / range) * bins))]++;
      n++;
    }
    const pick = (q: number) => {
      let acc = 0;
      for (let b = 0; b < bins; b++) {
        acc += hist[b];
        if (acc >= q * n) return lo + (b / bins) * range;
      }
      return this.max;
    };
    const a = pick(0.02);
    const b = pick(0.998);
    const width = Math.max(1, b - a);
    return { center: a + width / 2, width };
  }
}

export function trilinear(
  d: Int16Array,
  nx: number,
  nxy: number,
  maxX: number,
  maxY: number,
  maxZ: number,
  x: number,
  y: number,
  z: number,
  bg: number,
): number {
  if (!(x >= 0 && y >= 0 && z >= 0 && x <= maxX && y <= maxY && z <= maxZ)) return bg;
  let x0 = x | 0;
  let y0 = y | 0;
  let z0 = z | 0;
  if (x0 >= maxX) x0 = maxX - 1;
  if (y0 >= maxY) y0 = maxY - 1;
  if (z0 >= maxZ) z0 = maxZ - 1;
  const fx = x - x0;
  const fy = y - y0;
  const fz = z - z0;
  const i = x0 + y0 * nx + z0 * nxy;
  const c00 = d[i] + (d[i + 1] - d[i]) * fx;
  const c10 = d[i + nx] + (d[i + nx + 1] - d[i + nx]) * fx;
  const j = i + nxy;
  const c01 = d[j] + (d[j + 1] - d[j]) * fx;
  const c11 = d[j + nx] + (d[j + nx + 1] - d[j + nx]) * fx;
  const c0 = c00 + (c10 - c00) * fy;
  const c1 = c01 + (c11 - c01) * fy;
  return c0 + (c1 - c0) * fz;
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

/**
 * Resample the volume onto a new grid aligned with `frame`, covering the box
 * [boxMin, boxMax] (frame coordinates relative to `origin`). This bakes a
 * re-orientation and crop into a new, smaller volume.
 */
export async function resampleVolume(
  vol: Volume,
  origin: Vec3,
  frame: Frame,
  boxMin: Vec3,
  boxMax: Vec3,
  spacing: number,
  onProgress?: (f: number) => void,
): Promise<Volume> {
  const dims = [0, 1, 2].map((a) => Math.max(2, Math.floor((boxMax[a] - boxMin[a]) / spacing) + 1)) as [number, number, number];
  const total = dims[0] * dims[1] * dims[2];
  if (total > 400_000_000) throw new Error('Cropped volume is too large – make the crop box smaller.');
  const out = new Int16Array(total);
  const p0 = fromFrame(boxMin, origin, frame);
  const sx = vol.spacing[0];
  const sy = vol.spacing[1];
  const sz = vol.spacing[2];
  // Steps in source index space.
  const di: Vec3 = [(frame[0][0] * spacing) / sx, (frame[0][1] * spacing) / sy, (frame[0][2] * spacing) / sz];
  const dj: Vec3 = [(frame[1][0] * spacing) / sx, (frame[1][1] * spacing) / sy, (frame[1][2] * spacing) / sz];
  const dk: Vec3 = [(frame[2][0] * spacing) / sx, (frame[2][1] * spacing) / sy, (frame[2][2] * spacing) / sz];
  const base: Vec3 = [p0[0] / sx, p0[1] / sy, p0[2] / sz];
  const { data, nx, ny, nz } = vol;
  const nxy = nx * ny;
  const bg = vol.min;
  let o = 0;
  let last = performance.now();
  for (let k = 0; k < dims[2]; k++) {
    for (let j = 0; j < dims[1]; j++) {
      let x = base[0] + dj[0] * j + dk[0] * k;
      let y = base[1] + dj[1] * j + dk[1] * k;
      let z = base[2] + dj[2] * j + dk[2] * k;
      for (let i = 0; i < dims[0]; i++) {
        out[o++] = Math.round(trilinear(data, nx, nxy, nx - 1, ny - 1, nz - 1, x, y, z, bg));
        x += di[0];
        y += di[1];
        z += di[2];
      }
    }
    if (performance.now() - last > 60) {
      onProgress?.(k / dims[2]);
      await tick();
      last = performance.now();
    }
  }
  // new world w' -> old world: p0 + Σ frame[a] * w'[a]  (columns of the 3×3 are the frame axes)
  const toOld = [
    frame[0][0], frame[1][0], frame[2][0], p0[0],
    frame[0][1], frame[1][1], frame[2][1], p0[1],
    frame[0][2], frame[1][2], frame[2][2], p0[2],
  ];
  const patientAffine = vol.info.patientAffine ? composeAffine(vol.info.patientAffine, toOld) : undefined;
  return new Volume(dims, [spacing, spacing, spacing], out, {
    ...vol.info,
    patientAffine,
    source: vol.info.source + ' (reoriented/cropped)',
  });
}

// Mesh work of the implant library creator (plain arithmetic: it runs in a worker, and in the page
// on meshes already reduced):
// - reducing a mesh to at most MAX_TRIS triangles, as scripts/make-implant-library.py does with
//   pyfqmr: quadric edge collapse in the "fast quadric mesh simplification" manner (collapse every
//   edge whose error is below a threshold that rises each round; borders kept);
// - finding an implant's axis and coronal end in a file that is not in the library frame;
// - the corrections people can make (units, axis, flip, platform level) as one transform;
// - telling a file that is clearly not in millimetres.

import { MAX_TRIS } from './libraryFormat';

export interface IndexedMesh {
  pos: Float32Array;
  idx: Uint32Array;
}

// ---- reduction -------------------------------------------------------------------------------

/**
 * Reduce a mesh to at most `target` triangles (no change when it has fewer). `onProgress`: share
 * done (0..1). Open borders are kept as they are.
 */
export function decimate(m: IndexedMesh, target = MAX_TRIS, onProgress: (f: number) => void = () => {}): IndexedMesh {
  const T0 = m.idx.length / 3;
  if (T0 <= target) return m;
  const NV = m.pos.length / 3;
  // vertices: position, quadric (10 values), first reference and count, border flag
  const vp = Float64Array.from(m.pos);
  const vq = new Float64Array(NV * 10);
  const vts = new Int32Array(NV);
  const vtc = new Int32Array(NV);
  const vborder = new Uint8Array(NV);
  // triangles
  let T = T0;
  let tv = Int32Array.from(m.idx);
  let terr = new Float64Array(T * 4);
  let tdel = new Uint8Array(T);
  let tdirty = new Uint8Array(T);
  let tn = new Float64Array(T * 3);
  // references: triangle id and corner of a vertex's triangles
  let rtid = new Int32Array(T * 3 * 2);
  let rtv = new Int32Array(T * 3 * 2);
  let nref = 0;
  const pushRef = (tid: number, corner: number) => {
    if (nref >= rtid.length) {
      const a = new Int32Array(rtid.length * 2), b = new Int32Array(rtv.length * 2);
      a.set(rtid);
      b.set(rtv);
      rtid = a;
      rtv = b;
    }
    rtid[nref] = tid;
    rtv[nref] = corner;
    nref++;
  };
  const q = new Float64Array(10);
  const vertexError = (x: number, y: number, z: number) =>
    q[0] * x * x + 2 * q[1] * x * y + 2 * q[2] * x * z + 2 * q[3] * x + q[4] * y * y + 2 * q[5] * y * z + 2 * q[6] * y + q[7] * z * z + 2 * q[8] * z + q[9];
  const det = (a11: number, a12: number, a13: number, a21: number, a22: number, a23: number, a31: number, a32: number, a33: number) =>
    q[a11] * q[a22] * q[a33] + q[a13] * q[a21] * q[a32] + q[a12] * q[a23] * q[a31] - q[a13] * q[a22] * q[a31] - q[a11] * q[a23] * q[a32] - q[a12] * q[a21] * q[a33];
  const res = new Float64Array(3);
  /** error of collapsing edge a-b, and where the vertex goes (in res) */
  const collapseError = (a: number, b: number): number => {
    for (let k = 0; k < 10; k++) q[k] = vq[a * 10 + k] + vq[b * 10 + k];
    const border = vborder[a] & vborder[b];
    const d = det(0, 1, 2, 1, 4, 5, 2, 5, 7);
    if (d !== 0 && !border) {
      res[0] = (-1 / d) * det(1, 2, 3, 4, 5, 6, 5, 7, 8);
      res[1] = (1 / d) * det(0, 2, 3, 1, 5, 6, 2, 7, 8);
      res[2] = (-1 / d) * det(0, 1, 3, 1, 4, 6, 2, 5, 8);
      return vertexError(res[0], res[1], res[2]);
    }
    const ax = vp[a * 3], ay = vp[a * 3 + 1], az = vp[a * 3 + 2];
    const bx = vp[b * 3], by = vp[b * 3 + 1], bz = vp[b * 3 + 2];
    const mx = (ax + bx) / 2, my = (ay + by) / 2, mz = (az + bz) / 2;
    const e1 = vertexError(ax, ay, az), e2 = vertexError(bx, by, bz), e3 = vertexError(mx, my, mz);
    const e = Math.min(e1, e2, e3);
    if (e === e1) res.set([ax, ay, az]);
    else if (e === e2) res.set([bx, by, bz]);
    else res.set([mx, my, mz]);
    return e;
  };

  /** Rebuild the references (and on the first round: borders, quadrics, errors). */
  const updateMesh = (iteration: number) => {
    if (iteration > 0) {
      // drop the deleted triangles
      let dst = 0;
      for (let i = 0; i < T; i++) {
        if (tdel[i]) continue;
        if (dst !== i) {
          tv[dst * 3] = tv[i * 3];
          tv[dst * 3 + 1] = tv[i * 3 + 1];
          tv[dst * 3 + 2] = tv[i * 3 + 2];
          for (let k = 0; k < 4; k++) terr[dst * 4 + k] = terr[i * 4 + k];
          for (let k = 0; k < 3; k++) tn[dst * 3 + k] = tn[i * 3 + k];
          tdirty[dst] = tdirty[i];
        }
        tdel[dst] = 0;
        dst++;
      }
      T = dst;
      tv = tv.subarray(0, T * 3);
      terr = terr.subarray(0, T * 4);
      tn = tn.subarray(0, T * 3);
      tdel = tdel.subarray(0, T);
      tdirty = tdirty.subarray(0, T);
    }
    vts.fill(0);
    vtc.fill(0);
    for (let i = 0; i < T * 3; i++) vtc[tv[i]]++;
    let start = 0;
    for (let v = 0; v < NV; v++) {
      vts[v] = start;
      start += vtc[v];
      vtc[v] = 0;
    }
    nref = start;
    if (rtid.length < nref) {
      rtid = new Int32Array(nref * 2);
      rtv = new Int32Array(nref * 2);
    }
    for (let i = 0; i < T; i++)
      for (let j = 0; j < 3; j++) {
        const v = tv[i * 3 + j];
        const r = vts[v] + vtc[v];
        rtid[r] = i;
        rtv[r] = j;
        vtc[v]++;
      }
    if (iteration !== 0) return;
    // borders: vertices on an edge only one triangle has
    const count = new Map<number, number>();
    for (let v = 0; v < NV; v++) {
      count.clear();
      for (let k = 0; k < vtc[v]; k++) {
        const t = rtid[vts[v] + k];
        for (let j = 0; j < 3; j++) {
          const id = tv[t * 3 + j];
          count.set(id, (count.get(id) ?? 0) + 1);
        }
      }
      for (const [id, c] of count) if (c === 1) vborder[id] = 1;
    }
    // quadrics of the triangles' planes, and the error of every edge
    for (let i = 0; i < T; i++) {
      const a = tv[i * 3] * 3, b = tv[i * 3 + 1] * 3, c = tv[i * 3 + 2] * 3;
      const ux = vp[b] - vp[a], uy = vp[b + 1] - vp[a + 1], uz = vp[b + 2] - vp[a + 2];
      const wx = vp[c] - vp[a], wy = vp[c + 1] - vp[a + 1], wz = vp[c + 2] - vp[a + 2];
      let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
      const l = Math.hypot(nx, ny, nz) || 1;
      nx /= l;
      ny /= l;
      nz /= l;
      tn[i * 3] = nx;
      tn[i * 3 + 1] = ny;
      tn[i * 3 + 2] = nz;
      const d = -(nx * vp[a] + ny * vp[a + 1] + nz * vp[a + 2]);
      const mq = [nx * nx, nx * ny, nx * nz, nx * d, ny * ny, ny * nz, ny * d, nz * nz, nz * d, d * d];
      for (let j = 0; j < 3; j++) {
        const v = tv[i * 3 + j] * 10;
        for (let k = 0; k < 10; k++) vq[v + k] += mq[k];
      }
    }
    for (let i = 0; i < T; i++) {
      for (let j = 0; j < 3; j++) terr[i * 4 + j] = collapseError(tv[i * 3 + j], tv[i * 3 + ((j + 1) % 3)]);
      terr[i * 4 + 3] = Math.min(terr[i * 4], terr[i * 4 + 1], terr[i * 4 + 2]);
    }
  };

  let deletedBuf = new Uint8Array(64);
  /** Whether moving vertex `i0` to p (collapsing onto `i1`) flips one of its triangles; marks those that vanish. */
  const flipped = (px: number, py: number, pz: number, i0: number, i1: number, del: Uint8Array): boolean => {
    for (let k = 0; k < vtc[i0]; k++) {
      const t = rtid[vts[i0] + k];
      if (tdel[t]) continue;
      const s = rtv[vts[i0] + k];
      const id1 = tv[t * 3 + ((s + 1) % 3)], id2 = tv[t * 3 + ((s + 2) % 3)];
      if (id1 === i1 || id2 === i1) {
        del[k] = 1;
        continue;
      }
      let d1x = vp[id1 * 3] - px, d1y = vp[id1 * 3 + 1] - py, d1z = vp[id1 * 3 + 2] - pz;
      let l = Math.hypot(d1x, d1y, d1z) || 1;
      d1x /= l;
      d1y /= l;
      d1z /= l;
      let d2x = vp[id2 * 3] - px, d2y = vp[id2 * 3 + 1] - py, d2z = vp[id2 * 3 + 2] - pz;
      l = Math.hypot(d2x, d2y, d2z) || 1;
      d2x /= l;
      d2y /= l;
      d2z /= l;
      if (Math.abs(d1x * d2x + d1y * d2y + d1z * d2z) > 0.999) return true;
      let nx = d1y * d2z - d1z * d2y, ny = d1z * d2x - d1x * d2z, nz = d1x * d2y - d1y * d2x;
      l = Math.hypot(nx, ny, nz) || 1;
      nx /= l;
      ny /= l;
      nz /= l;
      del[k] = 0;
      if (nx * tn[t * 3] + ny * tn[t * 3 + 1] + nz * tn[t * 3 + 2] < 0.2) return true;
    }
    return false;
  };

  let deleted = 0;
  /** Point the triangles of vertex v at i0 (or delete those that vanish), with new errors. */
  const updateTriangles = (i0: number, v: number, del: Uint8Array) => {
    for (let k = 0; k < vtc[v]; k++) {
      const t = rtid[vts[v] + k];
      const corner = rtv[vts[v] + k];
      if (tdel[t]) continue;
      if (del[k]) {
        tdel[t] = 1;
        deleted++;
        continue;
      }
      tv[t * 3 + corner] = i0;
      tdirty[t] = 1;
      for (let j = 0; j < 3; j++) terr[t * 4 + j] = collapseError(tv[t * 3 + j], tv[t * 3 + ((j + 1) % 3)]);
      terr[t * 4 + 3] = Math.min(terr[t * 4], terr[t * 4 + 1], terr[t * 4 + 2]);
      pushRef(t, corner);
    }
  };

  const AGGRESSIVENESS = 5; // (as the build script asks pyfqmr)
  for (let iteration = 0; iteration < 100; iteration++) {
    if (T0 - deleted <= target) break;
    if (iteration % 5 === 0) updateMesh(iteration);
    tdirty.fill(0);
    const threshold = 1e-9 * Math.pow(iteration + 3, AGGRESSIVENESS);
    for (let i = 0; i < T && T0 - deleted > target; i++) {
      if (terr[i * 4 + 3] > threshold || tdel[i] || tdirty[i]) continue;
      for (let j = 0; j < 3; j++) {
        if (terr[i * 4 + j] >= threshold) continue;
        const i0 = tv[i * 3 + j], i1 = tv[i * 3 + ((j + 1) % 3)];
        if (vborder[i0] || vborder[i1]) continue; // borders kept
        collapseError(i0, i1);
        const px = res[0], py = res[1], pz = res[2];
        const need = Math.max(vtc[i0], vtc[i1]);
        if (deletedBuf.length < need) deletedBuf = new Uint8Array(need * 2);
        const del0 = deletedBuf.subarray(0, vtc[i0]);
        del0.fill(0);
        if (flipped(px, py, pz, i0, i1, del0)) continue;
        const del1 = new Uint8Array(vtc[i1]);
        if (flipped(px, py, pz, i1, i0, del1)) continue;
        vp[i0 * 3] = px;
        vp[i0 * 3 + 1] = py;
        vp[i0 * 3 + 2] = pz;
        for (let k = 0; k < 10; k++) vq[i0 * 10 + k] += vq[i1 * 10 + k];
        const start = nref;
        updateTriangles(i0, i0, del0);
        updateTriangles(i0, i1, del1);
        const count = nref - start;
        if (count <= vtc[i0]) {
          // (in place: saves room)
          rtid.copyWithin(vts[i0], start, start + count);
          rtv.copyWithin(vts[i0], start, start + count);
        } else vts[i0] = start;
        vtc[i0] = count;
        break;
      }
    }
    onProgress(Math.min(1, (T0 - (T0 - deleted)) / Math.max(1, T0 - target)));
  }
  // compact: the triangles left, and the vertices they use
  const map = new Int32Array(NV).fill(-1);
  const outIdx: number[] = [];
  const outPos: number[] = [];
  for (let i = 0; i < T; i++) {
    if (tdel[i]) continue;
    for (let j = 0; j < 3; j++) {
      const v = tv[i * 3 + j];
      if (map[v] < 0) {
        map[v] = outPos.length / 3;
        outPos.push(vp[v * 3], vp[v * 3 + 1], vp[v * 3 + 2]);
      }
      outIdx.push(map[v]);
    }
  }
  onProgress(1);
  return { pos: Float32Array.from(outPos), idx: Uint32Array.from(outIdx) };
}

// ---- axis ------------------------------------------------------------------------------------

type V3 = [number, number, number];

/** Eigenvectors (columns, by decreasing eigenvalue) of a symmetric 3×3 matrix (Jacobi). */
function eigen(a: number[][]): { values: number[]; vectors: V3[] } {
  const A = a.map((r) => r.slice());
  const V = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let sweep = 0; sweep < 50; sweep++) {
    let off = 0;
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) off += A[i][j] * A[i][j];
    if (off < 1e-20) break;
    for (let p = 0; p < 3; p++)
      for (let q = p + 1; q < 3; q++) {
        if (Math.abs(A[p][q]) < 1e-30) continue;
        const th = (A[q][q] - A[p][p]) / (2 * A[p][q]);
        const t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1));
        const c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < 3; k++) {
          const akp = A[k][p], akq = A[k][q];
          A[k][p] = c * akp - s * akq;
          A[k][q] = s * akp + c * akq;
        }
        for (let k = 0; k < 3; k++) {
          const apk = A[p][k], aqk = A[q][k];
          A[p][k] = c * apk - s * aqk;
          A[q][k] = s * apk + c * aqk;
        }
        for (let k = 0; k < 3; k++) {
          const vkp = V[k][p], vkq = V[k][q];
          V[k][p] = c * vkp - s * vkq;
          V[k][q] = s * vkp + c * vkq;
        }
      }
  }
  const order = [0, 1, 2].sort((i, j) => A[j][j] - A[i][i]);
  return { values: order.map((i) => A[i][i]), vectors: order.map((i) => [V[0][i], V[1][i], V[2][i]] as V3) };
}

function centroid(pos: ArrayLike<number>): V3 {
  const n = pos.length / 3;
  const c: V3 = [0, 0, 0];
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) c[k] += pos[i * 3 + k] / n;
  return c;
}

/** Radius of the end of a mesh along `axis` (through `c`): the widest point within 15 % of that end. */
function endRadius(pos: ArrayLike<number>, c: V3, axis: V3, end: 1 | -1): number {
  let tmin = Infinity, tmax = -Infinity;
  const n = pos.length / 3;
  for (let i = 0; i < n; i++) {
    const t = (pos[i * 3] - c[0]) * axis[0] + (pos[i * 3 + 1] - c[1]) * axis[1] + (pos[i * 3 + 2] - c[2]) * axis[2];
    tmin = Math.min(tmin, t);
    tmax = Math.max(tmax, t);
  }
  const band = (tmax - tmin) * 0.15;
  let r = 0;
  for (let i = 0; i < n; i++) {
    const dx = pos[i * 3] - c[0], dy = pos[i * 3 + 1] - c[1], dz = pos[i * 3 + 2] - c[2];
    const t = dx * axis[0] + dy * axis[1] + dz * axis[2];
    if (end > 0 ? t < tmax - band : t > tmin + band) continue;
    r = Math.max(r, Math.hypot(dx - t * axis[0], dy - t * axis[1], dz - t * axis[2]));
  }
  return r;
}

export type AxisChoice = 'file' | 'auto' | 'x' | 'y' | 'z';

/**
 * Where an implant's axis lies in its file: the principal axis that stands out from the other two
 * (the long axis of a long implant, the short one of a short wide one), pointing to its wider end
 * (the coronal one). `inFrame`: the file already has it along z through the origin, coronal up.
 */
export function detectAxis(pos: ArrayLike<number>): { axis: V3; inFrame: boolean } {
  const c = centroid(pos);
  const n = pos.length / 3;
  const C = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let i = 0; i < n; i++) {
    const d = [pos[i * 3] - c[0], pos[i * 3 + 1] - c[1], pos[i * 3 + 2] - c[2]];
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) C[a][b] += (d[a] * d[b]) / n;
  }
  const { values, vectors } = eigen(C);
  let axis = values[0] - values[1] >= values[1] - values[2] ? vectors[0] : vectors[2];
  // the coronal end is the wider one
  if (endRadius(pos, c, axis, 1) < endRadius(pos, c, axis, -1)) axis = [-axis[0], -axis[1], -axis[2]];
  const inFrame = axis[2] > Math.cos((5 * Math.PI) / 180) && Math.hypot(c[0], c[1]) < 0.5;
  return { axis, inFrame };
}

/** A transform: x' = R x + t (R row by row). */
export interface Affine3 {
  R: [V3, V3, V3];
  t: V3;
}
export const IDENTITY3: Affine3 = {
  R: [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
  t: [0, 0, 0],
};

export function applyAffine(pos: ArrayLike<number>, T: Affine3): Float32Array {
  const out = new Float32Array(pos.length);
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    for (let k = 0; k < 3; k++) out[i + k] = T.R[k][0] * x + T.R[k][1] * y + T.R[k][2] * z + T.t[k];
  }
  return out;
}

/** The corrections of a file: its units, where its axis is, which way is coronal, the platform level. */
export interface Corrections {
  /** multiply the file's coordinates by this (1: millimetres; 10: centimetres; 25.4: inches …) */
  scale: number;
  /** 'file': as in the file (axis along z, origin at the platform); 'auto': detected; x / y / z: that file axis */
  axis: AxisChoice;
  /** turn it end over end (coronal <-> apical) */
  flip: boolean;
  /** platform level in the corrected frame (mm along the axis): this level becomes z = 0 */
  platform: number;
}
export const NO_CORRECTIONS: Corrections = { scale: 1, axis: 'file', flip: false, platform: 0 };

/** Rotation taking unit vector a onto +z. */
function rotationTo(a: V3): [V3, V3, V3] {
  const z: V3 = [0, 0, 1];
  const c = a[2];
  if (c > 1 - 1e-12)
    return [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ];
  if (c < -1 + 1e-12)
    return [
      [1, 0, 0],
      [0, -1, 0],
      [0, 0, -1],
    ];
  // Rodrigues around a × z
  const k: V3 = [a[1] * z[2] - a[2] * z[1], a[2] * z[0] - a[0] * z[2], a[0] * z[1] - a[1] * z[0]];
  const s = Math.hypot(...k);
  const u: V3 = [k[0] / s, k[1] / s, k[2] / s];
  const K = [
    [0, -u[2], u[1]],
    [u[2], 0, -u[0]],
    [-u[1], u[0], 0],
  ];
  const R: [V3, V3, V3] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++) {
      let kk = 0;
      for (let m = 0; m < 3; m++) kk += K[i][m] * K[m][j];
      R[i][j] += s * K[i][j] + (1 - c) * kk;
    }
  return R;
}

/**
 * The transform from a file's coordinates into the library frame for given corrections. Other than
 * 'file', the axis is turned onto z (coronal up, `flip` reverses it), centred on the origin, and its
 * coronal end put at z = 0; then the platform level is moved to z = 0.
 */
export function correctionTransform(pos: ArrayLike<number>, c: Corrections): Affine3 {
  const s = c.scale;
  let R: [V3, V3, V3] = [
    [s, 0, 0],
    [0, s, 0],
    [0, 0, s],
  ];
  let t: V3 = [0, 0, 0];
  if (c.axis !== 'file') {
    const scaled = Float32Array.from(pos, (v) => v * s);
    let axis: V3;
    if (c.axis === 'auto') axis = detectAxis(scaled).axis;
    else {
      axis = c.axis === 'x' ? [1, 0, 0] : c.axis === 'y' ? [0, 1, 0] : [0, 0, 1];
      // (that file axis, pointing to the wider end)
      const cen = centroid(scaled);
      if (endRadius(scaled, cen, axis, 1) < endRadius(scaled, cen, axis, -1)) axis = [-axis[0], -axis[1], -axis[2]];
    }
    const Rot = rotationTo(axis);
    R = Rot.map((r) => r.map((v) => v * s)) as [V3, V3, V3];
    // centre the axis on the origin, the coronal end at z = 0
    const turned = applyAffine(pos, { R, t: [0, 0, 0] });
    const cen = centroid(turned);
    let zmax = -Infinity;
    for (let i = 2; i < turned.length; i += 3) zmax = Math.max(zmax, turned[i]);
    t = [-cen[0], -cen[1], -zmax];
  }
  if (c.flip) {
    // end over end: around x
    R = [R[0], [-R[1][0], -R[1][1], -R[1][2]], [-R[2][0], -R[2][1], -R[2][2]]];
    t = [t[0], -t[1], -t[2]];
    if (c.axis !== 'file') {
      // the (new) coronal end at z = 0 again
      const turned = applyAffine(pos, { R, t });
      let zmax = -Infinity;
      for (let i = 2; i < turned.length; i += 3) zmax = Math.max(zmax, turned[i]);
      t[2] -= zmax;
    }
  }
  t[2] -= c.platform;
  return { R, t };
}

// ---- units -----------------------------------------------------------------------------------

/** Likely file units, as the factor to millimetres. */
export const UNIT_SCALES: { scale: number; name: string }[] = [
  { scale: 1, name: 'millimetres' },
  { scale: 10, name: 'centimetres' },
  { scale: 25.4, name: 'inches' },
  { scale: 1000, name: 'metres' },
  { scale: 0.001, name: 'micrometres' },
];

/**
 * Whether a model is clearly not in millimetres: its extent against its nominal length (or, without
 * one, against what an implant measures – 4 to 60 mm). Returns the factor it likely needs, or null.
 */
export function unitsCheck(pos: ArrayLike<number>, nominalL: number | null): { scale: number; name: string; extent: number } | null {
  let lo = Infinity, hi = -Infinity;
  for (let k = 0; k < 3; k++) {
    let mn = Infinity, mx = -Infinity;
    for (let i = k; i < pos.length; i += 3) {
      mn = Math.min(mn, pos[i]);
      mx = Math.max(mx, pos[i]);
    }
    lo = Math.min(lo, mx - mn);
    hi = Math.max(hi, mx - mn);
  }
  void lo;
  const extent = hi;
  const want = nominalL ?? 12;
  let best = UNIT_SCALES[0];
  for (const u of UNIT_SCALES) if (Math.abs(Math.log((extent * u.scale) / want)) < Math.abs(Math.log((extent * best.scale) / want))) best = u;
  if (best.scale === 1) return null;
  // only when millimetres are clearly off (more than 2.5× from what is expected)
  const off = Math.abs(Math.log(extent / want));
  return off > Math.log(2.5) && (nominalL !== null || extent < 2 || extent > 150) ? { ...best, extent } : null;
}

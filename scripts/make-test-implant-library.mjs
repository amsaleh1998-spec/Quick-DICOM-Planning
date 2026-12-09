// A small made-up implant library for the tests (the real libraries are private and never in the
// repository): brand "Testco" with a tapered bone-level system ("Taper TX", Ø 3.5–5 × 8–14 mm) with
// two abutments – a straight one for every size and a 17° one for the Ø 4.5 and 5 mm sizes – and a
// tissue-level one ("Tissue TL", a collar above the platform), in the app's library file format –
// a ZIP with index.json and one deflated QDPI binary per system (see src/libraryFormat.ts). One of
// the three writers of that format (with the app's library creator and
// scripts/make-implant-library.py); tests/unit/libraryFormat.test.ts checks that they agree.
//
//   node scripts/make-test-implant-library.mjs [out.qdplib] [--library N] [--format 1|2|3]

import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';

const QUANT = 500;
const SEG = 24;

/** A threaded tapered body (platform at z = 0, apex at z = -L) and an optional collar above it. */
export function implantMesh(d, L, collar) {
  const rings = [];
  if (collar) {
    rings.push([collar.h, d / 2 + collar.flare - 0.3]);
    rings.push([collar.h * 0.5, d / 2 + collar.flare]);
  }
  rings.push([0, d / 2]);
  const pitch = 0.4;
  for (let z = -pitch, k = 0; z > -L + 0.05; z -= pitch, k++) {
    const t = -z / L;
    const core = d / 2 - 0.6 * t * t;
    rings.push([z, core + (k % 2 ? 0.1 : -0.05)]);
  }
  rings.push([-L, d / 2 - 0.9]);
  const pos = [];
  for (const [z, r] of rings) for (let s = 0; s < SEG; s++) pos.push([r * Math.cos((2 * Math.PI * s) / SEG), r * Math.sin((2 * Math.PI * s) / SEG), z]);
  const top = pos.length;
  pos.push([0, 0, rings[0][0]]);
  const bottom = pos.length;
  pos.push([0, 0, -L]);
  const idx = [];
  for (let i = 0; i + 1 < rings.length; i++)
    for (let s = 0; s < SEG; s++) {
      const a = i * SEG + s, b = i * SEG + ((s + 1) % SEG), c = a + SEG, e = b + SEG;
      idx.push([a, c, b], [b, c, e]);
    }
  const last = (rings.length - 1) * SEG;
  for (let s = 0; s < SEG; s++) {
    idx.push([top, s, (s + 1) % SEG]);
    idx.push([bottom, last + ((s + 1) % SEG), last + s]);
  }
  return { pos, idx };
}

/** What the app needs to know of a size (as scripts/make-implant-library.py measures it). */
function measure(pos, L) {
  const z = pos.map((p) => p[2]);
  const r = pos.map((p) => Math.hypot(p[0], p[1]));
  const zmin = Math.min(...z), zmax = Math.max(...z);
  const zp = Math.min(0, zmax);
  const length = zp - zmin;
  const bone = z.map((v) => v <= zp + 1e-6);
  const dia = 2 * Math.max(...r.filter((_, i) => bone[i]));
  let apex = 2 * Math.max(...r.filter((_, i) => z[i] <= zmin + Math.min(1.5, length * 0.2)));
  const r0 = dia / 2;
  for (let i = 0; i < z.length; i++) {
    if (!bone[i]) continue;
    const t = (zp - z[i]) / Math.max(length, 1e-6);
    if (t > 0.02) apex = Math.max(apex, 2 * ((r[i] - r0 * (1 - t)) / t));
  }
  const round = (v) => Math.round(v * 1000) / 1000;
  return { zp: round(zp), len: round(length), dia: round(dia), apex: round(Math.min(apex, dia)), top: round(zmax - zp) };
}

/**
 * An abutment seated on the platform (z = 0): a collar from Ø 3.5 to Ø 4.8 up to the gingival height
 * `gh`, then a head 2.5 mm long, tilted by `angle` towards +x, Ø 4.8 -> Ø 3, ending in a flat top.
 * Its prosthetic axis is known exactly: from the middle of the top, along the head.
 */
export function abutmentMesh(gh, angle) {
  const a = (angle * Math.PI) / 180;
  const dir = [Math.sin(a), 0, Math.cos(a)];
  // a frame around the head's axis (u, v, dir right-handed)
  const u = [Math.cos(a), 0, -Math.sin(a)];
  const v = [0, 1, 0];
  const at = (c, ax, e1, e2, r, s) => {
    const t = (2 * Math.PI * s) / SEG;
    return [0, 1, 2].map((k) => c[k] + r * (Math.cos(t) * e1[k] + Math.sin(t) * e2[k]));
  };
  const rings = [
    [[0, 0, 0], [0, 0, 1], [1, 0, 0], [0, 1, 0], 1.75],
    [[0, 0, gh], [0, 0, 1], [1, 0, 0], [0, 1, 0], 2.4],
  ];
  const g = [0, 0, gh];
  for (const [h, r] of [[1.2, 2.1], [2.5, 1.5]]) rings.push([[g[0] + dir[0] * h, g[1] + dir[1] * h, g[2] + dir[2] * h], dir, u, v, r]);
  const pos = [];
  for (const [c, ax, e1, e2, r] of rings) for (let s = 0; s < SEG; s++) pos.push(at(c, ax, e1, e2, r, s));
  const bottom = pos.length;
  pos.push([0, 0, 0]);
  const topC = rings[rings.length - 1][0];
  const top = pos.length;
  pos.push(topC);
  const idx = [];
  for (let i = 0; i + 1 < rings.length; i++)
    for (let s = 0; s < SEG; s++) {
      const p = i * SEG + s, q = i * SEG + ((s + 1) % SEG), c = p + SEG, e = q + SEG;
      idx.push([p, q, c], [q, e, c]);
    }
  const last = (rings.length - 1) * SEG;
  for (let s = 0; s < SEG; s++) {
    idx.push([bottom, (s + 1) % SEG, s]);
    idx.push([top, last + s, last + ((s + 1) % SEG)]);
  }
  const round = (x) => Math.round(x * 1000) / 1000;
  const zmax = Math.max(...pos.map((p) => p[2]));
  return { pos, idx, axis: { p: topC.map(round), d: dir.map(round) }, top: round(zmax) };
}

/**
 * A made-up guide sleeve's shape in its own frame (axis z, bottom at z = 0): a tube Ø`outer`, `height`
 * high, bore Ø`inner`, with a collar Ø`outer + 1` × 0.6 mm on top.
 */
export function sleeveMesh(inner, outer, height) {
  const rings = [
    [0, outer / 2],
    [height - 0.6, outer / 2],
    [height - 0.6, outer / 2 + 0.5],
    [height, outer / 2 + 0.5],
    [height, inner / 2],
    [0, inner / 2],
  ];
  const pos = [];
  for (const [z, r] of rings) for (let s = 0; s < SEG; s++) pos.push([r * Math.cos((2 * Math.PI * s) / SEG), r * Math.sin((2 * Math.PI * s) / SEG), z]);
  const idx = [];
  // a closed profile swept around (the last ring joins the first)
  for (let i = 0; i < rings.length; i++) {
    const n = (i + 1) % rings.length;
    for (let s = 0; s < SEG; s++) {
      const p = i * SEG + s, q = i * SEG + ((s + 1) % SEG), c = n * SEG + s, e = n * SEG + ((s + 1) % SEG);
      idx.push([p, q, c], [q, e, c]);
    }
  }
  return { pos, idx };
}

function pack(pos, idx) {
  const q = new Int16Array(pos.length * 3);
  pos.forEach((p, i) => p.forEach((v, k) => (q[i * 3 + k] = Math.round(v * QUANT))));
  const ix = new Uint16Array(idx.flat());
  return Buffer.concat([Buffer.from(q.buffer), Buffer.from(ix.buffer)]);
}

function systemFile(brand, system, sizes, abutments = [], sleeves = []) {
  const blobs = [];
  const meta = [];
  const abMeta = [];
  const slMeta = [];
  let offset = 0;
  for (const s of sizes) {
    const { pos, idx } = implantMesh(s.d, s.L, s.collar);
    const blob = pack(pos, idx);
    const label = `${s.d} × ${s.L} mm`;
    meta.push({ label, prefix: '', d: s.d, L: s.L, ...measure(pos, s.L), nv: pos.length, nt: idx.length, offset });
    blobs.push(blob);
    offset += blob.length;
  }
  for (const a of abutments) {
    const m = abutmentMesh(a.gh, a.angle);
    const blob = pack(m.pos, m.idx);
    abMeta.push({ name: a.name, sizes: a.sizes, angle: a.angle, gingiva: a.gh, top: m.top, axis: m.axis, nv: m.pos.length, nt: m.idx.length, offset });
    blobs.push(blob);
    offset += blob.length;
  }
  for (const v of sleeves) {
    const entry = { name: v.name, sizes: v.sizes, inner: v.inner, outer: v.outer, height: v.height, offsets: v.offsets, shape: !!v.shape };
    if (v.shape) {
      const m = sleeveMesh(v.inner, v.outer, v.height);
      const blob = pack(m.pos, m.idx);
      slMeta.push({ ...entry, nv: m.pos.length, nt: m.idx.length, offset });
      blobs.push(blob);
      offset += blob.length;
    } else slMeta.push(entry);
  }
  const header = Buffer.from(
    JSON.stringify({ format: 'QDPI', brand, system, quant: QUANT, sizes: meta, ...(abMeta.length ? { abutments: abMeta } : {}), ...(slMeta.length ? { sleeves: slMeta } : {}) }),
  );
  const head = Buffer.alloc(12);
  head.write('QDPI', 0, 'latin1');
  head.writeUInt32LE(slMeta.length ? 3 : abMeta.length ? 2 : 1, 4);
  head.writeUInt32LE(header.length, 8);
  const data = deflateSync(Buffer.concat([head, header, ...blobs]));
  const strip = ({ nv, nt, offset, ...rest }) => rest;
  return { data, sizes: meta.map(strip), abutments: abMeta.map(strip), sleeves: slMeta.map(strip) };
}

// ---- a minimal ZIP writer (entries stored) ----
const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (b) => {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function zip(entries) {
  const parts = [];
  const dir = [];
  let off = 0;
  for (const { name, data } of entries) {
    const n = Buffer.from(name);
    const crc = crc32(data);
    const loc = Buffer.alloc(30);
    loc.writeUInt32LE(0x04034b50, 0);
    loc.writeUInt16LE(20, 4);
    loc.writeUInt32LE(crc, 14);
    loc.writeUInt32LE(data.length, 18);
    loc.writeUInt32LE(data.length, 22);
    loc.writeUInt16LE(n.length, 26);
    parts.push(loc, n, data);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(data.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(n.length, 28);
    cen.writeUInt32LE(off, 42);
    dir.push(cen, n);
    off += 30 + n.length + data.length;
  }
  const d = Buffer.concat(dir);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(d.length, 12);
  end.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, d, end]);
}

/** The test library's abutments (format 2): Taper TX only. */
export const TEST_ABUTMENTS = [
  { name: 'Straight GH2', gh: 2, angle: 0, sizes: null },
  {
    name: 'Angled 17° GH3',
    gh: 3,
    angle: 17,
    sizes: [4.5, 5].flatMap((d) => [8, 10, 12, 14].map((L) => `${d} × ${L} mm`)),
  },
];

/** The test library's guide sleeves (format 3): Taper TX only. */
export const TEST_SLEEVES = [
  { name: 'Pilot 2.3', inner: 2.3, outer: 4, height: 5, offsets: [2, 4, 6], sizes: null, shape: false },
  { name: 'Guided 5.0', inner: 5, outer: 5.8, height: 5, offsets: [4, 6], sizes: [4.5, 5].flatMap((d) => [8, 10, 12, 14].map((L) => `${d} × ${L} mm`)), shape: true },
];

/** The test library's anchor pins (format 3), with their sleeves. */
export const TEST_PINS = [
  { name: 'Fixation 1.5', diameter: 1.5, length: 15, sleeve: { name: 'Pin sleeve 1.5', inner: 1.55, outer: 3, height: 5, offsets: [2, 3, 4] } },
  { name: 'Fixation 2.0', diameter: 2, length: 20, sleeve: { name: 'Pin sleeve 2.0', inner: 2.05, outer: 3.6, height: 6, offsets: [3, 5] } },
];

/**
 * The test library as a .qdplib file (bytes). `format: 1` – as made before abutments existed; `2`:
 * with abutments, before sleeves; `3` (now): with sleeves.
 */
export function makeTestImplantLibrary({ library = 1, format = 3 } = {}) {
  const taper = [];
  for (const d of [3.5, 4, 4.5, 5]) for (const L of [8, 10, 12, 14]) taper.push({ d, L });
  const tissue = [8, 10, 12].map((L) => ({ d: 4.1, L, collar: { h: 1.8, flare: 0.4 } }));
  const systems = [
    ['Testco', 'Taper TX', 'systems/testco-taper-tx.qdpi', taper, format >= 2 ? TEST_ABUTMENTS : [], format >= 3 ? TEST_SLEEVES : []],
    ['Testco', 'Tissue TL', 'systems/testco-tissue-tl.qdpi', tissue, [], []],
  ];
  const files = [];
  const brand = { name: 'Testco', systems: [], ...(format >= 3 ? { pins: TEST_PINS } : {}) };
  for (const [b, name, file, sizes, abutments, sleeves] of systems) {
    const s = systemFile(b, name, sizes, abutments, sleeves);
    files.push({ name: file, data: s.data });
    brand.systems.push({ name, file, bytes: s.data.length, sizes: s.sizes, ...(s.abutments.length ? { abutments: s.abutments } : {}), ...(s.sleeves.length ? { sleeves: s.sleeves } : {}) });
  }
  const index = { format: 'qdp-implant-library', version: format, library, quant: QUANT, brands: [brand] };
  return new Uint8Array(zip([{ name: 'index.json', data: Buffer.from(JSON.stringify(index)) }, ...files]));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const out = args.find((a) => !a.startsWith('--')) ?? 'test-output/testco-implant-library.qdplib';
  const library = args.includes('--library') ? Number(args[args.indexOf('--library') + 1]) : 1;
  const format = args.includes('--format') ? Number(args[args.indexOf('--format') + 1]) : 3;
  writeFileSync(out, makeTestImplantLibrary({ library, format }));
  console.log(`Wrote ${out} (library version ${library})`);
}

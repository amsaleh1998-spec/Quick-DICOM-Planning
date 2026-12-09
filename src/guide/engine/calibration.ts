// The calibration piece: a plate of seats exactly like the guide's (same tube height, wall and
// sleeve stop – the tube's top, where a sleeve's collar rests), each seat widened by a different
// offset on its diameter, each labelled with its offset in raised text, with the sleeve's name and a
// mark for how to lay it on the printer. Built by the guide's own engine (on a flat model), so its
// seats are made exactly as the guide's are.

import type { Vec3 } from '../../math';
import type { BoreSpec, CylSpec, GuideSpec, StrokeSpec } from './field';
import { emptyTerrain, pathFrame, toFrame, Terrain, PathFrame } from './terrain';
import { textStrokes, textWidth } from './font';
import { offsetText } from './export';

export interface CalibrationSeat {
  /** shown on the plate and in the file name: the sleeve's name, or "Bore Ø2.2" */
  name: string;
  /** nominal seat Ø (a sleeve's outer Ø, or a custom tube's bore), mm */
  seat: number;
  /** the guide tube's outer Ø and height, mm */
  outer: number;
  height: number;
}

/** The offsets from `from` to `to` (mm, on the diameter) in steps of `step`. */
export function offsetRange(from: number, to: number, step: number): number[] {
  if (!(step > 0) || !(to >= from)) return [];
  const n = Math.floor((to - from) / step + 1e-6);
  const out: number[] = [];
  for (let i = 0; i <= n && i < 40; i++) out.push(+(from + i * step).toFixed(3));
  return out;
}

export const SUGGESTED_RANGE = { from: -0.1, to: 0.2, step: 0.05 };

export interface CalibrationLayout {
  spec: GuideSpec;
  path: Vec3;
  frame: PathFrame;
  Hp: Terrain;
  /** each seat: its offset, the bore's axis (bottom centre, up) and exported radius */
  seats: { offset: number; a: Vec3; d: Vec3; r: number }[];
  /** plate size, mm */
  size: [number, number, number];
}

/** Text sizes on the plate: offsets and name 3.2 mm high, ridges 0.7 mm wide standing 0.45 mm proud. */
const TEXT_H = 3.2;
const RIDGE_R = 0.35;
const MARGIN = 3;

/**
 * The calibration piece for a seat and a list of offsets: up to 4 seats a row, the offset under each,
 * the name and an arrow (the top: lay it on the printer as a guide's top is laid) along the back.
 * World frame: x along the rows, y towards the back, z up (the seats' axes); the plate's underside
 * at z = 0.
 */
export function calibrationLayout(seat: CalibrationSeat, offsets: number[], h = 0.2): CalibrationLayout {
  if (!offsets.length) throw new Error('No offsets to make seats for.');
  const plate = Math.min(2, Math.max(1, seat.height - 1.5));
  const cols = Math.min(4, offsets.length), rows = Math.ceil(offsets.length / cols);
  const labelW = Math.max(...offsets.map((o) => textWidth(offsetText(o), TEXT_H)));
  const cw = Math.max(seat.outer + 3, labelW + 2.5);
  const ch = seat.outer + 1.5 + TEXT_H + 2.5;
  const header = TEXT_H + 3;
  const W = 2 * MARGIN + cols * cw, D = 2 * MARGIN + rows * ch + header;
  const top = plate + 0.1; // ridges centred just over the plate: 0.4 mm proud
  const strokes: StrokeSpec[] = [];
  const text = (s: string, x: number, y: number) => {
    for (const line of textStrokes(s, x, y, TEXT_H)) strokes.push({ mode: 'add', pts: line.map(([px, py]) => [px, py, top] as Vec3), r: RIDGE_R });
  };
  const tubes: CylSpec[] = [], bores: BoreSpec[] = [], access: BoreSpec[] = [];
  const seats: CalibrationLayout['seats'] = [];
  offsets.forEach((o, n) => {
    const c = n % cols, r = Math.floor(n / cols);
    const x = MARGIN + (c + 0.5) * cw;
    const yRow = D - MARGIN - header - (r + 1) * ch; // the cell's bottom
    const ySeat = yRow + 2 + TEXT_H + 1.5 + seat.outer / 2;
    const a: Vec3 = [x, ySeat, 0], d: Vec3 = [0, 0, 1];
    tubes.push({ a, d, h: seat.height, r: seat.outer / 2 });
    bores.push({ a, d, r: seat.seat / 2 + o / 2, key: `cal:${n}` });
    access.push({ a: [x, ySeat, seat.height], d, r: seat.outer / 2 });
    seats.push({ offset: o, a, d, r: seat.seat / 2 + o / 2 });
    const t = offsetText(o);
    text(t, x - textWidth(t, TEXT_H) / 2, yRow + 2);
  });
  // the name along the back, an arrow pointing back with TOP: the side to lay as a guide's top
  const yName = D - MARGIN - TEXT_H;
  const arrowW = 2.5 + 1 + textWidth('TOP', TEXT_H);
  const maxName = W - 2 * MARGIN - arrowW - 2;
  let name = seat.name;
  while (name.length > 1 && textWidth(name, TEXT_H) > maxName) name = name.slice(0, -1);
  text(name, MARGIN, yName);
  const ax = W - MARGIN - arrowW + 1.25;
  strokes.push({ mode: 'add', pts: [[ax, yName, top], [ax, yName + TEXT_H, top]], r: RIDGE_R });
  strokes.push({ mode: 'add', pts: [[ax - 1.2, yName + TEXT_H - 1.2, top], [ax, yName + TEXT_H, top], [ax + 1.2, yName + TEXT_H - 1.2, top]], r: RIDGE_R });
  text('TOP', ax + 2.25, yName);

  // a flat model under the plate (the plate's underside lies on it), the path straight down
  const path: Vec3 = [0, 0, -1];
  const fr = pathFrame(path);
  const corners: Vec3[] = [[0, 0, 0], [W, 0, 0], [W, D, 0], [0, D, 0]];
  const uv = corners.map((p) => toFrame(fr, p));
  const ulo = Math.min(...uv.map((q) => q[0])), uhi = Math.max(...uv.map((q) => q[0]));
  const vlo = Math.min(...uv.map((q) => q[1])), vhi = Math.max(...uv.map((q) => q[1]));
  const Hp = emptyTerrain(ulo - 4, vlo - 4, uhi + 4, vhi + 4, h);
  Hp.H.fill(0);
  const spec: GuideSpec = {
    kind: 'shell',
    h,
    margin: uv.map((q) => [q[0], q[1], 0] as [number, number, number]),
    thickness: plate,
    contact: null,
    contactThickness: 0,
    windows: null,
    bars: [],
    tubes,
    bores,
    access,
    strokes,
  };
  return { spec, path, frame: fr, Hp, seats, size: [W, D, plate] };
}

/** Short instructions that go with the piece. */
export function calibrationInstructions(seat: CalibrationSeat, offsets: number[], notice: string): string {
  return [
    `Calibration piece – ${seat.name}`,
    '',
    notice,
    '',
    `Seats: nominal Ø${seat.seat} mm, in a tube Ø${seat.outer} mm, ${seat.height} mm high (as in the guide).`,
    `Offsets (on the DIAMETER, mm): ${offsets.map(offsetText).join(', ')}. Each seat is Ø${seat.seat} + its offset.`,
    '',
    '1. Print it exactly as you print guides: the same printer, resin, layer height, orientation',
    '   (the side marked TOP faces as a guide\'s top does), supports, washing and curing.',
    '2. Push the sleeve into each seat from the top, down to the tube\'s top.',
    '3. Choose the smallest offset whose seat takes the sleeve fully, straight and firmly,',
    '   without force and without play.',
    '4. Enter that offset for this sleeve in the guide\'s export dialog (it is remembered in this',
    '   browser; save it in a named set per printer and resin).',
    '',
    'The offset only changes the exported guide; the plan keeps the nominal sleeve.',
  ].join('\n');
}

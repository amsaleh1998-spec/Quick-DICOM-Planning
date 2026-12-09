// Sleeve offsets kept in this browser (never uploaded, never in the project): the last offset used
// for each kind of seat, and named sets of offsets (one per printer and resin, say). An offset is on
// the seat's DIAMETER, mm.

import type { SeatOffsets } from './engine/export';

const KEY = 'qdp.guide.seatOffsets.v1';

interface Stored {
  last: SeatOffsets;
  sets: Record<string, SeatOffsets>;
}

function read(): Stored {
  try {
    const j = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Stored> | null;
    return { last: j?.last && typeof j.last === 'object' ? j.last : {}, sets: j?.sets && typeof j.sets === 'object' ? j.sets : {} };
  } catch {
    return { last: {}, sets: {} };
  }
}

function write(s: Stored) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage blocked or full: the offsets are simply not remembered */
  }
}

/** The last offset used for each kind of seat (0 when never set). */
export const lastOffsets = (): SeatOffsets => read().last;

/** Remember these offsets as the last used (merged with the others). */
export function rememberOffsets(o: SeatOffsets) {
  const s = read();
  s.last = { ...s.last, ...o };
  write(s);
}

export const offsetSets = (): Record<string, SeatOffsets> => read().sets;

/** Save a named set (replacing one of that name); the set keeps the kinds it had and adds these. */
export function saveOffsetSet(name: string, o: SeatOffsets) {
  const s = read();
  s.sets[name] = { ...(s.sets[name] ?? {}), ...o };
  write(s);
}

export function deleteOffsetSet(name: string) {
  const s = read();
  delete s.sets[name];
  write(s);
}

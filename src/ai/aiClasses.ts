// The classes of the automatic segmentation as the app stores them (one byte per voxel,
// Segmentation.ai), whichever model found them, and how the results of two models are combined.
//
//   1–5      DentalSegmentator: maxilla, mandible, upper teeth, lower teeth, mandibular canal
//   11–48    one tooth, by its FDI number (TotalSegmentator "teeth")
//   101–105  pulp of the upper, of the lower teeth, crowns and bridges of the upper, of the lower jaw,
//            implants (the same)

export const UPPER_TEETH = 3;
export const LOWER_TEETH = 4;
export const PULP_UPPER = 101;
export const PULP_LOWER = 102;
export const CROWNS_UPPER = 103;
export const CROWNS_LOWER = 104;
export const IMPLANTS = 105;

export type AiJawName = 'upper' | 'lower';

/** A single tooth's class (its FDI number). */
export const isToothClass = (c: number) => c >= 11 && c <= 48 && c % 10 >= 1 && c % 10 <= 8;

/** The jaw a class belongs to (null: either – implants). */
export function jawOfClass(c: number): AiJawName | null {
  if (c === 1 || c === UPPER_TEETH || c === PULP_UPPER || c === CROWNS_UPPER) return 'upper';
  if (c === 2 || c === LOWER_TEETH || c === 5 || c === PULP_LOWER || c === CROWNS_LOWER) return 'lower';
  if (!isToothClass(c)) return null;
  return c < 30 ? 'upper' : 'lower';
}

/** Teeth: a jaw's teeth in one piece, a single tooth, its crown or bridge. */
export const isTeethClass = (c: number) => c === UPPER_TEETH || c === LOWER_TEETH || c === CROWNS_UPPER || c === CROWNS_LOWER || isToothClass(c);

/** Classes that only the model for single teeth gives. */
export const isTeethModelClass = (c: number) => isToothClass(c) || (c >= PULP_UPPER && c <= IMPLANTS);

export interface AiLabels {
  cls: Uint8Array;
  margin: Uint8Array;
}

/**
 * A run's result over an earlier one: the run decides the classes it `owns` – what the earlier one
 * had of them is dropped –, everything else of the earlier one stays. `wins`: classes of the earlier
 * result that stay even where the run found something (single teeth under a later run for the jaws).
 */
export function mergeAi(old: AiLabels | null, res: AiLabels, owns: (c: number) => boolean, wins: (c: number) => boolean = () => false): AiLabels & { counts: number[] } {
  const mine = new Uint8Array(256), stays = new Uint8Array(256);
  for (let c = 1; c < 256; c++) {
    mine[c] = owns(c) ? 1 : 0;
    stays[c] = wins(c) ? 1 : 0;
  }
  const n = res.cls.length;
  const cls = new Uint8Array(n), margin = new Uint8Array(n);
  const counts = new Array<number>(256).fill(0);
  for (let i = 0; i < n; i++) {
    const c = res.cls[i];
    const o = old ? old.cls[i] : 0;
    if (stays[o] || (!mine[c] && o && !mine[o])) {
      cls[i] = o;
      margin[i] = old!.margin[i];
    } else {
      if (mine[c]) cls[i] = c;
      margin[i] = res.margin[i];
    }
    counts[cls[i]]++;
  }
  return { cls, margin, counts };
}

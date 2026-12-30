// Runs the alignment of a jaw without teeth (gingivaAlign.ts) off the page.
import { GumFit, DentureFit, Surface, alignDenture, alignDentureOnCbct, alignGum, tuneDenture, tuneGum } from './gingivaAlign';
import { Volume } from './volume';
import type { Affine } from './affine';
import type { Vec3 } from './math';

export interface GingivaInput {
  dims: [number, number, number];
  spacing: Vec3;
  data: Int16Array;
  /** towards the head */
  up: Vec3;
  /** missing: the gums were not scanned – the denture is laid on the CBCT by its fitting surface */
  gum?: Surface;
  /** where the gum scan (without one: the denture) is: kept, or fine-tuned from there; missing: searched in the whole CBCT */
  gumAt?: Affine;
  tune?: boolean;
  denture?: Surface;
}

export interface GingivaOutput {
  /** what was laid on the CBCT (the gum scan, or without one the denture); null: no place found; missing: kept where it was */
  gum?: (GumFit & { sure: boolean }) | null;
  /** the denture on the gum scan */
  denture?: DentureFit | null;
}

self.onmessage = async (e: MessageEvent<GingivaInput>) => {
  const { dims, spacing, data, up, gum, gumAt, tune, denture } = e.data;
  let last = 0;
  const progress = (what: string, from: number, to: number) => (f: number) => {
    const now = performance.now();
    if (now - last > 80) (last = now), postMessage({ progress: from + (to - from) * f, what });
  };
  try {
    const result: GingivaOutput = {};
    const share = gum && denture ? (gumAt ? 0.05 : 0.4) : 1;
    if (!gumAt || tune) {
      const vol = new Volume(dims, spacing, data, { source: '' });
      if (gumAt) result.gum = gum ? tuneGum(vol, gum, gumAt) : tuneDenture(vol, up, denture!, gumAt);
      else {
        const say = progress('Looking for the gums in the CBCT…', 0, share);
        const r = gum ? await alignGum(vol, up, gum, say) : await alignDentureOnCbct(vol, up, denture!, say);
        result.gum = r && { ...r.fit, sure: r.sure };
      }
    }
    if (gum && denture && result.gum !== null) result.denture = await alignDenture(gum, denture, progress('Laying the denture on the gums…', share, 1));
    postMessage({ result });
  } catch (err) {
    postMessage({ error: (err as Error).message || String(err) });
  }
};

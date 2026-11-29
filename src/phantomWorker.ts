// The demo volume made in a background worker: a slab of slices, with progress (src/phantom.ts).

import { phantomSlices } from './phantom';

self.onmessage = (e: MessageEvent<{ z0: number; z1: number }>) => {
  try {
    let n = 0;
    const data = phantomSlices(e.data.z0, e.data.z1, (k) => {
      // progress every few slices
      n += k;
      if (n >= 4) {
        postMessage({ slices: n });
        n = 0;
      }
    });
    if (n) postMessage({ slices: n });
    postMessage({ data }, [data.buffer]);
  } catch (err) {
    postMessage({ error: (err as Error).message });
  }
};

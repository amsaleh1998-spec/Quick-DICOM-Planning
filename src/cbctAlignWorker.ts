// Runs the alignment of a follow-up CBCT (cbctJaw.ts, cbctAlign.ts) off the page.
import { JawAlignInput, alignJaw } from './cbctJaw';

self.onmessage = (e: MessageEvent<JawAlignInput>) => {
  try {
    let last = 0;
    const result = alignJaw(e.data, (f) => {
      const now = performance.now();
      if (now - last > 80) (last = now), postMessage({ progress: f });
    });
    postMessage({ result });
  } catch (err) {
    postMessage({ error: (err as Error).message || String(err) });
  }
};

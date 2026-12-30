// Runs the automatic alignment's search (autoAlign.ts) off the page.
import { AutoAlignInput, autoAlign } from './autoAlign';

self.onmessage = (e: MessageEvent<AutoAlignInput>) => {
  try {
    let last = 0;
    const result = autoAlign(e.data, (f) => {
      const now = performance.now();
      if (now - last > 80) (last = now), postMessage({ progress: f });
    });
    postMessage({ result });
  } catch (err) {
    postMessage({ error: (err as Error).message || String(err) });
  }
};

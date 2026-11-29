// The 3D view's volume texture made in a background worker (src/volumeTexture.ts): the half-float
// conversion and the brick maxima no longer hold up the page when a scan opens.

import { makeVolumeTexture } from './volumeTexture';

self.onmessage = (e: MessageEvent<{ data: Int16Array; nx: number; ny: number; f: number; tx: number; ty: number; tz: number }>) => {
  const m = e.data;
  try {
    const t = makeVolumeTexture(m.data, m.nx, m.ny, m.f, m.tx, m.ty, m.tz);
    postMessage(t, [t.half.buffer, t.bricks.buffer]);
  } catch (err) {
    postMessage({ error: (err as Error).message });
  }
};

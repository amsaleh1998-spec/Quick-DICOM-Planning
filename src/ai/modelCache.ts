// The AI models' own browser caches, shared by the segmentation worker (src/ai/dsWorker.ts) and the
// offline download in Settings (src/ui/offlineUi.ts): the manifest says which files make up the
// model version; each file is kept, once checked, in a cache named after that version.

export interface ModelFile {
  file: string;
  bytes: number;
  sha256: string;
}

export interface ModelManifest {
  name: string;
  version: string;
  graph: ModelFile;
  graph2d?: ModelFile;
  /** the last layer, when it is kept out of the graph (dsEngine.ts, Head) */
  head?: ModelFile;
  weights: { externalPath: string; fp16Bytes: number; chunks: ModelFile[] };
}

/** where the last manifest is kept (used offline) */
export const MANIFEST_CACHE = 'qdp-ai-manifest';
/** the models, by their folder under models/ */
export type AiModel = 'dentalsegmentator' | 'totalsegmentator-teeth';
export const AI_MODELS: AiModel[] = ['dentalsegmentator', 'totalsegmentator-teeth'];

/** where a model version's files are kept */
export const modelCacheName = (man: ModelManifest) => `qdp-ai-${man.name === 'DentalSegmentator' ? 'dentalsegmentator' : 'totalsegmentator-teeth'}-${man.version}`;

/** Every file of the model. */
export const modelFiles = (man: ModelManifest): ModelFile[] => [man.graph, ...(man.graph2d ? [man.graph2d] : []), ...(man.head ? [man.head] : []), ...man.weights.chunks];

async function sha256(buf: ArrayBuffer): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
  return Array.from(h, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The manifest: checked online (new model version?), the last copy offline. */
export async function modelManifest(base: string): Promise<ModelManifest> {
  const url = base + 'manifest.json';
  const cache = typeof caches !== 'undefined' ? await caches.open(MANIFEST_CACHE).catch(() => null) : null;
  try {
    const r = await fetch(url, { cache: 'no-cache' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const man = (await r.clone().json()) as ModelManifest;
    await cache?.put(url, r).catch(() => undefined);
    return man;
  } catch (err) {
    const hit = await cache?.match(url);
    if (!hit) throw new Error(`Could not download the model (${(err as Error).message}) – the first run needs an internet connection.`);
    return (await hit.json()) as ModelManifest;
  }
}

/** Whether every file of the model is in its cache. */
export async function modelCached(base: string, man: ModelManifest): Promise<boolean> {
  if (typeof caches === 'undefined' || !(await caches.has(modelCacheName(man)))) return false; // (asking must not make it)
  const cache = await caches.open(modelCacheName(man)).catch(() => null);
  if (!cache) return false;
  for (const f of modelFiles(man)) if (!(await cache.match(base + f.file))) return false;
  return true;
}

/** A model file from its cache, or downloaded (and checked) once. */
export async function modelFile(base: string, cacheName: string, f: ModelFile, onBytes: (n: number) => void): Promise<ArrayBuffer> {
  const url = base + f.file;
  const cache = typeof caches !== 'undefined' ? await caches.open(cacheName).catch(() => null) : null;
  const hit = cache ? await cache.match(url) : undefined;
  if (hit) {
    const buf = await hit.arrayBuffer();
    if (buf.byteLength === f.bytes) {
      onBytes(f.bytes);
      return buf;
    }
  }
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok || !res.body) throw new Error(`Could not download the model (${f.file}: HTTP ${res.status}).`);
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    n += value.length;
    onBytes(value.length);
  }
  const buf = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    buf.set(p, o);
    o += p.length;
  }
  if ((await sha256(buf.buffer)) !== f.sha256) throw new Error(`The downloaded model file ${f.file} is damaged – please try again.`);
  if (cache) await cache.put(url, new Response(buf.slice().buffer, { headers: { 'Content-Type': 'application/octet-stream' } })).catch(() => undefined);
  return buf.buffer;
}

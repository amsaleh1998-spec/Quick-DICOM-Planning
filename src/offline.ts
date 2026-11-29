// Offline use: every file of this build – also those loaded only when first used (the waxup
// editing, scan alignment, the mesh editor, the dual scan, the PDF report, the image codecs, the AI
// runtime under ort/) – fetched once into the service worker's cache, so the whole app works without
// a network. The list comes from build.json, written at build time (vite.config.ts). The AI model
// (about 61 MB) is a separate choice and goes into its own cache (src/ai/modelCache.ts).

import { modelCached, modelCacheName, modelFile, modelFiles, modelManifest } from './ai/modelCache';

/** build.json */
export interface BuildInfo {
  /** this build (a hash of its files) */
  version: string;
  /** the app's version (package.json) */
  app: string;
  /** date of the build (YYYY-MM-DD) */
  built: string;
  files: { path: string; bytes: number; demand: boolean }[];
  model: { path: string; bytes: number }[];
}

/** the service worker's cache (public/sw.js) */
const CACHE = 'qdp-v1';
/** what was downloaded last: which build, when */
const SAVED_KEY = 'qdp.offline';
/** the page itself, besides the build's files */
const PAGES = ['./', 'index.html', 'mobile.html', 'manifest.webmanifest', 'build.json'];
const AT_ONCE = 4;

export interface Saved {
  version: string;
  app: string;
  built: string;
  at: number;
}

const abs = (p: string) => new URL(p, document.baseURI).href;
export const modelBase = () => abs('models/dentalsegmentator/');

/** This build's file list (null in the development server, which has none). */
export async function currentBuild(): Promise<BuildInfo | null> {
  try {
    const r = await fetch(abs('build.json'), { cache: 'no-cache' });
    return r.ok ? ((await r.json()) as BuildInfo) : null;
  } catch {
    return null;
  }
}

export function savedOffline(): Saved | null {
  try {
    const s = localStorage.getItem(SAVED_KEY);
    return s ? (JSON.parse(s) as Saved) : null;
  } catch {
    return null;
  }
}

/** Total size of the default download (the build's files, not the model). */
export const downloadBytes = (b: BuildInfo) => b.files.reduce((a, f) => a + f.bytes, 0);
export const modelBytes = (b: BuildInfo) => b.model.reduce((a, f) => a + f.bytes, 0);

/** Which of this build's files are not in the cache (none: the app works offline). */
export async function missingFiles(b: BuildInfo): Promise<string[]> {
  if (typeof caches === 'undefined') return b.files.map((f) => f.path);
  const c = await caches.open(CACHE);
  const out: string[] = [];
  for (const f of b.files) if (!(await c.match(abs(f.path), { ignoreVary: true }))) out.push(f.path);
  return out;
}

export interface OfflineState {
  /** every file of this build is kept */
  complete: boolean;
  /** a download of an earlier build (now out of date), or of this one */
  saved: Saved | null;
  /** the AI model is kept too */
  model: boolean;
}

export async function offlineState(b: BuildInfo): Promise<OfflineState> {
  const [missing, model] = await Promise.all([missingFiles(b), modelCached(modelBase(), await modelManifest(modelBase())).catch(() => false)]);
  return { complete: missing.length === 0, saved: savedOffline(), model };
}

/** Ask the browser to keep this site's storage (not cleared when space runs low). */
export async function askPersistent(): Promise<boolean> {
  try {
    return (await navigator.storage?.persisted?.()) || (await navigator.storage?.persist?.()) || false;
  } catch {
    return false;
  }
}

/**
 * Fetch every file of the build (and the model, when asked) into the caches. `progress` gets the
 * bytes done and in all; files already kept count as done at once.
 */
export async function downloadForOffline(b: BuildInfo, withModel: boolean, progress: (done: number, total: number) => void): Promise<void> {
  const total = downloadBytes(b) + (withModel ? modelBytes(b) : 0);
  let done = 0;
  const add = (n: number) => {
    done += n;
    progress(Math.min(done, total), total);
  };
  progress(0, total);
  const cache = await caches.open(CACHE);
  const queue = [...PAGES.map((path) => ({ path, bytes: 0 })), ...b.files];
  const one = async (f: { path: string; bytes: number }) => {
    const req = new Request(abs(f.path));
    // the page and its list are always fetched fresh; the build's files only once
    if (f.bytes && (await cache.match(req, { ignoreVary: true }))) return add(f.bytes);
    const res = await fetch(req, { cache: 'no-cache' });
    if (!res.ok || !res.body) throw new Error(`${f.path}: HTTP ${res.status}`);
    const reader = res.body.getReader();
    const parts: Uint8Array[] = [];
    let n = 0;
    for (;;) {
      const r = await reader.read();
      if (r.done) break;
      parts.push(r.value);
      n += r.value.length;
      if (f.bytes) add(r.value.length);
    }
    if (f.bytes && n < f.bytes) add(f.bytes - n); // (sent compressed: the sizes are of the files)
    await cache.put(req, new Response(new Blob(parts as BlobPart[]), { status: res.status, statusText: res.statusText, headers: res.headers }));
  };
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let f = queue.shift(); f; f = queue.shift()) await one(f);
    }),
  );
  if (withModel) {
    const base = modelBase();
    const man = await modelManifest(base);
    const name = modelCacheName(man.version);
    for (const f of modelFiles(man)) await modelFile(base, name, f, add); // (its manifest is kept by modelManifest)
  }
  try {
    localStorage.setItem(SAVED_KEY, JSON.stringify({ version: b.version, app: b.app, built: b.built, at: Date.now() } satisfies Saved));
  } catch {
    /* storage unavailable */
  }
}

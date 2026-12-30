// Parts of the app that load when first used, not with the page: the waxup's editing and panel,
// scan alignment, the mesh editor, the dual scan, the trackpad guide and the PDF report. Loading
// shows when it takes a moment; when it cannot load (offline) a message says so.

import { hideLoading, setStatus, showLoading } from './shell';

const loaded = new Map<string, Promise<unknown>>();

/**
 * The module `load` brings in, once (later calls get the same). Rejects – after saying so in the
 * status bar – when it cannot be loaded; a later call tries again.
 */
export function feature<T>(name: string, load: () => Promise<T>): Promise<T> {
  let p = loaded.get(name) as Promise<T> | undefined;
  if (!p) {
    // a loading note only when it takes a moment (usually it comes from the cache at once)
    const note = setTimeout(() => showLoading(`Loading ${name}…`, 0.5), 150);
    p = load().then(
      (m) => {
        clearTimeout(note);
        hideLoading();
        return m;
      },
      (e) => {
        clearTimeout(note);
        hideLoading();
        loaded.delete(name);
        console.error(`[load] ${name}`, e);
        setStatus(
          `Could not load ${name}: this part of the app is downloaded when it is first used, and the network cannot be reached. Connect to the internet and try again – or, once online, Settings → Download everything for offline use.`,
          true,
        );
        throw e;
      },
    );
    loaded.set(name, p);
  }
  return p;
}

/**
 * An import that can be tried again after it failed: the browser remembers a module that could not
 * be fetched and fails every later import of the same address, so the next try asks for it under a
 * new one (the same file, `?retry=n` added; the parts it imports keep their addresses).
 */
export function retryable<T>(load: () => Promise<T>): () => Promise<T> {
  let failed: string | null = null;
  let n = 0;
  return () =>
    (failed ? (import(/* @vite-ignore */ `${failed}?retry=${++n}`) as Promise<T>) : load()).catch((e: unknown) => {
      const url = /\bhttps?:\/\/[^\s'"?]+\.js/.exec(String((e as Error)?.message ?? e));
      if (url) failed = url[0];
      throw e;
    });
}

/** Load a part and use it; when it cannot be loaded the status bar has already said why. */
export function withFeature<T>(name: string, load: () => Promise<T>, use: (m: T) => void | Promise<void>): void {
  feature(name, load).then(use, () => {});
}

/** Whether a part has been loaded (its promise settled successfully is not tracked: started is enough). */
export function featureStarted(name: string): boolean {
  return loaded.has(name);
}

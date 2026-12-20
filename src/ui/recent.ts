// Recently opened scans and projects, for one-click reopening (start screen, Open ▾ menu).
// Only possible where the browser gives the app file / folder handles (Chrome, Edge): the
// handles are kept in IndexedDB, and reopening asks for read access again if needed.

import { DirLike, folderFiles, withLimit } from '../folderFiles';
import { repairMojibake } from '../dicomText';

type Perm = 'granted' | 'denied' | 'prompt';
interface PermHandle extends FileSystemHandle {
  queryPermission?(o: { mode: 'read' }): Promise<Perm>;
  requestPermission?(o: { mode: 'read' }): Promise<Perm>;
}

export interface RecentEntry {
  id: string;
  /** patient (or file) name */
  label: string;
  /** scan date, kind */
  sub: string;
  kind: 'folder' | 'files' | 'project';
  handles: FileSystemHandle[];
  /** the Windows app: what it opened, by path (a double-clicked scan's folder, a project) – no handles */
  paths?: string[];
  /** folder: how deep to look for files */
  depth: number;
  when: number;
}

/** What is being opened right now (set before loading, stored once the load succeeded). */
export type RecentSource = Pick<RecentEntry, 'kind' | 'handles' | 'depth' | 'paths'>;

const DB = 'qdp-recent';
const STORE = 'kv';
const KEY = 'list';
const MAX = 8;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function listRecent(): Promise<RecentEntry[]> {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const req = db.transaction(STORE).objectStore(STORE).get(KEY);
      // (names read before character sets were supported: "ÐÐ¾Ñ…" back to the name)
      req.onsuccess = () => resolve(((req.result as RecentEntry[] | undefined) ?? []).map((e) => ({ ...e, label: repairMojibake(e.label) ?? e.label })));
      req.onerror = () => resolve([]);
    });
  } catch {
    return [];
  }
}

async function write(list: RecentEntry[]) {
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(list, KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    /* storage unavailable: nothing is remembered */
  }
}

async function sameEntry(a: FileSystemHandle[], b: FileSystemHandle[]): Promise<boolean> {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    try {
      // a handle kept from an earlier session may not answer at all: then it is not the same
      if (!(await withLimit(a[i].isSameEntry(b[i]), 'Comparing files', 2000))) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/** The same path (Windows: letter case does not count). */
const samePaths = (a: string[], b: string[]) => a.length === b.length && a.every((p, i) => p.toLowerCase() === b[i].toLowerCase());

export async function addRecent(src: RecentSource, label: string, sub: string): Promise<void> {
  if (!src.handles.length && !src.paths?.length) return;
  const list = await listRecent();
  const keep: RecentEntry[] = [];
  for (const e of list) {
    const same = src.paths?.length ? !!e.paths?.length && samePaths(e.paths, src.paths) : !e.paths?.length && e.kind === src.kind && (await sameEntry(e.handles, src.handles));
    if (!same) keep.push(e);
  }
  const entry: RecentEntry = { ...src, id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, label, sub, when: Date.now() };
  await write([entry, ...keep].slice(0, MAX));
}

/** Empty the Recent list (only the list: the files stay where they are). */
export async function clearRecent(): Promise<void> {
  await write([]);
}

export async function removeRecent(id: string): Promise<void> {
  await write((await listRecent()).filter((e) => e.id !== id));
}

/**
 * The browser does not answer for this Recent item at all (seen with items kept from before a
 * browser / Windows update): it has to be chosen again in a picker.
 */
export class StaleAccessError extends Error {
  name = 'StaleAccessError';
}

/** Read access (asks if needed – call from a click) and the files of the entry. */
export async function readRecent(e: RecentEntry, progress?: (text: string, f: number) => void): Promise<File[]> {
  progress?.(`“${e.label}”: checking access…`, 0);
  for (const h of e.handles as PermHandle[]) {
    let p: Perm | 'no answer' | undefined;
    try {
      p = (await withLimit(h.queryPermission?.({ mode: 'read' }) ?? Promise.resolve(undefined), 'Checking access to the files', 4000)) ?? 'granted';
    } catch (err) {
      if ((err as Error).name !== 'TimeoutError') throw err;
      p = 'no answer';
    }
    if (p === 'no answer') {
      // no answer about the access: perhaps reading still works – otherwise the item is stale
      console.warn('[recent] no answer about the access to', e.label);
      try {
        const d = h as unknown as DirLike & { getFile?: () => Promise<File> };
        await withLimit<unknown>(d.kind === 'directory' ? d.values()[Symbol.asyncIterator]().next() : d.getFile!(), 'Reading', 5000);
        continue;
      } catch {
        throw new StaleAccessError(`The browser no longer answers for “${e.label}”.`);
      }
    }
    // (asking waits for the user's answer: no time limit)
    if (p !== 'granted') p = (await h.requestPermission?.({ mode: 'read' })) ?? 'denied';
    if (p !== 'granted') throw new Error('Access to the files was not allowed.');
  }
  if (e.kind === 'folder') return folderFiles(e.handles[0] as unknown as DirLike, e.depth, progress);
  progress?.(`Reading “${e.label}”…`, 0);
  return Promise.all((e.handles as FileSystemFileHandle[]).map((h) => withLimit(h.getFile(), `Reading “${h.name}”`)));
}

export function ago(t: number): string {
  const d = (Date.now() - t) / 1000;
  if (d < 90) return 'just now';
  if (d < 3600) return `${Math.round(d / 60)} min ago`;
  if (d < 86400 * 1.5) return `${Math.round(d / 3600)} h ago`;
  const days = Math.round(d / 86400);
  return days < 14 ? `${days} days ago` : new Date(t).toLocaleDateString();
}

type HandleItem = DataTransferItem & { getAsFileSystemHandle?(): Promise<FileSystemHandle | null> };

/**
 * Handles of dropped files / folders (Chrome, Edge), so a drop can be listed under Recent too.
 * Must be called synchronously inside the drop event – the items are gone after the first await.
 */
export function handlesFromDrop(dt: DataTransfer): Promise<FileSystemHandle[]> {
  const ps: Promise<FileSystemHandle | null>[] = [];
  for (const item of Array.from(dt.items) as HandleItem[]) {
    if (item.kind !== 'file' || !item.getAsFileSystemHandle) continue;
    try {
      ps.push(item.getAsFileSystemHandle().catch(() => null));
    } catch {
      /* not offered for this item */
    }
  }
  return Promise.all(ps).then((hs) => hs.filter((h): h is FileSystemHandle => !!h));
}

/** What a drop of these handles should be remembered as (null: not worth remembering). */
export function recentFromHandles(hs: FileSystemHandle[], depth = 4): RecentSource | null {
  if (hs.length === 1 && hs[0].kind === 'directory') return { kind: 'folder', handles: hs, depth };
  if (!hs.length || hs.length > 2 || hs.some((h) => h.kind !== 'file')) return null;
  return { kind: /\.(zip|qdp)$/i.test(hs[0].name) ? 'project' : 'files', handles: hs, depth: 0 };
}

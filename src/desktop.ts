// The Windows and Mac program (desktop/): the web app in its own window, everything installed with it. Its
// preload script hands the page this bridge; in a browser there is none.

export interface UpdateCheck {
  ok: boolean;
  current: string;
  /** why the check failed */
  error?: string;
  latest?: string;
  /** a newer version is published */
  available?: boolean;
  published?: string | null;
  notes?: string;
  /** its release page, and the installer to download */
  page?: string;
  download?: string | null;
  size?: number | null;
}

export interface DesktopBridge {
  info(): Promise<{ version: string; releases: string; platform: string }>;
  checkForUpdate(): Promise<UpdateCheck>;
  /** open a release download or page in the user's browser */
  openExternal(url: string): Promise<void>;
  /** files opened with the program (a project, or a DICOM file with the files of its folder), read from their url */
  onOpenFiles(cb: (msg: OpenedFiles) => void): void;
  /** write a project to its path (one the program handed over, or chosen in its save dialog) */
  saveBegin(path: string): Promise<number>;
  saveChunk(id: number, data: Uint8Array): Promise<void>;
  saveEnd(id: number, ok: boolean): Promise<void>;
  /** the program's save dialog, opening on `suggested`: the chosen path, or null */
  saveDialog(suggested: string | null): Promise<string | null>;
  /** the window was asked to close with unsaved changes */
  onCloseRequested(cb: () => void): void;
  /** close this tab (the user saved, or does not want the changes) */
  closeNow(): Promise<void>;
  /** the closing question was cancelled: nothing closes */
  closeCancelled(): Promise<void>;
  /** close the window: every tab, each with changes asks first */
  closeWindow(): Promise<void>;
  /** this tab's state: a dot on its tab; a double-clicked file opens in a new tab when it has a scan */
  tabState(st: { unsaved: boolean; scan: boolean }): void;
  /** a new tab (Ctrl+T) */
  newTab(): Promise<void>;
  /** open again what the program listed under Recent (its path): the files, or null when it is gone */
  reopen(path: string): Promise<OpenedFiles | null>;
  /** whether DICOM files open here with a double-click (Windows and Mac) */
  dicomStatus(): Promise<DicomStatus>;
  /** set it up (Windows may then ask which app to use) or remove it */
  setDicom(on: boolean): Promise<DicomStatus & { asked?: boolean }>;
  /** show Windows' "open with" choice again */
  askDicom(): Promise<DicomStatus>;
}

export interface OpenedFiles {
  files: { name: string; size: number; url: string }[];
  /** the folder that was read, for a DICOM file */
  folder: string | null;
  /** the file that was double-clicked */
  clicked: string;
  /** a project's path: Save writes to it again */
  path?: string | null;
  /** what to list under Recent: a scan's folder, a project's or file's path (none for a library) */
  source?: string | null;
  kind?: 'folder' | 'files' | 'project';
}

export interface DicomStatus {
  /** on Windows, and on a Mac once it is in the Applications folder */
  supported: boolean;
  /** set up for this program */
  registered?: boolean;
  /** Windows / macOS opens .dcm files with it */
  isDefault?: boolean;
  /** the program used for .dcm files instead */
  other?: string | null;
  /** macOS asks the user first, in a window of its own (macOS 26 and later) */
  asking?: boolean;
}

// (globalThis: also read in workers, which have no bridge)
export const desktop: DesktopBridge | null = (globalThis as unknown as { qdpDesktop?: DesktopBridge }).qdpDesktop ?? null;
export const IS_DESKTOP = !!desktop;
/** the Mac program (else the Windows one) */
export const DESKTOP_MAC = IS_DESKTOP && /Mac/i.test(globalThis.navigator?.platform ?? '');

/** Write a file through the program, in parts (a project can be hundreds of MB). */
export async function writeByPath(path: string, blob: Blob, progress?: (f: number) => void): Promise<void> {
  if (!desktop) throw new Error('not in the desktop app');
  const id = await desktop.saveBegin(path);
  const CHUNK = 8 << 20;
  try {
    for (let at = 0; at < blob.size; at += CHUNK) {
      await desktop.saveChunk(id, new Uint8Array(await blob.slice(at, at + CHUNK).arrayBuffer()));
      progress?.(Math.min(1, (at + CHUNK) / blob.size));
    }
  } catch (e) {
    await desktop.saveEnd(id, false).catch(() => {});
    throw e;
  }
  await desktop.saveEnd(id, true);
}

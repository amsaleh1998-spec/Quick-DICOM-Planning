// The Windows program (desktop/): the web app in its own window, everything installed with it. Its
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
  onOpenFiles(cb: (files: { name: string; data: Uint8Array }[]) => void): void;
}

// (globalThis: also read in workers, which have no bridge)
export const desktop: DesktopBridge | null = (globalThis as unknown as { qdpDesktop?: DesktopBridge }).qdpDesktop ?? null;
export const IS_DESKTOP = !!desktop;

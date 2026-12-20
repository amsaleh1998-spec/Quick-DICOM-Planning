// "Get the Windows app" on the website: the installer of the latest release, looked up on GitHub
// when it is offered (its name carries the version), with the release page as the fallback.

export const RELEASES_API = 'https://api.github.com/repos/amsaleh1998-spec/quick-dicom-planning/releases/latest';
export const RELEASES_PAGE = 'https://github.com/amsaleh1998-spec/quick-dicom-planning/releases/latest';

export interface WindowsRelease {
  version: string;
  url: string;
  size: number;
  published: string;
}

let latest: Promise<WindowsRelease | null> | null = null;

/** The latest release's installer, or null when GitHub cannot be reached (looked up once per page). */
export function latestWindowsApp(): Promise<WindowsRelease | null> {
  latest ??= (async () => {
    try {
      const res = await fetch(RELEASES_API, { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store' });
      if (!res.ok) return null;
      const r = (await res.json()) as {
        tag_name?: string;
        published_at?: string;
        assets?: { name: string; browser_download_url: string; size: number }[];
      };
      const exe = r.assets?.find((a) => /\.exe$/i.test(a.name));
      if (!exe || !r.tag_name) return null;
      return { version: r.tag_name.replace(/^v/, ''), url: exe.browser_download_url, size: exe.size, published: r.published_at ?? '' };
    } catch {
      return null;
    }
  })();
  const p = latest;
  void p.then((r) => {
    if (!r && latest === p) latest = null; // try again next time
  });
  return p;
}

const mb = (n: number) => `${Math.round(n / 1048576)} MB`;

/** The body of the "Windows app" dialog; the download button is filled in by bindWindowsAppDownload. */
export function windowsAppSection(): string {
  return `
  <p>The same app as a Windows program of its own:</p>
  <ul class="winapp-points">
    <li><b>Works offline.</b> Everything, the AI segmentation included, is installed on the computer – nothing is fetched from the internet while you work.</li>
    <li><b>Uses the fast graphics card</b> (NVIDIA or AMD rather than the built-in Intel graphics) by itself – no Windows or browser settings to change.</li>
    <li><b>Tells you when a new version is out</b> – you choose whether and when to install it.</li>
    <li><b>Double-click any DICOM file of a scan</b> in Explorer and the whole CBCT opens (switched on in its Settings) – no helper needed; <b>.qdp</b> projects open with a double-click too.</li>
  </ul>
  <div class="winapp-get">
    <a class="winapp-dl" href="${RELEASES_PAGE}" target="_blank" rel="noopener">Download for Windows</a>
    <span class="muted small winapp-meta">Windows 10 or 11, 64-bit</span>
  </div>
  <ol>
    <li>Run the downloaded <b>Quick-DICOM-Planning-Setup</b> file. It installs for your Windows user only – no admin rights.</li>
    <li>If Windows says <i>Windows protected your PC</i> (the installer is not signed): <b>More info → Run anyway</b>.</li>
  </ol>
  <p class="muted small">The program keeps its own settings and implant libraries: import your <b>.qdplib</b> files in it once.
    Plans move between the two as saved projects (<b>.qdp</b>).</p>`;
}

/** Point the dialog's download button straight at the latest installer, with its version and size. */
export async function bindWindowsAppDownload(root: ParentNode) {
  const a = root.querySelector<HTMLAnchorElement>('.winapp-dl');
  const meta = root.querySelector<HTMLElement>('.winapp-meta');
  if (!a) return;
  const r = await latestWindowsApp();
  if (!r || !a.isConnected) return;
  a.href = r.url;
  // (still in a new tab: a download started from this page would first ask about an unsaved plan)
  if (meta) meta.textContent = `Version ${r.version} · ${mb(r.size)} · Windows 10 or 11, 64-bit`;
}

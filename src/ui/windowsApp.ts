// "Get the Windows app" / "Get the Mac app" on the website: the downloads of the latest release,
// looked up on GitHub when offered (their names carry the version), with the release page as the fallback.

export const RELEASES_API = 'https://api.github.com/repos/amsaleh1998-spec/quick-dicom-planning/releases/latest';
export const RELEASES_PAGE = 'https://github.com/amsaleh1998-spec/quick-dicom-planning/releases/latest';

interface Download {
  url: string;
  size: number;
}
export interface WindowsRelease extends Download {
  version: string;
  published: string;
}
interface Release {
  version: string;
  published: string;
  windows: Download | null;
  /** Apple silicon, and Macs with an Intel processor */
  macArm: Download | null;
  macIntel: Download | null;
}

let latest: Promise<Release | null> | null = null;

/** The latest release's Windows installer, or null when GitHub cannot be reached. */
export async function latestWindowsApp(): Promise<WindowsRelease | null> {
  const r = await latestRelease();
  return r?.windows ? { version: r.version, published: r.published, ...r.windows } : null;
}

/** The latest release (looked up once per page). */
function latestRelease(): Promise<Release | null> {
  latest ??= (async () => {
    try {
      const res = await fetch(RELEASES_API, { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store' });
      if (!res.ok) return null;
      const r = (await res.json()) as {
        tag_name?: string;
        published_at?: string;
        assets?: { name: string; browser_download_url: string; size: number }[];
      };
      if (!r.tag_name) return null;
      const find = (name: RegExp): Download | null => {
        const a = r.assets?.find((x) => name.test(x.name));
        return a ? { url: a.browser_download_url, size: a.size } : null;
      };
      return { version: r.tag_name.replace(/^v/, ''), published: r.published_at ?? '', windows: find(/\.exe$/i), macArm: find(/-mac-arm64\.dmg$/i), macIntel: find(/-mac-x64\.dmg$/i) };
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

const MAC_NEEDS = 'macOS 13 or later';

/** The body of the "Mac app" dialog; its buttons are filled in by bindMacAppDownload. */
export function macAppSection(): string {
  return `
  <p>The same app as a Mac program of its own:</p>
  <ul class="winapp-points">
    <li><b>Works offline.</b> Everything, the AI segmentation included, is on the Mac – nothing is fetched from the internet while you work.</li>
    <li><b>Double-click any DICOM file of a scan</b> in Finder and the whole CBCT opens (switched on in its Settings) – no helper needed; <b>.qdp</b> projects open with a double-click too.</li>
    <li><b>Several scans at once</b>, each in a tab of its own.</li>
    <li><b>Tells you when a new version is out</b> – you choose whether and when to install it.</li>
  </ul>
  <div class="winapp-get">
    <a class="winapp-dl macapp-arm" href="${RELEASES_PAGE}" target="_blank" rel="noopener">Download for Apple silicon (M1 and later)</a>
    <a class="winapp-dl macapp-intel" href="${RELEASES_PAGE}" target="_blank" rel="noopener">Download for Intel Macs</a>
  </div>
  <p class="muted small winapp-meta">${MAC_NEEDS}</p>
  <p class="muted small">Which one? Apple menu → <b>About This Mac</b>: <i>Chip: Apple M…</i> = Apple silicon (most Macs since the end of 2020), <i>Processor: Intel</i> = Intel.</p>
  <ol>
    <li>Open the downloaded <b>.dmg</b> file and drag <b>Quick DICOM Planning</b> onto <b>Applications</b>.</li>
    <li>Open it from Applications. The first time, macOS says it <i>could not verify</i> the app (it is not signed with a
      paid Apple certificate): click <b>Done</b>, then open the Apple menu → <b>System Settings → Privacy &amp; Security</b>, scroll down and click
      <b>Open Anyway</b>. This is needed once per version.</li>
  </ol>
  <p class="muted small">The program keeps its own settings and implant libraries: import your <b>.qdplib</b> files in it once.
    Plans move between the two as saved projects (<b>.qdp</b>).</p>`;
}

/** Point the dialog's buttons straight at the latest disk images, with their version and size. */
export async function bindMacAppDownload(root: ParentNode) {
  const arm = root.querySelector<HTMLAnchorElement>('.macapp-arm'), intel = root.querySelector<HTMLAnchorElement>('.macapp-intel');
  const meta = root.querySelector<HTMLElement>('.winapp-meta');
  if (!arm || !intel) return;
  const r = await latestRelease();
  if (!r?.macArm || !r.macIntel || !arm.isConnected) return;
  arm.href = r.macArm.url;
  intel.href = r.macIntel.url;
  if (meta) meta.textContent = `Version ${r.version} · ${mb(r.macArm.size)} (Apple silicon), ${mb(r.macIntel.size)} (Intel) · ${MAC_NEEDS}`;
}

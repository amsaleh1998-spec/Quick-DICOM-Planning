// The implant library creator (loaded when first opened, from Implants panel → Implant library):
// build a library file (.qdplib) from one's own STL files, or open one to edit it, merge another
// into it, add abutments, and save it – then use it in the app at once. Nothing leaves the computer.
//
// Layout: the library as a tree (ranges → systems → implants and abutments) on the left, a 3D
// preview of what is selected in the middle (its axis and platform marked; an abutment on an implant
// it fits, with its prosthetic axis), and the selected item's fields on the right. STL files are
// read and reduced in workers (src/creator/meshPool.ts), with progress in the footer.

import { ask, choose } from '../ui/dialog';
import { escapeHtml } from '../ui/shell';
import { deliverFile } from '../ui/save';
import { writeZip } from '../zip';
import { vertexNormals } from '../meshio';
import { MeshViewer, ViewerMesh } from '../meshViewer';
import type { Vec3 } from '../math';
import { LibraryFile, installedLibrary, installedLibraryFile, readLibraryFile, summarize } from '../implantLibrary';
import { PlainMesh, ProstheticAxis, axisAngle, parseSleevePath, clean, parseAbutmentPath, parseImplantPath } from '../libraryFormat';
import { AxisChoice, UNIT_SCALES } from '../libraryMesh';
import { processStl } from './meshPool';
import { hollowCylinder } from '../guide/tubeMesh';
import {
  CAbutment,
  CLibrary,
  CPin,
  CSleeve,
  CRange,
  CSize,
  CSystem,
  Conflict,
  Resolution,
  abutmentEntry,
  abutmentPositions,
  axisOf,
  countOf,
  fromLibraryFile,
  labelOf,
  libraryFileEntries,
  mergeLibrary,
  move,
  newLibrary,
  newPin,
  newSleeve,
  nextVersion,
  problems,
  rangeNamed,
  refSize,
  removeSize,
  sizeMeasure,
  sizePositions,
  systemNamed,
  uid,
} from './model';

export interface CreatorHooks {
  /** use a library in the app (as an import of its file) */
  useLibrary(lib: LibraryFile): Promise<boolean>;
}

type Sel =
  | { kind: 'range'; r: CRange }
  | { kind: 'system'; r: CRange; s: CSystem }
  | { kind: 'size'; r: CRange; s: CSystem; z: CSize }
  | { kind: 'abutment'; r: CRange; s: CSystem; a: CAbutment }
  | { kind: 'sleeve'; r: CRange; s: CSystem; v: CSleeve }
  | { kind: 'pin'; r: CRange; p: CPin }
  | null;

const IMPLANT_RGB: [number, number, number] = [196, 198, 204]; // titanium
const ABUTMENT_RGB: [number, number, number] = [140, 180, 230];
const SLEEVE_RGB: [number, number, number] = [188, 196, 210];
const PIN_RGB: [number, number, number] = [176, 156, 255];
const LIB_FILE_TYPE = { description: 'Implant library', accept: { 'application/octet-stream': ['.qdplib'] } };
const VIEW_DIR: Vec3 = [0.55, 1, -0.32];
const UP: Vec3 = [0, 0, 1];

const num = (v: number, d = 2) => (Number.isFinite(v) ? +v.toFixed(d) : 0);
const fmt = (v: number, d = 2) => (Number.isFinite(v) ? String(+v.toFixed(d)) : '–');

let open: Creator | null = null;

/** Open the library creator (one at a time). */
export function openCreator(hooks: CreatorHooks): Creator {
  if (open) return open;
  open = new Creator(hooks);
  return open;
}

class Creator {
  lib: CLibrary = newLibrary();
  sel: Sel = null;
  dirty = false;
  /** where the library came from (for its title) */
  origin = 'New library';
  private m: HTMLDivElement;
  private tree: HTMLElement;
  private fields: HTMLElement;
  private viewer: MeshViewer;
  private viewWrap: HTMLElement;
  private legend: HTMLElement;
  private progress: HTMLElement;
  private summary: HTMLElement;
  private inputs: Record<'stl' | 'folder' | 'abutments' | 'lib' | 'merge' | 'shape', HTMLInputElement>;
  private jobs = { total: 0, done: 0, f: new Map<number, number>() };
  private lastShown: unknown = null;
  /** the size an abutment is shown on, where it is in the platform frame */
  private showOn = new WeakMap<CAbutment, number>();
  private onUnload = (e: BeforeUnloadEvent) => {
    if (!this.dirty) return;
    e.preventDefault();
    e.returnValue = '';
  };
  private onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || document.querySelector('.app-ask')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    void this.close();
  };

  constructor(private hooks: CreatorHooks) {
    this.m = document.createElement('div');
    this.m.className = 'modal-backdrop lc-backdrop';
    this.m.innerHTML = `
      <div class="modal lib-creator" role="dialog" aria-modal="true" aria-labelledby="lc-title">
        <header>
          <h2 id="lc-title">Implant library creator</h2>
          <button class="modal-close" title="Close (Esc)">×</button>
        </header>
        <div class="lc-bar" role="toolbar" aria-label="Library">
            <button data-a="new" title="Start a new, empty library">New</button>
            <button data-a="open" title="Open a library file (.qdplib) from this computer to edit it">Open file…</button>
            <button data-a="installed" title="Edit the library imported into this browser">Open imported</button>
            <button data-a="merge" title="Bring the implants and abutments of another library file into this one">Merge file…</button>
            <span class="lc-sep"></span>
            <button data-a="stl" title="Add implants from STL files (several at once). Names like “4.1 x 10 mm.stl” give the size.">Add implants…</button>
            <button data-a="folder" title="Add a folder laid out as <Range>/Implants/<System>/<d x L mm>.stl, <Range>/Abutments/<System>/<name>.stl and <Range>/Sleeves/<System>/<name>.json">Add folder…</button>
            <button data-a="abutments" title="Add abutments (STL, in the frame of their implants' files) to the selected system">Add abutments…</button>
            <button data-a="sleeve" title="Add a guide sleeve (the metal insert of a surgical guide) to the selected system">Add sleeve</button>
            <button data-a="pin" title="Add an anchor (fixation) pin, with its sleeve, to the selected range">Add pin</button>
        </div>
        <div class="lc-body">
          <aside class="lc-tree" aria-label="Library contents"></aside>
          <div class="lc-view"><div class="lc-legend small"></div></div>
          <aside class="lc-fields" aria-label="Selected item"></aside>
        </div>
        <div class="lc-progress hidden" role="status"><span></span><div class="lib-progress"><div></div></div></div>
        <footer>
          <p class="lc-notice small">
            <b>Demonstration and education only</b> – not for clinical use. The models you import are your own responsibility: you need the right to use them. Nothing is uploaded.
          </p>
          <span class="lc-summary small"></span>
          <button data-a="save" class="primary" title="Save the library as a .qdplib file on this computer">Save library file…</button>
        </footer>
        <input id="lc-stl-input" type="file" accept=".stl" multiple class="hidden" />
        <input id="lc-folder-input" type="file" webkitdirectory multiple class="hidden" />
        <input id="lc-abutment-input" type="file" accept=".stl" multiple class="hidden" />
        <input id="lc-shape-input" type="file" accept=".stl" class="hidden" />
        <input id="lc-lib-input" type="file" accept=".qdplib,.zip" class="hidden" />
        <input id="lc-merge-input" type="file" accept=".qdplib,.zip" class="hidden" />
      </div>`;
    const q = <T extends HTMLElement>(s: string) => this.m.querySelector<T>(s)!;
    this.tree = q('.lc-tree');
    this.fields = q('.lc-fields');
    this.viewWrap = q('.lc-view');
    this.legend = q('.lc-legend');
    this.progress = q('.lc-progress');
    this.summary = q('.lc-summary');
    this.inputs = { stl: q('#lc-stl-input'), folder: q('#lc-folder-input'), abutments: q('#lc-abutment-input'), lib: q('#lc-lib-input'), merge: q('#lc-merge-input'), shape: q('#lc-shape-input') };
    this.viewer = new MeshViewer('');
    this.viewWrap.prepend(this.viewer.el);
    q<HTMLButtonElement>('.modal-close').onclick = () => void this.close();
    this.m.querySelectorAll<HTMLButtonElement>('[data-a]').forEach((b) => (b.onclick = () => void this.action(b.dataset.a!)));
    this.inputs.stl.onchange = () => this.takeFiles(this.inputs.stl, 'implant');
    this.inputs.folder.onchange = () => this.takeFiles(this.inputs.folder, 'auto');
    this.inputs.abutments.onchange = () => this.takeFiles(this.inputs.abutments, 'abutment');
    this.inputs.lib.onchange = () => {
      const f = this.inputs.lib.files?.[0];
      if (f) void this.openFile(f);
    };
    this.inputs.merge.onchange = () => {
      const f = this.inputs.merge.files?.[0];
      if (f) void this.mergeFile(f);
    };
    this.inputs.shape.onchange = () => {
      const f = this.inputs.shape.files?.[0];
      if (f && this.sel?.kind === 'sleeve') void this.sleeveShape(this.sel.v, f);
    };
    // STL files (or a library file) dropped on it
    // (not to the app behind it, which would open them as scans)
    this.m.addEventListener('dragover', (e) => (e.preventDefault(), e.stopPropagation()));
    this.m.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const files = [...(e.dataTransfer?.files ?? [])];
      const lib = files.find((f) => /\.(qdplib|zip)$/i.test(f.name));
      if (lib) void (this.lib.ranges.length ? this.mergeFile(lib) : this.openFile(lib));
      else void this.addFiles(files, 'auto');
    });
    window.addEventListener('keydown', this.onKey, true);
    window.addEventListener('beforeunload', this.onUnload);
    document.body.append(this.m);
    (window as unknown as { libraryCreator?: Creator }).libraryCreator = this;
    this.render();
  }

  // ---- actions ---------------------------------------------------------------------------------

  private async action(a: string) {
    switch (a) {
      case 'new':
        if (await this.mayDiscard('Start a new library?')) this.setLibrary(newLibrary(), 'New library');
        return;
      case 'open':
        if (await this.mayDiscard('Open another library?')) this.pick(this.inputs.lib);
        return;
      case 'installed':
        if (await this.mayDiscard('Open the imported library?')) await this.openInstalled();
        return;
      case 'merge':
        this.pick(this.inputs.merge);
        return;
      case 'stl':
        this.pick(this.inputs.stl);
        return;
      case 'folder':
        this.pick(this.inputs.folder);
        return;
      case 'abutments':
        if (!this.currentSystem()) {
          this.note('Select the system the abutments belong to (or add its implants first).', true);
          return;
        }
        this.pick(this.inputs.abutments);
        return;
      case 'sleeve': {
        const cur = this.currentSystem();
        if (!cur) {
          this.note('Select the system the sleeve belongs to (or add its implants first).', true);
          return;
        }
        const v = newSleeve(freeIn('Sleeve', cur.s.sleeves.map((x) => x.name)));
        cur.s.sleeves.push(v);
        this.sel = { kind: 'sleeve', r: cur.r, s: cur.s, v };
        this.changed();
        this.fields.querySelector<HTMLInputElement>('input[data-f="name"]')?.select();
        return;
      }
      case 'pin': {
        const r = this.sel?.r ?? this.lib.ranges[0] ?? rangeNamed(this.lib, 'New range');
        const p = newPin(freeIn('Anchor pin', r.pins.map((x) => x.name)));
        r.pins.push(p);
        this.sel = { kind: 'pin', r, p };
        this.changed();
        this.fields.querySelector<HTMLInputElement>('input[data-f="name"]')?.select();
        return;
      }
      case 'save':
        await this.save();
        return;
    }
  }

  private pick(input: HTMLInputElement) {
    input.value = '';
    input.click();
  }

  private takeFiles(input: HTMLInputElement, role: 'auto' | 'implant' | 'abutment') {
    const files = [...(input.files ?? [])];
    if (files.length) void this.addFiles(files, role);
  }

  /** Ask before work that is not saved is lost. */
  private async mayDiscard(title: string): Promise<boolean> {
    if (!this.dirty) return true;
    return ask({ title, text: 'The library in the creator has changes that are not saved in a library file. They are lost.', ok: 'Discard the changes', danger: true });
  }

  async close() {
    if (this.jobs.total > this.jobs.done && !(await ask({ title: 'Close the library creator?', text: 'Files are still being read; they are left out.', ok: 'Close', danger: true }))) return;
    if (!(await this.mayDiscard('Close the library creator?'))) return;
    window.removeEventListener('keydown', this.onKey, true);
    window.removeEventListener('beforeunload', this.onUnload);
    this.viewer.dispose();
    this.m.remove();
    open = null;
    delete (window as unknown as { libraryCreator?: Creator }).libraryCreator;
  }

  private setLibrary(lib: CLibrary, origin: string) {
    this.lib = lib;
    this.origin = origin;
    this.dirty = false;
    const r = lib.ranges[0], s = r?.systems[0];
    this.sel = s ? { kind: 'system', r, s } : r ? { kind: 'range', r } : null;
    this.render();
  }

  private changed() {
    this.dirty = true;
    this.render();
  }

  private note(text: string, warn = false) {
    const p = this.progress;
    p.classList.remove('hidden');
    p.classList.toggle('warn', warn);
    p.querySelector('span')!.textContent = text;
    p.querySelector<HTMLElement>('.lib-progress')!.classList.add('hidden');
    // (a warning stays until the next message)
    clearTimeout((p as unknown as { t?: number }).t);
    if (!warn) (p as unknown as { t?: number }).t = window.setTimeout(() => this.jobs.total === this.jobs.done && p.classList.add('hidden'), 6000);
  }

  // ---- opening, merging ------------------------------------------------------------------------

  async openFile(f: File) {
    try {
      const lf = await readLibraryFile(f);
      this.setLibrary(await fromLibraryFile(lf.index, lf.files, f.name), f.name);
      this.note(`Opened “${f.name}” (version ${lf.summary.library}).`);
    } catch (e) {
      this.note((e as Error).message, true);
    }
  }

  private async openInstalled() {
    try {
      const lf = await installedLibraryFile();
      if (!lf) {
        this.note('No implant library is imported into this browser.', true);
        return;
      }
      this.setLibrary(await fromLibraryFile(lf.index, lf.files, lf.name), `the imported library (version ${lf.summary.library})`);
      this.note(`Opened the imported library, version ${lf.summary.library}.`);
    } catch (e) {
      this.note((e as Error).message, true);
    }
  }

  async mergeFile(f: File) {
    try {
      const lf = await readLibraryFile(f);
      const incoming = await fromLibraryFile(lf.index, lf.files, f.name);
      let all: Resolution | null = null;
      let cancelled = false;
      const decide = async (c: Conflict): Promise<Resolution> => {
        if (all) return all;
        if (cancelled) return 'keep';
        const what = c.kind === 'size' ? `the implant ${c.name}` : c.kind === 'sleeve' ? `the sleeve “${c.name}”` : c.kind === 'pin' ? `the anchor pin “${c.name}”` : `the abutment “${c.name}”`;
        const r = await choose<Resolution>({
          title: c.kind === 'size' ? 'The same implant size' : c.kind === 'sleeve' ? 'The same sleeve' : c.kind === 'pin' ? 'The same anchor pin' : 'The same abutment',
          text: `${c.range}${c.system ? ` / ${c.system}` : ''}: both libraries hold ${what}. Keep the one here, replace it with the one from “${f.name}”, or keep both (the new one under another name)?`,
          options: [
            { value: 'keep', label: 'Keep this one' },
            { value: 'both', label: 'Keep both' },
            { value: 'replace', label: 'Replace' },
          ],
          applyToAll: 'Do the same for the other duplicates',
        });
        if (!r) {
          cancelled = true;
          return 'keep';
        }
        if (r.all) all = r.value;
        return r.value;
      };
      // merged into a copy: cancelling leaves the library as it was
      const copy: CLibrary = structuredCloneLibrary(this.lib);
      const n = await mergeLibrary(copy, incoming, decide);
      if (cancelled) {
        this.note('Merge cancelled – nothing changed.');
        return;
      }
      this.lib = copy;
      this.sel = null;
      this.changed();
      this.note(`Merged “${f.name}”: ${n.added} added, ${n.replaced} replaced, ${n.kept} kept as they were.`);
    } catch (e) {
      this.note((e as Error).message, true);
    }
  }

  // ---- adding STL files ------------------------------------------------------------------------

  /** Where items without a range / system in their path go: the selected system, or a new one. */
  private target(): { r: CRange; s: CSystem } {
    const cur = this.currentSystem();
    if (cur) return cur;
    const r = this.sel?.kind === 'range' ? this.sel.r : rangeNamed(this.lib, this.lib.ranges[0]?.name ?? 'New range');
    return { r, s: systemNamed(r, r.systems[0]?.name ?? 'New system') };
  }

  private currentSystem(): { r: CRange; s: CSystem } | null {
    const v = this.sel;
    return v && v.kind !== 'range' && v.kind !== 'pin' ? { r: v.r, s: v.s } : null;
  }

  async addFiles(files: File[], role: 'auto' | 'implant' | 'abutment') {
    // guide sleeves: <Range>/Sleeves/<System>/[<prefix>/]<name>.json (+ <name>.stl, its shape)
    const pathOf = (f: File) => (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
    const inSleeves = (f: File) => role === 'auto' && pathOf(f).split(/[\\/]/).includes('Sleeves');
    const sleeveFiles = files.filter(inSleeves);
    // anchor pins: <Range>/Pins/<name>.json
    const inPins = (f: File) => role === 'auto' && pathOf(f).split(/[\\/]/).includes('Pins') && /\.json$/i.test(f.name);
    const pinFiles = files.filter(inPins);
    files = files.filter((f) => !inSleeves(f) && !inPins(f));
    let sleevesAdded = 0;
    if (files.length && (files.some((f) => /\.stl$/i.test(f.name)) || (!sleeveFiles.length && !pinFiles.length))) await this.addFiles2(files, role);
    for (const f of pinFiles) {
      try {
        const parts = pathOf(f).split(/[\\/]/).filter(Boolean);
        const at = parts.lastIndexOf('Pins');
        const r = at > 0 ? rangeNamed(this.lib, clean(parts[at - 1])) : this.target().r;
        const j = JSON.parse(await f.text()) as { diameter: number; length: number; sleeve: { name?: string; inner: number; outer: number; height: number; offsets?: number[] } };
        const p: CPin = {
          ...newPin(clean(f.name.replace(/\.json$/i, ''))),
          diameter: +j.diameter,
          length: +j.length,
          sleeve: { name: j.sleeve.name ?? 'Sleeve', inner: +j.sleeve.inner, outer: +j.sleeve.outer, height: +j.sleeve.height, offsets: (j.sleeve.offsets ?? []).map(Number).sort((a, b) => a - b) },
          source: pathOf(f),
        };
        r.pins.push(p);
        sleevesAdded++;
        this.sel = { kind: 'pin', r, p };
      } catch (e) {
        this.note(`${f.name}: ${(e as Error).message}`, true);
      }
    }
    for (const f of sleeveFiles.filter((f) => /\.json$/i.test(f.name))) {
      try {
        const p = parseSleevePath(pathOf(f));
        const spec = JSON.parse(await f.text()) as { inner: number; outer: number; height: number; offsets?: number[] };
        const r = p.range ? rangeNamed(this.lib, p.range) : this.target().r;
        const sys = p.system ? systemNamed(r, p.system) : this.target().s;
        const fits = p.prefix ? sys.sizes.filter((z) => z.prefix === p.prefix).map((z) => z.uid) : null;
        const v: CSleeve = { ...newSleeve(p.name), fits: fits && fits.length ? fits : null, inner: +spec.inner, outer: +spec.outer, height: +spec.height, offsets: (spec.offsets ?? []).map(Number).sort((a, b) => a - b), source: pathOf(f) };
        const shape = sleeveFiles.find((g) => pathOf(g).replace(/\.stl$/i, '') === pathOf(f).replace(/\.json$/i, ''));
        sys.sleeves.push(v);
        sleevesAdded++;
        this.sel = { kind: 'sleeve', r, s: sys, v };
        if (shape) await this.sleeveShape(v, shape);
      } catch (e) {
        this.note(`${f.name}: ${(e as Error).message}`, true);
      }
    }
    if (sleevesAdded) {
      this.dirty = true;
      this.render();
    }
  }

  private async addFiles2(files: File[], role: 'auto' | 'implant' | 'abutment') {
    const stl = files.filter((f) => /\.stl$/i.test(f.name));
    const skipped = files.length - stl.length;
    if (!stl.length) {
      if (skipped) this.note('Only STL files can be added.', true);
      return;
    }
    const path = (f: File) => (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
    const isAbutment = (f: File) => role === 'abutment' || (role === 'auto' && path(f).split(/[\\/]/).includes('Abutments'));
    const implants = stl.filter((f) => !isAbutment(f)), abutments = stl.filter(isAbutment);
    // (made only when a file has no range / system in its path)
    let fb: { r: CRange; s: CSystem } | null = null;
    const fallback = () => (fb ??= this.target());
    this.jobs.total += stl.length;
    this.showProgress();
    // the last one added is selected
    const last: { sel: Sel } = { sel: null };
    let failed = 0;
    // implants first: the abutments fit them
    await Promise.all(
      implants.map(async (f) => {
        const p = parseImplantPath(path(f));
        const id = this.jobs.total * 1000 + Math.random();
        try {
          const res = await processStl(await f.arrayBuffer(), 'implant', p?.L ?? null, (x) => this.jobProgress(id, x));
          const r = p?.range ? rangeNamed(this.lib, p.range) : fallback().r;
          const s = p?.system && path(f).includes('/') ? systemNamed(r, p.system) : p?.range ? systemNamed(r, 'New system') : fallback().s;
          const z: CSize = {
            uid: uid(),
            prefix: p?.prefix ?? '',
            d: p?.d ?? 0,
            L: p?.L ?? 0,
            label: null,
            mesh: { pos: res.pos, idx: res.idx },
            corr: { scale: res.units?.scale ?? 1, axis: res.inFrame ? 'file' : 'auto', flip: false, platform: 0 },
            source: path(f),
            triangles: res.triangles,
            unitsNote: res.units ? `The file looks like ${res.units.name} (${fmt(res.units.extent)} long): scaled ×${res.units.scale}. Check it.` : undefined,
            axisNote: res.inFrame ? undefined : 'Not in the library frame: its axis and coronal end were detected. Check them.',
          };
          if (!p) {
            // no size in the name: measured
            z.L = 1; // (for measuring)
            const m = sizeMeasure(z);
            z.d = Math.round(m.dia * 10) / 10;
            z.L = Math.round(m.len * 2) / 2;
            z.prefix = clean(f.name.replace(/\.stl$/i, ''));
            z.unitsNote = (z.unitsNote ? z.unitsNote + ' ' : '') + 'The file name gives no size (“4.1 x 10 mm.stl”): diameter and length are measured – correct them.';
          }
          s.sizes.push(z);
          s.sizes.sort(bySize);
          if (last.sel?.kind !== 'abutment') last.sel = { kind: 'size', r, s, z };
        } catch (e) {
          failed++;
          console.warn('[creator]', f.name, e);
          this.note(`${f.name}: ${(e as Error).message}`, true);
        } finally {
          this.jobDone(id);
        }
      }),
    );
    await Promise.all(
      abutments.map(async (f) => {
        const p = parseAbutmentPath(path(f));
        const id = this.jobs.total * 1000 + Math.random();
        try {
          const res = await processStl(await f.arrayBuffer(), 'abutment', null, (x) => this.jobProgress(id, x));
          const r = p.range ? rangeNamed(this.lib, p.range) : fallback().r;
          const s = p.system ? systemNamed(r, p.system) : p.range ? systemNamed(r, 'New system') : fallback().s;
          const fits = p.prefix ? s.sizes.filter((z) => z.prefix === p.prefix).map((z) => z.uid) : null;
          const a: CAbutment = {
            uid: uid(),
            name: p.name,
            angle: p.angle,
            gingiva: p.gingiva,
            fits: fits && fits.length ? fits : null,
            frame: 'file',
            ref: null,
            mesh: { pos: res.pos, idx: res.idx },
            axis: null,
            source: path(f),
          };
          s.abutments.push(a);
          last.sel = { kind: 'abutment', r, s, a };
        } catch (e) {
          failed++;
          this.note(`${f.name}: ${(e as Error).message}`, true);
        } finally {
          this.jobDone(id);
        }
      }),
    );
    const added = stl.length - failed;
    if (added) {
      this.dirty = true;
      if (last.sel) this.sel = last.sel;
    }
    this.render();
    if (!failed) this.note(`${added} file${added === 1 ? '' : 's'} added${skipped ? ` (${skipped} not STL, left out)` : ''}. Check each implant’s axis and platform, and its size.`);
  }

  /** A sleeve's shape from an STL file (in its own frame: axis z, bottom at z = 0). */
  private async sleeveShape(v: CSleeve, f: File) {
    const id = Math.random();
    this.jobs.total++;
    this.showProgress();
    try {
      const res = await processStl(await f.arrayBuffer(), 'abutment', null, (x) => this.jobProgress(id, x));
      v.mesh = { pos: res.pos, idx: res.idx };
      v.source = f.name;
      this.dirty = true;
    } catch (e) {
      this.note(`${f.name}: ${(e as Error).message}`, true);
    } finally {
      this.jobDone(id);
      this.render();
    }
  }

  private jobProgress(id: number, f: number) {
    this.jobs.f.set(id, f);
    this.showProgress();
  }
  private jobDone(id: number) {
    this.jobs.f.delete(id);
    this.jobs.done++;
    if (this.jobs.done >= this.jobs.total) {
      this.jobs = { total: 0, done: 0, f: new Map() };
      this.progress.classList.add('hidden');
    } else this.showProgress();
  }
  private showProgress() {
    const { total, done, f } = this.jobs;
    if (!total) return;
    let sum = done;
    for (const v of f.values()) sum += v;
    const p = this.progress;
    p.classList.remove('hidden', 'warn');
    p.querySelector('span')!.textContent = `Reading and reducing STL files: ${Math.min(total, done + 1)} of ${total}…`;
    const bar = p.querySelector<HTMLElement>('.lib-progress')!;
    bar.classList.remove('hidden');
    (bar.firstElementChild as HTMLElement).style.width = `${Math.round((sum / total) * 100)}%`;
  }

  // ---- saving ----------------------------------------------------------------------------------

  async save() {
    if (this.jobs.total > this.jobs.done) {
      this.note('Wait until all files are read.', true);
      return;
    }
    const p = problems(this.lib);
    if (p.length) {
      await ask({ title: 'The library cannot be saved yet', text: p.slice(0, 6).join(' ') + (p.length > 6 ? ` (and ${p.length - 6} more)` : ''), ok: 'OK', cancel: 'Close' });
      return;
    }
    const version = nextVersion(this.lib, installedLibrary()?.library ?? null);
    try {
      const { index, entries } = await libraryFileEntries(this.lib, version);
      const blob = await writeZip(entries);
      const name = `implant-library-v${version}.qdplib`;
      if (!(await deliverFile(blob, name, LIB_FILE_TYPE))) return;
      this.lib.base = version;
      this.dirty = false;
      this.render();
      this.note(`Saved as “${name}” (version ${version}).`);
      if (await ask({ title: 'Use this library now?', text: `Import version ${version} into this browser, so its implants and abutments can be planned at once?`, ok: 'Use it now', cancel: 'Not now' })) {
        const files = new Map(entries.map((e) => [e.name, e.data]));
        await this.hooks.useLibrary({ index, summary: summarize(index), files, name });
      }
    } catch (e) {
      this.note(`Saving failed: ${(e as Error).message}`, true);
    }
  }

  // ---- drawing ---------------------------------------------------------------------------------

  render() {
    this.renderTree();
    this.renderFields();
    this.renderView();
    this.renderChrome();
  }

  private renderChrome() {
    const c = countOf(this.lib);
    this.summary.textContent =
      c.sizes || c.abutments || c.sleeves || c.pins
        ? `${c.systems} system${c.systems === 1 ? '' : 's'} · ${c.sizes} implant${c.sizes === 1 ? '' : 's'} · ${c.abutments} abutment${c.abutments === 1 ? '' : 's'}${c.sleeves ? ` · ${c.sleeves} sleeve${c.sleeves === 1 ? '' : 's'}` : ''}${c.pins ? ` · ${c.pins} pin${c.pins === 1 ? '' : 's'}` : ''}${this.dirty ? ' · not saved' : ''}`
        : '';
    this.m.querySelector<HTMLElement>('#lc-title')!.textContent = `Implant library creator – ${this.origin}${this.dirty ? ' •' : ''}`;
    this.m.querySelector<HTMLButtonElement>('[data-a="installed"]')!.disabled = !installedLibrary();
    this.m.querySelector<HTMLButtonElement>('[data-a="abutments"]')!.disabled = !this.currentSystem();
    this.m.querySelector<HTMLButtonElement>('[data-a="sleeve"]')!.disabled = !this.currentSystem();
  }

  private isSel(x: unknown) {
    const v = this.sel;
    if (!v) return false;
    return (v.kind === 'range' && v.r === x) || (v.kind === 'system' && v.s === x) || (v.kind === 'size' && v.z === x) || (v.kind === 'abutment' && v.a === x) || (v.kind === 'sleeve' && v.v === x) || (v.kind === 'pin' && v.p === x);
  }

  private renderTree() {
    const t = this.tree;
    if (!this.lib.ranges.length) {
      t.innerHTML = `<div class="lc-empty"><p><b>No implants yet.</b></p><p class="small muted">Add the STL files of implants – several at once, or a folder laid out by range and system – or open a library file to edit it.</p>
        <button data-e="stl" class="primary">Add implants…</button><button data-e="folder">Add folder…</button><button data-e="open">Open file…</button></div>`;
      t.querySelectorAll<HTMLButtonElement>('[data-e]').forEach((b) => (b.onclick = () => void this.action(b.dataset.e!)));
      return;
    }
    const rows: string[] = [];
    const tools = (k: string, canUp: boolean, canDown: boolean) =>
      `<span class="lc-tools"><button data-t="up" data-k="${k}" title="Move up" ${canUp ? '' : 'disabled'}>↑</button><button data-t="down" data-k="${k}" title="Move down" ${canDown ? '' : 'disabled'}>↓</button><button data-t="del" data-k="${k}" title="Delete">×</button></span>`;
    this.lib.ranges.forEach((r, ri) => {
      rows.push(`<div class="lc-row lc-r ${this.isSel(r) ? 'sel' : ''}" data-k="r${r.uid}"><span class="lc-name">${escapeHtml(r.name || '(no name)')}</span>${tools(`r${r.uid}`, ri > 0, ri < this.lib.ranges.length - 1)}</div>`);
      r.pins.forEach((p, pi) => {
        rows.push(`<div class="lc-row lc-s lc-p ${this.isSel(p) ? 'sel' : ''}" data-k="p${p.uid}"><span class="lc-kind lc-kind-pin">PIN</span><span class="lc-name">${escapeHtml(p.name || '(no name)')}</span>${tools(`p${p.uid}`, pi > 0, pi < r.pins.length - 1)}</div>`);
      });
      r.systems.forEach((s, si) => {
        rows.push(`<div class="lc-row lc-s ${this.isSel(s) ? 'sel' : ''}" data-k="s${s.uid}"><span class="lc-name">${escapeHtml(s.name || '(no name)')}</span>${tools(`s${s.uid}`, si > 0, si < r.systems.length - 1)}</div>`);
        s.sizes.forEach((z, zi) => {
          const warn = z.axisNote || z.unitsNote ? '<span class="lc-flag" title="Check this one">!</span>' : '';
          rows.push(`<div class="lc-row lc-z ${this.isSel(z) ? 'sel' : ''}" data-k="z${z.uid}"><span class="lc-name">${escapeHtml(labelOf(z))}</span>${warn}${tools(`z${z.uid}`, zi > 0, zi < s.sizes.length - 1)}</div>`);
        });
        s.abutments.forEach((a, ai) => {
          rows.push(`<div class="lc-row lc-a ${this.isSel(a) ? 'sel' : ''}" data-k="a${a.uid}"><span class="lc-kind">AB</span><span class="lc-name">${escapeHtml(a.name || '(no name)')}</span>${tools(`a${a.uid}`, ai > 0, ai < s.abutments.length - 1)}</div>`);
        });
        s.sleeves.forEach((v, vi) => {
          rows.push(`<div class="lc-row lc-a lc-l ${this.isSel(v) ? 'sel' : ''}" data-k="l${v.uid}"><span class="lc-kind lc-kind-sl">SL</span><span class="lc-name">${escapeHtml(v.name || '(no name)')}</span>${tools(`l${v.uid}`, vi > 0, vi < s.sleeves.length - 1)}</div>`);
        });
      });
    });
    rows.push(`<div class="lc-add"><button data-e="range" title="Add an empty range">+ Range</button><button data-e="system" title="Add an empty system to the selected range">+ System</button></div>`);
    t.innerHTML = rows.join('');
    t.querySelectorAll<HTMLElement>('.lc-row').forEach((row) => {
      row.onclick = (e) => {
        if ((e.target as HTMLElement).closest('.lc-tools')) return;
        this.sel = this.find(row.dataset.k!);
        this.render();
      };
      row.ondblclick = () => this.fields.querySelector<HTMLInputElement>('input[data-f="name"]')?.select();
    });
    t.querySelectorAll<HTMLButtonElement>('.lc-tools button').forEach((b) => (b.onclick = () => void this.treeTool(b.dataset.t!, b.dataset.k!)));
    t.querySelectorAll<HTMLButtonElement>('.lc-add button').forEach(
      (b) =>
        (b.onclick = () => {
          if (b.dataset.e === 'range') {
            const r: CRange = { uid: uid(), name: freeIn('New range', this.lib.ranges.map((x) => x.name)), systems: [], pins: [] };
            this.lib.ranges.push(r);
            this.sel = { kind: 'range', r };
          } else {
            const r = this.sel ? this.sel.r : (this.lib.ranges[this.lib.ranges.length - 1] ?? rangeNamed(this.lib, 'New range'));
            const s: CSystem = { uid: uid(), name: freeIn('New system', r.systems.map((x) => x.name)), sizes: [], abutments: [], sleeves: [] };
            r.systems.push(s);
            this.sel = { kind: 'system', r, s };
          }
          this.changed();
          this.fields.querySelector<HTMLInputElement>('input[data-f="name"]')?.select();
        }),
    );
    t.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
  }

  private find(k: string): Sel {
    const id = Number(k.slice(1));
    for (const r of this.lib.ranges) {
      if (k[0] === 'r' && r.uid === id) return { kind: 'range', r };
      for (const p of r.pins) if (k[0] === 'p' && p.uid === id) return { kind: 'pin', r, p };
      for (const s of r.systems) {
        if (k[0] === 's' && s.uid === id) return { kind: 'system', r, s };
        for (const z of s.sizes) if (k[0] === 'z' && z.uid === id) return { kind: 'size', r, s, z };
        for (const a of s.abutments) if (k[0] === 'a' && a.uid === id) return { kind: 'abutment', r, s, a };
        for (const v of s.sleeves) if (k[0] === 'l' && v.uid === id) return { kind: 'sleeve', r, s, v };
      }
    }
    return null;
  }

  private async treeTool(t: string, k: string) {
    const v = this.find(k);
    if (!v) return;
    const list: unknown[] =
      v.kind === 'range' ? this.lib.ranges : v.kind === 'pin' ? v.r.pins : v.kind === 'system' ? v.r.systems : v.kind === 'size' ? v.s.sizes : v.kind === 'sleeve' ? v.s.sleeves : v.s.abutments;
    const item = v.kind === 'range' ? v.r : v.kind === 'pin' ? v.p : v.kind === 'system' ? v.s : v.kind === 'size' ? v.z : v.kind === 'sleeve' ? v.v : v.a;
    if (t === 'up' || t === 'down') {
      move(list, item, t === 'up' ? -1 : 1);
      this.sel = v;
      this.changed();
      return;
    }
    // delete (a range or system with contents: asked)
    if (v.kind === 'range' || v.kind === 'system') {
      const n = v.kind === 'range' ? v.r.systems.reduce((c, s) => c + s.sizes.length + s.abutments.length + s.sleeves.length, 0) : v.s.sizes.length + v.s.abutments.length + v.s.sleeves.length;
      const name = v.kind === 'range' ? v.r.name : `${v.r.name} / ${v.s.name}`;
      if (n && !(await ask({ title: `Delete ${v.kind === 'range' ? 'the range' : 'the system'}?`, text: `“${name}” and its ${n} implant${n === 1 ? '' : 's'}, abutments and sleeves are taken out of the library.`, ok: 'Delete', danger: true }))) return;
    }
    if (v.kind === 'size') removeSize(v.s, v.z);
    else list.splice(list.indexOf(item), 1);
    this.sel = v.kind === 'range' ? null : v.kind === 'system' || v.kind === 'pin' ? { kind: 'range', r: v.r } : { kind: 'system', r: v.r, s: v.s };
    this.changed();
  }

  // ---- fields ----------------------------------------------------------------------------------

  private renderFields() {
    const f = this.fields;
    const v = this.sel;
    // keep the focus in a field being typed in
    const active = document.activeElement as HTMLElement | null;
    const focusKey = active && f.contains(active) ? active.dataset.f : null;
    if (!v) {
      f.innerHTML = `<p class="small muted">Select a range, a system, an implant or an abutment to see and change it.</p>
        <p class="small muted">Implant files are best in the library frame: the platform at the origin, the axis along z, coronal towards +z. Other files are turned into it – check each one in the preview.</p>`;
      return;
    }
    let html = '';
    if (v.kind === 'range') {
      html = `<h3>Range</h3>${text('Name', 'name', v.r.name)}
        <p class="small muted">${v.r.systems.length} system${v.r.systems.length === 1 ? '' : 's'}. A range is a maker’s line of implants (shown as “Brand” in the Implants panel).</p>`;
    } else if (v.kind === 'system') {
      html = `<h3>System</h3>${text('Name', 'name', v.s.name)}
        <label class="lc-f"><span>Range</span><select data-f="range">${this.lib.ranges.map((r) => `<option value="${r.uid}" ${r === v.r ? 'selected' : ''}>${escapeHtml(r.name)}</option>`).join('')}</select></label>
        <p class="small muted">${v.s.sizes.length} implant size${v.s.sizes.length === 1 ? '' : 's'}, ${v.s.abutments.length} abutment${v.s.abutments.length === 1 ? '' : 's'}. Sizes of one system share their connection: its abutments fit them.</p>
        <div class="lc-btns"><button data-b="add-implants">Add implants…</button><button data-b="add-abutments">Add abutments…</button><button data-b="add-sleeve">Add sleeve</button></div>
        ${v.s.sizes.length > 1 ? '<div class="lc-btns"><button data-b="corr-all" title="Give every size of this system the first size’s corrections (units, axis, flip, platform)">Same corrections for all sizes</button></div>' : ''}`;
    } else if (v.kind === 'size') {
      const z = v.z, m = sizeMeasure(z);
      const tris = z.mesh.idx.length / 3;
      html = `<h3>Implant <span class="muted">${escapeHtml(labelOf(z))}</span></h3>
        ${text('Prefix', 'prefix', z.prefix, 'e.g. NC, RC (platform)')}
        <div class="lc-pair">${number('Diameter', 'd', z.d, 'mm', 0.1)}${number('Length', 'L', z.L, 'mm', 0.5)}</div>
        ${text('Label', 'label', z.label ?? '', labelOf({ ...z, label: null }))}
        ${z.unitsNote ? `<p class="lc-warn small">${escapeHtml(z.unitsNote)}</p>` : ''}${z.axisNote ? `<p class="lc-warn small">${escapeHtml(z.axisNote)}</p>` : ''}
        <h4>Position in the file</h4>
        <label class="lc-f"><span>Units</span><select data-f="scale">${unitOptions(z.corr.scale)}</select></label>
        <label class="lc-f"><span>Axis</span><select data-f="axis">${axisOptions(z.corr.axis)}</select></label>
        <label class="check lc-check"><input type="checkbox" data-f="flip" ${z.corr.flip ? 'checked' : ''}/> Flip end over end (coronal ↔ apical)</label>
        ${number('Platform level', 'platform', z.corr.platform, 'mm', 0.1, 'This level along the axis becomes the platform (z = 0); the part above it is the connection.')}
        <h4>Measured</h4>
        <table class="lc-measure small">
          <tr><td>Length, platform → apex</td><td>${fmt(m.len)} mm</td></tr>
          <tr><td>Widest Ø in bone</td><td>${fmt(m.dia)} mm</td></tr>
          <tr><td>Apex Ø</td><td>${fmt(m.apex)} mm</td></tr>
          <tr><td>Connection above the platform</td><td>${fmt(m.top)} mm</td></tr>
          <tr><td>Platform level in the file</td><td>${fmt(m.zp)} mm</td></tr>
        </table>
        ${Math.abs(m.len - z.L) > 0.6 && z.L > 0 ? `<p class="lc-warn small">The measured length differs from the nominal ${fmt(z.L)} mm – check the axis, the flip and the platform level.</p>` : ''}
        <p class="small muted lc-source" title="${escapeHtml(z.source)}">${escapeHtml(shortPath(z.source))} · ${z.triangles ? `${z.triangles.toLocaleString()} → ` : ''}${tris.toLocaleString()} triangles</p>`;
    } else if (v.kind === 'pin') {
      const p = v.p;
      html = `<h3>Anchor pin</h3>${text('Name', 'name', p.name)}
        <div class="lc-pair">${number('Diameter', 'pin-d', p.diameter, 'mm', 0.1)}${number('Length', 'pin-l', p.length, 'mm', 0.5)}</div>
        <h4>Its sleeve</h4>
        ${text('Name', 'pin-sl-name', p.sleeve.name)}
        <div class="lc-trio">${number('Bore Ø, mm', 'pin-sl-inner', p.sleeve.inner, 'mm', 0.05)}${number('Outer Ø, mm', 'pin-sl-outer', p.sleeve.outer, 'mm', 0.05)}${number('Height, mm', 'pin-sl-height', p.sleeve.height, 'mm', 0.5)}</div>
        ${text('Distances', 'pin-sl-offsets', p.sleeve.offsets.join(', '), 'e.g. 2, 3, 4')}
        <p class="small muted">Measured along the pin from where it enters the bone to the sleeve’s <b>bottom</b> (mm, comma-separated). Pins belong to a range, not a system: planning offers them for any implant.</p>`;
    } else if (v.kind === 'sleeve') {
      const sv = v.v, s = v.s;
      const shown = this.sleeveShownOn(sv, s);
      html = `<h3>Guide sleeve</h3>${text('Name', 'name', sv.name)}
        <div class="lc-trio">${number('Bore Ø, mm', 'sl-inner', sv.inner, 'mm', 0.05)}${number('Outer Ø, mm', 'sl-outer', sv.outer, 'mm', 0.05)}${number('Height, mm', 'sl-height', sv.height, 'mm', 0.5)}</div>
        ${text('Platform distances', 'sl-offsets', sv.offsets.join(', '), 'e.g. 2, 4, 6')}
        <p class="small muted">Measured along the implant axis from the implant platform to the sleeve’s <b>bottom</b> (mm, comma-separated) – the positions planning offers.</p>
        <h4>Fits</h4>
        <label class="check lc-check"><input type="radio" name="lc-fits" data-f="fits-all" ${sv.fits ? '' : 'checked'}/> All sizes of ${escapeHtml(s.name)}</label>
        <label class="check lc-check"><input type="radio" name="lc-fits" data-f="fits-some" ${sv.fits ? 'checked' : ''}/> These sizes:</label>
        <div class="lc-fits ${sv.fits ? '' : 'dim'}">${s.sizes.map((z) => `<label class="check"><input type="checkbox" data-fit="${z.uid}" ${!sv.fits || sv.fits.includes(z.uid) ? 'checked' : ''} ${sv.fits ? '' : 'disabled'}/> ${escapeHtml(labelOf(z))}</label>`).join('') || '<span class="small muted">No implants in this system yet.</span>'}</div>
        <label class="lc-f"><span>Shown on</span><select data-f="sl-shown">${s.sizes
          .filter((z) => !sv.fits || sv.fits.includes(z.uid))
          .map((z) => `<option value="${z.uid}" ${z === shown ? 'selected' : ''}>${escapeHtml(labelOf(z))}</option>`)
          .join('')}</select></label>
        <h4>Shape</h4>
        <p class="small muted">${sv.mesh ? `From ${escapeHtml(shortPath(sv.source || 'a file'))} · ${(sv.mesh.idx.length / 3).toLocaleString()} triangles. Its own frame: axis along z, its bottom at z = 0.` : 'None: drawn as a plain tube of its size. A shape (STL, axis along z, bottom at z = 0) shows its collar and form.'}</p>
        <div class="lc-btns"><button data-b="sl-shape">${sv.mesh ? 'Replace shape…' : 'Add shape…'}</button>${sv.mesh ? '<button data-b="sl-noshape">Remove shape</button>' : ''}</div>`;
    } else {
      const a = v.a, s = v.s;
      const ax = axisOf(a, s);
      const e = abutmentEntry(a, s);
      const tilt = axisAngle(ax);
      const towards = Math.round((Math.atan2(ax.d[1], ax.d[0]) * 180) / Math.PI);
      const shown = this.shownSize(a, s);
      html = `<h3>Abutment</h3>${text('Name', 'name', a.name)}
        <div class="lc-pair">${number('Angulation', 'angle', a.angle, '°', 1, 'Optional: as the maker gives it', true)}${number('Gingival height', 'gingiva', a.gingiva, 'mm', 0.5, 'Optional: the collar height', true)}</div>
        <h4>Fits</h4>
        <label class="check lc-check"><input type="radio" name="lc-fits" data-f="fits-all" ${a.fits ? '' : 'checked'}/> All sizes of ${escapeHtml(s.name)}</label>
        <label class="check lc-check"><input type="radio" name="lc-fits" data-f="fits-some" ${a.fits ? 'checked' : ''}/> These sizes:</label>
        <div class="lc-fits ${a.fits ? '' : 'dim'}">${s.sizes.map((z) => `<label class="check"><input type="checkbox" data-fit="${z.uid}" ${!a.fits || a.fits.includes(z.uid) ? 'checked' : ''} ${a.fits ? '' : 'disabled'}/> ${escapeHtml(labelOf(z))}</label>`).join('') || '<span class="small muted">No implants in this system yet.</span>'}</div>
        <label class="lc-f"><span>Shown on</span><select data-f="ref">${s.sizes
          .filter((z) => !a.fits || a.fits.includes(z.uid))
          .map((z) => `<option value="${z.uid}" ${z === shown ? 'selected' : ''}>${escapeHtml(labelOf(z))}</option>`)
          .join('')}</select></label>
        <p class="small muted">${a.frame === 'file' ? 'In the frame of its implants’ files: it takes the corrections of the implant it is shown on, and sits on its platform.' : 'In the library frame (from a library file).'} Check that it sits in the connection.</p>
        <h4>Prosthetic axis</h4>
        <p class="small muted">Where the screw channel opens, and its direction – ${a.axis ? 'set by hand' : 'derived from the abutment’s top face'}.</p>
        <div class="lc-trio">${number('x, mm', 'px', ax.p[0], 'mm', 0.1)}${number('y, mm', 'py', ax.p[1], 'mm', 0.1)}${number('z, mm', 'pz', ax.p[2], 'mm', 0.1)}</div>
        <div class="lc-pair">${number('Tilt', 'tilt', tilt, '°', 1)}${number('Towards', 'towards', towards, '°', 5, 'Direction of the tilt around the implant axis (0° = +x)')}</div>
        <div class="lc-btns"><button data-b="derive" ${a.axis ? '' : 'disabled'}>Derive from the mesh</button></div>
        <p class="small muted">Top: ${fmt(e.top)} mm above the platform.${a.angle !== null && Math.abs(a.angle - tilt) > 2 ? ` <span class="lc-warn-inline">The axis is tilted ${fmt(tilt, 1)}°, its angulation says ${fmt(a.angle, 1)}°.</span>` : ''}</p>
        <p class="small muted lc-source" title="${escapeHtml(a.source)}">${escapeHtml(shortPath(a.source))} · ${(a.mesh.idx.length / 3).toLocaleString()} triangles</p>`;
    }
    f.innerHTML = html;
    this.bindFields(v);
    if (focusKey) {
      const el = f.querySelector<HTMLInputElement>(`[data-f="${focusKey}"]`);
      if (el) {
        el.focus();
        if (el instanceof HTMLInputElement && el.type === 'text') el.setSelectionRange(el.value.length, el.value.length);
      }
    }
  }

  /** the size a sleeve is shown on */
  private sleeveShown = new WeakMap<CSleeve, number>();
  private sleeveShownOn(v: CSleeve, s: CSystem): CSize | null {
    const fits = (z: CSize) => !v.fits || v.fits.includes(z.uid);
    const id = this.sleeveShown.get(v);
    return s.sizes.find((z) => z.uid === id && fits(z)) ?? s.sizes.find(fits) ?? null;
  }

  private shownSize(a: CAbutment, s: CSystem): CSize | null {
    if (a.frame === 'file') return refSize(a, s);
    const id = this.showOn.get(a);
    return s.sizes.find((z) => z.uid === id && (!a.fits || a.fits.includes(z.uid))) ?? refSize(a, s);
  }

  private bindFields(v: NonNullable<Sel>) {
    const f = this.fields;
    const on = (k: string, ev: 'input' | 'change', fn: (el: HTMLInputElement & HTMLSelectElement) => void) => {
      const el = f.querySelector<HTMLInputElement & HTMLSelectElement>(`[data-f="${k}"]`);
      if (el) el.addEventListener(ev, () => fn(el));
    };
    const val = (el: HTMLInputElement) => (el.value.trim() === '' ? null : Number(el.value.replace(',', '.')));
    // text fields change the tree as one types; the fields themselves are redrawn when one leaves them
    const typed = () => {
      this.dirty = true;
      this.renderTree();
      this.renderView();
      this.renderChrome();
    };
    f.querySelectorAll<HTMLButtonElement>('[data-b]').forEach(
      (b) =>
        (b.onclick = () => {
          const k = b.dataset.b!;
          if (k === 'add-implants') this.pick(this.inputs.stl);
          else if (k === 'add-abutments') this.pick(this.inputs.abutments);
          else if (k === 'add-sleeve') void this.action('sleeve');
          else if (k === 'sl-shape') this.pick(this.inputs.shape);
          else if (k === 'sl-noshape' && v.kind === 'sleeve') {
            v.v.mesh = null;
            this.changed();
          }
          else if (k === 'corr-all' && v.kind === 'system') {
            const c = v.s.sizes[0].corr;
            for (const z of v.s.sizes) {
              z.corr = { ...c };
              z.axisNote = undefined;
            }
            this.changed();
            this.note(`${v.s.sizes.length} sizes have the corrections of ${labelOf(v.s.sizes[0])}.`);
          } else if (k === 'derive' && v.kind === 'abutment') {
            v.a.axis = null;
            this.changed();
          }
        }),
    );
    if (v.kind === 'range') on('name', 'input', (el) => ((v.r.name = el.value), typed()));
    if (v.kind === 'system') {
      on('name', 'input', (el) => ((v.s.name = el.value), typed()));
      on('range', 'change', (el) => {
        const to = this.lib.ranges.find((r) => r.uid === Number(el.value));
        if (!to || to === v.r) return;
        v.r.systems.splice(v.r.systems.indexOf(v.s), 1);
        to.systems.push(v.s);
        this.sel = { kind: 'system', r: to, s: v.s };
        this.changed();
      });
    }
    if (v.kind === 'size') {
      const z = v.z;
      on('prefix', 'input', (el) => ((z.prefix = el.value.trim()), typed()));
      on('label', 'input', (el) => ((z.label = el.value.trim() || null), typed()));
      on('d', 'change', (el) => ((z.d = val(el) ?? 0), this.changed()));
      on('L', 'change', (el) => ((z.L = val(el) ?? 0), this.changed()));
      on('scale', 'change', (el) => ((z.corr = { ...z.corr, scale: Number(el.value) }), (z.unitsNote = undefined), this.changed()));
      on('axis', 'change', (el) => ((z.corr = { ...z.corr, axis: el.value as AxisChoice }), (z.axisNote = undefined), this.changed()));
      on('flip', 'change', (el) => ((z.corr = { ...z.corr, flip: el.checked }), (z.axisNote = undefined), this.changed()));
      on('platform', 'change', (el) => ((z.corr = { ...z.corr, platform: val(el) ?? 0 }), this.changed()));
    }
    if (v.kind === 'pin') {
      const p = v.p;
      on('name', 'input', (el) => ((p.name = el.value), typed()));
      on('pin-d', 'change', (el) => ((p.diameter = val(el) ?? p.diameter), this.changed()));
      on('pin-l', 'change', (el) => ((p.length = val(el) ?? p.length), this.changed()));
      on('pin-sl-name', 'input', (el) => ((p.sleeve.name = el.value), typed()));
      on('pin-sl-inner', 'change', (el) => ((p.sleeve.inner = val(el) ?? p.sleeve.inner), this.changed()));
      on('pin-sl-outer', 'change', (el) => ((p.sleeve.outer = val(el) ?? p.sleeve.outer), this.changed()));
      on('pin-sl-height', 'change', (el) => ((p.sleeve.height = val(el) ?? p.sleeve.height), this.changed()));
      on('pin-sl-offsets', 'change', (el) => {
        p.sleeve.offsets = el.value
          .split(/[,;\s]+/)
          .map((x) => Number(x.replace(',', '.')))
          .filter((x) => Number.isFinite(x))
          .sort((a, b) => a - b);
        this.changed();
      });
    }
    if (v.kind === 'sleeve') {
      const sv = v.v, s = v.s;
      on('name', 'input', (el) => ((sv.name = el.value), typed()));
      on('sl-inner', 'change', (el) => ((sv.inner = val(el) ?? sv.inner), this.changed()));
      on('sl-outer', 'change', (el) => ((sv.outer = val(el) ?? sv.outer), this.changed()));
      on('sl-height', 'change', (el) => ((sv.height = val(el) ?? sv.height), this.changed()));
      on('sl-offsets', 'change', (el) => {
        sv.offsets = el.value
          .split(/[,;\s]+/)
          .map((x) => Number(x.replace(',', '.')))
          .filter((x) => Number.isFinite(x))
          .sort((a, b) => a - b);
        this.changed();
      });
      on('fits-all', 'change', () => ((sv.fits = null), this.changed()));
      on('fits-some', 'change', () => ((sv.fits = s.sizes.map((z) => z.uid)), this.changed()));
      f.querySelectorAll<HTMLInputElement>('[data-fit]').forEach(
        (cb) =>
          (cb.onchange = () => {
            const id = Number(cb.dataset.fit);
            const cur = new Set(sv.fits ?? s.sizes.map((z) => z.uid));
            if (cb.checked) cur.add(id);
            else cur.delete(id);
            sv.fits = s.sizes.map((z) => z.uid).filter((u) => cur.has(u));
            this.changed();
          }),
      );
      on('sl-shown', 'change', (el) => (this.sleeveShown.set(sv, Number(el.value)), this.changed()));
    }
    if (v.kind === 'abutment') {
      const a = v.a, s = v.s;
      on('name', 'input', (el) => ((a.name = el.value), typed()));
      on('angle', 'change', (el) => ((a.angle = val(el)), this.changed()));
      on('gingiva', 'change', (el) => ((a.gingiva = val(el)), this.changed()));
      on('fits-all', 'change', () => ((a.fits = null), this.changed()));
      on('fits-some', 'change', () => ((a.fits = s.sizes.map((z) => z.uid)), this.changed()));
      f.querySelectorAll<HTMLInputElement>('[data-fit]').forEach(
        (cb) =>
          (cb.onchange = () => {
            const id = Number(cb.dataset.fit);
            const cur = new Set(a.fits ?? s.sizes.map((z) => z.uid));
            if (cb.checked) cur.add(id);
            else cur.delete(id);
            a.fits = s.sizes.map((z) => z.uid).filter((u) => cur.has(u));
            this.changed();
          }),
      );
      on('ref', 'change', (el) => {
        if (a.frame === 'file') a.ref = Number(el.value);
        else this.showOn.set(a, Number(el.value));
        this.changed();
      });
      const setAxis = (fn: (ax: ProstheticAxis) => ProstheticAxis) => {
        a.axis = fn(structuredClone(axisOf(a, s)));
        this.changed();
      };
      for (const [k, c] of [['px', 0], ['py', 1], ['pz', 2]] as const) on(k, 'change', (el) => setAxis((ax) => ((ax.p[c] = val(el) ?? 0), ax)));
      const dirFrom = (tilt: number, towards: number): [number, number, number] => {
        const t = (tilt * Math.PI) / 180, w = (towards * Math.PI) / 180;
        return [Math.sin(t) * Math.cos(w), Math.sin(t) * Math.sin(w), Math.cos(t)];
      };
      const get = (k: string) => Number(f.querySelector<HTMLInputElement>(`[data-f="${k}"]`)!.value) || 0;
      on('tilt', 'change', () => setAxis((ax) => ((ax.d = dirFrom(get('tilt'), get('towards'))), ax)));
      on('towards', 'change', () => setAxis((ax) => ((ax.d = dirFrom(get('tilt'), get('towards'))), ax)));
    }
    // leaving a text field: the fields are drawn again (e.g. the label in the heading)
    f.querySelectorAll<HTMLInputElement>('input[type="text"]').forEach((el) => el.addEventListener('change', () => this.renderFields()));
  }

  // ---- preview ---------------------------------------------------------------------------------

  private renderView() {
    const v = this.sel;
    const meshes: ViewerMesh[] = [];
    const lines: { seg: Float32Array; color: string }[] = [];
    let legend = '';
    const add = (key: unknown, pos: Float32Array, m: PlainMesh, color: [number, number, number], opacity = 1) =>
      meshes.push({ key, pos, nrm: vertexNormals(pos, m.idx as Uint32Array), idx: m.idx as Uint32Array, col: null, color, opacity, vertexColors: false, pickable: false });
    const ring = (z: number, r: number, color: string, cx = 0) => {
      const seg: number[] = [];
      for (let i = 0; i < 64; i++) {
        const a0 = (i / 64) * Math.PI * 2, a1 = ((i + 1) / 64) * Math.PI * 2;
        seg.push(cx + r * Math.cos(a0), r * Math.sin(a0), z, cx + r * Math.cos(a1), r * Math.sin(a1), z);
      }
      lines.push({ seg: Float32Array.from(seg), color });
    };
    const axisLine = (z0: number, z1: number, cx = 0) => lines.push({ seg: Float32Array.from([cx, 0, z0, cx, 0, z1]), color: 'rgba(236,236,239,0.75)' });
    const implant = (z: CSize, cx = 0) => {
      const m = sizeMeasure(z);
      let pos = sizePositions(z);
      // shown with its platform at z = 0
      if (m.zp || cx) pos = pos.map((p, i) => (i % 3 === 2 ? p - m.zp : i % 3 === 0 ? p + cx : p)) as Float32Array;
      add(z, pos, z.mesh, IMPLANT_RGB);
      axisLine(-m.len - 2, m.top + 4, cx);
      ring(0, m.dia / 2 + 0.5, '#ffb81c', cx);
      return m;
    };
    let key: unknown = null;
    if (v?.kind === 'size') {
      implant(v.z);
      key = v.z;
      legend = '<span class="lg-axis"></span> implant axis (z) <span class="lg-plat"></span> platform (z = 0) · coronal up';
    } else if (v?.kind === 'abutment') {
      const z = this.shownSize(v.a, v.s);
      if (z) implant(z);
      const pos = abutmentPositions(v.a, v.s);
      add(v.a, pos, v.a.mesh, ABUTMENT_RGB, 0.92);
      const ax = axisOf(v.a, v.s);
      const n = Math.hypot(...ax.d) || 1;
      lines.push({ seg: Float32Array.from([...ax.p, ax.p[0] + (ax.d[0] / n) * 12, ax.p[1] + (ax.d[1] / n) * 12, ax.p[2] + (ax.d[2] / n) * 12]), color: '#e879f9' });
      key = v.a;
      legend = `<span class="lg-pros"></span> prosthetic axis <span class="lg-axis"></span> implant axis <span class="lg-plat"></span> platform${z ? ` · on ${escapeHtml(labelOf(z))}` : ' · no implant to show it on'}`;
    } else if (v?.kind === 'pin') {
      // the pin (its tip down), its sleeve at its first distance above where it enters the bone (z = 0)
      const p = v.p;
      const depth = Math.min(p.length, 8);
      const pinM = hollowCylinder([0, 0, -depth], [0, 0, 1], p.length, 0, p.diameter / 2, 48);
      add(p, pinM.pos, pinM, PIN_RGB);
      const off = p.sleeve.offsets[0] ?? 0;
      const sm = hollowCylinder([0, 0, off], [0, 0, 1], p.sleeve.height, p.sleeve.inner / 2, p.sleeve.outer / 2, 48);
      add(p.sleeve, sm.pos, sm, SLEEVE_RGB, 0.9);
      ring(0, p.diameter / 2 + 0.6, '#ffb81c');
      axisLine(-depth - 2, p.length - depth + 2);
      key = p;
      legend = `<span class="lg-plat"></span> where it enters the bone (shown ${fmt(depth)} mm deep) · sleeve ${fmt(off)} mm above it`;
    } else if (v?.kind === 'sleeve') {
      // on an implant it fits, at its first platform distance (its bottom there)
      const z = this.sleeveShownOn(v.v, v.s);
      if (z) implant(z);
      const off = v.v.offsets[0] ?? 0;
      const m = v.v.mesh ?? hollowCylinder([0, 0, 0], [0, 0, 1], v.v.height, v.v.inner / 2, v.v.outer / 2, 64);
      const pos = Float32Array.from(m.pos, (p, i) => (i % 3 === 2 ? p + off : p));
      add(v.v, pos, m, SLEEVE_RGB, 0.95);
      if (!z) axisLine(-2, off + v.v.height + 4);
      ring(off, v.v.outer / 2 + 0.4, 'rgba(255,146,92,0.9)');
      key = v.v;
      legend = `<span class="lg-plat"></span> implant platform <span class="lg-tube"></span> sleeve bottom, ${fmt(off)} mm above it${z ? ` · on ${escapeHtml(labelOf(z))}` : ''}`;
    } else if (v?.kind === 'system' && v.s.sizes.length) {
      // its sizes side by side
      let cx = 0;
      v.s.sizes.forEach((z, i) => {
        const m = sizeMeasure(z);
        if (i) cx += m.dia / 2 + 2;
        implant(z, cx);
        cx += m.dia / 2;
      });
      key = v.s;
      legend = `${v.s.sizes.length} size${v.s.sizes.length === 1 ? '' : 's'} side by side <span class="lg-plat"></span> platforms`;
    } else legend = v ? 'Select an implant or an abutment to see it.' : '';
    this.viewer.lines = lines;
    // framed anew when another item is shown, or its corrections change
    const sig = v?.kind === 'size' ? JSON.stringify(v.z.corr) : v?.kind === 'abutment' ? String(v.a.ref) : v?.kind === 'sleeve' ? JSON.stringify([v.v.inner, v.v.outer, v.v.height, v.v.offsets, !!v.v.mesh]) : v?.kind === 'pin' ? JSON.stringify([v.p.diameter, v.p.length, v.p.sleeve]) : '';
    const fit = !Array.isArray(this.lastShown) || this.lastShown[0] !== key || this.lastShown[1] !== sig;
    this.lastShown = [key, sig];
    this.viewer.setMeshes(meshes, false);
    if (fit && meshes.length) this.viewer.fit(VIEW_DIR, UP);
    this.legend.innerHTML = legend;
  }
}

// ---- small helpers -----------------------------------------------------------------------------

function text(label: string, k: string, value: string, placeholder = '') {
  return `<label class="lc-f"><span>${label}</span><input type="text" data-f="${k}" value="${escapeHtml(value)}" placeholder="${escapeHtml(placeholder)}" spellcheck="false" /></label>`;
}
function number(label: string, k: string, value: number | null, unit: string, step: number, title = '', optional = false) {
  return `<label class="lc-f" ${title ? `title="${escapeHtml(title)}"` : ''}><span>${label}</span><span class="lc-num"><input type="number" data-f="${k}" step="${step}" value="${value === null ? '' : num(value, 3)}" ${optional ? 'placeholder="–"' : ''}/><i>${unit}</i></span></label>`;
}
function unitOptions(scale: number) {
  const list = UNIT_SCALES.some((u) => u.scale === scale) ? UNIT_SCALES : [...UNIT_SCALES, { scale, name: `×${scale}` }];
  return list.map((u) => `<option value="${u.scale}" ${u.scale === scale ? 'selected' : ''}>${u.scale === 1 ? 'Millimetres (as the file)' : `${u.name[0].toUpperCase()}${u.name.slice(1)} (×${u.scale})`}</option>`).join('');
}
function axisOptions(a: AxisChoice) {
  const o: [AxisChoice, string][] = [
    ['file', 'As in the file (z, platform at the origin)'],
    ['auto', 'Detected from the shape'],
    ['x', 'The file’s x axis'],
    ['y', 'The file’s y axis'],
    ['z', 'The file’s z axis (centred)'],
  ];
  return o.map(([v, l]) => `<option value="${v}" ${v === a ? 'selected' : ''}>${l}</option>`).join('');
}
const shortPath = (p: string) => (p.length > 48 ? '…' + p.slice(-46) : p);
function freeIn(name: string, taken: string[]) {
  if (!taken.includes(name)) return name;
  for (let k = 2; ; k++) if (!taken.includes(`${name} ${k}`)) return `${name} ${k}`;
}
const bySize = (a: CSize, b: CSize) => a.prefix.localeCompare(b.prefix) || a.d - b.d || a.L - b.L;

/** A copy of the library's structure (the meshes are shared: they are not changed in place). */
function structuredCloneLibrary(lib: CLibrary): CLibrary {
  return {
    base: lib.base,
    ranges: lib.ranges.map((r) => ({
      ...r,
      systems: r.systems.map((s) => ({ ...s, sizes: s.sizes.map((z) => ({ ...z, corr: { ...z.corr } })), abutments: s.abutments.map((a) => ({ ...a, fits: a.fits && [...a.fits] })) })),
    })),
  };
}


// The app's own question dialog (instead of the browser's confirm()): a title, a sentence, and two
// buttons named after what they do. Esc, × or a click beside it cancels.

import { escapeHtml } from './shell';

export interface Ask {
  title: string;
  text: string;
  /** the button that goes ahead, e.g. "Remove" */
  ok: string;
  cancel?: string;
  /** going ahead deletes or replaces something: the button says so in red */
  danger?: boolean;
}

/** Ask; resolves to true when the person goes ahead. */
export function ask(q: Ask): Promise<boolean> {
  return new Promise((resolve) => {
    const m = document.createElement('div');
    m.className = 'modal-backdrop';
    m.innerHTML = `
      <div class="modal ask-save app-ask" role="alertdialog" aria-modal="true" aria-labelledby="ask-title" aria-describedby="ask-text">
        <header><h2 id="ask-title">${escapeHtml(q.title)}</h2><button class="modal-close" title="Cancel (Esc)">×</button></header>
        <p id="ask-text">${escapeHtml(q.text)}</p>
        <footer><button class="ask-cancel">${escapeHtml(q.cancel ?? 'Cancel')}</button><span class="grow"></span><button class="ask-ok ${q.danger ? 'danger' : 'primary'}">${escapeHtml(q.ok)}</button></footer>
      </div>`;
    const done = (v: boolean) => {
      window.removeEventListener('keydown', onKey, true);
      m.remove();
      resolve(v);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      done(false);
    };
    window.addEventListener('keydown', onKey, true);
    m.addEventListener('pointerdown', (e) => e.target === m && done(false));
    m.querySelector<HTMLButtonElement>('.modal-close')!.onclick = () => done(false);
    m.querySelector<HTMLButtonElement>('.ask-cancel')!.onclick = () => done(false);
    m.querySelector<HTMLButtonElement>('.ask-ok')!.onclick = () => done(true);
    document.body.append(m);
    m.querySelector<HTMLButtonElement>('.ask-ok')!.focus();
  });
}

export interface Choice<T extends string> {
  title: string;
  text: string;
  /** the buttons, in order (the last is the default) */
  options: { value: T; label: string; danger?: boolean }[];
  /** offer "Apply to all" (the answer then says whether it was ticked) */
  applyToAll?: string;
}

/** Ask for one of several answers; null when cancelled (Esc, ×, a click beside it). */
export function choose<T extends string>(q: Choice<T>): Promise<{ value: T; all: boolean } | null> {
  return new Promise((resolve) => {
    const m = document.createElement('div');
    m.className = 'modal-backdrop';
    m.innerHTML = `
      <div class="modal ask-save app-ask app-choose" role="alertdialog" aria-modal="true" aria-labelledby="ask-title" aria-describedby="ask-text">
        <header><h2 id="ask-title">${escapeHtml(q.title)}</h2><button class="modal-close" title="Cancel (Esc)">×</button></header>
        <p id="ask-text">${escapeHtml(q.text)}</p>
        ${q.applyToAll ? `<label class="check choose-all"><input type="checkbox" /> ${escapeHtml(q.applyToAll)}</label>` : ''}
        <footer><button class="ask-cancel">Cancel</button><span class="grow"></span>${q.options
          .map((o, i) => `<button data-i="${i}" class="${o.danger ? 'danger' : i === q.options.length - 1 ? 'primary' : ''}">${escapeHtml(o.label)}</button>`)
          .join('')}</footer>
      </div>`;
    const done = (v: { value: T; all: boolean } | null) => {
      window.removeEventListener('keydown', onKey, true);
      m.remove();
      resolve(v);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      done(null);
    };
    window.addEventListener('keydown', onKey, true);
    m.addEventListener('pointerdown', (e) => e.target === m && done(null));
    m.querySelector<HTMLButtonElement>('.modal-close')!.onclick = () => done(null);
    m.querySelector<HTMLButtonElement>('.ask-cancel')!.onclick = () => done(null);
    const all = m.querySelector<HTMLInputElement>('.choose-all input');
    m.querySelectorAll<HTMLButtonElement>('button[data-i]').forEach((b) => (b.onclick = () => done({ value: q.options[+b.dataset.i!].value, all: !!all?.checked })));
    document.body.append(m);
    m.querySelector<HTMLButtonElement>('button[data-i]:last-of-type')!.focus();
  });
}

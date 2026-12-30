// A small dialog over the page: Esc and × close it.

/** Show it; `onClose` runs when it is dismissed (Esc, ×), not on `close()`. */
export function dialog(cls: string, html: string, onClose: () => void): { root: HTMLDivElement; close: () => void } {
  const root = document.createElement('div');
  root.className = 'modal-backdrop';
  root.innerHTML = `<div class="modal ${cls}" role="dialog" aria-modal="true" aria-labelledby="fu-title">${html}</div>`;
  const close = () => {
    window.removeEventListener('keydown', onKey, true);
    root.remove();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    close();
    onClose();
  };
  window.addEventListener('keydown', onKey, true);
  document.body.append(root);
  root.querySelector<HTMLButtonElement>('.modal-close')!.onclick = () => (close(), onClose());
  return { root, close };
}
export const dialogHead = (title: string) => `<header><h2 id="fu-title">${title}</h2><button class="modal-close" title="Cancel (Esc)">×</button></header>`;

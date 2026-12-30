// What the web app may ask of the Windows program: its version, whether a newer one is published,
// opening that download in the user's browser, files handed to it (a double-clicked project or DICOM
// file with its folder), whether DICOM files open in it with a double-click, and its tabs.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('qdpDesktop', {
  info: () => ipcRenderer.invoke('qdp:info'),
  checkForUpdate: () => ipcRenderer.invoke('qdp:check-update'),
  openExternal: (url) => ipcRenderer.invoke('qdp:open-external', String(url)),
  /** files opened with the program: { files: [{ name, size, url }], folder, clicked } – read from url */
  onOpenFiles: (cb) => {
    ipcRenderer.on('qdp:open-files', (_e, msg) => cb(msg));
  },
  /** write a project to its path (one the program handed over or its save dialog gave), in parts */
  saveBegin: (path) => ipcRenderer.invoke('qdp:save-begin', String(path)),
  saveChunk: (id, data) => ipcRenderer.invoke('qdp:save-chunk', id, data),
  saveEnd: (id, ok) => ipcRenderer.invoke('qdp:save-end', id, !!ok),
  /** the program's save dialog: the chosen path, or null */
  saveDialog: (suggested) => ipcRenderer.invoke('qdp:save-dialog', suggested == null ? null : String(suggested)),
  /** closing was asked with unsaved changes: the page asks, then closeNow() */
  onCloseRequested: (cb) => {
    ipcRenderer.on('qdp:close-requested', () => cb());
  },
  closeNow: () => ipcRenderer.invoke('qdp:close-now'),
  /** the question was cancelled: nothing closes (also not the window's other tabs) */
  closeCancelled: () => ipcRenderer.invoke('qdp:close-cancelled'),
  /** close the window (every tab; each with changes asks first) */
  closeWindow: () => ipcRenderer.invoke('qdp:close-window'),
  /** tabs: this tab's state (the dot on its tab; where double-clicked files open), a new tab */
  tabState: (st) => ipcRenderer.send('qdp:tab-state', { unsaved: !!st?.unsaved, scan: !!st?.scan }),
  newTab: () => ipcRenderer.invoke('qdp:new-tab'),
  /** a Recent entry the program listed (by its path), opened again: the files, as onOpenFiles, or null */
  reopen: (path) => ipcRenderer.invoke('qdp:reopen', String(path)),
  /** DICOM files open here with a double-click (Windows): status, switch on / off, ask Windows again */
  dicomStatus: () => ipcRenderer.invoke('qdp:dicom-status'),
  setDicom: (on) => ipcRenderer.invoke('qdp:dicom-set', !!on),
  askDicom: () => ipcRenderer.invoke('qdp:dicom-ask'),
});

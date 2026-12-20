// What the web app may ask of the Windows program: its version, whether a newer one is published,
// opening that download in the user's browser, and files handed to it (a double-clicked project).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('qdpDesktop', {
  info: () => ipcRenderer.invoke('qdp:info'),
  checkForUpdate: () => ipcRenderer.invoke('qdp:check-update'),
  openExternal: (url) => ipcRenderer.invoke('qdp:open-external', String(url)),
  /** files opened with the program: [{ name, data: Uint8Array }] */
  onOpenFiles: (cb) => {
    ipcRenderer.on('qdp:open-files', (_e, files) => cb(files));
  },
});

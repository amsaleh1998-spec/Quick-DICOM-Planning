// What the web app may ask of the Windows program: its version, whether a newer one is published,
// opening that download in the user's browser, files handed to it (a double-clicked project or DICOM
// file with its folder) and whether DICOM files open in it with a double-click.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('qdpDesktop', {
  info: () => ipcRenderer.invoke('qdp:info'),
  checkForUpdate: () => ipcRenderer.invoke('qdp:check-update'),
  openExternal: (url) => ipcRenderer.invoke('qdp:open-external', String(url)),
  /** files opened with the program: { files: [{ name, size, url }], folder, clicked } – read from url */
  onOpenFiles: (cb) => {
    ipcRenderer.on('qdp:open-files', (_e, msg) => cb(msg));
  },
  /** DICOM files open here with a double-click (Windows): status, switch on / off, ask Windows again */
  dicomStatus: () => ipcRenderer.invoke('qdp:dicom-status'),
  setDicom: (on) => ipcRenderer.invoke('qdp:dicom-set', !!on),
  askDicom: () => ipcRenderer.invoke('qdp:dicom-ask'),
});

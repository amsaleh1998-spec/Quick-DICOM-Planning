// The tab bar of the Windows program: the open tabs, and choosing, closing and adding one.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('qdpTabs', {
  /** { tabs: [{ id, title, unsaved }], active } – every time something changes */
  onTabs: (cb) => {
    ipcRenderer.on('qdp:tabs', (_e, msg) => cb(msg));
  },
  activate: (id) => ipcRenderer.send('qdp:tab-activate', Number(id)),
  close: (id) => ipcRenderer.send('qdp:tab-close', Number(id)),
  add: () => ipcRenderer.send('qdp:tab-new'),
});

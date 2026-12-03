// Small, explicit API for the cutting tool, exposed as window.panelflow.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('panelflow', {
  isDesktop: true,
  platform: process.platform,
  cutterInfo: () => ipcRenderer.invoke('cutter:info'),
  chooseRoot: () => ipcRenderer.invoke('cutter:chooseRoot'),
  chooseFolder: (suggested) => ipcRenderer.invoke('cutter:chooseFolder', suggested),
  targetFor: (q) => ipcRenderer.invoke('cutter:targetFor', q),
  inspectFolder: (dir) => ipcRenderer.invoke('cutter:inspect', dir),
  explorerList: (dir) => ipcRenderer.invoke('explorer:list', dir),
  explorerMkdir: (q) => ipcRenderer.invoke('explorer:mkdir', q),
  explorerRename: (q) => ipcRenderer.invoke('explorer:rename', q),
  explorerTrash: (dir) => ipcRenderer.invoke('explorer:trash', dir),
  explorerSearch: (q) => ipcRenderer.invoke('explorer:search', q),
  explorerOpen: (dir) => ipcRenderer.invoke('explorer:open', dir),
  libraryThumb: (dir) => ipcRenderer.invoke('library:thumb', dir),
  libraryEnsureDefaults: () => ipcRenderer.invoke('library:ensureDefaults'),
  voicesGet: (q) => ipcRenderer.invoke('voices:get', q),
  voicesSet: (q) => ipcRenderer.invoke('voices:set', q),
  loadPages: (dir) => ipcRenderer.invoke('cutter:loadPages', dir),
  saveCuts: (job) => ipcRenderer.invoke('cutter:save', job),
  openDir: (dir) => ipcRenderer.invoke('cutter:open', dir),

  recordCuts: (records) => ipcRenderer.invoke('cuts:record', records),
  listCuts: () => ipcRenderer.invoke('cuts:list'),
  cutPageImage: (file) => ipcRenderer.invoke('cuts:pageImage', file),
  getStyleProfile: () => ipcRenderer.invoke('cuts:getProfile'),
  saveStyleProfile: (profile) => ipcRenderer.invoke('cuts:saveProfile', profile),
  scanCutFolder: (which) => ipcRenderer.invoke('cuts:scanFolder', which),
  readImportImage: (file) => ipcRenderer.invoke('cuts:readImage', file),
  recordImportedCuts: (records) => ipcRenderer.invoke('cuts:recordImported', records),
});

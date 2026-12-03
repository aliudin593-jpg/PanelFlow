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

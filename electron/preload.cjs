// Exposes a small, explicit API to the React app as window.panelflow.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('panelflow', {
  isDesktop: true,
  platform: process.platform,
  getPaths: () => ipcRenderer.invoke('paths:get'),
  openFolder: (which) => ipcRenderer.invoke('paths:open', which),
  chooseDataDir: () => ipcRenderer.invoke('paths:chooseDataDir'),

  getAiSettings: () => ipcRenderer.invoke('settings:getAi'),
  setAiSettings: (ai) => ipcRenderer.invoke('settings:setAi', ai),

  loadProject: () => ipcRenderer.invoke('project:load'),
  saveProject: (project) => ipcRenderer.invoke('project:save', project),

  recordCuts: (records) => ipcRenderer.invoke('cuts:record', records),
  listCuts: () => ipcRenderer.invoke('cuts:list'),
  cutStats: () => ipcRenderer.invoke('cuts:stats'),
  cutPageImage: (file) => ipcRenderer.invoke('cuts:pageImage', file),
  getStyleProfile: () => ipcRenderer.invoke('cuts:getProfile'),
  saveStyleProfile: (profile) => ipcRenderer.invoke('cuts:saveProfile', profile),
  exportYolo: () => ipcRenderer.invoke('cuts:exportYolo'),

  renderVideo: (job) => ipcRenderer.invoke('video:render', job),
  onVideoProgress: (cb) => {
    const listener = (_e, p) => cb(p);
    ipcRenderer.on('video:progress', listener);
    return () => ipcRenderer.removeListener('video:progress', listener);
  },
});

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
  openChapterFolder: (chapterId, tree) => ipcRenderer.invoke('project:openChapterFolder', chapterId, tree),
  voiceStudioDiscover: (cfg) => ipcRenderer.invoke('voicestudio:discover', cfg),
  voiceStudioVoices: (cfg) => ipcRenderer.invoke('voicestudio:voices', cfg),
  voiceStudioSpeak: (req) => ipcRenderer.invoke('voicestudio:speak', req),
  getAudio: (q) => ipcRenderer.invoke('audio:get', q),
  putAudio: (q) => ipcRenderer.invoke('audio:put', q),
  pruneAudio: (q) => ipcRenderer.invoke('audio:prune', q),

  recordCuts: (records) => ipcRenderer.invoke('cuts:record', records),
  listCuts: () => ipcRenderer.invoke('cuts:list'),
  cutStats: () => ipcRenderer.invoke('cuts:stats'),
  cutPageImage: (file) => ipcRenderer.invoke('cuts:pageImage', file),
  getStyleProfile: () => ipcRenderer.invoke('cuts:getProfile'),
  saveStyleProfile: (profile) => ipcRenderer.invoke('cuts:saveProfile', profile),
  exportYolo: () => ipcRenderer.invoke('cuts:exportYolo'),
  scanCutFolder: (which) => ipcRenderer.invoke('cuts:scanFolder', which),
  readImportImage: (file) => ipcRenderer.invoke('cuts:readImage', file),
  recordImportedCuts: (records) => ipcRenderer.invoke('cuts:recordImported', records),

  renderVideo: (job) => ipcRenderer.invoke('video:render', job),
  videoBegin: (name) => ipcRenderer.invoke('video:begin', { name }),
  videoPart: (jobId, job) => ipcRenderer.invoke('video:part', { jobId, job }),
  videoFinish: (jobId, music, musicVolume) => ipcRenderer.invoke('video:finish', { jobId, music, musicVolume }),
  videoCancel: (jobId) => ipcRenderer.invoke('video:cancel', jobId),
  onVideoProgress: (cb) => {
    const listener = (_e, p) => cb(p);
    ipcRenderer.on('video:progress', listener);
    return () => ipcRenderer.removeListener('video:progress', listener);
  },
});

// PanelFlow desktop (Electron) main process.
const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const projectStore = require('./lib/projectStore.cjs');
const cutDataset = require('./lib/cutDataset.cjs');
const { renderVideo, concatParts } = require('./lib/videoRender.cjs');
const audioStore = require('./lib/audioStore.cjs');
const voiceStudio = require('./lib/voiceStudio.cjs');
const folderLearn = require('./lib/folderLearn.cjs');

const isDev = !app.isPackaged && !!process.env.VITE_DEV_SERVER_URL;

// ---------- paths & settings ----------
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

function readSettings() {
  try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch { return {}; }
}
function writeSettings(s) {
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 2));
}

/**
 * Portable layout: <PanelFlow>/app/PanelFlow.exe keeps its data in <PanelFlow>/Data,
 * so the whole PanelFlow folder (e.g. D:\\Project\\PanelFlow) can be moved or shared.
 * Falls back to Documents/PanelFlow when that folder can't be written.
 */
let cachedDefaultDir = null;
function defaultDataDir() {
  if (cachedDefaultDir) return cachedDefaultDir;
  let dir = path.join(app.getPath('documents'), 'PanelFlow');
  if (app.isPackaged) {
    const portable = path.join(path.dirname(path.dirname(process.execPath)), 'Data');
    try { fs.mkdirSync(portable, { recursive: true }); fs.accessSync(portable, fs.constants.W_OK); dir = portable; } catch {}
  }
  return (cachedDefaultDir = dir);
}

function paths() {
  const s = readSettings();
  const dataDir = s.dataDir || defaultDataDir();
  return {
    dataDir,
    projectDir: path.join(dataDir, 'project'),
    panelsDir: path.join(dataDir, 'Panels'),
    textDir: path.join(dataDir, 'Text'),
    audioDir: path.join(dataDir, 'Audio'),
    datasetDir: path.join(dataDir, 'cut-dataset'),
    exportsDir: path.join(dataDir, 'Videos'),
  };
}

function ffmpegPath() {
  // ffmpeg-static lives inside app.asar when packaged; the binary is unpacked next to it
  return require('ffmpeg-static').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
}

// ---------- window ----------
function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    backgroundColor: '#0b0c10',
    title: 'PanelFlow',
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.setMenuBarVisibility(false);
  // open external links in the real browser, never inside the app
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  if (isDev) win.loadURL(process.env.VITE_DEV_SERVER_URL);
  else win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  return win;
}

// ---------- IPC ----------
function registerIpc() {
  ipcMain.handle('paths:get', () => paths());
  ipcMain.handle('paths:open', (_e, which) => {
    const p = paths()[which] || paths().dataDir;
    fs.mkdirSync(p, { recursive: true });
    return shell.openPath(p);
  });
  ipcMain.handle('paths:chooseDataDir', async () => {
    const r = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'], title: 'Pilih folder data PanelFlow' });
    if (r.canceled || !r.filePaths[0]) return null;
    writeSettings({ ...readSettings(), dataDir: r.filePaths[0] });
    return paths();
  });

  // AI settings. Secret fields (API keys) are encrypted with the OS keychain when available.
  const SECRET_FIELDS = ['geminiKey', 'claudeKey', 'openaiKey'];
  const enc = (v) => (safeStorage.isEncryptionAvailable() ? { enc: safeStorage.encryptString(v).toString('base64') } : { plain: v });
  const dec = (o) => {
    if (!o) return '';
    if (o.enc && safeStorage.isEncryptionAvailable()) { try { return safeStorage.decryptString(Buffer.from(o.enc, 'base64')); } catch { return ''; } }
    return o.plain || '';
  };
  ipcMain.handle('settings:getAi', () => {
    const s = readSettings();
    const ai = { ...(s.ai || {}) };
    for (const f of SECRET_FIELDS) ai[f] = dec(ai[f]);
    // migrate the key saved by the first desktop version
    if (!ai.geminiKey && s.apiKeyEnc) ai.geminiKey = dec({ enc: s.apiKeyEnc });
    return ai;
  });
  ipcMain.handle('settings:setAi', (_e, ai) => {
    const s = readSettings();
    const out = {};
    for (const [k, v] of Object.entries(ai || {})) {
      if (typeof v !== 'string') continue;
      out[k] = SECRET_FIELDS.includes(k) ? (v ? enc(v) : null) : v;
    }
    delete s.apiKeyEnc; delete s.apiKey;
    writeSettings({ ...s, ai: out });
    return true;
  });

  // project
  ipcMain.handle('project:load', () => projectStore.loadProject(paths().dataDir));
  ipcMain.handle('project:save', (_e, project) => projectStore.saveProject(paths().dataDir, project));
  // open a chapter's folder in Explorer: tree = Panels | Text | Audio | Pages
  ipcMain.handle('project:openChapterFolder', (_e, chapterId, tree) => {
    const dataDir = paths().dataDir;
    let dir = null;
    try {
      const index = JSON.parse(fs.readFileSync(path.join(dataDir, 'project', 'project.json'), 'utf8'));
      const ch = (index.chapters || []).find((c) => c.id === chapterId);
      if (ch?._dir) dir = path.join(dataDir, tree, ...ch._dir.split('/'));
    } catch {}
    if (!dir) return false;
    fs.mkdirSync(dir, { recursive: true });
    return shell.openPath(dir);
  });

  // VoiceStudio (local TTS app)
  ipcMain.handle('voicestudio:discover', (_e, cfg) => voiceStudio.discover(cfg));
  ipcMain.handle('voicestudio:voices', (_e, cfg) => voiceStudio.listVoices(cfg));
  ipcMain.handle('voicestudio:speak', (_e, req) => voiceStudio.speak(req));

  // narration audio cache in Audio/<Kategori>/<Judul>/<Chapter>/
  ipcMain.handle('audio:get', (_e, q) => audioStore.getAudio(paths().dataDir, q));
  ipcMain.handle('audio:put', (_e, q) => audioStore.putAudio(paths().dataDir, q));
  ipcMain.handle('audio:prune', (_e, q) => audioStore.pruneAudio(paths().dataDir, q));

  // cut dataset (learning my cutting style)
  ipcMain.handle('cuts:record', (_e, records) => cutDataset.appendCutRecords(paths().datasetDir, records));
  ipcMain.handle('cuts:list', () => cutDataset.readCutRecords(paths().datasetDir));
  ipcMain.handle('cuts:stats', () => cutDataset.computeStats(cutDataset.readCutRecords(paths().datasetDir)));
  ipcMain.handle('cuts:pageImage', (_e, file) => {
    const dir = paths().datasetDir;
    const abs = path.resolve(dir, file);
    if (!abs.startsWith(path.resolve(dir) + path.sep) || !fs.existsSync(abs)) return null;
    const ext = path.extname(abs).slice(1).toLowerCase();
    const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
    return `data:${mime};base64,${fs.readFileSync(abs).toString('base64')}`;
  });
  // learn from folders of panels that were already cut (outside the app too)
  const importable = new Set();
  ipcMain.handle('cuts:scanFolder', async (_e, which) => {
    let root = paths().dataDir;
    if (which !== 'data') {
      const r = await dialog.showOpenDialog({
        title: 'Pilih folder komik yang sudah dipotong (berisi panel + halaman asli)',
        defaultPath: path.join(paths().dataDir, 'Panels'),
        properties: ['openDirectory'],
      });
      if (r.canceled || !r.filePaths[0]) return null;
      root = r.filePaths[0];
    }
    const res = folderLearn.scanFolders(root);
    for (const c of res.chapters) for (const f of [...c.panels, ...c.pages]) importable.add(path.resolve(f));
    return res;
  });
  ipcMain.handle('cuts:readImage', (_e, file) => {
    const abs = path.resolve(String(file || ''));
    if (!importable.has(abs) || !fs.existsSync(abs)) return null;
    const ext = path.extname(abs).slice(1).toLowerCase();
    const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : `image/${ext}`;
    return `data:${mime};base64,${fs.readFileSync(abs).toString('base64')}`;
  });
  ipcMain.handle('cuts:recordImported', (_e, records) => cutDataset.appendCutRecords(paths().datasetDir, records, { skipSame: true }));
  ipcMain.handle('cuts:getProfile', () => cutDataset.readProfile(paths().datasetDir));
  ipcMain.handle('cuts:saveProfile', (_e, profile) => cutDataset.writeProfile(paths().datasetDir, profile));
  ipcMain.handle('cuts:exportYolo', async () => {
    const r = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'], title: 'Pilih folder untuk dataset YOLO' });
    if (r.canceled || !r.filePaths[0]) return null;
    const out = path.join(r.filePaths[0], `panelflow-yolo-${Date.now()}`);
    const count = cutDataset.exportYolo(paths().datasetDir, out);
    shell.openPath(out);
    return { out, count };
  });

  // video export via local ffmpeg
  // long videos (several chapters merged): rendered part by part, then joined
  const videoJobs = new Map();
  ipcMain.handle('video:begin', async (_e, { name }) => {
    const defaultDir = paths().exportsDir;
    fs.mkdirSync(defaultDir, { recursive: true });
    const save = await dialog.showSaveDialog({
      title: 'Simpan video',
      defaultPath: path.join(defaultDir, `${String(name || 'panelflow').replace(/[^\w\- ]+/g, '_')}.mp4`),
      filters: [{ name: 'MP4 video', extensions: ['mp4'] }],
    });
    if (save.canceled || !save.filePath) return null;
    const id = `job-${Date.now()}`;
    videoJobs.set(id, { tmp: fs.mkdtempSync(path.join(os.tmpdir(), 'panelflow-')), outPath: save.filePath, parts: [], duration: 0 });
    return id;
  });
  ipcMain.handle('video:part', async (event, { jobId, job }) => {
    const vj = videoJobs.get(jobId);
    if (!vj) throw new Error('Job video tidak ditemukan');
    const n = vj.parts.length;
    const dir = path.join(vj.tmp, `p${n}`);
    fs.mkdirSync(dir);
    try {
      const segments = job.segments.map((seg, i) => {
        const framePath = path.join(dir, `frame-${i}.png`);
        fs.writeFileSync(framePath, Buffer.from(seg.frame));
        let audioPath = null;
        if (seg.audio) { audioPath = path.join(dir, `audio-${i}.wav`); fs.writeFileSync(audioPath, Buffer.from(seg.audio)); }
        return { framePath, audioPath, audioDuration: seg.audioDuration, minDuration: seg.minDuration };
      });
      const outPath = path.join(vj.tmp, `part-${String(n).padStart(4, '0')}.mp4`);
      const r = await renderVideo({
        ffmpegPath: ffmpegPath(), outPath, width: job.width, height: job.height, fps: job.fps || 30,
        speed: job.speed || 1, quality: job.quality, transition: job.transition ?? 0.5, segments,
      }, (p) => event.sender.send('video:progress', p));
      vj.parts.push(outPath);
      vj.duration += r.duration;
      return { duration: r.duration };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  ipcMain.handle('video:finish', async (_e, { jobId, music, musicVolume }) => {
    const vj = videoJobs.get(jobId);
    if (!vj) throw new Error('Job video tidak ditemukan');
    try {
      let musicPath;
      if (music) { musicPath = path.join(vj.tmp, 'music'); fs.writeFileSync(musicPath, Buffer.from(music)); }
      await concatParts({ ffmpegPath: ffmpegPath(), parts: vj.parts, outPath: vj.outPath, workDir: vj.tmp, musicPath, musicVolume });
      shell.showItemInFolder(vj.outPath);
      return { outPath: vj.outPath, duration: vj.duration };
    } finally {
      fs.rmSync(vj.tmp, { recursive: true, force: true });
      videoJobs.delete(jobId);
    }
  });
  ipcMain.handle('video:cancel', (_e, jobId) => {
    const vj = videoJobs.get(jobId);
    if (vj) { fs.rmSync(vj.tmp, { recursive: true, force: true }); videoJobs.delete(jobId); }
  });

  ipcMain.handle('video:render', async (event, job) => {
    const defaultDir = paths().exportsDir;
    fs.mkdirSync(defaultDir, { recursive: true });
    const save = await dialog.showSaveDialog({
      title: 'Simpan video',
      defaultPath: path.join(defaultDir, `${(job.name || 'panelflow').replace(/[^\w\- ]+/g, '_')}.mp4`),
      filters: [{ name: 'MP4 video', extensions: ['mp4'] }],
    });
    if (save.canceled || !save.filePath) return null;

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'panelflow-'));
    try {
      const segments = job.segments.map((seg, i) => {
        const framePath = path.join(tmp, `frame-${i}.png`);
        fs.writeFileSync(framePath, Buffer.from(seg.frame));
        let audioPath = null;
        if (seg.audio) {
          audioPath = path.join(tmp, `audio-${i}.wav`);
          fs.writeFileSync(audioPath, Buffer.from(seg.audio));
        }
        return { framePath, audioPath, audioDuration: seg.audioDuration, minDuration: seg.minDuration };
      });
      let musicPath;
      if (job.music) {
        musicPath = path.join(tmp, 'music');
        fs.writeFileSync(musicPath, Buffer.from(job.music));
      }
      const result = await renderVideo({
        ffmpegPath: ffmpegPath(),
        outPath: save.filePath,
        width: job.width,
        height: job.height,
        fps: job.fps || 30,
        speed: job.speed || 1,
        quality: job.quality,
        transition: job.transition ?? 0.5,
        segments,
        musicPath,
        musicVolume: job.musicVolume,
      }, (p) => event.sender.send('video:progress', p));
      shell.showItemInFolder(save.filePath);
      return result;
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
}

app.whenReady().then(() => {
  registerIpc();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

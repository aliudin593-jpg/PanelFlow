// PanelFlow Potong: a desktop tool that ONLY cuts comic pages into panels.
// Everything else (narration, codex, audio, video) is done from the chat with
// the scripts in <PanelFlow>/tools. Saves to:
//   <root>/Panels/<Kategori>/<Judul>/<Chapter>/01.png ...   (or any folder Dicky picks)
//   <root>/Halaman/<Kategori>/<Judul>/<Chapter>/page-01.png  original pages
//   <root>/_belajar-potong/                                  cut dataset (learns his style)
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const cutDataset = require('./lib/cutDataset.cjs');
const folderLearn = require('./lib/folderLearn.cjs');

const isDev = !app.isPackaged && !!process.env.VITE_DEV_SERVER_URL;
const IMG = /\.(png|jpe?g|webp)$/i;
const natural = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

const settingsFile = () => path.join(app.getPath('userData'), 'cutter-settings.json');
function readSettings() { try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch { return {}; } }
function writeSettings(s) { fs.mkdirSync(path.dirname(settingsFile()), { recursive: true }); fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 2)); }

/** <PanelFlow> folder: the parent of the app folder when installed (D:\Project\PanelFlow\app\PanelFlow.exe). */
function defaultRoot() {
  if (app.isPackaged) return path.dirname(path.dirname(process.execPath));
  return process.env.PANELFLOW_ROOT || path.join(app.getPath('documents'), 'PanelFlow');
}
const root = () => readSettings().root || defaultRoot();
const datasetDir = () => path.join(root(), '_belajar-potong');

/** Folder-safe name on Windows. */
function safeName(name, fallback) {
  let s = String(name || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/g, '').trim();
  if (!s) s = fallback;
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s)) s = `_${s}`;
  return s.slice(0, 120);
}

function parseDataUrl(u) {
  const m = /^data:([^;,]+);base64,(.*)$/s.exec(u || '');
  if (!m) return null;
  return { buf: Buffer.from(m[2], 'base64'), ext: { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[m[1]] || 'png' };
}

const subdirs = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.') && !d.name.startsWith('_')).map((d) => d.name).sort(natural); } catch { return []; } };
const images = (dir) => { try { return fs.readdirSync(dir).filter((f) => IMG.test(f)).sort(natural); } catch { return []; } };

function createWindow() {
  const win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 1024, minHeight: 700,
    backgroundColor: '#0b0c10', title: 'PanelFlow Potong',
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  if (isDev) win.loadURL(process.env.VITE_DEV_SERVER_URL);
  else win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
}

function registerIpc() {
  ipcMain.handle('cutter:info', () => {
    const r = root();
    // existing Kategori/Judul/Chapter names, for the suggestion lists
    const tree = {};
    for (const k of subdirs(path.join(r, 'Panels'))) {
      tree[k] = {};
      for (const j of subdirs(path.join(r, 'Panels', k))) tree[k][j] = subdirs(path.join(r, 'Panels', k, j));
    }
    return { root: r, last: readSettings().last || null, tree };
  });
  ipcMain.handle('cutter:chooseRoot', async () => {
    const r = await dialog.showOpenDialog({ title: 'Pilih folder PanelFlow (berisi Panels, Halaman, Teks ...)', defaultPath: root(), properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    writeSettings({ ...readSettings(), root: r.filePaths[0] });
    return r.filePaths[0];
  });
  ipcMain.handle('cutter:chooseFolder', async (_e, suggested) => {
    // start where the last save went (not where the pages were opened from); fall back to <root>\Panels
    const existing = (p) => { let d = p; while (d && !fs.existsSync(d)) { const up = path.dirname(d); if (up === d) return null; d = up; } return d || null; };
    const last = readSettings().lastSaveDir;
    const panelsRoot = path.join(root(), 'Panels');
    let start = null;
    if (last && fs.existsSync(last)) start = path.dirname(path.dirname(last)); // the folder that holds the titles (last save = ...\<Judul>\<Chapter>)
    if (!start) start = existing(suggested) && suggested && fs.existsSync(suggested) ? suggested : null;
    if (!start) { fs.mkdirSync(panelsRoot, { recursive: true }); start = panelsRoot; }
    const r = await dialog.showOpenDialog({ title: 'Simpan potongan ke folder...', defaultPath: start + path.sep, properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0] || null;
  });
  ipcMain.handle('cutter:targetFor', (_e, { kategori, judul, chapter }) => {
    const rel = [safeName(kategori, 'Tanpa Kategori'), safeName(judul, 'Tanpa Judul'), safeName(chapter, 'Chapter')];
    const panels = path.join(root(), 'Panels', ...rel);
    return { panels, pages: path.join(root(), 'Halaman', ...rel), existing: images(panels).length };
  });
  /** Load the original pages already saved for a chapter (to re-cut it). */
  ipcMain.handle('cutter:loadPages', (_e, dir) => {
    return images(dir).map((f) => {
      const ext = path.extname(f).slice(1).toLowerCase();
      return `data:${ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : 'image/' + ext};base64,${fs.readFileSync(path.join(dir, f)).toString('base64')}`;
    });
  });
  /**
   * Save one chapter: panels (in reading order) as 01.png, 02.png ... and the
   * original pages as page-01.png ... mode 'replace' clears our numbered files
   * first; 'append' continues the numbering after what is already there.
   */
  ipcMain.handle('cutter:save', (_e, { panelsDir, pagesDir, panels, pages, mode, meta }) => {
    fs.mkdirSync(panelsDir, { recursive: true });
    try { writeSettings({ ...readSettings(), lastSaveDir: panelsDir }); } catch { /* ignore */ }
    const numbered = /^\d+\.(png|jpe?g|webp)$/i;
    let start = 0;
    if (mode === 'append') start = images(panelsDir).filter((f) => numbered.test(f)).reduce((m, f) => Math.max(m, parseInt(f, 10)), 0);
    else for (const f of images(panelsDir)) if (numbered.test(f)) fs.rmSync(path.join(panelsDir, f));
    const width = Math.max(2, String(start + panels.length).length);
    const written = [];
    panels.forEach((url, i) => {
      const p = parseDataUrl(url);
      if (!p) return;
      const f = path.join(panelsDir, `${String(start + i + 1).padStart(width, '0')}.${p.ext}`);
      fs.writeFileSync(f, p.buf);
      written.push(f);
    });
    if (pagesDir && pages?.length) {
      fs.mkdirSync(pagesDir, { recursive: true });
      const pageStart = mode === 'append' ? images(pagesDir).filter((f) => /^page-\d+/i.test(f)).length : 0;
      if (mode !== 'append') for (const f of images(pagesDir)) if (/^page-\d+\./i.test(f)) fs.rmSync(path.join(pagesDir, f));
      pages.forEach((url, i) => {
        const p = parseDataUrl(url);
        if (p) fs.writeFileSync(path.join(pagesDir, `page-${String(pageStart + i + 1).padStart(2, '0')}.${p.ext}`), p.buf);
      });
    }
    writeSettings({ ...readSettings(), last: { panelsDir, ...meta } });
    return { written: written.length, panelsDir };
  });
  ipcMain.handle('cutter:open', (_e, dir) => { fs.mkdirSync(dir, { recursive: true }); return shell.openPath(dir); });

  // learning my cutting style
  ipcMain.handle('cuts:record', (_e, records) => cutDataset.appendCutRecords(datasetDir(), records));
  ipcMain.handle('cuts:list', () => cutDataset.readCutRecords(datasetDir()));
  ipcMain.handle('cuts:pageImage', (_e, file) => {
    const dir = datasetDir();
    const abs = path.resolve(dir, file);
    if (!abs.startsWith(path.resolve(dir) + path.sep) || !fs.existsSync(abs)) return null;
    const ext = path.extname(abs).slice(1).toLowerCase();
    return `data:${ext === 'jpg' ? 'image/jpeg' : `image/${ext}`};base64,${fs.readFileSync(abs).toString('base64')}`;
  });
  ipcMain.handle('cuts:getProfile', () => cutDataset.readProfile(datasetDir()));
  ipcMain.handle('cuts:saveProfile', (_e, profile) => cutDataset.writeProfile(datasetDir(), profile));
  const importable = new Set();
  ipcMain.handle('cuts:scanFolder', async (_e, which) => {
    let dir = root();
    if (which !== 'data') {
      const r = await dialog.showOpenDialog({ title: 'Pilih folder komik yang sudah dipotong (berisi panel + halaman asli)', defaultPath: root(), properties: ['openDirectory'] });
      if (r.canceled || !r.filePaths[0]) return null;
      dir = r.filePaths[0];
    }
    const res = folderLearn.scanFolders(dir);
    for (const c of res.chapters) for (const f of [...c.panels, ...c.pages]) importable.add(path.resolve(f));
    return res;
  });
  ipcMain.handle('cuts:readImage', (_e, file) => {
    const abs = path.resolve(String(file || ''));
    if (!importable.has(abs) || !fs.existsSync(abs)) return null;
    const ext = path.extname(abs).slice(1).toLowerCase();
    return `data:${ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : `image/${ext}`};base64,${fs.readFileSync(abs).toString('base64')}`;
  });
  ipcMain.handle('cuts:recordImported', (_e, records) => cutDataset.appendCutRecords(datasetDir(), records, { skipSame: true }));
}

app.whenReady().then(() => {
  registerIpc();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

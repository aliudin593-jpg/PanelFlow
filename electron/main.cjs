// PanelFlow Potong: a desktop tool that ONLY cuts comic pages into panels.
// Everything else (narration, codex, audio, video) is done from the chat with
// the scripts in <PanelFlow>/tools. Saves to:
//   <root>/Panels/<Kategori>/<Judul>/<Chapter>/Potongan/01.png ...   cut panels
//   <root>/Panels/<Kategori>/<Judul>/<Chapter>/Asli/page-01.png ...  original long pages
//   <root>/.belajar-potong/  (hidden)                                cut dataset (learns his style)
const { app, BrowserWindow, ipcMain, dialog, shell, nativeImage } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const cutDataset = require('./lib/cutDataset.cjs');
const folderLearn = require('./lib/folderLearn.cjs');
const suwayomi = require('./lib/suwayomiImport.cjs');
const { followMoves, organizeVideos } = require('./lib/followMoves.cjs');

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
// a main folder that was moved or renamed falls back to the folder the app sits in
const root = () => { const r = readSettings().root; return r && fs.existsSync(r) ? r : defaultRoot(); };
const POT = 'Potongan';
const ASLI = 'Asli';
const datasetDir = () => path.join(root(), '.belajar-potong');
function hideOnWindows(p) {
  if (process.platform !== 'win32') return;
  try { require('node:child_process').execFile('attrib', ['+h', p], () => {}); } catch { /* ignore */ }
}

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

/** Move a file without overwriting: an existing name gets " (2)", " (3)" ... */
function moveFile(src, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  const ext = path.extname(src), stem = path.basename(src, ext);
  let dst = path.join(dstDir, stem + ext);
  for (let n = 2; fs.existsSync(dst); n++) dst = path.join(dstDir, `${stem} (${n})${ext}`);
  try { fs.renameSync(src, dst); } catch { fs.copyFileSync(src, dst); fs.rmSync(src); }
}
function removeEmptyDirs(dir) {
  if (!fs.existsSync(dir)) return;
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) if (d.isDirectory()) removeEmptyDirs(path.join(dir, d.name));
  try { if (!fs.readdirSync(dir).length) fs.rmdirSync(dir); } catch { /* ignore */ }
}

/**
 * One-time tidy-up to the simple layout, Panels\<Kategori>\<Judul>\<Chapter>\{Potongan,Asli}:
 *  - panel images lying loose in a chapter folder move into its Potongan folder
 *  - original pages from Halaman\<Kategori>\<Judul>\<Chapter> move into its Asli folder
 *  - the learning folder _belajar-potong becomes the hidden .belajar-potong
 * Nothing is deleted except folders left empty after the move.
 */
function migrateLayout(r) {
  const log = [];
  try {
    const oldDs = path.join(r, '_belajar-potong'), newDs = path.join(r, '.belajar-potong');
    if (fs.existsSync(oldDs) && !fs.existsSync(newDs)) { fs.renameSync(oldDs, newDs); log.push('belajar-potong'); }
    if (fs.existsSync(newDs)) hideOnWindows(newDs);
    const panelsRoot = path.join(r, 'Panels');
    const halRoot = path.join(r, 'Halaman');
    for (const k of subdirs(panelsRoot)) for (const j of subdirs(path.join(panelsRoot, k))) for (const c of subdirs(path.join(panelsRoot, k, j))) {
      if (c === POT || c === ASLI) continue;
      const ch = path.join(panelsRoot, k, j, c);
      const loose = images(ch);
      for (const f of loose) moveFile(path.join(ch, f), path.join(ch, f.toLowerCase().startsWith('page-') ? ASLI : POT));
      const hal = path.join(halRoot, k, j, c);
      const pages = images(hal);
      for (const f of pages) moveFile(path.join(hal, f), path.join(ch, ASLI));
      if (loose.length || pages.length) log.push(`${k}/${j}/${c}`);
    }
    // originals of chapters that have no panels yet
    for (const k of subdirs(halRoot)) for (const j of subdirs(path.join(halRoot, k))) for (const c of subdirs(path.join(halRoot, k, j))) {
      const hal = path.join(halRoot, k, j, c);
      const pages = images(hal);
      for (const f of pages) moveFile(path.join(hal, f), path.join(panelsRoot, k, j, c, ASLI));
      if (pages.length) log.push(`${k}/${j}/${c} (asli)`);
    }
    removeEmptyDirs(halRoot);
  } catch (e) { log.push('error: ' + e.message); }
  return log;
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 1024, minHeight: 700,
    backgroundColor: '#0b0c10', title: 'PanelFlow Potong',
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.setMenuBarVisibility(false);
  // the page itself died (usually: out of memory). Without this the window stays empty until it is closed by hand.
  const died = [];
  win.webContents.on('render-process-gone', (_e, d) => {
    if (d.reason === 'clean-exit') return;
    try { fs.appendFileSync(path.join(app.getPath('userData'), 'mati.log'), `${new Date().toISOString()} ${d.reason} ${d.exitCode} ${win.getTitle()}\n`); } catch { /* ignore */ }
    const now = Date.now();
    while (died.length && now - died[0] > 120000) died.shift();
    died.push(now);
    if (died.length <= 3) setTimeout(() => { if (!win.isDestroyed()) win.webContents.reload(); }, 500);
  });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  if (isDev) win.loadURL(process.env.VITE_DEV_SERVER_URL);
  else win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
}

// ---------------- Suwayomi: chapters downloaded there appear in the Library by themselves
const suwaCfg = () => {
  const s = readSettings().suwayomi || {};
  // read fresh each time: follows Suwayomi's own download folder setting when it is moved
  const r = suwayomi.resolveDownloadsDir(root(), s.dir);
  return { dir: r.dir, from: r.from, picked: s.dir || null, enabled: s.enabled !== false && !!r.dir, kategori: s.kategori || 'Manhwa' };
};
let suwaBusy = false, suwaTimer = null, suwaLast = null;
const broadcast = (ch, data) => { for (const w of BrowserWindow.getAllWindows()) w.webContents.send(ch, data); };
/** Import a few chapters at a time so the window stays responsive; keeps going until nothing is left. */
async function suwayomiRun(force) {
  // titles moved/renamed in Explorer: Teks, Audio and the title voice follow Panels
  try { const m = [...followMoves(root()), ...organizeVideos(root())]; if (m.length) console.log('[PanelFlow] ikut dipindah:', m.join(', ')); } catch { /* ignore */ }
  const cfg = suwaCfg();
  if (suwaBusy || !cfg.dir || (!cfg.enabled && !force)) return suwaLast;
  suwaBusy = true;
  const total = { imported: [], waiting: 0, errors: [], at: Date.now() };
  try {
    for (;;) {
      const r = suwayomi.importNew({ root: root(), downloads: cfg.dir, kategori: cfg.kategori, limit: 3 });
      total.imported.push(...r.imported);
      total.waiting = r.waiting;
      total.errors.push(...r.errors);
      if (r.imported.length) broadcast('suwayomi:imported', { imported: r.imported, done: !r.more });
      if (!r.more) break;
      await new Promise((ok) => setTimeout(ok, 30));
    }
  } catch (e) { total.errors.push(e.message); }
  finally { suwaBusy = false; }
  if (total.errors.length) console.warn('[PanelFlow] impor Suwayomi:', total.errors.join('; '));
  suwaLast = total;
  return total;
}
function suwayomiSchedule() {
  clearInterval(suwaTimer);
  suwaTimer = setInterval(() => { suwayomiRun(false).catch(() => {}); }, 30000);
  setTimeout(() => { suwayomiRun(false).catch(() => {}); }, 3000);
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
    const st = readSettings();
    return { root: r, panelsRoot: path.join(r, 'Panels'), last: st.last || null, lastSaveDir: st.lastSaveDir || null, tree };
  });
  // ---------------- folder explorer (inside <root>\Panels only)
  const panelsRoot = () => { const p = path.join(root(), 'Panels'); fs.mkdirSync(p, { recursive: true }); return p; };
  const inside = (p) => {
    const base = path.resolve(panelsRoot());
    const abs = path.resolve(String(p || base));
    const rel = path.relative(base, abs);
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Folder di luar Panels');
    return abs;
  };
  const isHelper = (n) => [POT, ASLI].map((x) => x.toLowerCase()).includes(String(n).toLowerCase());
  /** How far a chapter got: narration texts, audio clips, finished video (paths as tools/pf.cjs writes them). */
  const chapterRel = (full) => path.relative(panelsRoot(), full).split(/[\\/]+/).filter(Boolean);
  const videoNameFor = (parts) => (parts.slice(1).join(' ') || parts[0] || '').replace(/[<>:"/\\|?*]+/g, '_');
  const chapterStatus = (full, panels) => {
    const parts = chapterRel(full);
    const count = (dir, re) => { try { return fs.readdirSync(dir).filter((f) => re.test(f) && (!/\.txt$/i.test(f) || fs.statSync(path.join(dir, f)).size > 2)).length; } catch { return 0; } };
    const texts = count(path.join(root(), 'Teks', ...parts), /^[^_].*\.txt$/i);
    const audio = count(path.join(root(), 'Audio', ...parts), /\.(wav|mp3)$/i);
    const vid = [path.join(root(), 'Video', ...parts, videoNameFor(parts) + '.mp4'), path.join(root(), 'Video', videoNameFor(parts) + '.mp4')].find((f) => fs.existsSync(f));
    return { texts, audio, video: vid || null, scriptDone: panels > 0 && texts >= panels };
  };
  const folderInfo = (dir, name) => {
    const full = path.join(dir, name);
    const panels = images(path.join(full, POT)).length;
    const pages = images(path.join(full, ASLI)).length;
    const kids = subdirs(full).filter((n) => !isHelper(n));
    const sub = kids.length;
    const isChapter = fs.existsSync(path.join(full, POT)) || fs.existsSync(path.join(full, ASLI));
    // a title: how many of its chapters already have cut panels (shown as "56/80 terpotong")
    const cut = isChapter ? undefined : kids.filter((k) => { try { return fs.readdirSync(path.join(full, k, POT)).some((f) => IMG.test(f)); } catch { return false; } }).length;
    // a title: chapters whose panels were deleted after their video was made ("selesai": video kept, no pages or panels left)
    const done = isChapter ? undefined : kids.filter((k) => {
      const c = path.join(full, k);
      if (images(path.join(c, POT)).length || images(path.join(c, ASLI)).length) return false;
      try { return fs.readdirSync(path.join(root(), 'Video', ...chapterRel(c))).some((f) => /\.mp4$/i.test(f)); } catch { return false; }
    }).length;
    return { name, path: full, isChapter, panels, pages, sub, cut, done, ...(isChapter ? chapterStatus(full, panels) : {}) };
  };
  ipcMain.handle('explorer:list', (_e, dir) => {
    const base = panelsRoot();
    let d;
    try { d = inside(dir); } catch { d = base; }
    if (!fs.existsSync(d)) d = base;
    const rel = path.relative(base, d);
    const crumbs = [{ name: 'Panels', path: base }];
    let acc = base;
    for (const seg of rel ? rel.split(/[\\/]+/) : []) { acc = path.join(acc, seg); crumbs.push({ name: seg, path: acc }); }
    const folders = subdirs(d).filter((n) => !isHelper(n)).map((n) => folderInfo(d, n));
    const here = folderInfo(path.dirname(d), path.basename(d));
    return { dir: d, root: base, atRoot: d === base, crumbs, folders, here: { panels: here.panels, pages: here.pages, isChapter: here.isChapter } };
  });
  ipcMain.handle('explorer:mkdir', (_e, { dir, name }) => {
    const n = safeName(name, '');
    if (!n) throw new Error('Nama folder kosong');
    if (isHelper(n)) throw new Error(`"${n}" dipakai otomatis oleh aplikasi`);
    const p = path.join(inside(dir), n);
    if (fs.existsSync(p)) throw new Error('Folder itu sudah ada');
    fs.mkdirSync(p, { recursive: true });
    return p;
  });
  ipcMain.handle('explorer:rename', (_e, { dir, name }) => {
    const from = inside(dir);
    if (from === path.resolve(panelsRoot())) throw new Error('Folder Panels tidak bisa diganti namanya');
    const n = safeName(name, '');
    if (!n) throw new Error('Nama folder kosong');
    const to = path.join(path.dirname(from), n);
    if (to.toLowerCase() !== from.toLowerCase() && fs.existsSync(to)) throw new Error('Nama itu sudah dipakai');
    fs.renameSync(from, to);
    const st = readSettings();
    if (st.lastSaveDir && st.lastSaveDir.toLowerCase().startsWith(from.toLowerCase())) writeSettings({ ...st, lastSaveDir: to + st.lastSaveDir.slice(from.length) });
    return to;
  });
  ipcMain.handle('explorer:trash', async (e, dir) => {
    const p = inside(dir);
    if (p === path.resolve(panelsRoot())) throw new Error('Folder Panels tidak bisa dihapus');
    const win = BrowserWindow.fromWebContents(e.sender);
    const r = await dialog.showMessageBox(win, { type: 'warning', buttons: ['Hapus', 'Batal'], defaultId: 1, cancelId: 1, title: 'Hapus folder', message: `Hapus folder "${path.basename(p)}" beserta isinya?`, detail: 'Folder dipindahkan ke Recycle Bin, jadi masih bisa dikembalikan.' });
    if (r.response !== 0) return false;
    await shell.trashItem(p);
    return true;
  });
  ipcMain.handle('explorer:trashMany', async (e, dirs) => {
    const ps = (dirs || []).map((d) => inside(d)).filter((p) => p !== path.resolve(panelsRoot()));
    if (!ps.length) return 0;
    const win = BrowserWindow.fromWebContents(e.sender);
    const names = ps.map((p) => path.basename(p));
    const r = await dialog.showMessageBox(win, { type: 'warning', buttons: ['Hapus', 'Batal'], defaultId: 1, cancelId: 1, title: 'Hapus folder', message: `Hapus ${ps.length} folder beserta isinya?`, detail: names.slice(0, 12).join(', ') + (names.length > 12 ? ' ...' : '') + '\n\nFolder dipindahkan ke Recycle Bin, jadi masih bisa dikembalikan.' });
    if (r.response !== 0) return 0;
    for (const p of ps) await shell.trashItem(p);
    return ps.length;
  });
  /**
   * Move titles to another Kategori, or chapters to another title. Teks and Audio of the same
   * Kategori\Judul(\Chapter) and the voice per title move along. Never overwrites: a name that is
   * already taken at the destination is skipped and reported.
   */
  ipcMain.handle('explorer:move', (_e, { dirs, to }) => {
    const base = path.resolve(panelsRoot());
    const relOf = (abs) => path.relative(base, abs).split(/[\\/]+/).filter(Boolean);
    const dest = inside(to);
    const destRel = relOf(dest);
    if (!destRel.length || destRel.length > 2) throw new Error('Tujuan harus Kategori atau Judul');
    destRel.forEach((n, i) => { destRel[i] = safeName(n, ''); if (!destRel[i]) throw new Error('Nama tujuan kosong'); });
    const moved = [], skipped = [];
    const voiceFile = path.join(toolsDir(), 'suara-judul.json');
    const voices = readJson(voiceFile, {});
    let voicesChanged = false;
    for (const d of dirs || []) {
      const src = inside(d);
      const rel = relOf(src);
      const name = rel[rel.length - 1];
      if (rel.length !== destRel.length + 1) { skipped.push(`${name}: ${rel.length === 2 ? 'judul hanya bisa dipindah ke kategori' : rel.length === 3 ? 'chapter hanya bisa dipindah ke judul' : 'kategori tidak bisa dipindah'}`); continue; }
      const newRel = [...destRel, name];
      if (newRel.join('/').toLowerCase() === rel.join('/').toLowerCase()) continue;
      const taken = ['Panels', 'Teks', 'Audio', 'Video'].some((t) => fs.existsSync(path.join(root(), t, ...newRel)) && fs.existsSync(path.join(root(), t, ...rel)));
      if (taken) { skipped.push(`${name}: sudah ada "${name}" di ${destRel.join(' / ')}`); continue; }
      try {
        for (const t of ['Panels', 'Teks', 'Audio', 'Video']) {
          const from = path.join(root(), t, ...rel), dst = path.join(root(), t, ...newRel);
          if (!fs.existsSync(from)) continue;
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          fs.renameSync(from, dst);
          // remove a Judul folder left empty in Teks/Audio after moving its last chapter
          if (t !== 'Panels' && rel.length === 3) { try { if (!fs.readdirSync(path.dirname(from)).length) fs.rmdirSync(path.dirname(from)); } catch { /* ignore */ } }
        }
        if (rel.length === 2) {
          const oldKey = rel.join('/'), newKey = newRel.join('/');
          if (voices[oldKey] && !voices[newKey]) { voices[newKey] = voices[oldKey]; delete voices[oldKey]; voicesChanged = true; }
        }
        const st = readSettings();
        const oldAbs = src, newAbs = path.join(base, ...newRel);
        if (st.lastSaveDir && st.lastSaveDir.toLowerCase().startsWith(oldAbs.toLowerCase())) writeSettings({ ...st, lastSaveDir: newAbs + st.lastSaveDir.slice(oldAbs.length) });
        moved.push({ from: src, to: newAbs });
      } catch (e) { skipped.push(`${name}: ${e.code === 'EBUSY' || e.code === 'EPERM' ? 'sedang dipakai program lain, tutup dulu foldernya' : e.message}`); }
    }
    if (voicesChanged) { fs.mkdirSync(toolsDir(), { recursive: true }); fs.writeFileSync(voiceFile, JSON.stringify(voices, null, 2)); }
    return { moved, skipped };
  });
  ipcMain.handle('explorer:search', (_e, q) => {
    const needle = String(q || '').trim().toLowerCase();
    if (!needle) return [];
    const base = panelsRoot();
    const out = [];
    const walk = (d, depth) => {
      if (out.length >= 60 || depth > 6) return;
      for (const n of subdirs(d)) {
        if (out.length >= 60) return;
        if (isHelper(n)) continue;
        const full = path.join(d, n);
        if (n.toLowerCase().includes(needle)) out.push({ ...folderInfo(d, n), rel: path.relative(base, full) });
        walk(full, depth + 1);
      }
    };
    walk(base, 0);
    return out;
  });
  // small cover picture of a folder: first original page (top part) or first panel, searched a few levels deep
  const thumbCache = new Map();
  ipcMain.handle('library:thumb', (_e, dir) => {
    let d; try { d = inside(dir); } catch { return null; }
    const find = (x, depth) => {
      for (const sub of [ASLI, POT]) { const im = images(path.join(x, sub)); if (im.length) return path.join(x, sub, im[0]); }
      const im = images(x); if (im.length) return path.join(x, im[0]);
      if (depth <= 0) return null;
      for (const n of subdirs(x)) { if (isHelper(n)) continue; const f = find(path.join(x, n), depth - 1); if (f) return f; }
      return null;
    };
    const f = find(d, 2);
    if (!f) return null;
    const key = f + '|' + fs.statSync(f).mtimeMs;
    if (thumbCache.has(key)) return thumbCache.get(key);
    try {
      let img = nativeImage.createFromPath(f);
      // nativeImage cannot read WebP (Suwayomi pages): send the file, the window makes the small cover
      if (img.isEmpty()) {
        const ext = path.extname(f).slice(1).toLowerCase();
        if (!/^(webp|gif|avif)$/.test(ext) || fs.statSync(f).size > 30 * 1024 * 1024) return null;
        return `data:image/${ext};base64,${fs.readFileSync(f).toString('base64')}`;
      }
      const { width, height } = img.getSize();
      // long webtoon strips: keep the top part so the cover is not a thin line
      const h = Math.min(height, Math.round(width * 1.4));
      if (h < height) img = img.crop({ x: 0, y: 0, width, height: h });
      const url = img.resize({ width: 360 }).toDataURL();
      thumbCache.set(key, url);
      return url;
    } catch { return null; }
  });
  // first start: give an empty Panels folder the usual categories
  ipcMain.handle('library:ensureDefaults', () => {
    const base = panelsRoot();
    if (!subdirs(base).length) for (const k of ['Manhwa', 'Manga', 'Manhua']) fs.mkdirSync(path.join(base, k), { recursive: true });
    return true;
  });

  // ---------------- narration voice per title (shared with tools\pf.cjs via tools\suara-judul.json)
  const toolsDir = () => path.join(root(), 'tools');
  const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
  const titleKeyOf = (dir) => path.relative(panelsRoot(), inside(dir)).split(/[\\/]+/).filter(Boolean).slice(0, 2).join('/');
  ipcMain.handle('voices:get', async (_e, { titleDir, start }) => {
    const cfg = readJson(path.join(toolsDir(), 'config.json'), {});
    const vsCfg = { baseUrl: 'http://127.0.0.1:3900/v1', ...(cfg.voiceStudio || {}) };
    const cacheFile = path.join(toolsDir(), '.suara-cache.json');
    let voices = readJson(cacheFile, []);
    let online = false, error = null;
    try {
      const vs = require(path.join(toolsDir(), 'lib', 'voiceStudio.cjs'));
      online = await vs.isUp(vsCfg.baseUrl);
      if (online || start) {
        const list = await vs.listVoices(vsCfg);
        if (list.length) { voices = list; online = true; fs.writeFileSync(cacheFile, JSON.stringify(list, null, 2)); }
      }
    } catch (e) { error = e.message; }
    const key = titleDir ? titleKeyOf(titleDir) : '';
    const saved = readJson(path.join(toolsDir(), 'suara-judul.json'), {});
    return { voices, online, error, titleKey: key, current: saved[key] || null, fallback: vsCfg.voice || null };
  });
  ipcMain.handle('voices:set', (_e, { titleDir, voice }) => {
    const f = path.join(toolsDir(), 'suara-judul.json');
    const all = readJson(f, {});
    const key = titleKeyOf(titleDir);
    if (voice) all[key] = voice; else delete all[key];
    fs.mkdirSync(toolsDir(), { recursive: true });
    fs.writeFileSync(f, JSON.stringify(all, null, 2));
    return true;
  });

  // ---------------- "Buat video" from the app: Claude Code (claude -p) on this laptop does the work,
  // with the user's own Claude login (no API key), following CLAUDE.md in the PanelFlow folder.
  let agent = null; // { proc, id }
  const findClaude = () => {
    const st = readSettings();
    const home = process.env.USERPROFILE || process.env.HOME || '';
    const cands = [st.claudePath,
      path.join(home, '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude'),
      path.join(process.env.APPDATA || '', 'npm', 'claude.cmd'),
      path.join(process.env.LOCALAPPDATA || '', 'Programs', 'claude', 'claude.exe')].filter(Boolean);
    for (const c of cands) if (fs.existsSync(c)) return c;
    try {
      const out = require('node:child_process').execFileSync(process.platform === 'win32' ? 'where' : 'which', ['claude'], { encoding: 'utf8', windowsHide: true });
      const first = out.split(/\r?\n/).map((x) => x.trim()).find((x) => x && fs.existsSync(x));
      if (first) return first;
    } catch { /* not on PATH */ }
    return null;
  };
  const beep3 = () => { let n = 0; const t = setInterval(() => { shell.beep(); if (++n >= 3) clearInterval(t); }, 450); };
  // the window decides when everything is finished (queue empty, no naskah check waiting) and beeps once
  ipcMain.handle('app:beep3', () => { beep3(); return true; });
  ipcMain.handle('agent:status', () => ({ claude: findClaude(), running: !!agent }));
  // stop the whole process tree: pf.cjs / claude start ffmpeg and VoiceStudio calls of their own
  const killTree = (proc) => {
    if (!proc || proc.exitCode != null) return;
    if (process.platform === 'win32') { try { require('node:child_process').execFileSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); return; } catch { /* fall through */ } }
    try { proc.kill(); } catch { /* gone */ }
  };
  // a stopped render cannot clean up its own work folder: remove leftovers when nothing is running
  const cleanRenderTemp = () => {
    if (agent) return;
    const tmp = require('node:os').tmpdir();
    try { for (const n of fs.readdirSync(tmp)) if (/^panelflow-/.test(n)) fs.rmSync(path.join(tmp, n), { recursive: true, force: true }); } catch { /* ignore */ }
  };
  ipcMain.handle('agent:stop', () => { if (agent) { agent.stop?.(); killTree(agent.proc); setTimeout(cleanRenderTemp, 3000); } return true; });
  ipcMain.handle('agent:run', (e, { chapters, merge, outName, scriptOnly }) => {
    if (agent) throw new Error('Masih ada pekerjaan yang berjalan.');
    const claude = findClaude();
    if (!claude) throw new Error('Claude Code belum terpasang di laptop ini (perintah "claude" tidak ditemukan).');
    const rels = (chapters || []).map((d) => path.relative(panelsRoot(), inside(d)).split(/[\\/]+/).join('/')).filter(Boolean);
    if (!rels.length) throw new Error('Pilih chapter dulu.');
    const list = rels.map((r) => `- ${r}`).join('\n');
    const prompt = [
      'Kamu bekerja di folder PanelFlow ini. Ikuti CLAUDE.md di folder ini dengan teliti.',
      'Permintaan dari aplikasi PanelFlow (tombol "Buat video"):',
      list,
      '',
      '1. Untuk setiap chapter di atas yang naskahnya belum lengkap: jalankan alur "buat naskah" dari CLAUDE.md',
      '   (baca halaman asli di folder Asli, tulis Teks\\...\\NN.txt per panel, perbarui _codex.txt judulnya).',
      '   Chapter yang naskahnya sudah lengkap jangan ditulis ulang.',
      ...(scriptOnly ? [
        '2. HANYA naskah: jangan buat suara atau video (Dicky akan membaca dan mengedit naskahnya dulu di aplikasi).',
        '3. Selesai: tulis ringkasan singkat (chapter apa saja yang naskahnya ditulis).',
      ] : [
        `2. Lalu buat videonya dengan tools\\panelflow.cmd video ${merge && rels.length > 1 ? '(gabungkan semua chapter di atas jadi SATU video, urut seperti daftar)' : '(satu video per chapter)'}${outName ? ` dengan --out "${outName}"` : ''}.`,
        '   Suara: jangan tanya, panelflow.cmd selalu memakai satu suara Narator Indonesia dari tools\\config.json.',
        '3. Selesai: tulis ringkasan singkat (chapter apa saja, lokasi file video).',
      ]),
      'Jangan bertanya apa pun: tidak ada orang yang bisa menjawab. Kalau ada yang tidak bisa dikerjakan, tulis alasannya di ringkasan.',
    ].join('\n');
    const args = ['-p', '--output-format', 'stream-json', '--verbose',
      '--permission-mode', 'acceptEdits',
      '--allowedTools', 'Read,Write,Edit,Glob,Grep,TodoWrite,Bash(tools\\panelflow.cmd:*),Bash(tools/panelflow.cmd:*),Bash(./tools/panelflow.cmd:*),Bash(.\\tools\\panelflow.cmd:*),Bash(cmd //c tools\\panelflow.cmd:*),Bash(cmd /c tools\\panelflow.cmd:*),Bash(node tools/pf.cjs:*),Bash(node tools\\pf.cjs:*),Bash(ls:*),Bash(dir:*)'];
    const isCmd = /\.cmd$/i.test(claude);
    const proc = require('node:child_process').spawn(isCmd ? `"${claude}"` : claude, isCmd ? args.map((a) => (/[\s(),\\*]/.test(a) ? `"${a}"` : a)) : args, { cwd: root(), shell: isCmd, windowsHide: true, env: { ...process.env } });
    const id = Date.now();
    agent = { proc, id };
    const send = (ev) => { try { e.sender.send('agent:event', { id, ...ev }); } catch { /* window closed */ } };
    const logDir = path.join(root(), '.belajar-potong', 'logs'); fs.mkdirSync(logDir, { recursive: true });
    const logFile = path.join(logDir, `video-${id}.log`);
    send({ type: 'start', chapters: rels, logFile, kind: scriptOnly ? 'script' : 'full' });
    let buf = '';
    proc.stdout.on('data', (d) => {
      fs.appendFileSync(logFile, d);
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        try {
          const m = JSON.parse(line);
          if (m.type === 'assistant') for (const c of m.message?.content || []) {
            if (c.type === 'text' && c.text.trim()) send({ type: 'text', text: c.text.trim() });
            if (c.type === 'tool_use') {
              const inp = c.input || {};
              const what = inp.command || inp.file_path || inp.pattern || inp.path || '';
              send({ type: 'tool', text: `${c.name}${what ? ': ' + String(what).replace(root(), '').slice(0, 160) : ''}` });
            }
          } else if (m.type === 'result') send({ type: 'result', text: m.result || '', ok: !m.is_error });
        } catch { send({ type: 'text', text: line.slice(0, 300) }); }
      }
    });
    proc.stderr.on('data', (d) => { fs.appendFileSync(logFile, d); send({ type: 'error', text: d.toString().slice(0, 500) }); });
    proc.on('error', (err) => { send({ type: 'error', text: err.message }); });
    proc.on('close', (code) => { agent = null; send({ type: 'end', code }); });
    proc.stdin.write(prompt); proc.stdin.end();
    return { id, chapters: rels };
  });

  // ---- naskah review: read / edit the narration per panel before audio + video are made
  const chapterParts = (dir) => path.relative(panelsRoot(), inside(dir)).split(/[\\/]+/).filter(Boolean);
  ipcMain.handle('script:get', (_e, dir, opts = {}) => {
    const full = inside(dir);
    const wantThumbs = opts.thumbs !== false;
    const parts = chapterParts(full);
    const pdir = fs.existsSync(path.join(full, POT)) ? path.join(full, POT) : full;
    const tdir = path.join(root(), 'Teks', ...parts);
    const items = images(pdir).map((f) => {
      const name = f.replace(/\.[^.]+$/, '');
      const tf = path.join(tdir, name + '.txt');
      let thumb = null;
      if (wantThumbs) try { const img = nativeImage.createFromPath(path.join(pdir, f)); if (!img.isEmpty()) thumb = img.resize({ width: Math.min(640, img.getSize().width) }).toJPEG(80).toString('base64'); thumb = 'data:image/jpeg;base64,' + thumb; } catch { /* skip */ }
      return { name, thumb, text: fs.existsSync(tf) ? fs.readFileSync(tf, 'utf8').trim() : '' };
    });
    return { dir: full, label: parts.slice(1).join(' › '), items };
  });
  ipcMain.handle('script:save', (_e, { dir, texts }) => {
    const tdir = path.join(root(), 'Teks', ...chapterParts(dir));
    fs.mkdirSync(tdir, { recursive: true });
    let n = 0;
    for (const [name, text] of Object.entries(texts || {})) {
      if (!/^[\w .()-]+$/.test(name)) continue;
      fs.writeFileSync(path.join(tdir, name + '.txt'), String(text).trim() + '\n', 'utf8'); n++;
    }
    return n;
  });
  // ---- render only (no Claude needed): tools/pf.cjs video, run with the app's own Node runtime
  ipcMain.handle('render:run', (e, { chapters, merge, outName }) => {
    if (agent) throw new Error('Masih ada pekerjaan yang berjalan.');
    const rels = (chapters || []).map((d) => chapterParts(d).join('/')).filter(Boolean);
    if (!rels.length) throw new Error('Pilih chapter dulu.');
    const pf = path.join(root(), 'tools', 'pf.cjs');
    if (!fs.existsSync(pf)) throw new Error('tools\\pf.cjs tidak ditemukan.');
    cleanRenderTemp();
    const jobs = merge || rels.length === 1 ? [[...rels, ...(outName ? ['--out', outName] : [])]] : rels.map((r) => [r]);
    const id = Date.now();
    const send = (ev) => { try { e.sender.send('agent:event', { id, ...ev }); } catch { /* window closed */ } };
    const logDir = path.join(root(), '.belajar-potong', 'logs'); fs.mkdirSync(logDir, { recursive: true });
    const logFile = path.join(logDir, `render-${id}.log`);
    send({ type: 'start', chapters: rels, logFile, kind: 'render' });
    const outs = [];
    let stopped = false, vsFail = null;
    const next = (i) => {
      if (stopped || vsFail || i >= jobs.length) {
        agent = null;
        const ok = !stopped && !vsFail && outs.length === jobs.length;
        send({ type: 'result', ok, text: ok ? `Video selesai:\n${outs.join('\n')}` : stopped ? 'Dihentikan.' : vsFail ? `${vsFail}${outs.length ? `\nSudah jadi: ${outs.join(', ')}` : ''}` : 'Ada video yang gagal dibuat, lihat log di atas.' });
        send({ type: 'end', code: ok ? 0 : 1 }); return;
      }
      const proc = require('node:child_process').spawn(process.execPath, [pf, 'video', ...jobs[i]], { cwd: root(), windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
      agent = { proc, id, stop: () => { stopped = true; } };
      const onData = (d) => {
        fs.appendFileSync(logFile, d);
        for (const line of d.toString().split(/\r?\n/)) {
          const t = line.trim(); if (!t) continue;
          const m = /^SELESAI: (.+?\.mp4)/.exec(t); if (m) outs.push(m[1]);
          if (/VoiceStudio (tidak berjalan|.*belum siap)/i.test(t)) vsFail = t.replace(/^GAGAL:\s*/, '');
          send({ type: /^GAGAL/.test(t) ? 'error' : 'text', text: t.slice(0, 300) });
        }
      };
      proc.stdout.on('data', onData); proc.stderr.on('data', onData);
      proc.on('error', (err) => send({ type: 'error', text: err.message }));
      proc.on('close', () => next(i + 1));
    };
    next(0);
    return { id, chapters: rels };
  });
  // ---- finished videos
  const videoDir = () => path.join(root(), 'Video');
  const insideVideo = (p) => { const r = path.resolve(p); if (!r.toLowerCase().startsWith(path.resolve(videoDir()).toLowerCase() + path.sep)) throw new Error('Di luar folder Video'); return r; };
  ipcMain.handle('videos:list', () => {
    const d = videoDir();
    // Video\<Kategori>\<Judul>\<Chapter>\file.mp4 (and older videos loose in Video\)
    const files = [];
    const walk = (dir, depth) => {
      let ents = [];
      try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const en of ents) {
        if (en.name.startsWith('.')) continue;
        const f = path.join(dir, en.name);
        if (en.isDirectory()) { if (depth < 4) walk(f, depth + 1); }
        else if (/\.(mp4|mkv|mov|webm)$/i.test(en.name)) files.push(f);
      }
    };
    walk(d, 0);
    return files.map((f) => { const st = fs.statSync(f); return { name: path.basename(f), path: f, folder: path.relative(d, path.dirname(f)), size: st.size, mtime: st.mtimeMs }; }).sort((a, b) => b.mtime - a.mtime);
  });
  ipcMain.handle('videos:play', (_e, p) => shell.openPath(insideVideo(p)));
  ipcMain.handle('videos:reveal', (_e, p) => { shell.showItemInFolder(insideVideo(p)); return true; });
  ipcMain.handle('videos:trash', async (e, p) => {
    const f = insideVideo(p);
    const r = await dialog.showMessageBox(BrowserWindow.fromWebContents(e.sender), { type: 'warning', buttons: ['Hapus', 'Batal'], defaultId: 1, cancelId: 1, title: 'Hapus video', message: `Hapus "${path.basename(f)}"?`, detail: 'File dipindahkan ke Recycle Bin.' });
    if (r.response !== 0) return false;
    await shell.trashItem(f); return true;
  });

  ipcMain.handle('explorer:open', (_e, dir) => shell.openPath(inside(dir)));

  ipcMain.handle('cutter:chooseRoot', async () => {
    const r = await dialog.showOpenDialog({ title: 'Pilih folder PanelFlow (berisi Panels, Teks ...)', defaultPath: root(), properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    writeSettings({ ...readSettings(), root: r.filePaths[0] });
    return r.filePaths[0];
  });
  ipcMain.handle('cutter:chooseFolder', async (_e, suggested) => {
    // open where the last chapter was saved: inside its title folder, so the next chapter is one click away
    const last = readSettings().lastSaveDir;
    const panelsRoot = path.join(root(), 'Panels');
    let start = null;
    if (suggested && fs.existsSync(suggested)) start = suggested;
    else if (last && fs.existsSync(path.dirname(last))) start = path.dirname(last);
    if (!start) { fs.mkdirSync(panelsRoot, { recursive: true }); start = panelsRoot; }
    const r = await dialog.showOpenDialog({ title: 'Pilih / buat folder Chapter (masuk ke foldernya lalu klik Select Folder)', defaultPath: start + path.sep, buttonLabel: 'Pilih folder ini', properties: ['openDirectory', 'createDirectory', 'promptToCreate'] });
    return r.canceled ? null : r.filePaths[0] || null;
  });
  /** A picked folder is the chapter folder; Potongan / Asli live inside it. */
  ipcMain.handle('cutter:inspect', (_e, picked) => {
    let ch = path.resolve(String(picked || ''));
    if ([POT, ASLI].map((x) => x.toLowerCase()).includes(path.basename(ch).toLowerCase())) ch = path.dirname(ch);
    const panels = path.join(ch, POT), pages = path.join(ch, ASLI);
    const numbered = /^\d+\.(png|jpe?g|webp)$/i;
    // panels saved by older versions straight into the chapter folder count too (they get moved on next start)
    const existing = images(panels).filter((f) => numbered.test(f)).length;
    const pagesExisting = images(pages).length;
    // Kategori / Judul / Chapter = the folder names (relative to Panels when inside it)
    const rel = path.relative(path.join(root(), 'Panels'), ch);
    const segs = (!rel.startsWith('..') && !path.isAbsolute(rel) ? rel : ch).split(/[\\/]+/).filter(Boolean);
    const chapter = segs[segs.length - 1] || '', judul = segs[segs.length - 2] || '', kategori = segs.length >= 3 ? segs[segs.length - 3] : '';
    return { chapterDir: ch, panels, pages, existing, pagesExisting, meta: { kategori, judul, chapter } };
  });
  ipcMain.handle('cutter:targetFor', (_e, { kategori, judul, chapter }) => {
    const rel = [safeName(kategori, 'Tanpa Kategori'), safeName(judul, 'Tanpa Judul'), safeName(chapter, 'Chapter')];
    const chapterDir = path.join(root(), 'Panels', ...rel);
    const panels = path.join(chapterDir, POT);
    return { panels, pages: path.join(chapterDir, ASLI), existing: images(panels).length };
  });
  /** Load the original pages already saved for a chapter (to re-cut it). */
  ipcMain.handle('cutter:loadPages', (_e, dir, from = 0, count = Infinity) => {
    return images(dir).slice(from, from + count).map((f) => {
      const ext = path.extname(f).slice(1).toLowerCase();
      return `data:${ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : 'image/' + ext};base64,${fs.readFileSync(path.join(dir, f)).toString('base64')}`;
    });
  });
  /**
   * Save one chapter: panels (in reading order) as 01.png, 02.png ... and the
   * original pages as page-01.png ... mode 'replace' clears our numbered files
   * first; 'append' continues the numbering after what is already there.
   */
  // images arrive one by one (see src/services/bigFiles.ts) and wait here until the save names them
  const stageDir = () => path.join(datasetDir(), 'sementara');
  const staged = new Map();
  try { fs.rmSync(stageDir(), { recursive: true, force: true }); } catch { /* ignore */ }
  let stageNo = 0;
  ipcMain.handle('cutter:stage', (_e, url) => {
    const p = parseDataUrl(url);
    if (!p) throw new Error('gambar tidak terbaca');
    fs.mkdirSync(stageDir(), { recursive: true });
    const key = `simpan:${++stageNo}`, file = path.join(stageDir(), `${stageNo}.${p.ext}`);
    fs.writeFileSync(file, p.buf);
    staged.set(key, { file, ext: p.ext });
    return key;
  });
  const imageExt = (u) => staged.get(u)?.ext || parseDataUrl(u)?.ext;
  const putImage = (u, dst) => {
    const s = staged.get(u);
    if (!s) { fs.writeFileSync(dst, parseDataUrl(u).buf); return; }
    try { fs.renameSync(s.file, dst); } catch { fs.copyFileSync(s.file, dst); fs.rmSync(s.file, { force: true }); }
    staged.delete(u);
  };
  ipcMain.handle('cutter:archive', (_e, { from, to }) => {
    const list = images(from);
    if (!list.length) return 0;
    fs.mkdirSync(to, { recursive: true });
    for (const f of list) fs.copyFileSync(path.join(from, f), path.join(to, f));
    return list.length;
  });
  ipcMain.handle('cutter:save', (_e, { panelsDir, pagesDir, panels, pages, mode, meta }) => {
    // checked before the old panels are cleared
    if ([...panels, ...(pages || [])].some((u) => !imageExt(u))) throw new Error('ada gambar yang belum diterima, panel lama tidak diubah');
    fs.mkdirSync(panelsDir, { recursive: true });
    try { writeSettings({ ...readSettings(), lastSaveDir: path.basename(panelsDir) === POT ? path.dirname(panelsDir) : panelsDir }); } catch { /* ignore */ }
    const numbered = /^\d+\.(png|jpe?g|webp)$/i;
    let start = 0;
    if (mode === 'append') start = images(panelsDir).filter((f) => numbered.test(f)).reduce((m, f) => Math.max(m, parseInt(f, 10)), 0);
    else for (const f of images(panelsDir)) if (numbered.test(f)) fs.rmSync(path.join(panelsDir, f));
    const width = Math.max(2, String(start + panels.length).length);
    const written = [];
    panels.forEach((url, i) => {
      const f = path.join(panelsDir, `${String(start + i + 1).padStart(width, '0')}.${imageExt(url)}`);
      putImage(url, f);
      written.push(f);
    });
    if (pagesDir && pages?.length) {
      fs.mkdirSync(pagesDir, { recursive: true });
      const pageStart = mode === 'append' ? images(pagesDir).filter((f) => /^page-\d+/i.test(f)).length : 0;
      if (mode !== 'append') for (const f of images(pagesDir)) if (/^page-\d+\./i.test(f)) fs.rmSync(path.join(pagesDir, f));
      pages.forEach((url, i) => {
        putImage(url, path.join(pagesDir, `page-${String(pageStart + i + 1).padStart(2, '0')}.${imageExt(url)}`));
      });
    }
    writeSettings({ ...readSettings(), last: { panelsDir, ...meta } });
    return { written: written.length, panelsDir };
  });
  // boxes of an unfinished batch: written while Dicky works, so a crash does not lose them
  const draftFile = () => path.join(datasetDir(), 'batch-belum-selesai.json');
  ipcMain.handle('draft:save', (_e, draft, fresh) => {
    const f = draftFile();
    const old = path.join(datasetDir(), 'batch-sebelumnya.json');
    if (!draft) { if (fs.existsSync(f)) fs.renameSync(f, old); return true; }
    fs.mkdirSync(datasetDir(), { recursive: true });
    if (fresh && fs.existsSync(f)) fs.renameSync(f, old);
    fs.writeFileSync(f + '.tmp', JSON.stringify(draft));
    fs.renameSync(f + '.tmp', f);
    return true;
  });
  ipcMain.handle('draft:get', () => {
    try { const d = JSON.parse(fs.readFileSync(draftFile(), 'utf8')); return d?.v === 1 && d.chapters?.length ? d : null; } catch { return null; }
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
  // Suwayomi import settings and "Impor sekarang"
  ipcMain.handle('suwayomi:get', () => {
    const cfg = suwaCfg();
    let pending = 0, exists = false;
    try { exists = !!cfg.dir && fs.existsSync(suwayomi.mangasDir(cfg.dir)); if (exists) pending = suwayomi.pendingCount(root(), cfg.dir); } catch { /* ignore */ }
    return { ...cfg, exists, pending, busy: suwaBusy, last: suwaLast };
  });
  ipcMain.handle('suwayomi:set', (_e, patch) => {
    const st = readSettings();
    const cur = st.suwayomi || {};
    const next = { ...cur };
    if ('enabled' in patch) next.enabled = !!patch.enabled;
    if ('kategori' in patch) next.kategori = safeName(patch.kategori, 'Manhwa');
    writeSettings({ ...st, suwayomi: next });
    if (next.enabled !== false) setTimeout(() => { suwayomiRun(false).catch(() => {}); }, 200);
    return true;
  });
  ipcMain.handle('suwayomi:chooseDir', async () => {
    const r = await dialog.showOpenDialog({ title: 'Pilih folder unduhan Suwayomi (biasanya ...\\Suwayomi\\data\\downloads)', defaultPath: suwaCfg().dir || root(), properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    const st = readSettings();
    writeSettings({ ...st, suwayomi: { ...(st.suwayomi || {}), dir: r.filePaths[0] } });
    return r.filePaths[0];
  });
  ipcMain.handle('suwayomi:autoDir', () => { const st = readSettings(); const sw = { ...(st.suwayomi || {}) }; delete sw.dir; writeSettings({ ...st, suwayomi: sw }); return suwaCfg().dir; });
  ipcMain.handle('suwayomi:run', () => suwayomiRun(true));
  ipcMain.handle('suwayomi:skipExisting', () => { const cfg = suwaCfg(); return cfg.dir ? suwayomi.markAllSeen(root(), cfg.dir) : 0; });
}

app.whenReady().then(() => {
  try { const m = migrateLayout(root()); if (m.length) console.log('[PanelFlow] dirapikan:', m.join(', ')); } catch { /* ignore */ }
  registerIpc();
  createWindow();
  suwayomiSchedule();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

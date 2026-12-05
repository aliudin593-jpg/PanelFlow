// Auto-import of chapters downloaded with Suwayomi into the PanelFlow folders.
//
// Suwayomi saves downloads as
//   <downloads>\mangas\<Source>\<Title>\<Chapter>\001.webp 002.webp ... ComicInfo.xml
// (or <Chapter>.cbz when "Save as CBZ" is on). Each new chapter is copied to
//   <root>\Panels\<Kategori>\<Judul>\<Chapter>\Asli\page-01.webp ...
// so it shows up in the Library ready to be cut. Suwayomi's own files are never
// changed. What was imported is remembered in <root>\.suwayomi-impor.json, so a
// chapter Dicky deletes in PanelFlow does not come back.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const IMG = /\.(png|jpe?g|webp|gif|avif)$/i;
const natural = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
const STATE = '.suwayomi-impor.json';
const ASLI = 'Asli';
// a chapter folder still being written by Suwayomi is left for the next scan
const SETTLE_MS = 15000;

function safeName(name, fallback) {
  let s = String(name || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/g, '').trim();
  if (!s) s = fallback;
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s)) s = `_${s}`;
  return s.slice(0, 120);
}
const dirs = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name).sort(natural); } catch { return []; } };
const files = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name).sort(natural); } catch { return []; } };

// ---------------------------------------------------------------- where Suwayomi keeps its downloads
const exists = (p) => { try { return !!p && fs.existsSync(p); } catch { return false; } };

/** Suwayomi data folders we can find: from its launcher .bat (-D...rootDir=), next to PanelFlow, or the default AppData place. */
function suwayomiDataRoots(root) {
  const out = [];
  const add = (p) => { if (p && exists(path.join(p, 'server.conf')) && !out.some((x) => x.toLowerCase() === path.resolve(p).toLowerCase())) out.push(path.resolve(p)); };
  const parents = [path.dirname(root), root];
  for (const par of parents) {
    const sw = path.join(par, 'Suwayomi');
    for (const f of files(sw)) {
      if (!/\.(bat|cmd)$/i.test(f)) continue;
      try {
        const txt = fs.readFileSync(path.join(sw, f), 'utf8');
        const m = /rootDir=("?)([^"\r\n]+?)\1(\s|$)/i.exec(txt);
        if (m) add(path.resolve(sw, m[2].replace(/%~dp0\\?/gi, '')));
      } catch { /* ignore */ }
    }
    add(path.join(sw, 'data'));
    add(sw);
  }
  if (process.env.LOCALAPPDATA) add(path.join(process.env.LOCALAPPDATA, 'Tachidesk'));
  if (process.env.HOME) add(path.join(process.env.HOME, '.local', 'share', 'Tachidesk'));
  return out;
}

/** server.downloadsPath from Suwayomi's server.conf (empty = <data>/downloads). */
function downloadsFromConf(dataRoot) {
  try {
    const txt = fs.readFileSync(path.join(dataRoot, 'server.conf'), 'utf8');
    const m = /^\s*server\.downloadsPath\s*[=:]\s*"((?:[^"\\]|\\.)*)"/m.exec(txt);
    const v = m ? m[1].replace(/\\(["\\])/g, '$1').trim() : '';
    return v ? path.resolve(dataRoot, v) : path.join(dataRoot, 'downloads');
  } catch { return path.join(dataRoot, 'downloads'); }
}

/**
 * The downloads folder to watch. A folder Dicky picked wins while it exists; otherwise it is read
 * fresh from Suwayomi's own settings every time, so moving the downloads in Suwayomi is followed.
 */
function resolveDownloadsDir(root, picked) {
  if (picked && exists(picked)) return { dir: picked, from: 'pilihan' };
  for (const d of suwayomiDataRoots(root)) {
    const dl = downloadsFromConf(d);
    if (exists(mangasDir(dl))) return { dir: dl, from: 'server.conf', dataRoot: d };
  }
  const g = guessDownloadsDir(root);
  return g ? { dir: g, from: 'tebakan' } : { dir: picked || null, from: picked ? 'pilihan' : null };
}

/** Where Suwayomi's downloads probably are: next to the PanelFlow folder, or in its default AppData place. */
function guessDownloadsDir(root) {
  const cands = [
    path.join(path.dirname(root), 'Suwayomi', 'data', 'downloads', 'mangas'),
    path.join(root, '..', 'Suwayomi', 'downloads', 'mangas'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Tachidesk', 'downloads', 'mangas'),
    process.env.HOME && path.join(process.env.HOME, '.local', 'share', 'Tachidesk', 'downloads', 'mangas'),
  ].filter(Boolean);
  return cands.find((c) => fs.existsSync(c)) || null;
}

/** Accept the downloads folder, its "mangas" child, or a source folder's parent. */
function mangasDir(dir) {
  if (!dir) return null;
  // a source or title folder picked by mistake: use the "mangas" folder above it
  const segs = path.resolve(dir).split(/[\\/]+/);
  const i = segs.map((x) => x.toLowerCase()).lastIndexOf('mangas');
  if (i > 0 && i < segs.length - 1) return segs.slice(0, i + 1).join(path.sep) || path.sep;
  const m = path.join(dir, 'mangas');
  if (path.basename(dir).toLowerCase() !== 'mangas' && fs.existsSync(m)) return m;
  return dir;
}

// ---------------------------------------------------------------- tiny CBZ (zip) reader
function readZipImages(file) {
  const buf = fs.readFileSync(file);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('bukan file zip');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/') || !IMG.test(name) || /(^|\/)__MACOSX\//.test(name)) continue;
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + csize);
    const data = method === 0 ? raw : method === 8 ? zlib.inflateRawSync(raw) : null;
    if (data) out.push({ name: path.posix.basename(name), data });
  }
  return out.sort((a, b) => natural(a.name, b.name));
}

// ---------------------------------------------------------------- ComicInfo.xml -> Kategori
function comicInfo(text) {
  const tag = (t) => { const m = new RegExp(`<${t}>([\\s\\S]*?)</${t}>`, 'i').exec(text || ''); return m ? m[1].trim() : ''; };
  return { series: tag('Series'), genre: `${tag('Genre')} ${tag('Tags')}`, lang: tag('LanguageISO'), manga: tag('Manga'), publisher: tag('Publisher') };
}
function guessKategori(info, fallback) {
  const g = `${info.genre} ${info.publisher}`.toLowerCase();
  if (/manhua|chinese/.test(g) || /^zh/i.test(info.lang)) return 'Manhua';
  if (/manhwa|webtoon|korean/.test(g) || /^ko/i.test(info.lang)) return 'Manhwa';
  if (/\bmanga\b|japanese/.test(g) || /^ja/i.test(info.lang) || /righttoleft/i.test(info.manga)) return 'Manga';
  return fallback;
}

/** "Asura Scans_Chapter 12" -> "Chapter 12" (Suwayomi puts the scanlator in front). */
function chapterName(raw) {
  let s = raw.replace(/\.cbz$/i, '');
  const m = /^[^_]+_((chapter|ch\.?|episode|ep\.?|vol\.?|volume|bab)\b.*)$/i.exec(s);
  if (m) s = m[1];
  return s.trim();
}

function readState(root) { try { return JSON.parse(fs.readFileSync(path.join(root, STATE), 'utf8')); } catch { return { imported: {} }; } }
function writeState(root, st) {
  const f = path.join(root, STATE);
  fs.writeFileSync(f + '.tmp', JSON.stringify(st, null, 1));
  fs.renameSync(f + '.tmp', f);
  if (process.platform === 'win32') { try { require('node:child_process').execFile('attrib', ['+h', f], () => {}); } catch { /* ignore */ } }
}

const MARK = '.suwayomi';
/**
 * Where a title lives in Panels now. Each imported title folder holds a hidden ".suwayomi" note with
 * its Suwayomi name, so a title Dicky moved to another Kategori or renamed keeps getting its new
 * chapters. Without a note, a folder with the same name is used.
 */
function existingTitle(panelsRoot, title) {
  const want = title.toLowerCase();
  let byName = null;
  for (const k of dirs(panelsRoot)) for (const j of dirs(path.join(panelsRoot, k))) {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(panelsRoot, k, j, MARK), 'utf8'));
      if (String(m.title || '').toLowerCase() === want) return { kategori: k, judul: j };
    } catch { /* no note */ }
    if (!byName && j.toLowerCase() === safeName(title, '').toLowerCase()) byName = { kategori: k, judul: j };
  }
  return byName;
}
function markTitle(titleDir, source, title) {
  const f = path.join(titleDir, MARK);
  if (fs.existsSync(f)) return;
  try {
    fs.writeFileSync(f, JSON.stringify({ title, source }, null, 1));
    if (process.platform === 'win32') require('node:child_process').execFile('attrib', ['+h', f], () => {});
  } catch { /* ignore */ }
}

/**
 * Find chapters that are downloaded but not imported yet.
 * Returns [{ key, source, title, chapter, src, cbz, newest }]
 */
function findChapters(downloads) {
  const base = mangasDir(downloads);
  const out = [];
  if (!base || !fs.existsSync(base)) return out;
  for (const source of dirs(base)) {
    for (const title of dirs(path.join(base, source))) {
      const tdir = path.join(base, source, title);
      for (const ch of dirs(tdir)) {
        if (/_tmp$/i.test(ch)) continue; // Suwayomi's in-progress folder
        out.push({ key: `${source}/${title}/${ch}`, source, title, chapter: ch, src: path.join(tdir, ch), cbz: false });
      }
      for (const f of files(tdir)) if (/\.cbz$/i.test(f)) out.push({ key: `${source}/${title}/${f}`, source, title, chapter: f, src: path.join(tdir, f), cbz: true });
    }
  }
  return out;
}

/**
 * Copy every new chapter into Panels\<Kategori>\<Judul>\<Chapter>\Asli.
 * opts: { root, downloads, kategori (default for unknown titles), limit (chapters per call), now }
 * Returns { imported: [{ kategori, judul, chapter, pages, dir }], skipped, waiting, errors, more }
 */
function importNew(opts) {
  const root = opts.root;
  const panelsRoot = path.join(root, 'Panels');
  const fallback = safeName(opts.kategori || 'Manhwa', 'Manhwa');
  const now = opts.now || Date.now();
  const st = readState(root);
  st.imported = st.imported || {};
  const res = { imported: [], skipped: 0, waiting: 0, errors: [] };
  const marked = new Set();
  for (const c of findChapters(opts.downloads)) {
    if (st.imported[c.key]) {
      // titles imported before the ".suwayomi" note existed get one, so later moves/renames are followed
      if (!marked.has(c.title)) {
        marked.add(c.title);
        const t = existingTitle(panelsRoot, c.title);
        if (t) markTitle(path.join(panelsRoot, t.kategori, t.judul), c.source, c.title);
      }
      res.skipped++; continue;
    }
    if (opts.limit && res.imported.length >= opts.limit) { res.more = true; break; }
    try {
      // pages + ComicInfo, and wait until Suwayomi has finished writing them
      let pages, infoText = '';
      if (c.cbz) {
        if (now - fs.statSync(c.src).mtimeMs < SETTLE_MS) { res.waiting++; continue; }
        const all = readZipImages(c.src);
        pages = all.map((x) => ({ name: x.name, data: x.data }));
      } else {
        const names = files(c.src);
        const imgs = names.filter((f) => IMG.test(f));
        if (!imgs.length) { res.waiting++; continue; }
        const newest = Math.max(fs.statSync(c.src).mtimeMs, ...names.map((f) => fs.statSync(path.join(c.src, f)).mtimeMs));
        if (now - newest < SETTLE_MS) { res.waiting++; continue; }
        pages = imgs.map((f) => ({ name: f, file: path.join(c.src, f) }));
        const ci = names.find((f) => f.toLowerCase() === 'comicinfo.xml');
        if (ci) infoText = fs.readFileSync(path.join(c.src, ci), 'utf8');
      }
      if (!pages.length) { res.waiting++; continue; }
      const info = comicInfo(infoText);
      const judulRaw = safeName(c.title, 'Tanpa Judul');
      const known = existingTitle(panelsRoot, c.title);
      const kategori = known ? known.kategori : safeName(guessKategori(info, fallback), fallback);
      const judul = known ? known.judul : judulRaw;
      const chapter = safeName(chapterName(c.chapter), 'Chapter');
      const chDir = path.join(panelsRoot, kategori, judul, chapter);
      const asli = path.join(chDir, ASLI);
      // a chapter Dicky already filled by hand is left alone
      if (files(asli).some((f) => IMG.test(f))) {
        st.imported[c.key] = { at: now, dir: path.relative(root, chDir), existed: true };
        res.skipped++;
        continue;
      }
      fs.mkdirSync(asli, { recursive: true });
      const width = Math.max(2, String(pages.length).length);
      pages.forEach((p, i) => {
        const ext = (path.extname(p.name).slice(1) || 'png').toLowerCase().replace('jpeg', 'jpg');
        const dst = path.join(asli, `page-${String(i + 1).padStart(width, '0')}.${ext}`);
        if (p.file) fs.copyFileSync(p.file, dst); else fs.writeFileSync(dst, p.data);
      });
      markTitle(path.dirname(chDir), c.source, c.title);
      st.imported[c.key] = { at: now, dir: path.relative(root, chDir), pages: pages.length };
      res.imported.push({ kategori, judul, chapter, pages: pages.length, dir: chDir });
    } catch (e) {
      res.errors.push(`${c.key}: ${e.message}`);
    }
  }
  if (res.imported.length || Object.keys(st.imported).length) writeState(root, st);
  return res;
}

/** Mark everything that is downloaded right now as imported, without copying (for "only new downloads"). */
function markAllSeen(root, downloads) {
  const st = readState(root);
  st.imported = st.imported || {};
  let n = 0;
  for (const c of findChapters(downloads)) if (!st.imported[c.key]) { st.imported[c.key] = { at: Date.now(), ignored: true }; n++; }
  writeState(root, st);
  return n;
}

function pendingCount(root, downloads) {
  const st = readState(root);
  return findChapters(downloads).filter((c) => !(st.imported || {})[c.key]).length;
}

module.exports = { importNew, findChapters, guessDownloadsDir, resolveDownloadsDir, suwayomiDataRoots, downloadsFromConf, existingTitle, mangasDir, markAllSeen, pendingCount, chapterName, guessKategori, comicInfo, readZipImages };

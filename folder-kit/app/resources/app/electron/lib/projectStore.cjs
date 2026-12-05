// Saves the PanelFlow project as ordinary folders, so a chapter can be shared
// by sending its folder:
//
//   <dataDir>/Panels/<Kategori>/<Judul>/<Chapter>/001.png, 002.png ...  cut panels, in order
//   <dataDir>/Text/<Kategori>/<Judul>/<Chapter>/001.txt ...            narration per panel
//                                              /_naskah.txt            whole chapter narration
//                                              /_metadata.txt          title hook, caption, hashtags
//   <dataDir>/Audio/<Kategori>/<Judul>/<Chapter>/001.wav ...           narration audio (see audioStore)
//   <dataDir>/Pages/<Kategori>/<Judul>/<Chapter>/page-001.png ...      original comic pages
//   <dataDir>/project/project.json                                      index (names, order, settings)
//   <dataDir>/project/assets/                                           other media (covers, music)
//
// The folders are the source of truth: if a .txt or panel image is edited by
// hand, the app picks the change up next time it starts.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { codexToText, parseCodexText } = require('./codexText.cjs');
const { parseDataUrl } = require('./cutDataset.cjs');

const ASSET_PREFIX = 'asset:';
const FILE_PREFIX = 'file:';
const TREES = ['Panels', 'Text', 'Audio', 'Pages'];
const MANAGED_FILE = /^(\d{3}\.(png|jpe?g|webp|txt|wav)|page-\d{3}\.(png|jpe?g|webp)|_naskah\.txt|_metadata\.txt|_codex\.txt|\.audio-cache\.json)$/i;
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', wav: 'audio/wav', xwav: 'audio/wav', mp3: 'audio/mpeg', mpeg: 'audio/mpeg', ogg: 'audio/ogg', mp4: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', webm: 'audio/webm', bin: 'application/octet-stream' };

// in-memory hash of what we last wrote, to skip rewriting unchanged files
const written = new Map();

function writeAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

function writeIfChanged(abs, buf) {
  const hash = crypto.createHash('sha1').update(buf).digest('hex');
  if (written.get(abs) === hash && fs.existsSync(abs)) return;
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  writeAtomic(abs, buf);
  written.set(abs, hash);
}

/** Folder-safe name on Windows: no <>:"/\|?*, no trailing dots/spaces, no reserved names. */
function safeName(name, fallback) {
  let s = String(name || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/g, '').trim();
  if (!s) s = fallback;
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s)) s = `_${s}`;
  return s.slice(0, 120);
}

/** Relative folder (Kategori/Judul/Chapter) for every chapter, unique per chapter. */
function chapterDirs(project) {
  const used = new Set();
  const out = new Map();
  for (const ch of project.chapters || []) {
    const title = (project.titles || []).find((t) => t.id === ch.titleId);
    const cat = title && (project.categories || []).find((c) => c.id === title.categoryId);
    const base = path.join(safeName(cat?.name, 'Tanpa Kategori'), safeName(title?.name, 'Tanpa Judul'), safeName(ch.name, 'Chapter'));
    let rel = base, n = 2;
    while (used.has(rel.toLowerCase())) rel = `${base} (${n++})`;
    used.add(rel.toLowerCase());
    out.set(ch.id, rel);
  }
  return out;
}

const pad3 = (i) => String(i + 1).padStart(3, '0');
const toPosix = (p) => p.split(path.sep).join('/');

function externalize(value, assetsDir, used) {
  if (typeof value === 'string') {
    if (!value.startsWith('data:')) return value;
    const parsed = parseDataUrl(value);
    if (!parsed) return value;
    const hash = crypto.createHash('sha1').update(parsed.buf).digest('hex');
    const ext = parsed.ext === 'bin' ? (parsed.mime.split('/')[1] || 'bin').replace(/[^a-z0-9]/gi, '') : parsed.ext;
    const name = `${hash}.${ext}`;
    const abs = path.join(assetsDir, name);
    if (!fs.existsSync(abs)) { fs.mkdirSync(assetsDir, { recursive: true }); fs.writeFileSync(abs, parsed.buf); }
    used.add(name);
    return ASSET_PREFIX + name;
  }
  if (Array.isArray(value)) return value.map((v) => externalize(v, assetsDir, used));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = externalize(v, assetsDir, used);
    return out;
  }
  return value;
}

function fileToDataUrl(abs) {
  const ext = path.extname(abs).slice(1).toLowerCase();
  return `data:${MIME[ext] || MIME.bin};base64,${fs.readFileSync(abs).toString('base64')}`;
}

function internalize(value, dirs, cache) {
  if (typeof value === 'string') {
    let abs = null;
    if (value.startsWith(ASSET_PREFIX)) abs = path.join(dirs.assetsDir, path.basename(value.slice(ASSET_PREFIX.length)));
    else if (value.startsWith(FILE_PREFIX)) {
      abs = path.resolve(dirs.dataDir, value.slice(FILE_PREFIX.length));
      if (!abs.startsWith(path.resolve(dirs.dataDir) + path.sep)) return value;
    }
    if (!abs) return value;
    if (cache.has(abs)) return cache.get(abs);
    if (!fs.existsSync(abs)) return value;
    const url = fileToDataUrl(abs);
    cache.set(abs, url);
    return url;
  }
  if (Array.isArray(value)) return value.map((v) => internalize(v, dirs, cache));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = internalize(v, dirs, cache);
    return out;
  }
  return value;
}

/** Remove our own files from a chapter folder that is no longer used (never other files). */
function cleanDir(absDir, keep = new Set()) {
  if (!fs.existsSync(absDir)) return;
  for (const f of fs.readdirSync(absDir)) {
    if (MANAGED_FILE.test(f) && !keep.has(f)) fs.rmSync(path.join(absDir, f), { force: true });
  }
  // remove empty folders up the tree (Chapter, Judul, Kategori), stop at the first non-empty
  let d = absDir;
  for (let i = 0; i < 3; i++) {
    try { if (fs.readdirSync(d).length) break; fs.rmdirSync(d); } catch { break; }
    d = path.dirname(d);
  }
}

function saveProject(dataDir, project) {
  const projectDir = path.join(dataDir, 'project');
  const assetsDir = path.join(projectDir, 'assets');
  fs.mkdirSync(projectDir, { recursive: true });
  const indexFile = path.join(projectDir, 'project.json');
  let previousDirs = [];
  const previousById = new Map();
  try {
    const prev = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
    previousDirs = prev._chapterDirs || [];
    for (const c of prev.chapters || []) if (c._dir) previousById.set(c.id, c._dir);
  } catch {}

  const dirs = chapterDirs(project);
  // renamed chapter / title / category: move its folders (incl. audio and any files Dicky added)
  for (const [id, rel] of dirs) {
    const old = previousById.get(id);
    if (!old || old.toLowerCase() === toPosix(rel).toLowerCase()) continue;
    for (const t of TREES) {
      const from = path.join(dataDir, t, ...old.split('/')), to = path.join(dataDir, t, rel);
      if (fs.existsSync(from) && !fs.existsSync(to)) {
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.renameSync(from, to);
        cleanDir(path.dirname(from)); // remove now-empty Judul/Kategori folders
      }
    }
  }
  const chapters = (project.chapters || []).map((ch) => {
    const rel = dirs.get(ch.id);
    const keep = Object.fromEntries(TREES.map((t) => [t, new Set()]));

    // original pages
    const pageRefs = new Map();
    const pages = (ch.pages || []).map((url, i) => {
      const parsed = parseDataUrl(url);
      if (!parsed) return url;
      const name = `page-${pad3(i)}.${parsed.ext === 'bin' ? 'png' : parsed.ext}`;
      writeIfChanged(path.join(dataDir, 'Pages', rel, name), parsed.buf);
      keep.Pages.add(name);
      const ref = FILE_PREFIX + toPosix(path.join('Pages', rel, name));
      pageRefs.set(url, ref);
      return ref;
    });

    // cut panels + their narration text, numbered in reading order
    const ordered = [...(ch.panels || [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const panels = ordered.map((p, i) => {
      const out = { ...p };
      const parsed = parseDataUrl(p.imageUrl);
      if (parsed) {
        const name = `${pad3(i)}.${parsed.ext === 'bin' ? 'png' : parsed.ext}`;
        writeIfChanged(path.join(dataDir, 'Panels', rel, name), parsed.buf);
        keep.Panels.add(name);
        out.imageUrl = FILE_PREFIX + toPosix(path.join('Panels', rel, name));
      }
      if (p.fullPageUrl && pageRefs.has(p.fullPageUrl)) out.fullPageUrl = pageRefs.get(p.fullPageUrl);
      const txt = `${pad3(i)}.txt`;
      if (p.script && p.script.trim()) {
        writeIfChanged(path.join(dataDir, 'Text', rel, txt), Buffer.from(p.script, 'utf8'));
        keep.Text.add(txt);
      }
      out._textFile = toPosix(path.join('Text', rel, txt));
      return out;
    });

    const scripts = ordered.map((p, i) => (p.script?.trim() ? `[${pad3(i)}] ${p.script.trim()}` : '')).filter(Boolean);
    if (scripts.length) { writeIfChanged(path.join(dataDir, 'Text', rel, '_naskah.txt'), Buffer.from(scripts.join('\n\n') + '\n', 'utf8')); keep.Text.add('_naskah.txt'); }
    if (ch.socialMetadata) {
      const m = ch.socialMetadata;
      writeIfChanged(path.join(dataDir, 'Text', rel, '_metadata.txt'), Buffer.from(`Judul: ${m.titleHook}\n\nDeskripsi:\n${m.description}\n\nHashtag: ${m.hashtags}\n`, 'utf8'));
      keep.Text.add('_metadata.txt');
    }

    // drop our stale numbered files in this chapter (e.g. a deleted panel); Audio is handled by audioStore
    for (const t of ['Panels', 'Text', 'Pages']) {
      const abs = path.join(dataDir, t, rel);
      if (fs.existsSync(abs)) for (const f of fs.readdirSync(abs)) if (MANAGED_FILE.test(f) && !keep[t].has(f)) fs.rmSync(path.join(abs, f), { force: true });
    }
    return { ...ch, pages, panels, _dir: toPosix(rel) };
  });

  // chapters that were renamed or deleted: clear their old folders
  const current = new Set([...dirs.values()].map((r) => toPosix(r).toLowerCase()));
  for (const old of previousDirs) {
    if (current.has(old.toLowerCase())) continue;
    for (const t of TREES) cleanDir(path.join(dataDir, t, ...old.split('/')));
  }

  // story memory per title: Text/<Kategori>/<Judul>/_codex.txt
  for (const t of project.titles || []) {
    if (!t.codex) continue;
    const ch = (project.chapters || []).find((c) => c.titleId === t.id);
    const rel = ch && dirs.get(ch.id);
    if (!rel) continue;
    writeIfChanged(path.join(dataDir, 'Text', path.dirname(rel), '_codex.txt'), Buffer.from(codexToText(t.codex, t.name), 'utf8'));
  }

  const used = new Set();
  const rest = externalize({ ...project, chapters: undefined }, assetsDir, used);
  const index = { ...rest, chapters, _chapterDirs: [...dirs.values()].map(toPosix), _layout: 2 };
  writeAtomic(indexFile, JSON.stringify(index, null, 2));
  if (fs.existsSync(assetsDir)) {
    for (const f of fs.readdirSync(assetsDir)) if (!used.has(f) && !f.endsWith('.tmp')) fs.rmSync(path.join(assetsDir, f), { force: true });
  }
  return { chapters: chapters.length, assets: used.size };
}

function loadProject(dataDir) {
  const projectDir = path.join(dataDir, 'project');
  const file = path.join(projectDir, 'project.json');
  if (!fs.existsSync(file)) return null;
  const serial = JSON.parse(fs.readFileSync(file, 'utf8'));
  const project = internalize(serial, { dataDir, assetsDir: path.join(projectDir, 'assets') }, new Map());
  // narration text edited by hand in the Text folder wins
  for (const ch of project.chapters || []) {
    for (const p of ch.panels || []) {
      if (p._textFile) {
        const abs = path.resolve(dataDir, p._textFile);
        if (abs.startsWith(path.resolve(dataDir) + path.sep) && fs.existsSync(abs)) p.script = fs.readFileSync(abs, 'utf8').replace(/\s+$/, '');
      }
      delete p._textFile;
    }
    delete ch._dir;
  }
  // story codex edited by hand wins
  const dirs = chapterDirs(project);
  for (const t of project.titles || []) {
    const ch = (project.chapters || []).find((c) => c.titleId === t.id);
    const rel = ch && dirs.get(ch.id);
    const f = rel && path.join(dataDir, 'Text', path.dirname(rel), '_codex.txt');
    if (f && fs.existsSync(f)) {
      try { t.codex = { ...(t.codex || {}), ...parseCodexText(fs.readFileSync(f, 'utf8')) }; } catch {}
    }
  }
  delete project._chapterDirs;
  delete project._layout;
  return project;
}

/** Folder of a chapter in one of the trees (for "open folder" and audio). */
function chapterFolder(dataDir, project, chapterId, tree) {
  const rel = chapterDirs(project).get(chapterId);
  return rel ? path.join(dataDir, tree, rel) : null;
}

module.exports = { saveProject, loadProject, chapterFolder, chapterDirs, safeName };

// Finds "already cut" comics on disk so PanelFlow can learn from them.
//
// A learnable chapter = a folder of cut panels + the original pages they came
// from. The renderer locates every panel on its page (template matching) to
// recover the boxes Dicky drew, then records them like a cut made in the app.
//
// Layouts recognised (names are case-insensitive):
//   1. PanelFlow's own tree:  Panels/<Kat>/<Judul>/<Chapter>/*.png
//                             Pages/<Kat>/<Judul>/<Chapter>/*.png
//   2. One chapter folder with two sub-folders, e.g.
//        Chapter 1/panel/  (or panels, potongan, cut, cuts, crop, hasil)
//        Chapter 1/halaman/ (or pages, page, raw, asli, original, ori)
//   3. One folder holding both, pages named page-*, halaman-*, hal-*, raw-*.
// Pure Node so it can be tested without Electron.
const fs = require('node:fs');
const path = require('node:path');

const IMG = /\.(png|jpe?g|webp)$/i;
const PANEL_DIR = /^(panels?|potongan|cuts?|crops?|hasil|hasil[ _-]?potong(an)?)$/i;
const PAGE_DIR = /^(pages?|halaman|raw|asli|original|ori|source|sumber)$/i;
const PAGE_FILE = /^(page|halaman|hal|raw)[ _-]?/i;
const MAX_DEPTH = 7;
const SKIP_DIR = /^(cut-dataset|project|node_modules|videos|audio|text)$/i;

const natural = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

function images(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isFile() && IMG.test(d.name) && !d.name.startsWith('.'))
      .map((d) => d.name)
      .sort(natural);
  } catch { return []; }
}

function subdirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.') && !d.name.startsWith('_') && !SKIP_DIR.test(d.name))
      .map((d) => d.name)
      .sort(natural);
  } catch { return []; }
}

/** Replace the first path segment called Panels with Pages (case-insensitive). */
function pagesTwin(dir) {
  const parts = path.resolve(dir).split(path.sep);
  for (let i = parts.length - 1; i >= 0; i--) {
    if (/^panels$/i.test(parts[i])) {
      for (const name of ['Pages', 'pages', 'Halaman', 'halaman']) {
        const twin = [...parts.slice(0, i), name, ...parts.slice(i + 1)].join(path.sep) || path.sep;
        if (images(twin).length) return twin;
      }
    }
  }
  return null;
}

/** Category / title / chapter labels from the path, PanelFlow-style when possible. */
function labels(chapterDir, root) {
  const parts = path.relative(root, chapterDir).split(path.sep).filter(Boolean);
  const abs = path.resolve(chapterDir).split(path.sep);
  const at = abs.findIndex((p) => /^(panels|pages)$/i.test(p));
  const tail = at >= 0 && abs.length - at - 1 >= 3 ? abs.slice(at + 1) : parts.length ? parts : [path.basename(chapterDir)];
  const t = tail.slice(-3);
  return t.length === 3
    ? { category: t[0], titleName: t[1], chapterName: t[2] }
    : t.length === 2 ? { category: undefined, titleName: t[0], chapterName: t[1] } : { category: undefined, titleName: undefined, chapterName: t[0] };
}

/**
 * Walk `root` and return every learnable chapter, plus the folders of panels
 * that have no pages (those can't teach where Dicky cuts, only how many).
 */
function scanFolders(root) {
  root = path.resolve(root);
  const chapters = [];
  const orphans = [];
  const seen = new Set();

  const add = (chapterDir, panelDir, pageDir, panelFiles, pageFiles) => {
    const key = panelDir + '|' + pageDir;
    if (seen.has(key)) return;
    seen.add(key);
    chapters.push({
      dir: chapterDir,
      ...labels(chapterDir, root),
      panels: panelFiles.map((f) => path.join(panelDir, f)),
      pages: pageFiles.map((f) => path.join(pageDir, f)),
    });
  };

  const walk = (dir, depth) => {
    if (depth > MAX_DEPTH) return;
    const subs = subdirs(dir);
    const panelSub = subs.find((s) => PANEL_DIR.test(s));
    const pageSub = subs.find((s) => PAGE_DIR.test(s));
    if (panelSub && pageSub) {
      const pd = path.join(dir, panelSub), gd = path.join(dir, pageSub);
      const p = images(pd), g = images(gd);
      if (p.length && g.length) { add(dir, pd, gd, p, g); return; }
    }
    const imgs = images(dir);
    if (imgs.length) {
      // PanelFlow layout (or any Panels/... tree with a Pages/... twin)
      const twin = pagesTwin(dir);
      if (twin && path.resolve(twin) !== path.resolve(dir)) {
        add(dir, dir, twin, imgs.filter((f) => !PAGE_FILE.test(f)), images(twin));
      } else if (!/^(pages|halaman)$/i.test(path.basename(dir)) && !path.resolve(dir).split(path.sep).some((p) => /^(pages|halaman)$/i.test(p))) {
        const pageFiles = imgs.filter((f) => PAGE_FILE.test(f));
        const panelFiles = imgs.filter((f) => !PAGE_FILE.test(f));
        if (pageFiles.length && panelFiles.length) add(dir, dir, dir, panelFiles, pageFiles);
        else if (!PAGE_DIR.test(path.basename(dir))) orphans.push({ dir, panels: imgs.length });
      }
    }
    for (const s of subs) walk(path.join(dir, s), depth + 1);
  };
  walk(root, 0);
  // a panel folder inside a matched chapter is not an orphan
  const matched = new Set(chapters.flatMap((c) => [c.dir, path.dirname(c.panels[0] || c.dir)]));
  return {
    root,
    chapters: chapters.filter((c) => c.panels.length && c.pages.length),
    orphans: orphans.filter((o) => !matched.has(o.dir)),
  };
}

module.exports = { scanFolders, pagesTwin, labels };

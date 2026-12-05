// Keeps Teks\ and Audio\ and the voice per title in step with Panels\ when Dicky moves or
// renames folders in Windows Explorer (outside the app).
//
// Panels\<Kategori>\<Judul>\<Chapter> is the source of truth. A title folder in Teks or Audio
// whose Kategori\Judul no longer exists in Panels, while exactly one Panels title with the same
// Judul name exists in another Kategori, is moved there. Nothing is overwritten or deleted:
// when the target already exists, the files stay where they are.
const fs = require('node:fs');
const path = require('node:path');

const dirs = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name); } catch { return []; } };
const lc = (s) => s.toLowerCase();

/** Judul name (lowercase) -> list of Kategori that hold it in Panels. */
function panelTitles(root) {
  const base = path.join(root, 'Panels');
  const map = new Map();
  for (const k of dirs(base)) for (const j of dirs(path.join(base, k))) {
    const key = lc(j);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push({ kategori: k, judul: j });
  }
  return map;
}

function removeIfEmpty(d) { try { if (!fs.readdirSync(d).length) fs.rmdirSync(d); } catch { /* ignore */ } }

function followMoves(root) {
  const moved = [];
  const titles = panelTitles(root);
  const inPanels = (k, j) => fs.existsSync(path.join(root, 'Panels', k, j));
  const renames = new Map(); // "Kat/Judul" old -> new
  for (const tree of ['Teks', 'Audio']) {
    const base = path.join(root, tree);
    for (const k of dirs(base)) {
      for (const j of dirs(path.join(base, k))) {
        if (inPanels(k, j)) continue;
        const cands = titles.get(lc(j)) || [];
        if (cands.length !== 1) continue; // unknown or ambiguous: leave it
        const to = cands[0];
        const from = path.join(base, k, j), dst = path.join(base, to.kategori, to.judul);
        if (fs.existsSync(dst)) continue;
        try {
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          fs.renameSync(from, dst);
          moved.push(`${tree}/${k}/${j} -> ${to.kategori}/${to.judul}`);
          renames.set(`${k}/${j}`, `${to.kategori}/${to.judul}`);
          removeIfEmpty(path.join(base, k));
        } catch { /* in use: try again next time */ }
      }
    }
  }
  // voice per title (tools\suara-judul.json, keyed "Kategori/Judul")
  const vf = path.join(root, 'tools', 'suara-judul.json');
  try {
    const all = JSON.parse(fs.readFileSync(vf, 'utf8'));
    let changed = false;
    for (const key of Object.keys(all)) {
      const [k, ...rest] = key.split('/');
      const j = rest.join('/');
      if (!j || inPanels(k, j)) continue;
      const next = renames.get(key) || ((titles.get(lc(j)) || []).length === 1 ? `${titles.get(lc(j))[0].kategori}/${titles.get(lc(j))[0].judul}` : null);
      if (next && !(next in all)) { all[next] = all[key]; delete all[key]; changed = true; moved.push(`suara ${key} -> ${next}`); }
    }
    if (changed) fs.writeFileSync(vf, JSON.stringify(all, null, 2));
  } catch { /* no voices yet */ }
  return moved;
}

module.exports = { followMoves };

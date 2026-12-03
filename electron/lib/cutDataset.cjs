// Records every panel cut Dicky makes so PanelFlow can learn his cutting style.
//
// Layout of the dataset folder (default: Documents/PanelFlow/cut-dataset):
//   pages/<sha1>.<ext>     page images, de-duplicated by content hash
//   cuts.jsonl             one JSON record per (page, save) - append only
//   style-profile.json     the learned style (written by the trainer)
//
// Pure Node so the scripts in scripts/cut-style can reuse it.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const SCHEMA_VERSION = 1;

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function parseDataUrl(dataUrl) {
  const m = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(dataUrl || '');
  if (!m) return null;
  const mime = m[1];
  const buf = m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]));
  const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[mime] || 'bin';
  return { mime, buf, ext };
}

function savePageImage(datasetDir, dataUrl) {
  const parsed = parseDataUrl(dataUrl);
  if (!parsed) throw new Error('Page image must be a data: URL');
  const hash = crypto.createHash('sha1').update(parsed.buf).digest('hex');
  const file = `pages/${hash}.${parsed.ext}`;
  const abs = path.join(datasetDir, file);
  if (!fs.existsSync(abs)) {
    ensureDir(path.dirname(abs));
    fs.writeFileSync(abs, parsed.buf);
  }
  return { hash, file };
}

/**
 * Append one record per page.
 * record.pageDataUrl is replaced by pageHash/pageFile before it is written.
 */
function sameBoxes(a = [], b = []) {
  if (a.length !== b.length) return false;
  const sa = [...a].sort((p, q) => p.order - q.order), sb = [...b].sort((p, q) => p.order - q.order);
  return sa.every((p, i) => {
    const q = sb[i];
    const ix = Math.max(0, Math.min(p.x + p.w, q.x + q.w) - Math.max(p.x, q.x));
    const iy = Math.max(0, Math.min(p.y + p.h, q.y + q.h) - Math.max(p.y, q.y));
    const inter = ix * iy, uni = p.w * p.h + q.w * q.h - inter;
    return uni > 0 && inter / uni > 0.9;
  });
}

/**
 * opts.skipSame: skip a record when the newest record for the same page already
 * has (almost) the same boxes - re-importing a folder adds nothing twice.
 * Returns the number of records written.
 */
function appendCutRecords(datasetDir, records, opts = {}) {
  ensureDir(datasetDir);
  const lines = [];
  const latest = opts.skipSame ? new Map(latestPerPage(readCutRecords(datasetDir)).map((r) => [r.pageHash, r])) : null;
  for (const rec of records) {
    const { pageDataUrl, ...rest } = rec;
    const page = pageDataUrl ? savePageImage(datasetDir, pageDataUrl) : { hash: rest.pageHash, file: rest.pageFile };
    if (latest && latest.has(page.hash) && sameBoxes(latest.get(page.hash).boxes, rest.boxes)) continue;
    lines.push(JSON.stringify({
      schema: SCHEMA_VERSION,
      id: rest.id || crypto.randomUUID(),
      createdAt: rest.createdAt || new Date().toISOString(),
      ...rest,
      pageHash: page.hash,
      pageFile: page.file,
    }));
  }
  if (lines.length) fs.appendFileSync(path.join(datasetDir, 'cuts.jsonl'), lines.join('\n') + '\n');
  return lines.length;
}

function readCutRecords(datasetDir) {
  const file = path.join(datasetDir, 'cuts.jsonl');
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter(Boolean);
}

/**
 * Latest record per page wins: if Dicky re-cuts a page, the newest cut is the
 * truth. Records with zero boxes are kept (a page he chose not to use).
 */
function latestPerPage(records) {
  const byKey = new Map();
  for (const r of records) {
    const key = `${r.pageHash}`;
    const prev = byKey.get(key);
    if (!prev || prev.createdAt <= r.createdAt) byKey.set(key, r);
  }
  return [...byKey.values()];
}

function mean(xs) { return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null; }
function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
const round = (v, d = 3) => (v == null ? null : Math.round(v * 10 ** d) / 10 ** d);

/** Box geometry statistics: the descriptive half of the style profile. */
function computeStats(records) {
  const pages = latestPerPage(records);
  const groups = {};
  for (const r of pages) {
    const g = (groups[r.category || 'Unknown'] ||= { pages: 0, boxes: [], perPage: [], rtlRows: 0, ltrRows: 0, tallPages: 0 });
    g.pages++;
    if (r.pageHeight && r.pageWidth && r.pageHeight / r.pageWidth > 2.5) g.tallPages++;
    const boxes = (r.boxes || []).slice().sort((a, b) => a.order - b.order);
    g.perPage.push(boxes.length);
    for (const b of boxes) g.boxes.push({ ...b, pageW: r.pageWidth || 1, pageH: r.pageHeight || 1 });
    // reading direction inside rows: compare consecutive boxes whose tops are close
    for (let i = 1; i < boxes.length; i++) {
      const a = boxes[i - 1], b = boxes[i];
      if (Math.abs(a.y - b.y) < Math.min(a.h, b.h) * 0.4) {
        if (b.x < a.x) g.rtlRows++; else g.ltrRows++;
      }
    }
  }
  const out = {};
  for (const [cat, g] of Object.entries(groups)) {
    const w = g.boxes.map((b) => b.w), h = g.boxes.map((b) => b.h);
    out[cat] = {
      pages: g.pages,
      boxes: g.boxes.length,
      panelsPerPage: { mean: round(mean(g.perPage), 2), median: median(g.perPage) },
      widthFraction: { mean: round(mean(w)), median: round(median(w)) },
      heightFraction: { mean: round(mean(h)), median: round(median(h)) },
      fullWidthShare: round(g.boxes.filter((b) => b.w > 0.9).length / (g.boxes.length || 1)),
      aspectRatio: { median: round(median(g.boxes.map((b) => (b.w * b.pageW) / ((b.h * b.pageH) || 1))), 2) },
      readingDirection: g.rtlRows + g.ltrRows === 0 ? 'unknown' : g.rtlRows >= g.ltrRows ? 'rtl' : 'ltr',
      longStripShare: round(g.tallPages / (g.pages || 1)),
    };
  }
  return { generatedAt: new Date().toISOString(), totalRecords: records.length, uniquePages: pages.length, byCategory: out };
}

function readProfile(datasetDir) {
  const f = path.join(datasetDir, 'style-profile.json');
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null;
}

function writeProfile(datasetDir, profile) {
  ensureDir(datasetDir);
  fs.writeFileSync(path.join(datasetDir, 'style-profile.json'), JSON.stringify(profile, null, 2));
}

/**
 * Export to YOLO detection format (one class: "panel") so a real detector
 * (e.g. YOLOv8/11) can be fine-tuned on Dicky's cuts later.
 */
function exportYolo(datasetDir, outDir, { valShare = 0.15 } = {}) {
  const pages = latestPerPage(readCutRecords(datasetDir)).filter((r) => (r.boxes || []).length);
  for (const split of ['train', 'val']) {
    ensureDir(path.join(outDir, 'images', split));
    ensureDir(path.join(outDir, 'labels', split));
  }
  let n = 0;
  for (const r of pages) {
    // deterministic split by hash so re-exports are stable
    const split = parseInt(r.pageHash.slice(0, 4), 16) / 0xffff < valShare ? 'val' : 'train';
    const src = path.join(datasetDir, r.pageFile);
    if (!fs.existsSync(src)) continue;
    const base = path.basename(r.pageFile);
    fs.copyFileSync(src, path.join(outDir, 'images', split, base));
    const lines = r.boxes.map((b) => [0, b.x + b.w / 2, b.y + b.h / 2, b.w, b.h].map((v, i) => (i ? v.toFixed(6) : v)).join(' '));
    fs.writeFileSync(path.join(outDir, 'labels', split, base.replace(/\.[^.]+$/, '.txt')), lines.join('\n') + '\n');
    n++;
  }
  fs.writeFileSync(path.join(outDir, 'data.yaml'), `path: ${outDir.replace(/\\/g, '/')}\ntrain: images/train\nval: images/val\nnames:\n  0: panel\n`);
  return n;
}

module.exports = {
  SCHEMA_VERSION,
  appendCutRecords,
  readCutRecords,
  latestPerPage,
  computeStats,
  readProfile,
  writeProfile,
  exportYolo,
  parseDataUrl,
};

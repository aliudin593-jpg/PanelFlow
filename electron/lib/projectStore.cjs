// Saves the PanelFlow project to a normal folder on disk instead of the
// browser's IndexedDB. Images (data: URLs) are written once to assets/ by
// content hash and referenced as "asset:<file>" inside project.json.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { parseDataUrl } = require('./cutDataset.cjs');

const ASSET_PREFIX = 'asset:';
const MIME = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', wav: 'audio/wav', xwav: 'audio/wav', mp3: 'audio/mpeg', mpeg: 'audio/mpeg', ogg: 'audio/ogg', mp4: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', webm: 'audio/webm', bin: 'application/octet-stream' };

function writeAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

function externalize(value, assetsDir, used) {
  if (typeof value === 'string') {
    if (!value.startsWith('data:')) return value;
    const parsed = parseDataUrl(value);
    if (!parsed) return value;
    const hash = crypto.createHash('sha1').update(parsed.buf).digest('hex');
    const ext = parsed.ext === 'bin' ? (parsed.mime.split('/')[1] || 'bin').replace(/[^a-z0-9]/gi, '') : parsed.ext;
    const name = `${hash}.${ext}`;
    const abs = path.join(assetsDir, name);
    if (!fs.existsSync(abs)) fs.writeFileSync(abs, parsed.buf);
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

function internalize(value, assetsDir, cache) {
  if (typeof value === 'string') {
    if (!value.startsWith(ASSET_PREFIX)) return value;
    const name = path.basename(value.slice(ASSET_PREFIX.length));
    if (cache.has(name)) return cache.get(name);
    const abs = path.join(assetsDir, name);
    if (!fs.existsSync(abs)) return value;
    const ext = name.split('.').pop().toLowerCase();
    const url = `data:${MIME[ext] || MIME.bin};base64,${fs.readFileSync(abs).toString('base64')}`;
    cache.set(name, url);
    return url;
  }
  if (Array.isArray(value)) return value.map((v) => internalize(v, assetsDir, cache));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = internalize(v, assetsDir, cache);
    return out;
  }
  return value;
}

function saveProject(projectDir, project) {
  const assetsDir = path.join(projectDir, 'assets');
  fs.mkdirSync(assetsDir, { recursive: true });
  const used = new Set();
  const serial = externalize(project, assetsDir, used);
  writeAtomic(path.join(projectDir, 'project.json'), JSON.stringify(serial, null, 2));
  // remove assets that no longer belong to the project
  for (const f of fs.readdirSync(assetsDir)) {
    if (!used.has(f) && !f.endsWith('.tmp')) fs.rmSync(path.join(assetsDir, f), { force: true });
  }
  return { assets: used.size };
}

function loadProject(projectDir) {
  const file = path.join(projectDir, 'project.json');
  if (!fs.existsSync(file)) return null;
  const serial = JSON.parse(fs.readFileSync(file, 'utf8'));
  return internalize(serial, path.join(projectDir, 'assets'), new Map());
}

module.exports = { saveProject, loadProject };

// Narration audio per panel in Audio/<Kategori>/<Judul>/<Chapter>/NNN.wav.
// A small .audio-cache.json remembers which script+voice each file was made
// from, so unchanged panels are not sent to TTS again.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const pad3 = (i) => String(i + 1).padStart(3, '0');
const keyOf = (script, voice) => crypto.createHash('sha1').update(`${voice || ''}\n${script || ''}`).digest('hex');

function chapterAudioDir(dataDir, chapterId) {
  try {
    const index = JSON.parse(fs.readFileSync(path.join(dataDir, 'project', 'project.json'), 'utf8'));
    const ch = (index.chapters || []).find((c) => c.id === chapterId);
    return ch?._dir ? path.join(dataDir, 'Audio', ...ch._dir.split('/')) : null;
  } catch { return null; }
}

function readCache(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, '.audio-cache.json'), 'utf8')); } catch { return {}; }
}

function getAudio(dataDir, { chapterId, index, script, voice }) {
  const dir = chapterAudioDir(dataDir, chapterId);
  if (!dir) return null;
  const name = `${pad3(index)}.wav`;
  const abs = path.join(dir, name);
  if (!fs.existsSync(abs) || readCache(dir)[name] !== keyOf(script, voice)) return null;
  const b = fs.readFileSync(abs);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
}

function putAudio(dataDir, { chapterId, index, script, voice, data }) {
  const dir = chapterAudioDir(dataDir, chapterId);
  if (!dir) return false;
  fs.mkdirSync(dir, { recursive: true });
  const name = `${pad3(index)}.wav`;
  fs.writeFileSync(path.join(dir, name), Buffer.from(data));
  const cache = readCache(dir);
  cache[name] = keyOf(script, voice);
  fs.writeFileSync(path.join(dir, '.audio-cache.json'), JSON.stringify(cache, null, 2));
  return true;
}

/** Delete NNN.wav files for panels that no longer exist (index >= count). */
function pruneAudio(dataDir, { chapterId, count }) {
  const dir = chapterAudioDir(dataDir, chapterId);
  if (!dir || !fs.existsSync(dir)) return;
  const cache = readCache(dir);
  for (const f of fs.readdirSync(dir)) {
    const m = /^(\d{3})\.wav$/.exec(f);
    if (m && Number(m[1]) > count) { fs.rmSync(path.join(dir, f), { force: true }); delete cache[f]; }
  }
  fs.writeFileSync(path.join(dir, '.audio-cache.json'), JSON.stringify(cache, null, 2));
}

module.exports = { getAudio, putAudio, pruneAudio, chapterAudioDir };

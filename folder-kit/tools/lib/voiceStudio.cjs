// Drives the VoiceStudio desktop app (local engine, default http://127.0.0.1:3900)
// through its OpenAI-compatible audio API. Starts VoiceStudio if it is not running.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const originOf = (u) => { try { return new URL(u).origin; } catch { return 'http://127.0.0.1:3900'; } };

async function isUp(baseUrl) {
  const origin = originOf(baseUrl);
  for (const p of ['/health', '/v1/health', '/']) {
    try {
      const r = await fetch(origin + p, { signal: AbortSignal.timeout(2000) });
      if (r.status < 500) return true;
    } catch {}
  }
  return false;
}

/** Make sure VoiceStudio's engine answers; launch the app if needed (up to ~90 s). */
let failedAt = 0; // one slow start per run: later chapters fail fast instead of waiting again
async function ensureRunning({ baseUrl, exePath }) {
  if (await isUp(baseUrl)) return { started: false };
  if (Date.now() - failedAt < 5 * 60 * 1000) throw new Error('VoiceStudio belum siap. Buka VoiceStudio, tunggu sampai engine-nya siap, lalu buat videonya lagi.');
  if (!exePath || !fs.existsSync(exePath)) throw new Error(`VoiceStudio tidak berjalan dan aplikasinya tidak ditemukan di "${exePath}". Buka VoiceStudio dulu, atau perbaiki "voiceStudio.exePath" di tools\\config.json.`);
  spawn(exePath, [], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
  console.log('Membuka VoiceStudio, menunggu engine siap (maks. 3 menit)...');
  for (let i = 0; i < 90; i++) {
    await sleep(2000);
    if (await isUp(baseUrl)) return { started: true };
  }
  failedAt = Date.now();
  throw new Error('VoiceStudio sudah dibuka tapi engine-nya belum siap setelah 3 menit. Buka VoiceStudio, tunggu sampai engine-nya siap, lalu buat videonya lagi.');
}

/** Read VoiceStudio's OpenAPI document and pick out speech/voice endpoints. */
async function discover({ baseUrl, exePath }) {
  await ensureRunning({ baseUrl, exePath });
  const origin = originOf(baseUrl);
  for (const p of ['/openapi.json', '/v1/openapi.json', '/api/openapi.json', '/docs/openapi.json', '/openapi']) {
    try {
      const r = await fetch(origin + p, { signal: AbortSignal.timeout(5000) });
      if (!r.ok) continue;
      const spec = await r.json();
      const paths = Object.keys(spec.paths || {});
      return {
        specUrl: origin + p,
        speech: paths.filter((x) => /audio\/speech|speech|tts|synthes/i.test(x)),
        voices: paths.filter((x) => /voice/i.test(x)).slice(0, 20),
        models: paths.filter((x) => /model/i.test(x)).slice(0, 10),
      };
    } catch {}
  }
  return { specUrl: null, speech: [], voices: [], models: [] };
}

async function listVoices({ baseUrl, exePath }) {
  await ensureRunning({ baseUrl, exePath });
  const base = baseUrl.replace(/\/+$/, '');
  for (const url of [`${base}/audio/voices`, `${base}/voices`, `${originOf(base)}/v1/audio/voices`, `${originOf(base)}/voices`]) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (!r.ok) continue;
      const data = await r.json();
      const arr = Array.isArray(data) ? data : data.voices || data.data || [];
      const voices = arr.map((v) => (typeof v === 'string' ? { id: v, name: v } : { id: v.id || v.voice_id || v.name, name: v.name || v.id || v.voice_id })).filter((v) => v.id);
      if (voices.length) return voices;
    } catch {}
  }
  return [];
}

/** Reference clip settings from tools\config.json, or null when not configured. */
function narratorRef() {
  const f = path.join(__dirname, '..', 'config.json');
  const v = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')).voiceStudio || {} : {};
  if (!v.refAudio) return null;
  // never fall back to a random voice: a missing reference is an error
  for (const p of [v.refAudio, v.refText]) if (!p || !fs.existsSync(p)) throw new Error(`Sampel suara narator tidak ditemukan: "${p}". Periksa voiceStudio.refAudio / refText di tools\\config.json.`);
  return { audio: v.refAudio, text: fs.readFileSync(v.refText, 'utf8').replace(/^\uFEFF/, '').trim(), classTemperature: v.classTemperature };
}

async function speakFromRef(origin, own, { text, speed, language, seed, num_step, guidance_scale }) {
  const fd = new FormData();
  fd.append('text', text);
  fd.append('ref_audio', new Blob([fs.readFileSync(own.audio)], { type: 'audio/wav' }), 'ref.wav');
  fd.append('ref_text', own.text);
  const extra = { language, speed, seed, num_step, guidance_scale, class_temperature: own.classTemperature };
  for (const [k, val] of Object.entries(extra)) if (val !== undefined && val !== null && val !== '') fd.append(k, String(val));
  const r = await fetch(`${origin}/generate`, { method: 'POST', body: fd, signal: AbortSignal.timeout(600000) });
  if (!r.ok) throw new Error(`VoiceStudio gagal membuat suara: ${r.status} ${(await r.text()).slice(0, 300)}`);
  const buf = Buffer.from(await r.arrayBuffer());
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

/** Text -> audio bytes (WAV when the engine supports it). */
async function speak({ baseUrl, exePath, model, voice, text, speed, apiKey, language, seed, num_step, guidance_scale }) {
  await ensureRunning({ baseUrl, exePath });
  // One narrator: when config.json has voiceStudio.refAudio, clone from that clip via /generate.
  // (/v1/audio/speech ignores the seed and, with a profile id, did not use the reference clip.)
  const own = narratorRef();
  if (own) return speakFromRef(originOf(baseUrl), own, { text, speed, language, seed, num_step, guidance_scale });
  const base = baseUrl.replace(/\/+$/, '');
  // language + fixed seed keep one consistent voice across all panels (VoiceStudio otherwise varies per request)
  const body = JSON.stringify({ model: model || undefined, voice: voice || undefined, input: text, response_format: 'wav', speed: speed || undefined,
    language: language || undefined, seed: seed ?? undefined, num_step: num_step ?? undefined, guidance_scale: guidance_scale ?? undefined });
  const headers = { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) };
  const urls = [`${base}/audio/speech`];
  if (!/\/v1$/.test(base)) urls.push(`${originOf(base)}/v1/audio/speech`);
  let lastErr = '';
  for (const url of urls) {
    const r = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(300000) });
    if (r.ok) {
      const buf = Buffer.from(await r.arrayBuffer());
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    }
    lastErr = `${r.status} ${(await r.text()).slice(0, 300)}`;
    if (r.status !== 404) break;
  }
  throw new Error(`VoiceStudio gagal membuat suara: ${lastErr}`);
}

module.exports = { isUp, ensureRunning, discover, listVoices, speak };

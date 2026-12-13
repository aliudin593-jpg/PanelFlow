#!/usr/bin/env node
// PanelFlow folder tools. Run from anywhere:  tools\panelflow.cmd <command> ...
//
//   status [Kategori/Judul[/Chapter]]      what is ready: panels, texts, audio
//   voices                                 list VoiceStudio voices
//   audio  <Kategori/Judul/Chapter>        make narration WAVs with VoiceStudio (cached)
//   video  <Kategori/Judul/Chapter> [...]  make one MP4 (several chapters = merged)
//   video  <Kategori/Judul> --from 1 --to 10   merge chapters by position (renders again, slow)
//   gabung <Kategori/Judul> --from 1 --to 3    join FINISHED chapter videos, no re-render (seconds)
//   lembar <Kategori/Judul/Chapter> [--balon]   contact sheets for the narration; --balon = only the page parts OUTSIDE his cuts (dialogue he left out)
//   check  [Kategori/Judul[/Chapter]]       0-token check: narration count == panel count, no missing/empty audio,
//                                            video length matches its audio (no cut-off voice / no silent gaps)
//   options: --out "name"  --no-subs  --no-cards  --no-motion  --portrait
//
// Folder layout (next to this tools folder):
//   Panels/<Kategori>/<Judul>/<Chapter>/Potongan/01.png ...  cut panels, in reading order (file name order)
//   Panels/<Kategori>/<Judul>/<Chapter>/Asli/page-01.png ... original long pages
//   (older layout still read: panels loose in <Chapter>/, pages in Halaman/<Kategori>/<Judul>/<Chapter>/)
//   Teks/<Kategori>/<Judul>/<Chapter>/01.txt ...     narration per panel (same base name as the panel)
//   Teks/<Kategori>/<Judul>/_codex.txt               story memory for the title
//   Audio/<Kategori>/<Judul>/<Chapter>/01.wav ...    narration audio
//   Video/<Kategori>/<Judul>/<Chapter>/<Judul Chapter>.mp4    finished videos
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const voiceStudio = require('./lib/voiceStudio.cjs');
const { renderVideo, concatParts } = require('./lib/videoRender.cjs');
const { composeScroll, composeFrame, composeSubtitle, composeTitleCard, findFont, composeSplit, fitsHalf, pictureArea, rowHeight, composeRow } = require('./lib/compose.cjs');

const ROOT = path.resolve(__dirname, '..');
const DIRS = { panels: 'Panels', pages: 'Halaman', text: 'Teks', audio: 'Audio', video: 'Video' };
const IMG = /\.(png|jpe?g|webp)$/i;
const natural = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

function loadConfig() {
  const f = path.join(__dirname, 'config.json');
  const c = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {};
  c.voiceStudio ||= {}; c.video ||= {};
  return c;
}

function ffmpegPath(cfg) {
  const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const local = [cfg.ffmpeg, path.join(__dirname, 'bin', exe),
    // the copy that ships with the PanelFlow cutting app
    path.join(ROOT, 'app', 'resources', 'app', 'node_modules', 'ffmpeg-static', exe)];
  for (const f of local) if (f && fs.existsSync(f)) return f;
  try { return require('ffmpeg-static'); } catch {}
  return 'ffmpeg'; // from PATH
}

const POT = 'Potongan', ASLI = 'Asli';
const relParts = (rel) => String(rel || '').split(/[\\/]+/).filter(Boolean);
const abs = (tree, rel) => {
  const ch = path.join(ROOT, DIRS.panels, ...relParts(rel));
  if (tree === 'panels') return fs.existsSync(path.join(ch, POT)) ? path.join(ch, POT) : ch;
  if (tree === 'pages' && fs.existsSync(path.join(ch, ASLI))) return path.join(ch, ASLI);
  return path.join(ROOT, DIRS[tree], ...relParts(rel));
};
const chapterRoot = (rel) => path.join(ROOT, DIRS.panels, ...relParts(rel));
const list = (dir, re) => { try { return fs.readdirSync(dir).filter((f) => re.test(f) && !f.startsWith('.')).sort(natural); } catch { return []; } };
const subdirs = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.') && !d.name.startsWith('_')).map((d) => d.name).sort(natural); } catch { return []; } };
const base = (f) => f.replace(/\.[^.]+$/, '');

/** Panels of a chapter with their narration text (if any). */
function chapterItems(rel) {
  const pdir = abs('panels', rel);
  const panels = list(pdir, IMG);
  if (!panels.length) throw new Error(`Tidak ada gambar di ${pdir}`);
  return panels.map((f) => {
    const tf = path.join(abs('text', rel), base(f) + '.txt');
    const text = fs.existsSync(tf) ? fs.readFileSync(tf, 'utf8').trim() : '';
    return { name: base(f), image: path.join(pdir, f), text };
  });
}

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      if (['from', 'to', 'out', 'voice', 'sebelah', 'berjajar'].includes(k)) out[k] = argv[++i];
      else out[k] = true;
    } else out._.push(a);
  }
  return out;
}

// ---------------------------------------------------------------- status
function status(rel) {
  const start = rel ? chapterRoot(rel) : path.join(ROOT, DIRS.panels);
  const rows = [];
  const walk = (dir, parts) => {
    const isChapter = fs.existsSync(path.join(dir, POT));
    const imgs = list(isChapter ? path.join(dir, POT) : dir, IMG);
    if (imgs.length) {
      const r = parts.join('/');
      const texts = imgs.filter((f) => fs.existsSync(path.join(abs('text', r), base(f) + '.txt'))).length;
      const audio = imgs.filter((f) => fs.existsSync(path.join(abs('audio', r), base(f) + '.wav'))).length;
      const pages = list(abs('pages', r), IMG).length;
      rows.push(`${r}  |  panel ${imgs.length}  |  halaman ${pages}  |  teks ${texts}/${imgs.length}  |  audio ${audio}/${imgs.length}`);
    }
    if (isChapter) return;
    for (const s of subdirs(dir)) if (s !== POT && s !== ASLI) walk(path.join(dir, s), [...parts, s]);
  };
  walk(start, rel ? rel.split(/[\\/]+/) : []);
  console.log(rows.length ? rows.join('\n') : 'Belum ada panel.');
}

// ---------------------------------------------------------------- voice per title
// (tools\suara-judul.json from older versions is no longer used: one voice for all titles)
/** One narrator for everything (Dicky's own voice, set in config.json voiceStudio.voice), always Indonesian. */
function voiceFor(_rel, cfg) {
  return cfg.voiceStudio.voice;
}

// ---------------------------------------------------------------- audio
async function makeAudio(rel, cfg, onLog = console.log) {
  const vs = { ...cfg.voiceStudio, voice: voiceFor(rel, cfg), language: cfg.voiceStudio.language || 'id' };
  const items = chapterItems(rel);
  const dir = abs('audio', rel);
  fs.mkdirSync(dir, { recursive: true });
  const cacheFile = path.join(dir, '.audio-cache.json');
  const cache = fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile, 'utf8')) : {};
  let made = 0, reused = 0, slow = 0;
  // VoiceStudio leaks graphics memory over a long session and then gets ~10x slower (6 Des 2026: 3 min -> 33 min per
  // chapter). Several slow clips in a row: restart it (memory freed) and carry on.
  const slowSec = vs.slowClipSeconds || 8;
  const restart = async () => {
    if (process.platform !== 'win32' || !vs.exePath) return;
    onLog('  VoiceStudio melambat, dimulai ulang supaya cepat lagi ...');
    require('node:child_process').spawnSync('taskkill', ['/IM', path.basename(vs.exePath), '/F', '/T'], { windowsHide: true });
    await new Promise((r) => setTimeout(r, 3000));
    await voiceStudio.ensureRunning({ baseUrl: vs.baseUrl, exePath: vs.exePath });
  };
  for (const it of items) {
    if (!it.text) continue;
    const key = crypto.createHash('sha1').update(`${vs.model}|${vs.voice}|${vs.speed}|${vs.language || ''}|${vs.seed ?? ''}|${vs.num_step ?? ''}|${vs.guidance_scale ?? ''}|${it.text}`).digest('hex');
    const wav = path.join(dir, it.name + '.wav');
    if (cache[it.name] === key && fs.existsSync(wav)) { reused++; continue; }
    onLog(`  suara ${it.name} ...`);
    const t0 = Date.now();
    const buf = await voiceStudio.speak({ baseUrl: vs.baseUrl, exePath: vs.exePath, model: vs.model, voice: vs.voice, speed: vs.speed, text: it.text,
      language: vs.language, seed: vs.seed, num_step: vs.num_step, guidance_scale: vs.guidance_scale });
    fs.writeFileSync(wav, Buffer.from(buf));
    slow = (Date.now() - t0) / 1000 > slowSec && it.text.length < 500 ? slow + 1 : 0;
    if (slow >= 3) { slow = 0; await restart().catch((e) => onLog('  (gagal memulai ulang VoiceStudio: ' + e.message + ')')); }
    cache[it.name] = key;
    fs.writeFileSync(cacheFile, JSON.stringify(cache, null, 2));
    made++;
  }
  onLog(`Audio ${rel}: ${made} baru, ${reused} dipakai ulang, ${items.filter((i) => !i.text).length} panel tanpa teks.`);
}

/** Duration of a WAV from its header (PCM / IEEE float). */
function wavDuration(file) {
  const b = fs.readFileSync(file);
  if (b.toString('ascii', 0, 4) !== 'RIFF') return null;
  let off = 12, byteRate = 0;
  while (off + 8 <= b.length) {
    const id = b.toString('ascii', off, off + 4), size = b.readUInt32LE(off + 4);
    if (id === 'fmt ') byteRate = b.readUInt32LE(off + 16);
    if (id === 'data') return byteRate ? Math.min(size, b.length - off - 8) / byteRate : null;
    off += 8 + size + (size % 2);
  }
  return null;
}

// ---------------------------------------------------------------- video
function resolveChapters(args) {
  if (args.from || args.to) {
    const title = args._[0];
    const chapters = subdirs(chapterRoot(title)).filter((c) => c !== POT && c !== ASLI);
    const a = Math.max(1, parseInt(args.from || '1', 10)), b = Math.min(chapters.length, parseInt(args.to || String(chapters.length), 10));
    return chapters.slice(a - 1, b).map((c) => `${title}/${c}`);
  }
  return args._;
}

async function makeVideo(args, cfg) {
  const rels = resolveChapters(args);
  if (!rels.length) throw new Error('Sebutkan chapter, mis. video "Manhwa/Judul/Chapter 1"');
  const v = { ...cfg.video };
  if (args['no-subs']) v.subtitles = false;
  if (args['no-cards']) v.titleCards = false;
  if (args['no-motion']) v.motion = false;
  let W = v.width || 1920, H = v.height || 1080;
  if (args.portrait) [W, H] = [Math.min(W, H), Math.max(W, H)];
  const ffmpeg = ffmpegPath(cfg);
  const merged = rels.length > 1;
  const nameOf = (r) => r.split('/').filter(Boolean);
  const first = nameOf(rels[0]), last = nameOf(rels[rels.length - 1]);
  const outName = (args.out || (merged ? `${first[1] || first[0]} ${first[first.length - 1]}-${last[last.length - 1]}` : first.slice(1).join(' ') || first[0]))
    .replace(/[<>:"/\\|?*]+/g, '_');
  // tidy: Video\<Kategori>\<Judul>\<Chapter>\file.mp4 (merged chapters: folder "Chapter 1-Chapter 10")
  const safe = (s) => s.replace(/[<>:"/\\|?*]+/g, '_');
  const chapterFolder = merged ? `00 Gabungan ${first[first.length - 1]}-${last[last.length - 1]}` : first[first.length - 1]; // "00": merged videos sort first in Explorer
  const outDir = first.length >= 3 ? path.join(ROOT, DIRS.video, safe(first[0]), safe(first[1]), safe(chapterFolder)) : path.join(ROOT, DIRS.video);
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, `${outName}.mp4`);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'panelflow-'));
  const parts = [];
  let total = 0;
  try {
    for (const rel of rels) {
      console.log(`== ${rel}`);
      const items = chapterItems(rel);
      if (items.some((i) => i.text)) await makeAudio(rel, cfg);
      const segs = [];
      const parts3 = nameOf(rel);
      if (merged && v.titleCards !== false) {
        const card = path.join(work, `card-${parts.length}.png`);
        await composeTitleCard({ ffmpeg, background: items[0].image, out: card, workDir: work, width: W, height: H, title: parts3[parts3.length - 1], subtitle: parts3[parts3.length - 2] || '', font: cfg.font });
        segs.push({ framePath: card, minDuration: 2 });
      }
      let normal = 0;
      const jumpEvery = v.jumpEvery ?? 4;
      // Panels drawn sideways (Dicky, 6 Des 2026): Potongan\_putar.txt lists them, one per line: "80" turns the
      // panel a quarter turn clockwise, "80 kiri" counter-clockwise. The turned panel is then shown whole.
      const putar = new Map();
      try {
        for (const line of fs.readFileSync(path.join(abs('panels', rel), '_putar.txt'), 'utf8').split(/\r?\n/)) {
          const m = line.trim().match(/^(\S+)(?:\s+(kiri|kanan))?/i);
          if (m) putar.set(m[1].replace(/\.[^.]+$/, ''), (m[2] || 'kanan').toLowerCase());
        }
      } catch {}
      // Side by side (Dicky, 11 Dec 2026): now and then two panels that follow each other share one scene, each filling half
      // of the screen, while both narrations play one after the other. Picked by itself, on average every `splitEvery`
      // panels (config.video.splitEvery or --sebelah N; 0 = never); Potongan\_sebelah.txt can name pairs by hand: "07 08".
      const sebelah = new Set();
      try {
        for (const line of fs.readFileSync(path.join(abs('panels', rel), '_sebelah.txt'), 'utf8').split(/\r?\n/)) {
          const m = line.trim().match(/^(\d+)[\s,+-]+(\d+)/);
          if (m && Number(m[2]) === Number(m[1]) + 1) sebelah.add(Number(m[2]));
          else if (m) console.log(`  _sebelah.txt: "${line.trim()}" dilewati (harus dua panel yang berurutan)`);
        }
      } catch {}
      const splitEvery = args.sebelah !== undefined ? Number(args.sebelah) || 0 : v.splitEvery ?? 8;
      const gaps = [0, 2, -2, 1, -1]; // uneven distances, so it does not come at a fixed beat
      let splits = 0, lastSplit = -2, prev = null;
      // Panels in a row (Dicky, 13 Dec 2026): 3-5 panels side by side on one screen, appearing one at a time from left to
      // right with their own narration and staying there. Used for about one long panel in three (the rest slide from
      // top to bottom) and now and then for short ones, about every `rowEvery` panels (config.video.rowEvery or
      // --berjajar N; 0 = never). Panels taller than 3.5x their width always slide: in a row they would be too small.
      const rowEvery = args.berjajar !== undefined ? Number(args.berjajar) || 0 : v.rowEvery ?? 14;
      const rows = new Map(), shapes = [];
      for (const it of items) shapes.push(await pictureArea(ffmpeg, it.image));
      if (rowEvery > 0) {
        const fits = (k) => { const s = shapes[k], it = items[k]; if (!s || !it.text || !fs.existsSync(path.join(abs('audio', rel), it.name + '.wav'))) return false; const turned = putar.get(it.name) || putar.get(String(Number(it.name))); return !turned && s.h / s.w <= 3.5 && s.w / s.h <= 2.2; };
        const sizes = [4, 3, 5, 3, 4], jitter = [0, 3, -2, 2, -3];
        let made = 0, longs = 0, last = -rowEvery;
        for (let k = 0; k < items.length; k++) {
          const long = shapes[k] && shapes[k].h / shapes[k].w >= 1.5;
          const want = k - last >= 6 && ((long && longs++ % 3 === 2) || k - last >= rowEvery + jitter[made % jitter.length]);
          if (!want || !fits(k) || sebelah.has(Number(items[k].name)) || sebelah.has(Number(items[k].name) + 1)) continue;
          for (let n = sizes[made % sizes.length]; n >= 3; n--) {
            if (k + n > items.length || ![...Array(n).keys()].every((j) => fits(k + j))) continue;
            if (rowHeight(shapes.slice(k, k + n).map((s) => s.w / s.h), W, H) < H * 0.62) continue;
            rows.set(k, n); made++; last = k + n; k += n - 1; break;
          }
        }
      }
      let skip = 0;
      for (const [k, it] of items.entries()) {
        if (skip) { skip--; continue; }
        if (rows.has(k)) {
          const n = rows.get(k), group = items.slice(k, k + n), frame = path.join(work, `r-${parts.length}-${it.name}.png`.replace(/[^\w.\-]+/g, '_'));
          const row = await composeRow({ ffmpeg, panels: group.map((g) => g.image), out: frame, workDir: work, width: W, height: H });
          const audios = [], at = [];
          let t = 0;
          for (const g of group) { const wav = path.join(abs('audio', rel), g.name + '.wav'); audios.push([wav, t]); at.push(t); t += wavDuration(wav) + 0.4; }
          const sub = v.subtitles !== false ? await composeSubtitle({ ffmpeg, out: frame.replace(/\.png$/, '-sub.png'), workDir: work, width: W, height: H, subtitle: group.map((g) => g.text).join(' '), font: cfg.font }) : null;
          segs.push({ row: { slots: row.slots, at }, jump: true, framePath: frame, subtitlePath: sub, audioPath: audios[0][0], audios, audioDuration: t - 0.4, minDuration: v.minPanelSeconds || 2.5 });
          console.log(`  berjajar: ${group.map((g) => g.name).join(' ')}`);
          skip = n - 1; prev = null;
          continue;
        }
        const frame = path.join(work, `f-${parts.length}-${it.name}.png`.replace(/[^\w.\-]+/g, '_'));
        let image = it.image;
        const turn = putar.get(it.name) || putar.get(String(Number(it.name)));
        if (turn) {
          image = frame.replace(/\.png$/, '-putar.png');
          await new Promise((res, rej) => require('node:child_process').execFile(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', it.image, '-vf', turn === 'kiri' ? 'transpose=2' : 'transpose=1', image], (e) => (e ? rej(e) : res())));
        }
        const wav = path.join(abs('audio', rel), it.name + '.wav');
        const hasAudio = it.text && fs.existsSync(wav);
        const audioDuration = hasAudio ? wavDuration(wav) : null;
        // long panel (much taller/wider than the screen): the camera slides along it, popping in with a jump.
        // The scene lasts exactly as long as its narration (never silent stretches): when the slide would be too fast
        // for that time, the panel is shown smaller (zoomed out) so the distance fits (Dicky, 6 Des 2026).
        const seconds = audioDuration ? audioDuration + 0.4 : (v.minPanelSeconds || 2.5);
        const shape = turn ? await pictureArea(ffmpeg, image) : shapes[k], here = { image, fits: !turn && fitsHalf(shape.w, shape.h), it, wav: hasAudio ? wav : null, audioDuration };
        const pair = prev && here.wav && prev.wav && (sebelah.has(Number(it.name)) || (splitEvery > 0 && here.fits && prev.fits && k - lastSplit >= splitEvery + gaps[splits % gaps.length]));
        if (pair) {
          const split = await composeSplit({ ffmpeg, left: prev.image, right: image, out: frame, workDir: work, width: W, height: H });
          const sub = v.subtitles !== false ? await composeSubtitle({ ffmpeg, out: frame.replace(/\.png$/, '-sub.png'), workDir: work, width: W, height: H, subtitle: `${prev.it.text} ${it.text}`, font: cfg.font }) : null;
          const second = prev.audioDuration + 0.4; // the same pause as between two scenes
          segs[segs.length - 1] = { split, jump: true, framePath: frame, subtitlePath: sub, audioPath: prev.wav, audioPath2: wav, audioOffset2: second, audioDuration: second + audioDuration, minDuration: v.minPanelSeconds || 2.5 };
          lastSplit = k; splits++; prev = null;
          console.log(`  bersebelahan: ${it.name} dengan panel sebelumnya`);
          continue;
        }
        prev = here;
        const scroll = v.longPanels !== false ? await composeScroll({ ffmpeg, panel: image, out: frame, workDir: work, width: W, height: H, speed: v.scrollSpeed || 150, seconds }) : null;
        if (!scroll) await composeFrame({ ffmpeg, panel: image, out: frame, workDir: work, width: W, height: H, font: cfg.font });
        normal = scroll ? normal : normal + 1;
        const jump = !!scroll || (jumpEvery > 0 && normal % jumpEvery === 0); // every Nth normal panel also jumps in, then zooms and slides
        const sub = v.subtitles !== false && it.text
          ? await composeSubtitle({ ffmpeg, out: frame.replace(/\.png$/, '-sub.png'), workDir: work, width: W, height: H, subtitle: it.text, font: cfg.font })
          : null;
        segs.push({ scroll: scroll ? scroll.kind : null, jump, framePath: frame, subtitlePath: sub, audioPath: hasAudio ? wav : null, audioDuration, minDuration: v.minPanelSeconds || 2.5 });
      }
      // render in parts of up to 40 panels, one chapter never shares a part with another
      for (let i = 0; i < segs.length; i += 40) {
        const part = path.join(work, `part-${String(parts.length).padStart(4, '0')}.mp4`);
        console.log(`  render bagian ${parts.length + 1} (${Math.min(40, segs.length - i)} gambar) ...`);
        const r = await renderVideo({ ffmpegPath: ffmpeg, outPath: part, width: W, height: H, fps: v.fps || 30, quality: v.quality, preset: v.preset || 'veryfast', transition: Math.max(0.8, v.transition ?? 0.9), motion: v.motion !== false, motionOffset: parts.length * 3, segments: segs.slice(i, i + 40) });
        parts.push(part);
        total += r.duration;
      }
    }
    let music = v.music && fs.existsSync(path.resolve(ROOT, v.music)) ? path.resolve(ROOT, v.music) : null;
    if (!music) { const m = list(path.join(ROOT, 'Musik'), /\.(mp3|wav|m4a|ogg)$/i)[0]; if (m) music = path.join(ROOT, 'Musik', m); }
    console.log(`Menggabungkan ${parts.length} bagian${music ? ' + musik' : ''} ...`);
    await concatParts({ ffmpegPath: ffmpeg, parts, outPath, workDir: work, musicPath: music, musicVolume: v.musicVolume ?? 0.15 });
    console.log(`SELESAI: ${outPath} (${Math.floor(total / 60)} menit ${Math.round(total % 60)} detik)`);
    return outPath;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- gabung video yang sudah jadi
/**
 * Join finished chapter videos into one file WITHOUT rendering again: ffmpeg concat with stream copy
 * (seconds, 0 tokens). The single-chapter videos stay where they are. Falls back to re-encoding only
 * when the streams differ.
 *   gabung "Kategori/Judul" --from 1 --to 3      or      gabung "K/J/Chapter 1" "K/J/Chapter 2" ...
 */
function joinVideos(args, cfg) {
  const { spawnSync } = require('node:child_process');
  const rels = resolveChapters(args);
  if (rels.length < 2) throw new Error('Sebutkan minimal 2 chapter, mis. gabung "Manhwa/Judul" --from 1 --to 3');
  const safe = (x) => x.replace(/[<>:"/\\|?*]+/g, '_');
  const files = [], missing = [];
  for (const rel of rels) {
    const parts = relParts(rel);
    const dir = path.join(ROOT, DIRS.video, ...parts.map(safe));
    const exact = path.join(dir, safe(parts.slice(1).join(' ')) + '.mp4');
    const found = fs.existsSync(exact) ? exact : (list(dir, /\.mp4$/i)[0] ? path.join(dir, list(dir, /\.mp4$/i)[0]) : null);
    if (found) files.push(found); else missing.push(rel);
  }
  if (missing.length) throw new Error('Video belum ada untuk: ' + missing.join(', ') + '. Buat videonya dulu (video "<chapter>").');
  const first = relParts(rels[0]), last = relParts(rels[rels.length - 1]);
  const name = safe(args.out || `${first[1]} ${first[first.length - 1]}-${last[last.length - 1]}`);
  const outDir = path.join(ROOT, DIRS.video, safe(first[0]), safe(first[1]), safe(`00 Gabungan ${first[first.length - 1]}-${last[last.length - 1]}`)); // "00": sorts above the single chapters
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, name + '.mp4');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'panelflow-gabung-'));
  try {
    const listFile = path.join(work, 'list.txt');
    fs.writeFileSync(listFile, files.map((f) => `file '${f.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'));
    const ff = ffmpegPath(cfg);
    const run = (extra) => spawnSync(ff, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', listFile, ...extra, '-movflags', '+faststart', outPath], { windowsHide: true });
    let r = run(['-c', 'copy']);
    if (r.status !== 0) {
      console.log('Parameter video berbeda, menyambung dengan encode ulang (lebih lama) ...');
      r = run(['-c:v', 'libx264', '-preset', 'fast', '-crf', '20', '-c:a', 'aac', '-b:a', '192k']);
    }
    if (r.status !== 0) throw new Error('Gagal menggabung video: ' + String(r.stderr).slice(0, 400));
    console.log(`SELESAI: ${outPath} (dari ${files.length} video, tanpa render ulang)`);
    return outPath;
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
}

// ---------------------------------------------------------------- lembar panel (hemat token)
/**
 * Contact sheets for writing the narration: every panel of a chapter, numbered, 8 per sheet
 * (4 x 2, 1600 x 1200). Reading these costs ~2.6k tokens per 8 panels, far less than reading
 * every panel or the long original pages one by one. Written to %TEMP%\panelflow-lembar\...
 */
async function makeSheets(rel, cfg) {
  const { spawnSync } = require('node:child_process');
  const items = chapterItems(rel);
  const ff = ffmpegPath(cfg);
  const out = path.join(os.tmpdir(), 'panelflow-lembar', relParts(rel).join(' - ').replace(/[<>:"/\\|?*]+/g, '_'));
  fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-sheet-'));
  const font = findFont(cfg.font);
  if (font) fs.copyFileSync(font, path.join(work, 'font.ttf'));
  try {
    items.forEach((it, i) => {
      const label = font ? `,drawtext=fontfile=font.ttf:text='${it.name}':x=8:y=8:fontsize=40:fontcolor=white:box=1:boxcolor=red@0.85:boxborderw=6` : '';
      const r = spawnSync(ff, ['-y', '-hide_banner', '-loglevel', 'error', '-i', it.image, '-vf',
        `scale=400:600:force_original_aspect_ratio=decrease,pad=400:600:(ow-iw)/2:(oh-ih)/2:color=white${label}`,
        '-frames:v', '1', `t${String(i).padStart(4, '0')}.png`], { cwd: work, windowsHide: true });
      if (r.status !== 0) throw new Error(`Gagal membuat lembar untuk ${it.name}: ${String(r.stderr).slice(0, 300)}`);
    });
    const r = spawnSync(ff, ['-y', '-hide_banner', '-loglevel', 'error', '-framerate', '1', '-i', 't%04d.png',
      '-vf', 'tile=4x2:padding=8:margin=8:color=0x222222', path.join(out, 'lembar-%02d.png')], { cwd: work, windowsHide: true });
    if (r.status !== 0) throw new Error('Gagal menggabungkan lembar: ' + String(r.stderr).slice(0, 300));
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
  const sheets = list(out, /\.png$/i);
  console.log(`${items.length} panel -> ${sheets.length} lembar (8 panel per lembar, nomor merah = nama panel):`);
  for (const f of sheets) console.log('  ' + path.join(out, f));
  console.log(`Perkiraan token membaca semua lembar: ~${Math.round(sheets.length * 2.6)} ribu.`);
  return sheets.map((f) => path.join(out, f));
}

/**
 * `lembar --balon <Kat/Judul/Chapter>`: Dicky's cuts leave out the speech balloons that cross the frame, so part of the
 * dialogue never shows on the normal sheets. This reads his saved cut boxes (.belajar-potong) and crops only the parts
 * of each original page OUTSIDE his boxes (full-width bands), skips blank bands, and tiles them into readable sheets
 * (6 bands each, label = page-band). Cheap: only the left-out strips are read.
 */
async function makeBalloonSheets(rel, cfg) {
  const { spawnSync } = require('node:child_process');
  const ff = ffmpegPath(cfg);
  const parts = relParts(rel), chapterName = parts[parts.length - 1], titleName = parts[parts.length - 2];
  const pagesDir = abs('pages', rel);
  const pages = list(pagesDir, IMG);
  if (!pages.length) throw new Error(`Tidak ada halaman asli di ${pagesDir}`);
  // latest saved record per page of this chapter
  const recs = new Map();
  const file = path.join(ROOT, '.belajar-potong', 'cuts.jsonl');
  if (fs.existsSync(file)) for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { const r = JSON.parse(line); if (r.chapterName === chapterName && (!titleName || r.titleName === titleName)) recs.set(r.pageIndex, r); } catch { /* skip */ }
  }
  if (!recs.size) throw new Error('Belum ada data potongan tersimpan untuk chapter ini (.belajar-potong).');
  const out = path.join(os.tmpdir(), 'panelflow-lembar', 'balon ' + parts.join(' - ').replace(/[<>:"/\\|?*]+/g, '_'));
  fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-balon-'));
  const font = findFont(cfg.font);
  if (font) fs.copyFileSync(font, path.join(work, 'font.ttf'));
  let n = 0;
  try {
    for (let pi = 0; pi < pages.length; pi++) {
      const rec = recs.get(pi);
      if (!rec || !rec.pageWidth || !rec.pageHeight) continue;
      const W = rec.pageWidth, H = rec.pageHeight;
      const taken = rec.boxes.map((b) => [Math.max(0, b.y * H), Math.min(H, (b.y + b.h) * H)]).sort((a, b) => a[0] - b[0]);
      const gaps = []; let cur = 0;
      for (const [a, z] of taken) { if (a - cur > 0.05 * W) gaps.push([cur, a]); cur = Math.max(cur, z); }
      if (H - cur > 0.05 * W) gaps.push([cur, H]);
      for (const [a, z] of gaps) for (let y = a; y < z; y += 1.2 * W) {
        const h = Math.min(1.2 * W, z - y); if (h < 0.05 * W) continue;
        const crop = `crop=iw:ih*${(h / H).toFixed(5)}:0:ih*${(y / H).toFixed(5)}`;
        // blank band? (flat grey 16x16 copy: nearly no contrast)
        const probe = spawnSync(ff, ['-v', 'error', '-i', path.join(pagesDir, pages[pi]), '-vf', `${crop},scale=16:16,format=gray`, '-f', 'rawvideo', '-frames:v', '1', '-'], { maxBuffer: 1 << 20, windowsHide: true });
        const px = probe.stdout || Buffer.alloc(0);
        if (px.length >= 256) { let mn = 255, mx = 0; for (const v of px) { if (v < mn) mn = v; if (v > mx) mx = v; } if (mx - mn < 40) continue; }
        const label = font ? `,drawtext=fontfile=font.ttf:text='${pi + 1}-${n + 1}':x=6:y=6:fontsize=30:fontcolor=white:box=1:boxcolor=red@0.85:boxborderw=5` : '';
        const r = spawnSync(ff, ['-y', '-hide_banner', '-loglevel', 'error', '-i', path.join(pagesDir, pages[pi]), '-vf',
          `${crop},scale=640:400:force_original_aspect_ratio=decrease,pad=640:400:(ow-iw)/2:(oh-ih)/2:color=white${label}`,
          '-frames:v', '1', path.join(work, `t${String(n).padStart(4, '0')}.png`)], { windowsHide: true });
        if (r.status !== 0) throw new Error('Gagal memotong bagian halaman: ' + String(r.stderr).slice(0, 200));
        n++;
      }
    }
    if (!n) { console.log('Tidak ada bagian di luar kotak potongan yang berisi gambar/teks.'); return []; }
    const r = spawnSync(ff, ['-y', '-hide_banner', '-loglevel', 'error', '-framerate', '1', '-i', path.join(work, 't%04d.png'),
      '-vf', 'tile=2x3:padding=8:margin=8:color=0x222222', path.join(out, 'balon-%02d.png')], { windowsHide: true });
    if (r.status !== 0) throw new Error('Gagal menggabungkan lembar balon: ' + String(r.stderr).slice(0, 300));
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
  const sheets = list(out, /\.png$/i);
  console.log(`${n} bagian di luar kotak potonganmu -> ${sheets.length} lembar balon (label merah = halaman-urutan):`);
  for (const f of sheets) console.log('  ' + path.join(out, f));
  console.log('Baca ini untuk dialog yang tidak ikut terpotong; urutan dari atas ke bawah halaman, sama dengan urutan panel.');
  return sheets.map((f) => path.join(out, f));
}

// ---------------------------------------------------------------- check (0 token: no image/audio content is read by Claude)
/** Duration in seconds of a video/audio file, parsed from ffmpeg's own banner (no ffprobe binary is shipped). */
function mediaDuration(ff, file) {
  const { spawnSync } = require('node:child_process');
  const r = spawnSync(ff, ['-hide_banner', '-i', file], { windowsHide: true });
  const out = String(r.stderr || '');
  const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(out);
  return m ? (+m[1]) * 3600 + (+m[2]) * 60 + parseFloat(m[3]) : null;
}

/**
 * Checks one chapter without spending any tokens: narration count == panel count, every panel that has narration
 * has a non-empty audio file, and the finished video's length roughly matches the audio it should contain.
 * Returns { rel, ok, problems: string[] }.
 */
function checkChapter(rel, cfg) {
  const problems = [];
  const items = chapterItems(rel);
  const parts = relParts(rel), chapterName = parts[parts.length - 1], titleDirAbs = path.dirname(abs('text', rel));
  const withText = items.filter((it) => it.text);
  if (!items.length) problems.push('tidak ada panel');
  if (withText.length < items.length) problems.push(`${items.length - withText.length} dari ${items.length} panel belum ada naskah (${items.filter((it) => !it.text).map((it) => it.name).join(', ')})`);
  const audioDir = abs('audio', rel);
  let audioTotal = 0, audioMissing = [], audioEmpty = [];
  for (const it of withText) {
    const wav = path.join(audioDir, it.name + '.wav');
    if (!fs.existsSync(wav)) { audioMissing.push(it.name); continue; }
    const d = wavDuration(wav);
    if (!d || d < 0.25) audioEmpty.push(it.name); else audioTotal += d;
  }
  if (audioMissing.length) problems.push(`${audioMissing.length} suara belum dibuat (${audioMissing.join(', ')})`);
  if (audioEmpty.length) problems.push(`${audioEmpty.length} suara kosong/gagal (${audioEmpty.join(', ')})`);
  const videoDir = abs('video', rel);
  const mp4 = list(videoDir, /\.mp4$/i);
  if (!mp4.length) problems.push('belum ada video');
  else if (mp4.length > 1) problems.push(`${mp4.length} file video di satu folder chapter (seharusnya 1): ${mp4.join(', ')}`);
  else if (audioTotal > 0) {
    const vd = mediaDuration(ffmpegPath(cfg), path.join(videoDir, mp4[0]));
    // transitions/title cards add a little on top of the raw narration total; 25% + 20s is a generous margin
    if (vd == null) problems.push('durasi video tidak terbaca');
    else if (vd < audioTotal - 2) problems.push(`video (${vd.toFixed(0)}d) lebih pendek dari total suara (${audioTotal.toFixed(0)}d): kemungkinan ada suara yang terpotong/jeda hilang`);
    else if (vd > audioTotal * 1.6 + 25) problems.push(`video (${vd.toFixed(0)}d) jauh lebih panjang dari total suara (${audioTotal.toFixed(0)}d): kemungkinan ada jeda kosong`);
  }
  return { rel, chapterName, ok: !problems.length, problems };
}

/** Walks every chapter under a title (or the whole Panels tree) and checks each one. Prints a short report. */
function check(rel, cfg) {
  const results = [];
  const start = rel ? chapterRoot(rel) : path.join(ROOT, DIRS.panels);
  const walk = (dir, parts) => {
    const isChapter = fs.existsSync(path.join(dir, POT));
    if (isChapter) { results.push(checkChapter(parts.join('/'), cfg)); return; }
    for (const s of subdirs(dir)) walk(path.join(dir, s), [...parts, s]);
  };
  walk(start, rel ? relParts(rel) : []);
  const bad = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'OK ' : 'XX '} ${r.rel}${r.ok ? '' : '  -> ' + r.problems.join('; ')}`);
  console.log(`\n${results.length} chapter dicek, ${bad.length} bermasalah.`);
  return results;
}

// ---------------------------------------------------------------- main
async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);
  const cfg = loadConfig();
  if (args.voice) console.log('Catatan: --voice diabaikan, PanelFlow hanya memakai satu suara (config.json voiceStudio.voice).');
  switch (cmd) {
    case 'status': return status(args._[0]);
    case 'voices': {
      const v = await voiceStudio.listVoices(cfg.voiceStudio);
      console.log(v.length ? v.map((x) => `${x.id}\t${x.name}`).join('\n') : 'Tidak ada daftar suara dari VoiceStudio.');
      console.log(`\nDipakai: ${cfg.voiceStudio.voice} (satu suara untuk semua judul, bahasa ${cfg.voiceStudio.language || 'id'})`);
      return;
    }
    case 'audio': for (const r of args._) await makeAudio(r, cfg); return;
    case 'lembar': for (const r of args._) await (args.balon ? makeBalloonSheets(r, cfg) : makeSheets(r, cfg)); return;
    case 'video': await makeVideo(args, cfg); return;
    case 'gabung': joinVideos(args, cfg); return;
    case 'check': { const r = check(args._[0], cfg); if (r.some((x) => !x.ok)) process.exitCode = 1; return; }
    default:
      console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 12).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  }
}

if (require.main === module) {
  main().catch((e) => { console.error('GAGAL:', e.message); process.exit(1); });
}

module.exports = { joinVideos, makeSheets, chapterItems, makeAudio, makeVideo, status, wavDuration, check, checkChapter, ROOT };

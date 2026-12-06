// Builds one still video frame per panel with ffmpeg only (no browser):
// a blurred, colour-graded, vignetted copy of the panel fills the 16:9 screen,
// the panel sits in the middle with a soft shadow and a thin light border, and
// the narration is drawn as a subtitle. Also makes the chapter title cards.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

function run(ffmpeg, args, cwd) {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpeg, args, { cwd, windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => { err += d.toString(); });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(err) : reject(new Error(`ffmpeg ${code}: ${err.slice(-1500)}`))));
  });
}

/** Width/height of an image, read from ffmpeg's banner (ffmpeg-static ships without ffprobe). */
async function imageSize(ffmpeg, file) {
  const out = await new Promise((resolve) => {
    const p = spawn(ffmpeg, ['-hide_banner', '-i', file], { windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => { err += d.toString(); });
    p.on('close', () => resolve(err));
    p.on('error', () => resolve(''));
  });
  const m = /Video:.*?(\d{2,5})x(\d{2,5})/.exec(out);
  if (!m) throw new Error(`Tidak bisa membaca ukuran gambar: ${file}`);
  return { w: +m[1], h: +m[2] };
}

/** How much fine detail a picture has: mean left-right/up-down contrast of a 64-px grey copy (0..255). */
async function detailOf(ffmpeg, file, workDir) {
  const out = await new Promise((resolve) => {
    const p = spawn(ffmpeg, ['-v', 'error', '-i', file, '-vf', 'scale=64:-2,format=gray', '-f', 'rawvideo', '-frames:v', '1', '-'], { cwd: workDir, windowsHide: true });
    const chunks = [];
    p.stdout.on('data', (d) => chunks.push(d));
    p.on('error', () => resolve(null));
    p.on('close', () => resolve(Buffer.concat(chunks)));
  });
  if (!out || out.length < 128) return 0;
  const W = 64, H = Math.floor(out.length / W);
  let s = 0, n = 0;
  for (let y = 0; y < H - 1; y++) for (let x = 0; x < W - 1; x++) { const i = y * W + x; s += Math.abs(out[i] - out[i + 1]) + Math.abs(out[i] - out[i + W]); n += 2; }
  return n ? s / n : 0;
}

function wrap(text, maxChars) {
  const words = String(text).replace(/\s+/g, ' ').trim().split(' ');
  const lines = [];
  let line = '';
  for (const w of words) {
    if (line && (line + ' ' + w).length > maxChars) { lines.push(line); line = w; } else line = line ? line + ' ' + w : w;
  }
  if (line) lines.push(line);
  return lines;
}

const filterCache = new Map();
/** Some ffmpeg builds have no drawtext (no freetype): then frames are made without text. */
async function hasDrawtext(ffmpeg) {
  if (!filterCache.has(ffmpeg)) {
    filterCache.set(ffmpeg, new Promise((resolve) => {
      const p = spawn(ffmpeg, ['-hide_banner', '-filters'], { windowsHide: true });
      let out = '';
      p.stdout.on('data', (d) => { out += d.toString(); });
      p.on('close', () => {
        const ok = /\bdrawtext\b/.test(out);
        if (!ok) console.warn('  (ffmpeg ini tidak punya drawtext: subtitle dan judul chapter dilewati)');
        resolve(ok);
      });
      p.on('error', () => resolve(false));
    }));
  }
  return filterCache.get(ffmpeg);
}

const even = (n) => Math.max(2, Math.round(n / 2) * 2);

/** Fonts tried in order when config.font is empty. */
function findFont(preferred) {
  const candidates = [preferred,
    'C:\\Windows\\Fonts\\arialbd.ttf', 'C:\\Windows\\Fonts\\segoeuib.ttf', 'C:\\Windows\\Fonts\\arial.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', '/usr/share/fonts/TTF/DejaVuSans-Bold.ttf',
    '/System/Library/Fonts/Supplemental/Arial Bold.ttf'];
  return candidates.find((f) => f && fs.existsSync(f)) || null;
}

/**
 * Copy the font and text into the work folder and refer to them by plain file
 * names, so Windows paths (C:\...) never need escaping inside the filter graph.
 */
function prepareText(workDir, name, lines, fontFile) {
  fs.writeFileSync(path.join(workDir, `${name}.txt`), lines.join('\n'), 'utf8');
  const local = path.join(workDir, 'font.ttf');
  if (fontFile && !fs.existsSync(local)) fs.copyFileSync(fontFile, local);
  return { textfile: `${name}.txt`, fontfile: fs.existsSync(local) ? 'font.ttf' : null };
}

function background(W, H) {
  // blurred cover copy, cinematic grade, vignette
  return `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},scale=${even(W / 12)}:${even(H / 12)},gblur=sigma=2.5,scale=${W}:${H}:flags=bicubic,`
    + `eq=saturation=1.35:brightness=-0.13:contrast=1.05,colorbalance=bs=0.10:bm=0.04:rh=0.07:gh=0.02`;
}

/**
 * @param {object} o
 * @param {string} o.ffmpeg
 * @param {string} o.panel      input image
 * @param {string} o.out        output PNG
 * @param {string} o.workDir    scratch folder (font + text files)
 * @param {number} o.width
 * @param {number} o.height
 * @param {string} [o.subtitle]
 * @param {string} [o.font]
 */
async function composeFrame(o) {
  const W = o.width, H = o.height, k = Math.min(W, H) / 1080;
  const { w, h } = await imageSize(o.ffmpeg, o.panel);
  const scale = Math.min((W * 0.88) / w, (H * 0.88) / h);
  const fw = even(w * scale), fh = even(h * scale);
  const x = Math.round((W - fw) / 2), y = Math.round((H - fh) / 2);
  const b = Math.max(2, Math.round(3 * k)); // border
  const sh = Math.round(14 * k);            // shadow offset
  const chain = [
    `[0:v]split=2[a][b]`,
    `[a]${background(W, H)},drawbox=x=${x - b + sh / 2}:y=${y - b + sh}:w=${fw + 2 * b}:h=${fh + 2 * b}:color=black@0.55:t=fill,gblur=sigma=${(10 * k).toFixed(1)},vignette=angle=PI/3.6[bg]`,
    `[b]scale=${fw}:${fh}:flags=lanczos,format=rgba,pad=${fw + 2 * b}:${fh + 2 * b}:${b}:${b}:color=white@0.6[fg]`,
    `[bg][fg]overlay=${x - b}:${y - b}:format=auto[v]`,
  ];
  let last = '[v]';
  const font = o.subtitle && o.subtitle.trim() ? ((await hasDrawtext(o.ffmpeg)) ? findFont(o.font) : null) : null;
  if (font) {
    const fontsize = Math.round(46 * k);
    const lines = wrap(o.subtitle, Math.max(20, Math.round((W * 0.78) / (fontsize * 0.55))));
    const t = prepareText(o.workDir, path.basename(o.out, '.png'), lines, font);
    chain.push(`${last}drawtext=fontfile=${t.fontfile}:textfile=${t.textfile}:fontsize=${fontsize}:fontcolor=white:borderw=${Math.round(4 * k)}:bordercolor=black@0.9:line_spacing=${Math.round(10 * k)}:x=(w-text_w)/2:y=h-text_h-${Math.round(55 * k)}[t]`);
    last = '[t]';
  }
  await run(o.ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', path.resolve(o.panel), '-filter_complex', chain.join(';'), '-map', last, '-frames:v', '1', path.resolve(o.out)], o.workDir);
  return o.out;
}

/**
 * Long panel (much taller or much wider than the screen): instead of a thin strip in
 * the middle, the panel is zoomed in to fill the whole screen across its short side
 * (tall: full width, wide: full height) and the camera later slides along it.
 * Returns the still and which way it runs ('tall' | 'wide'), or null for a normal panel.
 */
const TALL = 1.5;  // height / width at or above this: tall panel
const WIDE = 2.4;  // width / height at or above this: wide panel
function longKind(w, h) {
  if (h / w >= TALL) return 'tall';
  if (w / h >= WIDE) return 'wide';
  return null;
}
async function composeScroll(o) {
  const W = o.width, H = o.height;
  const { w, h } = await imageSize(o.ffmpeg, o.panel);
  const kind = longKind(w, h);
  if (!kind) return null;
  // not full screen, and not one fixed size: the share of the screen the panel takes depends on how long it is
  // (a longer panel is shown smaller so the slide stays short and slow) and on its detail (busy art is shown
  // bigger, so the details stay readable): 55% .. 100% of the screen width (tall), 80% .. 95% of the height (wide)
  const detail = await detailOf(o.ffmpeg, path.resolve(o.panel), o.workDir);
  const busy = detail > (o.detailBusy || 12) ? 1 : 0;
  const m = Math.round(0.08 * Math.min(W, H));
  let CW = W, CH = H, fw, fh, share;
  if (kind === 'tall') {
    const r = h / w;
    share = r < 2 ? 0.8 : r < 3.2 ? 0.68 : 0.55;
    share = Math.min(1, share + busy * 0.2);
    fw = even(W * share); fh = even((fw * h) / w); CH = Math.max(even(H), fh + 2 * m);
  } else {
    share = Math.min(0.95, 0.8 + busy * 0.15);
    fh = even(H * share); fw = even((fh * w) / h); CW = Math.max(even(W), fw + 2 * m);
  }
  const x = Math.round((CW - fw) / 2), y = Math.round((CH - fh) / 2), bd = 3;
  const chain = [
    `[0:v]split=2[a][b]`,
    `[a]scale=${CW}:${CH}:force_original_aspect_ratio=increase:flags=bilinear,crop=${CW}:${CH},gblur=sigma=28,eq=brightness=-0.12:saturation=0.9,vignette=angle=PI/4[bg]`,
    `[b]scale=${fw}:${fh}:flags=lanczos,format=rgba,pad=${fw + 2 * bd}:${fh + 2 * bd}:${bd}:${bd}:color=white@0.6[fg]`,
    `[bg][fg]overlay=${x - bd}:${y - bd}:format=auto,setsar=1[v]`,
  ];
  await run(o.ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', path.resolve(o.panel), '-filter_complex', chain.join(';'), '-map', '[v]', '-frames:v', '1', path.resolve(o.out)], o.workDir);
  return { out: o.out, kind, share, detail, dist: kind === 'tall' ? CH - H : CW - W };
}

/**
 * Subtitle as a separate transparent W x H picture, laid over the video AFTER the
 * camera move, so the text stays still while the picture zooms / pans.
 * Returns null when there is no text (or no drawtext in this ffmpeg).
 */
async function composeSubtitle(o) {
  if (!o.subtitle || !o.subtitle.trim()) return null;
  if (!(await hasDrawtext(o.ffmpeg))) return null;
  const font = findFont(o.font);
  if (!font) return null;
  const W = o.width, H = o.height, k = Math.min(W, H) / 1080;
  const fontsize = Math.round(46 * k);
  const lines = wrap(o.subtitle, Math.max(20, Math.round((W * 0.78) / (fontsize * 0.55))));
  const t = prepareText(o.workDir, path.basename(o.out, '.png'), lines, font);
  const band = Math.round((lines.length * (fontsize + 10 * k)) + 120 * k);
  // soft dark band at the bottom for readability, then the text
  const vf = [
    `format=rgba`,
    `drawbox=x=0:y=${H - band}:w=${W}:h=${band}:color=black@0.35:t=fill`,
    `gblur=sigma=${(18 * k).toFixed(1)}:planes=8`,
    `drawtext=fontfile=${t.fontfile}:textfile=${t.textfile}:fontsize=${fontsize}:fontcolor=white:borderw=${Math.round(4 * k)}:bordercolor=black@0.85:shadowx=0:shadowy=${Math.round(3 * k)}:shadowcolor=black@0.6:line_spacing=${Math.round(10 * k)}:x=(w-text_w)/2:y=h-text_h-${Math.round(55 * k)}`,
  ].join(',');
  await run(o.ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=black@0.0:s=${W}x${H},format=rgba`, '-vf', vf, '-frames:v', '1', path.resolve(o.out)], o.workDir);
  return o.out;
}

/** Chapter title card over a blurred copy of the chapter's first panel. */
async function composeTitleCard(o) {
  const W = o.width, H = o.height, k = Math.min(W, H) / 1080;
  const font = (await hasDrawtext(o.ffmpeg)) ? findFont(o.font) : null;
  const chain = [`[0:v]${background(W, H)},eq=brightness=-0.12,vignette=angle=PI/3.2[bg]`];
  let last = '[bg]';
  if (font) {
    const name = path.basename(o.out, '.png');
    const t1 = prepareText(o.workDir, `${name}-t`, [o.title], font);
    const t2 = prepareText(o.workDir, `${name}-s`, [o.subtitle || ''], font);
    chain.push(`${last}drawtext=fontfile=${t1.fontfile}:textfile=${t1.textfile}:fontsize=${Math.round(100 * k)}:fontcolor=white:borderw=${Math.round(3 * k)}:bordercolor=black@0.6:x=(w-text_w)/2:y=(h-text_h)/2-${Math.round(40 * k)}[c1]`);
    chain.push(`[c1]drawtext=fontfile=${t2.fontfile}:textfile=${t2.textfile}:fontsize=${Math.round(44 * k)}:fontcolor=white@0.8:x=(w-text_w)/2:y=(h/2)+${Math.round(50 * k)}[c2]`);
    last = '[c2]';
  }
  await run(o.ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', path.resolve(o.background), '-filter_complex', chain.join(';'), '-map', last, '-frames:v', '1', path.resolve(o.out)], o.workDir);
  return o.out;
}

module.exports = { composeScroll, longKind, composeFrame, composeSubtitle, composeTitleCard, imageSize, wrap, findFont };

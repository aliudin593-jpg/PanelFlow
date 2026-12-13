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
  // Dicky, 13 Dec 2026: a long panel only ever slides from top to bottom; a very wide one is simply shown whole
  if (kind !== 'tall') return null;
  // Size adapts to the panel (Dicky, 6 Des 2026: "jangan terlalu berpatokan di 55%"): a panel that is only a little
  // long gets 80-90% of the screen, a very long one ~55%, and a detailed picture (many bytes per pixel) gets up to
  // 100%. Capped so the slide never needs more than ~16.6 s at the slide speed (it stays slow).
  const m = Math.round(0.08 * Math.min(W, H));
  const r = kind === 'tall' ? h / w : w / h;
  let bpp = 1.2;
  try { bpp = fs.statSync(o.panel).size / (w * h); } catch {}
  const detail = bpp >= 1.8 ? 0.15 : bpp >= 1.5 ? 0.1 : 0;
  // the slide must fit the time the scene is on screen (its narration): distance <= usable seconds x speed
  const usable = o.seconds ? Math.max(1.5, o.seconds - 1.2) : 16.6;
  const speed = o.speed || 150, maxDist = usable * speed;
  let f;
  if (kind === 'tall') f = (r < 2 ? 0.85 : r < 2.6 ? 0.75 : r < 3.3 ? 0.65 : 0.55) + detail;
  else f = (r < 3 ? 0.9 : 0.8) + detail;
  const side = kind === 'tall' ? W : H, across = kind === 'tall' ? H : W;
  // zoom out as far as needed for the slide to fit the narration; at most until the whole panel fits on screen
  const fitAll = (across - 2 * m) / (side * r);
  f = Math.max(o.seconds ? Math.min(0.45, fitAll) : 0.45, Math.min(1, f, (across - 2 * m + maxDist) / (side * r)));
  let CW = W, CH = H, fw, fh;
  if (kind === 'tall') { fw = even(W * f); fh = even((fw * h) / w); CH = Math.max(even(H), fh + 2 * m); }
  else { fh = even(H * f); fw = even((fh * w) / h); CW = Math.max(even(W), fw + 2 * m); }
  const x = Math.round((CW - fw) / 2), y = Math.round((CH - fh) / 2), bd = 3;
  const chain = [
    `[0:v]split=2[a][b]`,
    `[a]scale=${CW}:${CH}:force_original_aspect_ratio=increase:flags=bilinear,crop=${CW}:${CH},gblur=sigma=28,eq=brightness=-0.12:saturation=0.9,vignette=angle=PI/4[bg]`,
    `[b]scale=${fw}:${fh}:flags=lanczos,format=rgba,pad=${fw + 2 * bd}:${fh + 2 * bd}:${bd}:${bd}:color=white@0.6[fg]`,
    `[bg][fg]overlay=${x - bd}:${y - bd}:format=auto,setsar=1[v]`,
  ];
  await run(o.ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', path.resolve(o.panel), '-filter_complex', chain.join(';'), '-map', '[v]', '-frames:v', '1', path.resolve(o.out)], o.workDir);
  return { out: o.out, kind, share: f, dist: kind === 'tall' ? CH - H : CW - W };
}

/** The drawn part of a panel: edges that are mostly plain white or black (page gutter) left out. In panel pixels. */
async function pictureArea(ffmpeg, panel) {
  const { w, h } = await imageSize(ffmpeg, panel), all = { x: 0, y: 0, w, h }, W = 200, H = Math.max(2, Math.round((h * W) / w));
  const raw = await new Promise((resolve) => {
    const p = spawn(ffmpeg, ['-v', 'error', '-i', path.resolve(panel), '-vf', `scale=${W}:${H}:flags=area`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { windowsHide: true }), out = [];
    p.stdout.on('data', (d) => out.push(d)); p.on('close', () => resolve(Buffer.concat(out))); p.on('error', () => resolve(Buffer.alloc(0)));
  });
  if (raw.length < W * H) return all;
  const plain = (n, at) => { let c = 0; for (let i = 0; i < n; i++) { const v = at(i); if (v > 246 || v < 8) c++; } return c >= n * 0.7; };
  const col = (x) => plain(H, (y) => raw[y * W + x]), row = (y) => plain(W, (x) => raw[y * W + x]);
  const run1 = (n, test) => { let a = 0, b = 0; while (a < n * 0.3 && test(a)) a++; while (b < n * 0.3 && test(n - 1 - b)) b++; return [a ? a + 1 : 0, b ? b + 1 : 0]; };
  const [l, r] = run1(W, col), [t, b] = run1(H, row), k = w / W;
  return { x: Math.round(l * k), y: Math.round(t * k), w: Math.round(w - (l + r) * k), h: Math.max(2, Math.round(h - (t + b) * k)) };
}

/**
 * Two panels side by side (Dicky, 11 Dec 2026): each fills exactly half of the screen, edge to edge, cropped to fit.
 * A tall panel loses more at the bottom than at the top (heads are at the top). Returns the blurred backdrop the two
 * halves slide in over, and the two halves.
 */
async function composeSplit(o) {
  const W = o.width, H = o.height, hw = even(W / 2), name = o.out.replace(/\.png$/, '');
  const cropTo = async (panel) => { const a = await pictureArea(o.ffmpeg, panel); return `crop=${a.w}:${a.h}:${a.x}:${a.y},`; };
  const half = async (panel, out) => {
    await run(o.ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', path.resolve(panel), '-vf', `${await cropTo(panel)}scale=${hw}:${H}:force_original_aspect_ratio=increase:flags=lanczos,crop=${hw}:${H}:(iw-ow)/2:(ih-oh)*0.3,setsar=1`, '-frames:v', '1', path.resolve(out)], o.workDir);
    return out;
  };
  await run(o.ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', path.resolve(o.left), '-vf', `${background(W, H)},vignette=angle=PI/3.6,setsar=1`, '-frames:v', '1', path.resolve(o.out)], o.workDir);
  return { out: o.out, left: await half(o.left, `${name}-kiri.png`), right: await half(o.right, `${name}-kanan.png`) };
}
/**
 * Several panels in a row (Dicky, 13 Dec 2026): 3-5 panels share one screen, side by side in reading order from left
 * to right, all at the same height. They appear one at a time with their own narration and stay on screen.
 * rowHeight: the height they get on a W x H screen (0 when they do not fit).
 */
const ROW_GAP = 28;
function rowHeight(aspects, W, H) {
  const room = W * 0.95 - ROW_GAP * (aspects.length - 1);
  return Math.floor(Math.min(H * 0.86, room / aspects.reduce((s, a) => s + a, 0)) / 2) * 2;
}
async function composeRow(o) {
  const W = o.width, H = o.height, b = 3;
  const areas = [];
  for (const p of o.panels) areas.push(await pictureArea(o.ffmpeg, p));
  const h = rowHeight(areas.map((a) => a.w / a.h), W, H), ws = areas.map((a) => even((a.w / a.h) * h));
  let x = Math.round((W - ws.reduce((s, w) => s + w, 0) - ROW_GAP * (ws.length - 1)) / 2);
  const y = Math.round((H - h) / 2), slots = [], name = o.out.replace(/\.png$/, '');
  for (const [i, p] of o.panels.entries()) {
    const a = areas[i], file = `${name}-${i + 1}.png`;
    await run(o.ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', path.resolve(p), '-vf', `crop=${a.w}:${a.h}:${a.x}:${a.y},scale=${ws[i]}:${h}:flags=lanczos,format=rgba,pad=${ws[i] + 2 * b}:${h + 2 * b}:${b}:${b}:color=white@0.6,setsar=1`, '-frames:v', '1', path.resolve(file)], o.workDir);
    slots.push({ file, x: x - b, y: y - b, w: ws[i] + 2 * b, h: h + 2 * b });
    x += ws[i] + ROW_GAP;
  }
  await run(o.ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', path.resolve(o.panels[0]), '-vf', `${background(W, H)},vignette=angle=PI/3.6,setsar=1`, '-frames:v', '1', path.resolve(o.out)], o.workDir);
  return { out: o.out, slots };
}

/** A panel fits half a screen when its shape is near enough to 8:9, so cropping takes at most about a third. */
function fitsHalf(w, h) { return w / h > 0.667 && w / h < 1.3; }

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

module.exports = { rowHeight, composeRow, pictureArea, composeSplit, fitsHalf, composeScroll, longKind, composeFrame, composeSubtitle, composeTitleCard, imageSize, wrap, findFont };

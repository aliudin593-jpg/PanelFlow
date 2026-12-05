// Builds the final MP4 from still frames (one per panel), narration WAVs and
// optional background music, using a local ffmpeg binary. Pure Node: no
// Electron imports, so it can be tested from the command line.
const { spawn } = require('node:child_process');

// soft transitions only (hard slides / wipes looked stiff)
const TRANSITIONS = ['fade', 'smoothleft', 'smoothup', 'fadeblack', 'smoothright', 'fade', 'smoothdown'];

/** Slow camera moves on each still (Ken Burns), varied from panel to panel. */
const MOTIONS = ['zoomin', 'panright', 'zoomout', 'panup', 'zoomin', 'panleft', 'zoomout', 'pandown'];

/** ffmpeg filter for the camera move on a W x H still shown for L seconds. */
function motionFilter(kind, W, H, L, Z = 0.08) {
  const even = (e) => `trunc(${e}/2)*2`;
  const big = `scale=${even(W * (1 + Z))}:-2`;
  // eased progress 0..1 (smoothstep): the camera starts and settles gently instead of moving at a fixed speed
  const p = `min(t/${L.toFixed(3)},1)`;
  const e = `(${p}*${p}*(3-2*${p}))`;
  const ie = `(1-${e})`;
  switch (kind) {
    case 'zoomin': return `scale=w='${even(`${W}*(1+${Z}*${e})`)}':h=-2:eval=frame,crop=${W}:${H}`;
    case 'zoomout': return `scale=w='${even(`${W}*(1+${Z}*${ie})`)}':h=-2:eval=frame,crop=${W}:${H}`;
    case 'panright': return `${big},crop=${W}:${H}:x='(iw-${W})*${e}':y='(ih-${H})/2'`;
    case 'panleft': return `${big},crop=${W}:${H}:x='(iw-${W})*${ie}':y='(ih-${H})/2'`;
    case 'pandown': return `${big},crop=${W}:${H}:x='(iw-${W})/2':y='(ih-${H})*${e}'`;
    case 'panup': return `${big},crop=${W}:${H}:x='(iw-${W})/2':y='(ih-${H})*${ie}'`;
    default: return null;
  }
}

/**
 * Compute segment timings. Each segment is shown for `length` seconds and
 * overlaps the next one by `transition` seconds (xfade).
 * @param {{audioDuration?: number|null, minDuration?: number}[]} segments
 */
function planTimeline(segments, { transition = 0.5, speed = 1, tail = 0.4 } = {}) {
  const T = segments.length > 1 ? transition : 0;
  const plan = [];
  let start = 0;
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    const speech = s.audioDuration ? s.audioDuration / speed : 0;
    const base = speech > 0 ? speech + tail : Math.max(1, s.minDuration || 2);
    // leave room for the incoming and outgoing transition around the speech
    const length = base + (i > 0 ? T : 0) + (i < segments.length - 1 ? T : 0) * 0.5 + 0.0001;
    const audioStart = start + (i > 0 ? T : 0);
    plan.push({ index: i, start, length, audioStart });
    start = start + length - T;
  }
  const total = plan.length ? plan[plan.length - 1].start + plan[plan.length - 1].length : 0;
  return { plan, total, transition: T };
}

function atempoChain(speed) {
  // atempo accepts 0.5..2.0 per filter; chain for values outside that range
  const parts = [];
  let s = speed;
  while (s > 2) { parts.push('atempo=2.0'); s /= 2; }
  while (s < 0.5) { parts.push('atempo=0.5'); s /= 0.5; }
  if (Math.abs(s - 1) > 1e-3) parts.push(`atempo=${s.toFixed(4)}`);
  return parts;
}

/**
 * @param {object} job
 * @param {string} job.ffmpegPath
 * @param {string} job.outPath
 * @param {number} job.width
 * @param {number} job.height
 * @param {number} [job.fps]
 * @param {number} [job.speed]
 * @param {number} [job.transition]
 * @param {{framePath: string, audioPath?: string|null, audioDuration?: number|null, minDuration?: number}[]} job.segments
 * @param {string} [job.musicPath]
 * @param {number} [job.musicVolume]
 * @param {'Low'|'Medium'|'High'} [job.quality]
 */
function buildFfmpegArgs(job) {
  const fps = job.fps || 30;
  const speed = job.speed || 1;
  const { plan, total, transition: T } = planTimeline(job.segments, { transition: job.transition ?? 0.9, speed });
  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-progress', 'pipe:1'];
  const filters = [];

  job.segments.forEach((seg, i) => {
    args.push('-loop', '1', '-framerate', String(fps), '-t', plan[i].length.toFixed(3), '-i', seg.framePath);
  });
  let inputIndex = job.segments.length;

  // subtitles: separate still pictures, laid over AFTER the camera move so the text never moves
  const subIndex = {};
  job.segments.forEach((seg, i) => {
    if (!seg.subtitlePath) return;
    args.push('-loop', '1', '-framerate', String(fps), '-t', plan[i].length.toFixed(3), '-i', seg.subtitlePath);
    subIndex[i] = inputIndex++;
  });

  const audioLabels = [];
  job.segments.forEach((seg, i) => {
    if (!seg.audioPath) return;
    args.push('-i', seg.audioPath);
    const delay = Math.round(plan[i].audioStart * 1000);
    const chain = ['aresample=48000', 'aformat=channel_layouts=stereo', ...atempoChain(speed), `adelay=${delay}|${delay}`];
    filters.push(`[${inputIndex}:a]${chain.join(',')}[a${i}]`);
    audioLabels.push(`[a${i}]`);
    inputIndex++;
  });

  let musicIndex = null;
  if (job.musicPath) {
    args.push('-stream_loop', '-1', '-i', job.musicPath);
    musicIndex = inputIndex++;
  }

  // video: normalise every still, then chain xfades
  // (frames already carry the blurred full-screen background, so every panel fills 16:9)
  const motionOffset = job.motionOffset || 0;
  job.segments.forEach((seg, i) => {
    const fit = `scale=${job.width}:${job.height}:force_original_aspect_ratio=decrease,pad=${job.width}:${job.height}:(ow-iw)/2:(oh-ih)/2:color=0x12131a,setsar=1`;
    const kind = job.motion === false ? null : seg.motion || MOTIONS[(i + motionOffset) % MOTIONS.length];
    const move = kind ? motionFilter(kind, job.width, job.height, plan[i].length) : null;
    if (subIndex[i] === undefined) {
      filters.push(`[${i}:v]${fit}${move ? ',' + move + ',setsar=1' : ''},fps=${fps},format=yuv420p[v${i}]`);
    } else {
      const L = plan[i].length;
      const fadeIn = Math.min(0.4, L / 4), fadeOut = Math.min(0.35, L / 4);
      filters.push(`[${i}:v]${fit}${move ? ',' + move + ',setsar=1' : ''},fps=${fps}[m${i}]`);
      filters.push(`[${subIndex[i]}:v]format=rgba,fps=${fps},fade=t=in:st=${(i > 0 ? T * 0.5 : 0).toFixed(3)}:d=${fadeIn.toFixed(3)}:alpha=1,fade=t=out:st=${Math.max(0, L - (i < job.segments.length - 1 ? T : 0) - fadeOut).toFixed(3)}:d=${fadeOut.toFixed(3)}:alpha=1[s${i}]`);
      filters.push(`[m${i}][s${i}]overlay=0:0:format=auto,format=yuv420p[v${i}]`);
    }
  });
  let last = '[v0]';
  for (let i = 1; i < job.segments.length; i++) {
    const out = `[x${i}]`;
    const offset = (plan[i].start).toFixed(3);
    filters.push(`${last}[v${i}]xfade=transition=${TRANSITIONS[(i - 1 + motionOffset) % TRANSITIONS.length]}:duration=${T}:offset=${offset}${out}`);
    last = out;
  }
  const videoOut = last;

  // audio: narration mix (+ music)
  let audioOut;
  if (audioLabels.length) {
    filters.push(`${audioLabels.join('')}amix=inputs=${audioLabels.length}:normalize=0:duration=longest,apad[narr]`);
  } else {
    filters.push(`anullsrc=channel_layout=stereo:sample_rate=48000[narr]`);
  }
  audioOut = '[narr]';
  if (musicIndex !== null) {
    const vol = job.musicVolume ?? 0.3;
    filters.push(`[${musicIndex}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${vol}[mus]`);
    filters.push(`[narr][mus]amix=inputs=2:normalize=0:duration=first[mix]`);
    audioOut = '[mix]';
  }

  const crf = { Low: 28, Medium: 23, High: 18 }[job.quality || 'High'] ?? 20;
  args.push(
    '-filter_complex', filters.join(';'),
    '-map', videoOut, '-map', audioOut,
    '-t', total.toFixed(3),
    '-c:v', 'libx264', '-preset', 'medium', '-crf', String(crf), '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '192k',
    '-movflags', '+faststart',
    job.outPath,
  );
  return { args, total };
}

/** Runs ffmpeg; onProgress receives 0..1. */
// Windows limits a command line to ~32k characters: a long filter graph (many panels, long
// paths) goes into a file instead. ffmpeg >= 7 reads it with -/filter_complex, older ones with -filter_complex_script.
const ffVersion = new Map();
function ffmpegMajor(ffmpegPath) {
  if (!ffVersion.has(ffmpegPath)) {
    let v = 0;
    try { v = parseInt((/ffmpeg version n?(\d+)/.exec(require('node:child_process').execFileSync(ffmpegPath, ['-version'], { encoding: 'utf8', windowsHide: true })) || [])[1] || '0', 10); } catch { /* unknown */ }
    ffVersion.set(ffmpegPath, v);
  }
  return ffVersion.get(ffmpegPath);
}
function graphToFile(job, args) {
  const i = args.indexOf('-filter_complex');
  if (i < 0 || args.join(' ').length < 8000) return args;
  const file = job.outPath.replace(/\.[^.\\/]+$/, '') + '.filtergraph.txt';
  require('node:fs').writeFileSync(file, args[i + 1]);
  const out = [...args];
  if (ffmpegMajor(job.ffmpegPath) >= 7) out.splice(i, 2, '-/filter_complex', file);
  else out.splice(i, 2, '-filter_complex_script', file);
  return out;
}

function renderVideo(job, onProgress = () => {}) {
  const built = buildFfmpegArgs(job);
  const total = built.total;
  const args = graphToFile(job, built.args);
  return new Promise((resolve, reject) => {
    const proc = spawn(job.ffmpegPath, args, { windowsHide: true });
    let stderr = '';
    proc.stdout.on('data', (buf) => {
      const m = /out_time_(?:us|ms)=(\d+)/g;
      let match, latest = null;
      const text = buf.toString();
      while ((match = m.exec(text))) latest = Number(match[1]);
      if (latest !== null && total > 0) onProgress(Math.min(1, latest / 1e6 / total));
    });
    proc.stderr.on('data', (b) => { stderr += b.toString(); });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) { onProgress(1); resolve({ outPath: job.outPath, duration: total }); }
      else reject(new Error(`ffmpeg exited with ${code}: ${stderr.slice(-2000)}`));
    });
  });
}

function runFfmpeg(ffmpegPath, args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, args, { windowsHide: true });
    let stderr = '';
    proc.stderr.on('data', (b) => { stderr += b.toString(); });
    proc.on('error', reject);
    proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited with ${code}: ${stderr.slice(-2000)}`))));
  });
}

/**
 * Join parts rendered by renderVideo (same size/fps/codecs) into one MP4 without
 * re-encoding the picture, then lay background music over the whole thing.
 * Used to merge several chapters (e.g. 1-10) into one video.
 */
async function concatParts({ ffmpegPath, parts, outPath, workDir, musicPath, musicVolume }) {
  const fs = require('node:fs');
  const path = require('node:path');
  const list = path.join(workDir, 'parts.txt');
  fs.writeFileSync(list, parts.map((p) => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n') + '\n');
  const head = ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list];
  if (!musicPath) {
    await runFfmpeg(ffmpegPath, [...head, '-c', 'copy', '-movflags', '+faststart', outPath]);
    return;
  }
  const vol = musicVolume ?? 0.3;
  await runFfmpeg(ffmpegPath, [
    ...head, '-stream_loop', '-1', '-i', musicPath,
    '-filter_complex', `[1:a]aresample=48000,aformat=channel_layouts=stereo,volume=${vol}[mus];[0:a][mus]amix=inputs=2:normalize=0:duration=first[mix]`,
    '-map', '0:v', '-map', '[mix]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', outPath,
  ]);
}

module.exports = { graphToFile, planTimeline, buildFfmpegArgs, renderVideo, concatParts, motionFilter, TRANSITIONS, MOTIONS };

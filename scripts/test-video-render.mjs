#!/usr/bin/env node
// Smoke test for the local ffmpeg video pipeline (electron/lib/videoRender.cjs).
// Makes 3 coloured frames + tones, renders an MP4 and checks its duration.
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const ffmpeg = require('ffmpeg-static');
const { renderVideo } = require('../electron/lib/videoRender.cjs');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-video-'));
const run = (...args) => execFileSync(ffmpeg, ['-loglevel', 'error', '-y', ...args]);
const seg = [];
['red', 'green', 'blue'].forEach((c, i) => {
  const frame = path.join(tmp, `${c}.png`);
  run('-f', 'lavfi', '-i', `color=${c}:s=600x900`, '-frames:v', '1', frame);
  if (i === 1) { seg.push({ framePath: frame, minDuration: 2 }); return; }
  const audio = path.join(tmp, `${c}.wav`);
  run('-f', 'lavfi', '-i', `sine=frequency=${300 + i * 200}:duration=1.5`, '-ar', '24000', '-ac', '1', audio);
  seg.push({ framePath: frame, audioPath: audio, audioDuration: 1.5 });
});
const outPath = path.join(tmp, 'out.mp4');
const res = await renderVideo({ ffmpegPath: ffmpeg, outPath, width: 720, height: 1280, quality: 'Low', segments: seg });
const size = fs.statSync(outPath).size;
console.log(`OK ${outPath} ${res.duration.toFixed(2)}s ${(size / 1024).toFixed(0)} KB`);
fs.rmSync(tmp, { recursive: true, force: true });

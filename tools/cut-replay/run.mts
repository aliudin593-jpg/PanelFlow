// Offline harness: replays the Gaya Saya pipeline (suggestCutsLocal) on Dicky's saved pages and scores it against his final cuts.
// usage: node run.mts [profile.json] [--refine '{"...":..}'] [--dump pages.txt]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as CL from './cl.ts';

const DS = 'D:/Project/PanelFlow/.belajar-potong';
const CACHE = path.join(import.meta.dirname, 'cache');
fs.mkdirSync(CACHE, { recursive: true });

export function raster(rec: any, targetW = 300, maxH = 9000) {
  let W = Math.min(targetW, rec.pageWidth);
  let H = Math.round(rec.pageHeight * (W / rec.pageWidth));
  if (H > maxH) { W = Math.max(50, Math.round(W * maxH / H)); H = maxH; }
  const f = path.join(CACHE, `${rec.pageHash}_${W}x${H}.raw`);
  if (!fs.existsSync(f)) {
    const buf = execFileSync('ffmpeg', ['-v', 'error', '-i', path.join(DS, rec.pageFile), '-vf', `scale=${W}:${H}:flags=bilinear`, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { maxBuffer: 1 << 30 });
    fs.writeFileSync(f, buf);
  }
  const d = fs.readFileSync(f);
  const lum = new Uint8Array(W * H), sat = new Uint8Array(W * H);
  for (let i = 0, p = 0; p < W * H; i += 4, p++) {
    const r = d[i], g = d[i + 1], b = d[i + 2], a = d[i + 3];
    if (a < 10) { lum[p] = 255; sat[p] = 0; continue; }
    lum[p] = (r * 299 + g * 587 + b * 114) / 1000;
    sat[p] = Math.max(r, g, b) - Math.min(r, g, b);
  }
  return { W, H, lum, sat };
}

export function loadPages() {
  const recs = fs.readFileSync(path.join(DS, 'cuts.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  return CL.latestPerPage(recs).filter((r: any) => r.mode !== 'single' && r.pageFile && fs.existsSync(path.join(DS, r.pageFile)))
    .sort((a: any, b: any) => (a.createdAt < b.createdAt ? -1 : 1));
}

export function pipeline(profile: any, rec: any, r: any, refine?: any) {
  const H = CL.__h as any;
  const params = (rec.category && profile.params[rec.category]) || profile.params['*'];
  const cut = H.cutWithIntegral(H.inkIntegral(r, params.bgLight, params.darkGutters), params);
  const small = H.shrinkRaster(r, 120);
  const boxes = H.adjustEdges(small, H.refineBoxes(small, cut, refine ?? profile.refine), profile.edges);
  return H.filterRejected(profile.reject, r, boxes);
}

export function stats(pred: any[], truth: any[]) {
  const m = CL.matchBoxes(pred, truth, 0.3);
  const kept = m.filter((x: any) => x.iou >= 0.9).length;
  return { score: CL.pageScore(pred, truth), kept, adjusted: m.length - kept, removed: pred.length - m.length, added: truth.length - m.length, n: pred.length };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const profile = JSON.parse(fs.readFileSync(args[0] && !args[0].startsWith('--') ? args[0] : path.join(DS, 'style-profile.json'), 'utf8'));
  const vi = args.indexOf('--variants');
  const pages = loadPages();
  if (vi >= 0) {
    const variants = JSON.parse(fs.readFileSync(args[vi + 1], 'utf8'));
    const rs = pages.map((rec: any) => raster(rec));
    for (const v of variants) {
      const refine = { ...profile.refine, ...v };
      let sc = 0, kept = 0, n = 0, del = 0, add = 0;
      pages.forEach((rec: any, i: number) => { const s = stats(pipeline(profile, rec, rs[i], refine), rec.boxes); sc += s.score; kept += s.kept; n += s.n; del += s.removed; add += s.added; });
      console.log(`${JSON.stringify(v)} score ${(sc / pages.length).toFixed(4)} kept ${kept}/${n} (${(100 * kept / n).toFixed(1)}%) del ${del} add ${add}`);
    }
    process.exit(0);
  }
  const refine = undefined;
  const tot = { score: 0, kept: 0, adjusted: 0, removed: 0, added: 0, n: 0, pages: 0 };
  const rows: string[] = [];
  for (const rec of pages) {
    const r = raster(rec);
    const s = stats(pipeline(profile, rec, r, refine), rec.boxes);
    tot.pages++; for (const k of ['score', 'kept', 'adjusted', 'removed', 'added', 'n'] as const) tot[k] += s[k];
    rows.push(`${rec.chapterName} p${rec.pageIndex} ${s.score.toFixed(3)} kept ${s.kept}/${s.n} adj ${s.adjusted} del ${s.removed} add ${s.added}`);
  }
  const di = args.indexOf('--dump'); if (di >= 0) fs.writeFileSync(args[di + 1], rows.join('\n'));
  console.log(`pages ${tot.pages} score ${(tot.score / tot.pages).toFixed(4)} kept ${tot.kept}/${tot.n} (${(100 * tot.kept / tot.n).toFixed(1)}%) adj ${tot.adjusted} del ${tot.removed} add ${tot.added}`);
}

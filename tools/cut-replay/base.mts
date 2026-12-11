// score per period + seams + missed panels, with profile file argument
import fs from 'node:fs';
import { raster, loadPages, pipeline, stats } from './run.mts';
const prof = JSON.parse(fs.readFileSync(process.env.PROF || 'D:/Project/PanelFlow/.belajar-potong/style-profile.json', 'utf8'));
export function report(P: any[], pipe: (rec: any, r: any) => any[], label = '') {
  for (const [lo, hi] of [[1, 31], [32, 56], [57, 99]]) {
    const t = { n: 0, score: 0, kept: 0, pred: 0, del: 0, add: 0, truth: 0, miss: 0, seam: 0, good: 0, bad: 0 }; const missed: string[] = [];
    for (const { rec, r } of P) {
      const c = +(rec.chapterName.match(/\d+/) || [0])[0]; if (c < lo || c > hi) continue;
      const pred = pipe(rec, r), s = stats(pred, rec.boxes), k = rec.pageHeight / rec.pageWidth;
      t.n++; t.score += s.score; t.kept += s.kept; t.pred += s.n; t.del += s.removed; t.add += s.added; t.truth += rec.boxes.length;
      for (const b of rec.boxes) { let cov = 0; for (const p of pred) cov += Math.max(0, Math.min(b.y + b.h, p.y + p.h) - Math.max(b.y, p.y)) * Math.max(0, Math.min(b.x + b.w, p.x + p.w) - Math.max(b.x, p.x)); if (cov < 0.3 * b.h * b.w) { t.miss++; missed.push(`${c}p${rec.pageIndex}@${b.y.toFixed(3)}`); } }
      const q = [...pred].sort((a, b) => a.y - b.y);
      for (let i = 0; i + 1 < q.length; i++) { const y = q[i].y + q[i].h; if (Math.abs(y - q[i + 1].y) * k > 0.02) continue; t.seam++; const d = Math.min(...rec.boxes.flatMap((b: any) => [b.y, b.y + b.h]).map((e: number) => Math.abs(e - y) * k)); if (d < 0.04) t.good++; else if (rec.boxes.some((b: any) => b.y * k + .04 < y * k && (b.y + b.h) * k - .04 > y * k)) t.bad++; }
    }
    console.log(`${label} Ch${lo}-${hi}: skor ${(t.score / t.n).toFixed(4)} pas ${t.kept}/${t.pred} salah-ambil ${t.del} kurang ${t.add} | terlewat ${t.miss}/${t.truth} | sambungan ${t.seam}: benar ${t.good} salah ${t.bad}`);
    if (process.env.V) console.log('   ' + missed.join(' '));
  }
}
if (import.meta.main) { const P = loadPages().filter((r: any) => r.titleName.startsWith('Barb')).map((rec: any) => ({ rec, r: raster(rec) })); console.log(P.length); report(P, (rec, r) => pipeline(prof, rec, r)); }

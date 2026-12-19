// full Gaya Saya pipeline (as suggestCutsLocal) on every saved page vs Dicky's final boxes. node full.mts out.json [compare.json]
import fs from 'node:fs'; import * as CL from './cl.ts'; import { raster, stats } from './run.mts'; const H = CL.__h as any;
if (process.env.FIX) H.__fix ? 0 : 0; (CL as any).__fix(JSON.parse(process.env.FIX || '{}'));
const DS = 'D:/Project/PanelFlow/.belajar-potong/'; const prof = JSON.parse(fs.readFileSync(DS + 'style-profile.json', 'utf8'));
const recs = CL.latestPerPage(fs.readFileSync(DS + 'cuts.jsonl', 'utf8').trim().split('\n').map((l) => JSON.parse(l))).filter((r: any) => !process.env.ONLY || process.env.ONLY.split(',').includes(`${r.titleName.slice(0, 14)}|${r.chapterName}|p${r.pageIndex}`)).filter((r: any) => r.mode !== 'single' && r.pageFile && fs.existsSync(DS + r.pageFile));
const out: any = {}; const T: any = {};
for (const rec of recs) { const r = raster(rec), p = prof.params[rec.category] || prof.params['*'];
  let fin: any[] = [];
  if (!H.isSiteCard(r, { x: 0, y: 0, w: 1, h: 1, order: 0 })) { const cut = H.cutWithIntegral(H.inkIntegral(r, p.bgLight, p.darkGutters), p); const sm = H.shrinkRaster(r, 120); fin = H.trimSiteMarks(r, H.filterRejected(prof.reject, r, H.adjustEdges(sm, H.refineBoxes(sm, cut, prof.refine), prof.edges), sm)); }
  const s = stats(fin, rec.boxes); const key = `${rec.titleName.slice(0, 14)}|${rec.chapterName}|p${rec.pageIndex}`; out[key] = { ...s, boxes: fin.map((b: any) => [b.x, b.y, b.w, b.h].map((v) => +v.toFixed(4))) };
  const t = (T[rec.titleName.slice(0, 14)] ??= { pages: 0, score: 0, kept: 0, n: 0, del: 0, add: 0 }); t.pages++; t.score += s.score; t.kept += s.kept; t.n += s.n; t.del += s.removed; t.add += s.added; }
fs.writeFileSync(process.argv[2], JSON.stringify(out));
let all = { pages: 0, score: 0, kept: 0, n: 0, del: 0, add: 0 } as any; for (const [k, t] of Object.entries<any>(T)) { console.log(k.padEnd(15), `pages ${t.pages} score ${(t.score / t.pages).toFixed(4)} kept ${t.kept}/${t.n} del ${t.del} add ${t.add}`); for (const q in all) all[q] += t[q]; }
console.log('SEMUA'.padEnd(15), `pages ${all.pages} score ${(all.score / all.pages).toFixed(4)} kept ${all.kept}/${all.n} del ${all.del} add ${all.add}`);
if (process.argv[3]) { const old = JSON.parse(fs.readFileSync(process.argv[3], 'utf8')); const ch = Object.keys(out).filter((k) => old[k] && Math.abs(old[k].score - out[k].score) > 0.001).map((k) => [k, out[k].score - old[k].score] as [string, number]).sort((a, b) => a[1] - b[1]);
  console.log('lebih buruk:', ch.filter((c) => c[1] < 0).map((c) => `${c[0]} ${c[1].toFixed(3)}`).join(' | ')); console.log('lebih baik:', ch.filter((c) => c[1] > 0).length, 'halaman, +', ch.filter((c) => c[1] > 0).reduce((s, c) => s + c[1], 0).toFixed(2)); }

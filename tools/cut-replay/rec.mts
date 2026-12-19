// record every box the learned rules want to drop + his verdict -> guard.json (features, keep, chapter, rule)
import fs from 'node:fs'; import * as CL from './cl.ts'; import { raster, loadPages, pipeline } from './run.mts';
const H = CL.__h as any; const prof = JSON.parse(fs.readFileSync('D:/Project/PanelFlow/.belajar-potong/style-profile.json', 'utf8'));
const ov = (p: any, t: any) => Math.max(0, Math.min(t.y + t.h, p.y + p.h) - Math.max(t.y, p.y)) * Math.max(0, Math.min(t.x + t.w, p.x + p.w) - Math.max(t.x, p.x));
let cur: any; const out: any[] = [];
H.MODELS.looksKept = (r: any, b: any, rule: string) => { const f = H.pictureFeatures(r, b); if (!f) return false; let c = 0, best = 0; for (const t of cur.boxes) { c += ov(b, t); best = Math.max(best, ov(b, t) / (t.w * t.h)); } const q = c / (b.w * b.h); out.push({ f, rule, c: +cur.chapterName.match(/\d+/)[0], keep: q > 0.5 && best > 0.3 ? 1 : q < 0.2 ? 0 : -1 }); return false; };
const prof2 = JSON.parse(fs.readFileSync('prof-belajar.json', 'utf8'));
for (const rec of loadPages().filter((r: any) => r.titleName.startsWith('Barb'))) { cur = rec; const r = raster(rec); pipeline(prof, rec, r); pipeline(prof2, rec, r); }
fs.writeFileSync('guard.json', JSON.stringify(out)); const t: any = {}; for (const o of out) { t[o.rule] ??= [0, 0, 0]; t[o.rule][o.keep + 1]++; } console.log('rule: [?, sampah, simpan]', JSON.stringify(t));

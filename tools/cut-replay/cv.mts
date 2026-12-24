// fair replay: models fitted without the chapter under test. variants: keepAt, seamAt, seamEase, maxAspect
import fs from 'node:fs'; import * as CL from './cl.ts'; import { raster, loadPages } from './run.mts'; import { report } from './base.mts';
const H = CL.__h as any; const prof = JSON.parse(fs.readFileSync(process.env.PROF || 'D:/Project/PanelFlow/.belajar-potong/style-profile.json', 'utf8'));
const G = JSON.parse(fs.readFileSync('guard-folds.json', 'utf8')), S = JSON.parse(fs.readFileSync('seam-folds.json', 'utf8'));
const g = prof.params['*'];
const P = loadPages().filter((r: any) => r.titleName.startsWith('Barb')).map((rec: any) => { const r = raster(rec); const card = H.isSiteCard(r, { x: 0, y: 0, w: 1, h: 1, order: 0 }); return { rec, r, card, f: +rec.chapterName.match(/\d+/)[0] % 6, sm: H.shrinkRaster(r, 120), cut: card ? [] : H.cutWithIntegral(H.inkIntegral(r, g.bgLight, g.darkGutters), g) }; });
console.log('halaman dikenali kartu situs', P.filter((p: any) => p.card).length, 'di antaranya dia simpan kotaknya:', P.filter((p: any) => p.card && p.rec.boxes.length).map((p: any) => p.rec.chapterName + ' p' + p.rec.pageIndex).join(', '));
let cards = 0; for (const p of P) for (const b of p.rec.boxes) if (!p.card && H.isSiteCard(p.r, b)) { cards++; console.log('  SALAH: panel dianggap kartu', p.rec.chapterName, p.rec.pageIndex, b.y); }
for (const v of JSON.parse(process.argv[2] || '[{}]')) {
  Object.assign(H.MODELS, { keepAt: 0.4, seamAt: 0.5, seamEase: 0.4 }, v);
  report(P, (rec: any) => { const p = P.find((q: any) => q.rec === rec); if (p.card) return []; H.MODELS.guard = G[p.f]; H.MODELS.seam = S[p.f]; return H.filterRejected(prof.reject, p.r, H.refineBoxes(p.sm, p.cut, { ...prof.refine, ...(v.rp || {}) }), p.sm); }, JSON.stringify(v));
}

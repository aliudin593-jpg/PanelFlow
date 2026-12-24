// what the profile becomes when he presses Belajar with this version (same steps as trainCutStyle, base cut params kept)
import fs from 'node:fs'; import * as CL from './cl.ts'; import { raster, loadPages } from './run.mts';
const H = CL.__h as any; const DS = 'D:/Project/PanelFlow/.belajar-potong/'; const prof = JSON.parse(fs.readFileSync(DS + 'style-profile.json', 'utf8')), gp = prof.params['*'];
const recs = fs.readFileSync(DS + 'cuts.jsonl', 'utf8').trim().split('\n').map((l) => JSON.parse(l)); const s = loadPages().slice(-180);
const prep = s.map((rec: any) => { const r = raster(rec); return { rec, r, ex: H.rejectExamplesOf(rec, r) }; }); const ins = new Set(s.map((p: any) => p.id));
const older = recs.filter((r: any) => !ins.has(r.id) && r.editStats?.removed > 0 && r.suggestion?.boxes.length && fs.existsSync(DS + r.pageFile)).slice(-300);
for (const rec of older) { const ex = H.rejectExamplesOf(rec, raster(rec)).filter((e: any) => e.del); if (ex.length) prep.push({ rec, ex } as any); }
prep.forEach((p: any, i: number) => p.ex.forEach((e: any) => { e.p = i; }));
prof.reject = H.buildRejectModel(prep.flatMap((p: any) => p.ex)); console.log(JSON.stringify(H.tuneReject(prof.reject)), JSON.stringify(prof.reject.params), JSON.stringify(prof.reject.balloon));
const set = prep.filter((p: any) => p.r && p.rec.boxes.length).slice(-144).map((p: any) => ({ r: H.shrinkRaster(p.r, 120), truth: p.rec.boxes, base: p.rec.suggestion?.boxes.length ? p.rec.suggestion.boxes : H.cutWithIntegral(H.inkIntegral(p.r, gp.bgLight, gp.darkGutters), gp) }));
const t = H.tuneRefine(set); prof.refine = t.params; console.log(JSON.stringify(t)); fs.writeFileSync('prof-belajar.json', JSON.stringify(prof));

import fs from 'node:fs'; import * as CL from './cl.ts'; import { raster, loadPages } from './run.mts';
const H = CL.__h as any; const prof = JSON.parse(fs.readFileSync('D:/Project/PanelFlow/.belajar-potong/style-profile.json', 'utf8'));
// row features on the 120px raster
export function seamRows(r: any, b: any) {
  const x0 = Math.max(0, Math.floor(b.x * r.W)), x1 = Math.min(r.W, Math.ceil((b.x + b.w) * r.W)), y0 = Math.max(0, Math.round(b.y * r.H)), y1 = Math.min(r.H, Math.round((b.y + b.h) * r.H));
  const n = y1 - y0, w = x1 - x0, L = r.lum, S = r.sat, W = r.W; const at = (x: number, j: number) => L[(y0 + j) * W + x];
  const step = new Float64Array(n), wide = new Float64Array(n), cross = new Float64Array(n), white = new Float64Array(n), edge = new Float64Array(n), mL = new Float64Array(n + 1), mS = new Float64Array(n + 1), mE = new Float64Array(n + 1);
  for (let j = 0; j < n; j++) { let e = 0, wh = 0, sl = 0, ss = 0; for (let x = x0; x < x1; x++) { const l = at(x, j); sl += l; ss += S[(y0 + j) * W + x]; if (l > 235) wh++; if (x + 1 < x1 && Math.abs(l - at(x + 1, j)) > 22) e++; }
    edge[j] = e / w; white[j] = wh / w; mL[j + 1] = mL[j] + sl / w; mS[j + 1] = mS[j] + ss / w; mE[j + 1] = mE[j] + e / w;
    if (j >= 2 && j < n - 2) { let s = 0, c = 0, k = 0; for (let x = x0; x < x1; x++) { const d = Math.abs(at(x, j - 1) - at(x, j + 1)); s += d; if (d > 18) k++; if (x + 1 < x1) { const a = at(x + 1, j - 2) - at(x, j - 2), z = at(x + 1, j + 2) - at(x, j + 2); if (Math.abs(a) > 22 && Math.abs(z) > 22 && a * z > 0) c++; } } step[j] = s / w / 64; wide[j] = k / w; cross[j] = c / w; } }
  const band = (m: Float64Array, a: number, z: number) => { a = Math.max(0, a); z = Math.min(n, z); return z > a ? (m[z] - m[a]) / (z - a) : 0; };
  // longest unbroken horizontal edge, and colour mix (8 brightness x 3 colour steps) above vs below
  const run = new Float64Array(n), dark = new Float64Array(n); const HB = 24, cum = new Float32Array((n + 1) * HB);
  for (let j = 0; j < n; j++) { let best = 0, cur = 0, miss = 0, dk = 0; for (let x = x0; x < x1; x++) { const l = at(x, j); cum[(j + 1) * HB + (l >> 5) * 3 + Math.min(2, S[(y0 + j) * W + x] >> 5)] += 1 / w; if (j >= 1 && j < n - 1) { const d = Math.abs(at(x, j - 1) - at(x, j + 1)), t = Math.min(at(x, j - 1), at(x, j + 1)) - l; if (t > 25) dk++; if (d > 14 || t > 25) { cur++; miss = 0; } else if (++miss > 2) cur = 0; if (cur > best) best = cur; } } run[j] = best / w; dark[j] = dk / w; for (let k = 0; k < HB; k++) cum[(j + 1) * HB + k] += cum[j * HB + k]; }
  const hd = (j: number, q: number) => { const a0 = Math.max(0, j - 1 - q), a1 = Math.max(a0 + 1, j - 1), z0 = Math.min(n - 1, j + 2), z1 = Math.min(n, Math.max(z0 + 1, j + 2 + q)); let d = 0; for (let k = 0; k < HB; k++) d += Math.abs((cum[a1 * HB + k] - cum[a0 * HB + k]) / (a1 - a0) - (cum[z1 * HB + k] - cum[z0 * HB + k]) / (z1 - z0)); return d / 2; };
  const B = Math.round(w * 0.15), B2 = Math.round(w * 0.45), out: number[][] = [];
  for (let j = 0; j < n; j++) { let avg = 0, k = 0; for (let i = Math.max(0, j - 8); i <= Math.min(n - 1, j + 8); i++) if (Math.abs(i - j) > 2) { avg += wide[i]; k++; } avg /= k || 1;
    out.push([step[j], wide[j], wide[j] - avg, cross[j], white[j], edge[j], Math.abs(band(mL, j - B, j - 1) - band(mL, j + 2, j + B)) / 64, Math.abs(band(mS, j - B, j - 1) - band(mS, j + 2, j + B)) / 64, Math.abs(band(mE, j - B, j - 1) - band(mE, j + 2, j + B)) * 4, Math.abs(band(mL, j - B2, j - 1) - band(mL, j + 2, j + B2)) / 64, Math.max(...[-1, 0, 1].map((o) => white[j + o] || 0)) > 0.85 ? 1 : 0, wide[j] * wide[j], Math.min(band(mE, j - 4, j - 1), band(mE, j + 2, j + 5)) * 4, run[j], Math.max(run[j - 1] || 0, run[j], run[j + 1] || 0), dark[j], hd(j, 5), hd(j, 18), hd(j, 54), band(mE, j - 18, j - 1), band(mE, j + 2, j + 19), band(mL, j - 18, j - 1) / 255, band(mL, j + 2, j + 19) / 255, Math.max(...[-4, -3, -2, 2, 3, 4].map((o) => wide[j + o] || 0)), white[j - 4] || 0, white[j + 4] || 0]); }
  return { y0, n, w, f: out };
}
if (import.meta.main) {
  const X: number[][] = [], Y: number[] = [], G: number[] = []; const tall: any[] = [];
  for (const rec of loadPages().filter((r: any) => r.titleName.startsWith('Barb') && r.boxes.length)) { const r = raster(rec), g = prof.params['*'], sm = H.shrinkRaster(r, 120), c = +rec.chapterName.match(/\d+/)[0];
    const cut = H.cutWithIntegral(H.inkIntegral(r, g.bgLight, g.darkGutters), g).flatMap((b: any) => H.refineOne(sm, b, { ...prof.refine, maxAspect: 0 }));
    const T = [...rec.boxes].sort((a: any, b: any) => a.y - b.y);
    for (const b of cut) { const s = seamRows(sm, b); if (s.n < 1.5 * s.w) continue; const px = (y: number) => y * sm.H - s.y0;
      const inT = T.filter((t: any) => px(t.y + t.h) > 4 && px(t.y) < s.n - 4); if (!inT.length) continue;
      const lab: number[] = []; for (let j = 0; j < s.n; j++) { let l = -1; const ed = inT.flatMap((t: any) => [px(t.y), px(t.y + t.h)]).filter((e) => e > 0.3 * s.w && e < s.n - 0.3 * s.w); if (ed.some((e) => Math.abs(e - j) <= 1.5)) l = 1; else if (inT.some((t: any) => j > px(t.y) + 0.12 * s.w && j < px(t.y + t.h) - 0.12 * s.w)) l = 0; lab.push(l); if (l === 1 || (l === 0 && j % 4 === 0)) { X.push(s.f[j]); Y.push(l); G.push(c); } }
      if (s.n > 3 * s.w) tall.push({ c, id: `${c}p${rec.pageIndex}@${b.y.toFixed(3)}`, s, ok: lab }); } }
  console.log('baris', X.length, 'positif', Y.filter(Boolean).length, 'kotak tinggi', tall.length);
  fs.writeFileSync('seam.json', JSON.stringify({ X, Y, G, tall: tall.map((t) => ({ c: t.c, id: t.id, n: t.s.n, w: t.s.w, f: t.s.f.map((r: number[]) => r.map((v) => +v.toFixed(3))), lab: t.ok })) }));
}

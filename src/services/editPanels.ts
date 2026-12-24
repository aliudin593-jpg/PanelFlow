// "Edit potongan": find where every saved panel sits on the chapter's joined pages, so the cutter
// can show the saved boxes again. Panels are exact crops of the strip, so they are found by
// matching; the hit is then sharpened to the exact pixel.
import { locate, toGray, loadImage, type PageCache } from './folderLearning';
import type { StripLayout, Box } from './stitch';

type Gray = ReturnType<typeof toGray>;
interface Win { cache: PageCache; full: Gray; top: number }

/** A canvas higher than this stays blank in Chromium; pages of 15000 px are normal. */
const MAX_CANVAS = 32000;
/** mean grey difference: below SURE it is the panel itself, above MAYBE it is something else */
const SURE = 4, MAYBE = 14;

/** A stretch of the strip as one picture (a panel may run over a page border). Only the grey copies are kept. */
async function windowOf(layout: StripLayout, top: number, height: number): Promise<Win> {
  const c = document.createElement('canvas');
  c.width = Math.round(layout.width); c.height = Math.round(height);
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  for (const p of layout.pages) {
    if (p.top + p.height <= top || p.top >= top + height) continue;
    ctx.drawImage(await loadImage(p.url), 0, p.top - top, c.width, p.height);
  }
  const pic = c as unknown as HTMLImageElement;
  const W = c.width, H = c.height;
  const win: Win = {
    cache: { img: { naturalWidth: W, naturalHeight: H } as HTMLImageElement, url: '', coarse: toGray(pic, 120, H * 120 / W), fine: toGray(pic, 480, H * 480 / W) },
    full: toGray(pic, W, H), top,
  };
  c.width = c.height = 0;
  return win;
}

/** Best exact position within a few pixels of (x, y), with its mean grey difference. */
function sharpen(page: Gray, tpl: Gray, x: number, y: number) {
  const { W, H } = tpl;
  const sx = Math.max(1, Math.floor(W / 90)), sy = Math.max(1, Math.floor(H / 90));
  const n = Math.ceil((W - 1) / sx) * Math.ceil((H - 1) / sy) || 1;
  let best = Infinity, bx = x, by = y;
  for (let dy = -6; dy <= 6; dy++) for (let dx = -6; dx <= 6; dx++) {
    const ox = x + dx, oy = y + dy;
    if (ox < 0 || oy < 0 || ox + W > page.W || oy + H > page.H) continue;
    let e = 0;
    for (let j = 1; j < H && e < best; j += sy) for (let m = 1; m < W; m += sx) e += Math.abs(page.g[(oy + j) * page.W + ox + m] - tpl.g[j * W + m]);
    if (e < best) { best = e; bx = ox; by = oy; }
  }
  return { x: bx, y: by, err: best / n };
}

export interface Located { index: number; box: Box; err: number }

/** Position of every panel on the strip; `missing` = indexes of panels that are not on these pages. */
export async function locatePanels(layout: StripLayout, panels: string[], onPanel?: (i: number) => void) {
  const found: Located[] = [];
  const missing: number[] = [];
  const imgs = [];
  for (const p of panels) imgs.push(await loadImage(p));
  // overlapping windows, so that every panel lies whole inside at least one of them
  const tallest = Math.min(MAX_CANVAS, Math.max(...imgs.map((i) => i.naturalHeight)) + 16);
  const size = Math.min(MAX_CANVAS, Math.max(16000, tallest * 2));
  const step = Math.max(500, size - tallest);
  const tops: number[] = [];
  for (let t = 0; ; t += step) { tops.push(t); if (t + size >= layout.height) break; }
  const memo = new Map<number, Win>();
  let at = 0;
  for (let i = 0; i < imgs.length; i++) {
    onPanel?.(i);
    const panel = imgs[i], pw = panel.naturalWidth, ph = panel.naturalHeight;
    const tpl = toGray(panel, pw, ph);
    let best: (Located & { win: number }) | null = null;
    // the previous panel's stretch first, then onwards; the rest only when nothing fits exactly
    for (let k = 0; k < tops.length; k++) {
      const s = (at + k) % tops.length;
      if (!memo.has(s)) memo.set(s, await windowOf(layout, tops[s], Math.min(size, layout.height - tops[s])));
      const w = memo.get(s)!;
      const hit = locate(w.cache, panel);
      if (!hit) continue;
      const { W, H } = w.full;
      if (Math.abs(hit.w * W - pw) > 1.5 || Math.abs(hit.h * H - ph) > 1.5) continue; // only exact-size crops
      const p = sharpen(w.full, tpl, Math.round(hit.x * W), Math.round(hit.y * H));
      if (p.err < (best?.err ?? MAYBE)) {
        best = { index: i, win: s, err: p.err, box: { x: (p.x / W) * 1000, width: (pw / W) * 1000, y: ((w.top + p.y) / layout.height) * 1000, height: (ph / layout.height) * 1000 } };
      }
      if (best && best.err < SURE) break;
    }
    if (best) { found.push({ index: i, box: best.box, err: best.err }); at = best.win; } else missing.push(i);
    await new Promise((r) => setTimeout(r, 0)); // keep the UI responsive
  }
  return { found, missing };
}

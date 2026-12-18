// "Edit potongan": find where every saved panel sits on the chapter's joined pages, so the cutter
// can show the saved boxes again. Panels are exact crops of the strip, so they are found by
// matching; the hit is then sharpened to the exact pixel.
import { locate, toGray, loadImage, type PageCache } from './folderLearning';
import type { StripLayout, Box } from './stitch';

/** `count` pages from `first`, as one picture at strip width (a panel may run over a page border). */
async function windowOf(layout: StripLayout, first: number, count: number) {
  const pages = layout.pages.slice(first, first + count);
  const top = pages[0].top, height = pages.reduce((h, p) => h + p.height, 0);
  const c = document.createElement('canvas');
  c.width = Math.round(layout.width); c.height = Math.round(height);
  const ctx = c.getContext('2d')!;
  for (const p of pages) ctx.drawImage(await loadImage(p.url), 0, p.top - top, c.width, p.height);
  const url = c.toDataURL('image/png');
  const cache: PageCache = { url, img: await loadImage(url) };
  return { cache, top, height: c.height };
}

export async function locatePanels(layout: StripLayout, panels: string[], onPanel?: (i: number) => void) {
  const boxes: Box[] = [];
  const missing: number[] = [];
  const n = layout.pages.length;
  let at = 0;
  for (const count of [2, 5]) {
    const todo = count === 2 ? panels.map((_, i) => i) : missing.splice(0);
    if (!todo.length) break;
    const memo = new Map<number, Awaited<ReturnType<typeof windowOf>> & { full?: ReturnType<typeof toGray> }>();
    const starts = Math.max(1, n - count + 1);
    for (const i of todo) {
      onPanel?.(i);
      const panel = await loadImage(panels[i]);
      let found = false;
      for (let k = 0; k < starts && !found; k++) {
        const s = (at + k) % starts;
        if (!memo.has(s)) memo.set(s, await windowOf(layout, s, Math.min(count, n - s)));
        const w = memo.get(s)!;
        const hit = locate(w.cache, panel);
        if (!hit) continue;
        const W = w.cache.img.naturalWidth, H = w.cache.img.naturalHeight;
        let x = Math.round(hit.x * W), y = Math.round(hit.y * H);
        const pw = Math.round(hit.w * W), ph = Math.round(hit.h * H);
        // sharpen: the coarse search is only good to a few pixels
        if (pw === panel.naturalWidth && ph === panel.naturalHeight) {
          w.full ||= toGray(w.cache.img, W, H);
          const tpl = toGray(panel, pw, ph);
          let best = Infinity, bx = x, by = y;
          const sx = Math.max(1, Math.floor(pw / 90)), sy = Math.max(1, Math.floor(ph / 90));
          for (let dy = -6; dy <= 6; dy++) for (let dx = -6; dx <= 6; dx++) {
            const ox = x + dx, oy = y + dy;
            if (ox < 0 || oy < 0 || ox + pw > W || oy + ph > H) continue;
            let e = 0;
            for (let j = 1; j < ph && e < best; j += sy) for (let m = 1; m < pw; m += sx) e += Math.abs(w.full.g[(oy + j) * W + ox + m] - tpl.g[j * pw + m]);
            if (e < best) { best = e; bx = ox; by = oy; }
          }
          x = bx; y = by;
        }
        boxes.push({ x: (x / W) * 1000, width: (pw / W) * 1000, y: ((w.top + y) / layout.height) * 1000, height: (ph / layout.height) * 1000 });
        at = s; found = true;
      }
      if (!found) missing.push(i);
      await new Promise((r) => setTimeout(r, 0)); // keep the UI responsive
    }
  }
  return { boxes, missing };
}

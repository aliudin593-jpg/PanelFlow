// Pages of a chapter shown as one long strip, top to bottom with no gap, so a panel that runs
// over the border of two pages can be cut in one box. A box on the strip is in 0-1000
// coordinates of the whole strip; these helpers turn it into pixels of the pages.

export interface StripPage { url: string; w: number; h: number; top: number; height: number } // top/height in strip pixels
export interface StripLayout { width: number; height: number; pages: StripPage[] }
export interface Box { x: number; y: number; width: number; height: number }

const load = (url: string) => new Promise<HTMLImageElement>((ok, fail) => {
  const img = new Image();
  img.onload = () => ok(img);
  img.onerror = () => fail(new Error('Gambar tidak bisa dibuka'));
  img.src = url;
});

/** Every page is scaled to the widest page's width and stacked. */
export async function stripLayout(urls: string[]): Promise<StripLayout> {
  const imgs = await Promise.all(urls.map(load));
  const width = Math.max(1, ...imgs.map((i) => i.naturalWidth));
  let top = 0;
  const pages = imgs.map((img, i) => {
    const height = img.naturalHeight * (width / img.naturalWidth);
    const p = { url: urls[i], w: img.naturalWidth, h: img.naturalHeight, top, height };
    top += height;
    return p;
  });
  return { width, height: top, pages };
}

// A 900x16000 page is 57 MB once decoded. Loading it again for every panel filled the memory of a
// long batch until the window died, so a page is decoded once and freed as soon as the cuts move on.
const open = new Map<string, Promise<ImageBitmap>>();
const closePage = (url: string) => { const b = open.get(url); open.delete(url); b?.then((x) => x.close(), () => {}); };
/** Free the decoded pages kept by cropStrip. */
export const freePages = () => { for (const u of [...open.keys()]) closePage(u); };
function pageBitmap(url: string, keep: Set<string>): Promise<ImageBitmap> {
  for (const u of [...open.keys()]) if (!keep.has(u)) closePage(u);
  let b = open.get(url);
  if (!b) { b = load(url).then((img) => createImageBitmap(img)); open.set(url, b); b.catch(() => open.delete(url)); }
  return b;
}

/** Cut one box out of the strip (it may cover several pages). Call freePages() after the last one. */
export async function cropStrip(layout: StripLayout, box: Box): Promise<string | null> {
  const x = (box.x / 1000) * layout.width, y = (box.y / 1000) * layout.height;
  const w = (box.width / 1000) * layout.width, h = (box.height / 1000) * layout.height;
  if (w < 2 || h < 2) return null;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w);
  canvas.height = Math.round(h);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const used = layout.pages.filter((p) => Math.min(y + h, p.top + p.height) > Math.max(y, p.top));
  const keep = new Set(used.map((p) => p.url));
  for (const p of used) {
    const a = Math.max(y, p.top), b = Math.min(y + h, p.top + p.height);
    const img = await pageBitmap(p.url, keep);
    const s = p.w / layout.width; // strip px -> page px
    ctx.drawImage(img, x * s, (a - p.top) * s, w * s, (b - a) * s, 0, Math.round(a - y), canvas.width, Math.round(b - a));
  }
  const url = canvas.toDataURL('image/png');
  canvas.width = canvas.height = 0; // give its memory back now, not at the next clean-up
  return url;
}

/**
 * Boxes of the strip as boxes per page (0-1000 of that page), for the "learn my cutting style"
 * data. A box over two pages goes to the page that holds most of it, clipped to that page.
 */
export function boxesPerPage(layout: StripLayout, boxes: Box[]): { pageIndex: number; rects: Box[] }[] {
  const out = layout.pages.map((_, i) => ({ pageIndex: i, rects: [] as Box[] }));
  for (const box of boxes) {
    const y = (box.y / 1000) * layout.height, h = (box.height / 1000) * layout.height;
    let best = -1, bestOverlap = 0;
    layout.pages.forEach((p, i) => {
      const o = Math.min(y + h, p.top + p.height) - Math.max(y, p.top);
      if (o > bestOverlap) { bestOverlap = o; best = i; }
    });
    if (best < 0) continue;
    const p = layout.pages[best];
    const a = Math.max(y, p.top), b = Math.min(y + h, p.top + p.height);
    out[best].rects.push({ x: box.x, width: box.width, y: ((a - p.top) / p.height) * 1000, height: ((b - a) / p.height) * 1000 });
  }
  return out;
}

/** A box of one page (0-1000 of that page) as a box of the strip. */
export function pageBoxToStrip(layout: StripLayout, pageIndex: number, r: Box): Box {
  const p = layout.pages[pageIndex];
  return { x: r.x, width: r.width, y: ((p.top + (r.y / 1000) * p.height) / layout.height) * 1000, height: (((r.height / 1000) * p.height) / layout.height) * 1000 };
}

/**
 * Boxes suggested page by page stop at the page border. A box that ends at the bottom of a page
 * and one that starts at the top of the next page (overlapping sideways) are one panel: join them.
 */
export function joinAcrossPages(layout: StripLayout, boxes: Box[]): Box[] {
  const toPx = (b: Box) => ({ x: b.x, w: b.width, top: (b.y / 1000) * layout.height, bottom: ((b.y + b.height) / 1000) * layout.height });
  const borders = layout.pages.slice(1).map((p) => p.top);
  const near = (v: number, t: number) => Math.abs(v - t) <= Math.max(12, layout.width * 0.02);
  const sorted = [...boxes].sort((a, b) => a.y - b.y);
  const out: Box[] = [];
  for (const b of sorted) {
    const prev = out[out.length - 1];
    if (prev) {
      const A = toPx(prev), B = toPx(b);
      const border = borders.find((t) => near(A.bottom, t) && near(B.top, t));
      const overlap = Math.min(A.x + A.w, B.x + B.w) - Math.max(A.x, B.x);
      if (border !== undefined && overlap > 0.5 * Math.min(A.w, B.w)) {
        const x = Math.min(A.x, B.x), r = Math.max(A.x + A.w, B.x + B.w);
        out[out.length - 1] = { ...prev, x, width: r - x, height: b.y + b.height - prev.y };
        continue;
      }
    }
    out.push({ ...b });
  }
  return out;
}

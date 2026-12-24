// Learn Dicky's cutting style from folders of panels he already cut.
//
// For each chapter (a folder of panels + the original pages) every panel image
// is located on its page by template matching on small grayscale copies, which
// gives back the box he drew. Those boxes are recorded exactly like a cut made
// in the app, so the trainer learns from them. Runs fully offline: no tokens.
import { desktop, type FolderChapter, type FolderScan } from './desktop';
import type { Box, CutRecord } from './cutLearning';

interface Gray { W: number; H: number; g: Uint8Array }

export function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Gagal memuat gambar'));
    img.src = url;
  });
}

export function toGray(img: HTMLImageElement, W: number, H: number): Gray {
  W = Math.max(1, Math.round(W)); H = Math.max(1, Math.round(H));
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, W, H);
  const d = ctx.getImageData(0, 0, W, H).data;
  const g = new Uint8Array(W * H);
  for (let i = 0, p = 0; p < W * H; i += 4, p++) g[p] = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000;
  return { W, H, g };
}

/** Sample points spread over the template, kept away from the very edge. */
function samplePoints(tw: number, th: number, n: number) {
  const nx = Math.max(2, Math.min(n, tw)), ny = Math.max(2, Math.min(n, th));
  const pts: number[] = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const x = Math.min(tw - 1, Math.round((i + 0.5) * tw / nx));
    const y = Math.min(th - 1, Math.round((j + 0.5) * th / ny));
    pts.push(x, y);
  }
  return pts;
}

/** Mean absolute difference of the template at (ox, oy) on the page; stops early above `cap`. */
function mad(page: Gray, tpl: Gray, pts: number[], ox: number, oy: number, cap: number) {
  const n = pts.length / 2, limit = cap * n;
  let s = 0;
  for (let k = 0; k < pts.length; k += 2) {
    const x = pts[k], y = pts[k + 1];
    s += Math.abs(page.g[(oy + y) * page.W + ox + x] - tpl.g[y * tpl.W + x]);
    if (s > limit) return Infinity;
  }
  return s / n;
}

const COARSE_W = 120;
const FINE_W = 480;
/** mean grey-level error (0..255) a real match stays under */
export const MATCH_MAX_ERROR = 24;

export interface PageCache { img: HTMLImageElement; url: string; coarse?: Gray; fine?: Gray }

interface Hit { x: number; y: number; w: number; h: number; err: number }

/** Where is `panel` on `page`? Box as fractions of the page, or null. */
export function locate(page: PageCache, panel: HTMLImageElement): Hit | null {
  const PW = page.img.naturalWidth, PH = page.img.naturalHeight;
  const pw = panel.naturalWidth, ph = panel.naturalHeight;
  // panel px -> page px. 1 = cropped at full resolution (PanelFlow and most editors);
  // PW/pw = the panel was resized to/from the page width.
  const scales = new Set<number>();
  if (pw <= PW * 1.02 && ph <= PH * 1.02) scales.add(1);
  if (Math.abs(pw - PW) / PW > 0.02) scales.add(PW / pw);
  page.coarse ||= toGray(page.img, COARSE_W, PH * COARSE_W / PW);
  page.fine ||= toGray(page.img, FINE_W, PH * FINE_W / PW);
  const C = page.coarse, F = page.fine;
  let best: Hit | null = null;
  for (const s of scales) {
    const bw = pw * s, bh = ph * s; // box size in page px
    if (bw > PW * 1.02 || bh > PH * 1.02) continue;
    const cf = C.W / PW, ff = F.W / PW;
    const tc = toGray(panel, Math.min(C.W, bw * cf), Math.min(C.H, bh * cf));
    const tf = toGray(panel, Math.min(F.W, bw * ff), Math.min(F.H, bh * ff));
    if (tf.W < 6 || tf.H < 6) continue;
    // coarse: every position, keep the best few
    const cpts = samplePoints(tc.W, tc.H, 16);
    const cands: { x: number; y: number; e: number }[] = [];
    let worstKept = 80;
    for (let y = 0; y <= C.H - tc.H; y++) for (let x = 0; x <= C.W - tc.W; x++) {
      const e = mad(C, tc, cpts, x, y, worstKept);
      if (e === Infinity) continue;
      cands.push({ x, y, e });
      if (cands.length > 24) { cands.sort((a, b) => a.e - b.e); cands.length = 12; worstKept = cands[11].e; }
    }
    cands.sort((a, b) => a.e - b.e);
    // fine: search around the best coarse spots
    const fpts = samplePoints(tf.W, tf.H, 40);
    const r = Math.ceil(ff / cf) + 2;
    for (const c of cands.slice(0, 6)) {
      const cx = Math.round(c.x * ff / cf), cy = Math.round(c.y * ff / cf);
      for (let y = Math.max(0, cy - r); y <= Math.min(F.H - tf.H, cy + r); y++)
        for (let x = Math.max(0, cx - r); x <= Math.min(F.W - tf.W, cx + r); x++) {
          const e = mad(F, tf, fpts, x, y, best ? best.err : 255);
          if (e < (best?.err ?? Infinity)) best = { x: x / F.W, y: y / F.H, w: Math.min(1, bw / PW), h: Math.min(1, bh / PH), err: e };
        }
    }
  }
  return best && best.err <= MATCH_MAX_ERROR ? best : null;
}

export interface FolderLearnResult {
  root: string;
  chapters: number;
  pages: number;
  panelsMatched: number;
  panelsUnmatched: number;
  recordsWritten: number;
  orphanFolders: { dir: string; panels: number }[];
  unmatchedExamples: string[];
}

type Reader = (file: string) => Promise<string | null>;

/**
 * Locate all panels of one chapter on its pages. Panels are taken in file-name
 * order (= reading order); the search starts on the page the previous panel was
 * found on, so it stays fast on long chapters.
 */
export async function matchChapter(ch: FolderChapter, read: Reader, onPanel?: (i: number, n: number) => void) {
  const pages: (PageCache | null)[] = [];
  for (const f of ch.pages) {
    const url = await read(f);
    pages.push(url ? { url, img: await loadImage(url) } : null);
  }
  const boxesByPage = new Map<number, Box[]>();
  const unmatched: string[] = [];
  let at = 0;
  for (let i = 0; i < ch.panels.length; i++) {
    onPanel?.(i, ch.panels.length);
    const url = await read(ch.panels[i]);
    if (!url) { unmatched.push(ch.panels[i]); continue; }
    const panel = await loadImage(url);
    const order = [...pages.keys()].sort((a, b) => {
      const da = a >= at ? a - at : pages.length + at - a, db = b >= at ? b - at : pages.length + at - b;
      return da - db;
    });
    let found = false;
    for (const p of order) {
      const pg = pages[p];
      if (!pg) continue;
      const hit = locate(pg, panel);
      if (!hit) continue;
      const list = boxesByPage.get(p) || [];
      list.push({ x: hit.x, y: hit.y, w: hit.w, h: hit.h, order: list.length });
      boxesByPage.set(p, list);
      at = p; found = true;
      break;
    }
    if (!found) unmatched.push(ch.panels[i]);
    await new Promise((r) => setTimeout(r, 0)); // keep the UI responsive
  }
  const records: (CutRecord & { pageDataUrl: string })[] = [];
  const now = new Date().toISOString();
  for (const [p, boxes] of [...boxesByPage.entries()].sort((a, b) => a[0] - b[0])) {
    const pg = pages[p]!;
    records.push({
      createdAt: now,
      pageWidth: pg.img.naturalWidth,
      pageHeight: pg.img.naturalHeight,
      category: ch.category,
      titleName: ch.titleName,
      chapterName: ch.chapterName,
      pageIndex: p,
      mode: 'full',
      boxes,
      suggestion: null,
      app: 'folder-import',
      pageDataUrl: pg.url,
    });
  }
  return { records, unmatched, matched: ch.panels.length - unmatched.length };
}

/** Scan (the PanelFlow data folder, or a folder Dicky picks) and add every recoverable cut to the dataset. */
export async function learnFromFolders(
  which: 'data' | 'choose',
  onProgress?: (msg: string, frac: number) => void,
): Promise<FolderLearnResult | null> {
  if (!desktop) throw new Error('Belajar dari folder hanya tersedia di aplikasi desktop.');
  const scan: FolderScan | null = await desktop.scanCutFolder(which);
  if (!scan) return null;
  const res: FolderLearnResult = {
    root: scan.root, chapters: 0, pages: 0, panelsMatched: 0, panelsUnmatched: 0, recordsWritten: 0,
    orphanFolders: scan.orphans, unmatchedExamples: [],
  };
  const total = scan.chapters.reduce((s, c) => s + c.panels.length, 0) || 1;
  let done = 0;
  for (const ch of scan.chapters) {
    const label = [ch.titleName, ch.chapterName].filter(Boolean).join(' / ') || ch.dir;
    const r = await matchChapter(ch, desktop.readImportImage, (i, n) =>
      onProgress?.(`${label}: panel ${i + 1}/${n}`, (done + i) / total));
    done += ch.panels.length;
    res.chapters++;
    res.pages += r.records.length;
    res.panelsMatched += r.matched;
    res.panelsUnmatched += r.unmatched.length;
    res.unmatchedExamples.push(...r.unmatched.slice(0, Math.max(0, 5 - res.unmatchedExamples.length)));
    if (r.records.length) res.recordsWritten += await desktop.recordImportedCuts(r.records);
  }
  onProgress?.('Selesai mencocokkan', 1);
  return res;
}

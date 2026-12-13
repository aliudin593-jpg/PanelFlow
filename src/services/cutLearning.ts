// "Learn my cutting style"
//
// 1. Every time Dicky finishes cutting panels by hand, recordPageCuts() saves
//    the page image + his final boxes (+ whatever was suggested before he
//    edited it) to the cut dataset.
// 2. trainCutStyle() replays that dataset through a local, offline panel
//    cutter (gutter / XY-cut based) and searches for the parameters that
//    reproduce his cuts best, then learns how loose or tight he crops
//    (edge padding) and his reading order. The result is the style profile.
// 3. suggestCutsLocal() uses the profile to pre-cut a new page; Dicky only
//    fixes what is wrong, and those fixes become new training data.
// 4. Optionally, recent examples are sent to Gemini as few-shot examples
//    (see detectPanelsInMyStyle in gemini.ts).
//
// Boxes in the dataset are normalised 0..1 of the page. The rest of the app
// uses 0..1000; helpers below convert.
import { openDB, type IDBPDatabase } from 'idb';
import { desktop } from './desktop';
import { GUARD, SEAM, ADS, AD_W, AD_H, MARKS, MARK_W, MARK_H, DROP, DROP_AT } from './cutModels';

export interface Box { x: number; y: number; w: number; h: number; order: number }
export interface Rect1000 { x: number; y: number; width: number; height: number; id?: string }

export type SuggestionSource = 'local-style' | 'gemini-style' | 'ai-autosnap' | 'previous';

export interface CutRecord {
  schema?: number;
  id?: string;
  createdAt: string;
  pageHash?: string;
  pageFile?: string;
  pageWidth: number;
  pageHeight: number;
  category?: string;
  titleName?: string;
  chapterName?: string;
  chapterId?: string;
  pageIndex: number;
  mode: 'full' | 'append' | 'single';
  boxes: Box[];
  suggestion?: { source: SuggestionSource; boxes: Box[] } | null;
  editStats?: { kept: number; adjusted: number; added: number; removed: number };
  app?: string;
}

export interface CutParams {
  bgLight: number;      // luminance above which a pixel counts as white gutter
  darkGutters: boolean; // treat near-black as gutter too
  inkTol: number;       // max share of ink in a line for it to be a gutter
  minGap: number;       // min gutter thickness (fraction of page width)
  minPanel: number;     // min panel height (fraction of page width)
  pad: { top: number; right: number; bottom: number; left: number }; // fraction of page width
  readingDirection: 'rtl' | 'ltr';
}

export interface StyleProfile {
  version: 1;
  trainedAt: string;
  pagesUsed: number;
  baselineScore: number; // default cutter vs Dicky's cuts (0..1)
  score: number;         // learned cutter vs Dicky's cuts (0..1)
  params: Record<string, CutParams>; // by category, '*' = all
  scores: Record<string, { pages: number; score: number; baseline: number }>;
  /** boxes Dicky deletes from Gaya Saya guesses (logo, lone speech balloon, credit banner, empty strip ...) */
  reject?: RejectModel;
  /** how he trims plain background / balloons and splits long boxes (learned) */
  refine?: RefineParams;
  refineStats?: { pages: number; before: number; after: number; forced?: string[]; rv?: number };
  /** leave-one-page-out: of the boxes he deleted, how many the filter now removes by itself */
  rejectStats?: { deletions: number; learned: number; keptWronglyDropped: number; balloonRule?: boolean };
  /** learned top/bottom edge placement (see trainEdges) */
  edges?: EdgeModel;
  /** honest check on his newest pages (not used to fit): match before/after the edge model */
  edgeStats?: { pages: number; test: number; before: number; after: number; on: boolean };
  /** one entry per training run, oldest first: shows the cutter improving over time */
  history?: { trainedAt: string; pages: number; score: number; baseline: number; suggestionAccuracy: number | null }[];
}

export const DEFAULT_PARAMS: CutParams = {
  bgLight: 230,
  darkGutters: false,
  inkTol: 0.015,
  minGap: 0.01,
  minPanel: 0.1,
  pad: { top: 0, right: 0, bottom: 0, left: 0 },
  readingDirection: 'ltr',
};

const MIN_PAGES_PER_CATEGORY = 8;

// ---------------------------------------------------------------------------
// conversions & geometry
// ---------------------------------------------------------------------------
export const toBox = (r: Rect1000, order: number): Box => ({ x: r.x / 1000, y: r.y / 1000, w: r.width / 1000, h: r.height / 1000, order });
export const toRect1000 = (b: Box): Rect1000 => ({ x: b.x * 1000, y: b.y * 1000, width: b.w * 1000, height: b.h * 1000 });

export function iou(a: Box, b: Box): number {
  const x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w), y1 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

/** Greedy one-to-one matching by IoU. */
export function matchBoxes(pred: Box[], truth: Box[], minIou = 0.3) {
  const pairs: { p: number; t: number; iou: number }[] = [];
  pred.forEach((p, i) => truth.forEach((t, j) => { const v = iou(p, t); if (v >= minIou) pairs.push({ p: i, t: j, iou: v }); }));
  pairs.sort((a, b) => b.iou - a.iou);
  const usedP = new Set<number>(), usedT = new Set<number>();
  const matches: typeof pairs = [];
  for (const pr of pairs) {
    if (usedP.has(pr.p) || usedT.has(pr.t)) continue;
    usedP.add(pr.p); usedT.add(pr.t); matches.push(pr);
  }
  return matches;
}

/** 1 = identical cuts, 0 = nothing matches. Penalises missing and extra panels. */
export function pageScore(pred: Box[], truth: Box[]): number {
  if (!pred.length && !truth.length) return 1;
  const m = matchBoxes(pred, truth);
  return m.reduce((s, x) => s + x.iou, 0) / Math.max(pred.length, truth.length);
}

function editStats(before: Box[], after: Box[]) {
  const m = matchBoxes(before, after, 0.3);
  const kept = m.filter((x) => x.iou >= 0.9).length;
  return { kept, adjusted: m.length - kept, added: after.length - m.length, removed: before.length - m.length };
}

/** Did Dicky change a Gaya Saya / AI guess before saving (moved, added or removed a box)? */
export function suggestionWasFixed(suggested: Rect1000[], final: Rect1000[]) {
  const st = editStats(suggested.map(toBox), final.map(toBox));
  return st.adjusted + st.added + st.removed > 0;
}

/** Pages where a guess was corrected count double when training: they show exactly where the cutter is wrong. */
function weightOf(rec: CutRecord) {
  const e = rec.editStats;
  return e && e.adjusted + e.added + e.removed > 0 ? 2 : 1;
}

// ---------------------------------------------------------------------------
// raster helpers (browser canvas)
// ---------------------------------------------------------------------------
function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Gagal memuat gambar halaman'));
    img.src = url;
  });
}

export async function imageSize(url: string) {
  const img = await loadImage(url);
  return { width: img.naturalWidth, height: img.naturalHeight };
}

interface Raster { W: number; H: number; lum: Uint8Array; sat: Uint8Array; /** pooled straight-line pixels (frame borders), see shrinkRaster */ line?: Uint8Array }

async function rasterize(url: string, targetW = 300, maxH = 9000): Promise<Raster> {
  const img = await loadImage(url);
  let W = Math.min(targetW, img.naturalWidth);
  let H = Math.round(img.naturalHeight * (W / img.naturalWidth));
  if (H > maxH) { W = Math.max(50, Math.round(W * maxH / H)); H = maxH; }
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, W, H);
  const d = ctx.getImageData(0, 0, W, H).data;
  const lum = new Uint8Array(W * H), sat = new Uint8Array(W * H);
  for (let i = 0, p = 0; p < W * H; i += 4, p++) {
    const r = d[i], g = d[i + 1], b = d[i + 2], a = d[i + 3];
    if (a < 10) { lum[p] = 255; sat[p] = 0; continue; }
    lum[p] = (r * 299 + g * 587 + b * 114) / 1000;
    sat[p] = Math.max(r, g, b) - Math.min(r, g, b);
  }
  return { W, H, lum, sat };
}

/** Prefix-sum of "ink" pixels so any rectangle's ink count is O(1). */
/** A gap whose pixels are mostly tinted light (a pale face, not paper) is not a gutter: splitting there cut
 * Chapter 22 faces into slivers that were then dropped. Replay on 256 pages: newest100 0.8497 -> 0.8523, all 0.7898 -> 0.7941. */
const TINT_SAT = 12, TINT_MAX = 0.5;
function inkIntegral(r: Raster, bgLight: number, darkGutters: boolean) {
  const { W, H, lum, sat } = r;
  const S = new Int32Array((W + 1) * (H + 1)), T = new Int32Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) {
    let row = 0, trow = 0;
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      const bg = (lum[p] >= bgLight && sat[p] < 40) || (darkGutters && lum[p] <= 35 && sat[p] < 40);
      row += bg ? 0 : 1;
      // tinted light pixel (pale skin, sky): passes the paper test, but belongs to a picture
      trow += lum[p] >= bgLight && sat[p] >= TINT_SAT && sat[p] < 40 ? 1 : 0;
      S[(y + 1) * (W + 1) + x + 1] = S[y * (W + 1) + x + 1] + row;
      T[(y + 1) * (W + 1) + x + 1] = T[y * (W + 1) + x + 1] + trow;
    }
  }
  const box = (A: Int32Array) => (x0: number, y0: number, x1: number, y1: number) => A[y1 * (W + 1) + x1] - A[y0 * (W + 1) + x1] - A[y1 * (W + 1) + x0] + A[y0 * (W + 1) + x0];
  return { W, H, sum: box(S), tint: box(T) };
}

type Integral = ReturnType<typeof inkIntegral>;
interface Region { x0: number; y0: number; x1: number; y1: number }

function splitAxis(I: Integral, r: Region, axis: 'h' | 'v', p: CutParams): Region[] {
  const minGapPx = Math.max(1, Math.round(p.minGap * I.W));
  const [a0, a1] = axis === 'h' ? [r.y0, r.y1] : [r.x0, r.x1];
  const span = axis === 'h' ? r.x1 - r.x0 : r.y1 - r.y0;
  if (span <= 0) return [];
  const segs: [number, number][] = [];
  let start = -1, gapRun = 0, lastInk = -1;
  for (let t = a0; t < a1; t++) {
    const ink = axis === 'h' ? I.sum(r.x0, t, r.x1, t + 1) : I.sum(t, r.y0, t + 1, r.y1);
    const isGutter = ink / span <= p.inkTol;
    if (!isGutter) {
      if (start < 0) start = t;
      else if (gapRun >= minGapPx) {
        const tint = axis === 'h' ? I.tint(r.x0, lastInk + 1, r.x1, t) : I.tint(lastInk + 1, r.y0, t, r.y1);
        if (tint / (span * gapRun) <= TINT_MAX) { segs.push([start, lastInk + 1]); start = t; }
      }
      gapRun = 0; lastInk = t;
    } else if (start >= 0) gapRun++;
  }
  if (start >= 0) segs.push([start, lastInk + 1]);
  return segs.map(([s, e]) => (axis === 'h' ? { ...r, y0: s, y1: e } : { ...r, x0: s, x1: e }));
}

function xyCut(I: Integral, r: Region, axis: 'h' | 'v', p: CutParams, depth = 0, triedOther = false): Region[] {
  let segs = splitAxis(I, r, axis, p);
  if (axis === 'v' && p.readingDirection === 'rtl') segs = segs.reverse();
  const other = axis === 'h' ? 'v' : 'h';
  if (segs.length > 1) return depth >= 5 ? segs : segs.flatMap((s) => xyCut(I, s, other, p, depth + 1));
  if (!segs.length) return [];
  if (triedOther || depth >= 5) return segs;
  return xyCut(I, segs[0], other, p, depth + 1, true);
}

function cutWithIntegral(I: Integral, p: CutParams): Box[] {
  const regions = xyCut(I, { x0: 0, y0: 0, x1: I.W, y1: I.H }, 'h', p);
  const minH = p.minPanel * I.W, minW = 0.08 * I.W;
  const ratio = I.W / I.H; // converts width-relative units to height-relative
  return regions
    .filter((g) => g.x1 - g.x0 >= minW && g.y1 - g.y0 >= minH)
    .map((g, i) => {
      const x = Math.max(0, g.x0 / I.W - p.pad.left);
      const y = Math.max(0, g.y0 / I.H - p.pad.top * ratio);
      const x1 = Math.min(1, g.x1 / I.W + p.pad.right);
      const y1 = Math.min(1, g.y1 / I.H + p.pad.bottom * ratio);
      return { x, y, w: Math.max(0.001, x1 - x), h: Math.max(0.001, y1 - y), order: i };
    });
}

export async function autoCutPage(pageUrl: string, params: CutParams = DEFAULT_PARAMS): Promise<Box[]> {
  const r = await rasterize(pageUrl);
  return cutWithIntegral(inkIntegral(r, params.bgLight, params.darkGutters), params);
}

// ---------------------------------------------------------------------------
// dataset storage (desktop: folder on disk; web: IndexedDB)
// ---------------------------------------------------------------------------
let webDb: Promise<IDBPDatabase> | null = null;
function getWebDb() {
  webDb ||= openDB('panelflow_cuts', 1, {
    upgrade(db) {
      db.createObjectStore('records', { keyPath: 'id' });
      db.createObjectStore('pages');
      db.createObjectStore('meta');
    },
  });
  return webDb;
}

async function sha1(text: string) {
  const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function saveRecords(records: (CutRecord & { pageDataUrl: string })[]) {
  if (desktop) return desktop.recordCuts(records);
  const db = await getWebDb();
  for (const { pageDataUrl, ...rec } of records) {
    const hash = await sha1(pageDataUrl);
    await db.put('pages', pageDataUrl, hash);
    await db.put('records', { ...rec, schema: 1, id: rec.id || crypto.randomUUID(), pageHash: hash });
  }
  return records.length;
}

export async function listCutRecords(): Promise<CutRecord[]> {
  if (desktop) return desktop.listCuts();
  return (await getWebDb()).getAll('records');
}

async function pageImageFor(rec: CutRecord): Promise<string | null> {
  if (desktop) return rec.pageFile ? desktop.cutPageImage(rec.pageFile) : null;
  return rec.pageHash ? ((await (await getWebDb()).get('pages', rec.pageHash)) ?? null) : null;
}

let profileCache: StyleProfile | null | undefined;
export async function getStyleProfile(): Promise<StyleProfile | null> {
  if (profileCache !== undefined) return profileCache;
  profileCache = desktop ? await desktop.getStyleProfile() : ((await (await getWebDb()).get('meta', 'style-profile')) ?? null);
  return profileCache;
}
async function saveStyleProfile(p: StyleProfile) {
  profileCache = p;
  if (desktop) await desktop.saveStyleProfile(p);
  else await (await getWebDb()).put('meta', p, 'style-profile');
}

/** Newest record per page is the truth (a re-cut replaces the old cut). */
export function latestPerPage(records: CutRecord[]) {
  const m = new Map<string, CutRecord>();
  for (const r of records) {
    const k = r.pageHash || `${r.chapterId}:${r.pageIndex}`;
    const prev = m.get(k);
    if (!prev || prev.createdAt <= r.createdAt) m.set(k, r);
  }
  return [...m.values()];
}

// ---------------------------------------------------------------------------
// recording
// ---------------------------------------------------------------------------
export interface PageCutInput {
  pageIndex: number;
  pageUrl: string;
  finalRects: Rect1000[];          // in reading order
  beforeRects?: Rect1000[];        // what was on the page when the editor opened
  suggestion?: { source: SuggestionSource; rects: Rect1000[] } | null;
}

export async function recordPageCuts(input: {
  pages: PageCutInput[];
  mode: CutRecord['mode'];
  category?: string;
  titleName?: string;
  chapterName?: string;
  chapterId?: string;
}) {
  const now = new Date().toISOString();
  const records: (CutRecord & { pageDataUrl: string })[] = [];
  for (const pg of input.pages) {
    const { width, height } = await imageSize(pg.pageUrl);
    const boxes = pg.finalRects.map(toBox);
    const suggestion = pg.suggestion
      ? { source: pg.suggestion.source, boxes: pg.suggestion.rects.map(toBox) }
      : pg.beforeRects?.length ? { source: 'previous' as const, boxes: pg.beforeRects.map(toBox) } : null;
    records.push({
      createdAt: now,
      pageWidth: width,
      pageHeight: height,
      category: input.category,
      titleName: input.titleName,
      chapterName: input.chapterName,
      chapterId: input.chapterId,
      pageIndex: pg.pageIndex,
      mode: input.mode,
      boxes,
      suggestion,
      editStats: suggestion ? editStats(suggestion.boxes, boxes) : undefined,
      app: desktop ? 'desktop' : 'web',
      pageDataUrl: pg.pageUrl,
    });
  }
  return saveRecords(records);
}

// ---------------------------------------------------------------------------
// training
// ---------------------------------------------------------------------------
const GRID = {
  bgLight: [200, 230, 245],
  darkGutters: [false, true],
  inkTol: [0.003, 0.015, 0.05],
  minGap: [0.004, 0.01, 0.02, 0.04],
  minPanel: [0.04, 0.1, 0.2],
};

function* gridParams(dir: CutParams['readingDirection']) {
  for (const bgLight of GRID.bgLight) for (const darkGutters of GRID.darkGutters)
    for (const inkTol of GRID.inkTol) for (const minGap of GRID.minGap) for (const minPanel of GRID.minPanel)
      yield { ...DEFAULT_PARAMS, bgLight, darkGutters, inkTol, minGap, minPanel, readingDirection: dir } as CutParams;
}

function readingDirectionOf(recs: CutRecord[]): CutParams['readingDirection'] {
  let rtl = 0, ltr = 0;
  for (const r of recs) {
    const b = [...r.boxes].sort((a, c) => a.order - c.order);
    for (let i = 1; i < b.length; i++) {
      if (Math.abs(b[i].y - b[i - 1].y) < Math.min(b[i].h, b[i - 1].h) * 0.4) (b[i].x < b[i - 1].x ? rtl++ : ltr++);
    }
  }
  return rtl > ltr ? 'rtl' : 'ltr';
}

const median = (xs: number[]) => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

interface PreparedPage { rec: CutRecord; integrals: Map<string, Integral>; examples: RejectExample[]; small?: Raster }

async function preparePage(rec: CutRecord): Promise<PreparedPage | null> {
  const url = await pageImageFor(rec);
  if (!url) return null;
  const r = await rasterize(url);
  const integrals = new Map<string, Integral>();
  for (const bg of GRID.bgLight) for (const dk of GRID.darkGutters) integrals.set(`${bg}:${dk}`, inkIntegral(r, bg, dk));
  return { rec, integrals, examples: rejectExamplesOf(rec, r), small: shrinkRaster(r, 120) };
}

// ---------------------------------------------------------------------------
// "Dicky deletes this": learned from the Gaya Saya boxes he removed before saving
// ---------------------------------------------------------------------------
export interface RejectExample { f: number[]; h: string; del: 0 | 1; p?: number; /** looks like a picture he keeps (standing rule 2) */ safe?: 1 }
export interface RejectParams { k: number; vote: number; minDel: number }
/** "balloon on its own": bright centre with little ink, plain (white or dark) surroundings, no artwork */
export interface BalloonRule { centerWhite: number; ringPlain: number; maxCenterDark: number }
export interface RejectModel {
  v: 2; examples: RejectExample[]; scale: number[]; deletions: number;
  params: RejectParams; balloon: BalloonRule | null;
}

/** What a box looks like: size, shape, brightness, colour, ink, plain background, edges. */
function boxFeatures(r: Raster, b: Box): number[] | null {
  const x0 = Math.max(0, Math.floor(b.x * r.W)), x1 = Math.min(r.W, Math.ceil((b.x + b.w) * r.W));
  const y0 = Math.max(0, Math.floor(b.y * r.H)), y1 = Math.min(r.H, Math.ceil((b.y + b.h) * r.H));
  if (x1 - x0 < 3 || y1 - y0 < 3) return null;
  const step = Math.max(1, Math.floor(Math.sqrt(((x1 - x0) * (y1 - y0)) / 6000)));
  let n = 0, sl = 0, sl2 = 0, ss = 0, ink = 0, white = 0, black = 0, edge = 0;
  let nC = 0, wC = 0, dC = 0, nR = 0, pR = 0;
  const bw = x1 - x0, bh = y1 - y0;
  for (let y = y0; y < y1; y += step) for (let x = x0; x < x1; x += step) {
    const p = y * r.W + x, l = r.lum[p];
    n++; sl += l; sl2 += l * l; ss += r.sat[p];
    if (l < 90) ink++;
    if (l > 225) white++;
    if (l < 25) black++;
    if (x + 1 < x1 && Math.abs(l - r.lum[p + 1]) > 45) edge++;
    const cx = (x - x0) / bw, cy = (y - y0) / bh;
    if (cx > 0.25 && cx < 0.75 && cy > 0.25 && cy < 0.75) { nC++; if (l > 225) wC++; if (l < 90) dC++; }
    else if (cx < 0.12 || cx > 0.88 || cy < 0.12 || cy > 0.88) { nR++; if (l > 225 || l < 60) pR++; }
  }
  const mean = sl / n, std = Math.sqrt(Math.max(0, sl2 / n - mean * mean));
  const hw = (y1 - y0) / r.W; // height in page widths
  return [b.w, Math.min(hw, 3), Math.log((x1 - x0) / (y1 - y0)), mean / 255, std / 128, ss / n / 255, ink / n, white / n, black / n, edge / n,
    nC ? wC / nC : 0, nC ? dC / nC : 0, nR ? pR / nR : 0];
}

/** 64-bit difference hash of the box: the same logo / credit banner gives (almost) the same hash in every chapter. */
function boxHash(r: Raster, box: Box): string {
  const b = trimToContent(r, box);
  const x0 = b.x * r.W, y0 = b.y * r.H, cw = (b.w * r.W) / 9, ch = (b.h * r.H) / 8;
  const g: number[] = [];
  for (let j = 0; j < 8; j++) for (let i = 0; i < 9; i++) {
    let s = 0, n = 0;
    for (let y = Math.floor(y0 + j * ch); y < Math.max(Math.floor(y0 + j * ch) + 1, Math.floor(y0 + (j + 1) * ch)); y++)
      for (let x = Math.floor(x0 + i * cw); x < Math.max(Math.floor(x0 + i * cw) + 1, Math.floor(x0 + (i + 1) * cw)); x++) {
        if (x < 0 || y < 0 || x >= r.W || y >= r.H) continue;
        s += r.lum[y * r.W + x]; n++;
      }
    g.push(n ? s / n : 255);
  }
  let bits = '';
  for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) bits += g[j * 9 + i] > g[j * 9 + i + 1] ? '1' : '0';
  let hex = '';
  for (let i = 0; i < 64; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  return hex;
}
/** Shrink a box to its content (drop the plain margin around it), so a banner hashes the same however loosely it was boxed. */
function trimToContent(r: Raster, b: Box): Box {
  const x0 = Math.max(0, Math.floor(b.x * r.W)), x1 = Math.min(r.W, Math.ceil((b.x + b.w) * r.W));
  const y0 = Math.max(0, Math.floor(b.y * r.H)), y1 = Math.min(r.H, Math.ceil((b.y + b.h) * r.H));
  if (x1 - x0 < 4 || y1 - y0 < 4) return b;
  const border: number[] = [];
  for (let x = x0; x < x1; x++) border.push(r.lum[y0 * r.W + x], r.lum[(y1 - 1) * r.W + x]);
  for (let y = y0; y < y1; y++) border.push(r.lum[y * r.W + x0], r.lum[y * r.W + x1 - 1]);
  const bg = median(border);
  let ax = x1, ay = y1, bx = x0 - 1, by = y0 - 1;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    if (Math.abs(r.lum[y * r.W + x] - bg) > 30) { if (x < ax) ax = x; if (x > bx) bx = x; if (y < ay) ay = y; if (y > by) by = y; }
  }
  if (bx - ax < 4 || by - ay < 4) return b;
  return { x: ax / r.W, y: ay / r.H, w: (bx - ax + 1) / r.W, h: (by - ay + 1) / r.H, order: b.order };
}
const hamming = (a: string, b: string) => { let d = 0; for (let i = 0; i < a.length; i++) { let v = parseInt(a[i], 16) ^ parseInt(b[i], 16); while (v) { d += v & 1; v >>= 1; } } return d; };

/** Guessed boxes he removed = "delete" examples; every box he kept or drew = "keep" examples. */
function rejectExamplesOf(rec: CutRecord, r: Raster): RejectExample[] {
  const out: RejectExample[] = [], small = shrinkRaster(r, 120);
  const add = (b: Box, del: 0 | 1) => { const f = boxFeatures(r, b); if (f) out.push({ f, h: boxHash(r, b), del, ...(MODELS.looksKept(small, b, 'hapus') ? { safe: 1 as const } : {}) }); };
  if (rec.suggestion?.boxes.length) {
    const kept = new Set(matchBoxes(rec.suggestion.boxes, rec.boxes, 0.3).map((m) => m.p));
    rec.suggestion.boxes.forEach((b, i) => { if (!kept.has(i)) add(b, 1); });
  }
  for (const b of rec.boxes) add(b, 0);
  return out;
}

function buildRejectModel(examples: RejectExample[]): RejectModel | undefined {
  const dels = examples.filter((e) => e.del), keeps = examples.filter((e) => !e.del);
  if (!dels.length) return undefined;
  const ex = [...dels.slice(-400), ...keeps.slice(-800)];
  const dims = ex[0].f.length;
  const scale = Array.from({ length: dims }, (_, d) => {
    const v = ex.map((e) => e.f[d]); const m = v.reduce((a, b) => a + b, 0) / v.length;
    return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length) || 1;
  });
  return { v: 2, examples: ex, scale, deletions: dels.length, params: { k: 7, vote: 0.6, minDel: 3 }, balloon: null };
}

const isBalloon = (f: number[], b: BalloonRule | null) => !!b && f[10] >= b.centerWhite && f[11] <= b.maxCenterDark && f[12] >= b.ringPlain;

interface RejectEvidence { hash: boolean; near: { del: boolean; d: number }[] }

/** What the learned examples say about one box (examples of page `exclude` are ignored: used to test fairly). */
function evidenceFor(model: RejectModel, f: number[], h: string, exclude?: number): RejectEvidence {
  let bestDel = 99, bestKeep = 99, sameDel = 0, sameKeep = 0;
  const dist: { del: boolean; d: number }[] = [];
  for (const e of model.examples) {
    if (exclude !== undefined && e.p === exclude) continue;
    const d = hamming(h, e.h); if (e.del) bestDel = Math.min(bestDel, d); else bestKeep = Math.min(bestKeep, d);
    if (d <= 4) { if (e.del) sameDel++; else sameKeep++; }
    if (e.f.length !== f.length) continue;
    let s2 = 0; for (let i = 0; i < f.length; i++) s2 += ((e.f[i] - f[i]) / model.scale[i]) ** 2;
    dist.push({ del: !!e.del, d: Math.sqrt(s2) });
  }
  const texture = h.split('').reduce((n, c) => n + (parseInt(c, 16).toString(2).match(/1/g)?.length || 0), 0);
  dist.sort((a, b) => a.d - b.d);
  // a picture he deleted again and again stays deleted, even if it slipped into a chapter once or twice
  return { hash: texture >= 8 && texture <= 56 && bestDel <= 8 && (bestDel < bestKeep || (sameDel >= 3 && sameDel > 2 * sameKeep)), near: dist.slice(0, 9) };
}

function decide(ev: RejectEvidence, p: RejectParams, deletions: number): boolean {
  if (ev.hash) return true; // same picture as a box he deleted (logo, credit banner)
  if (deletions < 3) return false;
  const near = ev.near.slice(0, p.k);
  let wd = 0, wt = 0;
  for (const x of near) { const w = 1 / (x.d + 0.05); wt += w; if (x.del) wd += w; }
  return wt > 0 && wd / wt > p.vote && near.filter((x) => x.del).length >= p.minDel;
}

/** Would Dicky delete this guessed box? */
function rejects(model: RejectModel, f: number[], h: string): boolean {
  if (isBalloon(f, model.balloon)) return true;
  return decide(evidenceFor(model, f, h), model.params, model.deletions);
}

function filterRejected(model: RejectModel | undefined, r: Raster, boxes: Box[], small = shrinkRaster(r, 120)): Box[] {
  boxes = boxes.filter((b) => !isSiteCard(r, b) && !isSiteCard(r, trimToContent(r, b)));
  if (!model || model.v !== 2) return boxes;
  return boxes.filter((b) => { const f = boxFeatures(r, b); return !f || !rejects(model, f, boxHash(r, b)) || MODELS.looksKept(small, b, 'hapus'); });
}

/**
 * Tune the filter on Dicky's own boxes. Every deleted box is tested against a model built WITHOUT its page,
 * every kept box must survive. Chooses the balloon rule and the neighbour vote that catch the most deletions
 * while wrongly dropping at most ~2% of what he kept.
 */
function tuneReject(model: RejectModel) {
  const dels = model.examples.filter((e) => e.del), keeps = model.examples.filter((e) => !e.del);
  const evD = dels.map((e) => evidenceFor(model, e.f, e.h, e.p));
  const evK = keeps.map((e) => evidenceFor(model, e.f, e.h, e.p));
  const maxWrong = Math.max(1, Math.floor(keeps.length * 0.02));
  type Pick = { balloon: BalloonRule | null; params: RejectParams; hit: number; wrong: number; score: number };
  let best: Pick | null = null, fallback: Pick | null = null;
  const balloons: (BalloonRule | null)[] = [null];
  for (const a of [0.45, 0.55, 0.65]) for (const b of [0.3, 0.45, 0.6]) for (const c of [0.3, 0.45]) balloons.push({ centerWhite: a, ringPlain: b, maxCenterDark: c });
  for (const balloon of balloons) for (const k of [5, 7, 9]) for (const vote of [0.4, 0.5, 0.6]) for (const minDel of [2, 3]) {
    const params = { k, vote, minDel };
    let hit = 0, wrong = 0;
    dels.forEach((e, i) => { if (!e.safe && (isBalloon(e.f, balloon) || decide(evD[i], params, model.deletions))) hit++; });
    keeps.forEach((e, i) => { if (!e.safe && (isBalloon(e.f, balloon) || decide(evK[i], params, model.deletions))) wrong++; });
    const score = hit - 4 * wrong;
    if (!fallback || score > fallback.score) fallback = { balloon, params, hit, wrong, score };
    if (wrong > maxWrong) continue;
    if (!best || score > best.score) best = { balloon, params, hit, wrong, score };
  }
  // never end up without any tuning: that silently threw away everything learned before
  if (!best) best = fallback;
  // a lone balloon is never kept (Dicky's standing rule): if no balloon rule fit the strict limit, allow one
  // that wrongly drops at most 4% of his kept boxes
  if (best && !best.balloon) {
    const loose = Math.max(2, Math.floor(keeps.length * 0.04));
    let alt: typeof best | null = null;
    for (const balloon of balloons.slice(1)) {
      let hit = 0, wrong = 0;
      dels.forEach((e, i) => { if (!e.safe && (isBalloon(e.f, balloon) || decide(evD[i], best!.params, model.deletions))) hit++; });
      keeps.forEach((e, i) => { if (!e.safe && (isBalloon(e.f, balloon) || decide(evK[i], best!.params, model.deletions))) wrong++; });
      if (wrong > loose || hit <= best.hit) continue;
      const score = hit - 2 * wrong;
      if (!alt || score > alt.score) alt = { balloon, params: best.params, hit, wrong, score };
    }
    if (alt) best = alt;
  }
  if (best) { model.balloon = best.balloon; model.params = best.params; }
  return { deletions: dels.length, learned: best?.hit ?? 0, keptWronglyDropped: best?.wrong ?? 0, balloonRule: !!best?.balloon };
}

// ---------------------------------------------------------------------------
// Standing rules that do not depend on training (Dicky, 11 Dec 2026). They are shipped with the app, so pressing
// "Belajar", or a page saved by accident, can never switch them off:
//  1. the scanlation site's own cards (cover/credit card, "Read at ...") are never a panel;
//  2. no learned rule may throw away a box that looks like a picture he keeps (dark, pale or low-contrast panels);
//  3. a tall strip is divided where the picture changes, never at an even share of its height.
// Models in cutModels.ts are fitted on his own saved pages.
// ---------------------------------------------------------------------------
/** Grey thumbnail of a box (AD_W x AD_H). */
function thumbOf(r: Raster, b: Box): Float64Array {
  const t = new Float64Array(AD_W * AD_H), x0 = b.x * r.W, y0 = b.y * r.H, cw = (b.w * r.W) / AD_W, ch = (b.h * r.H) / AD_H;
  for (let j = 0; j < AD_H; j++) for (let i = 0; i < AD_W; i++) {
    let s = 0, n = 0;
    const ya = Math.floor(y0 + j * ch), yz = Math.max(ya + 1, Math.floor(y0 + (j + 1) * ch)), xa = Math.floor(x0 + i * cw), xz = Math.max(xa + 1, Math.floor(x0 + (i + 1) * cw));
    for (let y = Math.max(0, ya); y < Math.min(r.H, yz); y++) for (let x = Math.max(0, xa); x < Math.min(r.W, xz); x++) { s += r.lum[y * r.W + x]; n++; }
    t[j * AD_W + i] = n ? s / n : 255;
  }
  return t;
}
/** Likeness (-1..1) of a box to a known card, over the columns that stay the same in every chapter and title. */
function adLikeness(t: ArrayLike<number>, ad: { from: number; t: number[] }): number {
  let n = 0, sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
  for (let j = 0; j < AD_H; j++) for (let i = ad.from; i < AD_W; i++) { const a = t[j * AD_W + i], b = ad.t[j * AD_W + i]; n++; sa += a; sb += b; saa += a * a; sbb += b * b; sab += a * b; }
  const d = Math.sqrt((saa - (sa * sa) / n) * (sbb - (sb * sb) / n));
  return d > 0 ? (sab - (sa * sb) / n) / d : 0;
}
function isSiteCard(r: Raster, b: Box): boolean {
  const aspect = (b.h * r.H) / (b.w * r.W);
  if (aspect < 0.5 || aspect > 0.85) return false; // the cards are 3:2 pictures
  const t = thumbOf(r, b);
  return ADS.some((ad) => adLikeness(t, ad) >= 0.8);
}

/** One look of the tag (design, and tilt when it is stamped on a slanted panel) at width w, zero mean. */
const markSizes = new Map<string, { w: number; h: number; t: Float32Array }>();
const MARK_LOOKS = MARKS.flatMap((_, d) => [0, -0.1, 0.1].map((tilt) => ({ d, tilt })));
function markAt(w: number, look: { d: number; tilt: number }) {
  const key = `${w}:${look.d}:${look.tilt}`, old = markSizes.get(key);
  if (old) return old;
  const src = MARKS[look.d], k = MARK_W / w, rise = Math.abs(look.tilt) * w, flat = Math.max(4, Math.round(MARK_H / k)), h = Math.round(flat + rise), t = new Float32Array(w * h), on = new Uint8Array(w * h);
  let mean = 0, c = 0;
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const y0 = j - (look.tilt < 0 ? rise + look.tilt * i : look.tilt * i);
    if (y0 < 0 || y0 >= flat) continue;
    const xa = Math.floor(i * k), xz = Math.max(xa + 1, Math.floor((i + 1) * k)), ya = Math.floor(y0 * k), yz = Math.max(ya + 1, Math.floor((y0 + 1) * k));
    let s = 0, n = 0;
    for (let y = ya; y < Math.min(MARK_H, yz); y++) for (let x = xa; x < Math.min(MARK_W, xz); x++) { s += src[y * MARK_W + x]; n++; }
    if (n) { t[j * w + i] = s / n; on[j * w + i] = 1; mean += s / n; c++; }
  }
  mean /= c || 1;
  for (let i = 0; i < t.length; i++) t[i] = on[i] ? t[i] - mean : 0;
  const m = { w, h, t }; markSizes.set(key, m);
  return m;
}
/** Likeness of the tag at one place; every `sx`-th column is enough for the rough pass. */
function markScore(lum: Uint8Array, W: number, m: { w: number; h: number; t: Float32Array }, x: number, y: number, sx: number): number {
  let n = 0, s = 0, ss = 0, c = 0, tt = 0, tm = 0;
  for (let j = 0; j < m.h; j++) { const row = (y + j) * W + x, q = j * m.w; for (let i = 0; i < m.w; i += sx) { const v = lum[row + i], t = m.t[q + i]; n++; s += v; ss += v * v; c += v * t; tt += t * t; tm += t; } }
  return (c - (s * tm) / n) / Math.sqrt(Math.max(1, ss - (s * s) / n) * Math.max(1, tt - (tm * tm) / n));
}
/** Find the site's tag on a page, in any of its looks and sizes: rows top..bottom (0..1) and its likeness. */
function findSiteMarks(r: Raster): { y: number; h: number; x: number; w: number; s: number }[] {
  const W = r.W, H = r.H, hits: { y: number; h: number; x: number; w: number; s: number }[] = [];
  if (W < 200) return hits;
  // rough pass at half size. The tag is coloured whatever it is stamped on: rows without colour on the left are skipped
  const W2 = W >> 1, H2 = H >> 1, half = new Uint8Array(W2 * H2), seen = new Float32Array(H2 + 1), side = Math.round(W2 * 0.28);
  for (let y = 0; y < H2; y++) {
    let c = 0;
    for (let x = 0; x < W2; x++) { const p = 2 * y * W + 2 * x; half[y * W2 + x] = (r.lum[p] + r.lum[p + 1] + r.lum[p + W] + r.lum[p + W + 1]) >> 2; if (x < side && r.sat[p] > 40) c++; }
    seen[y + 1] = seen[y] + c / side;
  }
  for (const look of MARK_LOOKS) for (let f = 0.225; f <= 0.43; f *= 1.07) {
    const m = markAt(Math.round(W2 * f), look), maxX = Math.round(W2 * 0.22);
    for (let y = 0; y + m.h < H2; y++) {
      if ((seen[y + m.h] - seen[y]) / m.h < (look.tilt ? 0.25 : 0.35)) continue;
      for (let x = 0; x <= maxX && x + m.w <= W2; x += 2) {
        if (markScore(half, W2, m, x, y, 3) < 0.36) continue;
        if (markScore(half, W2, m, x, y, 1) < 0.42) continue;
        // the exact size and place around a promising spot
        for (let dw = -4; dw <= 4; dw += 2) { const q = markAt(2 * m.w + dw, look); for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
          const X = 2 * x + dx, Y = 2 * y + dy;
          if (q.w < 0.225 * W || X < 0 || Y < 0 || X + q.w > W || Y + q.h > H) continue;
          const s = markScore(r.lum, W, q, X, Y, 1); if (s >= MODELS.markAt) hits.push({ y: Y / H, h: q.h / H, x: X / W, w: q.w / W, s });
        } }
      }
    }
  }
  hits.sort((a, b) => b.s - a.s);
  const out: typeof hits = [];
  for (const q of hits) if (!out.some((o) => q.y < o.y + o.h && o.y < q.y + q.h)) out.push(q);
  return out;
}
/**
 * Dicky, 11 Dec 2026: the "ASURASCANS.COM" tag must not be in the cut. It sits near the top or bottom edge of a panel,
 * so the box ends just before it. When that would cost over a quarter of the picture, the box becomes two: the part
 * above the tag and the part below it.
 */
function trimSiteMarks(r: Raster, boxes: Box[]): Box[] {
  const marks = findSiteMarks(r);
  if (!marks.length) return boxes;
  const k = r.W / r.H, gap = 0.006 * k; // k = one page width in page heights
  const cut = (b: Box): Box[] => {
    const bot = b.y + b.h;
    const m = marks.find((q) => q.x + q.w * 0.5 >= b.x && q.x + q.w * 0.5 <= b.x + b.w && q.y + q.h * 0.15 <= bot - 1e-6 && q.y + q.h * 0.85 >= b.y + 1e-6);
    if (!m) return [b];
    const up: Box = { ...b, h: m.y - gap - b.y }, low: Box = { ...b, y: m.y + m.h + gap, h: bot - (m.y + m.h + gap) };
    const big = up.h >= low.h ? up : low, rest = big === up ? low : up;
    if (big.h < 0.2 * k) return []; // hardly more than the tag itself
    const parts = big.h >= 0.75 * b.h || rest.h < 0.4 * k ? [big] : [up, low];
    return parts.flatMap(cut);
  };
  return boxes.flatMap(cut).map((b, i) => ({ ...b, order: i }));
}

/** What a box looks like as a picture: tone mix, paper, black, colour, fine texture, shape. */
function pictureFeatures(r: Raster, b: Box): number[] | null {
  const x0 = Math.max(0, Math.floor(b.x * r.W)), x1 = Math.min(r.W, Math.ceil((b.x + b.w) * r.W));
  const y0 = Math.max(0, Math.floor(b.y * r.H)), y1 = Math.min(r.H, Math.ceil((b.y + b.h) * r.H));
  if (x1 - x0 < 3 || y1 - y0 < 3) return null;
  const hist = new Uint32Array(256), W = r.W;
  let n = 0, white = 0, black = 0, sat = 0, tex = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const p = y * W + x, l = r.lum[p], s = r.sat[p];
    n++; hist[(l >> 2) * 4 + (s >> 6)]++;
    if (l > 235 && s < 16) white++; else if (l < 12) black++;
    if (s > 30) sat++;
    if (x + 1 < x1 && y + 1 < y1 && Math.abs(l - r.lum[p + 1]) + Math.abs(l - r.lum[p + W]) >= 3) tex++;
  }
  let ent = 0, mode = 0;
  for (const h of hist) if (h) { const q = h / n; ent -= q * Math.log2(q); if (q > mode) mode = q; }
  const asp = Math.log((y1 - y0) / (x1 - x0)), hw = Math.log((y1 - y0) / W);
  const f = [ent, mode, white / n, black / n, sat / n, tex / n, asp, b.w, hw];
  return [...f, ent * ent, mode * mode, f[2] * f[2], f[5] * f[5], asp * asp, b.w * b.w, hw * hw, ent * hw, f[2] * hw, b.w * asp, ent * b.w];
}
/** Chance that Dicky keeps this box although a learned rule wants to drop it. */
function keepChance(r: Raster, b: Box): number {
  const f = pictureFeatures(r, b);
  if (!f) return 0;
  const M = MODELS.guard; let s = M.w[f.length];
  f.forEach((v, j) => { s += (M.w[j] * (v - M.mu[j])) / M.sd[j]; });
  return 1 / (1 + Math.exp(-s));
}
/** swappable so the replay test can use models fitted without the page under test */
const MODELS = { guard: GUARD, seam: SEAM, markAt: 0.54, keepAt: 0.4, seamAt: 0.5, seamEase: 0.4, looksKept: (r: Raster, b: Box, _rule: string) => keepChance(r, b) > MODELS.keepAt };

const seamFeature = (r: Raster, b: Box, y0: number, n: number): number[][] => {
  const x0 = Math.max(0, Math.floor(b.x * r.W)), x1 = Math.min(r.W, Math.ceil((b.x + b.w) * r.W));
  const w = x1 - x0, L = r.lum, S = r.sat, W = r.W; const at = (x: number, j: number) => L[(y0 + j) * W + x];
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
  return out;
};
/** Per row of the box: how likely Dicky would end one panel and start the next there. */
function seamScores(r: Raster, b: Box, y0: number, n: number): Float32Array {
  const f = seamFeature(r, b, y0, n), out = new Float32Array(n);
  for (let j = 0; j < n; j++) {
    let s = 0;
    for (const t of MODELS.seam) { let k = 0; while (k < 7 && t.j[k] >= 0) k = f[j][t.j[k]] <= t.t[k] ? 2 * k + 1 : 2 * k + 2; s += t.v[k]; }
    out[j] = s;
  }
  return out;
}
/**
 * Divide rows a..z of a tall box where the picture changes. The taller the piece, the less sure the place has to be;
 * a tall piece without any such place stays whole (cutting through a character is worse than a long panel, which the
 * video scrolls anyway).
 */
function splitByPicture(score: Float32Array, a: number, z: number, wPx: number, maxAspect: number): [number, number][] {
  const asp = (z - a) / wPx;
  if (asp <= maxAspect) return [[a, z]];
  const pad = Math.round(0.6 * wPx), need = MODELS.seamAt - MODELS.seamEase * (asp - maxAspect);
  let best = -1, bv = -Infinity;
  for (let j = a + pad; j < z - pad; j++) if (score[j] > bv) { bv = score[j]; best = j; }
  if (best < 0 || bv < need) return [[a, z]];
  return [...splitByPicture(score, a, best, wPx, maxAspect), ...splitByPicture(score, best, z, wPx, maxAspect)];
}

// ---------------------------------------------------------------------------
// Refine guessed boxes the way Dicky does: keep the artwork, leave out blank/plain background and speech
// balloons at the ends, cut long plain stretches out of the middle, and split boxes that are too tall to watch.
// All three settings are learned from his own cuts (0 = he does not do it).
// ---------------------------------------------------------------------------
/** how many of his newest saved pages the cutter learns from (he has saved ~280: the old cap of 120 left most unused) */
export const TRAIN_PAGES = 180;

export interface RefineParams {
  artMin: number; gapRun: number; maxAspect: number;
  /** split at a straight horizontal frame/border line that runs across at least this share of the box width (0 = off) */
  lineRun?: number;
  /** drop a box whose average artwork share is below this: lone SFX lettering, balloons on plain background (0 = off) */
  minFill?: number;
  /** drop a box with fewer than this many distinct tones (brightness x colour): lettering on a flat background (0 = off) */
  minTones?: number;
  /** drop a band of speed lines (and the balloons on it) at the top/bottom of a box: streak share of the busy
   *  pixels at least this (0 = off). Dicky: "fokus hanya pada gambar", JOLT / IT ISN'T WORKING examples */
  endFx?: number;
  /** start/stop at a frame line near the top/bottom (line over at least this share of the width) when the strip
   *  beyond it holds far less artwork than the picture (0 = off) */
  endLine?: number;
  /** split a box taller than this many box widths at the best frame line (~3-4 normal snaps; 0 = off) */
  tallSplit?: number;
}
export const NO_REFINE: RefineParams = { artMin: 0, gapRun: 0, maxAspect: 0, lineRun: 0, minFill: 0, minTones: 0, endFx: 0, endLine: 0, tallSplit: 0 };

function shrinkRaster(r: Raster, W2: number): Raster {
  if (r.W <= W2) return r;
  const f = r.W / W2, H2 = Math.max(1, Math.round(r.H / f));
  const lum = new Uint8Array(W2 * H2), sat = new Uint8Array(W2 * H2), line = new Uint8Array(W2 * H2);
  for (let y = 0; y < H2; y++) for (let x = 0; x < W2; x++) {
    const p = Math.min(r.H - 1, Math.floor(y * f)) * r.W + Math.min(r.W - 1, Math.floor(x * f));
    lum[y * W2 + x] = r.lum[p]; sat[y * W2 + x] = r.sat[p];
  }
  // frame borders: a thin dark line or a sharp horizontal step, found at full size and kept (OR) in the small cell,
  // so a 1-pixel border is not lost when the picture is shrunk
  const L = r.lum, W = r.W;
  for (let y = 2; y < r.H - 2; y++) {
    const y2 = Math.min(H2 - 1, Math.floor(y / f));
    for (let x = 0; x < W; x++) {
      const p = y * W + x, l = L[p];
      const step = Math.abs(L[p - W] - L[p + W]) > 45;
      const thin = l + 40 < L[p - 2 * W] && l + 40 < L[p + 2 * W];
      if (step || thin) line[y2 * W2 + Math.min(W2 - 1, Math.floor(x / f))] = 1;
    }
  }
  return { W: W2, H: H2, lum, sat, line };
}

/** Rows of the box crossed by a straight horizontal line over at least `run` of its width (frame border / scene break). */
function lineRows(r: Raster, b: Box, run: number, y0: number, n: number): Uint8Array {
  const out = new Uint8Array(n);
  if (!r.line || !run) return out;
  const x0 = Math.max(0, Math.floor(b.x * r.W)), x1 = Math.min(r.W, Math.ceil((b.x + b.w) * r.W)), bw = Math.max(1, x1 - x0);
  let seam: Float32Array | undefined;
  for (let j = 0; j < n; j++) {
    const row = (y0 + j) * r.W; let best = 0, cur = 0;
    for (let x = x0; x < x1; x++) { if (r.line[row + x]) { cur++; if (cur > best) best = cur; } else cur = 0; }
    // a frame border is often hidden in part by a balloon crossing it: a line that starts at the box's left or
    // right side counts when it runs over 60% of the required share
    let left = 0, right = 0;
    while (x0 + left < x1 && r.line[row + x0 + left]) left++;
    while (x1 - 1 - right >= x0 && r.line[row + x1 - 1 - right]) right++;
    // ...but only when what hides the rest of it is a balloon (paper-white), not more artwork: a roof or railing
    // edge running out of the side of a picture is not a frame (Dicky, MURMUR/WHISPER panel)
    let off = 0, white = 0;
    if (best / bw < run) for (let x = x0; x < x1; x++) if (!r.line[row + x]) { off++; if (r.lum[row + x] > 200) white++; }
    const side = Math.max(left, right) / bw >= run * 0.6;
    // ...or Dicky's own cutting model sees a scene change there (a figure crossing a real frame)
    let seamOk = false;
    if (side && FIX.line && white < 0.6 * off && Math.max(left, right) / bw >= SIDE_LONG) seamOk = true;
    else if (side && FIX.line && white < 0.6 * off) { seam ??= seamScores(r, b, y0, n); for (let d = -4; d <= 4; d++) if (j + d >= 0 && j + d < n && seam[j + d] >= SIDE_SEAM) seamOk = true; }
    if (best / bw >= run || (side && (!FIX.line || white >= 0.6 * off || seamOk))) out[j] = 1;
  }
  return out;
}

/** Per row of the box: share of "artwork" pixels (textured and not paper-white). Plain colour, gradients = 0. */
function rowArt(r: Raster, b: Box): { y0: number; art: Float32Array } {
  const x0 = Math.max(0, Math.floor(b.x * r.W)), x1 = Math.min(r.W - 1, Math.ceil((b.x + b.w) * r.W));
  const y0 = Math.max(0, Math.floor(b.y * r.H)), y1 = Math.min(r.H - 1, Math.ceil((b.y + b.h) * r.H));
  const n = Math.max(0, y1 - y0), raw = new Float32Array(n);
  for (let j = 0; j < n; j++) {
    const y = y0 + j; let a = 0, c = 0, streak = 0;
    for (let x = x0; x < x1; x++) {
      const p = y * r.W + x, l = r.lum[p];
      const dx = Math.abs(l - r.lum[p + 1]), dy = y + 1 < r.H ? Math.abs(l - r.lum[p + r.W]) : 0;
      c++; if ((dx > 18 || dy > 18) && l < 215) a++;
      if (dx > 18 && dy < 8) streak++;
    }
    // speed lines / vertical streak effects: lots of left-right contrast but none up-down -> an effect, not artwork
    raw[j] = c && streak / c < 0.25 ? a / c : 0;
  }
  const art = new Float32Array(n), w = 2; // smooth over 5 rows so a line of text or one thin stroke does not decide
  for (let j = 0; j < n; j++) { let s = 0, k = 0; for (let d = -w; d <= w; d++) if (j + d >= 0 && j + d < n) { s += raw[j + d]; k++; } art[j] = s / k; }
  return { y0, art };
}

interface RowInfo { y0: number; art: Float32Array; lines?: Map<number, Uint8Array>; seam?: Float32Array }
const rowsBox = (r: Raster, b: Box, y0: number, a: number, z: number): Box => ({ x: b.x, w: b.w, y: (y0 + a) / r.H, h: (z - a) / r.H, order: b.order });

/** How many distinct tones (8 brightness x 4 colour steps) cover at least 1.5% of the rows a..z of the box each. */
function tonesOf(r: Raster, b: Box, y0: number, a: number, z: number): number {
  const x0 = Math.max(0, Math.floor(b.x * r.W)), x1 = Math.min(r.W, Math.ceil((b.x + b.w) * r.W));
  const hist = new Uint32Array(32); let n = 0;
  for (let y = y0 + a; y < Math.min(r.H, y0 + z); y++) for (let x = x0; x < x1; x++) { const p = y * r.W + x; hist[(r.lum[p] >> 5) * 4 + (r.sat[p] >> 6)]++; n++; }
  let k = 0; for (const h of hist) if (h >= 0.015 * n) k++;
  return k;
}

function refineOne(r: Raster, b: Box, rp: RefineParams, rows?: RowInfo): Box[] {
  const lineRun = rp.lineRun || 0, minFill = rp.minFill || 0, minTones = rp.minTones || 0;
  if (!rp.artMin && !rp.maxAspect && !lineRun && !minFill && !minTones) return [b];
  const info: RowInfo = rows || rowArt(r, b);
  const { y0, art } = info;
  const n = art.length, wPx = b.w * r.W;
  if (!n) return [b];
  const mean = (a: number, z: number) => { let s = 0; for (let j = a; j < z; j++) s += art[j]; return z > a ? s / (z - a) : 0; };
  // 1) frame borders: a straight line across the box is the edge of a picture / a scene break -> separate pieces.
  //    A piece cut off by a border that holds much less artwork than the main piece (a balloon poking over the
  //    frame, a strip of black) is dropped.
  let pieces: [number, number][] = [[0, n]];
  if (lineRun) {
    let ln = info.lines?.get(lineRun);
    if (!ln) { ln = lineRows(r, b, lineRun, y0, n); info.lines?.set(lineRun, ln); }
    pieces = [];
    let start = 0;
    for (let j = 0; j < n; j++) {
      if (!ln[j]) continue;
      let k = j; while (k + 1 < n && ln[k + 1]) k++;
      if (j - start > 0) pieces.push([start, j]);
      start = k + 1; j = k;
    }
    if (n - start > 0) pieces.push([start, n]);
    pieces = pieces.filter(([a, z]) => z - a >= 0.12 * wPx);
    if (pieces.length > 1) {
      const top = Math.max(...pieces.map(([a, z]) => mean(a, z)));
      pieces = pieces.filter(([a, z]) => mean(a, z) >= 0.5 * top || MODELS.looksKept(r, rowsBox(r, b, y0, a, z), 'garis'));
    }
    if (!pieces.length) pieces = [[0, n]];
  }
  // 2) artwork segments inside each piece; a run of non-art rows shorter than gapRun (in box widths) stays inside
  let segs: [number, number][] = [];
  for (const [pa, pz] of pieces) {
    if (!rp.artMin) { segs.push([pa, pz]); continue; }
    const minGap = rp.gapRun ? rp.gapRun * wPx : Infinity;
    const local: [number, number][] = [];
    let start = -1, lastArt = -1;
    for (let j = pa; j < pz; j++) {
      if (art[j] >= rp.artMin) {
        if (start < 0) start = j;
        else if (j - lastArt - 1 >= minGap) { local.push([start, lastArt + 1]); start = j; }
        lastArt = j;
      }
    }
    if (start >= 0) local.push([start, lastArt + 1]);
    const kept = local.filter(([a, z]) => z - a >= 0.12 * wPx);
    segs.push(...(kept.length ? kept : [[pa, pz] as [number, number]])); // nothing clearly art: leave it to the delete filter
  }
  // 3) mostly empty boxes (SFX lettering on plain background, a balloon on its own): not artwork
  if (minFill) segs = segs.filter(([a, z]) => mean(a, z) >= minFill);
  if (minTones) segs = segs.filter(([a, z]) => tonesOf(r, b, y0, a, z) >= minTones || MODELS.looksKept(r, rowsBox(r, b, y0, a, z), 'warna'));
  // 4) too tall to watch: split where the picture changes (a narrow decorative bar is not a strip)
  const out: [number, number][] = [];
  for (const [a, z] of segs) {
    if (!rp.maxAspect || b.w < 0.35 || z - a <= rp.maxAspect * wPx) { out.push([a, z]); continue; }
    const score = info.seam || (info.seam = seamScores(r, b, y0, n));
    out.push(...splitByPicture(score, a, z, wPx, rp.maxAspect));
  }
  return out.map(([a, z]) => ({ x: b.x, w: b.w, y: (y0 + a) / r.H, h: (z - a) / r.H, order: b.order }));
}

/** Longest straight-line run in each row of the box, as a share of its width (a line starting at a side counts /0.6). */
function lineShareRows(r: Raster, b: Box, y0: number, n: number): Float32Array {
  const out = new Float32Array(n);
  if (!r.line) return out;
  const x0 = Math.max(0, Math.floor(b.x * r.W)), x1 = Math.min(r.W, Math.ceil((b.x + b.w) * r.W)), bw = Math.max(1, x1 - x0);
  for (let j = 0; j < n; j++) {
    const row = (y0 + j) * r.W; let best = 0, cur = 0, left = 0, right = 0;
    for (let x = x0; x < x1; x++) { if (r.line[row + x]) { cur++; if (cur > best) best = cur; } else cur = 0; }
    while (x0 + left < x1 && r.line[row + x0 + left]) left++;
    while (x1 - 1 - right >= x0 && r.line[row + x1 - 1 - right]) right++;
    out[j] = Math.max(best, Math.max(left, right) / 0.6) / bw;
  }
  return out;
}

/** Speed-line band at the ends: rows where most busy pixels are vertical streaks (balloons on the band ride along). */
function trimEndFx(r: Raster, b: Box, S: number): Box {
  const x0 = Math.max(0, Math.floor(b.x * r.W)), x1 = Math.min(r.W - 1, Math.ceil((b.x + b.w) * r.W));
  const y0 = Math.max(0, Math.floor(b.y * r.H)), y1 = Math.min(r.H - 1, Math.ceil((b.y + b.h) * r.H));
  const n = Math.max(0, y1 - y0), wPx = b.w * r.W;
  if (n < 8) return b;
  const fx = new Uint8Array(n);
  for (let j = 0; j < n; j++) {
    const y = y0 + j; let st = 0, bz = 0, c = 0;
    for (let x = x0; x < x1; x++) {
      const p = y * r.W + x, l = r.lum[p];
      const dx = Math.abs(l - r.lum[p + 1]), dy = y + 1 < r.H ? Math.abs(l - r.lum[p + r.W]) : 0;
      c++; if (dx > 18 && dy < 8) st++; if (dx > 18 || dy > 18) bz++;
    }
    fx[j] = c && bz / c > 0.15 && st / bz >= S ? 1 : 0;
  }
  // longest run from the end where speed-line rows make up >= 70% and the last row is one
  const band = (from: number, step: 1 | -1) => {
    let cnt = 0, best = -1;
    for (let i = 0; i < n; i++) { const j = from + step * i; cnt += fx[j]; if (fx[j] && cnt / (i + 1) >= 0.7) best = i; }
    return best;
  };
  let top = 0, bot = n;
  const t = band(0, 1); if (t >= 0 && t + 1 >= 0.05 * wPx) top = t + 1;
  const d = band(n - 1, -1); if (d >= 0 && d + 1 >= 0.05 * wPx) bot = n - d - 1;
  if ((top === 0 && bot === n) || bot - top < 0.3 * wPx) return b;
  return { ...b, y: (y0 + top) / r.H, h: (bot - top) / r.H };
}

let PLAIN_WHITE = 0.6, PLAIN_SHARE = 0.85, FADE_ART = 0.02, FADE_DOWN = 2.5;
export function __setFade(v: number, d: number) { FADE_ART = v; FADE_DOWN = d; }
/** for tests only */
export function __setPlain(white: number, share: number) { PLAIN_WHITE = white; PLAIN_SHARE = share; }
/** Start/stop at the picture frame: a frame line near an end with far less artwork beyond it than inside. */
function trimEndLine(r: Raster, b: Box, L: number): Box {
  const { y0, art } = rowArt(r, b);
  const n = art.length, wPx = b.w * r.W;
  if (n < 10) return b;
  const ln = lineShareRows(r, b, y0, n);
  const pre = new Float64Array(n + 1); for (let j = 0; j < n; j++) pre[j + 1] = pre[j] + art[j];
  const mean = (a: number, z: number) => (z > a ? (pre[z] - pre[a]) / (z - a) : 0);
  // rows that are not picture: mostly paper-white (a balloon on the page) or mostly speed-line streaks
  const x0 = Math.max(0, Math.floor(b.x * r.W)), x1 = Math.min(r.W - 1, Math.ceil((b.x + b.w) * r.W));
  const plainPre = new Float64Array(n + 1);
  for (let j = 0; j < n; j++) {
    const y = y0 + j; let wh = 0, st = 0, bz = 0, c = 0;
    for (let x = x0; x < x1; x++) {
      const p = y * r.W + x, l = r.lum[p];
      const dx = Math.abs(l - r.lum[p + 1]), dy = y + 1 < r.H ? Math.abs(l - r.lum[p + r.W]) : 0;
      c++; if (l > 215) wh++; if (dx > 18 && dy < 8) st++; if (dx > 18 || dy > 18) bz++;
    }
    plainPre[j + 1] = plainPre[j] + (c && (wh / c >= PLAIN_WHITE || (bz / c > 0.15 && st / bz >= 0.6)) ? 1 : 0);
  }
  const plain = (a: number, z: number) => (z > a ? (plainPre[z] - plainPre[a]) / (z - a) : 0);
  // colour: share of clearly coloured pixels per row. A black-and-white strip (a balloon, lettering) beyond the
  // frame of a coloured picture is not part of it (Dicky: "fokus hanya pada gambar", never a balloon in any title)
  const colPre = new Float64Array(n + 1);
  for (let j = 0; j < n; j++) { const row = (y0 + j) * r.W; let c = 0; for (let x = x0; x < x1; x++) if (r.sat[row + x] > 40) c++; colPre[j + 1] = colPre[j] + c / Math.max(1, x1 - x0); }
  const colour = (a: number, z: number) => (z > a ? (colPre[z] - colPre[a]) / (z - a) : 0);
  const notPicture = (a: number, z: number, ia: number, iz: number) => mean(a, z) < 0.3 * mean(ia, iz) || (PLAIN_SHARE > 0 && plain(a, z) >= PLAIN_SHARE && plain(ia, iz) < 0.3) || (FIX.col && colour(a, z) < 0.005 && colour(ia, iz) > 0.15 && balloonShare(r, b, y0 + a, y0 + z) >= 0.3);
  const lim = Math.min(n - 1, Math.round(wPx)), skip = Math.round(0.04 * wPx);
  let top = 0, bot = n, best = -1, bestV = 0;
  for (let j = skip; j < lim; j++) if (ln[j] >= L && ln[j] > bestV && notPicture(0, j, j, n)) { bestV = ln[j]; best = j; }
  if (best > 0) top = best + 1;
  best = -1; bestV = 0;
  for (let j = n - 1 - skip; j > n - 1 - lim; j--) if (ln[j] >= L && ln[j] > bestV && notPicture(j + 1, n, top, j)) { bestV = ln[j]; best = j; }
  if (best > 0) bot = best;
  if ((top === 0 && bot === n) || bot - top < 0.3 * wPx) return b;
  return { ...b, y: (y0 + top) / r.H, h: (bot - top) / r.H };
}

/** Too tall to watch: split where the picture changes. */
function splitTall(r: Raster, b: Box, maxH: number): Box[] {
  const y0 = Math.max(0, Math.floor(b.y * r.H)), n = Math.min(r.H - 1, Math.ceil((b.y + b.h) * r.H)) - y0, wPx = b.w * r.W;
  if (b.w < 0.35 || n <= maxH * wPx) return [b];
  return splitByPicture(seamScores(r, b, y0, n), 0, n, wPx, maxH).map(([p, q]) => rowsBox(r, b, y0, p, q));
}

/** Mean top-to-bottom texture of a box (second difference 2 rows apart): ~0 for flat colour, fades and vertical streaks. */
function downTexture(r: Raster, b: Box): number {
  const x0 = Math.max(0, Math.floor(b.x * r.W)), x1 = Math.min(r.W, Math.ceil((b.x + b.w) * r.W));
  const y0 = Math.max(2, Math.floor(b.y * r.H)), y1 = Math.min(r.H - 2, Math.ceil((b.y + b.h) * r.H));
  let s = 0, n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const p = y * r.W + x; s += Math.abs(r.lum[p - 2 * r.W] + r.lum[p + 2 * r.W] - 2 * r.lum[p]); n++; }
  return n ? s / n : 99;
}

/** a side-only frame line over artwork needs at least this cut score from Dicky's seam model */
const SIDE_SEAM = -1, SIDE_LONG = 0.55;
/** for tests only: switch the 13 Dec rules off one by one */
const FIX = { line: 1, col: 1, fade: 1 }; export function __fix(o: Partial<typeof FIX>) { Object.assign(FIX, o); }

/**
 * Share of rows a..z of the box covered by speech balloons: paper-white blobs (not touching both sides) with some
 * lettering inside. Used to tell a balloon hanging past a frame from a black-and-white picture.
 */
function balloonShare(r: Raster, b: Box, ya: number, yz: number): number {
  const x0 = Math.max(0, Math.floor(b.x * r.W)), x1 = Math.min(r.W, Math.ceil((b.x + b.w) * r.W));
  const bw = x1 - x0, n = yz - ya;
  if (bw < 10 || n < 3) return 0;
  const paper = (p: number) => r.lum[p] > 215 && r.sat[p] < 30;
  const seen = new Uint8Array(bw * n), stack: number[] = [];
  let covered = 0;
  for (let j = 0; j < n; j++) for (let i = 0; i < bw; i++) {
    const q = j * bw + i; if (seen[q] || !paper((ya + j) * r.W + x0 + i)) continue;
    let area = 0, l = i, rr = i, t = j, z = j; seen[q] = 1; stack.push(q);
    while (stack.length) {
      const c = stack.pop()!, cj = (c / bw) | 0, ci = c - cj * bw; area++;
      if (ci < l) l = ci; if (ci > rr) rr = ci; if (cj < t) t = cj; if (cj > z) z = cj;
      for (const [di, dj] of [[ci - 1, cj], [ci + 1, cj], [ci, cj - 1], [ci, cj + 1]]) {
        if (di < 0 || di >= bw || dj < 0 || dj >= n) continue; const d = dj * bw + di;
        if (seen[d] || !paper((ya + dj) * r.W + x0 + di)) continue; seen[d] = 1; stack.push(d);
      }
    }
    const ww = rr - l + 1, hh = z - t + 1;
    if (ww < 0.15 * bw || (l === 0 && rr === bw - 1) || area < 0.45 * ww * hh || hh < 4) continue;
    let dark = 0, cnt = 0;
    for (let y = t + Math.round(0.2 * hh); y <= z - Math.round(0.2 * hh); y++) for (let x = l + Math.round(0.15 * ww); x <= rr - Math.round(0.15 * ww); x++) { cnt++; if (r.lum[(ya + y) * r.W + x0 + x] < 110) dark++; }
    if (cnt && dark / cnt >= 0.02 && dark / cnt <= 0.35) covered += area;
  }
  return covered / (bw * n);
}

/** Dicky's end rules after the learned trim: speed-line bands, then frame lines, then split what is still too tall. */
function finishBoxes(r: Raster, boxes: Box[], rp: RefineParams): Box[] {
  let out = boxes;
  if (rp.endFx) out = out.map((b) => trimEndFx(r, b, rp.endFx!));
  if (rp.endLine) out = out.map((b) => trimEndLine(r, b, rp.endLine!));
  if (rp.tallSplit) out = out.flatMap((b) => splitTall(r, b, rp.tallSplit!));
  // nothing but a fade or a band of speed lines (no textured artwork at all): not a panel (Dicky deleted every one)
  // (a fade with vertical speed lines has detail across but none from top to bottom: "YOUR AUNT." example)
  if (FIX.fade) out = out.filter((b) => { const { art } = rowArt(r, b); let s = 0; for (const v of art) s += v; return s / Math.max(1, art.length) >= FADE_ART && downTexture(r, b) >= FADE_DOWN; });
  return out;
}

export function refineBoxes(r: Raster, boxes: Box[], rp: RefineParams | undefined): Box[] {
  if (!rp) return boxes;
  return finishBoxes(r, boxes.flatMap((b) => refineOne(r, b, rp)), rp).map((b, i) => ({ ...b, order: i }));
}

/** Pick the refine settings that bring the guesses closest to Dicky's final cuts (0 = leave as is). */
function tuneRefine(pages: { r: Raster; base: Box[]; truth: Box[] }[]) {
  const pre = pages.map((pg) => ({ ...pg, rows: pg.base.map((b): RowInfo => ({ ...rowArt(pg.r, b), lines: new Map() })) }));
  const evalP = (rp: RefineParams) => pre.reduce((s, pg) => s + pageScore(finishBoxes(pg.r, pg.base.flatMap((b, i) => refineOne(pg.r, b, rp, pg.rows[i])), rp), pg.truth), 0) / Math.max(1, pre.length);
  const before = evalP(NO_REFINE);
  let best: RefineParams = NO_REFINE, bestS = before;
  const tryP = (rp: RefineParams) => { const sc = evalP(rp); if (sc > bestS + 0.002) { bestS = sc; best = rp; } };
  const trimGrid = () => {
    const keep = best;
    for (const artMin of [0, 0.04, 0.07, 0.1, 0.14, 0.2]) for (const gapRun of [0, 0.15, 0.3, 0.5]) for (const maxAspect of [0, 2.2, 3]) {
      if (!artMin && gapRun) continue;
      tryP({ ...keep, artMin, gapRun, maxAspect });
    }
  };
  trimGrid();
  // frame borders and empty boxes, on top of the best trim; then the trim once more with them on
  const keep = best;
  for (const lineRun of [0, 0.35, 0.5, 0.7, 0.85]) for (const minFill of [0, 0.03, 0.05, 0.08, 0.12, 0.16]) for (const minTones of [0, 4, 6, 8]) tryP({ ...keep, lineRun, minFill, minTones });
  if (best !== keep) trimGrid();
  // Dicky's standing rules (he said so himself, repeatedly): split at border lines and split too-tall boxes.
  // Older cuts in the dataset may not show them yet, so keep each rule on unless it clearly costs fit (> 1 point).
  const forced: string[] = [];
  const prefer = (key: 'lineRun' | 'minTones' | 'maxAspect' | 'endFx' | 'endLine' | 'tallSplit', values: number[]) => {
    if (best[key]) return;
    let pick: RefineParams | null = null, pickS = -Infinity;
    for (const v of values) { const rp = { ...best, [key]: v }; const sc = evalP(rp); if (sc > pickS) { pickS = sc; pick = rp; } }
    if (pick && pickS >= bestS - 0.01) { best = pick; bestS = pickS; forced.push(key); }
  };
  prefer('lineRun', [0.5, 0.7, 0.85]);
  // the guesses this is tuned on were already cleaned by this rule, so it always looks useless here: without this line
  // one press on Belajar switched it off and the lone effect lettering came back
  prefer('minTones', [6, 4]);
  prefer('maxAspect', [3, 2.2]);
  // his 14 before/after screenshots (6 Dec 2026): speed-line strips and balloons above/below a picture are not part
  // of it, the box starts at the frame, and a snap as tall as 3-4 normal ones is split. Tested on his 256 saved pages:
  // together +1.3 points on his newest 100.
  prefer('endFx', [0.8, 0.7]);
  prefer('endLine', [0.4, 0.55]);
  if (!best.maxAspect) prefer('tallSplit', [4, 4.5]);
  return { params: best, stats: { pages: pre.length, before, after: bestS, forced, rv: 5 } };
}

// ---------------------------------------------------------------------------
// Edge model: learned straight from WHERE Dicky puts the top and bottom of his boxes.
// For every row near a box edge we describe what lies outside and inside (artwork, frame line, speed lines,
// white/plain background, brightness) and a small logistic model learns which rows he picks as an edge.
// A guessed box's top/bottom then moves to the row he would most likely pick.
// ---------------------------------------------------------------------------
export interface EdgeModel { v: 1; w: number[]; win: number; minP: number }
const EDGE_K = 6;

interface RowFeat { art: Float32Array; line: Float32Array; streak: Float32Array; white: Float32Array; lum: Float32Array; std: Float32Array }
function rowFeatures(r: Raster, x0f: number, x1f: number): RowFeat {
  const H = r.H, x0 = Math.max(0, Math.floor(x0f * r.W)), x1 = Math.min(r.W - 1, Math.ceil(x1f * r.W)), bw = Math.max(1, x1 - x0);
  const f: RowFeat = { art: new Float32Array(H), line: new Float32Array(H), streak: new Float32Array(H), white: new Float32Array(H), lum: new Float32Array(H), std: new Float32Array(H) };
  for (let y = 0; y < H; y++) {
    let a = 0, st = 0, wh = 0, s = 0, s2 = 0, run = 0, best = 0;
    for (let x = x0; x < x1; x++) {
      const p = y * r.W + x, l = r.lum[p];
      const dx = Math.abs(l - r.lum[p + 1]), dy = y + 1 < H ? Math.abs(l - r.lum[p + r.W]) : 0;
      if ((dx > 18 || dy > 18) && l < 215) a++;
      if (dx > 18 && dy < 8) st++;
      if (l > 230) wh++;
      s += l; s2 += l * l;
      if (r.line?.[p]) { run++; if (run > best) best = run; } else run = 0;
    }
    const m = s / bw;
    f.art[y] = a / bw; f.streak[y] = st / bw; f.white[y] = wh / bw; f.lum[y] = m / 255;
    f.std[y] = Math.sqrt(Math.max(0, s2 / bw - m * m)) / 128; f.line[y] = best / bw;
  }
  return f;
}

/** Features of row j as an edge; d = +1 for a top edge (inside is below), -1 for a bottom edge. */
function edgeFeat(f: RowFeat, j: number, d: 1 | -1): number[] {
  const H = f.art.length;
  const avg = (a: Float32Array, from: number, step: number) => { let s = 0, k = 0; for (let i = 1; i <= EDGE_K; i++) { const y = from + step * i; if (y >= 0 && y < H) { s += a[y]; k++; } } return k ? s / k : 0; };
  const near = (a: Float32Array) => Math.max(a[Math.max(0, j - 1)], a[j], a[Math.min(H - 1, j + 1)]);
  const ai = avg(f.art, j, d), ao = avg(f.art, j, -d as 1 | -1);
  const si = avg(f.streak, j, d), so = avg(f.streak, j, -d as 1 | -1);
  const wi = avg(f.white, j, d), wo = avg(f.white, j, -d as 1 | -1);
  const li = avg(f.lum, j, d), lo = avg(f.lum, j, -d as 1 | -1);
  const di = avg(f.std, j, d), dO = avg(f.std, j, -d as 1 | -1);
  return [1, ai, ao, ai - ao, near(f.line), Math.max(f.line[Math.max(0, j - d)], f.line[Math.max(0, Math.min(H - 1, j - 2 * d))]), si, so, so - si, wi, wo, wo - wi, li, lo, Math.abs(li - lo), di, dO, di - dO];
}
const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));
const dot = (w: number[], x: number[]) => { let s = 0; for (let i = 0; i < x.length; i++) s += w[i] * x[i]; return s; };

interface EdgeSample { x: number[]; y: 0 | 1; g: number }
/** Samples around his real edges: rows within the search window, label 1 within one row of his edge. */
function edgeSamples(r: Raster, base: Box[], truth: Box[], win: number, g: number): EdgeSample[] {
  const out: EdgeSample[] = [];
  for (const m of matchBoxes(base, truth, 0.2)) {
    const b = base[m.p], t = truth[m.t];
    const f = rowFeatures(r, Math.min(b.x, t.x), Math.max(b.x + b.w, t.x + t.w));
    const wRows = Math.max(4, Math.round(win * b.w * r.W));
    for (const [edge, guess, d] of [[t.y, b.y, 1], [t.y + t.h, b.y + b.h, -1]] as [number, number, 1 | -1][]) {
      const tj = Math.round(edge * r.H), gj = Math.round(guess * r.H);
      const lo = Math.max(1, Math.min(tj, gj) - wRows), hi = Math.min(r.H - 2, Math.max(tj, gj) + wRows);
      for (let j = lo; j <= hi; j++) out.push({ x: edgeFeat(f, j, d), y: Math.abs(j - tj) <= 1 ? 1 : 0, g });
    }
  }
  return out;
}

function fitLogistic(samples: EdgeSample[], epochs = 60, lr = 0.15, l2 = 1e-3): number[] {
  const n = samples[0]?.x.length || 0, w = new Array(n).fill(0);
  const pos = samples.filter((s) => s.y).length, neg = samples.length - pos;
  if (!pos || !neg) return w;
  const wPos = neg / pos; // balance: one edge row vs many non-edge rows
  for (let e = 0; e < epochs; e++) {
    const grad = new Array(n).fill(0);
    for (const s of samples) {
      const err = (sigmoid(dot(w, s.x)) - s.y) * (s.y ? wPos : 1);
      for (let i = 0; i < n; i++) grad[i] += err * s.x[i];
    }
    for (let i = 0; i < n; i++) w[i] -= lr * (grad[i] / samples.length + l2 * w[i]);
  }
  return w;
}

/** Move each box's top and bottom to the row Dicky would most likely pick (within the window). */
function adjustEdges(r: Raster, boxes: Box[], m: EdgeModel | undefined): Box[] {
  if (!m || m.v !== 1) return boxes;
  return boxes.map((b) => {
    const f = rowFeatures(r, b.x, b.x + b.w);
    const wRows = Math.max(4, Math.round(m.win * b.w * r.W));
    const pick = (cur: number, d: 1 | -1) => {
      const cj = Math.round(cur * r.H);
      let best = cj, bestP = m.minP;
      for (let j = Math.max(1, cj - wRows); j <= Math.min(r.H - 2, cj + wRows); j++) {
        const p = sigmoid(dot(m.w, edgeFeat(f, j, d)));
        if (p > bestP) { bestP = p; best = j; }
      }
      return best / r.H;
    };
    let top = pick(b.y, 1), bot = pick(b.y + b.h, -1);
    if (bot - top < 0.3 * (b.h)) { top = b.y; bot = b.y + b.h; } // never squash a box to a sliver
    return { ...b, y: top, h: bot - top };
  });
}

/**
 * Train the edge model honestly: fit on the older pages, measure on the newest ones (never seen), and only
 * switch it on when it brings the guesses closer to his cuts there. Then fit on everything.
 */
function trainEdges(pages: { r: Raster; base: Box[]; truth: Box[]; g: number }[]) {
  const evalM = (set: typeof pages, m?: EdgeModel) => set.reduce((s, pg) => s + pageScore(adjustEdges(pg.r, pg.base, m), pg.truth), 0) / Math.max(1, set.length);
  if (pages.length < 6) return { model: undefined, stats: { pages: pages.length, test: 0, before: 0, after: 0, on: false } };
  const cut = Math.max(1, Math.floor(pages.length * 0.25));
  const train = pages.slice(0, pages.length - cut), test = pages.slice(pages.length - cut);
  let best: { win: number; minP: number; w: number[]; sc: number } | null = null;
  const before = evalM(test);
  for (const win of [0.25, 0.5]) {
    const w = fitLogistic(train.flatMap((pg) => edgeSamples(pg.r, pg.base, pg.truth, win, pg.g)));
    for (const minP of [0.5, 0.7, 0.85]) {
      const sc = evalM(test, { v: 1, w, win, minP });
      if (!best || sc > best.sc) best = { win, minP, w, sc };
    }
  }
  const on = !!best && best.sc > before + 0.005;
  const stats = { pages: pages.length, test: test.length, before, after: on ? best!.sc : before, on };
  if (!on) return { model: undefined, stats };
  const w = fitLogistic(pages.flatMap((pg) => edgeSamples(pg.r, pg.base, pg.truth, best!.win, pg.g)));
  return { model: { v: 1, w, win: best!.win, minP: best!.minP } as EdgeModel, stats };
}

function trainGroup(pages: PreparedPage[]) {
  const dir = readingDirectionOf(pages.map((p) => p.rec));
  const candidates = [...gridParams(dir)];
  const totals = new Float64Array(candidates.length);
  for (const pg of pages) {
    candidates.forEach((c, i) => {
      totals[i] += weightOf(pg.rec) * pageScore(cutWithIntegral(pg.integrals.get(`${c.bgLight}:${c.darkGutters}`)!, c), pg.rec.boxes);
    });
  }
  let best = 0;
  totals.forEach((v, i) => { if (v > totals[best]) best = i; });
  const params: CutParams = { ...candidates[best], pad: { ...DEFAULT_PARAMS.pad } };

  // learn padding: how far Dicky's edges sit outside (+) / inside (-) the detected content
  const d = { top: [] as number[], right: [] as number[], bottom: [] as number[], left: [] as number[] };
  for (const pg of pages) {
    const I = pg.integrals.get(`${params.bgLight}:${params.darkGutters}`)!;
    const pred = cutWithIntegral(I, params);
    const ratio = I.H / I.W; // height-relative -> width-relative
    for (const m of matchBoxes(pred, pg.rec.boxes, 0.5)) {
      const p = pred[m.p], t = pg.rec.boxes[m.t];
      d.left.push(p.x - t.x);
      d.right.push((t.x + t.w) - (p.x + p.w));
      d.top.push((p.y - t.y) * ratio);
      d.bottom.push(((t.y + t.h) - (p.y + p.h)) * ratio);
    }
  }
  const clamp = (v: number) => Math.max(-0.05, Math.min(0.08, v));
  const padded: CutParams = { ...params, pad: { top: clamp(median(d.top)), right: clamp(median(d.right)), bottom: clamp(median(d.bottom)), left: clamp(median(d.left)) } };

  const score = (p: CutParams) => pages.reduce((s, pg) => s + pageScore(cutWithIntegral(pg.integrals.get(`${p.bgLight}:${p.darkGutters}`)!, p), pg.rec.boxes), 0) / pages.length;
  const unpadded = totals[best] / pages.length;
  const withPad = score(padded);
  const baseline = score({ ...DEFAULT_PARAMS, readingDirection: dir });
  return withPad >= unpadded ? { params: padded, score: withPad, baseline } : { params, score: unpadded, baseline };
}

export async function trainCutStyle(onProgress?: (msg: string, frac: number) => void): Promise<StyleProfile> {
  const records = await listCutRecords();
  const all = latestPerPage(records).filter((r) => r.mode !== 'single');
  if (!all.length) throw new Error('Belum ada data potongan. Potong beberapa halaman secara manual dulu.');
  const sample = all.slice(-TRAIN_PAGES); // newest pages reflect the current style best
  const prepared: PreparedPage[] = [];
  for (let i = 0; i < sample.length; i++) {
    onProgress?.(`Membaca halaman ${i + 1}/${sample.length}`, (i / sample.length) * 0.6);
    const p = await preparePage(sample[i]);
    if (p) prepared.push(p);
    await new Promise((r) => setTimeout(r, 0));
  }
  if (!prepared.length) throw new Error('Gambar halaman di dataset tidak ditemukan.');

  const groups: Record<string, PreparedPage[]> = { '*': prepared };
  for (const p of prepared) {
    const c = p.rec.category || 'Unknown';
    (groups[c] ||= []).push(p);
  }
  const profile: StyleProfile = { version: 1, trainedAt: new Date().toISOString(), pagesUsed: prepared.length, baselineScore: 0, score: 0, params: {}, scores: {} };
  const keys = Object.keys(groups).filter((k) => k === '*' || groups[k].length >= MIN_PAGES_PER_CATEGORY);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    onProgress?.(`Mempelajari gaya ${k === '*' ? 'umum' : k} (${groups[k].length} halaman)`, 0.6 + (i / keys.length) * 0.4);
    await new Promise((r) => setTimeout(r, 0));
    const res = trainGroup(groups[k]);
    profile.params[k] = res.params;
    profile.scores[k] = { pages: groups[k].length, score: res.score, baseline: res.baseline };
  }
  profile.score = profile.scores['*'].score;
  profile.baselineScore = profile.scores['*'].baseline;
  // learn what he deletes; judge it fairly: leave each page out, learn from the others, test on that page
  // a deletion stays a lesson even when the page was cut again later (the newer record then has nothing to delete)
  const inSample = new Set(prepared.map((p) => p.rec));
  const older = records.filter((r) => !inSample.has(r) && r.editStats && r.editStats.removed > 0 && r.suggestion?.boxes.length).slice(-300);
  for (let i = 0; i < older.length; i++) {
    onProgress?.(`Membaca hapusan lama ${i + 1}/${older.length}`, 0.95);
    const url = await pageImageFor(older[i]);
    if (!url) continue;
    const ex = rejectExamplesOf(older[i], await rasterize(url)).filter((e) => e.del);
    if (ex.length) prepared.push({ rec: older[i], integrals: new Map(), examples: ex });
    await new Promise((r) => setTimeout(r, 0));
  }
  prepared.forEach((pg, i) => pg.examples.forEach((e) => { e.p = i; }));
  profile.reject = buildRejectModel(prepared.flatMap((p) => p.examples));
  if (profile.reject) profile.rejectStats = tuneReject(profile.reject);
  // how he trims and splits: start from what the cutter guessed (or the Gaya Saya guess he corrected)
  const gp = profile.params['*'];
  const refineSet = prepared.filter((pg) => pg.small && pg.integrals.size && pg.rec.boxes.length).slice(-Math.round(TRAIN_PAGES * 0.8)).map((pg) => ({
    r: pg.small!, truth: pg.rec.boxes,
    base: pg.rec.suggestion?.boxes.length ? pg.rec.suggestion.boxes : cutWithIntegral(pg.integrals.get(`${gp.bgLight}:${gp.darkGutters}`)!, gp),
  }));
  const tuned = tuneRefine(refineSet);
  profile.refine = tuned.params; profile.refineStats = tuned.stats;
  // edges: start from the refined guess, learn where he really puts top and bottom (oldest -> newest)
  const edgeSet = refineSet.map((pg, i) => ({ r: pg.r, truth: pg.truth, base: refineBoxes(pg.r, pg.base, profile.refine), g: i }));
  onProgress?.('Belajar tepi kotak dari potonganmu...', 0.97);
  await new Promise((r) => setTimeout(r, 0));
  const edges = trainEdges(edgeSet);
  profile.edges = edges.model; profile.edgeStats = edges.stats;
  for (const pg of prepared) delete pg.small;
  const previous = await getStyleProfile();
  const summary = await datasetSummary();
  profile.history = [...(previous?.history || []), {
    trainedAt: profile.trainedAt, pages: profile.pagesUsed, score: profile.score, baseline: profile.baselineScore,
    suggestionAccuracy: summary.suggestionAccuracy,
  }].slice(-100);
  await saveStyleProfile(profile);
  onProgress?.('Selesai', 1);
  return profile;
}

/** What a finished box looks like to the learned delete model (see DROP in cutModels). */
function dropFeatures(sm: Raster, b: Box, n: number): number[] | null {
  const pf = pictureFeatures(sm, b); if (!pf) return null;
  const { art } = rowArt(sm, b); let s = 0, busy = 0; for (const v of art) { s += v; if (v > 0.15) busy++; }
  const L = Math.max(1, art.length), y0 = Math.round(b.y * sm.H), y1 = Math.round((b.y + b.h) * sm.H);
  return [...pf.slice(0, 9), s / L, busy / L, balloonShare(sm, b, y0, y1), downTexture(sm, b), (b.h * sm.H) / (b.w * sm.W), n];
}
/** Drop the boxes Dicky would delete (balloons over background, empty/effect strips); never a box that looks like a picture he keeps. */
function dropLearned(sm: Raster, boxes: Box[], title?: string): Box[] {
  const [at, guard] = (title && DROP_AT[title]) || DROP_AT['*'];
  return boxes.filter((b) => {
    const f = dropFeatures(sm, b, boxes.length); if (!f) return true;
    let s = 0; for (const t of DROP) { let k = 0; while (k < 7 && t.j[k] >= 0) k = Math.fround(f[t.j[k]]) <= t.t[k] ? 2 * k + 1 : 2 * k + 2; s += t.v[k]; }
    return !(s > at && keepChance(sm, b) <= guard);
  });
}

export async function suggestCutsLocal(pageUrl: string, category?: string, title?: string): Promise<Rect1000[]> {
  const profile = await getStyleProfile();
  const params = (category && profile?.params[category]) || profile?.params['*'] || DEFAULT_PARAMS;
  const r = await rasterize(pageUrl);
  if (isSiteCard(r, { x: 0, y: 0, w: 1, h: 1, order: 0 })) return []; // the whole page is the site's cover/credit card
  const cut = cutWithIntegral(inkIntegral(r, params.bgLight, params.darkGutters), params);
  const small = shrinkRaster(r, 120);
  const boxes = adjustEdges(small, refineBoxes(small, cut, profile?.refine), profile?.edges);
  return dropLearned(small, trimSiteMarks(r, filterRejected(profile?.reject, r, boxes, small)), title).map(toRect1000);
}

/**
 * Honest report of one save: how much of the Gaya Saya guess survived (pooled over all pages,
 * so 9 deleted boxes in a 65-panel chapter really lower the number).
 */
export function correctionReport(pages: { suggestion: Rect1000[] | null; final: Rect1000[] }[]) {
  let kept = 0, adjusted = 0, added = 0, removed = 0, iouSum = 0, denom = 0;
  for (const p of pages) {
    if (!p.suggestion) continue;
    const s = p.suggestion.map(toBox), f = p.final.map(toBox);
    const m = matchBoxes(s, f, 0.3);
    const st = editStats(s, f);
    kept += st.kept; adjusted += st.adjusted; added += st.added; removed += st.removed;
    iouSum += m.reduce((a, x) => a + x.iou, 0); denom += Math.max(s.length, f.length);
  }
  return { kept, adjusted, added, removed, accuracy: denom ? iouSum / denom : null };
}

/** Recent pages of the same category with their page image, for few-shot prompting. */
export async function getFewShotExamples(category: string | undefined, max = 3) {
  const recs = latestPerPage(await listCutRecords())
    .filter((r) => r.mode !== 'single' && r.boxes.length && (!category || r.category === category))
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    .slice(0, max);
  const out: { imageUrl: string; boxes: Box[] }[] = [];
  for (const r of recs) {
    const url = await pageImageFor(r);
    if (url) out.push({ imageUrl: url, boxes: [...r.boxes].sort((a, b) => a.order - b.order) });
  }
  return out;
}

export async function datasetSummary() {
  const recs = await listCutRecords();
  const pages = latestPerPage(recs);
  // last 30 pages that started from a suggestion: how close the suggestion was to the final cut
  const corrected = recs.filter((r) => r.suggestion && r.editStats).slice(-30);
  // pooled over boxes (not averaged per page): pages without changes must not hide the deleted boxes
  let iouSum = 0, denom = 0;
  for (const r of corrected) {
    iouSum += matchBoxes(r.suggestion!.boxes, r.boxes).reduce((a, x) => a + x.iou, 0);
    denom += Math.max(r.suggestion!.boxes.length, r.boxes.length);
  }
  const acceptance = denom ? iouSum / denom : null;
  const byCategory: Record<string, number> = {};
  for (const p of pages) byCategory[p.category || 'Unknown'] = (byCategory[p.category || 'Unknown'] || 0) + 1;
  // Gaya Saya / AI guesses Dicky fixed, and how many of them the last training already used
  const profile = await getStyleProfile().catch(() => null);
  const fixes = recs.filter((r) => r.editStats && r.editStats.adjusted + r.editStats.added + r.editStats.removed > 0);
  const learnedFixes = profile ? fixes.filter((r) => r.createdAt <= profile.trainedAt).length : 0;
  return {
    records: recs.length, pages: pages.length, panels: pages.reduce((s, p) => s + p.boxes.length, 0), byCategory, suggestionAccuracy: acceptance,
    corrections: fixes.length, learnedCorrections: learnedFixes, trainedAt: profile?.trainedAt || null,
    accuracyHistory: (profile?.history || []).map((h) => h.suggestionAccuracy).filter((v): v is number => v != null).slice(-20),
  };
}

/** for tests only */
export const __refineTest = { shrinkRaster, refineOne, tuneRefine, rowArt, tonesOf, trainEdges, adjustEdges, refineBoxes };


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

interface Raster { W: number; H: number; lum: Uint8Array; sat: Uint8Array }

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
function inkIntegral(r: Raster, bgLight: number, darkGutters: boolean) {
  const { W, H, lum, sat } = r;
  const S = new Int32Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) {
    let row = 0;
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      const bg = (lum[p] >= bgLight && sat[p] < 40) || (darkGutters && lum[p] <= 35 && sat[p] < 40);
      row += bg ? 0 : 1;
      S[(y + 1) * (W + 1) + x + 1] = S[y * (W + 1) + x + 1] + row;
    }
  }
  return { W, H, sum: (x0: number, y0: number, x1: number, y1: number) => S[y1 * (W + 1) + x1] - S[y0 * (W + 1) + x1] - S[y1 * (W + 1) + x0] + S[y0 * (W + 1) + x0] };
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
      else if (gapRun >= minGapPx) { segs.push([start, lastInk + 1]); start = t; }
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

interface PreparedPage { rec: CutRecord; integrals: Map<string, Integral> }

async function preparePage(rec: CutRecord): Promise<PreparedPage | null> {
  const url = await pageImageFor(rec);
  if (!url) return null;
  const r = await rasterize(url);
  const integrals = new Map<string, Integral>();
  for (const bg of GRID.bgLight) for (const dk of GRID.darkGutters) integrals.set(`${bg}:${dk}`, inkIntegral(r, bg, dk));
  return { rec, integrals };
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
  const all = latestPerPage(await listCutRecords()).filter((r) => r.mode !== 'single');
  if (!all.length) throw new Error('Belum ada data potongan. Potong beberapa halaman secara manual dulu.');
  const sample = all.slice(-120); // newest pages reflect the current style best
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

export async function suggestCutsLocal(pageUrl: string, category?: string): Promise<Rect1000[]> {
  const profile = await getStyleProfile();
  const params = (category && profile?.params[category]) || profile?.params['*'] || DEFAULT_PARAMS;
  return (await autoCutPage(pageUrl, params)).map(toRect1000);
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
  const acceptance = corrected.length
    ? corrected.reduce((s, r) => s + pageScore(r.suggestion!.boxes, r.boxes), 0) / corrected.length
    : null;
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

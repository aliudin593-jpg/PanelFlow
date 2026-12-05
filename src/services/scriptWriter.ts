// Writes the narration for a chapter from the ORIGINAL pages, not the cut panels.
//
// Dicky's cuts often leave speech balloons out, so each page is sent once with
// his panels drawn on it as numbered boxes (P1, P2...). The AI reads the whole
// page, assigns balloons that fall outside or across boxes to the nearest panel
// in reading order, and writes one narration per box. One image per page is
// also far cheaper than one image per panel.
//
// Memory: the title's codex (names + looks + short synopsis) goes in the cached
// system prompt, so characters are called by name in later chapters without
// re-reading old chapters.
import { visionJson, type VisionPart } from './ai';
import { codexForPrompt, mergeCodex, touchCodex, CODEX_UPDATE_SCHEMA, emptyCodex, type CodexUpdate, type StoryCodex } from './storyMemory';

export interface ScriptPanelInput {
  id: string;
  imageUrl: string;
  pageUrl?: string;
  rect?: { x: number; y: number; width: number; height: number }; // 0..1000 on the page
  context?: string;
  scriptLength?: string;
}

export interface ScriptResult { id: string; script: string; dialogue: string }

const lengthInstruction = (s?: string) =>
  s === 'Short' ? 'very brief, 1 sentence' : s === 'Detailed' ? 'detailed, 4+ sentences' : 'normal, 1-3 sentences';

const COLORS = ['#ff1f6b', '#00b3ff', '#ffb300', '#00c853', '#aa00ff', '#ff6d00'];

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Gagal memuat halaman'));
    img.src = url;
  });
}

interface Segment { y0: number; y1: number; panels: { label: string; p: ScriptPanelInput }[] }

/** Split a page into parts the AI can read (webtoon strips are very tall). */
export function planSegments(panels: ScriptPanelInput[], PW: number, PH: number, maxAspect = 2.2): Segment[] {
  const sorted = [...panels].sort((a, b) => a.rect!.y - b.rect!.y);
  const segs: Segment[] = [];
  let cur: Segment | null = null;
  let prevEnd = 0;
  for (const p of sorted) {
    const top = (p.rect!.y / 1000) * PH, bottom = ((p.rect!.y + p.rect!.height) / 1000) * PH;
    if (cur && bottom - cur.y0 > PW * maxAspect) { prevEnd = cur.y1; segs.push(cur); cur = null; }
    if (!cur) cur = { y0: Math.max(0, Math.min(prevEnd, top)), y1: bottom, panels: [] };
    cur.y1 = Math.max(cur.y1, bottom);
    cur.panels.push({ label: '', p });
  }
  if (cur) segs.push(cur);
  if (segs.length) { segs[0].y0 = 0; segs[segs.length - 1].y1 = PH; }
  return segs;
}

/** The page (part) with Dicky's panels drawn as numbered boxes. */
async function annotate(page: HTMLImageElement, seg: Segment, maxW = 1000, maxH = 1600) {
  const PW = page.naturalWidth, PH = page.naturalHeight;
  const sh = seg.y1 - seg.y0;
  const scale = Math.min(1, maxW / PW, maxH / sh);
  const c = document.createElement('canvas');
  c.width = Math.round(PW * scale); c.height = Math.round(sh * scale);
  const g = c.getContext('2d')!;
  g.drawImage(page, 0, seg.y0, PW, sh, 0, 0, c.width, c.height);
  const lw = Math.max(3, Math.round(c.width / 250)), fs = Math.max(16, Math.round(c.width / 32));
  seg.panels.forEach(({ label, p }, i) => {
    const r = p.rect!;
    const x = (r.x / 1000) * PW * scale, y = ((r.y / 1000) * PH - seg.y0) * scale;
    const w = (r.width / 1000) * PW * scale, h = (r.height / 1000) * PH * scale;
    const col = COLORS[i % COLORS.length];
    g.strokeStyle = col; g.lineWidth = lw; g.strokeRect(x, y, w, h);
    g.font = `bold ${fs}px sans-serif`;
    const tw = g.measureText(label).width + fs * 0.5;
    g.fillStyle = col; g.fillRect(x, y, tw, fs * 1.3);
    g.fillStyle = '#fff'; g.fillText(label, x + fs * 0.25, y + fs * 1.02);
  });
  return c.toDataURL('image/jpeg', 0.85);
}

const RESULT_SCHEMA = {
  type: 'object',
  properties: {
    panels: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          label: { type: 'string', description: 'P1, P2 ... as drawn on the page' },
          dialogue: { type: 'string', description: 'Transcript of the balloons/captions that belong to this panel, one "Speaker: text" per line, empty if none' },
          script: { type: 'string' },
        },
        required: ['label', 'dialogue', 'script'],
        additionalProperties: false,
      },
    },
    codexUpdates: CODEX_UPDATE_SCHEMA,
  },
  required: ['panels', 'codexUpdates'],
  additionalProperties: false,
};

function systemPrompt(language: string, memory: string, lore: string) {
  return `You are a professional comic scriptwriter and narrator for short narrated comic videos.
You get ORIGINAL comic pages. The editor's panels are drawn on them as coloured boxes labelled P1, P2 ...
The boxes are often cut loosely: speech balloons, captions and narration boxes may sit outside a box or be cut in half.
Read the WHOLE page in reading order, and give every balloon/caption to the panel it belongs to; text outside all boxes goes to the nearest box in reading order. Never drop dialogue.
For each box write a cinematic voiceover narration in ${language} that tells what happens and what is said (narrate it; do not copy the text word for word). Follow each box's required length. Keep the story continuous.
Names: when a character, place, object, group or skill matches the "Known names" below (by name, alias, or looks), always call it by its name; never call a known character "the old man", "the thin guy" or by appearance. If someone new is named on the page, use that name and add a codexUpdate. For an important unnamed recurring character, add a short placeholder entry; when the comic later names them, send an update with renameFrom = the placeholder.
Only send codexUpdates for things that are new or changed; keep them short.${memory ? `\n\n${memory}` : ''}${lore ? `\n\nExtra lore from the editor:\n${lore}` : ''}`;
}

/**
 * Narrate `panels` (in reading order). Returns the scripts plus the updated codex.
 * onProgress(done, total) counts AI requests.
 */
export async function generateChapterScripts(opts: {
  panels: ScriptPanelInput[];
  language: string;
  scriptLength: string;
  codex?: StoryCodex;
  chapterName: string;
  lore?: string;
  previousScripts?: string[];
  onProgress?: (done: number, total: number) => void;
}): Promise<{ scripts: ScriptResult[]; codex: StoryCodex }> {
  const startCodex = opts.codex || emptyCodex();
  const system = systemPrompt(opts.language, codexForPrompt(startCodex), opts.lore || '');
  let codex = startCodex;
  const learned: CodexUpdate[] = [];
  const results: ScriptResult[] = [];
  const recent = [...(opts.previousScripts || [])];

  // group by original page, keeping reading order of first appearance
  type Job = { image: string; panels: { label: string; p: ScriptPanelInput }[] };
  const jobs: Job[] = [];
  const byPage = new Map<string, ScriptPanelInput[]>();
  const loose: ScriptPanelInput[] = [];
  const pageOrder: string[] = [];
  for (const p of opts.panels) {
    if (p.pageUrl && p.rect) {
      if (!byPage.has(p.pageUrl)) { byPage.set(p.pageUrl, []); pageOrder.push(p.pageUrl); }
      byPage.get(p.pageUrl)!.push(p);
    } else loose.push(p);
  }
  for (const url of pageOrder) {
    const page = await loadImage(url);
    const group = byPage.get(url)!;
    for (const seg of planSegments(group, page.naturalWidth, page.naturalHeight)) {
      // label in the editor's order, not top-to-bottom
      seg.panels.sort((a, b) => group.indexOf(a.p) - group.indexOf(b.p));
      seg.panels.forEach((x, i) => { x.label = `P${i + 1}`; });
      jobs.push({ image: await annotate(page, seg), panels: seg.panels });
    }
  }
  // panels without an original page (old projects): fall back to the panel image itself
  for (const p of loose) jobs.push({ image: p.imageUrl, panels: [{ label: 'P1', p }] });

  for (let j = 0; j < jobs.length; j++) {
    opts.onProgress?.(j, jobs.length + 1);
    const job = jobs[j];
    const parts: VisionPart[] = [];
    const newNames = learned.length ? `Learned earlier in this chapter:\n${learned.map((u) => `- ${u.name} [${u.kind}]${u.looks ? ` | looks: ${u.looks}` : ''}${u.notes ? ` | ${u.notes}` : ''}`).join('\n')}\n` : '';
    const prev = recent.length ? `Previous narration:\n${recent.slice(-3).join('\n')}\n` : '';
    parts.push({ text: `${newNames}${prev}Chapter: ${opts.chapterName}\nBoxes to narrate:\n${job.panels.map(({ label, p }) => `${label}: length ${lengthInstruction(p.scriptLength || opts.scriptLength)}${p.context ? `; editor note: ${p.context}` : ''}`).join('\n')}` });
    parts.push({ image: job.image });
    parts.push({ text: 'Return one entry per box above, with the same labels.' });
    const out = await visionJson<{ panels: { label: string; dialogue: string; script: string }[]; codexUpdates: CodexUpdate[] }>(system, parts, RESULT_SCHEMA);
    for (const { label, p } of job.panels) {
      const r = out.panels?.find((x) => x.label?.trim().toUpperCase() === label);
      if (!r) continue;
      results.push({ id: p.id, script: r.script || '', dialogue: r.dialogue || '' });
      if (r.script) recent.push(r.script);
    }
    if (out.codexUpdates?.length) {
      learned.push(...out.codexUpdates);
      codex = mergeCodex(codex, out.codexUpdates, opts.chapterName);
    }
  }

  // roll the synopsis forward with a small text-only request
  opts.onProgress?.(jobs.length, jobs.length + 1);
  if (results.length) {
    try {
      const s = await visionJson<{ synopsis: string }>(
        `You keep a running synopsis of a comic for a narrator. Write in ${opts.language}. Max 120 words. Keep major plot points, goals and relationships; drop minor details. Use character names.`,
        [{ text: `Synopsis so far:\n${codex.synopsis || '(none)'}\n\nNew narration (${opts.chapterName}):\n${results.map((r) => r.script).join('\n')}\n\nReturn the updated synopsis.` }],
        { type: 'object', properties: { synopsis: { type: 'string' } }, required: ['synopsis'], additionalProperties: false },
      );
      if (s.synopsis?.trim()) codex = { ...codex, synopsis: s.synopsis.trim() };
    } catch (e) {
      console.warn('synopsis update failed', e); // narration is still fine
    }
  }
  return { scripts: results, codex: touchCodex(codex, opts.chapterName) };
}

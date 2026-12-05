// Per-title story memory ("codex"): who/what/where appeared in the comic, by the
// name the comic gives them, with short visual tags so the AI recognises them
// again in later chapters. It is a few hundred tokens instead of re-reading old
// chapters. Saved as Text/<Kategori>/<Judul>/_codex.txt, editable by hand.

export type CodexKind = 'tokoh' | 'tempat' | 'benda' | 'kelompok' | 'jurus' | 'lainnya';

export interface CodexEntry {
  name: string;
  kind: CodexKind | string;
  aliases: string[];
  looks: string;   // short visual tags used to recognise them in a panel
  notes: string;   // role, relations, status
  first?: string;  // chapter first seen
  last?: string;   // chapter last seen
}

export interface StoryCodex {
  synopsis: string;
  entries: CodexEntry[];
  updatedAt?: number;
}

export interface CodexUpdate {
  name: string;
  kind: string;
  aliases: string;    // comma separated
  looks: string;
  notes: string;
  renameFrom: string; // a placeholder name this entry replaces ('' if none)
}

export const emptyCodex = (): StoryCodex => ({ synopsis: '', entries: [] });

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

function findEntry(entries: CodexEntry[], name: string) {
  const n = norm(name);
  if (!n) return -1;
  return entries.findIndex((e) => norm(e.name) === n || e.aliases.some((a) => norm(a) === n));
}

/** Fold the AI's discoveries into the codex. Hand-written text is never shortened to nothing. */
export function mergeCodex(codex: StoryCodex, updates: CodexUpdate[], chapterName: string): StoryCodex {
  const entries = codex.entries.map((e) => ({ ...e, aliases: [...e.aliases] }));
  for (const u of updates || []) {
    if (!u?.name?.trim()) continue;
    const aliases = (u.aliases || '').split(',').map((a) => a.trim()).filter(Boolean);
    let i = u.renameFrom?.trim() ? findEntry(entries, u.renameFrom) : -1;
    if (i < 0) i = findEntry(entries, u.name);
    if (i < 0) {
      entries.push({ name: u.name.trim(), kind: u.kind || 'lainnya', aliases, looks: u.looks || '', notes: u.notes || '', first: chapterName, last: chapterName });
      continue;
    }
    const e = entries[i];
    if (u.renameFrom?.trim() && norm(e.name) !== norm(u.name)) {
      // placeholder ("pria berjubah hitam") finally got a name
      e.aliases.push(e.name);
      e.name = u.name.trim();
    }
    for (const a of aliases) if (norm(a) !== norm(e.name) && !e.aliases.some((x) => norm(x) === norm(a))) e.aliases.push(a);
    if (u.looks?.trim()) e.looks = u.looks.trim();
    if (u.notes?.trim()) e.notes = u.notes.trim();
    if (u.kind?.trim() && (!e.kind || e.kind === 'lainnya')) e.kind = u.kind.trim();
    e.last = chapterName;
  }
  return { ...codex, entries, updatedAt: Date.now() };
}

/**
 * Compact text for the prompt. Most recently seen entries first; capped so the
 * memory stays cheap even after hundreds of chapters.
 */
export function codexForPrompt(codex: StoryCodex | undefined, maxEntries = 80): string {
  if (!codex || (!codex.synopsis && !codex.entries.length)) return '';
  const entries = [...codex.entries].reverse().slice(0, maxEntries); // newest additions/updates are at the end
  const lines = entries.map((e) =>
    `- ${e.name} [${e.kind}]${e.aliases.length ? ` aka ${e.aliases.join(', ')}` : ''}${e.looks ? ` | looks: ${e.looks}` : ''}${e.notes ? ` | ${e.notes}` : ''}`);
  return `${codex.synopsis ? `Story so far: ${codex.synopsis}\n` : ''}${lines.length ? `Known names:\n${lines.join('\n')}` : ''}`;
}

/** Move entries seen in this chapter to the end, so codexForPrompt keeps the active cast. */
export function touchCodex(codex: StoryCodex, chapterName: string): StoryCodex {
  const seen = codex.entries.filter((e) => e.last === chapterName);
  const rest = codex.entries.filter((e) => e.last !== chapterName);
  return { ...codex, entries: [...rest, ...seen] };
}

export const CODEX_UPDATE_SCHEMA = {
  type: 'array',
  description: 'Named characters, places, objects, groups or skills seen in these panels that are new or have new info. Empty if nothing new.',
  items: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Name as the comic gives it. If still unnamed, a short placeholder such as "pria berjubah hitam".' },
      kind: { type: 'string', enum: ['tokoh', 'tempat', 'benda', 'kelompok', 'jurus', 'lainnya'] },
      aliases: { type: 'string', description: 'Other names/titles, comma separated, or empty' },
      looks: { type: 'string', description: 'Up to 12 words of stable visual traits to recognise them later' },
      notes: { type: 'string', description: 'Up to 15 words: role, relations, status' },
      renameFrom: { type: 'string', description: 'Existing placeholder name this now-named entry replaces, or empty' },
    },
    required: ['name', 'kind', 'aliases', 'looks', 'notes', 'renameFrom'],
    additionalProperties: false,
  },
} as const;

// Plain-text form, same as electron/lib/codexText.cjs (the _codex.txt file).
const clean = (s?: string) => String(s || '').replace(/[|\r\n]+/g, ' / ').trim();

export function codexToText(codex: StoryCodex | undefined, titleName = ''): string {
  return [
    `# CODEX CERITA: ${titleName}`,
    '# AI memakai file ini supaya ingat nama tokoh, tempat dan benda antar chapter.',
    '# Boleh diedit saat aplikasi tertutup (atau lewat tombol Codex di aplikasi).',
    '# Satu entri per baris:  Nama | jenis | alias, alias | ciri fisik | catatan | chapter pertama - terakhir',
    '',
    '[RINGKASAN]',
    (codex?.synopsis || '').trim(),
    '',
    '[ENTRI]',
    ...(codex?.entries || []).map((e) => [clean(e.name), clean(e.kind), e.aliases.map(clean).join(', '), clean(e.looks), clean(e.notes), [e.first, e.last].filter(Boolean).map(clean).join(' - ')].join(' | ')),
  ].join('\n') + '\n';
}

export function parseCodexText(text: string): StoryCodex {
  const codex: StoryCodex = { synopsis: '', entries: [] };
  let section = '';
  const syn: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('#')) continue;
    const h = /^\[(.+)\]$/.exec(line);
    if (h) { section = h[1].toUpperCase(); continue; }
    if (section === 'RINGKASAN') { if (line) syn.push(line); continue; }
    if (section === 'ENTRI' && line) {
      const [name, kind, aliases, looks, notes, chapters] = line.split('|').map((s) => (s || '').trim());
      if (!name) continue;
      const [first, last] = (chapters || '').split(/\s+-\s+/).map((s) => s.trim());
      codex.entries.push({
        name, kind: kind || 'lainnya',
        aliases: (aliases || '').split(',').map((a) => a.trim()).filter(Boolean),
        looks: looks || '', notes: notes || '',
        ...(first ? { first } : {}), ...(last || first ? { last: last || first } : {}),
      });
    }
  }
  codex.synopsis = syn.join(' ');
  return codex;
}

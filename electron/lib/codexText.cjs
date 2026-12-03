// Plain-text form of a title's story codex (Text/<Kategori>/<Judul>/_codex.txt).
// Same format as src/services/storyMemory.ts codexToText / parseCodexText.
const clean = (s) => String(s || '').replace(/[|\r\n]+/g, ' / ').trim();

function codexToText(codex, titleName) {
  const lines = [
    `# CODEX CERITA: ${titleName || ''}`,
    '# AI memakai file ini supaya ingat nama tokoh, tempat dan benda antar chapter.',
    '# Boleh diedit saat aplikasi tertutup (atau lewat tombol Codex di aplikasi).',
    '# Satu entri per baris:  Nama | jenis | alias, alias | ciri fisik | catatan | chapter pertama - terakhir',
    '',
    '[RINGKASAN]',
    String(codex?.synopsis || '').trim(),
    '',
    '[ENTRI]',
    ...(codex?.entries || []).map((e) => [clean(e.name), clean(e.kind), (e.aliases || []).map(clean).join(', '), clean(e.looks), clean(e.notes), [e.first, e.last].filter(Boolean).map(clean).join(' - ')].join(' | ')),
  ];
  return lines.join('\n') + '\n';
}

function parseCodexText(text) {
  const codex = { synopsis: '', entries: [] };
  let section = '';
  const syn = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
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

module.exports = { codexToText, parseCodexText };

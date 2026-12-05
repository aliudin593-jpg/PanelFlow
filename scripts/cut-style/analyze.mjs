#!/usr/bin/env node
// Summarise how Dicky cuts panels, from the dataset the desktop app records.
// Usage: npm run cuts:analyze [-- --dir <dataset folder>] [--json]
import { createRequire } from 'node:module';
import { datasetDir } from './common.mjs';

const require = createRequire(import.meta.url);
const ds = require('../../electron/lib/cutDataset.cjs');

const dir = datasetDir();
const records = ds.readCutRecords(dir);
if (!records.length) {
  console.log(`Belum ada data potongan di ${dir}. Potong beberapa halaman di aplikasi dulu.`);
  process.exit(0);
}
const stats = ds.computeStats(records);
const profile = ds.readProfile(dir);

// how good were the suggestions he got, and what did he change?
const withSuggestion = records.filter((r) => r.suggestion && r.editStats);
const bySource = {};
for (const r of withSuggestion) {
  const s = (bySource[r.suggestion.source] ||= { pages: 0, kept: 0, adjusted: 0, added: 0, removed: 0 });
  s.pages++;
  for (const k of ['kept', 'adjusted', 'added', 'removed']) s[k] += r.editStats[k];
}

const report = { datasetDir: dir, ...stats, suggestions: bySource, profile };
if (process.argv.includes('--json')) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`Dataset: ${dir}`);
  console.log(`Record: ${stats.totalRecords}, halaman unik: ${stats.uniquePages}`);
  for (const [cat, c] of Object.entries(stats.byCategory)) {
    console.log(`\n[${cat}] ${c.pages} halaman, ${c.boxes} panel`);
    console.log(`  panel per halaman: rata2 ${c.panelsPerPage.mean}, median ${c.panelsPerPage.median}`);
    console.log(`  lebar panel (fraksi halaman): median ${c.widthFraction.median}, full-width ${Math.round(c.fullWidthShare * 100)}%`);
    console.log(`  tinggi panel (fraksi halaman): median ${c.heightFraction.median}, rasio aspek median ${c.aspectRatio.median}`);
    console.log(`  arah baca: ${c.readingDirection}, halaman webtoon panjang: ${Math.round(c.longStripShare * 100)}%`);
  }
  if (Object.keys(bySource).length) {
    console.log('\nKoreksi terhadap saran:');
    for (const [src, s] of Object.entries(bySource)) {
      console.log(`  ${src}: ${s.pages} halaman | dipakai apa adanya ${s.kept}, digeser ${s.adjusted}, ditambah ${s.added}, dihapus ${s.removed}`);
    }
  }
  if (profile) {
    console.log(`\nProfil gaya: dilatih ${profile.trainedAt} pada ${profile.pagesUsed} halaman, kemiripan ${Math.round(profile.score * 100)}% (bawaan ${Math.round(profile.baselineScore * 100)}%)`);
  } else {
    console.log('\nProfil gaya belum dilatih (buka "Belajar Gaya Potong" di aplikasi).');
  }
}

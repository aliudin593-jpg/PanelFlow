// PanelFlow Potong: the only thing the desktop app does is cut comic pages into
// panels and save them to the folder Dicky wants. Narration, audio and video
// are made from the chat with the scripts in <PanelFlow>/tools.
import { useEffect, useMemo, useState } from 'react';
import { toast, Toaster } from 'sonner';
import { Scissors, FolderOpen, Upload, Brain, Save, Loader2, FolderInput, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ManualPanelSelector } from './components/ManualPanelSelector';
import { cropImage, fileToBase64, pdfToImages } from './services/imageProcessing';
import { desktop } from './services/desktop';
import { recordPageCuts, suggestCutsLocal, trainCutStyle, datasetSummary, type SuggestionSource, type Rect1000 } from './services/cutLearning';
import { learnFromFolders } from './services/folderLearning';

type Rects = { pageIndex: number; rects: { x: number; y: number; width: number; height: number }[] }[];
const CATEGORIES = ['Manhwa', 'Manga', 'Manhua', 'Webtoon', 'Komik Indonesia', 'Komik Barat', 'Lainnya'];
const LS_CATS = 'pf-cutter-categories';
const LS_OPEN = 'pf-cutter-open-after-save';
const NEW = '__new__';
const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

/** "Chapter 9" -> "Chapter 10", "Ch 009" -> "Ch 010" */
function nextChapterName(name: string) {
  const m = /^(.*?)(\d+)(\D*)$/.exec(name);
  if (!m) return name;
  return m[1] + String(parseInt(m[2], 10) + 1).padStart(m[2].length, '0') + m[3];
}

interface Pending { panels: string[]; rects: Rects; suggestions: Record<number, { source: SuggestionSource; rects: Rect1000[] }> }

export default function CutterApp() {
  const [info, setInfo] = useState<Awaited<ReturnType<NonNullable<typeof desktop>['cutterInfo']>> | null>(null);
  const [kategori, setKategori] = useState('Manhwa');
  const [judul, setJudul] = useState('');
  const [chapter, setChapter] = useState('Chapter 1');
  const [pages, setPages] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [cutting, setCutting] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [target, setTarget] = useState<{ panels: string; pages: string | null; existing: number; custom: boolean } | null>(null);
  const [mode, setMode] = useState<'replace' | 'append'>('replace');
  const [summary, setSummary] = useState<Awaited<ReturnType<typeof datasetSummary>> | null>(null);
  const [lastSaved, setLastSaved] = useState<string | null>(null);

  const refresh = async () => {
    if (!desktop) return;
    const i = await desktop.cutterInfo();
    setInfo(i);
    setSummary(await datasetSummary().catch(() => null));
    return i;
  };
  useEffect(() => {
    refresh().then((i) => {
      if (i?.last) {
        if (i.last.kategori) setKategori(i.last.kategori);
        if (i.last.judul) setJudul(i.last.judul);
        if (i.last.chapter) setChapter(nextChapterName(i.last.chapter));
      }
    });
  }, []);

  const [customCats, setCustomCats] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem(LS_CATS) || '[]'); } catch { return []; } });
  const [newCat, setNewCat] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useState(false);
  const [openAfterSave, setOpenAfterSave] = useState(() => localStorage.getItem(LS_OPEN) === '1');
  const categories = useMemo(() => [...new Set([...CATEGORIES, ...customCats, ...Object.keys(info?.tree || {})])], [customCats, info]);
  const addCategory = () => {
    const c = (newCat || '').trim();
    if (!c) { setNewCat(null); return; }
    const next = [...new Set([...customCats, c])];
    setCustomCats(next);
    localStorage.setItem(LS_CATS, JSON.stringify(next));
    setKategori(c);
    setNewCat(null);
  };
  const removeCategory = (c: string) => {
    const next = customCats.filter((x) => x !== c);
    setCustomCats(next);
    localStorage.setItem(LS_CATS, JSON.stringify(next));
    if (kategori === c) setKategori(CATEGORIES[0]);
    toast.success(`Kategori "${c}" dihapus dari daftar`);
  };
  // a custom category can be removed from the list as long as no folder uses it yet
  const removable = customCats.includes(kategori) && !CATEGORIES.includes(kategori) && !(info?.tree && kategori in info.tree);
  const movePage = (i: number, d: number) => setPages((p) => {
    const j = i + d;
    if (j < 0 || j >= p.length) return p;
    const n = [...p]; [n[i], n[j]] = [n[j], n[i]]; return n;
  });
  const titles = useMemo(() => Object.keys(info?.tree?.[kategori] || {}), [info, kategori]);
  useEffect(() => { if (judul && !titles.includes(judul)) setNewTitle(true); }, [titles]);
  const chapters = useMemo(() => info?.tree?.[kategori]?.[judul] || [], [info, kategori, judul]);

  // where the panels will go, shown before cutting
  const [preview, setPreview] = useState<{ panels: string; existing: number } | null>(null);
  useEffect(() => {
    if (!desktop || !judul.trim()) { setPreview(null); return; }
    let live = true;
    const t = setTimeout(() => {
      desktop!.targetFor({ kategori, judul, chapter }).then((r) => { if (live) setPreview({ panels: r.panels, existing: r.existing }); }).catch(() => {});
    }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [kategori, judul, chapter, info]);

  const addFiles = async (files: FileList | File[]) => {
    const list = [...files].sort((a, b) => natural(a.name, b.name));
    setBusy('Memuat halaman...');
    try {
      const out: string[] = [];
      for (const f of list) {
        if (f.type === 'application/pdf') out.push(...(await pdfToImages(f)));
        else if (f.type.startsWith('image/')) out.push(await fileToBase64(f));
      }
      setPages((p) => [...p, ...out]);
      toast.success(`${out.length} halaman ditambahkan`);
    } catch (e: any) {
      toast.error('Gagal memuat: ' + (e?.message || e));
    } finally {
      setBusy(null);
    }
  };

  // Ctrl+V: paste a page image copied from the browser or a screenshot tool
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (cutting) return;
      const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/') || f.type === 'application/pdf');
      if (!files.length) return;
      e.preventDefault();
      addFiles(files);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [cutting]);

  const loadSavedPages = async () => {
    if (!desktop || !judul.trim()) return;
    const t = await desktop.targetFor({ kategori, judul, chapter });
    const urls = await desktop.loadPages(t.pages);
    if (!urls.length) { toast.info('Belum ada halaman asli tersimpan untuk chapter ini.'); return; }
    setPages(urls);
    toast.success(`${urls.length} halaman dimuat dari folder Asli`);
  };

  const startCutting = () => {
    if (!judul.trim()) { toast.error('Isi Judul dulu.'); return; }
    if (!pages.length) { toast.error('Tambahkan halaman dulu.'); return; }
    setCutting(true);
  };

  const suggest = async (pageIndex: number) => {
    const rects = await suggestCutsLocal(pages[pageIndex], kategori);
    if (!rects.length) toast.info('Belum bisa menebak potongan di halaman ini.');
    return rects.map((r) => ({ x: r.x, y: r.y, width: r.width, height: r.height }));
  };

  const onCutDone = async (rectsByPage: Rects, meta: { suggestions: Record<number, { source: SuggestionSource; rects: Rect1000[] }> }) => {
    setCutting(false);
    setBusy('Memotong gambar...');
    try {
      const ordered = [...rectsByPage].sort((a, b) => a.pageIndex - b.pageIndex);
      const panels: string[] = [];
      for (const pg of ordered) for (const r of pg.rects) {
        const c = await cropImage(pages[pg.pageIndex], r);
        if (c) panels.push(c);
      }
      if (!panels.length) { toast.error('Belum ada kotak potongan.'); return; }
      const t = await desktop!.targetFor({ kategori, judul, chapter });
      setTarget({ panels: t.panels, pages: t.pages, existing: t.existing, custom: false });
      setMode(t.existing ? 'append' : 'replace');
      setPending({ panels, rects: ordered, suggestions: meta.suggestions });
    } finally {
      setBusy(null);
    }
  };

  const chooseOtherFolder = async () => {
    const picked = await desktop!.chooseFolder(target?.panels);
    if (!picked) return;
    // always save tidy: <picked>\<Judul>\<Chapter>\Potongan\01.png ... (no double nesting if the picked folder already is one of them)
    const sep = picked.includes('\\') ? '\\' : '/';
    const clean = (v: string, fb: string) => (v || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/g, '').trim() || fb;
    const j = clean(judul, 'Tanpa Judul');
    const c = clean(chapter, 'Chapter');
    const segs = picked.replace(/[\\/]+$/, '').split(/[\\/]/);
    // picked the Potongan / Asli folder itself -> use its chapter folder
    if (segs.length > 1 && ['potongan', 'asli'].includes((segs[segs.length - 1] || '').toLowerCase())) segs.pop();
    const last = (segs[segs.length - 1] || '').toLowerCase();
    const prev = (segs[segs.length - 2] || '').toLowerCase();
    let dir = segs.join(sep);
    if (last === c.toLowerCase() && prev === j.toLowerCase()) { /* already ...\Judul\Chapter */ }
    else if (last === j.toLowerCase()) dir = dir + sep + c;
    else dir = dir + sep + j + sep + c;
    // one chapter folder with two sub-folders: Potongan (cut panels) and Asli (original long pages)
    setTarget({ panels: dir + sep + 'Potongan', pages: dir + sep + 'Asli', existing: 0, custom: true });
  };

  const save = async () => {
    if (!pending || !target) return;
    setBusy('Menyimpan...');
    try {
      const usedPages = [...new Set(pending.rects.filter((r) => r.rects.length).map((r) => r.pageIndex))].sort((a, b) => a - b);
      const res = await desktop!.saveCuts({
        panelsDir: target.panels, pagesDir: target.pages, panels: pending.panels,
        pages: mode === 'append' ? usedPages.map((i) => pages[i]) : pages, mode,
        meta: { kategori, judul, chapter },
      });
      // learn from this cut
      const n = await recordPageCuts({
        pages: pending.rects.map((r) => ({
          pageIndex: r.pageIndex, pageUrl: pages[r.pageIndex], finalRects: r.rects,
          suggestion: pending.suggestions[r.pageIndex] || null,
        })),
        mode: 'full', category: kategori, titleName: judul, chapterName: chapter,
      });
      const sum = await datasetSummary();
      if (n && sum.pages >= 3 && Math.floor(sum.pages / 10) > Math.floor((sum.pages - n) / 10)) {
        setBusy('Belajar gaya potong...');
        const prof = await trainCutStyle();
        toast.success(`Gaya potong diperbarui: kemiripan ${Math.round(prof.score * 100)}%`);
      }
      toast.success(`${res.written} panel tersimpan di ${res.panelsDir}`);
      setLastSaved(res.panelsDir);
      if (openAfterSave) desktop!.openDir(res.panelsDir);
      setPending(null);
      setTarget(null);
      setPages([]);
      setChapter(nextChapterName(chapter));
      await refresh();
    } catch (e: any) {
      toast.error('Gagal menyimpan: ' + (e?.message || e));
    } finally {
      setBusy(null);
    }
  };

  const train = async () => {
    setBusy('Belajar gaya potong...');
    try {
      const prof = await trainCutStyle((m) => setBusy(m));
      toast.success(`Kemiripan dengan potonganmu: ${Math.round(prof.score * 100)}% (sebelum belajar ${Math.round(prof.baselineScore * 100)}%)`);
      await refresh();
    } catch (e: any) { toast.error(e?.message || String(e)); } finally { setBusy(null); }
  };

  const learnFolder = async () => {
    try {
      setBusy('Mencocokkan panel dengan halaman...');
      const r = await learnFromFolders('choose', (m, f) => setBusy(`${Math.round(f * 100)}% · ${m}`));
      if (!r) return;
      if (!r.chapters) { toast.error('Tidak ditemukan pasangan panel + halaman asli di folder itu.'); return; }
      toast.success(`${r.panelsMatched} panel ditemukan di ${r.pages} halaman, ${r.recordsWritten} halaman baru dipelajari.`);
      if (r.recordsWritten) await train();
      await refresh();
    } catch (e: any) { toast.error(e?.message || String(e)); } finally { setBusy(null); }
  };

  if (!desktop) return <div className="p-10 text-foreground">Aplikasi ini hanya berjalan sebagai aplikasi desktop.</div>;

  if (cutting) {
    return (
      <div className="fixed inset-0 bg-black">
        <ManualPanelSelector images={pages} onComplete={onCutDone} onCancel={() => setCutting(false)} onSuggest={(i) => suggest(i)} localOnly finishLabel="Selesai" />
      </div>
    );
  }

  const field = 'w-full h-11 rounded-xl bg-foreground/5 border border-border px-3 text-sm outline-none focus:border-blue-500 [color-scheme:dark] [&_option]:bg-[#0b0f1a] [&_option]:text-white';
  return (
    <div className="min-h-screen bg-background text-foreground">
      <Toaster position="top-center" richColors />
      <header className="flex items-center gap-3 px-8 py-5 border-b border-border/50">
        <Scissors className="w-6 h-6 text-blue-400" />
        <h1 className="text-lg font-black tracking-tight">PanelFlow Potong</h1>
        <div className="ml-auto flex items-center gap-2 text-xs text-foreground/50">
          <span title="Folder utama">{info?.root}</span>
          <Button size="sm" variant="ghost" onClick={async () => { if (await desktop!.chooseRoot()) refresh(); }}>Ganti</Button>
        </div>
      </header>

      <main className="max-w-5xl mx-auto p-8 grid md:grid-cols-[1fr_300px] gap-8">
        <section className="space-y-5">
          <div className="grid grid-cols-3 gap-3">
            <label className="text-xs space-y-1"><span className="h-4 text-foreground/50 flex items-center justify-between">Kategori
              {removable && newCat === null && <button type="button" className="text-foreground/40 hover:text-red-400" title="Hapus kategori ini dari daftar" onClick={(e) => { e.preventDefault(); removeCategory(kategori); }}>Hapus</button>}</span>
              {newCat === null ? (
                <select className={field} value={kategori} onChange={(e) => { if (e.target.value === NEW) setNewCat(''); else setKategori(e.target.value); }}>
                  {categories.map((k) => <option key={k} value={k}>{k}</option>)}
                  <option value={NEW}>+ Kategori baru...</option>
                </select>
              ) : (
                <div className="flex gap-1">
                  <input autoFocus className={field} value={newCat} placeholder="Nama kategori" onChange={(e) => setNewCat(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') addCategory(); if (e.key === 'Escape') setNewCat(null); }} />
                  <Button size="sm" className="h-11" onClick={addCategory}>OK</Button>
                </div>
              )}
            </label>
            <label className="text-xs space-y-1"><span className="block text-foreground/50">Judul</span>
              {titles.length > 0 && !newTitle ? (
                <select className={field} value={titles.includes(judul) ? judul : ''} onChange={(e) => { if (e.target.value === NEW) { setNewTitle(true); setJudul(''); } else setJudul(e.target.value); }}>
                  <option value="" disabled>Pilih judul...</option>
                  {titles.map((t) => <option key={t} value={t}>{t}</option>)}
                  <option value={NEW}>+ Judul baru...</option>
                </select>
              ) : (
                <div className="flex gap-1">
                  <input className={field} value={judul} onChange={(e) => setJudul(e.target.value)} placeholder="Judul komik" />
                  {titles.length > 0 && <Button size="sm" variant="ghost" className="h-11" title="Pilih dari judul yang sudah ada" onClick={() => setNewTitle(false)}>Daftar</Button>}
                </div>
              )}
            </label>
            <label className="text-xs space-y-1"><span className="block text-foreground/50">Chapter</span>
              <div className="flex gap-1">
                <input className={field} value={chapter} onChange={(e) => setChapter(e.target.value)} />
                <Button size="sm" variant="ghost" className="h-11 px-2" title="Chapter berikutnya" onClick={() => setChapter(nextChapterName(chapter))}>+1</Button>
              </div>
            </label>
          </div>
          {chapters.length > 0 && (
            <div className="text-xs flex flex-wrap items-center gap-1.5">
              <span className="text-foreground/50">Sudah ada:</span>
              {chapters.map((c) => (
                <button key={c} onClick={() => setChapter(c)} className={`px-2 py-0.5 rounded-full border ${c === chapter ? 'border-amber-500 text-amber-400' : 'border-border text-foreground/60 hover:border-blue-500'}`}>{c}</button>
              ))}
              {chapters.includes(chapter) && <span className="text-amber-400 ml-1">Chapter ini sudah ada: saat simpan bisa ditambahkan atau diganti.</span>}
            </div>
          )}

          {preview && (
            <div className="text-xs text-foreground/50 flex flex-wrap gap-x-2">
              <span>Disimpan ke:</span>
              <span className="font-mono text-foreground/70 break-all">{preview.panels}</span>
              {preview.existing > 0 && <span className="text-amber-400">({preview.existing} panel sudah ada)</span>}
            </div>
          )}

          <label
            className="block rounded-2xl border-2 border-dashed border-border hover:border-blue-500/60 p-10 text-center cursor-pointer transition-colors"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => { e.preventDefault(); addFiles(e.dataTransfer.files); }}
          >
            <input type="file" multiple accept="image/*,application/pdf" className="hidden" onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ''; }} />
            <Upload className="w-8 h-8 mx-auto mb-3 text-foreground/40" />
            <div className="font-bold">Tarik halaman komik ke sini, atau klik untuk memilih</div>
            <div className="text-xs text-foreground/50 mt-1">Gambar (PNG/JPG/WEBP) atau PDF. Urutan mengikuti nama file. Bisa juga tempel gambar dengan Ctrl+V.</div>
          </label>

          {pages.length > 0 && (
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-sm">
                <b>{pages.length} halaman</b>
                <Button size="sm" variant="ghost" onClick={() => setPages([])}><RotateCcw className="w-3.5 h-3.5 mr-1" />Kosongkan</Button>
              </div>
              <div className="grid grid-cols-[repeat(auto-fill,minmax(110px,1fr))] gap-3">
                {pages.map((p, i) => (
                  <div key={i} className="relative group rounded-xl border border-border/50 overflow-hidden bg-foreground/5">
                    <img src={p} className="w-full h-40 object-cover object-top" />
                    <div className="absolute top-1 left-1 text-[10px] font-bold bg-black/70 text-white rounded px-1.5">{i + 1}</div>
                    <div className="absolute inset-x-0 bottom-0 flex justify-between bg-black/70 opacity-0 group-hover:opacity-100 transition-opacity">
                      <button className="px-2 py-1 text-white text-xs disabled:opacity-30" disabled={i === 0} onClick={() => movePage(i, -1)} title="Geser ke kiri">◀</button>
                      <button className="px-2 py-1 text-red-300 text-xs" onClick={() => setPages((ps) => ps.filter((_, j) => j !== i))} title="Hapus halaman ini">✕</button>
                      <button className="px-2 py-1 text-white text-xs disabled:opacity-30" disabled={i === pages.length - 1} onClick={() => movePage(i, 1)} title="Geser ke kanan">▶</button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex flex-wrap gap-3">
            <Button disabled={!!busy || !pages.length} onClick={startCutting} className="h-12 px-8 rounded-2xl bg-blue-600 hover:bg-blue-700 text-white font-bold">
              <Scissors className="w-4 h-4 mr-2" />Mulai Potong
            </Button>
            <Button variant="outline" disabled={!!busy || !judul.trim()} onClick={loadSavedPages} className="h-12 rounded-2xl" title="Potong ulang chapter yang halamannya sudah tersimpan">
              <FolderInput className="w-4 h-4 mr-2" />Muat halaman tersimpan
            </Button>
            {lastSaved && <Button variant="ghost" className="h-12" onClick={() => desktop!.openDir(lastSaved)}><FolderOpen className="w-4 h-4 mr-2" />Buka hasil terakhir</Button>}
          </div>

          {pending && target && (
            <div className="rounded-2xl border border-blue-500/40 bg-blue-500/5 p-5 space-y-3">
              <div className="font-bold flex items-center gap-2"><Save className="w-4 h-4" />Simpan {pending.panels.length} panel</div>
              <div className="text-xs space-y-1">
                <div className="text-foreground/50">Ke folder:</div>
                <div className="font-mono break-all">{target.panels}</div>
                {target.pages && <div className="text-foreground/50">Halaman asli (panjang) ke: <span className="font-mono">{target.pages}</span></div>}
              </div>
              {target.existing > 0 && !target.custom && (
                <div className="flex gap-4 text-xs">
                  <label className="flex items-center gap-1.5"><input type="radio" checked={mode === 'append'} onChange={() => setMode('append')} />Tambahkan setelah {target.existing} panel yang ada</label>
                  <label className="flex items-center gap-1.5"><input type="radio" checked={mode === 'replace'} onChange={() => setMode('replace')} />Ganti semua panel lama</label>
                </div>
              )}
              <div className="flex gap-2">
                <Button onClick={save} disabled={!!busy} className="bg-blue-600 hover:bg-blue-700 text-white">Simpan</Button>
                <Button variant="outline" onClick={chooseOtherFolder} disabled={!!busy}><FolderOpen className="w-4 h-4 mr-2" />Folder lain...</Button>
                <Button variant="ghost" onClick={() => { setPending(null); setCutting(true); }}>Kembali memotong</Button>
              </div>
            </div>
          )}

          <label className="flex items-center gap-2 text-xs text-foreground/60">
            <input type="checkbox" checked={openAfterSave} onChange={(e) => { setOpenAfterSave(e.target.checked); localStorage.setItem(LS_OPEN, e.target.checked ? '1' : '0'); }} />
            Buka folder hasil setelah menyimpan
          </label>

          {busy && <div className="text-sm text-blue-400 flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" />{busy}</div>}
        </section>

        <aside className="space-y-4">
          <div className="rounded-2xl border border-border/50 p-5 space-y-3 text-sm">
            <div className="font-bold flex items-center gap-2"><Brain className="w-4 h-4 text-emerald-400" />Belajar gaya potong</div>
            <div className="text-xs text-foreground/60 leading-relaxed">
              Setiap kali menyimpan, aplikasi belajar cara kamu memotong. Tombol <b>Gaya Saya</b> di layar potong memakai hasilnya.
            </div>
            <div className="grid grid-cols-2 gap-2 text-center">
              <div className="rounded-xl bg-foreground/5 p-2"><div className="text-[10px] text-foreground/40">Halaman</div><div className="text-lg font-bold">{summary?.pages ?? 0}</div></div>
              <div className="rounded-xl bg-foreground/5 p-2"><div className="text-[10px] text-foreground/40">Saran tepat</div><div className="text-lg font-bold">{summary?.suggestionAccuracy == null ? '–' : `${Math.round(summary.suggestionAccuracy * 100)}%`}</div></div>
            </div>
            <Button size="sm" variant="outline" className="w-full" disabled={!!busy || !summary?.pages} onClick={train}>Latih sekarang</Button>
            <Button size="sm" variant="outline" className="w-full" disabled={!!busy} onClick={learnFolder} title="Folder berisi halaman asli + panel yang sudah kamu potong">Belajar dari folder...</Button>
          </div>
          <div className="rounded-2xl border border-border/50 p-5 text-xs text-foreground/60 leading-relaxed space-y-1">
            <div className="font-bold text-foreground mb-1">Pintasan di layar potong</div>
            <div><b>Ctrl+Z</b> batal · <b>Ctrl+Y</b> ulangi</div>
            <div><b>Enter</b> / <b>→</b> halaman berikutnya · <b>←</b> sebelumnya</div>
            <div><b>Delete</b> hapus kotak terakhir · <b>G</b> potong Gaya Saya</div>
            <div><b>+</b> / <b>-</b> zoom · <b>0</b> ukuran awal</div>
          </div>
          <div className="rounded-2xl border border-border/50 p-5 text-xs text-foreground/60 leading-relaxed space-y-2">
            <div className="font-bold text-foreground">Setelah dipotong</div>
            <div>Naskah, suara dan video dibuat lewat chat. Contoh: "buat naskah {kategori}/{judul || 'Judul'}/{chapter}" lalu "buat video".</div>
          </div>
        </aside>
      </main>
    </div>
  );
}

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
const CATEGORIES = ['Manhwa', 'Manga', 'Manhua'];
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

  const titles = useMemo(() => Object.keys(info?.tree?.[kategori] || {}), [info, kategori]);
  const chapters = useMemo(() => info?.tree?.[kategori]?.[judul] || [], [info, kategori, judul]);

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

  const loadSavedPages = async () => {
    if (!desktop || !judul.trim()) return;
    const t = await desktop.targetFor({ kategori, judul, chapter });
    const urls = await desktop.loadPages(t.pages);
    if (!urls.length) { toast.info('Belum ada halaman asli tersimpan untuk chapter ini.'); return; }
    setPages(urls);
    toast.success(`${urls.length} halaman dimuat dari folder Halaman`);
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
    const dir = await desktop!.chooseFolder(target?.panels);
    if (!dir) return;
    // keep originals next to it: ...\Panels\... -> ...\Halaman\..., otherwise a "halaman" sub-folder
    const parts = dir.split(/[\\/]/);
    const i = parts.map((p) => p.toLowerCase()).lastIndexOf('panels');
    const sep = dir.includes('\\') ? '\\' : '/';
    const pagesDir = i >= 0 ? [...parts.slice(0, i), 'Halaman', ...parts.slice(i + 1)].join(sep) : dir + sep + 'halaman';
    setTarget({ panels: dir, pages: pagesDir, existing: 0, custom: true });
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

  const field = 'w-full h-11 rounded-xl bg-foreground/5 border border-border px-3 text-sm outline-none focus:border-blue-500';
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
            <label className="text-xs space-y-1"><span className="text-foreground/50">Kategori</span>
              <input list="kat" className={field} value={kategori} onChange={(e) => setKategori(e.target.value)} />
              <datalist id="kat">{[...new Set([...CATEGORIES, ...Object.keys(info?.tree || {})])].map((k) => <option key={k} value={k} />)}</datalist>
            </label>
            <label className="text-xs space-y-1"><span className="text-foreground/50">Judul</span>
              <input list="judul" className={field} value={judul} onChange={(e) => setJudul(e.target.value)} placeholder="Judul komik" />
              <datalist id="judul">{titles.map((t) => <option key={t} value={t} />)}</datalist>
            </label>
            <label className="text-xs space-y-1"><span className="text-foreground/50">Chapter</span>
              <input list="ch" className={field} value={chapter} onChange={(e) => setChapter(e.target.value)} />
              <datalist id="ch">{chapters.map((c) => <option key={c} value={c} />)}</datalist>
            </label>
          </div>

          <label
            className="block rounded-2xl border-2 border-dashed border-border hover:border-blue-500/60 p-10 text-center cursor-pointer transition-colors"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => { e.preventDefault(); addFiles(e.dataTransfer.files); }}
          >
            <input type="file" multiple accept="image/*,application/pdf" className="hidden" onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ''; }} />
            <Upload className="w-8 h-8 mx-auto mb-3 text-foreground/40" />
            <div className="font-bold">Tarik halaman komik ke sini, atau klik untuk memilih</div>
            <div className="text-xs text-foreground/50 mt-1">Gambar (PNG/JPG/WEBP) atau PDF. Urutan mengikuti nama file.</div>
          </label>

          {pages.length > 0 && (
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-sm">
                <b>{pages.length} halaman</b>
                <Button size="sm" variant="ghost" onClick={() => setPages([])}><RotateCcw className="w-3.5 h-3.5 mr-1" />Kosongkan</Button>
              </div>
              <div className="flex gap-2 overflow-x-auto pb-2">
                {pages.map((p, i) => <img key={i} src={p} className="h-28 rounded-lg border border-border/50" />)}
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
                {target.pages && <div className="text-foreground/50">Halaman asli ke: <span className="font-mono">{target.pages}</span></div>}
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
          <div className="rounded-2xl border border-border/50 p-5 text-xs text-foreground/60 leading-relaxed space-y-2">
            <div className="font-bold text-foreground">Setelah dipotong</div>
            <div>Naskah, suara dan video dibuat lewat chat. Contoh: "buat naskah {kategori}/{judul || 'Judul'}/{chapter}" lalu "buat video".</div>
          </div>
        </aside>
      </main>
    </div>
  );
}

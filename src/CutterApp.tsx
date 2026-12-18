// PanelFlow Potong: the only thing the desktop app does is cut comic pages into
// panels and save them to the folder Dicky wants. Narration, audio and video
// are made from the chat with the scripts in <PanelFlow>/tools.
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast, Toaster } from 'sonner';
import { Scissors, FolderOpen, Upload, Brain, Save, Loader2, FolderInput, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ManualPanelSelector, topDownOrder } from './components/ManualPanelSelector';
import { cropImage, fileToBase64, pdfToImages } from './services/imageProcessing';
import { stripLayout, cropStrip, boxesPerPage, pageBoxToStrip, joinAcrossPages, type StripLayout } from './services/stitch';
import { desktop } from './services/desktop';
import { recordPageCuts, suggestionWasFixed, correctionReport, getStyleProfile, suggestCutsLocal, trainCutStyle, datasetSummary, TRAIN_PAGES, type SuggestionSource, type Rect1000 } from './services/cutLearning';
import { learnFromFolders } from './services/folderLearning';
import { LibraryView } from './components/LibraryView';
import { VideoJob } from './components/VideoJob';
import { VideosView } from './components/VideosView';
import { SuwayomiImport } from './components/SuwayomiImport';
import type { ExplorerListing } from './services/desktop';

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
  // Kategori / Judul / Chapter now come from the folder Dicky picks (Panels\<Kategori>\<Judul>\<Chapter>)
  const [meta, setMeta] = useState<{ kategori: string; judul: string; chapter: string }>({ kategori: '', judul: '', chapter: '' });
  const [pages, setPages] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [page, setPage] = useState<'lib' | 'videos'>('lib');
  const [showSide, setShowSide] = useState(() => localStorage.getItem('pf-side') === '1');
  const toggleSide = () => setShowSide((v) => { localStorage.setItem('pf-side', v ? '0' : '1'); return !v; });
  // chapter progress badges change when a video job ends
  useEffect(() => desktop?.onAgentEvent((ev) => { if (ev.type === 'end') setLibKey((k) => k + 1); }), []);
  const [cutting, setCutting] = useState(false);
  // all pages joined into one strip with no gap while cutting
  const [strip, setStrip] = useState<StripLayout | null>(null);
  // the chapter's Asli folder the pages were loaded from: saving must not copy them into it again
  const [pagesFrom, setPagesFrom] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  // closing the window with a finished but unsaved cut asks first
  useEffect(() => {
    if (!pending) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [pending]);
  const [target, setTarget] = useState<{ chapterDir: string; panels: string; pages: string; existing: number } | null>(null);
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
    refresh().then((i) => { if (i?.last) setMeta((m) => ({ ...m, kategori: i.last.kategori || '' })); });
    // older style profiles do not know the boxes Dicky deletes yet: learn them once, quietly, in the background
    (async () => {
      const [prof, sum] = await Promise.all([getStyleProfile(), datasetSummary()]);
      if (prof && prof.reject && prof.reject.v === 2 && prof.refine && prof.refineStats?.rv === 5 && prof.edgeStats && !(prof.pagesUsed < TRAIN_PAGES && sum.pages > prof.pagesUsed * 1.15)) return;
      if (!sum.corrections) return;
      await trainCutStyle();
      setSummary(await datasetSummary().catch(() => null));
    })().catch(() => { /* try again next start */ });
  }, []);

  const [openAfterSave, setOpenAfterSave] = useState(() => localStorage.getItem(LS_OPEN) === '1');
  const movePage = (i: number, d: number) => { setPagesFrom(null); movePageRaw(i, d); };
  const movePageRaw = (i: number, d: number) => setPages((p) => {
    const j = i + d;
    if (j < 0 || j >= p.length) return p;
    const n = [...p]; [n[i], n[j]] = [n[j], n[i]]; return n;
  });
  const lastChapterDir: string | null = (info?.last as any)?.chapterDir || null;

  // Library position: Panels\<Kategori>\<Judul>; the chapter folder is made automatically on save
  const [libDir, setLibDir] = useState<string | null>(null);
  const [videoReq, setVideoReq] = useState<string[] | null>(null);
  const [libKey, setLibKey] = useState(0);
  const [listing, setListing] = useState<ExplorerListing | null>(null);
  const [selectedChapter, setSelectedChapter] = useState<string | null>(null);
  const [chapterName, setChapterName] = useState('Chapter 1');
  // The cutter replaces the whole page, so the Library comes back scrolled to Chapter 1.
  // This is the chapter it must scroll to instead: the one that was just cut.
  const [focusChapter, setFocusChapter] = useState<string | null>(null);
  const backToChapter = (dir: string | null) => {
    if (!dir) return;
    setLibDir(dir.replace(/[\\/][^\\/]+[\\/]?$/, ''));
    setFocusChapter(dir);
  };
  const saveBoxRef = useRef<HTMLDivElement>(null);
  // a cut that still needs a choice (add / replace, or which title): show the save box, not the top
  useEffect(() => { if (pending && !cutting && !busy) saveBoxRef.current?.scrollIntoView({ block: 'center', behavior: 'instant' }); }, [pending, cutting, busy]);
  useEffect(() => {
    if (libDir || !info) return;
    desktop!.libraryEnsureDefaults().catch(() => {}).finally(() => {
      const last = info.lastSaveDir;
      // open the title of the last save, so the next chapter is ready
      setLibDir(last ? last.replace(/[\\/][^\\/]+[\\/]?$/, '') : info.panelsRoot);
    });
  }, [info]);
  const titleDir = listing && listing.crumbs.length === 3 ? listing.dir : null;
  const sepOf = (p: string) => (p.includes('\\') ? '\\' : '/');
  const cleanName = (n: string) => n.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/g, '');
  // no title open in the Library: cut first, then pick Kategori / Judul in the save box (new ones are created)
  const [pick, setPick] = useState({ kategori: '', judul: '' });
  const [cats, setCats] = useState<string[]>([]);
  const [titles, setTitles] = useState<string[]>([]);
  const [pickChapters, setPickChapters] = useState<string[]>([]);
  const pickTitleDir = !titleDir && info && cleanName(pick.kategori) && cleanName(pick.judul)
    ? [info.panelsRoot, cleanName(pick.kategori), cleanName(pick.judul)].join(sepOf(info.panelsRoot)) : null;
  const saveTitleDir = titleDir || pickTitleDir;
  useEffect(() => {
    if (!pending || titleDir || !info) return;
    desktop!.explorerList(info.panelsRoot).then((l) => {
      const names = l.folders.map((f) => f.name);
      setCats(names);
      const here = listing && listing.crumbs.length >= 2 ? listing.crumbs[1].name : '';
      const onlyTitle = listing && listing.crumbs.length === 2 && listing.folders.length === 1 ? listing.folders[0].name : '';
      setPick((p) => ({ kategori: p.kategori || here || info.last?.kategori || names[0] || 'Manga', judul: p.judul || onlyTitle }));
    }).catch(() => {});
  }, [!!pending, titleDir, info]);
  useEffect(() => {
    if (!info || !cleanName(pick.kategori)) { setTitles([]); return; }
    const dir = [info.panelsRoot, cleanName(pick.kategori)].join(sepOf(info.panelsRoot));
    desktop!.explorerList(dir).then((l) => setTitles(l.crumbs.length === 2 ? l.folders.map((f) => f.name) : [])).catch(() => setTitles([]));
  }, [pick.kategori, info]);
  useEffect(() => {
    if (!pickTitleDir) { setPickChapters([]); return; }
    desktop!.explorerList(pickTitleDir).then((l) => setPickChapters(l.crumbs.length === 3 ? l.folders.map((f) => f.name) : [])).catch(() => setPickChapters([]));
  }, [pickTitleDir]);
  // next chapter name from the chapters already there ("Chapter 9" -> "Chapter 10")
  useEffect(() => {
    if (selectedChapter) { setChapterName(selectedChapter.split(/[\\/]/).pop() || ''); return; }
    if (!saveTitleDir) return;
    if (titleDir && !listing) return;
    const names = (titleDir ? listing!.folders.map((f) => f.name) : pickChapters).sort(natural);
    const withNum = names.filter((n) => /\d/.test(n));
    setChapterName(withNum.length ? nextChapterName(withNum[withNum.length - 1]) : 'Chapter 1');
  }, [saveTitleDir, listing, selectedChapter, pickChapters]);
  const chapterDir = selectedChapter || (saveTitleDir && chapterName.trim() ? saveTitleDir + sepOf(saveTitleDir) + chapterName.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/g, '') : null);
  // window title shows what is being cut
  useEffect(() => {
    const d = (chapterDir || '').split(/[\\/]/).filter(Boolean);
    const name = [meta.chapter || (chapterDir ? d[d.length - 1] : ''), meta.judul || (chapterDir ? d[d.length - 2] : '')].filter(Boolean).join(' · ');
    document.title = cutting && name ? `Memotong: ${name} — Panel Flow AI` : 'Panel Flow AI';
  }, [cutting, meta, chapterDir]);
  // keep the save target in step
  useEffect(() => {
    if (!chapterDir) { setTarget(null); return; }
    desktop!.inspectFolder(chapterDir).then((t) => { setTarget(t); setMeta(t.meta); setMode(t.existing ? 'append' : 'replace'); }).catch(() => setTarget(null));
  }, [chapterDir, libKey]);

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
      setPagesFrom(null);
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

  // A finished cut that is not saved yet must never be lost by opening another chapter: save it first.
  const saveBeforeLeaving = async (): Promise<boolean> => {
    if (!pending) return true;
    if (!target) { toast.error('Ada potongan yang belum disimpan. Pilih chapter tujuan lalu klik Simpan dulu.'); return false; }
    toast.info(`Menyimpan potongan ${target.chapterDir.split(/[\\/]/).pop()} dulu...`);
    await save(pending);
    return true;
  };

  const loadSavedPages = async () => {
    if (!(await saveBeforeLeaving())) return;
    if (!desktop || !selectedChapter) { toast.info('Klik dulu chapter-nya di Library.'); return; }
    const t = await desktop.inspectFolder(selectedChapter);
    const urls = await desktop.loadPages(t.pages);
    if (!urls.length) { toast.info('Belum ada halaman asli di chapter ini.'); return; }
    setMeta(t.meta);
    setPages(urls);
    setPagesFrom(t.pages);
    toast.success(`${urls.length} halaman asli dimuat`);
  };

  const fileRef = useRef<HTMLInputElement>(null);
  const dropRef = useRef<HTMLLabelElement>(null);
  const batchRunning = useRef(false);
  const stopBatchBusy = () => { if (batchRunning.current) toast.info('Potong batch masih berjalan. Tunggu selesai atau klik Hentikan.'); return batchRunning.current; };
  // "+ Chapter": open the title, next chapter name is filled in, then ask for the pages
  const addChapter = async (dir: string) => {
    if (stopBatchBusy()) return;
    if (!(await saveBeforeLeaving())) return;
    setSelectedChapter(null);
    setPage('lib');
    if (dir !== libDir) setLibDir(dir);
    fileRef.current?.click();
    setTimeout(() => dropRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 200);
  };
  // "Potong" on a chapter card / double-click: its original pages go straight into the cutter
  const cutChapter = async (dir: string) => {
    if (!desktop) return;
    if (stopBatchBusy()) return;
    if (!(await saveBeforeLeaving())) return;
    setBusy('Memuat halaman...');
    try {
      const t = await desktop.inspectFolder(dir);
      const urls = await desktop.loadPages(t.pages);
      if (!urls.length) { toast.info('Belum ada halaman asli di chapter ini.'); return; }
      setSelectedChapter(t.chapterDir);
      setTarget(t);
      setMode(t.existing ? 'append' : 'replace');
      setMeta(t.meta);
      setPages(urls);
      setPagesFrom(t.pages);
      setPending(null);
      await openCutter(urls);
    } catch (e: any) {
      toast.error('Gagal memuat: ' + (e?.message || e));
    } finally { setBusy(null); }
  };
  // "Potong batch": the picked chapters, one after another, cut by Gaya Saya and saved straight away.
  // A chapter that already has panels is never touched. Nothing is recorded for learning: nobody checked these boxes.
  const [batch, setBatch] = useState<string | null>(null);
  const stopBatch = useRef(false);
  useEffect(() => {
    if (!batch) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [!!batch]);
  const autoCut = async (dir: string): Promise<number | 'ada' | 'tanpa-halaman'> => {
    const t = await desktop!.inspectFolder(dir);
    if (t.existing) return 'ada';
    const urls = await desktop!.loadPages(t.pages);
    if (!urls.length) return 'tanpa-halaman';
    const layout = urls.length > 1 ? await stripLayout(urls) : null;
    const perPage = [];
    for (const u of urls) perPage.push(await suggestCutsLocal(u, t.meta.kategori, t.meta.judul));
    const found = layout ? joinAcrossPages(layout, perPage.flatMap((rs, i) => rs.map((r) => pageBoxToStrip(layout, i, r)))) : perPage[0];
    const panels: string[] = [];
    for (const i of topDownOrder(found)) {
      const c = layout ? await cropStrip(layout, found[i]) : await cropImage(urls[0], found[i]);
      if (c) panels.push(c);
    }
    if (panels.length) await desktop!.saveCuts({ panelsDir: t.panels, pagesDir: null, panels, pages: [], mode: 'replace', meta: { ...t.meta, chapterDir: t.chapterDir } });
    return panels.length;
  };
  const batchCut = async (dirs: string[]) => {
    if (!desktop || busy || !dirs.length || batchRunning.current) return;
    if (!(await saveBeforeLeaving())) return;
    const list = [...dirs].sort(natural);
    const skipped: string[] = [], failed: string[] = [];
    let done = 0, total = 0, n = 0;
    stopBatch.current = false;
    batchRunning.current = true;
    for (const dir of list) {
      if (stopBatch.current) break;
      const name = dir.split(/[\\/]/).pop() || dir;
      const label = `${++n}/${list.length} · ${name}`;
      setBatch(label);
      setBusy(`Memotong otomatis ${label}`);
      document.title = `Memotong: batch ${label} — Panel Flow AI`; // keeps an update from closing the app
      try {
        const r = await autoCut(dir);
        if (r === 'ada') skipped.push(`${name} (sudah ada panel)`);
        else if (r === 'tanpa-halaman') skipped.push(`${name} (tidak ada halaman asli)`);
        else if (!r) failed.push(`${name} (tidak ada kotak)`);
        else { done++; total += r; setLibKey((k) => k + 1); }
      } catch (e: any) { failed.push(`${name} (${e?.message || e})`); }
    }
    batchRunning.current = false;
    document.title = 'Panel Flow AI';
    setBatch(null);
    setBusy(null);
    const notes = [skipped.length ? `Dilewati: ${skipped.join(', ')}` : '', failed.length ? `Gagal: ${failed.join(', ')}` : ''].filter(Boolean).join(' · ');
    toast[failed.length ? 'error' : 'success'](`Potong batch${stopBatch.current ? ' dihentikan' : ' selesai'}: ${done} chapter, ${total} panel`, { description: notes || 'Cek hasilnya lewat Potong ulang bila perlu.', duration: 60000 });
  };
  const openCutter = async (urls: string[] = pages) => {
    setBusy('Menyambung halaman...');
    try { setStrip(urls.length > 1 ? await stripLayout(urls) : null); }
    catch { setStrip(null); }
    finally { setBusy(null); }
    setCutting(true);
  };
  const startCutting = () => {
    if (!pages.length) { toast.error('Tambahkan halaman dulu.'); return; }
    openCutter();
  };

  const suggest = async (pageIndex: number) => {
    const rects = await suggestCutsLocal(pages[pageIndex], meta.kategori, meta.judul);
    if (!rects.length) toast.info('Belum bisa menebak potongan di halaman ini.');
    return rects.map((r) => ({ x: r.x, y: r.y, width: r.width, height: r.height }));
  };

  const onCutDone = async (rectsByPage: Rects, meta: { suggestions: Record<number, { source: SuggestionSource; rects: Rect1000[] }> }) => {
    setCutting(false);
    setBusy('Memotong gambar...');
    try {
      let ordered = [...rectsByPage].sort((a, b) => a.pageIndex - b.pageIndex);
      const panels: string[] = [];
      if (strip) {
        // boxes are on the joined strip: cut across page borders, then note them per page for learning
        const boxes = ordered.flatMap((pg) => pg.rects);
        for (const r of boxes) { const c = await cropStrip(strip, r); if (c) panels.push(c); }
        ordered = boxesPerPage(strip, boxes);
        // Gaya Saya on the strip: its boxes are strip boxes too; split them the same way so each
        // page keeps "what Gaya Saya guessed" next to "what Dicky kept" (the correction to learn from)
        const sg = Object.values(meta.suggestions).pop();
        const perPage: Pending['suggestions'] = {};
        if (sg) for (const pg of boxesPerPage(strip, sg.rects)) perPage[pg.pageIndex] = { source: sg.source, rects: pg.rects };
        meta = { suggestions: perPage };
      } else for (const pg of ordered) for (const r of pg.rects) {
        const c = await cropImage(pages[pg.pageIndex], r);
        if (c) panels.push(c);
      }
      if (!panels.length) { toast.error('Belum ada kotak potongan.'); backToChapter(selectedChapter); return; }
      const next = { panels, rects: ordered, suggestions: meta.suggestions };
      setPending(next);
      // empty chapter: nothing to choose, save straight away (one click less)
      if (target && !target.existing) { setBusy(null); await save(next); return; }
    } finally {
      setBusy(null);
    }
  };

  const save = async (p: typeof pending = pending) => {
    const pending = p;
    if (!pending || !target) return;
    setBusy('Menyimpan...');
    try {
      const usedPages = [...new Set(pending.rects.filter((r) => r.rects.length).map((r) => r.pageIndex))].sort((a, b) => a - b);
      const res = await desktop!.saveCuts({
        panelsDir: target.panels, pagesDir: pagesFrom && pagesFrom === target.pages ? null : target.pages, panels: pending.panels,
        pages: mode === 'append' ? usedPages.map((i) => pages[i]) : pages, mode,
        meta: { ...meta, chapterDir: target.chapterDir },
      });
      // learn from this cut
      const n = await recordPageCuts({
        pages: pending.rects.map((r) => ({
          pageIndex: r.pageIndex, pageUrl: pages[r.pageIndex], finalRects: r.rects,
          suggestion: pending.suggestions[r.pageIndex] || null,
        })),
        mode: 'full', category: meta.kategori, titleName: meta.judul, chapterName: meta.chapter,
      });
      const savedTitle = saveTitleDir;
      toast.success(`${res.written} panel tersimpan`, {
        description: `${res.panelsDir}${n ? ' · Potonganmu dicatat; klik Belajar di atas untuk melatih Gaya Saya.' : ''}`, duration: 12000,
        action: savedTitle ? { label: '+ Chapter berikutnya', onClick: () => addChapter(savedTitle) } : undefined,
      });
      setLastSaved(res.panelsDir);
      if (openAfterSave) desktop!.openDir(res.panelsDir);
      setPending(null);
      setTarget(null);
      setPages([]);
      setPagesFrom(null);
      setSelectedChapter(null);
      if (!titleDir && pickTitleDir) setPick({ kategori: pick.kategori, judul: '' });
      backToChapter(target.chapterDir);
      setLibKey((k) => k + 1);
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
      toast.success(`Kemiripan dengan potonganmu: ${Math.round(prof.score * 100)}% (sebelum belajar ${Math.round(prof.baselineScore * 100)}%)`, prof.rejectStats ? { description: `${prof.rejectStats.learned} dari ${prof.rejectStats.deletions} kotak yang pernah kamu hapus sekarang dikenali dan tidak ditebak lagi.`
        + (prof.edgeStats?.test ? ` Tepi kotak, diuji di ${prof.edgeStats.test} halaman terbarumu: ${Math.round(prof.edgeStats.before * 100)}% → ${Math.round(prof.edgeStats.after * 100)}%${prof.edgeStats.on ? '' : ' (belum dipakai)'}.` : '') } : undefined);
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
    // header of the cutter: which title / chapter is being cut
    const fromDir = (chapterDir || '').split(/[\\/]/).filter(Boolean);
    const judul = meta.judul || (chapterDir ? fromDir[fromDir.length - 2] : '');
    const chap = meta.chapter || (chapterDir ? fromDir[fromDir.length - 1] : '');
    const cutTitle = [chap, judul, meta.kategori].filter(Boolean).join(' · '); // chapter first: a long title is cut off at the end
    return (
      <div className="fixed inset-0 bg-black">
        <ManualPanelSelector images={pages} strip={strip ?? undefined} onComplete={onCutDone} onCancel={() => { setCutting(false); backToChapter(selectedChapter); }} onSuggest={(i) => suggest(i)} localOnly finishLabel="Selesai" title={cutTitle || undefined} />
      </div>
    );
  }

  const field = 'w-full h-11 rounded-xl bg-foreground/5 border border-border px-3 text-sm outline-none focus:border-blue-500 [color-scheme:dark] [&_option]:bg-[#0b0f1a] [&_option]:text-white';
  return (
    <div className="min-h-screen bg-background text-foreground">
      <Toaster position="top-center" richColors />
      <header className="flex items-center gap-3 px-6 py-3 border-b border-border/50">
        <Scissors className="w-6 h-6 text-blue-400" />
        <h1 className="text-lg font-black tracking-tight">PanelFlow Potong</h1>
        <nav className="ml-4 flex gap-1 rounded-xl bg-foreground/5 p-1 text-sm">
          {([['lib', 'Library'], ['videos', 'Video jadi']] as const).map(([k, t]) => (
            <button key={k} onClick={() => setPage(k)} className={`px-3 py-1 rounded-lg font-semibold ${page === k ? 'bg-blue-600 text-white' : 'text-foreground/60 hover:text-foreground'}`}>{t}</button>
          ))}
        </nav>
        <Button size="sm" variant="outline" disabled={!!busy || !summary?.pages} onClick={train} className="ml-2 rounded-xl" title="Latih Gaya Saya dari semua potongan yang sudah disimpan (sekitar 1 menit)">
          <Brain className="w-4 h-4 mr-1 text-emerald-400" />Belajar{summary && summary.corrections > summary.learnedCorrections ? ` (${summary.corrections - summary.learnedCorrections} koreksi baru)` : ''}
        </Button>
        <div className="ml-auto flex items-center gap-2 text-xs text-foreground/50">
          <span title="Folder utama">{info?.root}</span>
          <Button size="sm" variant="ghost" onClick={async () => { if (await desktop!.chooseRoot()) refresh(); }}>Ganti</Button>
          <SuwayomiImport onImported={() => setLibKey((k) => k + 1)} />
          <Button size="sm" variant={showSide ? 'secondary' : 'ghost'} onClick={toggleSide} title="Pintasan, belajar gaya potong, bantuan"><Brain className="w-4 h-4 mr-1" />Bantuan</Button>
        </div>
      </header>

      <main className={`w-full px-6 py-5 grid gap-6 ${showSide ? 'lg:grid-cols-[1fr_280px]' : ''}`}>
        <section className="space-y-5">
          <VideoJob request={videoReq} onClose={() => setVideoReq(null)} videoDir={info ? info.root + (info.root.includes('\\') ? '\\' : '/') + 'Video' : null} />
          {page === 'videos' && <VideosView />}
          <div className={page === 'videos' ? 'hidden' : 'space-y-5'}>
          {libDir && <LibraryView focusChapter={focusChapter} onFocused={() => setFocusChapter(null)} dir={libDir} onDirChange={(d) => { setLibDir(d); }} refreshKey={libKey} selectedChapter={selectedChapter} onSelectChapter={setSelectedChapter} onListing={setListing} onMakeVideo={setVideoReq} onAddChapter={addChapter} onCutChapter={cutChapter} onBatchCut={batchCut} nextChapter={selectedChapter ? undefined : chapterName} />}

          {titleDir ? (
            <div className="flex flex-wrap items-center gap-2 text-sm rounded-2xl border border-border/60 bg-foreground/[0.03] px-4 py-3">
              <span className="text-foreground/60">{selectedChapter ? 'Potong ulang / tambah ke' : 'Chapter baru'}:</span>
              {selectedChapter
                ? <b>{chapterName}</b>
                : <input value={chapterName} onChange={(e) => setChapterName(e.target.value)} className="h-9 w-40 px-3 rounded-lg bg-background border border-border text-sm outline-none focus:border-blue-500" />}
              <span className="text-xs text-foreground/45">{selectedChapter ? '(klik kartunya lagi untuk batal)' : 'folder dibuat otomatis saat disimpan'}</span>
              {target && target.existing > 0 && <span className="text-xs text-amber-400">sudah ada {target.existing} panel</span>}
            </div>
          ) : (
            <div className="rounded-2xl border border-dashed border-border px-4 py-3 text-sm text-foreground/50">Masukkan halaman lalu klik <b>Mulai Potong</b>. Judul dan chapter tujuan dipilih saat menyimpan (atau buka dulu judulnya di Library di atas).</div>
          )}

          <label ref={dropRef}
            className="block rounded-2xl border-2 border-dashed border-border hover:border-blue-500/60 p-5 text-center cursor-pointer transition-colors"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => { e.preventDefault(); addFiles(e.dataTransfer.files); }}
          >
            <input ref={fileRef} type="file" multiple accept="image/*,application/pdf" className="hidden" onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ''; }} />
            <Upload className="w-6 h-6 mx-auto mb-2 text-foreground/40" />
            <div className="font-bold">Tarik halaman komik ke sini, atau klik untuk memilih</div>
            <div className="text-xs text-foreground/50 mt-1">Gambar (PNG/JPG/WEBP) atau PDF. Urutan mengikuti nama file. Bisa juga tempel gambar dengan Ctrl+V.</div>
          </label>

          {pages.length > 0 && (
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-sm">
                <b>{pages.length} halaman</b>
                <Button size="sm" variant="ghost" onClick={() => { setPages([]); setPagesFrom(null); }}><RotateCcw className="w-3.5 h-3.5 mr-1" />Kosongkan</Button>
              </div>
              <div className="grid grid-cols-[repeat(auto-fill,minmax(110px,1fr))] gap-3">
                {pages.map((p, i) => (
                  <div key={i} className="relative group rounded-xl border border-border/50 overflow-hidden bg-foreground/5">
                    <img src={p} className="w-full h-40 object-cover object-top" />
                    <div className="absolute top-1 left-1 text-[10px] font-bold bg-black/70 text-white rounded px-1.5">{i + 1}</div>
                    <div className="absolute inset-x-0 bottom-0 flex justify-between bg-black/70 opacity-0 group-hover:opacity-100 transition-opacity">
                      <button className="px-2 py-1 text-white text-xs disabled:opacity-30" disabled={i === 0} onClick={() => movePage(i, -1)} title="Geser ke kiri">◀</button>
                      <button className="px-2 py-1 text-red-300 text-xs" onClick={() => { setPages((ps) => ps.filter((_, j) => j !== i)); setPagesFrom(null); }} title="Hapus halaman ini">✕</button>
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
            <Button variant="outline" disabled={!!busy || !selectedChapter} onClick={loadSavedPages} className="h-12 rounded-2xl" title="Muat halaman asli chapter yang dipilih di Library, untuk dipotong ulang">
              <FolderInput className="w-4 h-4 mr-2" />Muat halaman tersimpan
            </Button>
            {lastSaved && <Button variant="ghost" className="h-12" onClick={() => desktop!.openDir(lastSaved)}><FolderOpen className="w-4 h-4 mr-2" />Buka hasil terakhir</Button>}
          </div>

          {pending && (
            <div ref={saveBoxRef} className="rounded-2xl border border-blue-500/40 bg-blue-500/5 p-5 space-y-3">
              <div className="font-bold flex items-center gap-2"><Save className="w-4 h-4" />Simpan {pending.panels.length} panel</div>
              {!titleDir && !selectedChapter && (
                <div className="grid sm:grid-cols-3 gap-2 text-sm">
                  <label className="space-y-1"><span className="text-xs text-foreground/50">Kategori</span>
                    <input list="pf-cats" value={pick.kategori} onChange={(e) => setPick({ kategori: e.target.value, judul: '' })} className={field} placeholder="Manga / Manhwa / Manhua" />
                    <datalist id="pf-cats">{cats.map((c) => <option key={c} value={c} />)}</datalist>
                  </label>
                  <label className="space-y-1"><span className="text-xs text-foreground/50">Judul</span>
                    <input list="pf-titles" value={pick.judul} onChange={(e) => setPick((p) => ({ ...p, judul: e.target.value }))} className={field} placeholder="pilih atau ketik judul baru" autoFocus />
                    <datalist id="pf-titles">{titles.map((c) => <option key={c} value={c} />)}</datalist>
                  </label>
                  <label className="space-y-1"><span className="text-xs text-foreground/50">Chapter</span>
                    <input value={chapterName} onChange={(e) => setChapterName(e.target.value)} className={field} />
                  </label>
                </div>
              )}
              {target ? (
                <div className="text-xs space-y-1">
                  <div className="text-foreground/50">Ke chapter:</div>
                  <div className="font-mono break-all">{target.chapterDir}</div>
                  <div className="text-foreground/50">Panel masuk ke <span className="font-mono">Potongan</span>, strip panjang aslinya ke <span className="font-mono">Asli</span> (dipakai AI untuk memahami cerita).</div>
                </div>
              ) : (
                <div className="text-xs text-amber-400">Isi judul dan chapter di atas, lalu klik Simpan. Folder yang belum ada dibuat otomatis.</div>
              )}
              {target && target.existing > 0 && (
                <div className="flex gap-4 text-xs">
                  <label className="flex items-center gap-1.5"><input type="radio" checked={mode === 'append'} onChange={() => setMode('append')} />Tambahkan setelah {target.existing} panel yang ada</label>
                  <label className="flex items-center gap-1.5"><input type="radio" checked={mode === 'replace'} onChange={() => setMode('replace')} />Ganti semua panel lama</label>
                </div>
              )}
              <div className="flex gap-2">
                <Button onClick={() => save()} disabled={!!busy || !target} className="bg-blue-600 hover:bg-blue-700 text-white">Simpan</Button>
                <Button variant="ghost" onClick={() => { setPending(null); setCutting(true); }}>Kembali memotong</Button>
              </div>
            </div>
          )}

          <label className="flex items-center gap-2 text-xs text-foreground/60">
            <input type="checkbox" checked={openAfterSave} onChange={(e) => { setOpenAfterSave(e.target.checked); localStorage.setItem(LS_OPEN, e.target.checked ? '1' : '0'); }} />
            Buka folder hasil setelah menyimpan
          </label>

          </div>
          {busy && <div className="sticky bottom-3 z-30 w-fit rounded-xl bg-background/95 border border-border px-3 py-2 text-sm text-blue-400 flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" />{busy}
            {batch && <Button size="sm" variant="outline" onClick={() => { stopBatch.current = true; toast.info('Berhenti setelah chapter ini selesai.'); }}>Hentikan</Button>}
          </div>}
        </section>

        {showSide && <aside className="space-y-3 text-[13px]">
          <div className="rounded-2xl border border-border/50 p-5 space-y-3 text-sm">
            <div className="font-bold flex items-center gap-2"><Brain className="w-4 h-4 text-emerald-400" />Belajar gaya potong</div>
            <div className="text-xs text-foreground/60 leading-relaxed">
              Setiap kali menyimpan, potonganmu dicatat. Klik <b>Belajar</b> di atas untuk melatihnya; tombol <b>Gaya Saya</b> di layar potong memakai hasilnya.
            </div>
            <div className="grid grid-cols-2 gap-2 text-center">
              <div className="rounded-xl bg-foreground/5 p-2"><div className="text-[10px] text-foreground/40">Halaman</div><div className="text-lg font-bold">{summary?.pages ?? 0}</div></div>
              <div className="rounded-xl bg-foreground/5 p-2"><div className="text-[10px] text-foreground/40">Saran tepat</div><div className="text-lg font-bold">{summary?.suggestionAccuracy == null ? '–' : `${Math.round(summary.suggestionAccuracy * 100)}%`}</div></div>
            </div>
            {summary && <div className="text-xs text-foreground/60 space-y-1">
              <div>Dipelajari dari <b className="text-foreground">{summary.learnedCorrections}</b> koreksi Gaya Saya
                {summary.corrections > summary.learnedCorrections && <span className="text-amber-400"> · {summary.corrections - summary.learnedCorrections} menunggu dilatih</span>}</div>
              <div>Terakhir dilatih: <b className="text-foreground">{summary.trainedAt ? new Date(summary.trainedAt).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }) : 'belum pernah'}</b></div>
              {summary.accuracyHistory.length > 1 && <div title="Saran tepat dari waktu ke waktu (kiri = lama, kanan = baru)" className="flex items-end gap-0.5 h-8 pt-1">
                {summary.accuracyHistory.map((v, i) => <div key={i} className="flex-1 bg-emerald-500/70 rounded-sm" style={{ height: `${Math.max(6, v * 100)}%` }} />)}
              </div>}
            </div>}
            <Button size="sm" variant="outline" className="w-full" disabled={!!busy} onClick={learnFolder} title="Folder berisi halaman asli + panel yang sudah kamu potong">Belajar dari folder...</Button>
          </div>
          <div className="rounded-2xl border border-border/50 p-5 text-xs text-foreground/60 leading-relaxed space-y-1">
            <div className="font-bold text-foreground mb-1">Pintasan di layar potong</div>
            <div><b>Ctrl+Z</b> batal · <b>Ctrl+Y</b> ulangi</div>
            <div><b>Enter</b> / <b>→</b> halaman berikutnya · <b>←</b> sebelumnya</div>
            <div><b>✕</b> atau pilih kotak + <b>Delete</b> hapus kotak · <b>G</b> potong Gaya Saya</div>
            <div><b>Roda mouse</b> gulir · <b>Spasi</b>+geser pindah · <b>Ctrl</b>+roda zoom</div>
            <div><b>+</b> / <b>-</b> zoom · <b>0</b> ukuran awal</div>
            <div className="pt-1 font-bold text-foreground">Di Library</div>
            <div>Centang kotak di kartu, atau <b>Ctrl</b>/<b>Shift</b>+klik, untuk memilih banyak. Lalu <b>Buat video</b> atau <b>Hapus</b>.</div>
          </div>
          <div className="rounded-2xl border border-border/50 p-5 text-xs text-foreground/60 leading-relaxed space-y-2">
            <div className="font-bold text-foreground">Setelah dipotong</div>
            <div>Pilih chapter di Library lalu klik <b>Buat video</b>: Claude di laptop ini menulis naskah, membuat suara dan video. Bisa juga lewat chat. Contoh: "buat naskah {meta.kategori && meta.judul ? `${meta.kategori}/${meta.judul}/${meta.chapter}` : 'Manhwa/Judul/Chapter 1'}" lalu "buat video".</div>
          </div>
        </aside>}
      </main>
    </div>
  );
}

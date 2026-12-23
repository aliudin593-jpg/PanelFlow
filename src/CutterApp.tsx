// PanelFlow Potong: the only thing the desktop app does is cut comic pages into
// panels and save them to the folder Dicky wants. Narration, audio and video
// are made from the chat with the scripts in <PanelFlow>/tools.
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast, Toaster } from 'sonner';
import { Scissors, FolderOpen, Upload, Brain, Save, Loader2, FolderInput, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ManualPanelSelector, topDownOrder } from './components/ManualPanelSelector';
import { cropImage, fileToBase64, pdfToImages } from './services/imageProcessing';
import { stripLayout, cropStrip, freePages, boxesPerPage, pageBoxToStrip, joinAcrossPages, type StripLayout } from './services/stitch';
import { desktop } from './services/desktop';
import { loadPages, saveCuts, stageImage } from './services/bigFiles';
import { recordPageCuts, suggestionWasFixed, correctionReport, getStyleProfile, suggestCutsLocal, trainCutStyle, datasetSummary, TRAIN_PAGES, type SuggestionSource, type Rect1000 } from './services/cutLearning';
import { learnFromFolders } from './services/folderLearning';
import { locatePanels } from './services/editPanels';
import { LibraryView } from './components/LibraryView';
import { VideoJob } from './components/VideoJob';
import { VideosView } from './components/VideosView';
import { SuwayomiImport } from './components/SuwayomiImport';
import type { ExplorerListing, BatchDraft } from './services/desktop';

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

interface Review {
  urls: string[];
  layout: StripLayout;
  chapters: { target: { chapterDir: string; panels: string; existing: number; meta: { kategori: string; judul: string; chapter: string } }; first: number; count: number; suggested: Rect1000[] }[];
  marks: { y: number; label: string }[];
  rects: Rect1000[];
  /** set when editing a chapter's saved panels: the images as they were, where each one sits (`at` = box per
   *  panel number) and the ones that are not on the pages, which stay after the panel they followed */
  edit?: { old: string[]; at: { index: number; box: Rect1000 }[]; missing: number[] };
}
/** where a chapter's pages sit on the joined strip of a batch */
const chapterSpan = (layout: StripLayout, ch: { first: number; count: number }) => {
  const top = layout.pages[ch.first].top, end = layout.pages[ch.first + ch.count - 1];
  return { top, height: end.top + end.height - top };
};

/** the boxes of the joined strip per chapter (0-1000 of that chapter); a box belongs to the chapter that holds most of it */
const splitByChapter = ({ layout, chapters }: Pick<Review, 'layout' | 'chapters'>, rects: Rect1000[]): Rect1000[][] => {
  const out: Rect1000[][] = chapters.map(() => []);
  const spans = chapters.map((ch) => chapterSpan(layout, ch));
  for (const r of rects) {
    const y = (r.y / 1000) * layout.height, h = (r.height / 1000) * layout.height;
    let best = -1, most = 0;
    spans.forEach(({ top, height }, i) => {
      const o = Math.min(y + h, top + height) - Math.max(y, top);
      if (o > most) { most = o; best = i; }
    });
    if (best < 0) continue;
    const { top, height } = spans[best];
    const a = Math.max(y, top), b = Math.min(y + h, top + height);
    out[best].push({ x: r.x, width: r.width, y: ((a - top) / height) * 1000, height: ((b - a) / height) * 1000 });
  }
  return out;
};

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
  const [review, setReview] = useState<Review | null>(null);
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
    document.title = review ? `Memotong: ${review.edit ? `edit ${review.chapters[0].target.meta.chapter}` : "batch"} — Panel Flow AI` : cutting && name ? `Memotong: ${name} — Panel Flow AI` : 'Panel Flow AI';
  }, [cutting, meta, chapterDir, review]);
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
    const urls = await loadPages(t.pages);
    if (!urls.length) { toast.info('Belum ada halaman asli di chapter ini.'); return; }
    setMeta(t.meta);
    setPages(urls);
    setPagesFrom(t.pages);
    toast.success(`${urls.length} halaman asli dimuat`);
  };

  const fileRef = useRef<HTMLInputElement>(null);
  const dropRef = useRef<HTMLLabelElement>(null);
  const batchRunning = useRef(false);
  const stopBatchBusy = () => { if (batchRunning.current) toast.info('Potong batch sedang disiapkan. Tunggu atau klik Batalkan.'); return batchRunning.current; };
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
      const urls = await loadPages(t.pages);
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
  // "Potong batch": the picked chapters are joined into one long strip in one cutter, already filled
  // with Gaya Saya boxes. Dicky scrolls through all of them, fixes what is wrong, and Selesai saves
  // every chapter into its own folder.
  const [batch, setBatch] = useState<string | null>(null);
  const stopBatch = useRef(false);
  useEffect(() => {
    if (!review) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [!!review]);
  // the boxes of a batch are written to disk while he works: after a crash the batch can be continued
  const [draft, setDraft] = useState<BatchDraft | null>(null);
  useEffect(() => { if (!review && !busy) desktop?.draftGet?.().then(setDraft).catch(() => {}); }, [!!review, !!busy]);
  const draftTimer = useRef(0);
  const draftOf = (chapters: Review['chapters'], boxes: Rect1000[][]): BatchDraft => ({
    v: 1, at: new Date().toISOString(),
    chapters: chapters.map((ch, i) => ({ dir: ch.target.chapterDir, name: ch.target.meta.chapter, suggested: ch.suggested, boxes: boxes[i] })),
  });
  const keepDraft = (rects: Rect1000[]) => {
    if (!review || review.edit) return;
    clearTimeout(draftTimer.current);
    draftTimer.current = window.setTimeout(() => { desktop?.draftSave?.(draftOf(review.chapters, splitByChapter(review, rects))).catch(() => {}); }, 800);
  };
  const batchCut = async (dirs: string[], resume?: BatchDraft) => {
    if (!desktop || busy || !dirs.length || batchRunning.current) return;
    if (!(await saveBeforeLeaving())) return;
    batchRunning.current = true;
    stopBatch.current = false;
    try {
      const found = [];
      for (const dir of [...dirs].sort(natural)) found.push(await desktop.inspectFolder(dir));
      const cut = found.filter((t) => t.existing);
      const redo = resume ? true : cut.length > 0 && window.confirm(`${cut.length} chapter yang dipilih sudah punya panel:\n${cut.map((t) => `- ${t.meta.chapter} (${t.existing} panel)`).join('\n')}\n\nOK = ikutkan dan potong ulang (panel lama disalin ke _Arsip lalu diganti saat Simpan semua)\nBatal = lewati chapter itu`);
      const chapters: Review['chapters'] = [];
      const urls: string[] = [], filled: Rect1000[][] = [];
      let n = 0;
      for (const t of found) {
        n++;
        if (stopBatch.current) return;
        if (t.existing && !redo) continue;
        setBusy(`Menyiapkan ${n}/${found.length} · ${t.meta.chapter}`);
        setBatch(t.meta.chapter);
        document.title = `Memotong: menyiapkan batch — Panel Flow AI`; // keeps an update from closing the app
        const own = await loadPages(t.pages);
        if (!own.length) { toast.info(`${t.meta.chapter}: tidak ada halaman asli, dilewati.`); continue; }
        const kept = resume?.chapters.find((c) => c.dir === t.chapterDir);
        if (kept) {
          chapters.push({ target: t, first: urls.length, count: own.length, suggested: kept.suggested });
          filled.push(kept.boxes);
          urls.push(...own);
          continue;
        }
        const layout = await stripLayout(own);
        const perPage = [];
        for (const u of own) {
          if (stopBatch.current) return;
          perPage.push(await suggestCutsLocal(u, t.meta.kategori, t.meta.judul));
        }
        const boxes = joinAcrossPages(layout, perPage.flatMap((rs, i) => rs.map((r) => pageBoxToStrip(layout, i, r))));
        chapters.push({ target: t, first: urls.length, count: own.length, suggested: boxes });
        filled.push(boxes);
        urls.push(...own);
      }
      if (!chapters.length) { toast.info('Tidak ada chapter yang bisa dipotong.'); return; }
      setBusy('Menyambung halaman...');
      const layout = await stripLayout(urls);
      const rects: Rect1000[] = [], marks: Review['marks'] = [];
      chapters.forEach((ch, i) => {
        const { top, height } = chapterSpan(layout, ch);
        marks.push({ y: (top / layout.height) * 1000, label: ch.target.meta.chapter });
        rects.push(...filled[i].map((r) => ({ ...r, y: ((top + (r.y / 1000) * height) / layout.height) * 1000, height: (((r.height / 1000) * height) / layout.height) * 1000 })));
      });
      await desktop.draftSave?.(draftOf(chapters, filled), !resume).catch(() => {});
      setSelectedChapter(null);
      setPages([]); setPagesFrom(null); setPending(null);
      setReview({ urls, layout, chapters, marks, rects: topDownOrder(rects).map((i) => rects[i]) });
      setCutting(true);
    } catch (e: any) {
      toast.error('Gagal menyiapkan batch: ' + (e?.message || e));
    } finally {
      batchRunning.current = false;
      document.title = 'Panel Flow AI';
      setBatch(null);
      setBusy(null);
    }
  };
  // "Edit" on a chapter card: the saved panels come back as boxes on the joined pages
  const editChapter = async (dir: string) => {
    if (!desktop || busy || batchRunning.current) return;
    if (!(await saveBeforeLeaving())) return;
    batchRunning.current = true;
    stopBatch.current = false;
    try {
      setBusy('Memuat potongan...');
      const t = await desktop.inspectFolder(dir);
      const urls = await loadPages(t.pages), old = await loadPages(t.panels);
      if (!urls.length || !old.length) { toast.info('Chapter ini belum punya halaman asli dan potongan.'); return; }
      setBatch(t.meta.chapter);
      const layout = await stripLayout(urls);
      document.title = 'Memotong: membuka potongan — Panel Flow AI'; // keeps an update from closing the app
      const { found, missing } = await locatePanels(layout, old, (i) => { if (stopBatch.current) throw new Error('dibatalkan'); setBusy(`Mencari posisi panel ${i + 1}/${old.length}`); });
      if (stopBatch.current) return;
      if (!found.length) { toast.error('Potongan chapter ini tidak cocok dengan halaman aslinya, jadi tidak bisa diedit. Pakai Potong ulang.', { duration: 15000 }); return; }
      if (missing.length) toast.info(`${missing.length} panel tidak ada di halaman asli (nomor ${missing.map((i) => i + 1).join(', ')}). Panel itu tidak terlihat di sini, tapi tetap disimpan.`, { duration: 15000 });
      const boxes = found.map((p) => p.box);
      const rects = topDownOrder(boxes).map((i) => boxes[i]);
      setSelectedChapter(null);
      setPages([]); setPagesFrom(null); setPending(null);
      setReview({ urls, layout, chapters: [{ target: t, first: 0, count: urls.length, suggested: rects }], marks: [], rects, edit: { old, at: found, missing } });
      setCutting(true);
    } catch (e: any) {
      if (!stopBatch.current) toast.error('Gagal membuka potongan: ' + (e?.message || e));
    } finally {
      batchRunning.current = false;
      document.title = 'Panel Flow AI';
      setBatch(null);
      setBusy(null);
    }
  };
  const onBatchDone = async (rectsByPage: Rects) => {
    if (!review) return;
    const { chapters, urls } = review;
    const perChapter = splitByChapter(review, rectsByPage.flatMap((pg) => pg.rects));
    const count = perChapter.reduce((n, b) => n + b.length, 0);
    const empty = chapters.filter((_, i) => !perChapter[i].length).map((ch) => ch.target.meta.chapter);
    if (!count) { toast.error('Belum ada kotak potongan.'); return; }
    const edit = review.edit;
    if (edit) {
      const boxesNow = rectsByPage.flatMap((pg) => pg.rects);
      const same = JSON.stringify(boxesNow) === JSON.stringify(review.rects);
      if (same) { toast.info('Tidak ada yang diubah.'); setCutting(false); setReview(null); backToChapter(chapters[0].target.chapterDir); return; }
      const total = count + edit.missing.length;
      if (!window.confirm(`Ganti ${edit.old.length} panel lama dengan ${total} panel?\nPanel lama disalin dulu ke _Arsip.${total !== edit.old.length ? '\nNomor panel berubah: naskah, suara, dan video lama chapter ini perlu dibuat ulang.' : ''}\n\nBatal = lanjut mengedit`)) return;
    } else if (!window.confirm(`Simpan ${count} panel ke ${chapters.length - empty.length} chapter?${empty.length ? `\nTanpa kotak (tidak diubah): ${empty.join(', ')}` : ''}\n\nBatal = lanjut memeriksa`)) return;
    clearTimeout(draftTimer.current);
    if (!edit) await desktop!.draftSave?.(draftOf(chapters, perChapter)).catch(() => {});
    setCutting(false);
    let saved = 0, last: string | null = null;
    try {
      for (let i = 0; i < chapters.length; i++) {
        const ch = chapters[i], boxes = perChapter[i];
        if (!boxes.length) continue;
        setBusy(`Menyimpan ${i + 1}/${chapters.length} · ${ch.target.meta.chapter}`);
        const own = urls.slice(ch.first, ch.first + ch.count);
        const local = await stripLayout(own);
        let panels: string[] = [];
        if (edit) {
          // a box that was not touched keeps its original image, byte for byte
          const near = (p: number, q: number, size: number) => Math.abs(p - q) * size < 500; // less than half a pixel
          const same = (p: Rect1000, q: Rect1000) => near(p.x, q.x, local.width) && near(p.width, q.width, local.width) && near(p.y, q.y, local.height) && near(p.height, q.height, local.height);
          const out: { from: number | null; url: string }[] = [];
          for (const k of topDownOrder(boxes)) {
            const was = edit.at.find((o) => same(o.box, boxes[k]) && !out.some((x) => x.from === o.index));
            const url = was ? edit.old[was.index] : await cropStrip(local, boxes[k]);
            if (url) out.push({ from: was ? was.index : null, url });
          }
          for (const m of edit.missing) {
            let after = -1;
            out.forEach((x, j) => { if (x.from !== null && x.from < m) after = j; });
            out.splice(after + 1, 0, { from: m, url: edit.old[m] });
          }
          panels = out.map((x) => x.url);
        } else for (const k of topDownOrder(boxes)) { const c = await cropStrip(local, boxes[k]); if (c) panels.push(await stageImage(c)); }
        freePages();
        // panels that are about to be replaced are copied to _Arsip first
        if (edit || ch.target.existing) {
          const m = ch.target.meta, sep = sepOf(info!.root);
          const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
          await desktop!.archivePanels({ from: ch.target.panels, to: [info!.root, '_Arsip', 'Potongan-lama', m.kategori, m.judul, `${m.chapter} ${stamp}`].join(sep) });
        }
        await saveCuts({ panelsDir: ch.target.panels, pagesDir: null, panels, pages: [], mode: 'replace', meta: { ...ch.target.meta, chapterDir: ch.target.chapterDir } });
        const guess = boxesPerPage(local, ch.suggested);
        await recordPageCuts({
          pages: boxesPerPage(local, boxes).map((pg) => ({
            pageIndex: pg.pageIndex, pageUrl: own[pg.pageIndex], finalRects: pg.rects,
            suggestion: edit ? null : { source: 'local-style' as SuggestionSource, rects: guess[pg.pageIndex].rects },
          })),
          mode: 'full', category: ch.target.meta.kategori, titleName: ch.target.meta.judul, chapterName: ch.target.meta.chapter,
        });
        saved += panels.length; last = ch.target.chapterDir;
        // what is saved leaves the draft: after a crash only the rest has to be continued
        if (!edit) await desktop!.draftSave?.(i + 1 < chapters.length ? draftOf(chapters.slice(i + 1), perChapter.slice(i + 1)) : null).catch(() => {});
      }
      toast.success(`${saved} panel tersimpan`, { duration: 20000 });
      setReview(null);
      setLibKey((k) => k + 1);
      backToChapter(last);
      await refresh();
    } catch (e: any) {
      // keep the boxes: the cutter comes back exactly as Dicky left it
      setReview({ ...review, rects: rectsByPage.flatMap((pg) => pg.rects) });
      setCutting(true);
      toast.error('Gagal menyimpan: ' + (e?.message || e));
    } finally {
      freePages();
      setBusy(null);
    }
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
      freePages();
      setBusy(null);
    }
  };

  const save = async (p: typeof pending = pending) => {
    const pending = p;
    if (!pending || !target) return;
    setBusy('Menyimpan...');
    try {
      const usedPages = [...new Set(pending.rects.filter((r) => r.rects.length).map((r) => r.pageIndex))].sort((a, b) => a - b);
      const res = await saveCuts({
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

  if (cutting && review) {
    const first = review.chapters[0].target.meta;
    return (
      <div className="fixed inset-0 bg-black">
        <Toaster position="top-center" richColors />
        <ManualPanelSelector images={review.urls} strip={review.layout} marks={review.marks} initialRects={[{ pageIndex: 0, rects: review.rects }]} onComplete={onBatchDone} onChange={keepDraft}
          onCancel={() => { if (window.confirm(review.edit ? 'Keluar tanpa menyimpan perubahan?' : 'Keluar dari potong batch?\nPanelnya belum dibuat, tapi semua kotak tetap tersimpan. Klik Lanjutkan di Library untuk meneruskan.')) { setCutting(false); setReview(null); backToChapter(review.chapters[0].target.chapterDir); } }}
          localOnly finishLabel={review.edit ? 'Simpan' : 'Simpan semua'} title={review.edit ? `Edit · ${first.chapter} · ${first.judul}` : `Batch ${review.chapters.length} chapter · ${first.judul}`} />
      </div>
    );
  }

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
    <div className="h-screen flex flex-col bg-background text-foreground">
      <Toaster position="top-center" richColors />
      {/* the top bar stays put; only the page below it scrolls (like a frozen pane) */}
      <header className="shrink-0 z-40 flex items-center gap-3 px-6 py-3 border-b border-border/50 bg-background">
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

      <main data-scroll-root className={`flex-1 min-h-0 overflow-y-auto w-full px-6 py-5 grid gap-6 content-start ${showSide ? 'lg:grid-cols-[1fr_280px]' : ''}`}>
        <section className="space-y-5">
          <VideoJob request={videoReq} onClose={() => setVideoReq(null)} videoDir={info ? info.root + (info.root.includes('\\') ? '\\' : '/') + 'Video' : null} />
          {page === 'videos' && <VideosView />}
          <div className={page === 'videos' ? 'hidden' : 'space-y-5'}>
          {draft && !busy && (
            <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-amber-400/60 bg-amber-400/10 px-4 py-3 text-sm">
              <span className="font-semibold">Potong batch belum selesai: {draft.chapters.length} chapter, {draft.chapters.reduce((n, c) => n + c.boxes.length, 0)} kotak</span>
              <span className="text-foreground/60 truncate max-w-md">{draft.chapters[0].name}{draft.chapters.length > 1 ? ` sampai ${draft.chapters[draft.chapters.length - 1].name}` : ''}</span>
              <Button size="sm" className="ml-auto rounded-xl" onClick={() => batchCut(draft.chapters.map((c) => c.dir), draft)}>Lanjutkan</Button>
              <Button size="sm" variant="ghost" onClick={async () => { if (window.confirm('Buang kotak batch yang belum selesai ini?')) { await desktop!.draftSave?.(null); setDraft(null); } }}>Buang</Button>
            </div>
          )}
          {libDir && <LibraryView focusChapter={focusChapter} onFocused={() => setFocusChapter(null)} dir={libDir} onDirChange={(d) => { setLibDir(d); }} refreshKey={libKey} selectedChapter={selectedChapter} onSelectChapter={setSelectedChapter} onListing={setListing} onMakeVideo={setVideoReq} onAddChapter={addChapter} onCutChapter={cutChapter} onBatchCut={batchCut} onEditChapter={editChapter} nextChapter={selectedChapter ? undefined : chapterName} />}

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
            {batch && <Button size="sm" variant="outline" onClick={() => { stopBatch.current = true; toast.info('Dibatalkan.'); }}>Batalkan</Button>}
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

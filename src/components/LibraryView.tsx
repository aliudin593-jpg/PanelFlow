// Library: Kategori tiles -> Judul cards -> Chapter cards, all straight from the
// folders in <PanelFlow>\Panels. Like the first PanelFlow library, but on disk.
import { Fragment, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ChevronLeft, Plus, Scissors, FolderInput, Trash2, Pencil, ExternalLink, ImageIcon, Search, X, Loader2, FolderOpen, List, Grid3X3, LayoutGrid, Square, Check, Film } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { desktop, type ExplorerFolder, type ExplorerListing } from '../services/desktop';
import { MoveDialog } from './MoveDialog';

export type LibraryLevel = 'kategori' | 'judul' | 'chapter';
export type ViewMode = 'details' | 'small' | 'medium' | 'large';
const LS_VIEW = 'pf-library-view';
let rowsRef: ExplorerFolder[] = [];

/** Progress of a chapter: cut -> script -> voice -> video. Green = done. */
function Steps({ f }: { f: ExplorerFolder }) {
  if (!f.isChapter) return null;
  const pill = (label: string, done: boolean, part: boolean, title: string, onClick?: () => void) => (
    <span key={label} title={title} onClick={onClick ? (e) => { e.stopPropagation(); onClick(); } : undefined}
      className={`px-1.5 py-0.5 rounded text-[10px] font-bold normal-case tracking-normal ${done ? 'bg-emerald-500/15 text-emerald-500' : part ? 'bg-amber-500/15 text-amber-500' : 'bg-foreground/5 text-foreground/35'} ${onClick ? 'cursor-pointer hover:bg-emerald-500/35' : ''}`}>{label}</span>
  );
  const t = f.texts || 0, p = f.panels;
  return (
    <div className="flex flex-wrap gap-1">
      {pill('Potong', p > 0, false, `${p} panel`)}
      {pill('Naskah', !!f.scriptDone, t > 0, `${t}/${p} panel punya naskah`)}
      {pill('Suara', p > 0 && (f.audio || 0) >= t && t > 0, (f.audio || 0) > 0, `${f.audio || 0} klip suara`)}
      {pill('Video', !!f.video, false, f.video ? 'Klik untuk memutar' : 'Belum ada video', f.video ? () => desktop!.videoPlay(f.video!) : undefined)}
    </div>
  );
}
const GRID: Record<Exclude<ViewMode, 'details'>, string> = {
  small: 'grid-cols-[repeat(auto-fill,minmax(130px,1fr))] gap-3',
  medium: 'grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-4',
  large: 'grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-5',
};

interface Props {
  dir: string | null;
  onDirChange: (dir: string) => void;
  refreshKey?: number;
  /** chapter folder picked (in the chapter list) */
  selectedChapter: string | null;
  onSelectChapter: (dir: string | null) => void;
  onListing?: (l: ExplorerListing) => void;
  /** make a video of these chapter folders (Claude does the work) */
  onMakeVideo?: (chapterDirs: string[]) => void;
  /** start a new chapter in this title folder (opens it and asks for the pages) */
  onAddChapter?: (titleDir: string) => void;
  nextChapter?: string;
  /** open a chapter's original pages straight in the cutter */
  onCutChapter?: (chapterDir: string) => void;
  /** open the picked chapters joined together in one cutter, pre-filled by Gaya Saya */
  onBatchCut?: (chapterDirs: string[]) => void;
  /** reopen a chapter's saved panels as boxes, to fix them */
  onEditChapter?: (chapterDir: string) => void;
  /** scroll to this chapter card as soon as it is in the list (the chapter that was just cut) */
  focusChapter?: string | null;
  onFocused?: () => void;
}

const samePath = (a: string, b: string) => { const n = (p: string) => p.replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase(); return n(a) === n(b); };

// covers the main process could not shrink (WebP): shrink here, one at a time, and remember them
const thumbMemo = new Map<string, string>();
let thumbQueue: Promise<unknown> = Promise.resolve();
function shrinkCover(url: string): Promise<string | null> {
  if (url.length < 400_000 && !/^data:image\/(webp|gif|avif)/.test(url)) return Promise.resolve(url);
  const job = thumbQueue.then(() => new Promise<string | null>((ok) => {
    const img = new Image();
    img.onload = () => {
      const w = img.naturalWidth, h = Math.min(img.naturalHeight, Math.round(w * 1.4));
      const c = document.createElement('canvas');
      c.width = 360; c.height = Math.max(1, Math.round((h / w) * 360));
      c.getContext('2d')?.drawImage(img, 0, 0, w, h, 0, 0, c.width, c.height);
      ok(c.toDataURL('image/jpeg', 0.8));
    };
    img.onerror = () => ok(null);
    img.src = url;
  }));
  thumbQueue = job.catch(() => null);
  return job;
}

function Thumb({ dir, tall, box }: { dir: string; tall?: boolean; box?: string }) {
  const [url, setUrl] = useState<string | null | undefined>(undefined);
  const [seen, setSeen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  // only load thumbnails that are on screen: a title with hundreds of chapters stays responsive
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { setSeen(true); io.disconnect(); } }, { rootMargin: '300px' });
    io.observe(el); return () => io.disconnect();
  }, []);
  useEffect(() => { if (!seen) return; let live = true; const memo = thumbMemo.get(dir);
    if (memo) { setUrl(memo); return; }
    desktop!.libraryThumb(dir).then((u) => (u ? shrinkCover(u) : null)).then((u) => { if (u) thumbMemo.set(dir, u); if (live) setUrl(u); }).catch(() => setUrl(null)); return () => { live = false; }; }, [dir, seen]);
  return (
    <div ref={ref} className={`relative bg-foreground/5 overflow-hidden ${box ?? (tall ? 'aspect-[3/4]' : 'aspect-video')}`}>
      {url ? <img src={url} className="absolute inset-0 w-full h-full object-cover object-top" /> : (
        <div className="absolute inset-0 flex items-center justify-center text-foreground/15">{url === undefined ? <Loader2 className="w-6 h-6 animate-spin" /> : <ImageIcon className="w-10 h-10" />}</div>
      )}
    </div>
  );
}

export function LibraryView({ dir, onDirChange, refreshKey, selectedChapter, onSelectChapter, onListing, onMakeVideo, onAddChapter, nextChapter, onCutChapter, onBatchCut, onEditChapter, focusChapter, onFocused }: Props) {
  const [list, setList] = useState<ExplorerListing | null>(null);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<ExplorerFolder[] | null>(null);
  const [view, setView] = useState<ViewMode>(() => (localStorage.getItem(LS_VIEW) as ViewMode) || 'medium');
  const pickView = (v: ViewMode) => { setView(v); localStorage.setItem(LS_VIEW, v); };
  // multiple choice: checkbox, Ctrl+click, Shift+click
  const [picked, setPicked] = useState<string[]>([]);
  const [moving, setMoving] = useState<string[] | null>(null);
  const [anchor, setAnchor] = useState<number | null>(null);
  useEffect(() => { setPicked([]); setAnchor(null); }, [dir]);
  const toggle = (p: string, idx: number, shiftKey = false) => {
    if (shiftKey && anchor !== null) {
      const [a, b] = [Math.min(anchor, idx), Math.max(anchor, idx)];
      const range = rowsRef.slice(a, b + 1).map((f) => f.path);
      setPicked((cur) => [...new Set([...cur, ...range])]);
    } else {
      setPicked((cur) => (cur.includes(p) ? cur.filter((x) => x !== p) : [...cur, p]));
      setAnchor(idx);
    }
  };

  const level: LibraryLevel = !list ? 'kategori' : list.crumbs.length <= 1 ? 'kategori' : list.crumbs.length === 2 ? 'judul' : 'chapter';

  const load = async (d: string | null) => {
    try {
      const l = await desktop!.explorerList(d);
      // never go deeper than the chapter list (Panels\Kategori\Judul)
      if (l.crumbs.length > 3) { onDirChange(l.crumbs[2].path); return; }
      setList(l);
      onListing?.(l);
      if (l.dir !== dir) onDirChange(l.dir);
    } catch (e: any) { toast.error(e?.message || String(e)); }
  };
  useEffect(() => { load(dir); }, [dir, refreshKey]);
  useEffect(() => {
    const q = query.trim();
    if (!q) { setResults(null); return; }
    const t = setTimeout(() => desktop!.explorerSearch(q).then((r) => setResults(r.filter((f) => (f.rel || '').split(/[\\/]/).length <= 3))).catch(() => setResults([])), 200);
    return () => clearTimeout(t);
  }, [query]);

  const label = level === 'kategori' ? 'Kategori' : level === 'judul' ? 'Judul' : 'Chapter';
  const add = async () => {
    const n = name.trim();
    setAdding(false); setName('');
    if (!n || !list) return;
    try { await desktop!.explorerMkdir({ dir: list.dir, name: n }); await load(list.dir); } catch (e: any) { toast.error(e?.message || String(e)); }
  };
  const rename = async (p: string) => {
    const n = name.trim();
    setRenaming(null); setName('');
    if (!n) return;
    try { const to = await desktop!.explorerRename({ dir: p, name: n }); if (selectedChapter === p) onSelectChapter(to); await load(list?.dir || null); } catch (e: any) { toast.error(e?.message || String(e)); }
  };
  const remove = async (p: string) => {
    try { if (await desktop!.explorerTrash(p)) { if (selectedChapter === p) onSelectChapter(null); toast.success('Dipindahkan ke Recycle Bin'); await load(list?.dir || null); } } catch (e: any) { toast.error(e?.message || String(e)); }
  };
  const open = (f: ExplorerFolder) => {
    setQuery('');
    const depth = (f.rel ?? '').split(/[\\/]/).filter(Boolean).length;
    if (level === 'chapter' && !f.rel) { onSelectChapter(selectedChapter === f.path ? null : f.path); return; }
    if (f.rel && depth >= 3) { onDirChange(f.path.replace(/[\\/][^\\/]+$/, '')); onSelectChapter(f.path); return; }
    onDirChange(f.path);
  };

  const click = (e: React.MouseEvent, f: ExplorerFolder, idx: number) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || picked.length) { e.preventDefault(); toggle(f.path, idx, e.shiftKey); return; }
    open(f);
  };
  const box = (f: ExplorerFolder, idx: number, cls = '') => {
    const on = picked.includes(f.path);
    return (
      <button
        title="Pilih (Ctrl/Shift + klik juga bisa)"
        onClick={(e) => { e.stopPropagation(); toggle(f.path, idx, e.shiftKey); }}
        className={`${cls} z-20 w-6 h-6 rounded-md border-2 flex items-center justify-center transition-all ${on ? 'bg-blue-600 border-blue-500 opacity-100' : 'bg-black/50 border-white/60 opacity-0 group-hover:opacity-100'} ${picked.length ? 'opacity-100' : ''}`}
      >{on && <Check className="w-4 h-4 text-white" />}</button>
    );
  };
  const makeVideo = async () => {
    if (!onMakeVideo) return;
    const chosen = rows.filter((f) => picked.includes(f.path));
    let chapters: string[] = [];
    if (level === 'chapter') chapters = chosen.map((f) => f.path);
    else {
      // titles (or categories) picked: take all their chapters, in order
      const expand = async (d: string, depth: number): Promise<string[]> => {
        const l = await desktop!.explorerList(d);
        if (depth === 0) return l.folders.map((f) => f.path);
        const out: string[] = [];
        for (const f of l.folders) out.push(...(await expand(f.path, depth - 1)));
        return out;
      };
      for (const f of chosen) chapters.push(...(await expand(f.path, level === 'kategori' ? 1 : 0)));
    }
    if (!chapters.length) { toast.info('Tidak ada chapter di pilihan itu.'); return; }
    onMakeVideo(chapters);
  };
  const batchCut = () => {
    const chapters = rows.filter((f) => picked.includes(f.path)).map((f) => f.path);
    setPicked([]);
    onBatchCut?.(chapters);
  };
  const removePicked = async () => {
    try { const n = await desktop!.explorerTrashMany(picked); if (n) { toast.success(`${n} folder dipindahkan ke Recycle Bin`); setPicked([]); if (selectedChapter && picked.includes(selectedChapter)) onSelectChapter(null); await load(list?.dir || null); } } catch (e: any) { toast.error(e?.message || String(e)); }
  };

  const addPill = (f: ExplorerFolder) => level === 'judul' && !f.rel && onAddChapter ? (
    <button onClick={(e) => { e.stopPropagation(); onAddChapter(f.path); }} title="Masuk ke judul ini dan tambah chapter baru"
      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-600 text-white text-[11px] font-bold normal-case tracking-normal hover:bg-blue-700"><Plus className="w-3 h-3" />Chapter</button>
  ) : null;
  const editPill = (f: ExplorerFolder) => onEditChapter && f.panels > 0 ? (
    <button onClick={(e) => { e.stopPropagation(); onEditChapter(f.path); }} title="Buka potongan yang sudah disimpan: geser, hapus, atau tambah kotak"
      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold normal-case tracking-normal bg-emerald-600 text-white hover:bg-emerald-700"><Pencil className="w-3 h-3" />Edit</button>
  ) : null;
  const cutPill = (f: ExplorerFolder) => f.isChapter && onCutChapter && f.pages > 0 ? (
    <span className="inline-flex gap-1">{editPill(f)}<button onClick={(e) => { e.stopPropagation(); onCutChapter(f.path); }} title={f.panels ? 'Buka halaman asli di pemotong (potong ulang / tambah)' : 'Buka halaman asli di pemotong'}
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold normal-case tracking-normal ${f.panels ? 'bg-foreground/10 text-foreground/70 hover:bg-blue-600 hover:text-white' : 'bg-blue-600 text-white hover:bg-blue-700'}`}><Scissors className="w-3 h-3" />{f.panels ? 'Potong ulang' : 'Potong'}</button></span>
  ) : null;
  const tools = (f: ExplorerFolder, inline = false) => (
    <div className={`${inline ? 'absolute inset-y-0 right-0 items-center' : 'absolute top-2 right-2'} z-10 flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity`} onClick={(e) => e.stopPropagation()}>
      <button title="Ganti nama" className="w-7 h-7 rounded-lg bg-black/70 text-white flex items-center justify-center hover:bg-blue-600" onClick={() => { setRenaming(f.path); setName(f.name); }}><Pencil className="w-3.5 h-3.5" /></button>
      {(level !== 'kategori' || f.rel) && (f.rel ? f.rel.split(/[\\/]/).length >= 2 : true) && <button title={f.isChapter ? 'Pindahkan ke judul lain' : 'Pindahkan ke kategori lain'} className="w-7 h-7 rounded-lg bg-black/70 text-white flex items-center justify-center hover:bg-blue-600" onClick={() => setMoving([f.path])}><FolderInput className="w-3.5 h-3.5" /></button>}
      <button title="Buka di Windows" className="w-7 h-7 rounded-lg bg-black/70 text-white flex items-center justify-center hover:bg-blue-600" onClick={() => desktop!.explorerOpen(f.path)}><ExternalLink className="w-3.5 h-3.5" /></button>
      <button title="Hapus (ke Recycle Bin)" className="w-7 h-7 rounded-lg bg-black/70 text-white flex items-center justify-center hover:bg-red-600" onClick={() => remove(f.path)}><Trash2 className="w-3.5 h-3.5" /></button>
    </div>
  );
  const nameBox = (f: ExplorerFolder) => renaming === f.path
    ? <input autoFocus value={name} onClick={(e) => e.stopPropagation()} onChange={(e) => setName(e.target.value)} onBlur={() => rename(f.path)} onKeyDown={(e) => { if (e.key === 'Enter') rename(f.path); if (e.key === 'Escape') setRenaming(null); }} className="w-full h-7 px-2 rounded bg-background border border-blue-500 text-sm text-foreground" />
    : <div className="font-black truncate uppercase tracking-tight text-sm">{f.name}</div>;

  // titles whose chapters all have a video and whose panels were deleted go to their own section at the bottom
  const finished = (f: ExplorerFolder) => level === 'judul' && !f.rel && !results && (f.done ?? 0) > 0 && f.done === f.sub;
  const allRows = results ?? list?.folders ?? [];
  const rows = level === 'judul' && !results ? [...allRows.filter((f) => !finished(f)), ...allRows.filter(finished)] : allRows;
  const firstDone = rows.findIndex(finished);
  const doneHeader = (grid: boolean) => (
    <div key="selesai-header" className={`${grid ? 'col-span-full' : ''} flex items-center gap-2 px-3 py-2 text-[11px] font-bold uppercase tracking-wider text-emerald-400 bg-emerald-500/5 border-y border-emerald-500/20`}>
      <Check className="w-3.5 h-3.5" />Selesai: video per chapter sudah ada, panel sudah dihapus
    </div>
  );
  const titleInfo = (f: ExplorerFolder) => finished(f)
    ? <span title="semua chapter sudah punya video; panel asli dan potongan sudah dihapus"><b className="text-emerald-400">✓ Selesai</b> · {f.done} video</span>
    : <span title="chapter yang sudah dipotong / semua chapter"><b className={(f.cut ?? 0) >= f.sub ? 'text-emerald-400' : 'text-foreground/80'}>{f.cut}/{f.sub}</b> chapter terpotong{(f.done ?? 0) > 0 && <span className="text-emerald-400/80"> · {f.done} selesai</span>}</span>;
  rowsRef = rows;

  const listRef = useRef<HTMLDivElement>(null);
  const [flash, setFlash] = useState<string | null>(null);
  useEffect(() => {
    if (!focusChapter) return;
    const i = rows.findIndex((f) => samePath(f.path, focusChapter));
    const el = i < 0 ? null : listRef.current?.querySelector(`[data-row="${i}"]`);
    if (!el) return; // a new chapter: wait for the list to reload
    el.scrollIntoView({ block: 'center', behavior: 'instant' });
    setFlash(rows[i].path);
    onFocused?.();
  }, [focusChapter, list, results]);
  useEffect(() => { if (!flash) return; const t = setTimeout(() => setFlash(null), 3000); return () => clearTimeout(t); }, [flash]);

  return (
    <div className="space-y-5">
      {/* frozen top: header, selection bar and column titles stay visible while the list scrolls */}
      <div className="sticky -top-5 z-30 -mx-6 px-6 pt-5 pb-3 space-y-3 bg-background border-b border-border/40">
      {/* header: back + path + search + add */}
      <div className="flex items-center gap-3">
        {list && !list.atRoot && (
          <Button variant="ghost" size="icon" className="rounded-full shrink-0" onClick={() => { onSelectChapter(null); onDirChange(list.crumbs[list.crumbs.length - 2].path); }}><ChevronLeft className="w-6 h-6" /></Button>
        )}
        <div className="min-w-0 flex-1">
          <div className="text-[11px] text-foreground/40 truncate">{list?.crumbs.map((c, i) => <button key={c.path} className="hover:text-foreground" onClick={() => { onSelectChapter(null); onDirChange(c.path); }}>{i ? ' › ' : ''}{c.name}</button>)}</div>
          <h2 className="text-2xl font-black uppercase tracking-tight truncate">{list?.atRoot ? 'Library' : list?.crumbs[list.crumbs.length - 1].name}</h2>
        </div>
        <div className="flex items-center bg-foreground/5 p-1 rounded-xl border border-border/50 shrink-0">
          {([['details', List, 'Details (daftar)'], ['small', Grid3X3, 'Ikon kecil'], ['medium', LayoutGrid, 'Ikon sedang'], ['large', Square, 'Ikon besar']] as const).map(([v, Icon, t]) => (
            <button key={v} title={t} onClick={() => pickView(v)} className={`h-8 w-8 rounded-lg flex items-center justify-center transition-all ${view === v ? 'bg-blue-600 text-white' : 'text-foreground/50 hover:text-foreground hover:bg-foreground/10'}`}><Icon className="w-4 h-4" /></button>
          ))}
        </div>
        <div className="relative w-56 shrink-0">
          <Search className="w-4 h-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-foreground/40" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Cari judul / chapter..." className="w-full h-10 pl-8 pr-7 rounded-xl bg-foreground/5 border border-border text-sm outline-none focus:border-blue-500" />
          {query && <button className="absolute right-2 top-1/2 -translate-y-1/2 text-foreground/40" onClick={() => setQuery('')}><X className="w-3.5 h-3.5" /></button>}
        </div>
        {adding ? (
          <div className="flex gap-1 shrink-0">
            <input autoFocus value={name} placeholder={`Nama ${label.toLowerCase()}`} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') add(); if (e.key === 'Escape') setAdding(false); }} className="h-10 w-44 px-3 rounded-xl bg-background border border-blue-500 text-sm outline-none" />
            <Button className="h-10 rounded-xl" onClick={add}>OK</Button>
          </div>
        ) : (
          level !== 'chapter' && <Button variant="outline" className="h-10 rounded-xl shrink-0" onClick={() => { setAdding(true); setName(''); }}><Plus className="w-4 h-4 mr-1.5" />{label}</Button>
        )}
      </div>

      {moving && <MoveDialog dirs={moving} onClose={() => setMoving(null)} onMoved={() => {
        if (selectedChapter && moving.some((m) => selectedChapter.toLowerCase().startsWith(m.toLowerCase()))) onSelectChapter(null);
        setPicked([]); setQuery(''); load(list?.dir || null);
      }} />}
      {picked.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-blue-500/40 bg-blue-500/10 backdrop-blur px-3 py-2 text-sm">
          <b>{picked.length} dipilih</b>
          <button className="text-xs text-blue-300 hover:underline" onClick={() => setPicked(rows.map((f) => f.path))}>Pilih semua</button>
          <div className="ml-auto flex gap-2">
            {onBatchCut && level === 'chapter' && <Button size="sm" className="bg-emerald-600 hover:bg-emerald-700 text-white" onClick={batchCut} title="Sambung chapter terpilih jadi satu layar potong, sudah diisi kotak Gaya Saya untuk diperiksa"><Scissors className="w-4 h-4 mr-1.5" />Potong batch</Button>}
            {onMakeVideo && <Button size="sm" className="bg-blue-600 hover:bg-blue-700 text-white" onClick={makeVideo}><Film className="w-4 h-4 mr-1.5" />Buat video</Button>}
            {level !== 'kategori' && !results && <Button size="sm" variant="outline" onClick={() => setMoving(picked)}><FolderInput className="w-4 h-4 mr-1.5" />Pindahkan</Button>}
            <Button size="sm" variant="outline" className="text-red-400 border-red-500/40 hover:bg-red-500/10" onClick={removePicked}><Trash2 className="w-4 h-4 mr-1.5" />Hapus</Button>
            <Button size="sm" variant="ghost" onClick={() => setPicked([])}>Batal</Button>
          </div>
        </div>
      )}

      {results && <div className="text-xs text-foreground/50">{results.length ? `Hasil pencarian "${query}"` : `Tidak ada yang cocok dengan "${query}"`}</div>}
      {view === 'details' && (
        <div className="grid grid-cols-[56px_1fr_280px_120px] items-center gap-3 px-3 py-2 text-[11px] uppercase tracking-wider text-foreground/40 rounded-xl border border-border/60 bg-foreground/[0.03]">
          <span /><span>Nama</span><span>Isi</span><span />
        </div>
      )}
      </div>

      {/* folders: details list or icon grid (small / medium / large), like Windows Explorer */}
      {view === 'details' ? (
        <div ref={listRef} className="rounded-2xl border border-border/60 overflow-hidden">
          {rows.map((f, idx) => {
            const head = idx === firstDone ? doneHeader(false) : null;
            const sel = selectedChapter === f.path || picked.includes(f.path) || flash === f.path;
            const asChapter = level === 'chapter' || f.isChapter;
            return (
              <Fragment key={f.path}>{head}
              <div data-row={idx} onClick={(e) => click(e, f, idx)} onDoubleClick={() => { setPicked([]); if (f.isChapter && onCutChapter && f.pages > 0) { onCutChapter(f.path); return; } if (level !== 'chapter' || f.rel) open(f); }} className={`group grid grid-cols-[56px_1fr_280px_120px] items-center gap-3 px-3 py-1.5 border-b border-border/30 last:border-0 cursor-pointer select-none ${sel ? 'bg-blue-500/15' : 'hover:bg-foreground/5'}`}>
                <div className="relative w-12 h-12 rounded-md overflow-hidden"><Thumb dir={f.path} box="w-12 h-12" />{box(f, idx, 'absolute top-0.5 left-0.5')}</div>
                <div className="min-w-0">
                  {renaming === f.path ? nameBox(f) : <div className="text-sm font-semibold truncate">{f.name}</div>}
                  {f.rel && <div className="text-[11px] text-foreground/40 truncate">{f.rel}</div>}
                </div>
                <div className="text-xs text-foreground/50 space-y-1">{asChapter ? <><div className="flex items-center gap-2">{f.panels} panel · {f.pages} asli{cutPill(f)}</div><Steps f={f} /></> : <div className="flex items-center gap-2">{level === 'kategori' || f.cut === undefined ? `${f.sub} ${level === 'kategori' ? 'judul' : 'chapter'}` : titleInfo(f)}{!finished(f) && addPill(f)}</div>}</div>
                <div className="relative h-8">{tools(f, true)}</div>
              </div>
              </Fragment>
            );
          })}
          {level === 'chapter' && !results && onAddChapter && list && (
            <button onClick={() => onAddChapter(list.dir)} className="w-full flex items-center gap-3 px-3 py-3 text-left text-blue-400 font-bold hover:bg-blue-500/5">
              <span className="w-12 h-12 rounded-md border-2 border-dashed border-blue-500/50 flex items-center justify-center"><Plus className="w-5 h-5" /></span>Chapter baru<span className="text-xs font-normal text-foreground/50">{nextChapter}</span>
            </button>
          )}
        </div>
      ) : (
        <div ref={listRef} className={`grid ${GRID[view]}`}>
          {rows.map((f, idx) => {
            const head = idx === firstDone ? doneHeader(true) : null;
            const sel = selectedChapter === f.path || picked.includes(f.path) || flash === f.path;
            const asChapter = level === 'chapter' || f.isChapter;
            return (
              <Fragment key={f.path}>{head}
              <div data-row={idx} onClick={(e) => click(e, f, idx)} onDoubleClick={() => { setPicked([]); if (f.isChapter && onCutChapter && f.pages > 0) { onCutChapter(f.path); return; } if (level !== 'chapter' || f.rel) open(f); }} className={`group relative rounded-2xl overflow-hidden border-2 cursor-pointer select-none transition-all ${sel ? 'border-blue-500 ring-2 ring-blue-500/40' : 'border-border hover:border-blue-500/40'}`}>
                {box(f, idx, 'absolute top-2 left-2')}
                {tools(f)}
                <Thumb dir={f.path} tall={!asChapter} />
                <div className={`${view === 'small' ? 'p-2' : 'p-3'} space-y-0.5 bg-background`}>
                  {nameBox(f)}
                  <div className="text-[10px] font-bold text-foreground/40 uppercase tracking-widest truncate">
                    {f.rel ? f.rel.split(/[\\/]/).slice(0, -1).join(' › ') || 'Kategori' : asChapter ? `${f.panels} panel · ${f.pages} asli` : level !== 'kategori' && f.cut !== undefined ? (finished(f) ? `✓ Selesai · ${f.done} video` : `${f.cut}/${f.sub} chapter terpotong${f.done ? ` · ${f.done} selesai` : ''}`) : `${f.sub} ${level === 'kategori' ? 'judul' : 'chapter'}`}
                  </div>
                  {view !== 'small' && <Steps f={f} />}
                  {addPill(f) && <div className="pt-1">{addPill(f)}</div>}
                  {cutPill(f) && <div className="pt-1">{cutPill(f)}</div>}
                </div>
              </div>
              </Fragment>
            );
          })}
          {level === 'chapter' && !results && onAddChapter && list && (
            <button onClick={() => onAddChapter(list.dir)} className="rounded-2xl border-2 border-dashed border-blue-500/50 hover:border-blue-500 hover:bg-blue-500/5 flex flex-col items-center justify-center gap-1 p-4 min-h-[120px] text-blue-400 font-bold">
              <Plus className="w-7 h-7" />Chapter baru<span className="text-xs font-normal text-foreground/50">{nextChapter}</span>
            </button>
          )}
        </div>
      )}
      {!rows.length && !results && level === 'judul' && (
        <div className="rounded-2xl border border-dashed border-border p-6 text-center text-sm text-foreground/50">
          Belum ada judul. Klik <b>+ Judul</b> untuk menambah.
        </div>
      )}
      {level === 'kategori' && !results && !rows.length && (
        <div className="rounded-2xl border border-dashed border-border p-8 text-center text-sm text-foreground/50"><FolderOpen className="w-6 h-6 mx-auto mb-2" />Belum ada kategori. Klik <b>+ Kategori</b>.</div>
      )}
    </div>
  );
}

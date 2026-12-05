// A small File-Explorer-like view of <PanelFlow>\Panels: go into folders, make,
// rename and delete folders, search by name. The folder that is open is where
// cuts are saved (Potongan + Asli are made inside it automatically).
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ChevronRight, Folder, FolderPlus, Pencil, Trash2, ArrowUp, Search, ExternalLink, Scissors, X, Loader2 } from 'lucide-react';
import { desktop, type ExplorerFolder, type ExplorerListing } from '../services/desktop';

interface Props {
  dir: string | null;
  onDirChange: (dir: string) => void;
  /** bump to reload (e.g. after saving) */
  refreshKey?: number;
}

export function FolderExplorer({ dir, onDirChange, refreshKey }: Props) {
  const [list, setList] = useState<ExplorerListing | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<ExplorerFolder[] | null>(null);
  const [naming, setNaming] = useState<null | { mode: 'new' } | { mode: 'rename'; path: string }>(null);
  const [name, setName] = useState('');
  const [loading, setLoading] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);

  const load = async (d: string | null) => {
    setLoading(true);
    try {
      const l = await desktop!.explorerList(d);
      setList(l);
      setSelected(null);
      if (l.dir !== dir) onDirChange(l.dir);
    } catch (e: any) { toast.error(e?.message || String(e)); } finally { setLoading(false); }
  };
  useEffect(() => { load(dir); }, [dir, refreshKey]);

  useEffect(() => {
    const q = query.trim();
    if (!q) { setResults(null); return; }
    const t = setTimeout(() => { desktop!.explorerSearch(q).then(setResults).catch(() => setResults([])); }, 200);
    return () => clearTimeout(t);
  }, [query, refreshKey]);

  useEffect(() => { if (naming) setTimeout(() => nameRef.current?.select(), 0); }, [naming]);

  const go = (d: string) => { setQuery(''); onDirChange(d); };

  const submitName = async () => {
    if (!naming || !list) return;
    const n = name.trim();
    if (!n) { setNaming(null); return; }
    try {
      if (naming.mode === 'new') {
        await desktop!.explorerMkdir({ dir: list.dir, name: n });
        toast.success(`Folder "${n}" dibuat`);
      } else {
        const to = await desktop!.explorerRename({ dir: naming.path, name: n });
        if (naming.path === list.dir) { setNaming(null); onDirChange(to); return; }
      }
      setNaming(null);
      await load(list.dir);
    } catch (e: any) { toast.error(e?.message || String(e)); }
  };

  const remove = async (p: string) => {
    try {
      if (await desktop!.explorerTrash(p)) {
        toast.success('Folder dipindahkan ke Recycle Bin');
        if (list && p === list.dir) onDirChange(list.crumbs[list.crumbs.length - 2]?.path || list.root);
        else await load(list?.dir || null);
      }
    } catch (e: any) { toast.error(e?.message || String(e)); }
  };

  const sel = list?.folders.find((f) => f.path === selected) || null;
  const rows = results ?? list?.folders ?? [];
  const badge = (f: ExplorerFolder) => (
    <span className="text-[11px] text-foreground/45 whitespace-nowrap">
      {f.isChapter ? <span className="text-emerald-400/80">{f.panels} panel · {f.pages} halaman asli</span> : f.sub ? `${f.sub} folder` : 'kosong'}
    </span>
  );
  const btn = 'h-8 px-2.5 rounded-lg text-xs flex items-center gap-1.5 text-foreground/70 hover:bg-foreground/10 hover:text-foreground disabled:opacity-30 disabled:pointer-events-none';

  return (
    <div className="rounded-2xl border border-border/60 overflow-hidden bg-foreground/[0.02]">
      {/* address bar + search */}
      <div className="flex items-center gap-2 px-3 py-2 border-b border-border/60 bg-foreground/[0.03]">
        <button className={btn} title="Naik satu folder" disabled={!list || list.atRoot} onClick={() => list && go(list.crumbs[list.crumbs.length - 2].path)}><ArrowUp className="w-4 h-4" /></button>
        <div className="flex-1 min-w-0 flex items-center gap-0.5 h-9 px-2 rounded-lg bg-background border border-border/60 overflow-x-auto no-scrollbar">
          {list?.crumbs.map((c, i) => (
            <span key={c.path} className="flex items-center shrink-0">
              {i > 0 && <ChevronRight className="w-3.5 h-3.5 text-foreground/30" />}
              <button className={`px-1.5 py-0.5 rounded text-sm hover:bg-foreground/10 ${i === list.crumbs.length - 1 ? 'font-semibold' : 'text-foreground/60'}`} onClick={() => go(c.path)}>{c.name}</button>
            </span>
          ))}
          {loading && <Loader2 className="w-3.5 h-3.5 ml-2 animate-spin text-foreground/40" />}
        </div>
        <div className="relative w-56 shrink-0">
          <Search className="w-4 h-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-foreground/40" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Cari folder di Panels..." className="w-full h-9 pl-8 pr-7 rounded-lg bg-background border border-border/60 text-sm outline-none focus:border-blue-500" />
          {query && <button className="absolute right-2 top-1/2 -translate-y-1/2 text-foreground/40 hover:text-foreground" onClick={() => setQuery('')}><X className="w-3.5 h-3.5" /></button>}
        </div>
      </div>

      {/* toolbar */}
      <div className="flex items-center gap-1 px-3 py-1.5 border-b border-border/60">
        <button className={btn} onClick={() => { setName('Folder baru'); setNaming({ mode: 'new' }); }}><FolderPlus className="w-4 h-4" />Folder baru</button>
        <button className={btn} disabled={!sel && (!list || list.atRoot)} onClick={() => { const p = sel?.path || list!.dir; setName(sel?.name || list!.crumbs[list!.crumbs.length - 1].name); setNaming({ mode: 'rename', path: p }); }}><Pencil className="w-4 h-4" />Ganti nama</button>
        <button className={btn} disabled={!sel && (!list || list.atRoot)} onClick={() => remove(sel?.path || list!.dir)}><Trash2 className="w-4 h-4" />Hapus</button>
        <button className={btn + ' ml-auto'} disabled={!list} onClick={() => list && desktop!.explorerOpen(sel?.path || list.dir)}><ExternalLink className="w-4 h-4" />Buka di Windows</button>
      </div>

      {naming && (
        <div className="flex items-center gap-2 px-3 py-2 border-b border-border/60 bg-blue-500/5">
          <Folder className="w-4 h-4 text-amber-400" />
          <input ref={nameRef} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') submitName(); if (e.key === 'Escape') setNaming(null); }} className="flex-1 h-8 px-2 rounded-md bg-background border border-blue-500/60 text-sm outline-none" />
          <button className="h-8 px-3 rounded-md bg-blue-600 text-white text-xs" onClick={submitName}>{naming.mode === 'new' ? 'Buat' : 'Simpan'}</button>
          <button className={btn} onClick={() => setNaming(null)}>Batal</button>
        </div>
      )}

      {/* folder list */}
      <div className="max-h-72 overflow-auto">
        {results && <div className="px-4 pt-2 text-[11px] text-foreground/45">{results.length ? `Hasil pencarian "${query}"` : `Tidak ada folder bernama "${query}"`}</div>}
        {rows.map((f) => (
          <div
            key={f.path}
            onClick={() => setSelected(f.path)}
            onDoubleClick={() => go(f.path)}
            className={`group flex items-center gap-3 px-4 py-2 cursor-default select-none border-b border-border/30 last:border-0 ${selected === f.path ? 'bg-blue-500/15' : 'hover:bg-foreground/5'}`}
          >
            <Folder className={`w-5 h-5 shrink-0 ${f.isChapter ? 'text-emerald-400' : 'text-amber-400'}`} fill="currentColor" fillOpacity={0.25} />
            <div className="min-w-0 flex-1">
              <div className="text-sm truncate">{f.name}</div>
              {f.rel && <div className="text-[11px] text-foreground/40 truncate">{f.rel}</div>}
            </div>
            {badge(f)}
            <button className="opacity-0 group-hover:opacity-100 text-xs text-blue-400 hover:underline" onClick={(e) => { e.stopPropagation(); go(f.path); }}>Buka</button>
          </div>
        ))}
        {!results && list && !list.folders.length && (
          <div className="px-4 py-6 text-center text-xs text-foreground/45">
            {list.here.isChapter ? `Folder chapter: ${list.here.panels} panel, ${list.here.pages} halaman asli.` : 'Folder kosong. Klik "Folder baru" untuk membuat folder.'}
          </div>
        )}
      </div>

      {/* destination */}
      {list && (
        <div className={`flex items-center gap-2 px-4 py-2.5 border-t border-border/60 text-xs ${list.atRoot ? 'text-amber-400' : 'text-foreground/70'}`}>
          <Scissors className="w-3.5 h-3.5 shrink-0" />
          {list.atRoot
            ? <span>Masuk dulu ke folder chapter (misalnya Manhwa › Judul › Chapter 1) untuk menyimpan potongan.</span>
            : <span className="min-w-0">Potongan disimpan ke folder yang sedang dibuka: <b className="font-mono break-all">{list.crumbs.map((c) => c.name).join(' › ')}</b>
                {list.here.isChapter && <span className="text-foreground/45"> (sudah ada {list.here.panels} panel)</span>}</span>}
        </div>
      )}
    </div>
  );
}

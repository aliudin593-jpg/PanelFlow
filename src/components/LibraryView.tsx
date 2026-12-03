// Library: Kategori tiles -> Judul cards -> Chapter cards, all straight from the
// folders in <PanelFlow>\Panels. Like the first PanelFlow library, but on disk.
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ChevronLeft, Plus, Trash2, Pencil, ExternalLink, ImageIcon, Search, X, Loader2, FolderOpen } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { desktop, type ExplorerFolder, type ExplorerListing } from '../services/desktop';

export type LibraryLevel = 'kategori' | 'judul' | 'chapter';

interface Props {
  dir: string | null;
  onDirChange: (dir: string) => void;
  refreshKey?: number;
  /** chapter folder picked (in the chapter list) */
  selectedChapter: string | null;
  onSelectChapter: (dir: string | null) => void;
  onListing?: (l: ExplorerListing) => void;
}

function Thumb({ dir, tall }: { dir: string; tall?: boolean }) {
  const [url, setUrl] = useState<string | null | undefined>(undefined);
  useEffect(() => { let live = true; desktop!.libraryThumb(dir).then((u) => { if (live) setUrl(u); }).catch(() => setUrl(null)); return () => { live = false; }; }, [dir]);
  return (
    <div className={`relative bg-foreground/5 ${tall ? 'aspect-[3/4]' : 'aspect-video'}`}>
      {url ? <img src={url} className="absolute inset-0 w-full h-full object-cover object-top" /> : (
        <div className="absolute inset-0 flex items-center justify-center text-foreground/15">{url === undefined ? <Loader2 className="w-6 h-6 animate-spin" /> : <ImageIcon className="w-10 h-10" />}</div>
      )}
    </div>
  );
}

export function LibraryView({ dir, onDirChange, refreshKey, selectedChapter, onSelectChapter, onListing }: Props) {
  const [list, setList] = useState<ExplorerListing | null>(null);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<ExplorerFolder[] | null>(null);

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

  const tools = (f: ExplorerFolder) => (
    <div className="absolute top-2 right-2 z-10 flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity" onClick={(e) => e.stopPropagation()}>
      <button title="Ganti nama" className="w-7 h-7 rounded-lg bg-black/70 text-white flex items-center justify-center hover:bg-blue-600" onClick={() => { setRenaming(f.path); setName(f.name); }}><Pencil className="w-3.5 h-3.5" /></button>
      <button title="Buka di Windows" className="w-7 h-7 rounded-lg bg-black/70 text-white flex items-center justify-center hover:bg-blue-600" onClick={() => desktop!.explorerOpen(f.path)}><ExternalLink className="w-3.5 h-3.5" /></button>
      <button title="Hapus (ke Recycle Bin)" className="w-7 h-7 rounded-lg bg-black/70 text-white flex items-center justify-center hover:bg-red-600" onClick={() => remove(f.path)}><Trash2 className="w-3.5 h-3.5" /></button>
    </div>
  );
  const nameBox = (f: ExplorerFolder) => renaming === f.path
    ? <input autoFocus value={name} onClick={(e) => e.stopPropagation()} onChange={(e) => setName(e.target.value)} onBlur={() => rename(f.path)} onKeyDown={(e) => { if (e.key === 'Enter') rename(f.path); if (e.key === 'Escape') setRenaming(null); }} className="w-full h-7 px-2 rounded bg-background border border-blue-500 text-sm text-foreground" />
    : <div className="font-black truncate uppercase tracking-tight text-sm">{f.name}</div>;

  const rows = results ?? list?.folders ?? [];

  return (
    <div className="space-y-5">
      {/* header: back + path + search + add */}
      <div className="flex items-center gap-3">
        {list && !list.atRoot && (
          <Button variant="ghost" size="icon" className="rounded-full shrink-0" onClick={() => { onSelectChapter(null); onDirChange(list.crumbs[list.crumbs.length - 2].path); }}><ChevronLeft className="w-6 h-6" /></Button>
        )}
        <div className="min-w-0 flex-1">
          <div className="text-[11px] text-foreground/40 truncate">{list?.crumbs.map((c, i) => <button key={c.path} className="hover:text-foreground" onClick={() => { onSelectChapter(null); onDirChange(c.path); }}>{i ? ' › ' : ''}{c.name}</button>)}</div>
          <h2 className="text-2xl font-black uppercase tracking-tight truncate">{list?.atRoot ? 'Library' : list?.crumbs[list.crumbs.length - 1].name}</h2>
        </div>
        <div className="relative w-52 shrink-0">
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

      {results && <div className="text-xs text-foreground/50">{results.length ? `Hasil pencarian "${query}"` : `Tidak ada yang cocok dengan "${query}"`}</div>}

      {/* kategori tiles */}
      {level === 'kategori' && !results && (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
          {rows.map((f) => (
            <div key={f.path} onClick={() => open(f)} className="group relative h-24 rounded-3xl border-2 border-border bg-foreground/[0.03] hover:border-blue-500/50 hover:bg-blue-500/5 cursor-pointer flex flex-col items-center justify-center gap-1 transition-all">
              {tools(f)}
              <div className="px-4 w-full text-center text-lg">{nameBox(f)}</div>
              <span className="text-[10px] font-bold text-foreground/40">{f.sub} JUDUL</span>
            </div>
          ))}
        </div>
      )}

      {/* judul / chapter cards (and search results) */}
      {(level !== 'kategori' || results) && (
        <div className={`grid gap-4 ${level === 'chapter' && !results ? 'grid-cols-2 md:grid-cols-3 lg:grid-cols-4' : 'grid-cols-3 md:grid-cols-4 lg:grid-cols-5'}`}>
          {rows.map((f) => {
            const sel = selectedChapter === f.path;
            const asChapter = level === 'chapter' || f.isChapter;
            return (
              <div key={f.path} onClick={() => open(f)} className={`group relative rounded-2xl overflow-hidden border-2 cursor-pointer transition-all ${sel ? 'border-blue-500 ring-2 ring-blue-500/40' : 'border-border hover:border-blue-500/40'}`}>
                {tools(f)}
                <Thumb dir={f.path} tall={!asChapter} />
                <div className="p-3 space-y-0.5 bg-background">
                  {nameBox(f)}
                  <div className="text-[10px] font-bold text-foreground/40 uppercase tracking-widest truncate">
                    {f.rel ? f.rel.split(/[\\/]/).slice(0, -1).join(' › ') || 'Kategori' : asChapter ? `${f.panels} panel · ${f.pages} halaman asli` : `${f.sub} chapter`}
                  </div>
                </div>
              </div>
            );
          })}
          {!rows.length && !results && (
            <div className="col-span-full rounded-2xl border border-dashed border-border p-8 text-center text-sm text-foreground/50">
              {level === 'judul' ? <>Belum ada judul. Klik <b>+ Judul</b> untuk menambah.</> : <>Belum ada chapter. Masukkan halaman di bawah: folder chapter dibuat otomatis.</>}
            </div>
          )}
        </div>
      )}
      {level === 'kategori' && !results && !rows.length && (
        <div className="rounded-2xl border border-dashed border-border p-8 text-center text-sm text-foreground/50"><FolderOpen className="w-6 h-6 mx-auto mb-2" />Belum ada kategori. Klik <b>+ Kategori</b>.</div>
      )}
    </div>
  );
}

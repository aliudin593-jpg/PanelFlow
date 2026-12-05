// "Pindahkan": move titles to another Kategori, or chapters to another title.
// Teks, Audio and the voice per title move along (electron explorer:move).
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { FolderInput, Loader2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { desktop } from '../services/desktop';

const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
const sepOf = (p: string) => (p.includes('\\') ? '\\' : '/');

interface Props {
  /** folders to move: all titles (Panels\K\J) or all chapters (Panels\K\J\C) */
  dirs: string[];
  onClose: () => void;
  onMoved: (newDirOfFirst: string | null) => void;
}

export function MoveDialog({ dirs, onClose, onMoved }: Props) {
  const [tree, setTree] = useState<Record<string, Record<string, string[]>> | null>(null);
  const [panelsRoot, setPanelsRoot] = useState('');
  const [kat, setKat] = useState('');
  const [judul, setJudul] = useState('');
  const [newKat, setNewKat] = useState('');
  const [newJudul, setNewJudul] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => { desktop!.cutterInfo().then((i) => { setTree(i.tree); setPanelsRoot(i.panelsRoot); }).catch(() => setTree({})); }, []);

  // what is being moved, from its path relative to Panels
  const info = useMemo(() => {
    if (!panelsRoot || !dirs.length) return null;
    const rel = (p: string) => p.slice(panelsRoot.length).split(/[\\/]+/).filter(Boolean);
    const rels = dirs.map(rel);
    const depth = rels[0].length;
    return { depth, rels, names: rels.map((r) => r[r.length - 1]), from: rels[0].slice(0, -1) };
  }, [dirs, panelsRoot]);
  const isChapter = info?.depth === 3;
  useEffect(() => { if (info && !kat) { setKat(info.from[0] || ''); if (isChapter) setJudul(''); } }, [info]);

  if (!info) return null;
  if (info.depth < 2 || info.depth > 3) return null;

  const cats = Object.keys(tree || {}).sort(natural);
  const titles = kat && tree?.[kat] ? Object.keys(tree[kat]).sort(natural) : [];
  const targetKat = (newKat.trim() || kat).trim();
  const targetJudul = (newJudul.trim() || judul).trim();
  const same = isChapter
    ? targetKat === info.from[0] && targetJudul === info.from[1]
    : targetKat === info.from[0];
  const ready = !!targetKat && (!isChapter || !!targetJudul) && !same;

  const go = async () => {
    if (!ready) return;
    setBusy(true);
    try {
      const sep = sepOf(panelsRoot);
      const to = [panelsRoot, targetKat, ...(isChapter ? [targetJudul] : [])].join(sep);
      const r = await desktop!.explorerMove({ dirs, to });
      if (r.moved.length) toast.success(`${r.moved.length} ${isChapter ? 'chapter' : 'judul'} dipindah ke ${isChapter ? `${targetKat} / ${targetJudul}` : targetKat}`);
      if (r.skipped.length) toast.error(`Tidak dipindah: ${r.skipped.slice(0, 3).join('; ')}${r.skipped.length > 3 ? ` (+${r.skipped.length - 3})` : ''}`);
      onMoved(r.moved[0]?.to ?? null);
      onClose();
    } catch (e: any) {
      toast.error(e?.message || String(e));
    } finally { setBusy(false); }
  };

  const chip = (on: boolean) => `px-3 py-1.5 rounded-lg text-sm border transition-all ${on ? 'bg-blue-600 border-blue-500 text-white' : 'border-border hover:border-blue-500/60'}`;
  const input = 'h-9 w-full rounded-lg bg-foreground/5 border border-border px-3 text-sm outline-none focus:border-blue-500';
  return (
    <div className="fixed inset-0 z-[60] bg-black/60 flex items-center justify-center p-4" onMouseDown={onClose}>
      <div className="w-full max-w-lg rounded-2xl border border-border bg-background p-5 space-y-4 shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2">
          <FolderInput className="w-5 h-5 text-blue-400" />
          <div className="font-bold">Pindahkan {info.names.length > 1 ? `${info.names.length} ${isChapter ? 'chapter' : 'judul'}` : `"${info.names[0]}"`}</div>
          <button className="ml-auto text-foreground/50 hover:text-foreground" onClick={onClose}><X className="w-4 h-4" /></button>
        </div>
        <div className="text-xs text-foreground/55">Dari {info.from.join(' / ')}. Teks, Audio{isChapter ? '' : ', dan suara narasi'} ikut dipindah. Tidak ada yang ditimpa.</div>

        <div className="space-y-2">
          <div className="text-xs font-semibold text-foreground/60">Ke kategori</div>
          <div className="flex flex-wrap gap-2">
            {cats.map((k) => <button key={k} className={chip(!newKat && kat === k)} onClick={() => { setKat(k); setNewKat(''); setJudul(''); }}>{k}</button>)}
          </div>
          <input className={input} placeholder="atau kategori baru..." value={newKat} onChange={(e) => { setNewKat(e.target.value); setJudul(''); }} />
        </div>

        {isChapter && (
          <div className="space-y-2">
            <div className="text-xs font-semibold text-foreground/60">Ke judul</div>
            {!newKat && titles.length > 0 && (
              <div className="max-h-48 overflow-auto rounded-lg border border-border divide-y divide-border/50">
                {titles.map((j) => (
                  <button key={j} onClick={() => { setJudul(j); setNewJudul(''); }} className={`w-full text-left px-3 py-2 text-sm ${!newJudul && judul === j ? 'bg-blue-600 text-white' : 'hover:bg-foreground/5'}`}>
                    {j}{kat === info.from[0] && j === info.from[1] ? <span className="text-xs opacity-60"> (sekarang)</span> : null}
                  </button>
                ))}
              </div>
            )}
            <input className={input} placeholder="atau judul baru..." value={newJudul} onChange={(e) => setNewJudul(e.target.value)} />
          </div>
        )}

        <div className="flex items-center gap-2 pt-1">
          <span className="text-xs text-foreground/50 truncate">{ready ? `Tujuan: ${targetKat}${isChapter ? ` / ${targetJudul}` : ''}` : same ? 'Sudah di sini' : 'Pilih tujuan'}</span>
          <div className="ml-auto flex gap-2">
            <Button variant="ghost" onClick={onClose}>Batal</Button>
            <Button onClick={go} disabled={!ready || busy} className="bg-blue-600 hover:bg-blue-700 text-white">{busy ? <Loader2 className="w-4 h-4 mr-1.5 animate-spin" /> : <FolderInput className="w-4 h-4 mr-1.5" />}Pindahkan</Button>
          </div>
        </div>
      </div>
    </div>
  );
}

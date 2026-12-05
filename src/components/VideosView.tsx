// "Video jadi": every finished video in <PanelFlow>\Video, newest first.
import { useEffect, useState } from 'react';
import { Film, Play, FolderOpen, Trash2, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { desktop } from '../services/desktop';

type V = { name: string; path: string; folder?: string; size: number; mtime: number };
const mb = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);
const when = (t: number) => new Date(t).toLocaleString('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function VideosView() {
  const [list, setList] = useState<V[] | null>(null);
  const load = () => desktop!.videosList().then(setList).catch(() => setList([]));
  useEffect(() => { load(); return desktop!.onAgentEvent((ev) => { if (ev.type === 'end') load(); }); }, []);
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <div className="font-bold flex items-center gap-2"><Film className="w-4 h-4 text-blue-400" />Video jadi</div>
        <span className="text-xs text-foreground/45">{list ? `${list.length} video` : ''}</span>
        <Button size="sm" variant="ghost" className="ml-auto" onClick={load}><RefreshCw className="w-3.5 h-3.5 mr-1" />Muat ulang</Button>
      </div>
      {list && !list.length && (
        <div className="rounded-2xl border border-dashed border-border p-8 text-center text-sm text-foreground/50">
          Belum ada video. Pilih chapter di Library lalu klik <b>Buat video</b>.
        </div>
      )}
      {!!list?.length && (
        <div className="rounded-2xl border border-border/60 overflow-hidden">
          {list.map((v) => (
            <div key={v.path} className="group flex items-center gap-3 px-4 py-2.5 border-b border-border/30 last:border-0 hover:bg-foreground/5">
              <button onClick={() => desktop!.videoPlay(v.path)} title="Putar" className="h-10 w-10 shrink-0 rounded-lg bg-blue-600/20 text-blue-300 hover:bg-blue-600 hover:text-white flex items-center justify-center"><Play className="w-4 h-4" /></button>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-semibold truncate">{v.name.replace(/\.[^.]+$/, '')}</div>
                <div className="text-[11px] text-foreground/45 truncate">{v.folder ? `${v.folder.replace(/[\\/]+/g, ' › ')} · ` : ''}{when(v.mtime)} · {mb(v.size)}</div>
              </div>
              <Button size="sm" variant="ghost" onClick={() => desktop!.videoReveal(v.path)}><FolderOpen className="w-3.5 h-3.5 mr-1" />Lihat di folder</Button>
              <Button size="sm" variant="ghost" className="text-red-300 opacity-0 group-hover:opacity-100" onClick={async () => { if (await desktop!.videoTrash(v.path)) load(); }}><Trash2 className="w-3.5 h-3.5" /></Button>
            </div>
          ))}
        </div>
      )}
      <div className="text-xs text-foreground/45">Untuk membuat ulang: pilih chapter-nya di Library lalu klik <b>Buat video</b>. Naskah yang sudah ada dipakai lagi dan bisa diedit dulu.</div>
    </div>
  );
}

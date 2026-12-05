// Header button + panel for the Suwayomi auto-import: chapters downloaded in
// Suwayomi are copied to Panels\<Kategori>\<Judul>\<Chapter>\Asli by the app.
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Download, FolderOpen, Loader2, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { desktop, type SuwayomiStatus } from '../services/desktop';

const KATEGORI = ['Manhwa', 'Manga', 'Manhua', 'Webtoon'];

export function SuwayomiImport({ onImported }: { onImported: () => void }) {
  const [open, setOpen] = useState(false);
  const [st, setSt] = useState<SuwayomiStatus | null>(null);
  const [running, setRunning] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const load = () => desktop?.suwayomiGet().then(setSt).catch(() => {});

  useEffect(() => { load(); }, []);
  useEffect(() => {
    if (!desktop) return;
    let batch = 0;
    return desktop.onSuwayomiImported((ev) => {
      batch += ev.imported.length;
      onImported();
      if (ev.done) {
        const first = ev.imported[0];
        toast.success(batch === 1 && first ? `Dari Suwayomi: ${first.judul} / ${first.chapter} (${first.pages} halaman)` : `${batch} chapter baru dari Suwayomi masuk ke Library`);
        batch = 0;
        load();
      }
    });
  }, []);
  useEffect(() => {
    if (!open) return;
    load();
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [open]);
  if (!desktop) return null;

  const set = async (patch: { enabled?: boolean; kategori?: string }) => { await desktop!.suwayomiSet(patch); load(); };
  const runNow = async () => {
    setRunning(true);
    try {
      const r = await desktop!.suwayomiRun();
      if (r && !r.imported.length) toast.info(r.waiting ? `Tidak ada chapter baru (${r.waiting} masih diunduh)` : 'Tidak ada chapter baru');
      if (r?.errors.length) toast.error(`${r.errors.length} chapter gagal diimpor: ${r.errors[0]}`);
    } finally { setRunning(false); load(); }
  };
  const skip = async () => { const n = await desktop!.suwayomiSkipExisting(); toast.success(`${n} chapter lama dilewati. Hanya unduhan baru yang masuk.`); load(); };

  const on = !!st?.enabled && !!st?.exists;
  return (
    <div className="relative" ref={box}>
      <Button size="sm" variant={open ? 'secondary' : 'ghost'} onClick={() => setOpen((v) => !v)} title="Impor otomatis dari Suwayomi">
        <Download className="w-4 h-4 mr-1" />Suwayomi
        <span className={`ml-1.5 w-2 h-2 rounded-full ${on ? 'bg-emerald-500' : 'bg-foreground/25'}`} />
      </Button>
      {open && st && (
        <div className="absolute right-0 top-full mt-2 z-50 w-[380px] rounded-2xl border border-border bg-background shadow-2xl p-4 space-y-3 text-sm text-foreground">
          <div className="font-bold">Impor otomatis dari Suwayomi</div>
          <p className="text-xs text-foreground/55">Chapter yang selesai diunduh di Suwayomi disalin ke <b>Panels\&lt;Kategori&gt;\&lt;Judul&gt;\&lt;Chapter&gt;\Asli</b>, jadi langsung muncul di Library dan siap dipotong. File Suwayomi tidak diubah. Dicek tiap 30 detik selama aplikasi terbuka.</p>

          <label className="flex items-center gap-2 cursor-pointer">
            <input type="checkbox" checked={st.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
            <span>Aktif</span>
          </label>

          <div className="space-y-1">
            <div className="text-xs text-foreground/55">Folder unduhan Suwayomi</div>
            <div className="flex items-center gap-2">
              <div className={`flex-1 truncate rounded-lg bg-foreground/5 px-2 py-1.5 text-xs ${st.exists ? '' : 'text-amber-500'}`} title={st.dir || ''}>{st.dir || 'Belum ketemu, pilih foldernya'}</div>
              <Button size="sm" variant="outline" onClick={async () => { if (await desktop!.suwayomiChooseDir()) load(); }}><FolderOpen className="w-4 h-4" /></Button>
            </div>
            <div className="text-[11px] text-foreground/45">
              {st.from === 'pilihan' ? <>Folder pilihanmu. <button className="underline hover:text-foreground" onClick={async () => { await desktop!.suwayomiAutoDir(); load(); }}>Ikuti pengaturan Suwayomi</button></>
                : st.from === 'server.conf' ? 'Otomatis dari pengaturan Suwayomi (Settings > Downloads). Kalau lokasinya kamu pindah di Suwayomi, ikut pindah.'
                : 'Ditebak otomatis.'}
            </div>
            {st.dir && !st.exists && <div className="text-xs text-amber-500">Folder ini tidak ada. Lihat Suwayomi &gt; Settings &gt; Downloads.</div>}
          </div>

          <div className="flex items-center gap-2">
            <span className="text-xs text-foreground/55">Kategori untuk judul baru</span>
            <select value={st.kategori} onChange={(e) => set({ kategori: e.target.value })} className="ml-auto h-8 rounded-lg bg-foreground/5 border border-border px-2 text-xs [color-scheme:dark]">
              {[...new Set([...KATEGORI, st.kategori])].map((k) => <option key={k}>{k}</option>)}
            </select>
          </div>
          <p className="text-[11px] text-foreground/45">Judul yang sudah ada di Library tetap masuk ke foldernya sendiri, juga kalau sudah kamu pindah ke kategori lain atau ganti nama. Kalau ComicInfo dari Suwayomi menyebut manga/manhwa/manhua, itu yang dipakai.</p>

          <div className="flex items-center gap-2 pt-1">
            <Button size="sm" onClick={runNow} disabled={running || st.busy || !st.exists}>
              {running || st.busy ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <RefreshCw className="w-4 h-4 mr-1" />}Impor sekarang
            </Button>
            <span className="text-xs text-foreground/55">{st.pending ? `${st.pending} chapter belum diimpor` : 'Semua sudah masuk'}</span>
          </div>
          {st.pending > 0 && (
            <button onClick={skip} className="text-xs text-foreground/50 underline hover:text-foreground">Lewati yang sudah terunduh, ambil unduhan baru saja</button>
          )}
          {st.last && st.last.imported.length > 0 && (
            <div className="text-xs text-foreground/50">Terakhir: {st.last.imported.length} chapter, mis. {st.last.imported[st.last.imported.length - 1].judul} / {st.last.imported[st.last.imported.length - 1].chapter}</div>
          )}
        </div>
      )}
    </div>
  );
}

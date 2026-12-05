// "Suara narasi" dropdown for one title. The choice is saved in tools\suara-judul.json
// and used by "buat video" for every chapter of that title.
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Mic, RefreshCw, Loader2 } from 'lucide-react';
import { desktop } from '../services/desktop';

export function VoicePicker({ titleDir }: { titleDir: string }) {
  const [data, setData] = useState<Awaited<ReturnType<NonNullable<typeof desktop>['voicesGet']>> | null>(null);
  const [loading, setLoading] = useState(false);

  const load = async (start = false) => {
    setLoading(true);
    try { setData(await desktop!.voicesGet({ titleDir, start })); }
    catch (e: any) { toast.error(e?.message || String(e)); }
    finally { setLoading(false); }
  };
  useEffect(() => { load(false); }, [titleDir]);

  const value = data?.current || data?.fallback || '';
  const options = [...(data?.voices || [])];
  if (value && !options.some((v) => v.id === value)) options.unshift({ id: value, name: value });

  const pick = async (id: string) => {
    await desktop!.voicesSet({ titleDir, voice: id || null });
    setData((d) => (d ? { ...d, current: id || null } : d));
    const name = options.find((v) => v.id === id)?.name || id;
    toast.success(`Suara untuk judul ini: ${name}`);
  };

  return (
    <div className="flex items-center gap-2 text-sm">
      <Mic className="w-4 h-4 text-foreground/50" />
      <span className="text-foreground/60">Suara narasi:</span>
      <select
        value={value}
        onChange={(e) => pick(e.target.value)}
        className="h-9 min-w-48 max-w-72 px-2 rounded-lg bg-background border border-border text-sm outline-none focus:border-blue-500 [color-scheme:dark] [&_option]:bg-[#0b0f1a]"
        title="Dipakai untuk semua video judul ini. Yang terpilih = suara terakhir untuk judul ini."
      >
        {!options.length && <option value="">(belum ada daftar suara)</option>}
        {options.map((v) => <option key={v.id} value={v.id}>{v.name}{v.id === data?.fallback && !data?.current ? ' (bawaan)' : ''}</option>)}
      </select>
      <button
        className="h-9 w-9 rounded-lg border border-border flex items-center justify-center text-foreground/60 hover:text-foreground hover:border-blue-500"
        title={data?.online ? 'Muat ulang daftar suara' : 'Buka VoiceStudio dan muat daftar suara'}
        onClick={() => load(true)}
        disabled={loading}
      >
        {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
      </button>
      {data && !data.online && <span className="text-[11px] text-foreground/40">VoiceStudio belum terbuka: daftar dari terakhir kali</span>}
    </div>
  );
}

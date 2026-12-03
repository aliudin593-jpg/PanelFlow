// "Buat video" from the app: Claude Code on this laptop writes the missing narration
// (from the original pages), keeps the title codex, makes the voice and renders the video.
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Film, Loader2, X, Square, CheckCircle2, AlertTriangle, ChevronDown, ChevronUp } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { desktop } from '../services/desktop';

type Ev = { type: string; text?: string; ok?: boolean; code?: number };

export function VideoJob({ request, onClose, videoDir }: { request: string[] | null; onClose: () => void; videoDir: string | null }) {
  const [phase, setPhase] = useState<'ask' | 'running' | 'done'>('ask');
  const [merge, setMerge] = useState(true);
  const [outName, setOutName] = useState('');
  const [claude, setClaude] = useState<string | null | undefined>(undefined);
  const [events, setEvents] = useState<Ev[]>([]);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [open, setOpen] = useState(true);
  const logRef = useRef<HTMLDivElement>(null);

  useEffect(() => { desktop!.agentStatus().then((s) => { setClaude(s.claude); if (s.running) setPhase('running'); }).catch(() => setClaude(null)); }, []);
  useEffect(() => desktop!.onAgentEvent((ev) => {
    if (ev.type === 'start') { setPhase('running'); setEvents([]); setResult(null); return; }
    if (ev.type === 'result') setResult({ ok: !!ev.ok, text: ev.text || '' });
    if (ev.type === 'end') { setPhase('done'); setResult((r) => r || { ok: ev.code === 0, text: ev.code === 0 ? 'Selesai.' : `Berhenti (kode ${ev.code}).` }); }
    setEvents((cur) => [...cur.slice(-300), ev]);
  }), []);
  useEffect(() => { logRef.current?.scrollTo({ top: logRef.current.scrollHeight }); }, [events]);
  useEffect(() => { if (request) { setPhase((p) => (p === 'running' ? p : 'ask')); setMerge(request.length > 1); } }, [request]);

  if (!request && phase !== 'running' && phase !== 'done') return null;
  const names = (request || []).map((d) => d.split(/[\\/]/).slice(-2).join(' › '));

  const start = async () => {
    try {
      await desktop!.agentRun({ chapters: request!, merge, outName: outName.trim() || undefined });
    } catch (e: any) { toast.error(e?.message || String(e)); }
  };

  if (phase === 'ask' && request) {
    return (
      <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-6" onClick={onClose}>
        <div className="w-full max-w-lg rounded-2xl border border-border bg-background p-6 space-y-4" onClick={(e) => e.stopPropagation()}>
          <div className="flex items-center gap-2 text-lg font-black"><Film className="w-5 h-5 text-blue-400" />Buat video</div>
          <div className="text-sm text-foreground/70 max-h-40 overflow-auto rounded-lg bg-foreground/5 p-3 space-y-0.5">
            {names.map((n, i) => <div key={i}>{i + 1}. {n}</div>)}
          </div>
          {request.length > 1 && (
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={merge} onChange={(e) => setMerge(e.target.checked)} />Gabungkan jadi satu video</label>
          )}
          <label className="block text-sm space-y-1"><span className="text-foreground/60">Nama file video (boleh kosong)</span>
            <input value={outName} onChange={(e) => setOutName(e.target.value)} placeholder="otomatis dari judul dan chapter" className="w-full h-10 px-3 rounded-lg bg-foreground/5 border border-border outline-none focus:border-blue-500" />
          </label>
          <div className="text-xs text-foreground/55 leading-relaxed">
            Claude di laptop ini membaca halaman asli, menulis naskah yang belum ada, memperbarui ingatan cerita judulnya,
            membuat suara (suara judul ini) dan merender video ke folder <b>Video</b>. Memakai akun Claude kamu (tanpa API key),
            jadi memakai kuota langganan. Bisa ditinggal; laptop berbunyi 3x saat selesai.
          </div>
          {claude === null && <div className="text-xs text-amber-400 flex gap-2"><AlertTriangle className="w-4 h-4 shrink-0" />Claude Code belum ditemukan di laptop ini. Pasang dan login Claude Code dulu, atau minta lewat chat.</div>}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>Batal</Button>
            <Button className="bg-blue-600 hover:bg-blue-700 text-white" disabled={!claude} onClick={start}><Film className="w-4 h-4 mr-1.5" />Mulai</Button>
          </div>
        </div>
      </div>
    );
  }

  // running / done: a panel at the bottom right, can be collapsed
  return (
    <div className="fixed bottom-4 right-4 z-40 w-[460px] max-w-[calc(100vw-2rem)] rounded-2xl border border-border bg-background shadow-2xl">
      <div className="flex items-center gap-2 px-4 py-3 border-b border-border/60">
        {phase === 'running' ? <Loader2 className="w-4 h-4 animate-spin text-blue-400" /> : result?.ok ? <CheckCircle2 className="w-4 h-4 text-emerald-400" /> : <AlertTriangle className="w-4 h-4 text-amber-400" />}
        <b className="text-sm">{phase === 'running' ? 'Membuat video...' : result?.ok ? 'Video selesai' : 'Pekerjaan berhenti'}</b>
        <div className="ml-auto flex gap-1">
          <button className="h-7 w-7 rounded-md hover:bg-foreground/10 flex items-center justify-center" onClick={() => setOpen((o) => !o)}>{open ? <ChevronDown className="w-4 h-4" /> : <ChevronUp className="w-4 h-4" />}</button>
          {phase === 'running'
            ? <button title="Hentikan" className="h-7 w-7 rounded-md hover:bg-red-500/20 text-red-400 flex items-center justify-center" onClick={() => desktop!.agentStop()}><Square className="w-3.5 h-3.5" /></button>
            : <button title="Tutup" className="h-7 w-7 rounded-md hover:bg-foreground/10 flex items-center justify-center" onClick={() => { setPhase('ask'); setEvents([]); onClose(); }}><X className="w-4 h-4" /></button>}
        </div>
      </div>
      {open && (
        <div ref={logRef} className="max-h-72 overflow-auto px-4 py-2 text-xs space-y-1 font-mono">
          {events.filter((e) => e.type !== 'end' && e.type !== 'result').map((e, i) => (
            <div key={i} className={e.type === 'tool' ? 'text-foreground/45' : e.type === 'error' ? 'text-red-400' : 'text-foreground/80 whitespace-pre-wrap font-sans'}>{e.type === 'tool' ? '› ' : ''}{e.text}</div>
          ))}
          {result && <div className={`whitespace-pre-wrap font-sans text-sm pt-2 ${result.ok ? 'text-emerald-300' : 'text-amber-300'}`}>{result.text}</div>}
        </div>
      )}
      {phase === 'done' && (
        <div className="px-4 pb-3">{videoDir && <Button size="sm" variant="outline" onClick={() => desktop!.openDir(videoDir)}>Buka folder Video</Button>}</div>
      )}
    </div>
  );
}

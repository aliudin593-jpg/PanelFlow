// "Buat video" from the app: Claude Code on this laptop writes the missing narration
// (from the original pages), keeps the title codex, makes the voice and renders the video.
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Film, Loader2, X, Square, CheckCircle2, AlertTriangle, ChevronDown, ChevronUp, FileText } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { desktop } from '../services/desktop';

type Ev = { type: string; text?: string; ok?: boolean; code?: number; kind?: string };
type Script = { dir: string; label: string; items: { name: string; thumb: string | null; text: string }[] };
const LS_REVIEW = 'pf-review-script';

export function VideoJob({ request, onClose, videoDir }: { request: string[] | null; onClose: () => void; videoDir: string | null }) {
  const [phase, setPhase] = useState<'ask' | 'running' | 'done' | 'review'>('ask');
  const [review, setReview] = useState(() => localStorage.getItem(LS_REVIEW) !== '0');
  const [missing, setMissing] = useState<number | null>(null);
  const [scripts, setScripts] = useState<Script[]>([]);
  const [tab, setTab] = useState(0);
  const [zoom, setZoom] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [edits, setEdits] = useState<Record<string, Record<string, string>>>({});
  const kindRef = useRef<string>('full');
  const jobRef = useRef<{ chapters: string[]; merge: boolean; outName?: string } | null>(null);
  const [merge, setMerge] = useState(true);
  const [outName, setOutName] = useState('');
  const [claude, setClaude] = useState<string | null | undefined>(undefined);
  const [vsOnline, setVsOnline] = useState<boolean | null>(null);
  const [events, setEvents] = useState<Ev[]>([]);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [open, setOpen] = useState(true);
  const logRef = useRef<HTMLDivElement>(null);
  // queue: "Buat video" while a job runs adds it here; it starts by itself when the current one ends
  type QJob = { chapters: string[]; merge: boolean; outName?: string; needClaude: boolean };
  const [queue, setQueue] = useState<QJob[]>([]);
  const queueRef = useRef<QJob[]>([]);
  const setQ = (q: QJob[]) => { queueRef.current = q; setQueue(q); };
  const claudeRef = useRef<string | null | undefined>(undefined);
  useEffect(() => { claudeRef.current = claude; }, [claude]);
  const [askQueue, setAskQueue] = useState(false);
  const runQueued = async (j: QJob) => {
    jobRef.current = j;
    try { if (j.needClaude && claudeRef.current) await desktop!.agentRun({ chapters: j.chapters, merge: j.merge, outName: j.outName }); else await desktop!.renderRun(j); }
    catch (e: any) { toast.error(e?.message || String(e)); }
  };

  useEffect(() => { desktop!.agentStatus().then((s) => { setClaude(s.claude); if (s.running) setPhase('running'); }).catch(() => setClaude(null)); }, []);
  useEffect(() => desktop!.onAgentEvent((ev) => {
    if (ev.type === 'start') { kindRef.current = ev.kind || 'full'; setPhase('running'); setEvents([]); setResult(null); return; }
    if (ev.type === 'result') setResult({ ok: !!ev.ok, text: ev.text || '' });
    if (ev.type === 'end') {
      if (kindRef.current === 'script' && ev.code === 0 && jobRef.current) { openReview(jobRef.current.chapters); return; }
      setPhase('done'); setResult((r) => r || { ok: ev.code === 0, text: ev.code === 0 ? 'Selesai.' : `Berhenti (kode ${ev.code}).` });
      const [next, ...rest] = queueRef.current;
      if (next) { setQ(rest); setTimeout(() => runQueued(next), 1500); }
      else desktop!.beep3?.(); // beep once, only when everything is finished
    }
    setEvents((cur) => [...cur.slice(-300), ev]);
  }), []);
  useEffect(() => { logRef.current?.scrollTo({ top: logRef.current.scrollHeight }); }, [events]);
  useEffect(() => {
    if (!request) return;
    setPhase((p) => { if (p === 'running' || p === 'review') { setAskQueue(true); return p; } return 'ask'; }); setMerge(request.length > 1); setMissing(null); setOutName('');
    setVsOnline(null);
    desktop!.voicesGet({ titleDir: request[0].replace(/[\\/][^\\/]+[\\/]?$/, '') }).then((v) => setVsOnline(v.online)).catch(() => setVsOnline(false));
    Promise.all(request.map((d) => desktop!.scriptGet(d, { thumbs: false }).catch(() => null)))
      .then((all) => setMissing(all.reduce((n, sc) => n + (sc ? sc.items.filter((i) => !i.text).length : 1), 0)));
  }, [request]);

  async function openReview(chapters: string[]) {
    // texts for every chapter now; panel pictures only for the tab being looked at (many chapters stay fast)
    const all = (await Promise.all(chapters.map((d) => desktop!.scriptGet(d, { thumbs: false }).catch(() => null)))).filter(Boolean) as Script[];
    setScripts(all); setEdits({}); setTab(0); setPhase('review');
  }
  const thumbsFor = useRef<Set<string>>(new Set());
  useEffect(() => {
    const sc = phase === 'review' ? scripts[tab] : null;
    if (!sc || thumbsFor.current.has(sc.dir)) return;
    thumbsFor.current.add(sc.dir);
    desktop!.scriptGet(sc.dir).then((full) => {
      const pic = Object.fromEntries(full.items.map((i) => [i.name, i.thumb]));
      setScripts((cur) => cur.map((x) => (x.dir === sc.dir ? { ...x, items: x.items.map((i) => ({ ...i, thumb: pic[i.name] ?? null })) } : x)));
    }).catch(() => {});
  }, [phase, tab, scripts]);
  useEffect(() => { if (phase !== 'review') thumbsFor.current = new Set(); }, [phase]);

  if (!request && phase === 'ask') return null;
  const names = (request || []).map((d) => d.split(/[\\/]/).slice(-2).join(' › '));
  const needClaude = (missing ?? 1) > 0;

  const start = async () => {
    if (working) return;
    setWorking(true);
    setTimeout(() => setWorking(false), 1500);
    const job = { chapters: request!, merge, outName: outName.trim() || undefined };
    jobRef.current = job;
    localStorage.setItem(LS_REVIEW, review ? '1' : '0');
    try {
      if (!needClaude) { if (review) await openReview(job.chapters); else await desktop!.renderRun(job); }
      else await desktop!.agentRun({ ...job, scriptOnly: review });
    } catch (e: any) { toast.error(e?.message || String(e)); }
  };

  const saveEdits = async () => {
    for (const sc of scripts) { const t = edits[sc.dir]; if (t && Object.keys(t).length) await desktop!.scriptSave({ dir: sc.dir, texts: t }); }
    setEdits({});
  };
  const renderNow = async () => {
    if (working) return;
    setWorking(true);
    try {
      await saveEdits();
      const job = jobRef.current || { chapters: scripts.map((s) => s.dir), merge: scripts.length > 1 };
      await desktop!.renderRun(job);
    } catch (e: any) { toast.error(e?.message || String(e)); } finally { setWorking(false); }
  };

  const enqueue = () => {
    setQ([...queueRef.current, { chapters: request!, merge, outName: outName.trim() || undefined, needClaude }]);
    toast.success(`Ditambahkan ke antrian (${queueRef.current.length})`);
    setAskQueue(false); onClose();
  };
  const queueDialog = askQueue && request ? (
    <div className="fixed inset-0 z-[70] bg-black/60 flex items-center justify-center p-6" onClick={() => { setAskQueue(false); onClose(); }}>
      <div className="w-full max-w-lg rounded-2xl border border-border bg-background p-6 space-y-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 text-lg font-black"><Film className="w-5 h-5 text-blue-400" />Tambah ke antrian</div>
        <div className="text-sm text-foreground/70 max-h-40 overflow-auto rounded-lg bg-foreground/5 p-3 space-y-0.5">{names.map((n, i) => <div key={i}>{i + 1}. {n}</div>)}</div>
        {request.length > 1 && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={merge} onChange={(e) => setMerge(e.target.checked)} />Gabungkan jadi satu video</label>}
        <input value={outName} onChange={(e) => setOutName(e.target.value)} placeholder="Nama file video (boleh kosong)" className="w-full h-10 px-3 rounded-lg bg-foreground/5 border border-border outline-none focus:border-blue-500" />
        <div className="text-xs text-foreground/55">Masih ada video yang sedang dibuat. Yang ini mulai otomatis sesudahnya, tanpa cek naskah{missing ? (claude ? `; ${missing} panel tanpa naskah ditulis Claude` : `; ${missing} panel tanpa naskah tampil tanpa suara`) : ''}.</div>
        <div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => { setAskQueue(false); onClose(); }}>Batal</Button><Button className="bg-blue-600 hover:bg-blue-700 text-white" disabled={missing === null} onClick={enqueue}>Tambah ke antrian</Button></div>
      </div>
    </div>
  ) : null;
  const queueList = queue.length ? (
    <div className="px-4 py-2 border-t border-border/60 text-xs space-y-1">
      <div className="font-bold text-foreground/70">Antrian ({queue.length})</div>
      {queue.map((q, i) => (
        <div key={i} className="flex items-center gap-2"><span className="truncate flex-1">{i + 1}. {q.outName || q.chapters.map((d) => d.split(/[\\/]/).slice(-2).join(' ')).join(', ')}</span>
          <button className="text-red-400 hover:underline" onClick={() => setQ(queueRef.current.filter((_, j) => j !== i))}>hapus</button></div>
      ))}
    </div>
  ) : null;

  if (phase === 'review') {
    const sc = scripts[tab];
    const valFor = (dir: string, name: string, orig: string) => edits[dir]?.[name] ?? orig;
    const val = (name: string, orig: string) => valFor(sc.dir, name, orig);
    const empty = scripts.reduce((n, s) => n + s.items.filter((i) => !valFor(s.dir, i.name, i.text).trim()).length, 0);
    return (<>{queueDialog}
      <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
        <div className="w-full max-w-6xl h-full max-h-[94vh] flex flex-col rounded-2xl border border-border bg-background">
          <div className="flex items-center gap-3 px-6 py-4 border-b border-border/60">
            <FileText className="w-5 h-5 text-blue-400" />
            <div className="text-lg font-black">Cek naskah</div>
            <div className="text-xs text-foreground/55">Tulis atau edit narasi per panel (klik gambar untuk memperbesar). Panel tanpa teks tampil tanpa suara.</div>
            <button className="ml-auto h-8 w-8 rounded-md hover:bg-foreground/10 flex items-center justify-center" title="Tutup tanpa membuat video" onClick={async () => { await saveEdits(); setPhase('ask'); onClose(); }}><X className="w-4 h-4" /></button>
          </div>
          {scripts.length > 1 && (
            <div className="flex gap-1 px-6 pt-3 overflow-x-auto">
              {scripts.map((s, i) => <button key={s.dir} onClick={() => setTab(i)} className={`px-3 py-1.5 rounded-lg text-sm whitespace-nowrap ${i === tab ? 'bg-blue-600 text-white' : 'bg-foreground/5 hover:bg-foreground/10'}`}>{s.label}{(() => { const n = s.items.filter((it) => !valFor(s.dir, it.name, it.text).trim()).length; return n ? <span className="ml-1.5 px-1.5 rounded bg-amber-500 text-black text-[10px] font-bold">{n}</span> : null; })()}</button>)}
            </div>
          )}
          <div className="flex-1 overflow-auto px-6 py-4 space-y-3">
            {!sc ? <div className="text-sm text-foreground/50">Tidak ada naskah.</div> : sc.items.map((it) => (
              <div key={it.name} className="flex gap-4 items-start">
                <div className="w-52 shrink-0 rounded-lg overflow-hidden bg-foreground/5 relative cursor-zoom-in" onClick={() => it.thumb && setZoom(it.thumb)}>
                  {it.thumb ? <img src={it.thumb} className="w-full" /> : <div className="h-20" />}
                  <div className="absolute top-1 left-1 text-[10px] font-bold bg-black/70 text-white rounded px-1.5">{it.name}</div>
                </div>
                <textarea value={val(it.name, it.text)} rows={4}
                  onChange={(e) => setEdits((cur) => ({ ...cur, [sc.dir]: { ...(cur[sc.dir] || {}), [it.name]: e.target.value } }))}
                  className={`flex-1 rounded-lg bg-foreground/5 border px-3 py-2 text-sm leading-relaxed outline-none focus:border-blue-500 resize-y ${val(it.name, it.text).trim() ? 'border-border' : 'border-amber-500/60'}`} placeholder="Tulis narasi panel ini (kosongkan kalau tanpa suara)" />
              </div>
            ))}
          </div>
          {zoom && <div className="fixed inset-0 z-[60] bg-black/85 flex items-center justify-center p-6 cursor-zoom-out" onClick={() => setZoom(null)}><img src={zoom} className="max-h-full max-w-full object-contain" /></div>}
          <div className="flex items-center gap-2 px-6 py-4 border-t border-border/60">
            <span className="text-xs text-foreground/50">{empty ? `${empty} panel tanpa teks` : 'Semua panel punya teks'}</span>
            <Button variant="ghost" className="ml-auto" onClick={async () => { await saveEdits(); toast.success('Naskah disimpan'); }}>Simpan saja</Button>
            <Button className="bg-blue-600 hover:bg-blue-700 text-white" disabled={working} onClick={renderNow}><Film className="w-4 h-4 mr-1.5" />Simpan &amp; buat video</Button>
          </div>
        </div>
      </div>
    </>);
  }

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
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={review} onChange={(e) => setReview(e.target.checked)} />Cek naskah dulu sebelum suara dan video dibuat</label>
          <div className="text-xs text-foreground/55 leading-relaxed">
            {missing === null ? 'Memeriksa naskah...' : needClaude
              ? claude === null ? <>Ada {missing} panel yang belum punya naskah.</> : <>Ada {missing} panel yang belum punya naskah. Claude di laptop ini membaca halaman asli dan menulisnya (memakai kuota langganan Claude, tanpa API key){review ? ', lalu naskahnya ditampilkan untuk dicek.' : ', lalu langsung membuat suara dan video.'}</>
              : <>Naskah semua chapter sudah lengkap{review ? ', jadi langsung ditampilkan untuk dicek.' : ', jadi langsung dibuat suara dan videonya (tidak memakai kuota Claude).'}</>}
            {' '}Hasil masuk ke folder <b>Video</b>; laptop berbunyi 3x saat selesai.
          </div>
          {vsOnline === false && <div className="text-xs text-amber-400 flex gap-2"><AlertTriangle className="w-4 h-4 shrink-0" /><span>VoiceStudio belum berjalan. Aplikasi membukanya otomatis (bisa 1–3 menit), tapi lebih cepat kalau Anda buka VoiceStudio dulu sampai engine-nya siap.</span></div>}
          {claude === null && needClaude && <div className="text-xs text-amber-400 flex gap-2"><AlertTriangle className="w-4 h-4 shrink-0" /><span>Claude Code belum terpasang, jadi naskah belum bisa ditulis otomatis. Klik <b>Tulis naskah sendiri</b> untuk mengetik naskahnya di sini, lalu buat videonya.</span></div>}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>Batal</Button>
            <Button variant={needClaude && claude === null ? 'default' : 'outline'} className={needClaude && claude === null ? 'bg-blue-600 hover:bg-blue-700 text-white' : ''} disabled={missing === null} onClick={() => { jobRef.current = { chapters: request!, merge, outName: outName.trim() || undefined }; openReview(request!); }}><FileText className="w-4 h-4 mr-1.5" />Tulis naskah sendiri</Button>
            {!(needClaude && claude === null) && <Button className="bg-blue-600 hover:bg-blue-700 text-white" disabled={missing === null || (needClaude && !claude)} onClick={start}><Film className="w-4 h-4 mr-1.5" />{needClaude ? 'Tulis otomatis (Claude)' : 'Mulai'}</Button>}
          </div>
        </div>
      </div>
    );
  }

  // running / done: a panel at the bottom right, can be collapsed
  return (<>{queueDialog}
    <div className="fixed bottom-4 right-4 z-40 w-[460px] max-w-[calc(100vw-2rem)] rounded-2xl border border-border bg-background shadow-2xl">
      <div className="flex items-center gap-2 px-4 py-3 border-b border-border/60">
        {phase === 'running' ? <Loader2 className="w-4 h-4 animate-spin text-blue-400" /> : result?.ok ? <CheckCircle2 className="w-4 h-4 text-emerald-400" /> : <AlertTriangle className="w-4 h-4 text-amber-400" />}
        <b className="text-sm">{phase === 'running' ? (kindRef.current === 'script' ? 'Menulis naskah...' : 'Membuat video...') : result?.ok ? 'Video selesai' : 'Pekerjaan berhenti'}</b>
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
      {queueList}
      {phase === 'done' && (
        <div className="px-4 pb-3">{videoDir && <Button size="sm" variant="outline" onClick={() => desktop!.openDir(videoDir)}>Buka folder Video</Button>}</div>
      )}
    </div>
  </>);
}

import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import type { AiSettings, AiProvider, TtsProvider } from '../services/ai';
import { saveAiSettings, applyAiSettings, generateSpeech } from '../services/ai';
import { desktop } from '../services/desktop';
import { CLAUDE_MODELS } from '../services/claude';

const field = 'w-full bg-background/40 border border-border/50 rounded-xl p-3 text-xs font-mono outline-none focus:ring-2 focus:ring-blue-500/50 text-foreground/80 placeholder:text-foreground/20';
const label = 'text-[10px] font-bold uppercase tracking-[0.2em] text-foreground/40';

const OPENAI_PRESETS = [
  { name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'anthropic/claude-sonnet-5.5' },
  { name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', model: 'meta-llama/llama-4-scout-17b-16e-instruct' },
  { name: 'Ollama (lokal)', baseUrl: 'http://localhost:11434/v1', model: 'llama3.2-vision' },
];

/** Settings for which AI writes scripts, plus API keys per provider. */
export function AiSettingsForm({ value, onChange }: { value: AiSettings; onChange: (s: AiSettings) => void }) {
  const [draft, setDraft] = useState<AiSettings>(value);
  const set = (patch: Partial<AiSettings>) => setDraft(d => ({ ...d, ...patch }));
  const [vsInfo, setVsInfo] = useState<string>('');
  const [vsVoices, setVsVoices] = useState<{ id: string; name: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const checkVoiceStudio = async () => {
    if (!desktop) return;
    setBusy(true);
    setVsInfo('Menghubungi VoiceStudio (membuka aplikasinya kalau belum jalan)...');
    try {
      const cfg = { baseUrl: draft.vsBaseUrl, exePath: draft.vsExePath };
      const d = await desktop.voiceStudioDiscover(cfg);
      const voices = await desktop.voiceStudioVoices(cfg);
      setVsVoices(voices);
      setVsInfo(`Terhubung. Endpoint suara: ${d.speech.join(', ') || '(tidak terbaca dari spec)'}. ${voices.length} suara ditemukan.`);
    } catch (e: any) {
      setVsInfo('Gagal: ' + (e?.message || e));
    } finally { setBusy(false); }
  };
  const testVoice = async () => {
    setBusy(true);
    try {
      applyAiSettings(draft);
      const b64 = await generateSpeech('Halo, ini tes suara narasi PanelFlow.');
      await new Audio('data:audio/wav;base64,' + b64).play();
      toast.success('Suara berhasil dibuat');
    } catch (e: any) {
      toast.error(e?.message || String(e));
    } finally { setBusy(false); applyAiSettings(value); }
  };

  const save = async () => {
    await saveAiSettings(draft);
    onChange(draft);
    toast.success('Pengaturan AI disimpan');
  };

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <label className={label}>AI untuk naskah & metadata</label>
        <div className="grid grid-cols-3 gap-1 bg-background/40 border border-border/50 rounded-xl p-1">
          {([['claude', 'Claude'], ['gemini', 'Gemini'], ['openai', 'Lainnya']] as [AiProvider, string][]).map(([id, name]) => (
            <button
              key={id}
              onClick={() => set({ provider: id })}
              className={`h-9 rounded-lg text-[10px] font-bold uppercase tracking-widest ${draft.provider === id ? 'bg-blue-600 text-white' : 'text-foreground/50 hover:bg-foreground/5'}`}
            >{name}</button>
          ))}
        </div>
      </div>

      {draft.provider === 'claude' && (
        <div className="space-y-2">
          <label className={label}>Claude API Key</label>
          <input type="password" placeholder="sk-ant-..." className={field} value={draft.claudeKey} onChange={e => set({ claudeKey: e.target.value })} />
          <select className={field} value={draft.claudeModel} onChange={e => set({ claudeModel: e.target.value })}>
            {CLAUDE_MODELS.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
          <p className="text-[10px] text-foreground/30 leading-relaxed">Buat key di platform.claude.com → API Keys.</p>
        </div>
      )}

      {draft.provider === 'openai' && (
        <div className="space-y-2">
          <label className={label}>API kompatibel OpenAI</label>
          <div className="flex flex-wrap gap-1">
            {OPENAI_PRESETS.map(p => (
              <button key={p.name} onClick={() => set({ openaiBaseUrl: p.baseUrl, openaiModel: p.model })} className="px-2 h-7 rounded-lg border border-border/50 text-[10px] text-foreground/60 hover:bg-foreground/5">{p.name}</button>
            ))}
          </div>
          <input placeholder="Base URL" className={field} value={draft.openaiBaseUrl} onChange={e => set({ openaiBaseUrl: e.target.value })} />
          <input type="password" placeholder="API key (kosongkan untuk Ollama)" className={field} value={draft.openaiKey} onChange={e => set({ openaiKey: e.target.value })} />
          <input placeholder="Nama model (harus bisa membaca gambar)" className={field} value={draft.openaiModel} onChange={e => set({ openaiModel: e.target.value })} />
        </div>
      )}

      <div className="space-y-2">
        <label className={label}>Suara narasi</label>
        <div className="grid grid-cols-2 gap-1 bg-background/40 border border-border/50 rounded-xl p-1">
          {([['voicestudio', 'VoiceStudio'], ['gemini', 'Gemini TTS']] as [TtsProvider, string][]).map(([id, name]) => (
            <button
              key={id}
              disabled={id === 'voicestudio' && !desktop}
              onClick={() => set({ ttsProvider: id })}
              className={`h-9 rounded-lg text-[10px] font-bold uppercase tracking-widest disabled:opacity-30 ${draft.ttsProvider === id ? 'bg-blue-600 text-white' : 'text-foreground/50 hover:bg-foreground/5'}`}
            >{name}</button>
          ))}
        </div>
        {draft.ttsProvider === 'voicestudio' && desktop && (
          <div className="space-y-2">
            <input placeholder="Alamat API VoiceStudio" className={field} value={draft.vsBaseUrl} onChange={e => set({ vsBaseUrl: e.target.value })} />
            <input placeholder="Lokasi VoiceStudio.exe" className={field} value={draft.vsExePath} onChange={e => set({ vsExePath: e.target.value })} />
            {vsVoices.length > 0 ? (
              <select className={field} value={draft.vsVoice} onChange={e => set({ vsVoice: e.target.value })}>
                <option value="">(suara bawaan VoiceStudio)</option>
                {vsVoices.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
              </select>
            ) : (
              <input placeholder="Voice (kosongkan untuk bawaan)" className={field} value={draft.vsVoice} onChange={e => set({ vsVoice: e.target.value })} />
            )}
            <input placeholder="Model (opsional)" className={field} value={draft.vsModel} onChange={e => set({ vsModel: e.target.value })} />
            <div className="grid grid-cols-2 gap-2">
              <Button variant="outline" disabled={busy} onClick={checkVoiceStudio} className="h-9 text-[10px]">Cek VoiceStudio</Button>
              <Button variant="outline" disabled={busy} onClick={testVoice} className="h-9 text-[10px]">Tes Suara</Button>
            </div>
            {vsInfo && <p className="text-[10px] text-foreground/50 leading-relaxed break-words">{vsInfo}</p>}
            <p className="text-[10px] text-foreground/30 leading-relaxed">PanelFlow membuka VoiceStudio otomatis kalau belum jalan, lalu memakai API-nya (Settings → VoiceStudio API).</p>
          </div>
        )}
        {draft.ttsProvider === 'gemini' && (
          <div className="flex justify-end"><Button variant="outline" disabled={busy} onClick={testVoice} className="h-9 text-[10px]">Tes Suara</Button></div>
        )}
      </div>

      <div className="space-y-2">
        <label className={label}>Gemini API Key {draft.provider !== 'gemini' && <span className="normal-case tracking-normal">(untuk deteksi panel AI{draft.ttsProvider === 'gemini' ? ' & suara' : ''})</span>}</label>
        <input type="password" placeholder="AIza..." className={field} value={draft.geminiKey} onChange={e => set({ geminiKey: e.target.value })} />
        <p className="text-[10px] text-foreground/30 leading-relaxed">Buat key gratis di aistudio.google.com → Get API key.</p>
      </div>

      <Button onClick={save} className="w-full bg-blue-600 hover:bg-blue-700 text-white font-bold h-10">Simpan Pengaturan AI</Button>
    </div>
  );
}

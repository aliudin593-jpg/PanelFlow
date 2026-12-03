// Chooses which AI writes the narration scripts and social metadata.
// Providers: Claude (Anthropic), Gemini (Google), or any OpenAI-compatible API.
// Voice (TTS) and AI panel detection stay on Gemini.
import * as gemini from './gemini';
import * as claude from './claude';
import * as compat from './openaiCompat';
import { desktop } from './desktop';

export type AiProvider = 'claude' | 'gemini' | 'openai';
export type TtsProvider = 'voicestudio' | 'gemini';

export interface AiSettings {
  provider: AiProvider;
  claudeKey: string;
  claudeModel: string;
  geminiKey: string;
  openaiBaseUrl: string;
  openaiKey: string;
  openaiModel: string;
  ttsProvider: TtsProvider;
  vsBaseUrl: string;
  vsExePath: string;
  vsModel: string;
  vsVoice: string;
}

export const DEFAULT_AI_SETTINGS: AiSettings = {
  provider: 'claude',
  claudeKey: '',
  claudeModel: 'claude-opus-5-5',
  geminiKey: '',
  openaiBaseUrl: 'https://api.openai.com/v1',
  openaiKey: '',
  openaiModel: 'gpt-4o-mini',
  ttsProvider: desktop ? 'voicestudio' : 'gemini',
  vsBaseUrl: 'http://127.0.0.1:3900/v1',
  vsExePath: 'C:\\Program Files\\VoiceStudio\\VoiceStudio.exe',
  vsModel: '',
  vsVoice: '',
};

let current: AiSettings = { ...DEFAULT_AI_SETTINGS };

// tokens used by the last script/metadata run (shown to the user)
let usage = { input: 0, output: 0 };
export function addUsage(input: number, output: number) { usage.input += input || 0; usage.output += output || 0; }
export function resetUsage() { usage = { input: 0, output: 0 }; }
export function getUsage() { return { ...usage }; }

export function applyAiSettings(s: AiSettings) {
  current = s;
  gemini.setCustomGeminiApiKey(s.geminiKey);
  claude.setClaudeApiKey(s.claudeKey);
  claude.setClaudeModel(s.claudeModel);
  compat.configureOpenAiCompat({ baseUrl: s.openaiBaseUrl, apiKey: s.openaiKey, model: s.openaiModel });
}

const LS_KEY = 'panelflow_ai_settings';

export async function loadAiSettings(): Promise<AiSettings> {
  let saved: Partial<AiSettings> = {};
  try {
    saved = desktop ? await desktop.getAiSettings() : JSON.parse(localStorage.getItem(LS_KEY) || '{}');
  } catch {}
  const s = { ...DEFAULT_AI_SETTINGS, ...Object.fromEntries(Object.entries(saved).filter(([, v]) => typeof v === 'string' && v !== '')) } as AiSettings;
  applyAiSettings(s);
  return s;
}

export async function saveAiSettings(s: AiSettings) {
  applyAiSettings(s);
  if (desktop) await desktop.setAiSettings(s);
  else localStorage.setItem(LS_KEY, JSON.stringify(s));
}

function impl() {
  return current.provider === 'claude' ? claude : current.provider === 'openai' ? compat : gemini;
}

export const generatePanelScripts: typeof gemini.generatePanelScripts = (...args) => impl().generatePanelScripts(...args);
export const generateSocialMetadata: typeof gemini.generateSocialMetadata = (...args) => impl().generateSocialMetadata(...args);

/** A text or image (data URL) part of a provider-neutral request. */
export type VisionPart = { text: string } | { image: string };
export function visionJson<T>(system: string, parts: VisionPart[], schema: Record<string, unknown>): Promise<T> {
  return impl().visionJson<T>(system, parts, schema);
}

export function getAiSettings() { return current; }

/** Identifies the voice used, so cached audio is remade when the voice changes. */
export function ttsVoiceKey(geminiVoice: string) {
  return current.ttsProvider === 'voicestudio' && desktop
    ? `voicestudio:${current.vsModel}:${current.vsVoice}`
    : `gemini:${geminiVoice || 'Kore'}`;
}

/** Text to speech. Returns base64 audio (WAV), like gemini.generateSpeech. */
export async function generateSpeech(text: string, geminiVoice: string = 'Kore'): Promise<string> {
  if (current.ttsProvider === 'voicestudio' && desktop) {
    const buf = await desktop.voiceStudioSpeak({
      baseUrl: current.vsBaseUrl, exePath: current.vsExePath,
      model: current.vsModel || undefined, voice: current.vsVoice || undefined, text,
    });
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(bin);
  }
  return gemini.generateSpeech(text, geminiVoice || 'Kore');
}

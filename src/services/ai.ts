// Chooses which AI writes the narration scripts and social metadata.
// Providers: Claude (Anthropic), Gemini (Google), or any OpenAI-compatible API.
// Voice (TTS) and AI panel detection stay on Gemini.
import * as gemini from './gemini';
import * as claude from './claude';
import * as compat from './openaiCompat';
import { desktop } from './desktop';

export type AiProvider = 'claude' | 'gemini' | 'openai';

export interface AiSettings {
  provider: AiProvider;
  claudeKey: string;
  claudeModel: string;
  geminiKey: string;
  openaiBaseUrl: string;
  openaiKey: string;
  openaiModel: string;
}

export const DEFAULT_AI_SETTINGS: AiSettings = {
  provider: 'claude',
  claudeKey: '',
  claudeModel: 'claude-opus-5-5',
  geminiKey: '',
  openaiBaseUrl: 'https://api.openai.com/v1',
  openaiKey: '',
  openaiModel: 'gpt-4o-mini',
};

let current: AiSettings = { ...DEFAULT_AI_SETTINGS };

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

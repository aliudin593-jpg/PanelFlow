/**
 * VoiceStudio TTS Service
 * Connects PanelFlow to VoiceStudio (OpenAI-compatible local AI voice platform)
 * Default endpoint: http://localhost:3900
 */

export interface VoiceStudioOptions {
  url?: string;
  voice?: string;
  model?: string;
  apiKey?: string;
  speed?: number;
}

export interface VoiceStudioVoice {
  id: string;
  name: string;
  gender?: string;
  language?: string;
  engine?: string;
}

export const DEFAULT_VOICESTUDIO_URL = 'http://localhost:3900';
export const DEFAULT_VOICESTUDIO_MODEL = 'omnivoice';

export const DEFAULT_VOICESTUDIO_VOICES: VoiceStudioVoice[] = [
  { id: 'default', name: 'Default Voice' },
  { id: 'omnivoice', name: 'OmniVoice (Standard)' },
  { id: 'voxcpm2', name: 'VoxCPM 2 (High Quality)' },
  { id: 'cosyvoice', name: 'CosyVoice' },
  { id: 'alloy', name: 'Alloy (OpenAI Compat)' },
  { id: 'echo', name: 'Echo (Male)' },
  { id: 'fable', name: 'Fable (British)' },
  { id: 'onyx', name: 'Onyx (Deep Male)' },
  { id: 'nova', name: 'Nova (Warm Female)' },
  { id: 'shimmer', name: 'Shimmer (Clear Female)' },
];

/** Validates that binary response bytes represent actual audio and not an HTML/JSON error page. */
function isValidAudioBuffer(bytes: Uint8Array, contentTypeHeader?: string | null): boolean {
  if (!bytes || bytes.length < 300) return false;
  if (contentTypeHeader) {
    const ct = contentTypeHeader.toLowerCase();
    if (ct.includes('text/html') || ct.includes('application/json') || ct.includes('text/plain')) {
      return false;
    }
  }
  const headerStr = String.fromCharCode(...bytes.slice(0, 50)).toLowerCase();
  if (
    headerStr.includes('<!doc') ||
    headerStr.includes('<html') ||
    headerStr.startsWith('{') ||
    headerStr.includes('error') ||
    headerStr.includes('access denied') ||
    headerStr.includes('unauthorized')
  ) {
    return false;
  }
  return true;
}

/**
 * Checks connectivity to VoiceStudio server
 */
export async function checkVoiceStudioHealth(
  endpointUrl: string = DEFAULT_VOICESTUDIO_URL,
  apiKey?: string
): Promise<{ ok: boolean; message?: string }> {
  const cleanUrl = endpointUrl.replace(/\/+$/, '');
  const headers: Record<string, string> = {};
  if (apiKey) {
    headers['Authorization'] = `Bearer ${apiKey}`;
    headers['X-OmniVoice-Pin'] = apiKey;
  }

  // Try health endpoint first, then voices endpoint, then Vite proxy fallback
  const candidateUrls = [
    `${cleanUrl}/health`,
    `${cleanUrl}/v1/audio/voices`,
    `${cleanUrl}/.well-known/voicestudio-speech`,
    `/api/voicestudio/health`,
    `/api/voicestudio/v1/audio/voices`
  ];

  for (const url of candidateUrls) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 2500);
      const res = await fetch(url, { headers, signal: controller.signal });
      clearTimeout(timeoutId);
      if (res.ok || res.status === 200 || res.status === 204) {
        return { ok: true, message: 'Connected' };
      }
    } catch {
      // Continue to next candidate
    }
  }

  return { ok: false, message: 'VoiceStudio server not reachable on ' + cleanUrl };
}

/**
 * Fetches available voices from VoiceStudio (cloned voices, model presets)
 */
export async function fetchVoiceStudioVoices(
  endpointUrl: string = DEFAULT_VOICESTUDIO_URL,
  apiKey?: string
): Promise<VoiceStudioVoice[]> {
  const cleanUrl = endpointUrl.replace(/\/+$/, '');
  const headers: Record<string, string> = {
    'Accept': 'application/json'
  };
  if (apiKey) {
    headers['Authorization'] = `Bearer ${apiKey}`;
    headers['X-OmniVoice-Pin'] = apiKey;
  }

  const urlsToTry = [
    `${cleanUrl}/v1/audio/voices`,
    `${cleanUrl}/v1/voices`,
    `/api/voicestudio/v1/audio/voices`
  ];

  for (const url of urlsToTry) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 3500);
      const res = await fetch(url, { headers, signal: controller.signal });
      clearTimeout(timeoutId);

      if (res.ok) {
        const data = await res.json();
        const rawVoices = Array.isArray(data) ? data : data.voices || data.data || [];
        if (Array.isArray(rawVoices) && rawVoices.length > 0) {
          return rawVoices.map((v: any) => ({
            id: v.id || v.voice_id || v.name,
            name: v.name || v.id || 'Custom Voice',
            gender: v.gender || v.labels?.gender,
            language: v.language || v.labels?.language,
            engine: v.engine || v.model
          }));
        }
      }
    } catch {
      // Continue
    }
  }

  return DEFAULT_VOICESTUDIO_VOICES;
}

/**
 * Generates speech audio via VoiceStudio's OpenAI-compatible POST /v1/audio/speech endpoint.
 * Returns base64 encoded audio string (MP3 / WAV).
 */
export async function generateVoiceStudioSpeech(
  text: string,
  options: VoiceStudioOptions = {}
): Promise<string> {
  const cleanText = text.trim();
  if (!cleanText) return '';

  const endpointUrl = (options.url || DEFAULT_VOICESTUDIO_URL).replace(/\/+$/, '');
  const model = options.model || DEFAULT_VOICESTUDIO_MODEL;
  const voice = options.voice || 'default';
  const speed = options.speed ?? 1.0;

  const payload = {
    model,
    input: cleanText,
    voice,
    response_format: 'mp3',
    speed
  };

  const headers: Record<string, string> = {
    'Content-Type': 'application/json'
  };
  if (options.apiKey) {
    headers['Authorization'] = `Bearer ${options.apiKey}`;
    headers['X-OmniVoice-Pin'] = options.apiKey;
  }

  // Try direct endpoint first, then proxy endpoint fallback if CORS / network failure occurs
  const endpoints = [
    `${endpointUrl}/v1/audio/speech`,
    `/api/voicestudio/v1/audio/speech`
  ];

  let lastError: Error | null = null;

  for (const endpoint of endpoints) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 30000); // 30s timeout for local model synthesis

      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal
      });
      clearTimeout(timeoutId);

      if (!res.ok) {
        let errDetail = '';
        try {
          const errJson = await res.json();
          errDetail = errJson.error?.message || errJson.message || JSON.stringify(errJson);
        } catch {
          errDetail = `HTTP ${res.status} ${res.statusText}`;
        }
        throw new Error(`VoiceStudio API error (${res.status}): ${errDetail}`);
      }

      const contentType = res.headers.get('content-type');
      const arrayBuffer = await res.arrayBuffer();
      const bytes = new Uint8Array(arrayBuffer);

      if (!isValidAudioBuffer(bytes, contentType)) {
        throw new Error('VoiceStudio returned non-audio response');
      }

      // Convert ArrayBuffer to Base64
      let binary = '';
      const len = bytes.byteLength;
      const chunkSize = 8192;
      for (let i = 0; i < len; i += chunkSize) {
        binary += String.fromCharCode.apply(null, Array.from(bytes.slice(i, i + chunkSize)));
      }
      return btoa(binary);

    } catch (err: any) {
      lastError = err;
      console.warn(`[VoiceStudio] Request to ${endpoint} failed:`, err);
    }
  }

  throw lastError || new Error(`Failed to generate speech with VoiceStudio at ${endpointUrl}`);
}

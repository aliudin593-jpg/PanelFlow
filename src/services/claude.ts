// Claude (Anthropic API) for narration scripts and social metadata.
// Text-to-speech stays on Gemini: Claude does not generate audio.
import Anthropic from '@anthropic-ai/sdk';
import { downscaleForAI } from './gemini';
import { addUsage, type VisionPart } from './ai';

export const CLAUDE_MODELS = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5 (terbaik)' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 (lebih murah)' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 (paling hemat)' },
] as const;

let apiKey = '';
let model: string = CLAUDE_MODELS[0].id;

export function setClaudeApiKey(key: string) { apiKey = key.trim(); }
export function setClaudeModel(id: string) { if (id) model = id; }
export function hasClaudeKey() { return !!apiKey; }

function client() {
  if (!apiKey) throw new Error('API key Claude belum diisi. Isi di Settings > Claude API Key.');
  // The key is the user's own and stays on their machine (desktop app / own browser).
  return new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 4 });
}

async function askJson<T>(content: Anthropic.Beta.Messages.BetaContentBlockParam[], schema: Record<string, unknown>, system: string, cacheSystem = false): Promise<T> {
  const response = await client().beta.messages.create({
    model,
    max_tokens: 16000,
    // the system prompt carries the story codex: cache it so every page of a chapter re-reads it at a fraction of the price
    system: cacheSystem ? [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }] : system,
    // on a safety decline, retry on the model Anthropic recommends instead of failing
    // Haiku has no server-side fallback; the others retry a safety decline on the recommended model
    ...(model.startsWith('claude-haiku') ? {} : { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const }),
    // short captions need little reasoning: low effort keeps thinking tokens down
    output_config: { effort: 'low', format: { type: 'json_schema', schema } },
    messages: [{ role: 'user', content }],
  });
  addUsage(response.usage.input_tokens + (response.usage.cache_read_input_tokens || 0), response.usage.output_tokens);
  if (response.stop_reason === 'refusal') throw new Error('Claude menolak permintaan ini.');
  if (response.stop_reason === 'max_tokens') throw new Error('Jawaban Claude terpotong (terlalu panjang).');
  const text = response.content.flatMap(b => (b.type === 'text' ? [b.text] : [])).join('');
  return JSON.parse(text) as T;
}

/** Provider-neutral JSON call with images (data URLs) and text; used by scriptWriter. */
export async function visionJson<T>(system: string, parts: VisionPart[], schema: Record<string, unknown>): Promise<T> {
  const content: Anthropic.Beta.Messages.BetaContentBlockParam[] = parts.map((p) => {
    if ('text' in p) return { type: 'text', text: p.text };
    const m = /^data:(image\/(?:png|jpeg|webp|gif));base64,(.*)$/s.exec(p.image);
    if (!m) throw new Error('Gambar harus berupa data URL');
    return { type: 'image', source: { type: 'base64', media_type: m[1] as 'image/jpeg', data: m[2] } };
  });
  return askJson<T>(content, schema, system, true);
}

function lengthInstruction(setting?: string) {
  if (setting === 'Short') return 'Very brief, punchy (1 sentence max)';
  if (setting === 'Detailed') return 'Detailed, descriptive (4+ sentences)';
  return 'Normal (1-3 sentences)';
}

/** Same contract as gemini.generatePanelScripts: returns [{ id, script }]. */
export async function generatePanelScripts(
  panels: { id: string; imageUrl: string; dialogue?: string; context?: string; scriptLength?: string }[],
  language: string = 'English',
  globalContext: string = '',
  globalScriptLength: string = 'Normal'
) {
  if (!panels.length) return [];
  const system = `You are a professional comic scriptwriter and narrator for short narrated comic videos.
For each panel you receive, write a narration script that describes the action and dialogue cinematically, suitable for a voiceover.
Do not copy the comic's original text word for word; narrate it.
Write in ${language}. Follow the "Required length" given for each panel exactly.
Keep the story continuous from panel to panel.${globalContext ? `\n\nBackground lore to use for names of characters, weapons and skills:\n${globalContext}` : ''}`;

  const schema = {
    type: 'object',
    properties: {
      scripts: {
        type: 'array',
        items: {
          type: 'object',
          properties: { id: { type: 'string' }, script: { type: 'string' } },
          required: ['id', 'script'],
          additionalProperties: false,
        },
      },
    },
    required: ['scripts'],
    additionalProperties: false,
  };

  const chunkSize = 8;
  const results: { id: string; script: string }[] = [];
  for (let i = 0; i < panels.length; i += chunkSize) {
    const chunk = panels.slice(i, i + chunkSize);
    const content: Anthropic.Beta.Messages.BetaContentBlockParam[] = [];
    if (results.length) {
      content.push({ type: 'text', text: `Story so far (narration of the previous panels):\n${results.slice(-3).map(r => r.script).join('\n')}` });
    }
    for (const p of chunk) {
      const img = await downscaleForAI(p.imageUrl, 640, 1024); // ~900 image tokens max per panel
      content.push({
        type: 'text',
        text: `Panel ID: ${p.id}\nRequired length: ${lengthInstruction(p.scriptLength || globalScriptLength)}${p.context ? `\nPanel context/lore: ${p.context}` : ''}${p.dialogue ? `\nDialogue on the page: ${p.dialogue}` : ''}`,
      });
      content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: img.split(',')[1] } });
    }
    content.push({ type: 'text', text: 'Return one script per panel above, using the exact Panel IDs, in the same order.' });
    const out = await askJson<{ scripts: { id: string; script: string }[] }>(content, schema, system);
    results.push(...out.scripts);
  }
  return results;
}

/** Same contract as gemini.generateSocialMetadata. */
export async function generateSocialMetadata(scripts: string[], language: string = 'English') {
  const schema = {
    type: 'object',
    properties: { titleHook: { type: 'string' }, description: { type: 'string' }, hashtags: { type: 'string' } },
    required: ['titleHook', 'description', 'hashtags'],
    additionalProperties: false,
  };
  return askJson<{ titleHook: string; description: string; hashtags: string }>(
    [{
      type: 'text',
      text: `Narration of a comic chapter, panel by panel:\n${scripts.map((s, i) => `Panel ${i + 1}: ${s}`).join('\n')}\n\nWrite in ${language}:\n1. titleHook: a catchy title under 60 characters, capitalised, high click-through.\n2. description: an engaging caption that teases the plot or asks a question.\n3. hashtags: 5-8 relevant hashtags separated by spaces.`,
    }],
    schema,
    'You are an expert social media manager for short-form comic and manga videos (TikTok, Reels, YouTube Shorts).'
  );
}

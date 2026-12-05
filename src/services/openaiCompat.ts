// Any OpenAI-compatible chat API (OpenAI, OpenRouter, Groq, DeepSeek,
// Together, local Ollama / LM Studio, ...). Configure base URL, key, model.
import { downscaleForAI } from './gemini';
import { addUsage, type VisionPart } from './ai';

let cfg = { baseUrl: 'https://api.openai.com/v1', apiKey: '', model: 'gpt-4o-mini' };
export function configureOpenAiCompat(c: Partial<typeof cfg>) {
  cfg = { ...cfg, ...Object.fromEntries(Object.entries(c).filter(([, v]) => v)) } as typeof cfg;
}

async function chatJson<T>(system: string, content: any[]): Promise<T> {
  const url = cfg.baseUrl.replace(/\/+$/, '') + '/chat/completions';
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}) },
    body: JSON.stringify({
      model: cfg.model,
      response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: system }, { role: 'user', content }],
    }),
  });
  if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  addUsage(data.usage?.prompt_tokens, data.usage?.completion_tokens);
  const text: string = data.choices?.[0]?.message?.content || '';
  const m = text.match(/\{[\s\S]*\}/);
  return JSON.parse(m ? m[0] : text) as T;
}

/** Provider-neutral JSON call with images (data URLs) and text; used by scriptWriter. */
export async function visionJson<T>(system: string, parts: VisionPart[], schema: Record<string, unknown>): Promise<T> {
  const content = parts.map((p) => ('text' in p ? { type: 'text', text: p.text } : { type: 'image_url', image_url: { url: p.image } }));
  return chatJson<T>(`${system}\n\nReply ONLY with JSON that matches this JSON Schema:\n${JSON.stringify(schema)}`, content);
}

const lengthInstruction = (s?: string) => (s === 'Short' ? 'Very brief, punchy (1 sentence max)' : s === 'Detailed' ? 'Detailed, descriptive (4+ sentences)' : 'Normal (1-3 sentences)');

export async function generatePanelScripts(
  panels: { id: string; imageUrl: string; dialogue?: string; context?: string; scriptLength?: string }[],
  language = 'English', globalContext = '', globalScriptLength = 'Normal'
) {
  const system = `You are a professional comic scriptwriter and narrator. For each comic panel image, write a cinematic voiceover narration in ${language}. Do not copy the comic's text word for word. Follow each panel's required length. Keep the story continuous.${globalContext ? `\nBackground lore:\n${globalContext}` : ''}
Reply ONLY with JSON: {"scripts":[{"id":"<panel id>","script":"..."}]}`;
  const results: { id: string; script: string }[] = [];
  for (let i = 0; i < panels.length; i += 4) {
    const content: any[] = [];
    if (results.length) content.push({ type: 'text', text: `Story so far:\n${results.slice(-3).map(r => r.script).join('\n')}` });
    for (const p of panels.slice(i, i + 4)) {
      content.push({ type: 'text', text: `Panel ID: ${p.id}\nRequired length: ${lengthInstruction(p.scriptLength || globalScriptLength)}${p.context ? `\nContext: ${p.context}` : ''}` });
      content.push({ type: 'image_url', image_url: { url: await downscaleForAI(p.imageUrl, 640, 1024) } });
    }
    results.push(...(await chatJson<{ scripts: { id: string; script: string }[] }>(system, content)).scripts);
  }
  return results;
}

export async function generateSocialMetadata(scripts: string[], language = 'English') {
  return chatJson<{ titleHook: string; description: string; hashtags: string }>(
    'You are an expert social media manager for short comic videos. Reply ONLY with JSON: {"titleHook":"...","description":"...","hashtags":"..."}',
    [{ type: 'text', text: `Narration:\n${scripts.map((s, i) => `Panel ${i + 1}: ${s}`).join('\n')}\n\nIn ${language}: titleHook (catchy, under 60 chars), description (engaging caption), hashtags (5-8, space separated).` }]
  );
}

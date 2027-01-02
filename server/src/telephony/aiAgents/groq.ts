import type { ChatMessage } from './sarvam.ts';

/** The same model and temperature as the user's agent in Dograh. */
export const GROQ_MODEL = 'openai/gpt-oss-120b';
const TEMPERATURE = 0.1;
/** A caller is waiting. After this time Sarvam answers instead. */
const START_LIMIT_MS = 2500;

export const isGroqConfigured = (): boolean => Boolean(process.env.GROQ_API_KEY?.trim());

/** Starts an answer in the OpenAI stream format, or gives null if Groq cannot answer in time. Never throws for Groq's own faults. */
export async function startGroqReply(messages: (ChatMessage | { role: 'system'; content: string })[], signal: AbortSignal): Promise<Response | null> {
  const slow = new AbortController();
  const timer = setTimeout(() => slow.abort(), START_LIMIT_MS);
  try {
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY?.trim()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: GROQ_MODEL,
        messages,
        temperature: TEMPERATURE,
        // The model thinks briefly first. That counts, but is not sent.
        max_completion_tokens: 1000,
        reasoning_effort: 'low',
        include_reasoning: false,
        stream: true,
      }),
      signal: AbortSignal.any([signal, slow.signal]),
    });
    if (res.ok && res.body) return res;
    console.error(`[Groq] failed: ${res.status} ${(await res.text().catch(() => '')).slice(0, 200)}`);
  } catch (err) {
    signal.throwIfAborted();
    console.error('[Groq] no answer in time:', err instanceof Error ? err.name : err);
  } finally {
    clearTimeout(timer);
  }
  return null;
}

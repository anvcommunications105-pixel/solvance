// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { replySentences } from './sarvam';
import type { AiVoiceAgent } from './store';

const agent = {
  name: 'Shubh', kind: 'sales', language: 'hi-IN', voiceGender: 'male', greeting: 'नमस्ते', objective: '', instructions: '', closing: '', knowledgeBase: '',
  rules: '', transferRules: '', followUpRules: '', outcomes: [],
} as unknown as AiVoiceAgent;
const answer = (text: string) => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`);
/** What Groq does in each test. No real request is made. */
let groq: (body: Record<string, unknown>, signal: AbortSignal) => Promise<Response> | Response;
let asked: string[];
const reply = async () => {
  const out: string[] = [];
  for await (const s of replySentences(agent, [{ role: 'user', content: 'हाँ' }], new AbortController().signal)) out.push(s);
  return out.join(' ');
};

describe('answers from Groq', () => {
  beforeEach(() => {
    asked = [];
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.stubEnv('GROQ_API_KEY', 'test-key');
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const host = new URL(url).host;
      asked.push(host);
      return host === 'api.groq.com' ? groq(JSON.parse(String(init.body)), init.signal!) : answer('From Sarvam.');
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('uses the settings from Dograh', async () => {
    let body: Record<string, unknown> = {};
    groq = (b) => {
      body = b;
      return answer('From Groq.');
    };
    expect(await reply()).toBe('From Groq.');
    expect(body).toMatchObject({ model: 'openai/gpt-oss-120b', temperature: 0.1, stream: true, include_reasoning: false });
    expect(asked).toEqual(['api.groq.com']);
  });

  it.each([
    ['refuses', () => new Response('limit', { status: 429 })],
    ['says nothing', () => answer('')],
    ['cannot be reached', () => Promise.reject(new TypeError('fetch failed'))],
  ])('lets Sarvam answer when Groq %s', async (_what, behaviour) => {
    groq = behaviour;
    expect(await reply()).toBe('From Sarvam.');
  });

  it('does not let the caller wait when Groq is slow', async () => {
    vi.useFakeTimers();
    groq = (_b, signal) => new Promise((_done, fail) => signal.addEventListener('abort', () => fail(signal.reason)));
    const result = reply();
    await vi.advanceTimersByTimeAsync(2600);
    expect(await result).toBe('From Sarvam.');
  });

  it('is not asked without a key', async () => {
    vi.stubEnv('GROQ_API_KEY', '');
    expect(await reply()).toBe('From Sarvam.');
    expect(asked).toEqual(['api.sarvam.ai']);
  });
});

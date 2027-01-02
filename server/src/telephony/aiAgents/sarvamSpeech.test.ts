// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { keytermsFor, phoneClarity, resolveVoice, speakForPhone, VOICES } from './sarvam';

const agent = { language: 'mr-IN', voiceGender: 'female', voice: 'neha_mr_narration', speechRate: 1 } as const;
const stream = (...chunks: Buffer[]) =>
  new Response(new ReadableStream({ start: (c) => (chunks.forEach((b) => c.enqueue(new Uint8Array(b))), c.close()) }));
const collect = async (speech: AsyncIterable<Buffer>) => {
  const parts: Buffer[] = [];
  for await (const p of speech) parts.push(p);
  return Buffer.concat(parts);
};
const never = new AbortController().signal;
/** The strength of a steady tone after the phone filter, compared with before. */
const gainAt = (hz: number) => {
  const tone = Buffer.alloc(16_000);
  for (let i = 0; i < 8000; i++) tone.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * hz * i) / 16_000)), i * 2);
  const power = (b: Buffer) => Array.from({ length: 4000 }, (_, i) => b.readInt16LE(8000 + i * 2) ** 2).reduce((a, v) => a + v, 0);
  return Math.sqrt(power(phoneClarity()(tone)) / power(tone));
};

describe('words for speech recognition', () => {
  it('takes names and English words from the text of the agent', () => {
    const terms = keytermsFor({
      greeting: 'नमस्कार, मी Airtel Corporate कडून बोलतेय.',
      closing: '',
      instructions: 'Never promise it. You call for Airtel. Use TraceMate for staff. "आमची team येऊन booster लावेल" and ask about the SIM.',
      knowledgeBase: '',
    });
    expect(terms).toEqual(expect.arrayContaining(['Airtel', 'Jio', 'Vi', 'Corporate', 'TraceMate', 'team', 'booster']));
    expect(terms).not.toContain('Never');
    expect(terms.filter((t) => t === 'Airtel')).toHaveLength(1);
    expect(keytermsFor({ greeting: 'Hello.', closing: '', instructions: '', knowledgeBase: '' })).toEqual([]);
    const many = Array.from({ length: 90 }, (_, i) => `the Name${String.fromCharCode(97 + (i % 26), 97 + Math.floor(i / 26))} `).join('');
    expect(keytermsFor({ greeting: many, closing: '', instructions: '', knowledgeBase: '' })).toHaveLength(50);
  });
});

describe('Sarvam speech', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('uses bulbul:v3, also for agents that were saved with a v4 voice', async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return stream(Buffer.alloc(100));
    });
    await collect(speakForPhone('मी नेहा बोलतोय.', agent, never));
    expect(bodies[0]).toMatchObject({ model: 'bulbul:v3', speaker: 'neha', text: 'मी नेहा बोलतेय.' });
    // This v4 voice does not exist in v3.
    expect(resolveVoice({ ...agent, voiceGender: 'male', voice: 'nilesh_mr_conversation' }).id).toBe('ratan');
    expect(new Set(VOICES.filter((v) => v.language === 'mr-IN').map((v) => v.id)).size).toBe(36);
  });

  it('tries once more when Sarvam is busy, and then gives up', async () => {
    let calls = 0;
    let busyTimes = 1;
    vi.stubGlobal('fetch', async () => (calls++ < busyTimes ? new Response('busy', { status: 429 }) : stream(Buffer.alloc(640, 64))));
    expect((await collect(speakForPhone('Hello', agent, never))).length).toBeGreaterThan(0);
    calls = 0;
    busyTimes = 9;
    await expect(collect(speakForPhone('Hello', agent, never))).rejects.toThrow('busy');
    expect(calls).toBe(2);
  });

  it('gives speech before all of it has arrived', async () => {
    let finish = () => {};
    vi.stubGlobal('fetch', async () => new Response(new ReadableStream({
      start: (c) => {
        c.enqueue(new Uint8Array(640).fill(64));
        finish = () => c.close();
      },
    })));
    const speech = speakForPhone('Hello', agent, never)[Symbol.asyncIterator]();
    expect((await speech.next()).value).toHaveLength(640);
    finish();
    expect((await speech.next()).done).toBe(true);
  });

  it('keeps samples whole when pieces have odd lengths, and drops a WAV header', async () => {
    const samples = Buffer.alloc(2000);
    for (let i = 0; i < 1000; i++) samples.writeInt16LE((i % 50) * 100, i * 2);
    const expected = phoneClarity()(samples);
    const header = Buffer.alloc(44);
    header.write('RIFF');
    for (const pieces of [[samples.subarray(0, 333), samples.subarray(333, 1001), samples.subarray(1001)], [header.subarray(0, 10), header.subarray(10), samples]]) {
      vi.stubGlobal('fetch', async () => stream(...pieces));
      expect((await collect(speakForPhone('Hello', agent, never))).equals(expected)).toBe(true);
    }
  });

  it('makes the range that carries clarity on a phone louder than the low range', () => {
    expect(gainAt(300)).toBeCloseTo(0.6, 1);
    expect(gainAt(2500) / gainAt(300)).toBeGreaterThan(1.3);
  });
});

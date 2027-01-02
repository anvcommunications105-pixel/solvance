// @vitest-environment node
import express from 'express';
import http from 'http';
import jwt from 'jsonwebtoken';
import type { AddressInfo } from 'net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockDb } from '../../data/mockDb';
import { JWT_SECRET } from '../../middleware/auth';
import type { Role, User } from '../../types';
import type { AiCalls } from './calls';
import { createAiAgentsRouter } from './routes';
import { buildSystemPrompt } from './sarvam';
import { aiAgentStore, type AiVoiceAgent } from './store';

const body = { name: 'Asha', language: 'mr-IN', voiceGender: 'female', greeting: 'Namaskar' };

describe('AI voice agent configuration', () => {
  let server: http.Server;
  const startCall = vi.fn(async (_agent: AiVoiceAgent) => ({ id: 'aic-1' }));
  const api = async (id: string, method: string, path = '', data?: unknown) => {
    const u = mockDb.users.find((x) => x.id === id)!;
    const token = jwt.sign({ sub: u.id, role: u.role, name: u.name, email: u.email, agencyId: u.agencyId }, JWT_SECRET);
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/ai${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: data ? JSON.stringify(data) : undefined,
    });
    return { status: res.status, body: (await res.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
  };

  beforeEach(() => {
    const now = new Date().toISOString();
    mockDb.agencies = ['ag-1', 'ag-2'].map((id) => ({
      id, agencyName: id, contactEmail: '', contactPhone: '', maxSeats: 9, status: 'active',
      subscriptionStatus: 'active', createdAt: now, updatedAt: now,
    })) as typeof mockDb.agencies;
    const make = (id: string, role: Role, agencyId: string) =>
      ({ id, role, agencyId, name: id, email: `${id}@test.com`, active: true, team: '' }) as User;
    mockDb.users = [make('admin1', 'Agency Admin', 'ag-1'), make('admin2', 'Agency Admin', 'ag-2'), make('emp1', 'Employee', 'ag-1')];
    aiAgentStore.agents = [];
    startCall.mockClear();
    const app = express();
    app.use(express.json());
    app.use('/ai', createAiAgentsRouter({ callerIdFor: () => null, gsmState: () => null, start: startCall } as unknown as AiCalls));
    server = app.listen(0);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    return new Promise<void>((done) => server.close(() => done()));
  });

  it('creates, edits and deletes drafts', async () => {
    const created = await api('admin1', 'POST', '', body);
    expect(created.body.agent).toMatchObject({ agencyId: 'ag-1', status: 'draft' });
    const id = created.body.agent.id;
    expect((await api('admin1', 'PUT', `/${id}`, { ...body, name: 'Asha 2', status: 'published' })).body.agent).toMatchObject({ name: 'Asha 2', status: 'draft' });
    expect((await api('admin1', 'DELETE', `/${id}`)).status).toBe(200);
    expect(aiAgentStore.agents).toHaveLength(0);
  });

  it('offers only published agents of the own agency for calls, with just their id and name', async () => {
    const create = async (user: string, name: string) => (await api(user, 'POST', '', { ...body, name })).body.agent.id as string;
    const [zoya, asha, draft, other] = [
      await create('admin1', 'Zoya'), await create('admin1', 'Asha'), await create('admin1', 'Draft'), await create('admin2', 'Other'),
    ];
    const offered = async (user: string) => (await api(user, 'GET', '/callable')).body.agents;
    expect(await offered('admin1')).toEqual([]);

    for (const id of [zoya, asha]) expect((await api('admin1', 'POST', `/${id}/publish`)).body.agent.status).toBe('published');
    await api('admin2', 'POST', `/${other}/publish`);
    expect(await offered('admin1')).toEqual([{ id: asha, name: 'Asha' }, { id: zoya, name: 'Zoya' }]);
    expect(await offered('admin2')).toEqual([{ id: other, name: 'Other' }]);
    expect((await api('emp1', 'GET', '/callable')).status).toBe(403);
    expect((await api('admin2', 'POST', `/${draft}/publish`)).status).toBe(404);
    expect((await api('admin2', 'POST', `/${asha}/deactivate`)).status).toBe(404);

    // Renaming keeps an agent published.
    await api('admin1', 'PUT', `/${zoya}`, { ...body, name: 'Zoya 2' });
    await api('admin1', 'POST', `/${asha}/deactivate`);
    expect(await offered('admin1')).toEqual([{ id: zoya, name: 'Zoya 2' }]);
    await api('admin1', 'DELETE', `/${zoya}`);
    expect(await offered('admin1')).toEqual([]);

    await api('admin1', 'POST', `/${asha}/publish`);
    mockDb.agencies[0].status = 'suspended';
    mockDb.users.push({ ...mockDb.users[0], id: 'super', role: 'Super Admin', agencyId: null });
    expect(await offered('super')).toEqual([{ id: other, name: 'Other' }]);
  });

  it('calls with exactly the chosen agent, and only if it is published', async () => {
    vi.stubEnv('SARVAM_API_KEY', 'test-key');
    const first = (await api('admin1', 'POST', '', { ...body, maxDurationMin: 2 })).body.agent.id;
    const second = (await api('admin1', 'POST', '', { ...body, name: 'Ravi', language: 'hi-IN', voiceGender: 'male', voice: 'ratan_hi_recovery', greeting: 'Namaste', closing: 'Bye', instructions: 'Ask', knowledgeBase: 'Facts', maxDurationMin: 7 })).body.agent.id;
    const call = (id: string, user = 'admin1') => api(user, 'POST', `/${id}/call`, { phone: '+919812345678', consentConfirmed: true });
    expect((await call(second)).body.code).toBe('AGENT_NOT_ACTIVE');
    await api('admin1', 'POST', `/${first}/publish`);
    await api('admin1', 'POST', `/${second}/publish`);
    expect((await call(second, 'admin2')).status).toBe(404);
    expect((await call(second)).status).toBe(201);
    expect(startCall).toHaveBeenCalledTimes(1);
    expect(startCall.mock.calls[0][0]).toMatchObject({
      id: second, name: 'Ravi', language: 'hi-IN', voice: 'ratan', greeting: 'Namaste', closing: 'Bye', instructions: 'Ask', knowledgeBase: 'Facts', maxDurationMin: 7,
    });
    await api('admin1', 'POST', `/${second}/deactivate`);
    expect((await call(second)).body.code).toBe('AGENT_NOT_ACTIVE');
    expect(startCall).toHaveBeenCalledTimes(1);
  });

  it('names the field that is wrong, and accepts long instructions', async () => {
    const problem = async (data: object) => {
      const { status, body: answer } = await api('admin1', 'POST', '', { ...body, ...data });
      expect(status).toBe(400);
      return answer.error;
    };
    expect(await problem({ greeting: '  ' })).toBe('Greeting is empty. Please fill it in.');
    expect(await problem({ name: 'A' })).toBe('Agent name needs at least 2 characters.');
    expect(await problem({ greeting: 'x'.repeat(5001) })).toBe('Greeting is too long. At most 5,000 characters are possible.');
    expect(await problem({ instructions: 'x'.repeat(20_001) })).toBe('Instructions is too long. At most 20,000 characters are possible.');
    expect(await problem({ outcomes: ['x'.repeat(81)] })).toBe('Call outcomes is too long. At most 80 characters are possible for each one.');
    expect(await problem({ speechRate: 0 })).toBe('Speech rate: the lowest value is 0.5.');
    expect(await problem({ maxDurationMin: 31 })).toBe('Maximum call minutes: the highest value is 30.');
    expect(await problem({ language: 'xx' })).toBe('Language is missing or not valid.');
    const long = { objective: 'o'.repeat(3000), instructions: 'i'.repeat(20_000), greeting: 'g'.repeat(5000), rules: 'r'.repeat(10_000) };
    expect((await api('admin1', 'POST', '', { ...body, ...long })).status).toBe(201);
  });

  it('gives sales agents their own limits', () => {
    const agent = { ...body, kind: 'sales', instructions: 'Sell SIM cards', objective: '', knowledgeBase: '', rules: '', transferRules: '', followUpRules: '', closing: '', outcomes: [] } as unknown as AiVoiceAgent;
    const phone = { customerName: '' };
    const sales = buildSystemPrompt(agent, phone);
    expect(sales).toContain('a good time for a callback');
    expect(sales).toContain('Never ask for a password, OTP');
    expect(sales).not.toMatch(/You cannot book callbacks|a loan, a debt|पैसे भरलेत/);
    const collection = buildSystemPrompt({ ...agent, kind: undefined }, phone);
    expect(collection).toContain('You cannot book callbacks');
    for (const prompt of [sales, collection]) {
      expect(prompt).toContain('You are not a human.');
      expect(prompt).toContain('[END]');
    }
  });

  it('is limited to admins of the same agency', async () => {
    const { id } = (await api('admin1', 'POST', '', { ...body, agencyId: 'ag-2' })).body.agent;
    expect(aiAgentStore.agents[0].agencyId).toBe('ag-1');
    expect((await api('emp1', 'GET')).status).toBe(403);
    expect((await api('admin2', 'GET')).body.agents).toHaveLength(0);
    expect((await api('admin2', 'PUT', `/${id}`, body)).status).toBe(404);
    expect((await api('admin2', 'DELETE', `/${id}`)).status).toBe(404);
  });

  /** Replaces only api.sarvam.ai. These tests never contact Sarvam or spend credit. */
  const stubSarvam = (answer: (path: string, body: any) => Response) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    const realFetch = globalThis.fetch;
    const calls: { path: string; body: any }[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
    vi.stubEnv('SARVAM_API_KEY', 'test-key');
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (!String(url).startsWith('https://api.sarvam.ai')) return realFetch(url, init);
      const path = String(url).slice('https://api.sarvam.ai'.length);
      const body = init.body instanceof FormData ? Object.fromEntries(init.body) : JSON.parse(String(init.body));
      calls.push({ path, body });
      return answer(path, body);
    });
    return calls;
  };
  const talk = async (user: string, id: string, data: object) => {
    const u = mockDb.users.find((x) => x.id === user)!;
    const token = jwt.sign({ sub: u.id, role: u.role, name: u.name, email: u.email, agencyId: u.agencyId }, JWT_SECRET);
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/ai/${id}/talk`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    return { status: res.status, events: (await res.text()).trim().split('\n').map((l) => JSON.parse(l)) };
  };

  it('needs a Sarvam key and access to the agent to talk', async () => {
    vi.stubEnv('SARVAM_API_KEY', '');
    const { id } = (await api('admin1', 'POST', '', body)).body.agent;
    expect((await api('admin1', 'GET')).body.voiceReady).toBe(false);
    expect((await talk('admin1', id, {})).status).toBe(503);
    expect((await talk('admin2', id, {})).status).toBe(404);
    expect((await talk('emp1', id, {})).status).toBe(403);
  });

  it('greets, then answers speech sentence by sentence and in order', async () => {
    const calls = stubSarvam((path, sent) => {
      if (path === '/speech-to-text') return Response.json({ transcript: 'माझा हप्ता कधी आहे?' });
      if (path === '/text-to-speech') return Response.json({ audios: [`mp3:${sent.text}`] });
      const parts = ['मी स्वयंचलित ', 'सहाय्यक आहे. तुम्हाला', ' मदत हवी आहे का?'];
      return new Response(
        parts.map((content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`).join('') +
          'data: {"choices":[]}\n\ndata: [DONE]\n\n',
      );
    });
    const { id } = (await api('admin1', 'POST', '', body)).body.agent;

    expect((await talk('admin1', id, {})).events).toEqual([
      // This greeting does not say that it is automated, so that comes first, as in a real call.
      { type: 'reply', text: 'नमस्कार, हा एका स्वयंचलित एआय सहाय्यकाचा कॉल आहे.', audio: 'mp3:नमस्कार, हा एका स्वयंचलित एआय सहाय्यकाचा कॉल आहे.' },
      { type: 'reply', text: 'Namaskar', audio: 'mp3:Namaskar' },
      { type: 'done' },
    ]);

    const audio = Buffer.from('RIFF').toString('base64');
    const history = [{ role: 'assistant', content: 'Namaskar' }];
    expect((await talk('admin1', id, { audio, history })).events).toEqual([
      { type: 'heard', text: 'माझा हप्ता कधी आहे?' },
      { type: 'reply', text: 'मी स्वयंचलित सहाय्यक आहे.', audio: 'mp3:मी स्वयंचलित सहाय्यक आहे.' },
      { type: 'reply', text: 'तुम्हाला मदत हवी आहे का?', audio: 'mp3:तुम्हाला मदत हवी आहे का?' },
      { type: 'done' },
    ]);
    const chat = calls.find((c) => c.path === '/v2/chat/completions')!.body;
    expect(chat.messages.map((m: { role: string }) => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
    // The agent must see its own greeting, or it introduces itself again.
    expect(chat.messages[2].content).toBe('Namaskar');
    expect(calls.find((c) => c.path === '/speech-to-text')!.body.language_code).toBe('mr-IN');
  });

  it('explains a rejected key and used-up credit without leaking the response', async () => {
    let status = 403;
    stubSarvam(() => new Response('secret detail', { status }));
    const { id } = (await api('admin1', 'POST', '', body)).body.agent;
    expect((await talk('admin1', id, {})).events[0].error).toContain('rejected the API key');
    status = 402;
    const { events } = await talk('admin1', id, {});
    expect(events[0].error).toContain('credit is used up');
    expect(JSON.stringify(events)).not.toContain('secret detail');
  });

  it('speaks with the chosen voice and falls back to the default for the language', async () => {
    const calls = stubSarvam(() => Response.json({ audios: ['mp3'] }));
    const preview = (data: object) => api('admin1', 'POST', '/preview', { language: 'mr-IN', voiceGender: 'male', text: 'नमस्कार', ...data });
    expect((await preview({ voice: 'soham_mr_narration' })).body).toEqual({ audio: 'mp3' });
    expect((await preview({})).status).toBe(200);
    // Every voice speaks every language, so changing the language keeps it.
    expect((await preview({ language: 'hi-IN', voice: 'soham_mr_narration' })).status).toBe(200);
    expect(calls.map((c) => c.body.speaker)).toEqual(['soham', 'ratan', 'soham']);
    expect((await preview({ voice: 'unknown' })).status).toBe(400);
    expect((await api('emp1', 'POST', '/preview', { text: 'x' })).status).toBe(403);
  });

  it('reports each engine part honestly when one fails', async () => {
    stubSarvam((path) => {
      if (path === '/text-to-speech') return Response.json({ audios: ['bXAz'] });
      if (path === '/speech-to-text') return new Response('', { status: 500 });
      return new Response('data: {"choices":[{"delta":{"content":"नमस्कार"}}]}\n\ndata: [DONE]\n\n');
    });
    const { body: result } = await api('admin1', 'POST', '/check');
    expect(result.steps.map((s: { ok: boolean }) => s.ok)).toEqual([true, false, true]);
  });
});

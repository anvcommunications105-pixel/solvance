// @vitest-environment node
import express from 'express';
import http from 'http';
import type { AddressInfo } from 'net';
import { Server as SocketIOServer } from 'socket.io';
import { io as connectSocket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { mockDb } from '../../data/mockDb';
import type { User } from '../../types';
import type { TelephonyProvider } from '../provider';
import { telephonyStore } from '../store';
import type { TelephonyCallRecord } from '../types';
import { createVobizWebhookRouter } from '../webhooks';
import { AiCalls, aiNotesFor } from './calls';
import { decodeCallerAudio, openingLines } from './phoneCall';
import { aiAgentStore, AiVoiceAgent } from './store';

const agent = {
  id: 'aia-1', agencyId: 'ag-1', name: 'Asha', language: 'en-IN', voiceGender: 'female', speechRate: 1,
  objective: '', instructions: '', greeting: 'Am I speaking to Ravi?', closing: '', knowledgeBase: '', rules: '',
  transferRules: '', followUpRules: '', outcomes: ['PTP', 'OPT_OUT'], maxDurationMin: 5, status: 'draft', updatedAt: '', updatedBy: '',
} as AiVoiceAgent;
const user = { id: 'admin1', role: 'Super Admin', name: 'Admin', agencyId: null } as unknown as User;
const PHONE = '+919812345678';

describe('AI phone calls through Vobiz', () => {
  let server: http.Server;
  let io: SocketIOServer;
  let calls: AiCalls;
  let base: string;
  let replies: string[];
  let summary: { summary: string; outcome: string | null; evidence: string | null };
  let prompts: string[];
  let hears: string;
  const heardSeconds: number[] = [];
  const placeCall = vi.fn();
  const hangup = vi.fn(async () => undefined);
  const saved = { compliance: { ...telephonyStore.compliance }, wallet: telephonyStore.walletBalanceInr, numbers: telephonyStore.numbers };

  beforeEach(async () => {
    Object.assign(telephonyStore.compliance, {
      dialMode: 'live', outboundKillSwitch: false, callingHoursStart: '00:00', callingHoursEnd: '23:59', testAllowList: [], minWalletBalanceInr: 0,
    });
    telephonyStore.walletBalanceInr = 500;
    telephonyStore.numbers = [{ id: 'n1', number: '+918012345678', label: '', active: true, isDefault: true }] as typeof telephonyStore.numbers;
    telephonyStore.calls = [];
    telephonyStore.recentCallTimestamps = [];
    telephonyStore.dndList.clear();
    telephonyStore.processedEvents.clear();
    mockDb.accounts = [];
    mockDb.assignedNumbers = [];
    aiAgentStore.calls = [];
    replies = [];
    prompts = [];
    hears = 'Yes, speaking';
    summary = { summary: 'The customer agreed to pay.', outcome: 'PTP', evidence: 'Yes' };
    placeCall.mockReset().mockImplementation(async (input: { from: string; to: string }) => {
      const record = {
        id: 'tcall-1', callUuid: 'uuid-1', vobizCallUuid: 'uuid-1', direction: 'outbound', from: input.from, to: input.to,
        maskedTo: '', maskedFrom: '', status: 'dialing', startedAt: new Date().toISOString(), durationSec: 0, billsec: 0, costInr: 0, recordingReady: false,
      } as TelephonyCallRecord;
      telephonyStore.calls.unshift(record);
      return record;
    });
    hangup.mockClear();
    vi.stubEnv('PUBLIC_BASE_URL', 'https://example.test');
    vi.stubEnv('VOBIZ_WEBHOOK_SECRET', 'hook');
    vi.stubEnv('SARVAM_API_KEY', 'test-key');
    const realFetch = globalThis.fetch;
    // Replaces only api.sarvam.ai. These tests never contact Sarvam or Vobiz.
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (!String(url).startsWith('https://api.sarvam.ai')) return realFetch(url, init);
      if (url.includes('text-to-speech')) return Response.json({ audios: [Buffer.alloc(8000).toString('base64')] });
      if (url.includes('speech-to-text')) {
        heardSeconds.push(((init.body as FormData).get('file') as File).size / 32_000);
        return Response.json({ transcript: hears });
      }
      const body = JSON.parse(String(init.body));
      if (!body.stream) return Response.json({ choices: [{ message: { content: JSON.stringify(summary) } }] });
      prompts.push(body.messages[0].content);
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: replies.shift() ?? 'Thank you for telling me.' } }] })}\n\ndata: [DONE]\n\n`);
    });

    const app = express();
    server = http.createServer(app);
    io = new SocketIOServer(server);
    calls = new AiCalls({ placeCall, hangup } as unknown as TelephonyProvider, io);
    calls.attach(server);
    app.use('/webhooks/vobiz', createVobizWebhookRouter(io, undefined, calls));
    await new Promise<void>((done) => server.listen(0, done));
    base = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    for (const c of aiAgentStore.calls) await calls.end(c.id);
    Object.assign(telephonyStore.compliance, saved.compliance);
    telephonyStore.walletBalanceInr = saved.wallet;
    telephonyStore.numbers = saved.numbers;
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await io.close();
  });

  const webhook = async (url: string, body: Record<string, string> = {}) => {
    const { pathname, search } = new URL(url);
    return (await fetch(`http://${base}${pathname}${search}`, { method: 'POST', body: new URLSearchParams({ CallUUID: 'uuid-1', ...body }) })).text();
  };
  const mediaUrl = (xml: string) => xml.match(/wss:\/\/example\.test(\/ai-media\?token=[0-9a-f]+)</)![1];

  /** Stands in for Vobiz on the audio connection. */
  const connect = async (path: string, confirmPlayback = true) => {
    const ws = new WebSocket(`ws://${base}${path}`);
    const received: any[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
    const phone = { ws, received, confirmPlayback, closed: false };
    ws.on('close', () => (phone.closed = true));
    ws.on('message', (raw) => {
      const message = JSON.parse(raw.toString());
      received.push(message);
      if (message.event === 'checkpoint' && phone.confirmPlayback) ws.send(JSON.stringify({ event: 'playedStream', name: message.name }));
      if (message.event === 'stop') ws.close();
    });
    await new Promise((done, fail) => ws.on('open', done).on('error', fail));
    ws.send(JSON.stringify({ event: 'start', start: { callId: 'uuid-1', streamId: 's1', mediaFormat: { encoding: 'audio/x-l16', sampleRate: 16000 } } }));
    const media = (level: number, ms: number) => {
      const frame = Buffer.from(new Int16Array(320).fill(level).buffer).toString('base64');
      for (let t = 0; t < ms; t += 20) ws.send(JSON.stringify({ event: 'media', media: { payload: frame } }));
    };
    const speak = () => {
      media(6000, 500);
      media(0, 900);
    };
    return Object.assign(phone, { media, speak });
  };
  const answered = async (confirmPlayback = true) => {
    const call = await calls.start(agent, user, '9812345678');
    const xml = await webhook(placeCall.mock.calls[0][0].answerUrl);
    const path = mediaUrl(xml);
    const phone = await connect(path, confirmPlayback);
    return { call, xml, path, phone };
  };
  const until = (check: () => void) => vi.waitFor(check, { timeout: 4000, interval: 20 });
  const said = (c: { transcript: { role: string; content: string }[] }) => c.transcript.map((l) => `${l.role}: ${l.content}`);

  it('announces an automated call, talks, hangs up and stores a summary without broadcasting the text', async () => {
    const emitted = vi.spyOn(io, 'emit');
    replies = ['Thank you. Goodbye. [END]'];
    const { call, xml, phone } = await answered();
    expect(placeCall.mock.calls[0][0]).toMatchObject({ from: '+918012345678', to: PHONE, timeLimitSec: 360 });
    expect(xml).toContain('<Stream bidirectional="true"');
    expect(xml).not.toContain('<Record');
    await until(() => expect(said(call)).toEqual(['assistant: Hello, this is an AI assistant speaking.', 'assistant: Am I speaking to Ravi?']));
    expect(telephonyStore.calls[0]).toMatchObject({ status: 'in-progress', aiCall: true, legType: 'outbound_ai' });
    await until(() => expect(phone.received.filter((m) => m.event === 'checkpoint')).toHaveLength(2));
    const audio = phone.received.find((m) => m.event === 'playAudio');
    expect(audio).toMatchObject({ streamId: 's1', media: { contentType: 'audio/x-l16', sampleRate: 16000 } });
    expect(Buffer.from(audio.media.payload, 'base64')).toHaveLength(640);

    await new Promise((r) => setTimeout(r, 50));
    phone.speak();
    await until(() => expect(call.status).toBe('ended'));
    expect(call.endReason).toBe('completed');
    expect(said(call).slice(2).join(' ')).toMatch(/^user: Yes, speaking assistant: Thank you\./);
    expect(said(call).join()).not.toContain('[END]');
    expect(phone.received.at(-1)).toEqual({ event: 'stop', streamId: 's1' });
    await until(() => expect(call.outcome).toBe('PTP'));
    expect(aiNotesFor(telephonyStore.calls[0])).toContain('The customer agreed to pay. Outcome: PTP.');
    expect(JSON.stringify(emitted.mock.calls)).not.toMatch(/Yes, speaking|agreed to pay/);
  });

  it('stops talking when the customer interrupts and forgets what was not heard', async () => {
    replies = ['This is the first sentence. This is the second sentence.'];
    const { call, phone } = await answered();
    await until(() => expect(call.transcript).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 50));
    phone.confirmPlayback = false;
    phone.speak();
    await until(() => expect(call.transcript).toHaveLength(5));
    // Speech right at the start of the answer would count as the rest of the customer's sentence.
    await new Promise((r) => setTimeout(r, 1550));
    phone.media(12000, 600);
    await until(() => expect(phone.received.at(-1)).toEqual({ event: 'clearAudio', streamId: 's1' }));
    expect(said(call).at(-1)).toBe('assistant: This is the first sentence.');
  });

  it('joins a sentence that the customer said with a pause in it', async () => {
    const { call, phone } = await answered();
    await until(() => expect(call.transcript).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 50));
    heardSeconds.length = 0;
    phone.confirmPlayback = false;
    phone.speak();
    await until(() => expect(call.transcript).toHaveLength(4));
    phone.speak();
    await until(() => expect(heardSeconds).toHaveLength(2));
    await until(() => expect(call.transcript).toHaveLength(4));
    // One answer to one sentence, recognised again from both parts.
    expect(said(call).filter((l) => l.startsWith('user'))).toHaveLength(1);
    expect(heardSeconds[1]).toBeGreaterThan(heardSeconds[0] * 1.5);
  });

  it('takes what is said after a finished answer as something new', async () => {
    const { call, phone } = await answered();
    await until(() => expect(call.transcript).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 50));
    heardSeconds.length = 0;
    phone.speak();
    await until(() => expect(call.transcript).toHaveLength(4));
    await new Promise((r) => setTimeout(r, 50));
    phone.speak();
    await until(() => expect(call.transcript).toHaveLength(6));
    expect(heardSeconds[1]).toBeCloseTo(heardSeconds[0], 0);
  });

  it('goes on talking when it was interrupted by a noise', async () => {
    replies = ['This is a long answer.'];
    const { call, phone } = await answered();
    await until(() => expect(call.transcript).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 50));
    phone.confirmPlayback = false;
    phone.speak();
    await until(() => expect(call.transcript).toHaveLength(4));
    await new Promise((r) => setTimeout(r, 1550));
    hears = '';
    phone.media(12000, 600);
    phone.media(0, 900);
    await until(() => expect(said(call).filter((l) => l === 'assistant: This is a long answer.')).toHaveLength(2));
  });

  it('does not let the customer talk over the automated call notice', async () => {
    const { call, phone } = await answered(false);
    await until(() => expect(call.transcript).toHaveLength(2));
    phone.speak();
    await new Promise((r) => setTimeout(r, 150));
    expect(phone.received.some((m) => m.event === 'clearAudio')).toBe(false);
    expect(call.transcript).toHaveLength(2);
  });

  it('asks a silent customer once and then hangs up', async () => {
    const { call, phone } = await answered();
    await until(() => expect(call.transcript).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 50));
    phone.media(0, 10_200);
    await until(() => expect(said(call)).toContain('assistant: Are you still there?'));
    await new Promise((r) => setTimeout(r, 50));
    phone.media(0, 10_200);
    await until(() => expect(call).toMatchObject({ status: 'ended', endReason: 'no_response' }));
  });

  it('gives the customer name to the agent and tells it to confirm identity first', async () => {
    mockDb.accounts = [
      { id: 'x', agencyId: 'ag-2', phone: PHONE, customerName: 'Other Agency' },
      { id: 'a', agencyId: 'ag-1', phone: PHONE, customerName: 'Ravi Patil' },
    ] as typeof mockDb.accounts;
    const { call, phone } = await answered();
    await until(() => expect(call.transcript).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 50));
    phone.speak();
    await until(() => expect(prompts).toHaveLength(1));
    expect(prompts[0]).toContain('ask once whether you are speaking to Ravi Patil');
    expect(prompts[0]).toContain('do not say that the call is about a loan');
    expect(prompts[0]).not.toContain('Other Agency');
  });

  it('accepts call audio only once, with the right token, and leaves Socket.IO working', async () => {
    await expect(connect(`/ai-media?token=${'0'.repeat(64)}`)).rejects.toThrow('401');
    await expect(connect('/ai-media?token=')).rejects.toThrow('401');
    const { path } = await answered();
    await expect(connect(path)).rejects.toThrow('401');
    await expect(connect('/ai-media?token=')).rejects.toThrow('401');
    const client = connectSocket(`http://${base}`, { transports: ['websocket'] });
    await new Promise((done, fail) => client.on('connect', () => done(null)).on('connect_error', fail));
    client.close();
  });

  it('runs one call at a time and can be ended by staff', async () => {
    const { call, phone } = await answered();
    await expect(calls.start(agent, user, '9812345679')).rejects.toMatchObject({ code: 'AI_CALL_ACTIVE' });
    await calls.end(call.id);
    expect(hangup).toHaveBeenCalledWith('uuid-1');
    expect(call).toMatchObject({ status: 'ended', endReason: 'ended_by_staff' });
    await until(() => expect(phone.closed).toBe(true));
  });

  it('tells an unanswered call from one that Vobiz answered without audio', async () => {
    const first = await calls.start(agent, user, PHONE);
    await webhook(placeCall.mock.calls[0][0].hangupUrl);
    expect(first).toMatchObject({ status: 'ended', endReason: 'no_answer' });
    telephonyStore.calls = [];
    const second = await calls.start(agent, user, PHONE);
    await webhook(placeCall.mock.calls[1][0].answerUrl);
    await webhook(placeCall.mock.calls[1][0].hangupUrl);
    expect(second.endReason).toBe('audio_not_connected');
    expect(await webhook(placeCall.mock.calls[1][0].answerUrl)).not.toContain('<Stream');
  });

  it('hangs up when Vobiz connects but never starts the audio', async () => {
    const call = await calls.start(agent, user, PHONE);
    const path = mediaUrl(await webhook(placeCall.mock.calls[0][0].answerUrl));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const ws = new WebSocket(`ws://${base}${path}`);
    await new Promise((done) => ws.on('open', done));
    await vi.advanceTimersByTimeAsync(10_000);
    vi.useRealTimers();
    await until(() => expect(call).toMatchObject({ status: 'ended', endReason: 'audio_not_connected' }));
    expect(hangup).toHaveBeenCalledWith('uuid-1');
  });

  it('blocks calls that are not allowed, before contacting Vobiz', async () => {
    telephonyStore.dndList.add(PHONE);
    await expect(calls.start(agent, user, PHONE)).rejects.toMatchObject({ code: 'DNC_WARNING' });
    telephonyStore.dndList.clear();
    Object.assign(telephonyStore.compliance, { enforceCallingHours: false, callingHoursStart: '00:00', callingHoursEnd: '00:00' });
    vi.useFakeTimers({ now: new Date('2026-05-05T12:00:00+05:30'), toFake: ['Date'] });
    await expect(calls.start(agent, user, PHONE)).rejects.toMatchObject({ code: 'CALLING_HOURS' });
    vi.useRealTimers();
    await expect(calls.start(agent, { ...user, role: 'Agency Admin' } as User, PHONE)).rejects.toMatchObject({ code: 'CALLER_ID_REQUIRED' });
    vi.stubEnv('PUBLIC_BASE_URL', 'http://localhost:3000');
    await expect(calls.start(agent, user, PHONE)).rejects.toMatchObject({ code: 'PUBLIC_URL_REQUIRED' });
    expect(placeCall).not.toHaveBeenCalled();
  });

  it('adds a customer who opts out to the do-not-call list', async () => {
    summary = { summary: 'The customer asked not to be called.', outcome: 'OPT_OUT', evidence: 'Do not call me' };
    replies = ['Understood, goodbye. [END]'];
    const { call, phone } = await answered();
    await until(() => expect(call.transcript).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 50));
    phone.speak();
    await until(() => expect(telephonyStore.dndList.has(PHONE)).toBe(true));
  });

  it('drops an outcome that the customer never said', async () => {
    summary = { summary: 'The customer asked who is calling.', outcome: 'OPT_OUT', evidence: null };
    replies = ['Goodbye for now. [END]'];
    const { call, phone } = await answered();
    await until(() => expect(call.transcript).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 50));
    phone.speak();
    await until(() => expect(call.summary).toBe('The customer asked who is calling.'));
    expect(call.outcome).toBeNull();
    expect(telephonyStore.dndList.size).toBe(0);
  });

  it('decodes each audio format Vobiz can send', () => {
    const l16 = Buffer.from(new Int16Array([0, 16384, -16384, 0]).buffer).toString('base64');
    expect([...decodeCallerAudio(l16, 'audio/x-l16', 16000)]).toEqual([0, 0.5, -0.5, 0]);
    expect(decodeCallerAudio(l16, 'audio/x-l16', 8000)).toHaveLength(8);
    const mulaw = decodeCallerAudio(Buffer.from([0xff, 0x80, 0x00]).toString('base64'), 'audio/x-mulaw', 16000);
    expect(mulaw[0]).toBeCloseTo(0);
    expect(mulaw[1]).toBeCloseTo(0.98, 2);
    expect(mulaw[2]).toBeCloseTo(-0.98, 2);
  });

  it('does not repeat the notice when the greeting already has it', () => {
    expect(openingLines(agent)).toHaveLength(2);
    expect(openingLines({ ...agent, greeting: 'Hello, I am an automated assistant.' })).toHaveLength(1);
    expect(openingLines({ ...agent, language: 'mr-IN', greeting: 'मी स्वयंचलित सहाय्यक आहे.' })).toHaveLength(1);
    // A long pasted greeting: the customer can speak after the first line.
    expect(openingLines({ ...agent, greeting: '* "Hello Sir! I am an AI assistant of ABC.\n\nWe have new offers. Is this a good time?"' })).toEqual([
      'Hello Sir! I am an AI assistant of ABC.',
      'We have new offers. Is this a good time?',
    ]);
    // Said too late in the greeting, so it comes first.
    const late = openingLines({ ...agent, greeting: `${'We have many offers for you. '.repeat(40)}I am an automated assistant.` });
    expect(late[0]).toContain('AI assistant');
    expect(late.length).toBeGreaterThan(2);
    expect(Math.max(...late.map((l) => l.length))).toBeLessThanOrEqual(600);
  });
});

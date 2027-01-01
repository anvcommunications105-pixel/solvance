// @vitest-environment node
import express from 'express';
import http from 'http';
import jwt from 'jsonwebtoken';
import type { AddressInfo } from 'net';
import type { Server as SocketIOServer } from 'socket.io';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockDb } from '../../data/mockDb';
import { applySnapshotToMemory, snapshotDatabase } from '../../data/persistence';
import { JWT_SECRET } from '../../middleware/auth';
import type { Role, User } from '../../types';
import type { TelephonyProvider } from '../provider';
import { telephonyStore } from '../store';
import { AiCalls } from './calls';
import { createDograhWebhookRouter } from './dograhCalls';
import { createAiAgentsRouter } from './routes';
import { AiCallRecord, aiAgentStore, AiVoiceAgent } from './store';

/* eslint-disable @typescript-eslint/no-explicit-any */
const PHONE = '+919812345678';
const SECRET = 's'.repeat(40);
const UUID = '11111111-1111-4111-8111-111111111111';
const RUN = 4321;
const portOf = (s: http.Server) => (s.address() as AddressInfo).port;

describe('AI calls through Dograh (mocked Dograh server)', () => {
  let app: http.Server;
  let dograh: http.Server;
  let starts: { headers: http.IncomingHttpHeaders; path: string; body: any }[];
  let answerStart: (res: express.Response) => unknown;
  let answerTranscript: (res: express.Response) => unknown;
  let calls: AiCalls;
  const emit = vi.fn();
  const placeCall = vi.fn();
  const saved = { compliance: { ...telephonyStore.compliance }, wallet: telephonyStore.walletBalanceInr, numbers: telephonyStore.numbers };

  beforeEach(async () => {
    const now = new Date().toISOString();
    Object.assign(telephonyStore.compliance, {
      dialMode: 'live', outboundKillSwitch: false, callingHoursStart: '00:00', callingHoursEnd: '23:59', testAllowList: [], minWalletBalanceInr: 0,
    });
    telephonyStore.walletBalanceInr = 500;
    telephonyStore.numbers = [{ id: 'n1', number: '+918012345678', label: '', active: true, isDefault: true }] as typeof telephonyStore.numbers;
    telephonyStore.calls = [];
    telephonyStore.recentCallTimestamps = [];
    telephonyStore.dndList.clear();
    mockDb.agencies = ['ag-1', 'ag-2'].map((id) => ({
      id, agencyName: `Agency ${id}`, contactEmail: '', contactPhone: '', maxSeats: 9, status: 'active',
      subscriptionStatus: 'active', createdAt: now, updatedAt: now,
    })) as typeof mockDb.agencies;
    const make = (id: string, role: Role, agencyId: string | null) =>
      ({ id, role, agencyId, name: id, email: `${id}@test.com`, active: true, team: '' }) as User;
    mockDb.users = [make('root', 'Super Admin', null), make('admin1', 'Agency Admin', 'ag-1'), make('admin2', 'Agency Admin', 'ag-2')];
    mockDb.assignedNumbers = [];
    mockDb.followUpTasks = [];
    mockDb.accounts = [
      { id: 'other', agencyId: 'ag-2', phone: PHONE, customerName: 'Other Agency', accountNumber: 'LN9999', overdueAmount: 1 },
      { id: 'acc', agencyId: 'ag-1', phone: PHONE, customerName: 'Ravi Patil', accountNumber: 'LN001234', overdueAmount: 7500, agentId: 'emp', agentName: 'Emp', disposition: 'NEW' },
    ] as unknown as typeof mockDb.accounts;
    aiAgentStore.calls = [];
    aiAgentStore.agents = [{
      id: 'aia-1', agencyId: 'ag-1', name: 'Asha', language: 'en-IN', voiceGender: 'female', speechRate: 1, objective: '', instructions: '',
      greeting: 'Am I speaking to the account holder?', closing: '', knowledgeBase: '', rules: '', transferRules: '', followUpRules: '',
      outcomes: ['PTP', 'PAID', 'OPT_OUT'], maxDurationMin: 5, status: 'draft', updatedAt: '', updatedBy: '', engine: 'dograh', dograhWorkflowUuid: UUID,
    } as AiVoiceAgent];
    emit.mockClear();
    placeCall.mockReset();

    starts = [];
    answerStart = (res) => res.json({ status: 'initiated', workflow_run_id: RUN, workflow_run_name: 'WR-API-1' });
    answerTranscript = (res) => res.redirect('/voice-audio/transcript.txt?sig=1');
    const fake = express();
    fake.use(express.json());
    fake.get('/api/v1/health', (_req, res) => void res.json({ status: 'ok' }));
    fake.post('/api/v1/public/agent/workflow/:uuid', (req, res) => {
      starts.push({ headers: req.headers, path: req.path, body: req.body });
      answerStart(res);
    });
    fake.get('/api/v1/public/download/workflow/:token/transcript', (_req, res) => void answerTranscript(res));
    fake.get('/voice-audio/transcript.txt', (_req, res) =>
      void res.send('[2027-01-01T10:00:00+00:00] assistant: Hello\n[2027-01-01T10:00:02+00:00] user: Yes\nspeaking\n'));
    dograh = fake.listen(0, '127.0.0.1');

    calls = new AiCalls({ placeCall, hangup: vi.fn() } as unknown as TelephonyProvider, { emit } as unknown as SocketIOServer);
    const solvance = express();
    solvance.use(express.json());
    solvance.use('/hook', createDograhWebhookRouter());
    solvance.use('/ai', createAiAgentsRouter(calls));
    app = solvance.listen(0, '127.0.0.1');
    await Promise.all([app, dograh].map((s) => s.listening || new Promise((done) => s.once('listening', done))));

    vi.stubEnv('DOGRAH_ENABLED', 'true');
    vi.stubEnv('DOGRAH_BASE_URL', `http://127.0.0.1:${portOf(dograh)}`);
    vi.stubEnv('DOGRAH_API_KEY', 'dg_secret_key');
    vi.stubEnv('DOGRAH_TELEPHONY_CONFIG_ID', '7');
    vi.stubEnv('DOGRAH_WEBHOOK_SECRET', SECRET);
    vi.stubEnv('SARVAM_API_KEY', '');
    vi.stubEnv('PUBLIC_BASE_URL', 'https://example.test');
  });
  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    Object.assign(telephonyStore.compliance, saved.compliance);
    telephonyStore.walletBalanceInr = saved.wallet;
    telephonyStore.numbers = saved.numbers;
    for (const s of [app, dograh]) {
      s.closeAllConnections();
      await new Promise((done) => s.close(done));
    }
  });

  const request = async (method: string, path: string, headers: Record<string, string>, data?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${portOf(app)}${path}`, {
      method, headers: { 'Content-Type': 'application/json', ...headers }, body: data ? JSON.stringify(data) : undefined,
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  const api = (id: string, method: string, path: string, data?: unknown) => {
    const u = mockDb.users.find((x) => x.id === id)!;
    const token = jwt.sign({ sub: u.id, role: u.role, name: u.name, email: u.email, agencyId: u.agencyId }, JWT_SECRET);
    return request(method, `/ai${path}`, { Authorization: `Bearer ${token}` }, data);
  };
  const dial = (data: object = {}) => api('root', 'POST', '/aia-1/call', { phone: '9812345678', consentConfirmed: true, ...data });
  const hook = (data: object, path = '', secret = SECRET) => request('POST', `/hook${path}`, { Authorization: `Bearer ${secret}` }, data);
  /** As Dograh renders the payload template from the setup guide. */
  const result = (data: object = {}) => ({
    solvance_call_id: aiAgentStore.calls[0]?.id, workflow_run_id: String(RUN), call_status: 'user_hangup', call_disposition: 'PTP',
    duration_seconds: '42.5', summary: 'Will pay on Friday.', transcript_url: `http://127.0.0.1:${portOf(dograh)}/api/v1/public/download/workflow/tok-1/transcript`,
    ...data,
  });

  it('starts one call with only the needed data and saves the run ID', async () => {
    const res = await dial();
    expect(res.status).toBe(201);
    expect(res.body.call).toMatchObject({ engine: 'dograh', dograhRunId: RUN, status: 'dialing' });
    expect(starts).toHaveLength(1);
    expect(starts[0].headers['x-api-key']).toBe('dg_secret_key');
    expect(starts[0].path).toBe(`/api/v1/public/agent/workflow/${UUID}`);
    expect(starts[0].body).toEqual({
      phone_number: PHONE,
      telephony_configuration_id: 7,
      initial_context: {
        solvance_call_id: res.body.call.id, customer_name: 'Ravi Patil', agency_name: 'Agency ag-1',
        greeting_override: { type: 'text', text: 'Hello, this is a call from an automated AI assistant. Am I speaking to the account holder?' },
      },
    });
    expect(JSON.stringify(res.body)).not.toMatch(/9812345678|dg_secret_key|identityTries/);
    expect(placeCall).not.toHaveBeenCalled();
  });

  it.each<[string, string, () => void]>([
    ['do-not-call list', 'DNC_WARNING', () => telephonyStore.dndList.add(PHONE)],
    ['do-not-call list when its setting is off', 'DNC_WARNING', () => { telephonyStore.compliance.enforceDnd = false; telephonyStore.dndList.add(PHONE); }],
    ['calling hours', 'CALLING_HOURS', () => { Object.assign(telephonyStore.compliance, { enforceCallingHours: false, callingHoursStart: '00:00', callingHoursEnd: '00:00' }); vi.useFakeTimers({ now: new Date('2026-05-05T12:00:00+05:30'), toFake: ['Date'] }); }],
    ['no number for the user', 'CALLER_ID_REQUIRED', () => { telephonyStore.numbers = []; vi.stubEnv('VOBIZ_CALLER_ID', ''); }],
    ['number routing', 'ROUTE_NOT_CONFIGURED', () => { mockDb.agencyVoiceConfigs = [{ agencyId: 'ag-1', providerRoute: 'jiobusiness_sip', lenderPolicies: [] }] as any; }],
    ['wallet limit', 'INSUFFICIENT_BALANCE', () => { telephonyStore.walletBalanceInr = 1; telephonyStore.compliance.minWalletBalanceInr = 50; }],
    ['kill switch', 'KILL_SWITCH', () => { telephonyStore.compliance.outboundKillSwitch = true; }],
    ['test mode', 'TEST_MODE_BLOCKED', () => { telephonyStore.compliance.dialMode = 'test'; }],
    ['switched off', 'DOGRAH_DISABLED', () => vi.stubEnv('DOGRAH_ENABLED', 'false')],
    ['short webhook secret', 'DOGRAH_NOT_CONFIGURED', () => vi.stubEnv('DOGRAH_WEBHOOK_SECRET', 'short')],
    ['missing phone setup', 'DOGRAH_NOT_CONFIGURED', () => vi.stubEnv('DOGRAH_TELEPHONY_CONFIG_ID', '')],
    ['address without https', 'DOGRAH_NOT_CONFIGURED', () => vi.stubEnv('DOGRAH_BASE_URL', 'http://voice.example.com')],
  ])('blocks a call before contacting Dograh: %s', async (_name, code, arrange) => {
    const configs = mockDb.agencyVoiceConfigs;
    try {
      arrange();
      expect((await dial()).body.code).toBe(code);
      expect(starts).toHaveLength(0);
      expect(aiAgentStore.calls).toHaveLength(0);
    } finally {
      mockDb.agencyVoiceConfigs = configs;
    }
  });

  it('needs consent and allows one AI call at a time, across both engines', async () => {
    expect((await dial({ consentConfirmed: false })).status).toBe(400);
    expect(starts).toHaveLength(0);
    await dial();
    expect((await dial({ phone: '9812345679' })).body.code).toBe('AI_CALL_ACTIVE');
    await expect(calls.start({ ...aiAgentStore.agents[0], engine: undefined }, mockDb.users[0], '9812345679')).rejects.toMatchObject({ code: 'AI_CALL_ACTIVE' });
    expect(starts).toHaveLength(1);
    expect(placeCall).not.toHaveBeenCalled();
  });

  it('blocks a Dograh call while a built-in call runs, and built-in calls still go to Vobiz', async () => {
    placeCall.mockResolvedValue({ callUuid: 'u1', from: '+918012345678', to: PHONE, status: 'dialing', startedAt: new Date().toISOString() });
    const call = await calls.start({ ...aiAgentStore.agents[0], engine: undefined, dograhWorkflowUuid: undefined }, mockDb.users[0], PHONE);
    expect(placeCall).toHaveBeenCalledTimes(1);
    expect((await dial({ phone: '9812345679' })).body.code).toBe('AI_CALL_ACTIVE');
    expect(starts).toHaveLength(0);
    await calls.end(call.id);
  });

  it.each([[401, 'DOGRAH_AUTH_FAILED'], [404, 'DOGRAH_NOT_FOUND'], [429, 'DOGRAH_BUSY'], [400, 'DOGRAH_REFUSED'], [302, 'DOGRAH_REFUSED']])(
    'frees the line when Dograh refuses with %i, without retrying', async (status, code) => {
      answerStart = (res) => res.status(status).set('Location', '/elsewhere').json({ detail: 'internal detail' });
      const res = await dial();
      expect(res.body.code).toBe(code);
      expect(JSON.stringify(res.body)).not.toContain('internal detail');
      expect(starts).toHaveLength(1);
      expect(aiAgentStore.calls).toHaveLength(0);
    });

  it('says so when the Dograh server is down', async () => {
    await new Promise((done) => dograh.close(done));
    expect((await dial()).body).toMatchObject({ code: 'DOGRAH_UNREACHABLE' });
    expect(aiAgentStore.calls).toHaveLength(0);
    expect((await api('root', 'GET', '/dograh-status')).body.ready).toBe(false);
  });

  it.each(['error', 'timeout'])('keeps the line blocked when the phone may be ringing: %s', async (kind) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    if (kind === 'error') answerStart = (res) => res.status(502).json({});
    else {
      answerStart = () => undefined;
      vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
        const c = new AbortController();
        setTimeout(() => c.abort(new DOMException('late', 'TimeoutError')), 200);
        return c.signal;
      });
    }
    const res = await dial();
    expect(res.status).toBe(201);
    expect(res.body.call).toMatchObject({ status: 'dialing', endReason: 'start_not_confirmed' });
    expect((await dial()).body.code).toBe('AI_CALL_ACTIVE');
    expect(starts).toHaveLength(1);
    expect((await hook(result({ transcript_url: '' }))).status).toBe(200);
    expect(aiAgentStore.calls[0]).toMatchObject({ status: 'ended', dograhRunId: RUN, outcome: 'PTP' });
  });

  it('asks Dograh to send a result again that arrives before the start is answered', async () => {
    let early: number | undefined;
    answerStart = async (res) => {
      early = (await hook(result())).status;
      res.json({ status: 'initiated', workflow_run_id: RUN, workflow_run_name: 'x' });
    };
    await dial();
    expect(early).toBe(425);
    expect((await hook(result())).status).toBe(200);
  });

  it('saves the result and transcript without broadcasting them', async () => {
    await dial();
    expect((await hook(result())).body).toEqual({ ok: true, duplicate: false });
    const { call } = (await api('admin1', 'GET', `/calls/${aiAgentStore.calls[0].id}`)).body;
    expect(call).toMatchObject({ status: 'ended', endReason: 'customer_hung_up', outcome: 'PTP', summary: 'Will pay on Friday.' });
    expect(Date.parse(call.endedAt) - Date.parse(call.answeredAt)).toBe(42_500);
    expect(call.transcript).toEqual([
      { role: 'assistant', content: 'Hello', at: '2027-01-01T10:00:00.000Z' },
      { role: 'user', content: 'Yes\nspeaking', at: '2027-01-01T10:00:02.000Z' },
    ]);
    expect(call).not.toHaveProperty('dograh');
    expect(emit).not.toHaveBeenCalled();
    expect((await dial()).status).toBe(201);
  });

  it('refuses a wrong secret, a wrong run and a call that does not exist', async () => {
    await dial();
    expect((await hook(result(), '', 'x'.repeat(40))).status).toBe(401);
    expect((await hook(result(), '', '')).status).toBe(401);
    expect((await hook(result(), '/identity', 'wrong')).status).toBe(401);
    expect((await hook(result({ workflow_run_id: RUN + 1 }))).status).toBe(409);
    expect((await hook(result({ solvance_call_id: 'aic-x' }))).status).toBe(404);
    expect((await hook(result({ workflow_run_id: '' }))).status).toBe(400);
    vi.stubEnv('DOGRAH_WEBHOOK_SECRET', '');
    expect((await hook(result(), '', '')).status).toBe(401);
    expect(aiAgentStore.calls[0].status).toBe('dialing');
  });

  it('turns "I already paid" into one follow-up, never a payment, even if delivered twice', async () => {
    const payments = JSON.stringify(mockDb.payments);
    const account = JSON.stringify(mockDb.accounts[1]);
    await dial();
    await hook(result({ call_disposition: 'paid' }));
    expect((await hook(result({ call_disposition: 'do_not_call', summary: 'changed' }))).body).toEqual({ ok: true, duplicate: true });
    expect(mockDb.followUpTasks).toHaveLength(1);
    expect(mockDb.followUpTasks[0]).toMatchObject({ agencyId: 'ag-1', accountId: 'acc', assignedToId: 'emp', receivedAmount: 0, status: 'Open' });
    expect(aiAgentStore.calls[0]).toMatchObject({ outcome: 'PAID', summary: 'Will pay on Friday.' });
    expect(telephonyStore.dndList.size).toBe(0);
    expect(JSON.stringify(mockDb.payments)).toBe(payments);
    expect(JSON.stringify(mockDb.accounts[1])).toBe(account);
  });

  it('adds a customer who opts out to the do-not-call list', async () => {
    await dial();
    await hook(result({ call_disposition: 'do_not_call' }));
    expect(telephonyStore.dndList.has(PHONE)).toBe(true);
    expect((await dial()).body.code).toBe('DNC_WARNING');
  });

  it('records an unanswered call without an outcome', async () => {
    await dial();
    await hook(result({ call_status: 'no-answer', call_disposition: 'no-answer', duration_seconds: '', summary: '', transcript_url: '' }));
    expect(aiAgentStore.calls[0]).toMatchObject({ status: 'ended', endReason: 'no_answer' });
    expect(aiAgentStore.calls[0].answeredAt).toBeUndefined();
  });

  it('gets a transcript again after a failure, and never opens an address outside Dograh', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await dial();
    answerTranscript = (res) => res.status(500).end();
    expect((await hook(result())).status).toBe(503);
    expect(aiAgentStore.calls[0]).toMatchObject({ status: 'ended', outcome: 'PTP' });
    answerTranscript = (res) => res.redirect(`http://127.0.0.1:${portOf(app)}/ai`);
    expect((await hook(result())).status).toBe(200);
    expect((await hook(result({ transcript_url: `http://127.0.0.1:${portOf(app)}/api/v1/public/download/workflow/t/transcript` }))).status).toBe(200);
    expect(aiAgentStore.calls[0].transcript).toHaveLength(0);
    answerTranscript = (res) => res.redirect('/voice-audio/transcript.txt');
    expect((await hook(result())).body.duplicate).toBe(true);
    expect(aiAgentStore.calls[0].transcript).toHaveLength(2);
  });

  it('marks a call as unknown when no result comes, frees the line, and still accepts a late result', async () => {
    await dial();
    const first = aiAgentStore.calls[0];
    vi.useFakeTimers({ now: Date.now() + 14 * 60_000, toFake: ['Date'] });
    expect((await dial()).body.code).toBe('AI_CALL_ACTIVE');
    vi.setSystemTime(Date.now() + 2 * 60_000);
    expect((await api('admin1', 'GET', '/calls')).body.calls[0]).toMatchObject({ status: 'ended', endReason: 'result_unknown' });
    expect((await dial()).status).toBe(201);
    expect((await hook(result({ solvance_call_id: first.id }))).status).toBe(200);
    expect(first).toMatchObject({ endReason: 'customer_hung_up', outcome: 'PTP' });
  });

  it('gives the debt only after the right account digits, at most 3 tries, and not after the call', async () => {
    await dial();
    const check = async (account_last4: string, more = {}) => (await hook({ ...result(), account_last4, ...more }, '/identity')).body;
    expect(await check('yes, it is me')).toEqual({ verified: false, tries_left: 2 });
    expect(await check('9999')).toEqual({ verified: false, tries_left: 1 });
    expect(await check('12 34')).toEqual({ verified: true, overdue_amount_inr: 7500 });
    expect(await check('1234')).toEqual({ verified: false, tries_left: 0 });
    aiAgentStore.calls[0].dograh!.identityTries = 0;
    await hook(result());
    expect(await check('1234')).toEqual({ verified: false, tries_left: 0 });
  });

  it('keeps agencies separate', async () => {
    await dial();
    await hook(result());
    const { id } = aiAgentStore.calls[0];
    expect((await api('admin2', 'GET', '/calls')).body.calls).toHaveLength(0);
    expect((await api('admin2', 'GET', `/calls/${id}`)).status).toBe(404);
    expect((await api('admin2', 'POST', `/calls/${id}/end`)).status).toBe(404);
    expect((await api('admin2', 'POST', '/aia-1/call', { phone: PHONE, consentConfirmed: true })).status).toBe(404);
    const agent = { name: 'B2', language: 'mr-IN', voiceGender: 'female', greeting: 'Hi', engine: 'dograh' };
    expect((await api('admin2', 'POST', '', { ...agent, dograhWorkflowUuid: UUID.toUpperCase() })).status).toBe(400);
    expect((await api('admin2', 'POST', '', { ...agent, dograhWorkflowUuid: UUID.replace('1', '2') })).status).toBe(201);
  });

  it('validates the engine choice and keeps it when an older page saves the agent', async () => {
    const agent = { name: 'A1', language: 'mr-IN', voiceGender: 'female', greeting: 'Hi' };
    expect((await api('admin1', 'POST', '', agent)).body.agent.engine).toBe('builtin');
    expect((await api('admin1', 'POST', '', { ...agent, engine: 'dograh' })).body.error).toContain('UUID');
    expect((await api('admin1', 'POST', '', { ...agent, engine: 'dograh', dograhWorkflowUuid: 'nope' })).body.error).toContain('not valid');
    expect((await api('admin1', 'PUT', '/aia-1', agent)).body.agent).toMatchObject({ engine: 'dograh', dograhWorkflowUuid: UUID });
    const list = JSON.stringify((await api('admin1', 'GET', '')).body);
    expect(list).not.toMatch(/dg_secret_key|ssssssss/);
    expect((await api('admin1', 'GET', '/dograh-status')).body).toEqual({ ready: true, message: 'Dograh is connected.' });
  });

  it('does not offer to end a Dograh call', async () => {
    await dial();
    expect((await api('root', 'POST', `/calls/${aiAgentStore.calls[0].id}/end`)).body.code).toBe('DOGRAH_END_UNSUPPORTED');
    expect(aiAgentStore.calls[0].status).toBe('dialing');
  });

  it('keeps a running Dograh call across a restart and loads data saved before Dograh existed', async () => {
    await dial();
    const old = { id: 'old', status: 'talking', transcript: [] } as unknown as AiCallRecord;
    const oldAgent: AiVoiceAgent = { ...aiAgentStore.agents[0], engine: undefined, dograhWorkflowUuid: undefined };
    aiAgentStore.calls.push(old);
    aiAgentStore.agents = [oldAgent];
    applySnapshotToMemory(JSON.parse(JSON.stringify(snapshotDatabase())));
    expect(aiAgentStore.calls.map((c) => [c.status, c.endReason])).toEqual([['dialing', undefined], ['ended', 'server_restarted']]);
    expect(aiAgentStore.agents[0].engine).toBeUndefined();
    await expect(calls.start(aiAgentStore.agents[0], { id: 'root', role: 'Super Admin', name: 'r' } as User, PHONE)).rejects.toMatchObject({ code: 'AI_CALL_ACTIVE' });
  });
});

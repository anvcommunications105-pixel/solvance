import express from 'express';
import http from 'http';
import jwt from 'jsonwebtoken';
import { Server as SocketIOServer } from 'socket.io';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mockDb } from '../data/mockDb.ts';
import { JWT_SECRET } from '../middleware/auth.ts';
import { Role, User } from '../types.ts';
import { encryptSecret } from './crypto.ts';
import { createTelephonyProvider, TelephonyProvider } from './provider.ts';
import { createTelephonyRouter } from './routes.ts';
import { telephonyStore } from './store.ts';
import { SipEndpoint, TelephonyCallRecord } from './types.ts';

const makeUser = (id: string, role: Role, agencyId: string | null): User => ({
  id,
  agencyId,
  name: `Name ${id}`,
  email: `${id}@test.local`,
  passwordHash: 'hash',
  role,
  status: 'Available',
  team: 'HQ',
  avatarInitials: 'TT',
  active: true,
  lastLogin: new Date().toISOString(),
  canUploadAndDelete: true,
});

const makeEndpoint = (agentId: string): SipEndpoint => ({
  id: `ep-${agentId}`,
  endpointId: `remote-${agentId}`,
  username: `sip${agentId}`,
  password: encryptSecret(`secret-${agentId}`),
  sipUri: `sip:${agentId}@registrar.test`,
  agentId,
  agentName: `Name ${agentId}`,
  registered: true,
  lastRegisteredAt: new Date().toISOString(),
});

const makeCall = (callUuid: string, extra: Partial<TelephonyCallRecord>): TelephonyCallRecord => ({
  id: callUuid,
  callUuid,
  direction: 'outbound',
  from: '+918064272030',
  to: '+919820000001',
  maskedFrom: '****2030',
  maskedTo: '****0001',
  status: 'ringing',
  startedAt: new Date().toISOString(),
  durationSec: 0,
  billsec: 0,
  costInr: 0,
  recordingReady: false,
  ...extra,
});

describe('Supervisor board and SIP endpoint access', () => {
  let server: http.Server;
  let io: SocketIOServer;
  let provider: TelephonyProvider;
  let baseUrl = '';
  const original = { users: mockDb.users, calls: telephonyStore.calls, endpoints: telephonyStore.endpoints };

  const request = async (userId: string, path: string, body?: unknown) => {
    const user = mockDb.users.find((u) => u.id === userId)!;
    const token = jwt.sign(
      { sub: user.id, email: user.email, role: user.role, name: user.name, agencyId: user.agencyId },
      JWT_SECRET,
      { expiresIn: '1h' },
    );
    const res = await fetch(`${baseUrl}/api/telephony${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, text, json: JSON.parse(text) };
  };

  const expectNoCredentials = (text: string) => {
    expect(text).not.toMatch(/password/i);
    for (const ep of telephonyStore.endpoints) {
      expect(text).not.toContain(ep.password);
      expect(text).not.toContain(`secret-${ep.agentId}`);
    }
  };
  const ids = (items: Array<{ id: string }>) => items.map((i) => i.id).sort();

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    server = http.createServer(app);
    io = new SocketIOServer(server);
    provider = createTelephonyProvider(io);
    app.use('/api/telephony', createTelephonyRouter(provider, io));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });

  afterAll(async () => {
    mockDb.users = original.users;
    telephonyStore.calls = original.calls;
    telephonyStore.endpoints = original.endpoints;
    io.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    mockDb.users = [
      makeUser('super', 'Super Admin', null),
      makeUser('a-admin', 'Agency Admin', 'ag-A'),
      makeUser('a-manager', 'Manager', 'ag-A'),
      makeUser('a-agent', 'Agent', 'ag-A'),
      makeUser('b-admin', 'Agency Admin', 'ag-B'),
      makeUser('b-agent', 'Agent', 'ag-B'),
      makeUser('no-agency', 'Manager', null),
    ];
    telephonyStore.endpoints = ['a-admin', 'a-agent', 'b-agent', 'unknown'].map(makeEndpoint);
    telephonyStore.calls = [
      makeCall('call-a', { agencyId: 'ag-A', agentId: 'a-agent' }),
      // Inbound records carry no agencyId, so the agency comes from the agent.
      makeCall('call-a-inbound', { agentId: 'a-agent', direction: 'inbound' }),
      makeCall('call-a-ended', { agencyId: 'ag-A', agentId: 'a-agent', status: 'completed' }),
      makeCall('call-a-usb', { agencyId: 'ag-A', agentId: 'a-agent', source: 'usb_ivr' }),
      makeCall('call-b', { agencyId: 'ag-B', agentId: 'b-agent' }),
      makeCall('call-b-inbound', { agentId: 'b-agent', direction: 'inbound' }),
      makeCall('call-unowned', {}),
    ];
  });

  it.each([
    ['a-admin', ['call-a', 'call-a-inbound', 'call-a-usb'], ['ep-a-admin', 'ep-a-agent']],
    ['a-manager', ['call-a', 'call-a-inbound'], ['ep-a-admin', 'ep-a-agent']],
    ['b-admin', ['call-b', 'call-b-inbound'], ['ep-b-agent']],
    ['no-agency', [], []],
    [
      'super',
      ['call-a', 'call-a-inbound', 'call-a-usb', 'call-b', 'call-b-inbound', 'call-unowned'],
      ['ep-a-admin', 'ep-a-agent', 'ep-b-agent', 'ep-unknown'],
    ],
  ])('/supervisor/live gives %s only the calls and endpoints they may see', async (userId, calls, endpoints) => {
    const res = await request(userId, '/supervisor/live');
    expect(res.status).toBe(200);
    expect(ids(res.json.activeCalls)).toEqual(calls);
    expect(res.json.queueLength).toBe(calls.length);
    expect(ids(res.json.endpoints)).toEqual(endpoints);
    expectNoCredentials(res.text);
  });

  it('/supervisor/live stays closed to agents', async () => {
    expect((await request('a-agent', '/supervisor/live')).status).toBe(403);
  });

  it.each([
    ['a-admin', ['ep-a-admin', 'ep-a-agent']],
    ['a-manager', ['ep-a-admin', 'ep-a-agent']],
    ['a-agent', ['ep-a-agent']],
    ['b-admin', ['ep-b-agent']],
    ['no-agency', []],
    ['super', ['ep-a-admin', 'ep-a-agent', 'ep-b-agent', 'ep-unknown']],
  ])('/endpoints gives %s only the endpoints they may see', async (userId, endpoints) => {
    const res = await request(userId, '/endpoints');
    expect(res.status).toBe(200);
    expect(ids(res.json.endpoints)).toEqual(endpoints);
    expectNoCredentials(res.text);
  });

  it('returns exactly the endpoint fields that the screens need', async () => {
    const res = await request('a-agent', '/endpoints');
    expect(res.json.endpoints).toEqual([
      {
        id: 'ep-a-agent',
        agentId: 'a-agent',
        agentName: 'Name a-agent',
        sipUri: 'sip:a-agent@registrar.test',
        registered: true,
      },
    ]);
  });

  it('does not return the password after creating an endpoint', async () => {
    const createEndpoint = provider.createEndpoint;
    provider.createEndpoint = async () => makeEndpoint('a-agent');
    try {
      const res = await request('super', '/endpoints', {
        username: 'sipnew',
        password: 'secret-a-agent',
        agentId: 'a-agent',
        agentName: 'Name a-agent',
      });
      expect(res.status).toBe(201);
      expect(res.json.endpoint.id).toBe('ep-a-agent');
      expectNoCredentials(res.text);
    } finally {
      provider.createEndpoint = createEndpoint;
    }
  });

  it('still gives each user their own SIP password for softphone registration', async () => {
    for (const userId of ['a-agent', 'b-agent']) {
      const res = await request(userId, '/softphone-config');
      expect(res.status).toBe(200);
      expect(res.json.endpoint).toMatchObject({ username: `sip${userId}`, password: `secret-${userId}` });
    }
  });
});

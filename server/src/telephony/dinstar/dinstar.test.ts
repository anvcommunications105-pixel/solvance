// @vitest-environment node
import express from 'express';
import { readFileSync } from 'fs';
import http from 'http';
import jwt from 'jsonwebtoken';
import type { AddressInfo } from 'net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error The connector is plain JavaScript, so that it runs without a build.
import { digestHeader, readGateway } from '../../../../connector/dinstar-connector.mjs';
import { mockDb } from '../../data/mockDb';
import { JWT_SECRET } from '../../middleware/auth';
import type { Role, User } from '../../types';
import { createDinstarRouter } from './routes';
import { CONNECTOR_VERSION, connectorWarning } from './service';
import { dinstarStore } from './store';

const settings = { label: 'Office', model: 'UC2000-VG-32G', address: '192.168.11.1', sipPort: 5060, sipTrunkIndex: 31, channelCount: 32 };
const port = (n: number, extra = {}) => ({ port: n, type: 'GSM', number: '+919812345678', reg: 'REGISTER_OK', callstate: 'Idle', signal: 24, ...extra });

describe('DINSTAR gateway', () => {
  let server: http.Server;
  const send = async (method: string, path: string, token: string, data?: object) => {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/d${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: data && JSON.stringify(data),
    });
    const text = await res.text();
    return { status: res.status, text, body: JSON.parse(text) };
  };
  const api = (id: string, method: string, path: string, data?: object) => {
    const u = mockDb.users.find((x) => x.id === id)!;
    return send(method, path, jwt.sign({ sub: u.id, role: u.role, name: u.name, email: u.email, agencyId: u.agencyId }, JWT_SECRET), data);
  };
  const setUp = async () => {
    const { id } = (await api('super', 'POST', '/gateways', settings)).body.gateway;
    const { key } = (await api('super', 'POST', `/gateways/${id}/connector-key`)).body;
    return { id, key, report: (data: object) => send('POST', '/connector/report', key, { version: '1', ...data }) };
  };
  const first = async (user: string) => (await api(user, 'GET', '/gateways')).body.gateways[0];

  beforeEach(() => {
    const now = new Date().toISOString();
    mockDb.agencies = ['ag-1', 'ag-2'].map((id) => ({
      id, agencyName: id, contactEmail: '', contactPhone: '', maxSeats: 9, status: 'active', subscriptionStatus: 'active', createdAt: now, updatedAt: now,
    })) as typeof mockDb.agencies;
    const make = (id: string, role: Role, agencyId: string | null) => ({ id, role, agencyId, name: id, email: `${id}@test.com`, active: true, team: '' }) as User;
    mockDb.users = [make('super', 'Super Admin', null), make('admin1', 'Agency Admin', 'ag-1'), make('admin2', 'Agency Admin', 'ag-2'), make('emp1', 'Employee', 'ag-1')];
    dinstarStore.gateways = [];
    dinstarStore.live.clear();
    const app = express();
    app.use(express.json());
    app.use('/d', createDinstarRouter());
    server = app.listen(0);
  });
  afterEach(() => {
    vi.useRealTimers();
    return new Promise<void>((done) => server.close(() => done()));
  });

  it('lets only the Super Admin manage gateways, on private addresses only', async () => {
    for (const user of ['admin1', 'emp1']) expect((await api(user, 'POST', '/gateways', settings)).status).toBe(403);
    for (const address of ['8.8.8.8', 'example.com', '172.32.0.1']) {
      expect((await api('super', 'POST', '/gateways', { ...settings, address })).status).toBe(400);
    }
    const { id } = await setUp();
    expect((await api('super', 'PUT', `/gateways/${id}`, { ...settings, label: 'New' })).body.gateway.label).toBe('New');
    expect((await api('admin1', 'DELETE', `/gateways/${id}`)).status).toBe(403);
    expect((await api('super', 'DELETE', `/gateways/${id}`)).status).toBe(200);
  });

  it('shows states only from a fresh report, and never stores or returns the key', async () => {
    const { id, key, report } = await setUp();
    expect(JSON.stringify(dinstarStore.gateways)).not.toContain(key);
    expect(await first('super')).toMatchObject({ connectorOnline: false, online: false, channels: { registered: 0 } });

    await report({ ok: true, latencyMs: 40, serial: 'dd44', ports: [port(21), port(22, { callstate: 'Active' }), port(23, { reg: 'NO_SIM', signal: 0 })] });
    const now = await first('super');
    expect(now).toMatchObject({ online: true, serial: 'dd44', channels: { total: 32, registered: 2, available: 1, busy: 1 } });
    expect(now.ports[21].state).toMatchObject({ reg: 'REGISTER_OK', signal: 24 });
    expect(JSON.stringify(now)).not.toContain('9812345678');
    expect(JSON.stringify(now)).not.toContain(dinstarStore.gateways[0].connectorKeyHash);

    await report({ ok: true, ports: [port(21, { reg: 'SEARCHING_NETWORK' })] });
    expect((await first('super')).events[0].text).toBe('Port 21: REGISTER_OK to SEARCHING_NETWORK');
    await report({ ok: false, error: 'no answer in time' });
    expect(await first('super')).toMatchObject({ connectorOnline: true, online: false, error: 'no answer in time', channels: { registered: 0 } });

    await report({ ok: true, ports: [port(21)] });
    dinstarStore.live.get(id)!.reportedAt -= 60_000;
    expect(await first('super')).toMatchObject({ connectorOnline: false, online: false });
    expect((await first('super')).ports[21].state).toBeNull();
  });

  it('warns when the connector is old, and knows the version of the one in this project', async () => {
    const text = readFileSync(new URL('../../../../connector/dinstar-connector.mjs', import.meta.url), 'utf8');
    expect(/const VERSION = '([\d.]+)'/.exec(text)?.[1]).toBe(CONNECTOR_VERSION);
    const { id, report } = await setUp();
    await report({ version: '1.4.0', ok: true });
    expect(connectorWarning(id, true)).toContain('1.4.0');
    await report({ version: CONNECTOR_VERSION, ok: true });
    expect(connectorWarning(id, true)).toBeNull();
    expect(connectorWarning(id, false)).toContain('SARVAM_API_KEY');
  });

  it('accepts reports only with the current key', async () => {
    const { id, report } = await setUp();
    expect((await send('POST', '/connector/report', 'x'.repeat(43), { ok: true })).status).toBe(401);
    expect((await report({ ok: true, ports: [port(40)] })).status).toBe(400);
    expect((await report({ ok: true })).status).toBe(200);
    await api('super', 'POST', `/gateways/${id}/connector-key`);
    expect((await report({ ok: true })).status).toBe(401);
  });

  it('shows an agency only the ports it was given', async () => {
    const { id, report } = await setUp();
    await report({ ok: true, ports: [port(21), port(22)] });
    expect((await api('admin1', 'GET', '/gateways')).body.gateways).toEqual([]);
    expect((await api('super', 'PUT', `/gateways/${id}/ports/21`, { agencyId: 'ag-1' })).status).toBe(200);
    expect((await api('super', 'PUT', `/gateways/${id}/ports/32`, { agencyId: 'ag-1' })).status).toBe(400);
    expect((await api('super', 'PUT', `/gateways/${id}/ports/22`, { agencyId: 'nope' })).status).toBe(400);
    expect((await api('admin1', 'PUT', `/gateways/${id}/ports/22`, { agencyId: 'ag-1' })).status).toBe(403);
    const seen = await first('admin1');
    expect(seen.ports.map((p: { port: number }) => p.port)).toEqual([21]);
    expect(seen.address).toBeUndefined();
    expect((await api('admin2', 'GET', '/gateways')).body.gateways).toEqual([]);
    expect((await api('emp1', 'GET', '/gateways')).status).toBe(403);
    await api('super', 'PUT', `/gateways/${id}/ports/21`, { agencyId: null });
    expect((await api('admin1', 'GET', '/gateways')).body.gateways).toEqual([]);
  });

  it('answers the sign-in challenge as in the example of RFC 2617', () => {
    const header = digestHeader({
      challenge: 'Digest realm="testrealm@host.com", qop="auth,auth-int", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", opaque="5ccc069c403ebaf9f0171e9517f40e41"',
      method: 'GET', uri: '/dir/index.html', user: 'Mufasa', password: 'Circle Of Life', cnonce: '0a4f113b',
    });
    expect(header).toContain('response="6629fae49393a05397450978507c4ef1"');
    expect(header).toContain('opaque="5ccc069c403ebaf9f0171e9517f40e41"');
  });

  it('the connector refuses addresses outside the office network', async () => {
    for (const url of ['https://example.com', 'http://192.168.11.1']) {
      await expect(readGateway({ url, user: 'a', password: 'b' })).rejects.toThrow('office network');
    }
  });
});

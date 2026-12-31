import express from 'express';
import http from 'http';
import jwt from 'jsonwebtoken';
import type { AddressInfo } from 'net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockDb } from '../../data/mockDb';
import { applySnapshotToMemory, snapshotDatabase } from '../../data/persistence';
import { JWT_SECRET } from '../../middleware/auth';
import { createAutoDialAndRemindersRouter } from '../../routes/autoDialAndReminders';
import type { Account, Role, User } from '../../types';
import type { TelephonyProvider } from '../provider';
import { createTelephonyRouter } from '../routes';
import { telephonyStore } from '../store';
import { createUsbIvrRouter } from './routes';
import { SESSION_LEASE_MS } from './service';
import { usbIvrStore } from './store';

const CALLER = '+919800000001';
const now = new Date().toISOString();

function user(id: string, role: Role, agencyId: string | null, team = 'T1'): User {
  return { id, role, agencyId, team, name: id, email: `${id}@test.com`, active: true, status: 'Available' } as User;
}
function account(id: string, agencyId: string, agentId: string, phone = CALLER): Account {
  return {
    id, agencyId, agentId, phone, altPhone: '', accountNumber: `AC-${id}`, customerName: `Customer ${id}`,
    overdueAmount: 5000, campaign: 'C', bucket: 'B1', agentName: agentId, fosId: '', fosName: '',
  } as unknown as Account;
}

describe('USB IVR API', () => {
  let server: http.Server;
  let base: string;
  let deviceId: string;
  const placeCall = vi.fn();
  const vobizHangup = vi.fn();
  const emit = vi.fn();
  let seq = 0;

  const api = async (as: string, method: string, path: string, body?: unknown) => {
    const u = mockDb.users.find((x) => x.id === as)!;
    const token = jwt.sign({ sub: u.id, role: u.role, name: u.name, email: u.email, agencyId: u.agencyId }, JWT_SECRET);
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
  };
  const lines = (...raws: string[]) => ({
    lines: raws.map((raw) => ({ raw, clientEventId: `evt-0000-${++seq}`, receivedAt: new Date().toISOString() })),
  });
  const connect = async (as: string, client = 'web-serial') =>
    (await api(as, 'POST', '/usb-ivr/sessions', { deviceId, client })).body.session.id as string;
  const send = (as: string, sid: string, ...raws: string[]) =>
    api(as, 'POST', `/usb-ivr/sessions/${sid}/lines`, lines(...raws));

  beforeEach(async () => {
    mockDb.agencies = ['ag-1', 'ag-2'].map((id) => ({
      id, agencyName: id, contactEmail: '', contactPhone: '', maxSeats: 9, status: 'active',
      subscriptionStatus: 'active', createdAt: now, updatedAt: now,
    })) as typeof mockDb.agencies;
    mockDb.users = [
      user('super', 'Super Admin', null),
      user('admin1', 'Agency Admin', 'ag-1'),
      user('emp1', 'Employee', 'ag-1'),
      user('emp2', 'Employee', 'ag-1', 'T2'),
      user('admin2', 'Agency Admin', 'ag-2'),
    ];
    mockDb.accounts = [account('a1', 'ag-1', 'emp1'), account('x1', 'ag-2', 'admin2')];
    mockDb.auditLogs = [];
    mockDb.callLogs = [];
    telephonyStore.calls = [];
    Object.assign(usbIvrStore, { devices: [], sessions: [], events: [], providerByUser: {}, simulatedCalls: [] });
    [placeCall, vobizHangup, emit].forEach((f) => f.mockReset());

    const provider = { mode: 'vobiz', placeCall, hangup: vobizHangup } as unknown as TelephonyProvider;
    const io = { emit } as unknown as import('socket.io').Server;
    const app = express();
    app.use(express.json());
    app.use('/usb-ivr', createUsbIvrRouter());
    app.use('/telephony', createTelephonyRouter(provider, io));
    app.use('/', createAutoDialAndRemindersRouter(provider, io));
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const created = await api('admin1', 'POST', '/usb-ivr/admin/devices', {
      label: 'Desk 1', simNumber: '9800009999', simOperator: 'Vi', assignedUserIds: ['emp1'],
    });
    expect(created.status).toBe(201);
    deviceId = created.body.device.id;
  });
  afterEach(() => new Promise<void>((done) => server.close(() => done())));

  it('requires authentication', async () => {
    expect((await fetch(`${base}/usb-ivr/overview`)).status).toBe(401);
  });

  it('runs the incoming call workflow: match, store, end, and never claims it was answered', async () => {
    const sid = await connect('emp1');
    const ringing = await send('emp1', sid, 'BUSY', `INUM:${CALLER}:202612312`);
    expect(ringing.body.current.call).toMatchObject({ status: 'ringing', customerName: 'Customer a1', direction: 'inbound' });
    expect(ringing.body.current.call.answeredAt).toBeUndefined();
    expect(ringing.body.current.call.from).not.toBe(CALLER); // employees get a masked number

    const ended = await send('emp1', sid, `202612312@000@"26/12/31,20:18:57+22"@${CALLER}@M;`, 'FREE');
    expect(ended.body.current).toBeNull();
    expect(ended.body.device.status).toBe('free');
    expect(telephonyStore.calls).toHaveLength(1);
    expect(telephonyStore.calls[0]).toMatchObject({
      status: 'ended', endTimeVerified: true, deviceTimestamp: '2026-12-31T14:48:57.000Z', costInr: 0,
    });
    const usbEmits = emit.mock.calls.filter(([e]) => String(e).startsWith('call:'));
    expect(usbEmits).toHaveLength(0);
  });

  it('does not duplicate calls on retries or repeated device events', async () => {
    const sid = await connect('emp1');
    const batch = lines(`INUM:${CALLER}:77`);
    await api('emp1', 'POST', `/usb-ivr/sessions/${sid}/lines`, batch);
    await api('emp1', 'POST', `/usb-ivr/sessions/${sid}/lines`, batch);
    await send('emp1', sid, `INUM:${CALLER}:77`);
    await send('emp1', sid, 'FREE', `INUM:${CALLER}:77`);
    expect(telephonyStore.calls).toHaveLength(1);
    await send('emp1', sid, `INUM:${CALLER}:78`);
    expect(telephonyStore.calls).toHaveLength(2);
  });

  it('keeps customers of other agencies and other agents private', async () => {
    mockDb.accounts = [account('x1', 'ag-2', 'admin2'), account('a2', 'ag-1', 'emp2')];
    const sid = await connect('emp1');
    const res = await send('emp1', sid, `INUM:${CALLER}:1`);
    expect(res.body.current.caller).toEqual({ matches: [], restricted: true });
    expect(res.body.current.call.customerName).toBeUndefined();
    expect((await api('admin2', 'GET', '/telephony/calls')).body.calls).toHaveLength(0);
    expect((await api('emp2', 'GET', '/telephony/calls')).body.calls).toHaveLength(0);
    const uuid = telephonyStore.calls[0].callUuid;
    expect((await api('emp1', 'POST', `/usb-ivr/calls/${uuid}/link`, { accountId: 'a2' })).status).toBe(403);
    expect((await api('emp2', 'POST', `/telephony/calls/${uuid}/wrapup`, { disposition: 'PTP' })).status).toBe(404);
  });

  it('asks the agent to choose when several accounts share the number', async () => {
    mockDb.accounts.push(account('a3', 'ag-1', 'emp1'));
    const sid = await connect('emp1');
    const res = await send('emp1', sid, `INUM:${CALLER}:1`);
    expect(res.body.current.call.accountId).toBeUndefined();
    expect(res.body.current.caller.matches).toHaveLength(2);
    const linked = await api('emp1', 'POST', `/usb-ivr/calls/${res.body.current.call.callUuid}/link`, { accountId: 'a3' });
    expect(linked.body.call.customerName).toBe('Customer a3');
  });

  it('enforces device permissions and tenant isolation', async () => {
    expect((await api('emp1', 'GET', '/usb-ivr/admin/devices')).status).toBe(403);
    expect((await api('emp2', 'POST', '/usb-ivr/sessions', { deviceId, client: 'web-serial' })).status).toBe(404);
    expect((await api('admin2', 'PATCH', `/usb-ivr/admin/devices/${deviceId}`, { active: false })).status).toBe(404);
    expect((await api('admin2', 'GET', `/usb-ivr/admin/devices/${deviceId}/activity`)).status).toBe(404);
    expect((await api('admin2', 'GET', '/usb-ivr/admin/devices')).body.devices).toHaveLength(0);
    expect((await api('admin1', 'PATCH', `/usb-ivr/admin/devices/${deviceId}`, { assignedUserIds: ['admin2'] })).status).toBe(400);
    expect((await api('emp2', 'PUT', '/usb-ivr/provider', { provider: 'usb_ivr' })).status).toBe(403);
  });

  it('allows one controller at a time and revokes access immediately', async () => {
    const sid = await connect('emp1');
    expect((await api('admin1', 'POST', '/usb-ivr/sessions', { deviceId, client: 'web-serial' })).status).toBe(409);
    await api('admin1', 'PATCH', `/usb-ivr/admin/devices/${deviceId}`, { active: false });
    expect((await send('emp1', sid, 'FREE')).status).toBe(410);
  });

  it('closes an open call without a verified end time when the device disappears', async () => {
    const sid = await connect('emp1');
    await send('emp1', sid, `INUM:${CALLER}:1`);
    usbIvrStore.sessions[0].lastSeenAt = new Date(Date.now() - SESSION_LEASE_MS - 1000).toISOString();
    expect((await api('emp1', 'GET', `/usb-ivr/sessions/${sid}`)).status).toBe(410);
    expect(telephonyStore.calls[0]).toMatchObject({ status: 'ended', endTimeVerified: false, hangupCause: 'DEVICE_DISCONNECTED' });
    expect(telephonyStore.calls[0].engagedSeconds).toBeUndefined();
  });

  it('never falls back to Vobiz while USB IVR is selected, and restores Vobiz when switched back', async () => {
    expect((await api('emp1', 'PUT', '/usb-ivr/provider', { provider: 'usb_ivr' })).status).toBe(200);
    const attempts: [string, unknown][] = [
      ['/telephony/calls/dial-account', { accountId: 'a1' }],
      ['/telephony/calls/outbound', { to: CALLER }],
      ['/telephony/calls/webrtc-session', { action: 'start', callUuid: 'webrtc-1', to: CALLER }],
      ['/smart-ob/quick-dial', { accountId: 'a1' }],
      ['/smart-ob/auto-dial/start', { accountIds: ['a1'] }],
    ];
    for (const [path, body] of attempts) {
      const res = await api('emp1', 'POST', path, body);
      expect([path, res.status, res.body.code]).toEqual([path, 409, 'USB_IVR_DIAL_UNSUPPORTED']);
    }
    expect(placeCall).not.toHaveBeenCalled();
    await api('emp1', 'PUT', '/usb-ivr/provider', { provider: 'vobiz' });
    const back = await api('emp1', 'POST', '/telephony/calls/dial-account', { accountId: 'a1' });
    expect(back.body.code).not.toBe('USB_IVR_DIAL_UNSUPPORTED');
  });

  it('refuses call control for USB calls without contacting Vobiz', async () => {
    const sid = await connect('emp1');
    await send('emp1', sid, `INUM:${CALLER}:1`);
    const uuid = telephonyStore.calls[0].callUuid;
    for (const action of ['answer', 'reject', 'hangup', 'hold', 'transfer', 'dtmf']) {
      expect((await api('emp1', 'POST', `/telephony/calls/${uuid}/${action}`, {})).status).toBe(409);
    }
    expect(vobizHangup).not.toHaveBeenCalled();
    expect(telephonyStore.calls[0].status).toBe('ringing');
  });

  it('records the agent-reported outcome at wrap-up and filters history by provider', async () => {
    const sid = await connect('emp1');
    await send('emp1', sid, `INUM:${CALLER}:1`, 'FREE');
    const uuid = telephonyStore.calls[0].callUuid;
    const res = await api('emp1', 'POST', `/telephony/calls/${uuid}/wrapup`, { disposition: 'CBK', notes: 'later', answered: true });
    expect(res.body.call).toMatchObject({ status: 'completed', disposition: 'CBK' });
    expect(mockDb.accounts[0].disposition).toBe('CBK');
    expect((await api('emp1', 'GET', '/telephony/calls?provider=usb_ivr')).body.calls).toHaveLength(1);
    expect((await api('emp1', 'GET', '/telephony/calls?provider=vobiz')).body.calls).toHaveLength(0);
  });

  it('keeps simulated calls out of real history, accounts and saved data', async () => {
    const sid = await connect('admin1', 'simulation');
    const res = await send('admin1', sid, `INUM:${CALLER}:1`);
    expect(res.body.current.call.simulated).toBe(true);
    await send('admin1', sid, 'FREE');
    await api('admin1', 'POST', `/telephony/calls/${res.body.current.call.callUuid}/wrapup`, { disposition: 'PAID' });
    expect(telephonyStore.calls).toHaveLength(0);
    expect(mockDb.accounts[0].disposition).toBeUndefined();
    expect(snapshotDatabase().usbIvr).toMatchObject({ sessions: [], events: [] });
    expect((await api('emp1', 'POST', '/usb-ivr/sessions', { deviceId, client: 'simulation' })).status).toBe(403);
  });

  it('loads snapshots saved before USB IVR existed and round-trips new ones', async () => {
    const snap = JSON.parse(JSON.stringify(snapshotDatabase()));
    const legacy = { ...snap };
    delete legacy.usbIvr;
    applySnapshotToMemory(legacy);
    expect(usbIvrStore.devices).toEqual([]);
    expect(mockDb.accounts).toHaveLength(2);
    applySnapshotToMemory(snap);
    expect(usbIvrStore.devices[0].label).toBe('Desk 1');
  });
});

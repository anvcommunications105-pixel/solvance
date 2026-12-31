import express from 'express';
import http from 'http';
import jwt from 'jsonwebtoken';
import type { AddressInfo } from 'net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mockDb } from '../../data/mockDb';
import { JWT_SECRET } from '../../middleware/auth';
import type { Role, User } from '../../types';
import { createAiAgentsRouter } from './routes';
import { aiAgentStore } from './store';

const body = { name: 'Asha', language: 'mr-IN', voiceGender: 'female', greeting: 'Namaskar' };

describe('AI voice agent configuration', () => {
  let server: http.Server;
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
    const app = express();
    app.use(express.json());
    app.use('/ai', createAiAgentsRouter());
    server = app.listen(0);
  });
  afterEach(() => new Promise<void>((done) => server.close(() => done())));

  it('creates, edits and deletes drafts, and refuses to publish without live audio', async () => {
    const created = await api('admin1', 'POST', '', body);
    expect(created.body.agent).toMatchObject({ agencyId: 'ag-1', status: 'draft' });
    const id = created.body.agent.id;
    expect((await api('admin1', 'PUT', `/${id}`, { ...body, name: 'Asha 2', status: 'published' })).body.agent).toMatchObject({ name: 'Asha 2', status: 'draft' });
    expect((await api('admin1', 'POST', `/${id}/publish`)).body.code).toBe('LIVE_AUDIO_UNAVAILABLE');
    expect((await api('admin1', 'DELETE', `/${id}`)).status).toBe(200);
    expect(aiAgentStore.agents).toHaveLength(0);
  });

  it('is limited to admins of the same agency', async () => {
    const { id } = (await api('admin1', 'POST', '', { ...body, agencyId: 'ag-2' })).body.agent;
    expect(aiAgentStore.agents[0].agencyId).toBe('ag-1');
    expect((await api('emp1', 'GET')).status).toBe(403);
    expect((await api('admin2', 'GET')).body.agents).toHaveLength(0);
    expect((await api('admin2', 'PUT', `/${id}`, body)).status).toBe(404);
    expect((await api('admin2', 'DELETE', `/${id}`)).status).toBe(404);
  });
});

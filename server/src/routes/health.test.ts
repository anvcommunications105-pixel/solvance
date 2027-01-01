// @vitest-environment node
import express from 'express';
import type { Server } from 'http';
import jwt from 'jsonwebtoken';
import type { AddressInfo } from 'net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockDb } from '../data/mockDb';
import * as persistence from '../data/persistence';
import { JWT_SECRET } from '../middleware/auth';
import type { Role, User } from '../types';
import { createHealthRouter } from './health';

vi.mock('../data/persistence', async (original) => ({ ...(await original<typeof persistence>()) }));

describe('health check', () => {
  let server: Server;
  const users = mockDb.users;
  beforeEach(() => {
    mockDb.users = (['Super Admin', 'Agency Admin', 'Employee'] as Role[]).map(
      (role) => ({ id: role, role, name: role, email: '', agencyId: null, active: true, team: '' }) as unknown as User,
    );
    server = express().use('/api/health', createHealthRouter()).listen(0);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    mockDb.users = users;
    return new Promise((done) => server.close(done));
  });
  const get = async (path = '', role?: Role) => {
    const headers = role ? { Authorization: `Bearer ${jwt.sign({ sub: role, role, name: role, agencyId: null }, JWT_SECRET)}` } : undefined;
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/health${path}`, { headers });
    return { status: res.status, body: await res.json() };
  };

  it('tells the public only the status, even with a login', async () => {
    expect(await get()).toEqual({ status: 200, body: { status: 'ok', dbConnected: true } });
    expect(await get('', 'Super Admin')).toEqual({ status: 200, body: { status: 'ok', dbConnected: true } });
  });

  it('still fails the Render health check when the database is down', async () => {
    vi.spyOn(persistence, 'checkPostgresHealth').mockResolvedValue({ connected: false } as Awaited<ReturnType<typeof persistence.checkPostgresHealth>>);
    vi.spyOn(persistence, 'getPersistenceDiagnostics').mockReturnValue({
      ...persistence.getPersistenceDiagnostics(), storageMode: 'postgresql', lastPgSaveError: 'secret detail',
    });
    expect(await get()).toEqual({ status: 503, body: { status: 'degraded', dbConnected: false } });
  });

  it('gives the details to a Super Admin only', async () => {
    expect((await get('/details')).status).toBe(401);
    expect((await get('/details', 'Employee')).status).toBe(403);
    expect((await get('/details', 'Agency Admin')).status).toBe(403);
    const { status, body } = await get('/details', 'Super Admin');
    expect(status).toBe(200);
    expect(body).toMatchObject({ status: 'ok', dbConnected: true, service: 'solvance-api' });
    for (const key of ['dbHost', 'counts', 'storage', 'persistent', 'timestamp']) expect(body).toHaveProperty(key);
  });
});

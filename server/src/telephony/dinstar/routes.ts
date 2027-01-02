import crypto from 'crypto';
import { RequestHandler, Router } from 'express';
import { isIPv4 } from 'net';
import { z } from 'zod';
import { mockDb } from '../../data/mockDb.ts';
import { authenticate, AuthedRequest, requireActiveSubscription } from '../../middleware/auth.ts';
import { resolveCanonicalRole } from '../../services/rbacPolicy.ts';
import type { User } from '../../types.ts';
import { recordAuditLog } from '../../utils/dataVisibility.ts';
import { maskPhoneNumber } from '../phone.ts';
import type { GsmLine } from './line.ts';
import { connectorWarning, gatewayForKey, isConnectorOnline, isIdle, isRegistered, sha256 } from './service.ts';
import { DinstarGateway, DinstarLive, DinstarPort, DinstarReport, dinstarStore } from './store.ts';

const REPORT_EVERY_SEC = 10;
const MAX_EVENTS = 50;

const CALLING_NOTE =
  'Calls through your own SIM are in test. Only the Super Admin can make them, one at a time, from the AI dialer. The gateway decides which SIM port it uses.';

const isPrivateAddress = (ip: string) => isIPv4(ip) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);

const gatewaySchema = z.object({
  label: z.string().trim().min(2).max(80),
  model: z.string().trim().min(2).max(60),
  address: z.string().trim().refine(isPrivateAddress),
  sipPort: z.number().int().min(1).max(65535),
  sipTrunkIndex: z.number().int().min(0).max(31),
  channelCount: z.number().int().min(1).max(32),
});

const reportSchema = z.object({
  version: z.string().max(20).default(''),
  ok: z.boolean(),
  error: z.string().max(200).nullable().default(null),
  latencyMs: z.number().int().min(0).max(600_000).nullable().default(null),
  serial: z.string().max(60).default(''),
  ports: z
    .array(
      z.object({
        port: z.number().int().min(0).max(31),
        type: z.string().max(20).default(''),
        number: z.string().max(25).default(''),
        reg: z.string().max(40).default('UNKNOWN'),
        callstate: z.string().max(40).default('Unknown'),
        signal: z.number().int().min(0).max(99).nullable().default(null),
      }),
    )
    .max(32)
    .default([]),
});

const isUnknown = (p: DinstarPort) => p.callstate.toLowerCase() === 'unknown';

/** Notes what changed, so that a SIM that drops off the network now and then can be seen. */
function changes(before: DinstarReport | undefined, now: DinstarReport): DinstarLive['events'] {
  const at = new Date().toISOString();
  const events: DinstarLive['events'] = [];
  if (before?.ok !== now.ok) events.push({ at, text: now.ok ? 'Gateway connected' : `Gateway problem: ${now.error ?? 'no answer'}` });
  if (!before?.ok || !now.ok) return events;
  for (const p of now.ports) {
    const old = before.ports.find((x) => x.port === p.port);
    if (old && old.reg !== p.reg) events.push({ at, port: p.port, text: `Port ${p.port}: ${old.reg} to ${p.reg}` });
  }
  return events;
}

export function createDinstarRouter(line?: Pick<GsmLine, 'disconnect' | 'isReady' | 'runsAi'>): Router {
  const router = Router();

  /** Sent by the connector on the office network, which signs in with its own key. */
  router.post('/connector/report', (req, res) => {
    res.locals.skipSave = true;
    const key = /^Bearer (\S{20,200})$/.exec(req.headers.authorization ?? '')?.[1];
    const gateway = key ? gatewayForKey(key) : undefined;
    if (!gateway) return void res.status(401).json({ error: 'The connector key is not valid. Create a new one in Telephony Settings.' });
    const parsed = reportSchema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: 'The report is not valid' });
    const { version, ...report } = parsed.data;
    const old = dinstarStore.live.get(gateway.id);
    dinstarStore.live.set(gateway.id, {
      reportedAt: Date.now(),
      connectorVersion: version,
      report,
      events: [...changes(old?.report, report), ...(old?.events ?? [])].slice(0, MAX_EVENTS),
    });
    res.json({ ok: true, address: gateway.address, everySec: REPORT_EVERY_SEC });
  });

  router.use(authenticate, requireActiveSubscription, (req: AuthedRequest, res, next) => {
    const user = mockDb.users.find((u) => u.id === req.user?.sub);
    if (!user || resolveCanonicalRole(user.role) === 'EMPLOYEE') {
      return void res.status(403).json({ error: 'Only admins can see GSM gateways' });
    }
    res.locals.user = user;
    next();
  });

  const describe = (gateway: DinstarGateway, user: User) => {
    const isOwner = user.role === 'Super Admin';
    const live = dinstarStore.live.get(gateway.id);
    const connectorOnline = isConnectorOnline(gateway.id);
    const online = connectorOnline && live!.report.ok;
    const mayUse = (port: number) => isOwner || (Boolean(user.agencyId) && gateway.agencyByPort[port] === user.agencyId);
    const known = online ? live!.report.ports.filter((p) => mayUse(p.port)) : [];
    const agencyName = (id?: string) => mockDb.agencies.find((a) => a.id === id)?.agencyName ?? null;
    const ports = Array.from({ length: gateway.channelCount }, (_, port) => port)
      .filter(mayUse)
      .map((port) => {
        const now = known.find((p) => p.port === port);
        const agencyId = gateway.agencyByPort[port] ?? null;
        return {
          port,
          agencyId,
          agencyName: agencyName(agencyId ?? undefined),
          state: now ? { ...now, number: now.number ? maskPhoneNumber(now.number) : '' } : null,
        };
      });
    const shared = {
      id: gateway.id,
      label: gateway.label,
      model: gateway.model,
      connectorOnline,
      online,
      callingNote: CALLING_NOTE,
      canCall: Boolean(line?.isReady(gateway.id)),
      warning: isOwner && line?.isReady(gateway.id) ? connectorWarning(gateway.id, line.runsAi(gateway.id)) : null,
      ports,
      channels: {
        total: ports.length,
        registered: known.filter(isRegistered).length,
        available: known.filter((p) => isRegistered(p) && isIdle(p)).length,
        busy: known.filter((p) => !isIdle(p) && !isUnknown(p)).length,
      },
      events: (live?.events ?? []).filter((e) => isOwner || (e.port !== undefined && mayUse(e.port))),
    };
    if (!isOwner) return shared;
    return {
      ...shared,
      address: gateway.address,
      sipPort: gateway.sipPort,
      sipTrunkIndex: gateway.sipTrunkIndex,
      channelCount: gateway.channelCount,
      hasConnectorKey: gateway.connectorKeyHash !== null,
      connectorVersion: connectorOnline ? live!.connectorVersion : '',
      runsAi: Boolean(line?.runsAi(gateway.id)),
      lastReportAt: live ? new Date(live.reportedAt).toISOString() : null,
      error: connectorOnline ? live!.report.error : null,
      latencyMs: online ? live!.report.latencyMs : null,
      serial: online ? live!.report.serial : '',
    };
  };

  router.get('/gateways', (_req, res) => {
    const user = res.locals.user as User;
    const visible = dinstarStore.gateways.filter(
      (g) => user.role === 'Super Admin' || (user.agencyId && Object.values(g.agencyByPort).includes(user.agencyId)),
    );
    res.json({
      gateways: visible.map((g) => describe(g, user)),
      canManage: user.role === 'Super Admin',
      agencies:
        user.role === 'Super Admin' ? mockDb.agencies.filter((a) => !a.deletedAt).map((a) => ({ id: a.id, name: a.agencyName })) : [],
    });
  });

  const manage: RequestHandler = (req, res, next) => {
    const user = res.locals.user as User;
    if (user.role !== 'Super Admin') return void res.status(403).json({ error: 'Only the Super Admin can manage GSM gateways' });
    if (req.params.id) {
      const gateway = dinstarStore.gateways.find((g) => g.id === req.params.id);
      if (!gateway) return void res.status(404).json({ error: 'Gateway not found' });
      res.locals.gateway = gateway;
    }
    next();
  };
  const audit = (user: User, action: string, gateway: DinstarGateway, details: Record<string, unknown> = {}) =>
    recordAuditLog({
      userId: user.id,
      userName: user.name,
      action,
      entity: 'dinstar_gateway',
      entityId: gateway.id,
      detailsJson: { label: gateway.label, ...details },
    });
  const INVALID = 'Check the fields. The address must be on the office network, such as 192.168.11.1.';

  router.post('/gateways', manage, (req, res) => {
    const user = res.locals.user as User;
    const parsed = gatewaySchema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: INVALID });
    const now = new Date().toISOString();
    const gateway: DinstarGateway = {
      id: `gsm-${crypto.randomUUID()}`,
      ...parsed.data,
      agencyByPort: {},
      connectorKeyHash: null,
      createdAt: now,
      updatedAt: now,
    };
    dinstarStore.gateways.push(gateway);
    audit(user, 'GSM_GATEWAY_CREATED', gateway);
    res.status(201).json({ gateway: describe(gateway, user) });
  });

  router.put('/gateways/:id', manage, (req, res) => {
    const user = res.locals.user as User;
    const gateway = res.locals.gateway as DinstarGateway;
    const parsed = gatewaySchema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: INVALID });
    Object.assign(gateway, parsed.data, { updatedAt: new Date().toISOString() });
    audit(user, 'GSM_GATEWAY_UPDATED', gateway);
    res.json({ gateway: describe(gateway, user) });
  });

  router.delete('/gateways/:id', manage, (_req, res) => {
    const gateway = res.locals.gateway as DinstarGateway;
    dinstarStore.gateways = dinstarStore.gateways.filter((g) => g !== gateway);
    dinstarStore.live.delete(gateway.id);
    line?.disconnect(gateway.id);
    audit(res.locals.user as User, 'GSM_GATEWAY_DELETED', gateway);
    res.json({ ok: true });
  });

  /** Replaces the key of the connector. The old key stops working at once. */
  router.post('/gateways/:id/connector-key', manage, (_req, res) => {
    const gateway = res.locals.gateway as DinstarGateway;
    const key = crypto.randomBytes(32).toString('base64url');
    gateway.connectorKeyHash = sha256(key);
    dinstarStore.live.delete(gateway.id);
    line?.disconnect(gateway.id);
    audit(res.locals.user as User, 'GSM_GATEWAY_KEY_CREATED', gateway);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ key });
  });

  router.put('/gateways/:id/ports/:port', manage, (req, res) => {
    const user = res.locals.user as User;
    const gateway = res.locals.gateway as DinstarGateway;
    const port = Number(req.params.port);
    const agencyId = req.body?.agencyId ?? null;
    if (!Number.isInteger(port) || port < 0 || port >= gateway.channelCount) {
      return void res.status(400).json({ error: 'This port does not exist' });
    }
    if (agencyId !== null && !mockDb.agencies.some((a) => a.id === agencyId && !a.deletedAt)) {
      return void res.status(400).json({ error: 'Agency not found' });
    }
    if (agencyId === null) delete gateway.agencyByPort[port];
    else gateway.agencyByPort[port] = agencyId;
    gateway.updatedAt = new Date().toISOString();
    audit(user, 'GSM_PORT_ALLOCATED', gateway, { port, agencyId });
    res.json({ gateway: describe(gateway, user) });
  });

  return router;
}

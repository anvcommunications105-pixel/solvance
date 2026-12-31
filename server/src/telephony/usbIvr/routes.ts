import crypto from 'crypto';
import { NextFunction, Response, Router } from 'express';
import { z } from 'zod';
import {
  maskRawLine,
  USB_IVR_CAPABILITIES,
  USB_IVR_DEFAULT_BAUD_RATE,
  USB_IVR_PRODUCT_ID,
  USB_IVR_VENDOR_ID,
} from '../../../../shared/usb-ivr/protocol.ts';
import { mockDb } from '../../data/mockDb.ts';
import { authenticate, AuthedRequest, requireActiveSubscription, sanitizeString } from '../../middleware/auth.ts';
import { resolveCanonicalRole } from '../../services/rbacPolicy.ts';
import type { User } from '../../types.ts';
import { recordAuditLog } from '../../utils/dataVisibility.ts';
import { canAccessCallRecord } from '../access.ts';
import { normalizeToE164 } from '../phone.ts';
import { telephonyStore } from '../store.ts';
import {
  canManageDevice,
  canUseDevice,
  describeCaller,
  endSession,
  expireStaleSessions,
  findUsbCall,
  getActiveSession,
  ingestLines,
  linkAccount,
  matchAccounts,
  startSession,
  toClientUsbCall,
} from './service.ts';
import { getSelectedProvider, usbIvrStore, UsbIvrDevice } from './store.ts';

export function isSimulationAllowed(): boolean {
  return process.env.NODE_ENV !== 'production' || process.env.USB_IVR_SIMULATION === 'true';
}

function currentUser(req: AuthedRequest): User | undefined {
  return mockDb.users.find((u) => u.id === req.user?.sub);
}

/**
 * Blocks every Vobiz call path while the user has USB IVR selected, so a USB test can never spend
 * Vobiz credit. There is deliberately no fallback.
 */
export function requireVobizSelected(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (getSelectedProvider(req.user?.sub) === 'usb_ivr') {
    res.status(409).json({
      error: `USB IVR is selected, so this call was not sent through Vobiz. ${USB_IVR_CAPABILITIES.dial.reason} Switch to Vobiz in the softphone to place calls.`,
      code: 'USB_IVR_DIAL_UNSUPPORTED',
    });
    return;
  }
  next();
}

/** Call-control requests for a USB call must not reach the Vobiz API. */
export function rejectUsbCallControl(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (findUsbCall(String(req.params.callUuid))) {
    res.status(409).json({ error: USB_IVR_CAPABILITIES.hangup.reason, code: 'USB_IVR_CONTROL_UNSUPPORTED' });
    return;
  }
  next();
}

const deviceSchema = z.object({
  agencyId: z.string().min(1).optional(),
  label: z.string().trim().min(2).max(80),
  simNumber: z.string().trim().max(20).nullable().optional(),
  simOperator: z.string().trim().max(40).default(''),
  branch: z.string().trim().max(80).default(''),
  baudRate: z.number().int().min(1200).max(921600).default(USB_IVR_DEFAULT_BAUD_RATE),
  assignedUserIds: z.array(z.string()).max(200).default([]),
  assignedTeams: z.array(z.string().trim().min(1).max(80)).max(50).default([]),
  active: z.boolean().default(true),
});

const linesSchema = z.object({
  lines: z
    .array(
      z.object({
        clientEventId: z.string().min(8).max(80),
        raw: z.string().min(1).max(600),
        receivedAt: z.string().max(40),
      }),
    )
    .min(1)
    .max(100),
});

export function createUsbIvrRouter(): Router {
  const router = Router();
  router.use(authenticate, requireActiveSubscription);

  const audit = (user: User, action: string, device: UsbIvrDevice, details: Record<string, unknown> = {}) =>
    recordAuditLog({
      userId: user.id,
      userName: user.name,
      action,
      entity: 'usb_ivr_device',
      entityId: device.id,
      detailsJson: { agencyId: device.agencyId, label: device.label, ...details },
    });

  const describeDevice = (device: UsbIvrDevice, user: User) => {
    const session = getActiveSession(device.id);
    const online = Boolean(session && session.client === 'web-serial');
    const base = {
      id: device.id,
      label: device.label,
      simNumber: device.simNumber,
      simOperator: device.simOperator,
      branch: device.branch,
      baudRate: device.baudRate,
      active: device.active,
      online,
      status: online ? device.status : 'unknown',
      lastSeenAt: device.lastSeenAt,
      connectedBy: session?.userName ?? null,
    };
    if (!canManageDevice(user, device)) return base;
    return {
      ...base,
      agencyId: device.agencyId,
      agencyName: mockDb.agencies.find((a) => a.id === device.agencyId)?.agencyName ?? device.agencyId,
      assignedUserIds: device.assignedUserIds,
      assignedTeams: device.assignedTeams,
    };
  };

  /** Validates tenant-sensitive input. Returns an error message or the cleaned values. */
  const cleanDeviceInput = (data: z.infer<typeof deviceSchema>, agencyId: string) => {
    const simNumber = data.simNumber ? normalizeToE164(data.simNumber) : null;
    if (data.simNumber && !simNumber) return { error: 'SIM number is not a valid phone number' };
    const foreign = data.assignedUserIds.some(
      (id) => !mockDb.users.some((u) => u.id === id && u.agencyId === agencyId && !u.deletedAt),
    );
    if (foreign) return { error: 'Devices can only be assigned to users of the same agency' };
    return {
      values: {
        label: sanitizeString(data.label),
        simNumber,
        simOperator: sanitizeString(data.simOperator),
        branch: sanitizeString(data.branch),
        baudRate: data.baudRate,
        assignedUserIds: [...new Set(data.assignedUserIds)],
        assignedTeams: [...new Set(data.assignedTeams.map(sanitizeString))],
        active: data.active,
      },
    };
  };

  /* ---------------------------- Provider selection --------------------------- */

  router.get('/overview', (req: AuthedRequest, res) => {
    const user = currentUser(req);
    if (!user) return void res.status(401).json({ error: 'User not found' });
    const devices = usbIvrStore.devices.filter((d) => canUseDevice(user, d));
    res.json({
      provider: getSelectedProvider(user.id),
      usbAvailable: devices.length > 0,
      canManage: resolveCanonicalRole(user.role) !== 'EMPLOYEE',
      simulationAllowed: isSimulationAllowed() && resolveCanonicalRole(user.role) !== 'EMPLOYEE',
      capabilities: USB_IVR_CAPABILITIES,
      devices: devices.map((d) => describeDevice(d, user)),
    });
  });

  router.put('/provider', (req: AuthedRequest, res) => {
    const user = currentUser(req);
    const parsed = z.object({ provider: z.enum(['vobiz', 'usb_ivr']) }).safeParse(req.body);
    if (!user || !parsed.success) return void res.status(400).json({ error: 'Choose Vobiz or USB IVR' });
    const { provider } = parsed.data;
    if (provider === 'usb_ivr' && !usbIvrStore.devices.some((d) => canUseDevice(user, d))) {
      return void res.status(403).json({
        error: 'No active USB IVR device is assigned to you. Ask an admin to assign one in Telephony Settings.',
        code: 'NO_DEVICE_ASSIGNED',
      });
    }
    usbIvrStore.providerByUser[user.id] = provider;
    recordAuditLog({
      userId: user.id,
      userName: user.name,
      action: 'TELEPHONY_PROVIDER_SELECTED',
      entity: 'telephony',
      entityId: provider,
    });
    res.json({ provider });
  });

  /* ----------------------------- Device sessions ----------------------------- */

  router.post('/sessions', (req: AuthedRequest, res) => {
    const user = currentUser(req);
    const parsed = z
      .object({ deviceId: z.string(), client: z.enum(['web-serial', 'simulation']) })
      .safeParse(req.body);
    if (!user || !parsed.success) return void res.status(400).json({ error: 'Invalid session request' });
    const device = usbIvrStore.devices.find((d) => d.id === parsed.data.deviceId);
    if (!device || !canUseDevice(user, device)) {
      return void res.status(404).json({ error: 'Device not found, inactive or not assigned to you' });
    }
    if (parsed.data.client === 'simulation' && (!isSimulationAllowed() || !canManageDevice(user, device))) {
      return void res.status(403).json({ error: 'Simulation mode is not available here' });
    }
    const active = getActiveSession(device.id);
    if (active && active.userId !== user.id) {
      return void res.status(409).json({
        error: `${device.label} is already in use by ${active.userName}.`,
        code: 'DEVICE_IN_USE',
      });
    }
    if (active) endSession(active, 'replaced_by_same_user');
    const session = startSession(device, user, parsed.data.client);
    audit(user, 'USB_IVR_CONNECTED', device, { client: session.client });
    res.status(201).json({ session: { id: session.id }, device: describeDevice(device, user) });
  });

  const findOwnSession = (req: AuthedRequest) => {
    expireStaleSessions();
    const session = usbIvrStore.sessions.find((s) => s.id === req.params.id && s.userId === req.user?.sub);
    const device = session && usbIvrStore.devices.find((d) => d.id === session.deviceId);
    const user = currentUser(req);
    if (!session || session.endedAt || !device || !user || !canUseDevice(user, device)) return null;
    return { session, device, user };
  };

  const sessionState = (ctx: NonNullable<ReturnType<typeof findOwnSession>>) => {
    const list = ctx.session.client === 'simulation' ? usbIvrStore.simulatedCalls : telephonyStore.calls;
    const call = list.find((c) => c.usbDeviceId === ctx.device.id && c.status === 'ringing');
    const last = list.find((c) => c.usbDeviceId === ctx.device.id && c.userId === ctx.user.id);
    const present = (c: typeof call) =>
      c ? { call: toClientUsbCall(c, ctx.user), caller: describeCaller(c, ctx.user) } : null;
    return { device: describeDevice(ctx.device, ctx.user), current: present(call), last: present(last) };
  };

  const SESSION_GONE = { error: 'This device session has ended. Connect the device again.', code: 'SESSION_ENDED' };

  // A GET on purpose: it renews the lease without extending the login's inactivity timer and
  // without triggering a full database save, both of which every POST does.
  router.get('/sessions/:id', (req: AuthedRequest, res) => {
    const ctx = findOwnSession(req);
    if (!ctx) return void res.status(410).json(SESSION_GONE);
    ctx.session.lastSeenAt = new Date().toISOString();
    if (ctx.session.client === 'web-serial') ctx.device.lastSeenAt = ctx.session.lastSeenAt;
    res.json(sessionState(ctx));
  });

  router.post('/sessions/:id/lines', (req: AuthedRequest, res) => {
    const parsed = linesSchema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: 'Invalid device data' });
    const ctx = findOwnSession(req);
    if (!ctx) return void res.status(410).json(SESSION_GONE);
    ingestLines(ctx.session, ctx.device, ctx.user, parsed.data.lines);
    res.json(sessionState(ctx));
  });

  router.delete('/sessions/:id', (req: AuthedRequest, res) => {
    const ctx = findOwnSession(req);
    if (ctx) {
      endSession(ctx.session, 'disconnected');
      audit(ctx.user, 'USB_IVR_DISCONNECTED', ctx.device, { client: ctx.session.client });
    }
    res.json({ ok: true });
  });

  router.post('/calls/:callUuid/link', (req: AuthedRequest, res) => {
    const user = currentUser(req);
    const call = findUsbCall(String(req.params.callUuid));
    if (!user || !call || !canAccessCallRecord(req.user, call)) {
      return void res.status(404).json({ error: 'Call not found' });
    }
    // Only accounts that really carry the caller's number and that the agent may open are offered.
    const allowed = describeCaller(call, user).matches.some((m) => m.id === req.body?.accountId);
    const account = allowed
      ? matchAccounts(normalizeToE164(call.from), call.agencyId || '').find((a) => a.id === req.body.accountId)
      : undefined;
    if (!account) return void res.status(403).json({ error: 'This account cannot be linked to the call' });
    linkAccount(call, account);
    res.json({ call: toClientUsbCall(call, user) });
  });

  /* ------------------------------ Administration ----------------------------- */

  router.use('/admin', (req: AuthedRequest, res, next) => {
    const user = currentUser(req);
    if (!user || resolveCanonicalRole(user.role) === 'EMPLOYEE') {
      res.status(403).json({ error: 'Only admins can manage USB devices' });
      return;
    }
    next();
  });

  const findManaged = (req: AuthedRequest) => {
    const user = currentUser(req);
    const device = usbIvrStore.devices.find((d) => d.id === req.params.id);
    return user && device && canManageDevice(user, device) ? { user, device } : null;
  };

  router.get('/admin/devices', (req: AuthedRequest, res) => {
    const user = currentUser(req)!;
    const isSuper = user.role === 'Super Admin';
    res.json({
      devices: usbIvrStore.devices.filter((d) => canManageDevice(user, d)).map((d) => describeDevice(d, user)),
      users: mockDb.users
        .filter((u) => !u.deletedAt && u.active && u.agencyId && (isSuper || u.agencyId === user.agencyId))
        .map((u) => ({ id: u.id, name: u.name, role: u.role, team: u.team, agencyId: u.agencyId })),
      agencies: mockDb.agencies
        .filter((a) => !a.deletedAt && (isSuper || a.id === user.agencyId))
        .map((a) => ({ id: a.id, name: a.agencyName })),
    });
  });

  router.post('/admin/devices', (req: AuthedRequest, res) => {
    const user = currentUser(req)!;
    const parsed = deviceSchema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: 'Check the device name and settings' });
    const agencyId = user.role === 'Super Admin' ? parsed.data.agencyId : user.agencyId;
    if (!agencyId || !mockDb.agencies.some((a) => a.id === agencyId && !a.deletedAt)) {
      return void res.status(400).json({ error: 'Choose the agency that owns this device' });
    }
    const cleaned = cleanDeviceInput(parsed.data, agencyId);
    if (!cleaned.values) return void res.status(400).json({ error: cleaned.error });
    const now = new Date().toISOString();
    const device: UsbIvrDevice = {
      id: `usbd-${crypto.randomUUID()}`,
      agencyId,
      vendorId: USB_IVR_VENDOR_ID,
      productId: USB_IVR_PRODUCT_ID,
      ...cleaned.values,
      status: 'unknown',
      lastSeenAt: null,
      createdAt: now,
      createdBy: user.id,
      updatedAt: now,
    };
    usbIvrStore.devices.push(device);
    audit(user, 'USB_IVR_DEVICE_REGISTERED', device);
    res.status(201).json({ device: describeDevice(device, user) });
  });

  router.patch('/admin/devices/:id', (req: AuthedRequest, res) => {
    const ctx = findManaged(req);
    if (!ctx) return void res.status(404).json({ error: 'Device not found' });
    const { device, user } = ctx;
    const parsed = deviceSchema.safeParse({ ...device, ...req.body });
    if (!parsed.success) return void res.status(400).json({ error: 'Check the device name and settings' });
    const cleaned = cleanDeviceInput(parsed.data, device.agencyId);
    if (!cleaned.values) return void res.status(400).json({ error: cleaned.error });
    Object.assign(device, cleaned.values, { updatedAt: new Date().toISOString() });

    // Revoke the running session when its agent just lost access.
    const session = getActiveSession(device.id);
    const holder = session && mockDb.users.find((u) => u.id === session.userId);
    if (session && (!holder || !canUseDevice(holder, device))) endSession(session, 'access_revoked');
    audit(user, 'USB_IVR_DEVICE_UPDATED', device, {
      active: device.active,
      assignedUserIds: device.assignedUserIds,
      assignedTeams: device.assignedTeams,
    });
    res.json({ device: describeDevice(device, user) });
  });

  router.get('/admin/devices/:id/activity', (req: AuthedRequest, res) => {
    const ctx = findManaged(req);
    if (!ctx) return void res.status(404).json({ error: 'Device not found' });
    const { device } = ctx;
    expireStaleSessions();
    res.json({
      sessions: usbIvrStore.sessions.filter((s) => s.deviceId === device.id).slice(0, 50),
      events: usbIvrStore.events
        .filter((e) => e.deviceId === device.id)
        .slice(0, 100)
        .map((e) => ({ ...e, raw: maskRawLine(e.raw) })),
      audit: mockDb.auditLogs
        .filter((a) => a.entity === 'usb_ivr_device' && a.entityId === device.id)
        .slice(0, 50)
        .map((a) => ({ id: a.id, action: a.action, userName: a.userName, createdAt: a.createdAt })),
    });
  });

  return router;
}

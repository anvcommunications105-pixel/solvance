import crypto from 'crypto';
import { parseUsbIvrLine } from '../../../../shared/usb-ivr/protocol.ts';
import { mockDb } from '../../data/mockDb.ts';
import { isAccountAssignedToEmployee, resolveCanonicalRole } from '../../services/rbacPolicy.ts';
import type { Account, User } from '../../types.ts';
import { getEffectiveCallingPermissions, resolveFieldVisibility } from '../../utils/dataVisibility.ts';
import { maskPhoneNumber, normalizeToE164 } from '../phone.ts';
import { telephonyStore } from '../store.ts';
import type { TelephonyCallRecord } from '../types.ts';
import { trimUsbIvrStore, usbIvrStore, UsbIvrDevice, UsbIvrSession } from './store.ts';

/** A session that has not polled for this long no longer holds the device. */
export const SESSION_LEASE_MS = 90_000;
/** The device may repeat an event shortly after a call ended; a later repeat is a new call. */
const REPEAT_WINDOW_MS = 10 * 60_000;
const OPEN = 'ringing';

export interface IncomingLine {
  clientEventId: string;
  raw: string;
  receivedAt: string;
}

export function isDeviceAssignedTo(device: UsbIvrDevice, user: User): boolean {
  return (
    device.agencyId === user.agencyId &&
    (device.assignedUserIds.includes(user.id) || Boolean(user.team && device.assignedTeams.includes(user.team)))
  );
}

export function canManageDevice(user: User, device: Pick<UsbIvrDevice, 'agencyId'>): boolean {
  if (user.role === 'Super Admin') return true;
  return resolveCanonicalRole(user.role) === 'AGENCY_ADMIN' && user.agencyId === device.agencyId;
}

export function canUseDevice(user: User, device: UsbIvrDevice): boolean {
  return device.active && (canManageDevice(user, device) || isDeviceAssignedTo(device, user));
}

function callList(session: UsbIvrSession): TelephonyCallRecord[] {
  return session.client === 'simulation' ? usbIvrStore.simulatedCalls : telephonyStore.calls;
}

export function findUsbCall(callUuid: string): TelephonyCallRecord | undefined {
  return (
    telephonyStore.calls.find((c) => c.source === 'usb_ivr' && c.callUuid === callUuid) ||
    usbIvrStore.simulatedCalls.find((c) => c.callUuid === callUuid)
  );
}

function openCalls(session: UsbIvrSession): TelephonyCallRecord[] {
  return callList(session).filter((c) => c.usbDeviceId === session.deviceId && c.status === OPEN);
}

function closeCall(call: TelephonyCallRecord, endedAt: string, verified: boolean, cause: string): void {
  // The device never says whether the call was answered, so this is neither "completed" nor "missed".
  call.status = 'ended';
  call.endedAt = endedAt;
  call.endTimeVerified = verified;
  call.hangupCause = cause;
  call.engagedSeconds = verified
    ? Math.max(0, Math.round((Date.parse(endedAt) - Date.parse(call.startedAt)) / 1000))
    : undefined;
}

export function endSession(session: UsbIvrSession, reason: string, at = new Date().toISOString()): void {
  if (session.endedAt) return;
  session.endedAt = at;
  session.endReason = reason;
  for (const call of openCalls(session)) closeCall(call, at, false, 'DEVICE_DISCONNECTED');
  const device = usbIvrStore.devices.find((d) => d.id === session.deviceId);
  if (device) device.status = 'unknown';
}

export function expireStaleSessions(now = Date.now()): void {
  for (const s of usbIvrStore.sessions) {
    if (!s.endedAt && now - Date.parse(s.lastSeenAt) > SESSION_LEASE_MS) {
      endSession(s, 'lease_expired', s.lastSeenAt);
    }
  }
}

export function getActiveSession(deviceId: string): UsbIvrSession | undefined {
  expireStaleSessions();
  return usbIvrStore.sessions.find((s) => s.deviceId === deviceId && !s.endedAt);
}

export function startSession(device: UsbIvrDevice, user: User, client: UsbIvrSession['client']): UsbIvrSession {
  const now = new Date().toISOString();
  const session: UsbIvrSession = {
    id: `usbs-${crypto.randomUUID()}`,
    deviceId: device.id,
    agencyId: device.agencyId,
    userId: user.id,
    userName: user.name,
    client,
    startedAt: now,
    lastSeenAt: now,
    endedAt: null,
    endReason: null,
  };
  usbIvrStore.sessions.unshift(session);
  if (client === 'web-serial') device.lastSeenAt = now;
  trimUsbIvrStore();
  return session;
}

export function matchAccounts(number: string | null, agencyId: string): Account[] {
  if (!number) return [];
  return mockDb.accounts.filter(
    (a) =>
      !a.deletedAt &&
      (a.agencyId || 'ag-1') === agencyId &&
      (normalizeToE164(a.phone) === number || normalizeToE164(a.altPhone || '') === number),
  );
}

function canSeeAccount(user: User, account: Account): boolean {
  if (user.role === 'Super Admin') return true;
  if ((account.agencyId || 'ag-1') !== user.agencyId) return false;
  return resolveCanonicalRole(user.role) !== 'EMPLOYEE' || isAccountAssignedToEmployee(account, user.id, user.name);
}

export function linkAccount(call: TelephonyCallRecord, account: Account): void {
  call.accountId = account.id;
  call.accountNumber = account.accountNumber;
  call.customerName = account.customerName;
  call.overdueAmount = account.overdueAmount;
  call.campaign = account.campaign;
}

function createIncomingCall(
  session: UsbIvrSession,
  device: UsbIvrDevice,
  user: User,
  rawNumber: string,
  eventId: string,
  receivedAt: string,
): TelephonyCallRecord {
  const e164 = normalizeToE164(rawNumber);
  const from = e164 || rawNumber || 'Unknown';
  const sim = device.simNumber || '';
  const id = crypto.randomUUID();
  const call: TelephonyCallRecord = {
    id: `usbc-${id}`,
    callUuid: `usb-${id}`,
    source: 'usb_ivr',
    usbDeviceId: device.id,
    usbEventId: eventId,
    simulated: session.client === 'simulation' || undefined,
    agencyId: device.agencyId,
    userId: user.id,
    agentId: user.id,
    agentName: user.name,
    direction: 'inbound',
    from,
    to: sim,
    maskedFrom: maskPhoneNumber(from),
    maskedTo: sim ? maskPhoneNumber(sim) : device.label,
    status: OPEN,
    startedAt: receivedAt,
    durationSec: 0,
    billsec: 0,
    costInr: 0,
    recordingReady: false,
    recordingStatus: 'not_recorded',
  };
  const visible = matchAccounts(e164, device.agencyId).filter((a) => canSeeAccount(user, a));
  // Several accounts can share a phone. Link only when there is no choice to make.
  if (visible.length === 1) linkAccount(call, visible[0]);
  return call;
}

function clampReceivedAt(value: string): string {
  const now = Date.now();
  const ms = Date.parse(value);
  return new Date(Number.isFinite(ms) && ms <= now && now - ms < 86_400_000 ? ms : now).toISOString();
}

/** Applies raw device lines in order. Lines already received (same clientEventId) are skipped. */
export function ingestLines(session: UsbIvrSession, device: UsbIvrDevice, user: User, lines: IncomingLine[]): void {
  const seen = new Set(usbIvrStore.events.filter((e) => e.deviceId === device.id).map((e) => e.clientEventId));
  const calls = callList(session);
  const real = session.client === 'web-serial';

  for (const line of lines) {
    if (seen.has(line.clientEventId)) continue;
    seen.add(line.clientEventId);
    const msg = parseUsbIvrLine(line.raw);
    if (!msg) continue;

    const receivedAt = clampReceivedAt(line.receivedAt);
    let callUuid: string | null = null;
    let duplicate = false;
    let eventId: string | null = null;
    let deviceTimestamp: string | null = null;

    if (msg.type === 'incoming') {
      eventId = msg.eventId;
      const number = normalizeToE164(msg.callerNumber) || msg.callerNumber || 'Unknown';
      const existing = calls.find(
        (c) =>
          c.usbDeviceId === device.id &&
          c.usbEventId === msg.eventId &&
          c.from === number &&
          (c.status === OPEN || Date.parse(receivedAt) - Date.parse(c.endedAt || c.startedAt) < REPEAT_WINDOW_MS),
      );
      if (existing) {
        duplicate = true;
        callUuid = existing.callUuid;
      } else {
        const call = createIncomingCall(session, device, user, msg.callerNumber, msg.eventId, receivedAt);
        calls.unshift(call);
        callUuid = call.callUuid;
      }
    } else if (msg.type === 'record') {
      eventId = msg.eventId;
      deviceTimestamp = msg.deviceTimestamp;
      const number = normalizeToE164(msg.callerNumber) || msg.callerNumber;
      const call = calls.find(
        (c) => c.usbDeviceId === device.id && c.usbEventId === msg.eventId && c.from === number,
      );
      if (call) {
        call.deviceTimestamp = msg.deviceTimestamp || undefined;
        callUuid = call.callUuid;
      }
    } else if (msg.type === 'status') {
      if (msg.status === 'free') {
        for (const call of openCalls(session)) {
          closeCall(call, receivedAt, true, 'DEVICE_FREE');
          callUuid = call.callUuid;
        }
      }
      const repeated = real && device.status === msg.status && !callUuid;
      if (real) device.status = msg.status;
      // The device may repeat its status; only changes are worth keeping.
      if (repeated) continue;
    }

    usbIvrStore.events.unshift({
      id: `usbe-${crypto.randomUUID()}`,
      clientEventId: line.clientEventId,
      deviceId: device.id,
      agencyId: device.agencyId,
      sessionId: session.id,
      type: msg.type === 'status' ? msg.status : msg.type,
      raw: msg.raw,
      eventId,
      deviceTimestamp,
      receivedAt,
      callUuid,
      duplicate,
    });
  }

  session.lastSeenAt = new Date().toISOString();
  if (real) device.lastSeenAt = session.lastSeenAt;
  trimUsbIvrStore();
}

function mayViewFullNumber(user: User): boolean {
  return getEffectiveCallingPermissions(user.role).viewFullMobile && resolveFieldVisibility('mobile', user.role) === 'show';
}

/** Removes the full caller number for roles that may only see masked numbers. */
export function toClientUsbCall(call: TelephonyCallRecord, user?: User): TelephonyCallRecord {
  if (user && mayViewFullNumber(user)) return call;
  return { ...call, from: call.maskedFrom, to: call.maskedTo };
}

export function describeCaller(call: TelephonyCallRecord, user: User) {
  const matches = matchAccounts(normalizeToE164(call.from), call.agencyId || '');
  const visible = matches.filter((a) => canSeeAccount(user, a));
  return {
    matches: visible.slice(0, 10).map((a) => ({
      id: a.id,
      accountNumber: a.accountNumber,
      customerName: a.customerName,
      overdueAmount: resolveFieldVisibility('due_amount', user.role, a.portfolioId) === 'show' ? a.overdueAmount : null,
      bucket: a.bucket,
      campaign: a.campaign,
      agentName: a.agentName,
    })),
    /** The caller is a customer, but this agent is not allowed to open the account. */
    restricted: visible.length === 0 && matches.length > 0,
  };
}

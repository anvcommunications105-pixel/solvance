import { mockDb } from '../data/mockDb.ts';
import { AuthPayload, isAgencyAdminRole, isSuperAdminRole } from '../middleware/auth.ts';
import { normalizeToE164 } from './phone.ts';
import { SipEndpoint, TelephonyCallRecord } from './types.ts';
import { isUsbIvrCall } from './usbIvr/store.ts';

function getViewerAgencyId(userPayload: AuthPayload): string | null {
  const userRecord = mockDb.users.find((u) => u.id === userPayload.sub);
  return userRecord?.agencyId ?? userPayload.agencyId ?? null;
}

function callBelongsToAgency(call: TelephonyCallRecord, agencyId: string): boolean {
  if (call.agencyId) {
    return call.agencyId === agencyId;
  }
  const callUserId = call.userId || call.agentId;
  if (callUserId) {
    const owner = mockDb.users.find((u) => u.id === callUserId);
    return owner?.agencyId === agencyId;
  }
  const agencyNumbers = new Set(
    mockDb.assignedNumbers
      .filter((n) => n.agencyId === agencyId)
      .map((n) => normalizeToE164(n.phoneNumber))
      .filter(Boolean),
  );
  const fromNorm = normalizeToE164(call.from);
  const toNorm = normalizeToE164(call.to);
  const matchesAgencyNumber = (num: string | null) => {
    if (!num || !agencyNumbers.has(num)) return false;
    const otherAgencyCount = new Set(
      mockDb.assignedNumbers
        .filter((n) => normalizeToE164(n.phoneNumber) === num && n.status === 'active')
        .map((n) => n.agencyId),
    ).size;
    return otherAgencyCount <= 1;
  };
  return matchesAgencyNumber(fromNorm) || matchesAgencyNumber(toNorm);
}

/**
 * Enforces multi-tenant RBAC scoping for call logs, calling reports, and call recordings.
 * - Super Admin: full access across all agencies.
 * - Agency Admin (or Admin): scoped strictly to calls matching their own agencyId.
 * - Employee / Agent / FOS / Manager: scoped strictly to their own userId / assigned number.
 */
export function canAccessCallRecord(
  userPayload: AuthPayload | undefined,
  call: TelephonyCallRecord,
): boolean {
  if (!userPayload) return false;
  if (isSuperAdminRole(userPayload.role)) return true;

  const userRecord = mockDb.users.find((u) => u.id === userPayload.sub);
  const userAgencyId = getViewerAgencyId(userPayload);

  if (isAgencyAdminRole(userPayload.role)) {
    return userAgencyId ? callBelongsToAgency(call, userAgencyId) : false;
  }

  // Employee / Agent / FOS / Manager: strictly own calls
  if (call.agencyId && userAgencyId && call.agencyId !== userAgencyId) {
    return false;
  }
  if (call.userId || call.agentId) {
    return call.userId === userPayload.sub || call.agentId === userPayload.sub;
  }

  const assignedRecord = mockDb.assignedNumbers.find(
    (n) => n.assignedUserId === userPayload.sub && n.status === 'active',
  );
  const assignedNumber = assignedRecord?.phoneNumber
    ? normalizeToE164(assignedRecord.phoneNumber)
    : userRecord?.assignedMobileNumber
      ? normalizeToE164(userRecord.assignedMobileNumber)
      : null;

  if (assignedNumber) {
    const activeAssignees = mockDb.assignedNumbers.filter(
      (n) => normalizeToE164(n.phoneNumber) === assignedNumber && n.status === 'active',
    ).length;
    if (activeAssignees <= 1) {
      const fromNorm = normalizeToE164(call.from);
      const toNorm = normalizeToE164(call.to);
      if (fromNorm === assignedNumber || toNorm === assignedNumber) return true;
    }
  }
  return false;
}

/**
 * Supervisor board scoping. A Manager sees the whole agency here, unlike in canAccessCallRecord,
 * except for USB IVR calls, which keep their stricter rule.
 */
export function canSuperviseCall(userPayload: AuthPayload | undefined, call: TelephonyCallRecord): boolean {
  if (!userPayload) return false;
  if (isUsbIvrCall(call) || userPayload.role !== 'Manager') return canAccessCallRecord(userPayload, call);
  const agencyId = getViewerAgencyId(userPayload);
  return agencyId ? callBelongsToAgency(call, agencyId) : false;
}

/**
 * Super Admin sees every endpoint, Agency Admin and Manager those of their agency's users, everyone else their own.
 * An endpoint whose agentId matches no user is visible to Super Admin only.
 */
export function canViewEndpoint(userPayload: AuthPayload | undefined, endpoint: SipEndpoint): boolean {
  if (!userPayload) return false;
  if (isSuperAdminRole(userPayload.role)) return true;
  if (!isAgencyAdminRole(userPayload.role) && userPayload.role !== 'Manager') {
    return endpoint.agentId === userPayload.sub;
  }
  const agencyId = getViewerAgencyId(userPayload);
  const owner = mockDb.users.find((u) => u.id === endpoint.agentId);
  return Boolean(agencyId) && owner?.agencyId === agencyId;
}

/** Fields listed one by one so that SIP credentials never reach a response. */
export function toClientEndpoint(endpoint: SipEndpoint) {
  return {
    id: endpoint.id,
    agentId: endpoint.agentId,
    agentName: endpoint.agentName,
    sipUri: endpoint.sipUri,
    registered: endpoint.registered,
  };
}

import type { TelephonyProviderId } from '../../../../shared/usb-ivr/protocol.ts';
import type { TelephonyCallRecord } from '../types.ts';

export interface UsbIvrDevice {
  id: string;
  agencyId: string;
  label: string;
  vendorId: number;
  productId: number;
  baudRate: number;
  simNumber: string | null;
  simOperator: string;
  branch: string;
  assignedUserIds: string[];
  assignedTeams: string[];
  active: boolean;
  status: 'free' | 'busy' | 'unknown';
  lastSeenAt: string | null;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
}

export interface UsbIvrSession {
  id: string;
  deviceId: string;
  agencyId: string;
  userId: string;
  userName: string;
  client: 'web-serial' | 'simulation';
  startedAt: string;
  lastSeenAt: string;
  endedAt: string | null;
  endReason: string | null;
}

export interface UsbIvrEvent {
  id: string;
  clientEventId: string;
  deviceId: string;
  agencyId: string;
  sessionId: string;
  type: string;
  raw: string;
  eventId: string | null;
  deviceTimestamp: string | null;
  receivedAt: string;
  callUuid: string | null;
  duplicate: boolean;
}

export interface PersistedUsbIvr {
  devices: UsbIvrDevice[];
  sessions: UsbIvrSession[];
  events: UsbIvrEvent[];
  providerByUser: Record<string, TelephonyProviderId>;
}

const MAX_SESSIONS = 500;
const MAX_EVENTS = 2000;

export const usbIvrStore = {
  devices: [] as UsbIvrDevice[],
  sessions: [] as UsbIvrSession[],
  events: [] as UsbIvrEvent[],
  providerByUser: {} as Record<string, TelephonyProviderId>,
  /** Simulated calls live in memory only and never enter the business call history. */
  simulatedCalls: [] as TelephonyCallRecord[],
};

export function snapshotUsbIvr(): PersistedUsbIvr {
  const simulated = new Set(usbIvrStore.sessions.filter((s) => s.client === 'simulation').map((s) => s.id));
  return {
    devices: usbIvrStore.devices,
    sessions: usbIvrStore.sessions.filter((s) => !simulated.has(s.id)).slice(0, MAX_SESSIONS),
    events: usbIvrStore.events.filter((e) => !simulated.has(e.sessionId)).slice(0, MAX_EVENTS),
    providerByUser: usbIvrStore.providerByUser,
  };
}

/** Snapshots written before this feature have no `usbIvr` section, so every field is optional. */
export function applyUsbIvrSnapshot(data?: Partial<PersistedUsbIvr>): void {
  usbIvrStore.devices = Array.isArray(data?.devices) ? data.devices : [];
  usbIvrStore.sessions = Array.isArray(data?.sessions) ? data.sessions : [];
  usbIvrStore.events = Array.isArray(data?.events) ? data.events : [];
  usbIvrStore.providerByUser = data?.providerByUser ?? {};
  usbIvrStore.simulatedCalls = [];
}

export function trimUsbIvrStore(): void {
  if (usbIvrStore.events.length > MAX_EVENTS) usbIvrStore.events.length = MAX_EVENTS;
  if (usbIvrStore.sessions.length > MAX_SESSIONS) usbIvrStore.sessions.length = MAX_SESSIONS;
  if (usbIvrStore.simulatedCalls.length > 50) usbIvrStore.simulatedCalls.length = 50;
}

export function getSelectedProvider(userId?: string | null): TelephonyProviderId {
  return (userId && usbIvrStore.providerByUser[userId]) || 'vobiz';
}

export function isUsbIvrCall(call: Pick<TelephonyCallRecord, 'source'>): boolean {
  return call.source === 'usb_ivr';
}

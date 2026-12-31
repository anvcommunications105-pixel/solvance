import { create } from 'zustand';
import type { CapabilityInfo, TelephonyProviderId, UsbIvrCapability } from '../../shared/usb-ivr/protocol';
import { ApiError, apiFetch } from '@/services/api';
import {
  choosePort,
  findAllowedPort,
  isConnectedInAnotherTab,
  onDevicePlugged,
  openConnection,
  SerialConnection,
} from '@/services/usbSerial';
import { TelephonyCall, useTelephonyStore } from './useTelephonyStore';

export interface UsbDeviceSummary {
  id: string;
  label: string;
  simNumber: string | null;
  simOperator: string;
  branch: string;
  baudRate: number;
  active: boolean;
  online: boolean;
  status: 'free' | 'busy' | 'unknown';
  lastSeenAt: string | null;
  connectedBy: string | null;
}

export interface CallerMatch {
  id: string;
  accountNumber: string;
  customerName: string;
  overdueAmount: number | null;
  bucket: string;
  campaign: string;
  agentName: string;
}

export interface UsbCallView {
  call: TelephonyCall;
  caller: { matches: CallerMatch[]; restricted: boolean };
}

interface Overview {
  provider: TelephonyProviderId;
  usbAvailable: boolean;
  canManage: boolean;
  simulationAllowed: boolean;
  capabilities: Record<UsbIvrCapability, CapabilityInfo>;
  devices: UsbDeviceSummary[];
}

interface SessionState {
  device: UsbDeviceSummary;
  current: UsbCallView | null;
  last: UsbCallView | null;
}

export interface ActivityLine {
  id: string;
  raw: string;
  type: string;
  at: string;
}

type Connection = 'disconnected' | 'connecting' | 'connected' | 'simulation';

interface UsbIvrState {
  overview: Overview | null;
  provider: TelephonyProviderId;
  connection: Connection;
  device: UsbDeviceSummary | null;
  /** Live status straight from the port. */
  lineStatus: 'free' | 'busy' | 'unknown';
  current: UsbCallView | null;
  activity: ActivityLine[];
  pendingUploads: number;
  error: string | null;
  loadOverview: () => Promise<void>;
  selectProvider: (provider: TelephonyProviderId) => Promise<void>;
  connect: (deviceId: string) => Promise<void>;
  startSimulation: (deviceId: string) => Promise<void>;
  simulateLine: (raw: string) => void;
  disconnect: () => Promise<void>;
  linkAccount: (accountId: string) => Promise<void>;
  reset: () => Promise<void>;
}

const POLL_MS = 20_000;
const MAX_QUEUE = 500;
/** The device this browser was connected to, so that a page reload can connect again by itself. */
const LAST_DEVICE_KEY = 'solvance-usb-ivr-device';

interface QueuedLine {
  clientEventId: string;
  raw: string;
  receivedAt: string;
}

// Connection resources live outside React so that minimising the softphone does not drop the device.
let serial: SerialConnection | null = null;
let sessionId: string | null = null;
let queue: QueuedLine[] = [];
let uploading = false;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let pollTimer: ReturnType<typeof setInterval> | undefined;
let stopPlugListener: (() => void) | null = null;
let currentUuid: string | null = null;
let autoConnectTried = false;

const message = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

export const useUsbIvrStore = create<UsbIvrState>((set, get) => {
  const applyState = (state: SessionState) => {
    const previous = currentUuid;
    currentUuid = state.current?.call.callUuid ?? null;
    set({ device: state.device, current: state.current });
    // The call that was ringing is over: ask for a disposition.
    if (previous && previous !== currentUuid && state.last?.call.callUuid === previous && !state.last.call.disposition) {
      useTelephonyStore.getState().setWrapUpCall(state.last.call);
    }
  };

  const stopResources = async () => {
    clearInterval(pollTimer);
    clearTimeout(retryTimer);
    stopPlugListener?.();
    stopPlugListener = null;
    const open = serial;
    serial = null;
    await open?.close();
    sessionId = null;
    queue = [];
    currentUuid = null;
    set({ connection: 'disconnected', lineStatus: 'unknown', current: null, device: null, pendingUploads: 0 });
  };

  const handleFailure = async (err: unknown): Promise<void> => {
    if (err instanceof ApiError && err.status === 410) {
      await stopResources();
      set({ error: err.message });
    }
  };

  /** Sends queued lines in order. Each line has a stable id, so a retry can never create a second call. */
  const upload = async () => {
    if (uploading || !sessionId || queue.length === 0) return;
    uploading = true;
    const batch = queue.slice(0, 100);
    const target = sessionId;
    try {
      const state = await apiFetch<SessionState>(`/usb-ivr/sessions/${target}/lines`, {
        method: 'POST',
        body: JSON.stringify({ lines: batch }),
      });
      if (sessionId !== target) return;
      queue = queue.slice(batch.length);
      set({ pendingUploads: queue.length, error: null });
      applyState(state);
    } catch (err) {
      if (sessionId !== target) return;
      if (err instanceof ApiError && err.status === 410) {
        await handleFailure(err);
        return;
      }
      set({ error: `Call events are waiting to be saved: ${message(err, 'server unreachable')}` });
      clearTimeout(retryTimer);
      retryTimer = setTimeout(() => void upload(), 5000);
      return;
    } finally {
      uploading = false;
    }
    if (queue.length > 0) void upload();
  };

  const receive = (raw: string, type: string, status?: 'free' | 'busy') => {
    const at = new Date().toISOString();
    const id = crypto.randomUUID();
    if (status) {
      // Devices may repeat their status. Only changes matter.
      if (status === get().lineStatus) return;
      set({ lineStatus: status });
    }
    set((s) => ({ activity: [{ id, raw, type, at }, ...s.activity].slice(0, 50) }));
    queue = [...queue, { clientEventId: id, raw: raw.slice(0, 600), receivedAt: at }].slice(-MAX_QUEUE);
    set({ pendingUploads: queue.length });
    void upload();
  };

  const startPolling = () => {
    clearInterval(pollTimer);
    pollTimer = setInterval(() => {
      if (!sessionId) return;
      const target = sessionId;
      apiFetch<SessionState>(`/usb-ivr/sessions/${target}`)
        .then((state) => {
          if (sessionId === target && queue.length === 0) applyState(state);
        })
        .catch(handleFailure);
    }, POLL_MS);
  };

  const beginSession = async (deviceId: string, client: 'web-serial' | 'simulation') => {
    const res = await apiFetch<{ session: { id: string }; device: UsbDeviceSummary }>('/usb-ivr/sessions', {
      method: 'POST',
      body: JSON.stringify({ deviceId, client }),
    });
    sessionId = res.session.id;
    set({ device: res.device, activity: [], error: null });
    startPolling();
    return res.device;
  };

  const endSession = async () => {
    const id = sessionId;
    await stopResources();
    if (id) await apiFetch(`/usb-ivr/sessions/${id}`, { method: 'DELETE' }).catch(() => undefined);
  };

  const attach = async (deviceId: string, port: Awaited<ReturnType<typeof choosePort>>) => {
    if (!port) return;
    set({ connection: 'connecting', error: null });
    try {
      const device = await beginSession(deviceId, 'web-serial');
      serial = await openConnection(port, device.baudRate, {
        onMessage: (msg) => receive(msg.raw, msg.type, msg.type === 'status' ? msg.status : undefined),
        onLost: () => {
          serial = null;
          void endSession().then(() => {
            set({ error: 'The USB device was unplugged. It reconnects when you plug it back in.' });
            stopPlugListener = onDevicePlugged(() => {
              if (get().connection !== 'disconnected' || get().provider !== 'usb_ivr') return;
              void findAllowedPort().then((p) => attach(deviceId, p));
            });
          });
        },
      });
      set({ connection: 'connected' });
      localStorage.setItem(LAST_DEVICE_KEY, deviceId);
    } catch (err) {
      await endSession();
      set({ error: message(err, 'Could not connect to the device') });
    }
  };

  /** Runs once per page load, only for a device the user connected before and did not disconnect. */
  const autoConnect = async () => {
    const deviceId = localStorage.getItem(LAST_DEVICE_KEY);
    const known = get().overview?.devices.some((d) => d.id === deviceId && d.active);
    if (autoConnectTried || !deviceId || !known || get().provider !== 'usb_ivr') return;
    autoConnectTried = true;
    // Starting a session here would end the one in the other tab.
    if (await isConnectedInAnotherTab()) return;
    const port = await findAllowedPort();
    if (port && get().connection === 'disconnected') await attach(deviceId, port);
  };

  return {
    overview: null,
    provider: 'vobiz',
    connection: 'disconnected',
    device: null,
    lineStatus: 'unknown',
    current: null,
    activity: [],
    pendingUploads: 0,
    error: null,

    loadOverview: async () => {
      const overview = await apiFetch<Overview>('/usb-ivr/overview');
      set({ overview, provider: overview.provider });
      void autoConnect().catch(() => undefined);
    },

    selectProvider: async (provider) => {
      if (provider === get().provider) return;
      if (provider === 'vobiz') await get().disconnect();
      try {
        await apiFetch('/usb-ivr/provider', { method: 'PUT', body: JSON.stringify({ provider }) });
        set({ provider, error: null });
      } catch (err) {
        set({ error: message(err, 'Could not switch provider') });
      }
    },

    connect: async (deviceId) => {
      stopPlugListener?.();
      stopPlugListener = null;
      try {
        await attach(deviceId, await choosePort());
      } catch (err) {
        set({ error: message(err, 'Could not open the device chooser') });
      }
    },

    startSimulation: async (deviceId) => {
      try {
        await beginSession(deviceId, 'simulation');
        set({ connection: 'simulation' });
      } catch (err) {
        set({ error: message(err, 'Could not start the simulation') });
      }
    },

    simulateLine: (raw) => {
      if (get().connection !== 'simulation') return;
      const status = raw === 'FREE' ? 'free' : raw === 'BUSY' ? 'busy' : undefined;
      receive(raw, status ? 'status' : raw.startsWith('INUM:') ? 'incoming' : 'record', status);
    },

    disconnect: async () => {
      localStorage.removeItem(LAST_DEVICE_KEY);
      await endSession();
    },

    linkAccount: async (accountId) => {
      const view = get().current;
      if (!view) return;
      const res = await apiFetch<{ call: TelephonyCall }>(
        `/usb-ivr/calls/${encodeURIComponent(view.call.callUuid)}/link`,
        { method: 'POST', body: JSON.stringify({ accountId }) },
      );
      if (get().current?.call.callUuid === res.call.callUuid) set({ current: { ...view, call: res.call } });
    },

    reset: async () => {
      await stopResources();
      autoConnectTried = false;
      set({ overview: null, provider: 'vobiz', activity: [], error: null });
    },
  };
});

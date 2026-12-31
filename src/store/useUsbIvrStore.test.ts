import { beforeEach, describe, expect, it, vi } from 'vitest';

const serial = vi.hoisted(() => ({
  choosePort: vi.fn(),
  findAllowedPort: vi.fn(),
  isConnectedInAnotherTab: vi.fn(),
  onDevicePlugged: vi.fn(() => () => undefined),
  openConnection: vi.fn(),
}));
const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('@/services/usbSerial', () => serial);
vi.mock('@/services/api', () => ({ apiFetch, ApiError: class extends Error {} }));

const KEY = 'solvance-usb-ivr-device';
const device = { id: 'd1', active: true, baudRate: 9600 };
let provider: string;

const loadPage = async () => {
  vi.resetModules();
  const { useUsbIvrStore } = await import('./useUsbIvrStore');
  await useUsbIvrStore.getState().loadOverview();
  await new Promise((r) => setTimeout(r, 20));
  return useUsbIvrStore;
};

describe('USB IVR automatic connection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Newer Node versions define their own empty localStorage, which hides the one from jsdom.
    const saved = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => saved.get(k) ?? null,
      setItem: (k: string, v: string) => saved.set(k, v),
      removeItem: (k: string) => saved.delete(k),
    });
    provider = 'usb_ivr';
    serial.findAllowedPort.mockResolvedValue({});
    serial.choosePort.mockResolvedValue({});
    serial.isConnectedInAnotherTab.mockResolvedValue(false);
    serial.openConnection.mockResolvedValue({ close: async () => undefined });
    apiFetch.mockImplementation(async (path: string) =>
      path === '/usb-ivr/overview' ? { provider, devices: [device] } : { session: { id: 's1' }, device },
    );
  });

  it('connects again after a reload, until the user disconnects', async () => {
    let store = await loadPage();
    expect(store.getState().connection).toBe('disconnected');
    await store.getState().connect('d1');
    expect(store.getState().connection).toBe('connected');

    store = await loadPage();
    expect(store.getState().connection).toBe('connected');
    await store.getState().disconnect();

    store = await loadPage();
    expect(store.getState().connection).toBe('disconnected');
  });

  it('stays out of the way of another tab, Vobiz and devices it may not use', async () => {
    localStorage.setItem(KEY, 'd1');
    serial.isConnectedInAnotherTab.mockResolvedValue(true);
    await loadPage();
    serial.isConnectedInAnotherTab.mockResolvedValue(false);
    provider = 'vobiz';
    await loadPage();
    provider = 'usb_ivr';
    localStorage.setItem(KEY, 'someone-elses');
    await loadPage();
    expect(serial.openConnection).not.toHaveBeenCalled();
    expect(apiFetch).not.toHaveBeenCalledWith('/usb-ivr/sessions', expect.anything());
  });
});

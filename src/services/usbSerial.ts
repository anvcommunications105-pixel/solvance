import {
  USB_IVR_PRODUCT_ID,
  USB_IVR_VENDOR_ID,
  UsbIvrMessage,
  UsbIvrStreamParser,
} from '../../shared/usb-ivr/protocol';

/** The parts of the Web Serial API used here. TypeScript's DOM library does not include it. */
interface SerialPortLike extends EventTarget {
  readonly readable: ReadableStream<Uint8Array> | null;
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  getInfo(): { usbVendorId?: number; usbProductId?: number };
}
interface SerialLike extends EventTarget {
  requestPort(options: { filters: { usbVendorId: number; usbProductId: number }[] }): Promise<SerialPortLike>;
  getPorts(): Promise<SerialPortLike[]>;
}

const IDLE_FLUSH_MS = 300;
const LOCK_NAME = 'solvance-usb-ivr';

function getSerial(): SerialLike | null {
  return (navigator as unknown as { serial?: SerialLike }).serial ?? null;
}

export function isWebSerialSupported(): boolean {
  return window.isSecureContext && getSerial() !== null;
}

function isIvrPort(port: SerialPortLike): boolean {
  const info = port.getInfo();
  return info.usbVendorId === USB_IVR_VENDOR_ID && info.usbProductId === USB_IVR_PRODUCT_ID;
}

/** Shows the browser's device chooser. Must be called from a click. Returns null if dismissed. */
export async function choosePort(): Promise<SerialPortLike | null> {
  const serial = getSerial();
  if (!serial) return null;
  try {
    return await serial.requestPort({
      filters: [{ usbVendorId: USB_IVR_VENDOR_ID, usbProductId: USB_IVR_PRODUCT_ID }],
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'NotFoundError') return null;
    throw err;
  }
}

/** Returns the port the user already allowed, if exactly one matching device is plugged in. */
export async function findAllowedPort(): Promise<SerialPortLike | null> {
  const ports = ((await getSerial()?.getPorts()) ?? []).filter(isIvrPort);
  return ports.length === 1 ? ports[0] : null;
}

export function onDevicePlugged(handler: () => void): () => void {
  const serial = getSerial();
  serial?.addEventListener('connect', handler);
  return () => serial?.removeEventListener('connect', handler);
}

export interface SerialConnection {
  close(): Promise<void>;
}

/**
 * Opens the port and streams parsed messages. This connection is read-only: nothing is ever written
 * to the device, because its command protocol is undocumented.
 */
export async function openConnection(
  port: SerialPortLike,
  baudRate: number,
  handlers: { onMessage: (msg: UsbIvrMessage) => void; onLost: () => void },
): Promise<SerialConnection> {
  const releaseLock = await acquireTabLock();
  try {
    await port.open({ baudRate });
  } catch {
    releaseLock();
    throw new Error(
      'The device could not be opened. Close PuTTY or any other program using it, then try again.',
    );
  }

  const parser = new UsbIvrStreamParser();
  const decoder = new TextDecoder();
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let closing = false;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;

  const readLoop = async () => {
    // A framing or parity error ends the stream but not the port, so keep taking new readers.
    while (port.readable && !closing) {
      reader = port.readable.getReader();
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          clearTimeout(idleTimer);
          parser.push(decoder.decode(value, { stream: true })).forEach(handlers.onMessage);
          idleTimer = setTimeout(() => parser.flushIdle().forEach(handlers.onMessage), IDLE_FLUSH_MS);
        }
      } catch {
        parser.reset();
      } finally {
        reader.releaseLock();
        reader = null;
      }
    }
  };

  const finished = readLoop().then(async () => {
    clearTimeout(idleTimer);
    await port.close().catch(() => undefined);
    releaseLock();
    if (!closing) handlers.onLost();
  });

  return {
    async close() {
      closing = true;
      await reader?.cancel().catch(() => undefined);
      await finished;
    },
  };
}

/** Holds a cross-tab lock so that two Solvance tabs cannot both control the device. */
export async function isConnectedInAnotherTab(): Promise<boolean> {
  const state = await navigator.locks?.query();
  return Boolean(state?.held?.some((l) => l.name === LOCK_NAME));
}

async function acquireTabLock(): Promise<() => void> {
  if (!navigator.locks) return () => undefined;
  return new Promise((resolve, reject) => {
    void navigator.locks.request(LOCK_NAME, { ifAvailable: true }, (lock) => {
      if (!lock) {
        reject(new Error('The device is already connected in another Solvance tab.'));
        return undefined;
      }
      return new Promise<void>((release) => resolve(release));
    });
  });
}

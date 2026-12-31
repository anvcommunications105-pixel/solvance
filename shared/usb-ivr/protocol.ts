/**
 * Serial protocol parser for the 4G USB IVR (STMicroelectronics Virtual COM Port, VID 0483 / PID 5740).
 *
 * Shared by the browser (live UI) and the server (authoritative event processing).
 *
 * Only behaviour observed on the physical device is interpreted here:
 *   FREE
 *   BUSY
 *   INUM:<caller number>:<event id>
 *   <event id>@<field>@"yy/MM/dd,hh:mm:ss+zz"@<number>@<field>;
 *   ERROR:<code>
 *
 * Everything else is reported as `unknown`. Fields without a documented meaning are passed through
 * untouched in `undocumentedFields`. BUSY does NOT mean that a call was answered.
 */

export const USB_IVR_VENDOR_ID = 0x0483;
export const USB_IVR_PRODUCT_ID = 0x5740;
export const USB_IVR_DEFAULT_BAUD_RATE = 115200;

/** Longest line kept in memory before it is reported as unknown. Protects against a noisy port. */
export const MAX_LINE_LENGTH = 512;

export type UsbIvrMessage =
  | { type: 'status'; status: 'free' | 'busy'; raw: string }
  | { type: 'incoming'; callerNumber: string; eventId: string; raw: string }
  | {
      type: 'record';
      eventId: string;
      callerNumber: string;
      deviceTimestampRaw: string;
      /** ISO timestamp, or null when the device clock value is not a real date. */
      deviceTimestamp: string | null;
      undocumentedFields: string[];
      raw: string;
    }
  | { type: 'error'; code: string; raw: string }
  | { type: 'unknown'; raw: string };

const INCOMING_RE = /^INUM:([^:]*):([A-Za-z0-9_-]+)$/;
const RECORD_RE = /^([A-Za-z0-9_-]+)@([^@]*)@"([^"]*)"@([^@]*)@(.*)$/;
const TIMESTAMP_RE = /^(\d{2})\/(\d{2})\/(\d{2}),(\d{2}):(\d{2}):(\d{2})([+-])(\d{2})$/;

/**
 * Converts `yy/MM/dd,hh:mm:ss+zz`. The zone is in quarter hours, which matches the observed "+22"
 * on a device in India (22 x 15 min = +05:30).
 */
export function parseDeviceTimestamp(value: string): string | null {
  const m = TIMESTAMP_RE.exec(value.trim());
  if (!m) return null;
  const [yy, mo, dd, hh, mi, ss] = m.slice(1, 7).map(Number);
  const offsetMin = Number(m[8]) * 15 * (m[7] === '-' ? -1 : 1);
  const local = Date.UTC(2000 + yy, mo - 1, dd, hh, mi, ss);
  const check = new Date(local);
  if (
    check.getUTCMonth() !== mo - 1 ||
    check.getUTCDate() !== dd ||
    check.getUTCHours() !== hh ||
    check.getUTCMinutes() !== mi ||
    check.getUTCSeconds() !== ss ||
    Math.abs(offsetMin) > 14 * 60
  ) {
    return null;
  }
  return new Date(local - offsetMin * 60_000).toISOString();
}

/** Parses one complete message (without its terminator). Returns null for blank input. */
export function parseUsbIvrLine(line: string): UsbIvrMessage | null {
  const raw = line.trim().replace(/;$/, '').trim();
  if (!raw) return null;

  if (raw === 'FREE') return { type: 'status', status: 'free', raw };
  if (raw === 'BUSY') return { type: 'status', status: 'busy', raw };

  const incoming = INCOMING_RE.exec(raw);
  if (incoming) {
    return { type: 'incoming', callerNumber: incoming[1].trim(), eventId: incoming[2], raw };
  }

  if (raw.startsWith('ERROR:')) {
    return { type: 'error', code: raw.slice('ERROR:'.length).trim(), raw };
  }

  const record = RECORD_RE.exec(raw);
  if (record) {
    return {
      type: 'record',
      eventId: record[1],
      callerNumber: record[4].trim(),
      deviceTimestampRaw: record[3],
      deviceTimestamp: parseDeviceTimestamp(record[3]),
      undocumentedFields: [record[2], ...record[5].split('@')],
      raw,
    };
  }

  return { type: 'unknown', raw };
}

/**
 * Splits a serial character stream into complete messages.
 *
 * Messages end at CR, LF or `;`. Partial input is kept until the rest arrives. The exact line ending
 * used by the firmware is undocumented, so callers should also call `flushIdle()` once the port has
 * been quiet for a moment: it releases a buffered message only if it is already complete by itself.
 */
export class UsbIvrStreamParser {
  private buffer = '';
  private overflowing = false;

  push(chunk: string): UsbIvrMessage[] {
    const out: UsbIvrMessage[] = [];
    for (const ch of chunk) {
      if (ch === '\r' || ch === '\n' || ch === ';') {
        if (!this.overflowing) this.emit(this.buffer, out);
        this.buffer = '';
        this.overflowing = false;
        continue;
      }
      if (this.overflowing || ch === '\0') continue;
      this.buffer += ch;
      if (this.buffer.length > MAX_LINE_LENGTH) {
        out.push({ type: 'unknown', raw: `${this.buffer.slice(0, 64)}… (line too long)` });
        this.buffer = '';
        this.overflowing = true;
      }
    }
    return out;
  }

  /**
   * Releases FREE/BUSY left without a terminator. INUM, records and errors are never released this
   * way because a truncated number or code would look complete.
   */
  flushIdle(): UsbIvrMessage[] {
    const pending = this.buffer.trim();
    if (pending !== 'FREE' && pending !== 'BUSY') return [];
    const out: UsbIvrMessage[] = [];
    this.emit(pending, out);
    this.buffer = '';
    return out;
  }

  reset(): void {
    this.buffer = '';
    this.overflowing = false;
  }

  get pending(): string {
    return this.buffer;
  }

  private emit(line: string, out: UsbIvrMessage[]): void {
    const msg = parseUsbIvrLine(line);
    if (msg) out.push(msg);
  }
}

/* -------------------------------------------------------------------------- */
/* Capabilities                                                                */
/* -------------------------------------------------------------------------- */

export type TelephonyProviderId = 'vobiz' | 'usb_ivr';

export type CapabilityState = 'supported' | 'blocked_protocol' | 'blocked_audio';

export interface CapabilityInfo {
  state: CapabilityState;
  reason?: string;
}

const NO_PROTOCOL =
  'The manufacturer has not provided a command for this, so Solvance does not send one to the device.';
const NO_AUDIO =
  'The device only exposes a serial port over USB. No USB audio interface was found, so call audio cannot reach the browser.';

export const USB_IVR_CAPABILITIES = {
  incomingCallDetection: { state: 'supported' },
  callerNumber: { state: 'supported' },
  deviceStatus: { state: 'supported' },
  dial: { state: 'blocked_protocol', reason: NO_PROTOCOL },
  answer: { state: 'blocked_protocol', reason: NO_PROTOCOL },
  reject: { state: 'blocked_protocol', reason: NO_PROTOCOL },
  hangup: { state: 'blocked_protocol', reason: NO_PROTOCOL },
  callAnsweredDetection: {
    state: 'blocked_protocol',
    reason: 'The device reports BUSY for any activity and does not say whether a call was answered.',
  },
  simStatus: { state: 'blocked_protocol', reason: NO_PROTOCOL },
  networkStatus: { state: 'blocked_protocol', reason: NO_PROTOCOL },
  recording: { state: 'blocked_audio', reason: NO_AUDIO },
  liveAudio: { state: 'blocked_audio', reason: NO_AUDIO },
  aiVoiceAgent: { state: 'blocked_audio', reason: NO_AUDIO },
} as const satisfies Record<string, CapabilityInfo>;

export type UsbIvrCapability = keyof typeof USB_IVR_CAPABILITIES;

/** Hides phone numbers in a raw device line for display and log export. */
export function maskRawLine(raw: string): string {
  return raw.replace(/\+?\d{10,15}/g, (n) => (/^0+$/.test(n) ? n : `${'•'.repeat(n.length - 4)}${n.slice(-4)}`));
}

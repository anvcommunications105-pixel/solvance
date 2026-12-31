import { describe, expect, it } from 'vitest';
import {
  MAX_LINE_LENGTH,
  parseDeviceTimestamp,
  parseUsbIvrLine,
  UsbIvrStreamParser,
} from '../../../../shared/usb-ivr/protocol';

const RECORD = '202612312@000000000000000000@"26/12/31,20:18:57+22"@+919800000001@M;';
const CAPTURE = `BUSY\r\nINUM:+919800000001:202612312\r\n${RECORD}\r\nFREE\r\n`;

describe('USB IVR protocol parser', () => {
  it('parses a full call capture received in one chunk', () => {
    const types = new UsbIvrStreamParser().push(CAPTURE).map((m) => m.type);
    expect(types).toEqual(['status', 'incoming', 'record', 'status']);
  });

  it('gives the same result when every byte arrives separately', () => {
    const parser = new UsbIvrStreamParser();
    const bytewise = [...CAPTURE].flatMap((ch) => parser.push(ch));
    expect(bytewise).toEqual(new UsbIvrStreamParser().push(CAPTURE));
    expect(parser.pending).toBe('');
  });

  it('extracts caller, event id and timestamp without interpreting undocumented fields', () => {
    expect(parseUsbIvrLine('INUM:+919800000001:202612312')).toMatchObject({
      type: 'incoming',
      callerNumber: '+919800000001',
      eventId: '202612312',
    });
    expect(parseUsbIvrLine(RECORD)).toMatchObject({
      type: 'record',
      eventId: '202612312',
      callerNumber: '+919800000001',
      deviceTimestamp: '2026-12-31T14:48:57.000Z',
      undocumentedFields: ['000000000000000000', 'M'],
    });
  });

  it('reports errors and unknown data instead of dropping them', () => {
    expect(parseUsbIvrLine('ERROR:000')).toMatchObject({ type: 'error', code: '000' });
    expect(parseUsbIvrLine('+CSQ: 20,0')).toMatchObject({ type: 'unknown' });
    expect(parseUsbIvrLine('FREEDOM')).toMatchObject({ type: 'unknown' });
    expect(parseUsbIvrLine('  ')).toBeNull();
  });

  it('releases an unterminated status when idle but never a possibly truncated number', () => {
    const parser = new UsbIvrStreamParser();
    parser.push('FREE');
    expect(parser.flushIdle()).toHaveLength(1);
    parser.push('INUM:+9198000:20');
    expect(parser.flushIdle()).toEqual([]);
    expect(parser.push('26\n')[0]).toMatchObject({ type: 'incoming', eventId: '2026' });
  });

  it('recovers after an over-long line', () => {
    const msgs = new UsbIvrStreamParser().push(`${'x'.repeat(MAX_LINE_LENGTH * 2)}\nFREE\n`);
    expect(msgs.map((m) => m.type)).toEqual(['unknown', 'status']);
  });

  it('rejects impossible device dates', () => {
    expect(parseDeviceTimestamp('26/02/31,10:00:00+22')).toBeNull();
    expect(parseDeviceTimestamp('nonsense')).toBeNull();
  });
});

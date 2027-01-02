// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { shortenPauses } from './pauses';

const ms = (n: number, level: number) => {
  const b = Buffer.alloc(n * 32);
  for (let i = 0; i < b.length / 2; i++) b.writeInt16LE(Math.round(level * Math.sin(i / 4)), i * 2);
  return b;
};
const run = (speech: Buffer, size: number) => {
  const pauses = shortenPauses();
  const out: Buffer[] = [];
  for (let i = 0; i < speech.length; i += size) out.push(pauses.push(speech.subarray(i, i + size)));
  return Buffer.concat([...out, pauses.end()]);
};
const length = (b: Buffer) => b.length / 32;

describe('pauses in speech', () => {
  it.each([64, 1000, 50_000])('shortens long silences and keeps all speech, in pieces of %i bytes', (size) => {
    const speech = Buffer.concat([ms(400, 0), ms(500, 8000), ms(700, 0), ms(300, 8000), ms(600, 0)]);
    const out = run(speech, size);
    // 50 before, 500 speech, 180 + 50 pause, 300 speech, 180 after.
    expect(Math.abs(length(out) - 1260)).toBeLessThanOrEqual(20);
    const loud = (b: Buffer) => Array.from({ length: b.length / 2 }, (_, i) => Math.abs(b.readInt16LE(i * 2))).filter((v) => v > 400).length;
    expect(loud(out)).toBe(loud(speech));
  });

  it('leaves normal pauses alone', () => {
    const speech = Buffer.concat([ms(300, 8000), ms(150, 0), ms(300, 8000)]);
    expect(run(speech, 640).equals(speech)).toBe(true);
  });

  it('still gives something for a silent piece', () => {
    expect(length(run(ms(500, 0), 640))).toBe(50);
  });
});

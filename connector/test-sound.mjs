/**
 * Saves the sound of a call on this computer, to find out why something was misheard. Off unless SAVE_TEST_SOUND=yes
 * is in connector.env. Use it only for calls to your own number: recording others needs their agreement.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const RATE = 8000;
const FOLDER = fileURLToPath(new URL('./test-calls/', import.meta.url));

export function recordCall(call) {
  const started = performance.now();
  const now = () => Math.round(((performance.now() - started) / 1000) * RATE);
  const sides = { customer: [], agent: [] };
  let agentEnd = 0;
  const { audio } = call.on;
  call.on.audio = (samples) => {
    sides.customer.push({ at: now(), samples });
    audio?.(samples);
  };
  const [play, clear] = [call.play.bind(call), call.clear.bind(call)];
  call.play = (samples) => {
    const at = Math.max(now(), agentEnd);
    sides.agent.push({ at, samples });
    agentEnd = at + samples.length;
    play(samples);
  };
  call.clear = () => {
    // What was not played yet was never heard.
    const end = now();
    sides.agent = sides.agent.filter((p) => p.at < end).map((p) => ({ at: p.at, samples: p.samples.subarray(0, end - p.at) }));
    agentEnd = end;
    clear();
  };
  /** Writes one WAV file, with the customer on the left and the agent on the right. Returns its path. */
  return () => {
    const length = Math.max(1, ...Object.values(sides).flat().map((p) => p.at + p.samples.length));
    const wav = Buffer.alloc(44 + length * 4);
    wav.write('RIFF', 0);
    wav.writeUInt32LE(36 + length * 4, 4);
    wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(2, 22);
    wav.writeUInt32LE(RATE, 24);
    wav.writeUInt32LE(RATE * 4, 28);
    wav.writeUInt16LE(4, 32);
    wav.writeUInt16LE(16, 34);
    wav.write('data', 36);
    wav.writeUInt32LE(length * 4, 40);
    [sides.customer, sides.agent].forEach((pieces, side) => {
      for (const { at, samples } of pieces) samples.forEach((v, i) => wav.writeInt16LE(v, 44 + (at + i) * 4 + side * 2));
    });
    mkdirSync(FOLDER, { recursive: true });
    const path = `${FOLDER}call-${new Date().toISOString().replace(/[:.]/g, '-')}.wav`;
    writeFileSync(path, wav);
    return path;
  };
}

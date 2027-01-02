/**
 * Carries the sound of one call, in its own thread. A gateway plays what it gets, when it gets it: packets that
 * leave unevenly are heard as broken speech. Ordinary timers on Windows are up to 16 ms off, and work in the main
 * thread would delay them further.
 */
import crypto from 'node:crypto';
import dgram from 'node:dgram';
import { parentPort, workerData } from 'node:worker_threads';
import { echoGuard, loudness } from './echo-guard.mjs';
import { CODECS } from './g711.mjs';
import { playout } from './playout.mjs';

const FRAME_SAMPLES = 160;
const FRAME_MS = 20;
/** A system timer may end this much too late, so the last stretch is waited out without one. */
const TIMER_ERROR_MS = 17;

const socket = dgram.createSocket('udp4');
const sleeper = new Int32Array(new SharedArrayBuffer(4));
const queue = playout();
const guard = echoGuard();
const stats = { frames: 0, latestMs: 0, received: 0, lost: 0 };
/** Loudness of the phone side in dB. */
const levels = { customer: [], echo: [] };
let media = null;
let lastSequence = -1;
let closing = false;

function send() {
  let sequence = crypto.randomInt(0xffff);
  let timestamp = crypto.randomInt(0x7fffffff);
  const source = crypto.randomInt(0x7fffffff);
  let next = performance.now();
  const cycle = () => {
    if (closing) return;
    const wait = next - performance.now();
    if (wait > TIMER_ERROR_MS) Atomics.wait(sleeper, 0, 0, wait - TIMER_ERROR_MS);
    while (performance.now() < next);
    stats.latestMs = Math.max(stats.latestMs, performance.now() - next);
    const codec = CODECS[media.payload];
    const packet = Buffer.alloc(12 + FRAME_SAMPLES);
    packet[0] = 0x80;
    packet[1] = media.payload | (stats.frames === 0 ? 0x80 : 0);
    packet.writeUInt16BE(sequence++ & 0xffff, 2);
    packet.writeUInt32BE(timestamp >>> 0, 4);
    packet.writeUInt32BE(source, 8);
    timestamp += FRAME_SAMPLES;
    const { samples, markers } = queue.next(FRAME_SAMPLES, performance.now());
    for (let i = 0; i < FRAME_SAMPLES; i++) packet[12 + i] = samples ? codec.encode(samples[i]) : codec.silence;
    socket.send(packet, media.port, media.host);
    guard.sent(performance.now(), samples ? loudness(samples) : -60);
    for (const marker of markers) parentPort.postMessage({ marker });
    stats.frames += 1;
    next += FRAME_MS;
    // After a long stop of the whole computer, the lost time is skipped.
    if (performance.now() - next > 200) next = performance.now();
    setImmediate(cycle);
  };
  cycle();
}

socket.on('error', () => undefined);
socket.on('message', (packet, from) => {
  if (!media || from.address !== media.host || packet.length < 13 || packet[0] >> 6 !== 2) return;
  const codec = CODECS[packet[1] & 0x7f];
  if (!codec) return;
  const sequence = packet.readUInt16BE(2);
  const step = (sequence - lastSequence) & 0xffff;
  if (lastSequence >= 0 && step > 1 && step < 500) stats.lost += step - 1;
  lastSequence = sequence;
  stats.received += 1;
  let start = 12 + (packet[0] & 0x0f) * 4;
  if (packet[0] & 0x10) start += 4 + packet.readUInt16BE(start + 2) * 4;
  const end = packet[0] & 0x20 ? packet.length - packet[packet.length - 1] : packet.length;
  if (start >= end) return;
  const samples = Int16Array.from(packet.subarray(start, end), codec.decode);
  const db = loudness(samples);
  const isEcho = guard.isEcho(performance.now(), db);
  (isEcho ? levels.echo : levels.customer).push(Math.round(db));
  parentPort.postMessage({ audio: isEcho ? new Int16Array(samples.length) : samples });
});

const level = (list, share) => (list.length ? [...list].sort((a, b) => a - b)[Math.floor((list.length - 1) * share)] : null);

parentPort.on('message', (message) => {
  if (message.play) queue.play(message.play);
  else if (message.mark !== undefined) queue.mark(message.mark);
  else if (message.clear) queue.clear();
  else if (message.media) {
    const isFirst = !media;
    media = message.media;
    if (isFirst) send();
  } else if (message.close) {
    closing = true;
    socket.close();
    parentPort.postMessage({
      stats: {
        ...stats,
        latestMs: Math.round(stats.latestMs),
        gaps: queue.gaps(),
        longestGapMs: queue.longestGapMs(),
        customerDb: level(levels.customer, 0.95),
        noiseDb: level(levels.customer, 0.2),
        echo: guard.report(),
      },
    });
    parentPort.close();
  }
});

const bind = (tries) => {
  socket.removeAllListeners('listening');
  const failed = (err) => (tries > 0 ? bind(tries - 1) : parentPort.postMessage({ failed: err.code }));
  socket.once('error', failed);
  socket.bind({ port: 41_000 + 2 * crypto.randomInt(500), address: workerData.localIp, exclusive: true }, () => {
    socket.off('error', failed);
    parentPort.postMessage({ port: socket.address().port });
  });
};
bind(9);

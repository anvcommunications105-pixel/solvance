/** Takes call orders from Solvance, places them through the gateway, and carries the sound between the two. */
import { halveRate } from './sip-phone.mjs';

const samplesOf = (base64) => {
  const bytes = Buffer.from(base64, 'base64');
  return Int16Array.from({ length: bytes.length >> 1 }, (_, i) => bytes.readInt16LE(i * 2));
};
const base64Of = (samples) => {
  const bytes = Buffer.alloc(samples.length * 2);
  samples.forEach((v, i) => bytes.writeInt16LE(v, i * 2));
  return bytes.toString('base64');
};

/** Connects the sound of an answered call to the AI agent. Returns a function that closes the connection. */
function connectAudio(url, call, onClose) {
  const socket = new WebSocket(url);
  const toPhoneRate = halveRate();
  const send = (message) => socket.readyState === WebSocket.OPEN && socket.send(JSON.stringify(message));
  call.on.audio = (samples) => send({ event: 'media', media: { payload: base64Of(samples) } });
  call.on.marker = (name) => send({ event: 'playedStream', name });
  socket.onopen = () => send({ event: 'start', start: { streamId: 'gsm', mediaFormat: { encoding: 'audio/x-l16', sampleRate: 8000 } } });
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.event === 'playAudio') call.play(toPhoneRate(samplesOf(message.media.payload)));
    else if (message.event === 'checkpoint') call.mark(message.name);
    else if (message.event === 'clearAudio') {
      call.cutShort = (call.cutShort ?? 0) + 1;
      call.clear();
    }
    else if (message.event === 'stop') call.hangup();
  };
  socket.onclose = onClose;
  socket.onerror = () => undefined;
  return () => socket.close();
}

export class AiLine {
  /** `solvance` is the address of the website. `phone` is an open SipPhone. */
  constructor({ solvance, key, phone, say = () => undefined }) {
    Object.assign(this, { base: solvance.replace(/^http/, 'ws'), key, phone, say });
    this.calls = new Map();
    this.failures = 0;
  }

  start() {
    const socket = new WebSocket(`${this.base}/gsm-connector`);
    this.socket = socket;
    let heardAt = Date.now();
    const watchdog = setInterval(() => {
      if (Date.now() - heardAt > 60_000) socket.close();
    }, 15_000);
    socket.onopen = () => socket.send(JSON.stringify({ type: 'hello', key: this.key }));
    socket.onmessage = ({ data }) => {
      heardAt = Date.now();
      const message = JSON.parse(data);
      if (message.type === 'welcome') {
        this.failures = 0;
        this.say('Ready for calls from Solvance');
      } else if (message.type === 'ping') this.report({ type: 'pong' });
      else if (message.type === 'call') void this.place(message);
      else if (message.type === 'hangup') this.calls.get(message.id)?.hangup();
    };
    socket.onerror = () => undefined;
    socket.onclose = () => {
      clearInterval(watchdog);
      if (this.stopped) return;
      this.failures += 1;
      this.retry = setTimeout(() => this.start(), Math.min(60_000, 2000 * 2 ** Math.min(this.failures, 5)));
    };
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.retry);
    this.calls.forEach((call) => call.hangup());
    this.socket?.close();
  }

  report(message) {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  async place({ id, to, token, maxSec }) {
    if (this.calls.size > 0) return this.report({ type: 'ended', id, answered: false, code: 486, reason: 'Another call is running' });
    let closeAudio = () => undefined;
    let limit;
    let call;
    const on = {
      ringing: () => this.report({ type: 'ringing', id }),
      answered: () => {
        this.say('The call was answered');
        closeAudio = connectAudio(`${this.base}/ai-media?token=${encodeURIComponent(token)}`, call, () => call.hangup());
      },
      ended: ({ code, reason, answered }) => {
        clearTimeout(limit);
        this.calls.delete(id);
        closeAudio();
        this.say(`The call ended: ${reason} (${code})`);
        this.report({ type: 'ended', id, answered, code, reason });
      },
    };
    on.stats = (s) =>
      this.say(
        `Sound report: ${s.gaps} gaps in the speech, packets at most ${s.latestMs} ms late, ${s.lost} of ${s.received + s.lost} packets lost from the phone, ` +
          `agent cut short ${call?.cutShort ?? 0} times, customer ${s.customerDb} dB, noise ${s.noiseDb} dB, ` +
          (s.echo
            ? `echo after ${s.echo.delayMs} ms at ${s.echo.strengthDb} dB (${s.echo.likeness}% sure), ${s.echo.silenced} pieces silenced`
            : 'no echo found'),
      );
    try {
      this.say('Calling through the gateway');
      call = await this.phone.dial(to, on);
      this.calls.set(id, call);
      limit = setTimeout(() => call.hangup(), Math.min(Number(maxSec) || 300, 1900) * 1000);
    } catch (err) {
      this.report({ type: 'ended', id, answered: false, code: 500, reason: String(err.message).slice(0, 120) });
    }
  }
}

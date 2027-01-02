/** Takes call orders from Solvance, places them through the gateway, and carries the sound between the two. */
import { AiPhoneCall, isSarvamConfigured } from './ai-agent.mjs';
import { halveRate } from './sip-phone.mjs';
import { recordCall } from './test-sound.mjs';

const samplesOf = (base64) => {
  const bytes = Buffer.from(base64, 'base64');
  return Int16Array.from({ length: bytes.length >> 1 }, (_, i) => bytes.readInt16LE(i * 2));
};
const base64Of = (samples) => {
  const bytes = Buffer.alloc(samples.length * 2);
  samples.forEach((v, i) => bytes.writeInt16LE(v, i * 2));
  return bytes.toString('base64');
};

const START = { event: 'start', start: { streamId: 'gsm', mediaFormat: { encoding: 'audio/x-l16', sampleRate: 8000 } } };

/** Joins the sound of a call to an AI agent, which gets `tell` messages. Returns what handles the agent's messages. */
function joinSound(call, tell) {
  const toPhoneRate = halveRate();
  call.on.audio = (samples) => tell({ event: 'media', media: { payload: base64Of(samples) } });
  call.on.marker = (name) => tell({ event: 'playedStream', name });
  return (message) => {
    if (message.event === 'playAudio') call.play(toPhoneRate(samplesOf(message.media.payload)));
    else if (message.event === 'checkpoint') call.mark(message.name);
    else if (message.event === 'clearAudio') {
      call.cutShort = (call.cutShort ?? 0) + 1;
      call.clear();
    }
    // A moment later, so that the agent can still say why it ends the call.
    else if (message.event === 'stop') setImmediate(() => call.hangup());
  };
}

/** The agent runs on the Solvance server. Returns a function that closes the connection. */
function connectServerAgent(url, call, onClose) {
  const socket = new WebSocket(url);
  const send = (message) => socket.readyState === WebSocket.OPEN && socket.send(JSON.stringify(message));
  const onMessage = joinSound(call, send);
  socket.onopen = () => send(START);
  socket.onmessage = ({ data }) => onMessage(JSON.parse(data));
  socket.onclose = onClose;
  socket.onerror = () => undefined;
  return () => socket.close();
}

/**
 * The agent runs here and talks to Sarvam directly. The Solvance server is far away, and each answer would have to
 * travel there and back several times. Solvance gets the text. Returns a function that ends the conversation.
 */
function startLocalAgent({ agent, customerName }, call, onText) {
  let endReason;
  const conversation = new AiPhoneCall({ agent, customerName, onFinished: (reason) => (endReason = reason) });
  conversation.connect(joinSound(call, (message) => conversation.handle(message)));
  let known = '';
  const tellText = () => {
    const text = JSON.stringify(conversation.transcript);
    if (text !== known) onText(conversation.transcript);
    known = text;
  };
  const timer = setInterval(tellText, 300);
  conversation.handle(START);
  return () => {
    clearInterval(timer);
    conversation.close();
    tellText();
    return endReason;
  };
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
    socket.onopen = () => socket.send(JSON.stringify({ type: 'hello', key: this.key, ai: isSarvamConfigured() }));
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

  async place({ id, to, token, maxSec, ai }) {
    if (this.calls.size > 0) return this.report({ type: 'ended', id, answered: false, code: 486, reason: 'Another call is running' });
    let closeAudio = () => undefined;
    let limit;
    let rangAfter;
    let saveSound;
    const started = Date.now();
    let call;
    const on = {
      ringing: () => {
        rangAfter = Math.round((Date.now() - started) / 1000);
        this.report({ type: 'ringing', id });
      },
      answered: () => {
        this.say('The call was answered');
        if (ai) {
          this.report({ type: 'answered', id });
          closeAudio = startLocalAgent(ai, call, (lines) => this.report({ type: 'transcript', id, lines }));
        } else closeAudio = connectServerAgent(`${this.base}/ai-media?token=${encodeURIComponent(token)}`, call, () => call.hangup());
        if (process.env.SAVE_TEST_SOUND?.trim() === 'yes') saveSound = recordCall(call);
      },
      ended: ({ code, reason, answered }) => {
        clearTimeout(limit);
        this.calls.delete(id);
        const endReason = closeAudio();
        this.say(`The call ended: ${reason} (${code})`);
        if (saveSound) this.say(`The sound of this test call was saved: ${saveSound()}`);
        this.report({ type: 'ended', id, answered, code, reason, ...(endReason ? { endReason } : {}) });
      },
    };
    on.stats = (s) => {
      const text =
        `Sound report: rang after ${rangAfter ?? '?'} s, ${s.gaps} gaps in the speech (longest ${s.longestGapMs} ms), packets at most ${s.latestMs} ms late, ${s.lost} of ${s.received + s.lost} packets lost from the phone, ` +
          `agent cut short ${call?.cutShort ?? 0} times, customer ${s.customerDb} dB, noise ${s.noiseDb} dB, ` +
          (s.echo
            ? `echo after ${s.echo.delayMs} ms at ${s.echo.strengthDb} dB (${s.echo.likeness}% sure), ${s.echo.silenced} pieces silenced`
            : 'no echo found');
      this.say(text);
      this.report({ type: 'sound', id, text });
    };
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

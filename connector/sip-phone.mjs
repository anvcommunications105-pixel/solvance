/**
 * A small SIP phone for outgoing calls through a GSM gateway on the same network (RFC 3261, RTP with G.711).
 * It sends nothing by itself: a call starts only with `dial`.
 */
import crypto from 'node:crypto';
import dgram from 'node:dgram';

const RING_LIMIT_MS = 60_000;
const NO_RESPONSE_MS = 16_000;
const FRAME_SAMPLES = 160;
const FRAME_MS = 20;
const SILENCE_PCMA = 0xd5;
const SILENCE_PCMU = 0xff;
const AGENT = 'Solvance-Connector';

const id = (bytes = 8) => crypto.randomBytes(bytes).toString('hex');

export function encodeAlaw(sample) {
  let s = sample;
  const sign = s >= 0 ? 0x80 : 0;
  if (s < 0) s = -s - 1;
  s = Math.min(32767, s) >> 3;
  let out;
  if (s < 32) out = s >> 1;
  else {
    const exponent = 31 - Math.clz32(s) - 4;
    out = (exponent << 4) | ((s >> exponent) & 0x0f);
  }
  return (out | sign) ^ 0x55;
}
export function decodeAlaw(byte) {
  const v = byte ^ 0x55;
  const exponent = (v >> 4) & 7;
  const mantissa = v & 0x0f;
  const s = exponent === 0 ? (mantissa << 4) + 8 : ((mantissa << 4) + 0x108) << (exponent - 1);
  return v & 0x80 ? s : -s;
}
export function encodeMulaw(sample) {
  const sign = sample < 0 ? 0x80 : 0;
  const s = Math.min(32635, Math.abs(sample)) + 0x84;
  const exponent = 31 - Math.clz32(s) - 7;
  return ~(sign | (exponent << 4) | ((s >> (exponent + 3)) & 0x0f)) & 0xff;
}
export function decodeMulaw(byte) {
  const v = ~byte & 0xff;
  const s = (((v & 0x0f) << 3) + 0x84) << ((v & 0x70) >> 4);
  return v & 0x80 ? 0x84 - s : s - 0x84;
}
const CODECS = {
  8: { name: 'PCMA', encode: encodeAlaw, decode: decodeAlaw, silence: SILENCE_PCMA },
  0: { name: 'PCMU', encode: encodeMulaw, decode: decodeMulaw, silence: SILENCE_PCMU },
};

export function parseSip(text) {
  const split = text.indexOf('\r\n\r\n');
  const [first, ...lines] = (split < 0 ? text : text.slice(0, split)).replace(/\r\n[ \t]+/g, ' ').split('\r\n');
  const short = { v: 'via', f: 'from', t: 'to', i: 'call-id', m: 'contact', c: 'content-type', l: 'content-length' };
  const headers = {};
  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon < 1) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    (headers[short[name] ?? name] ??= []).push(line.slice(colon + 1).trim());
  }
  const status = /^SIP\/2\.0 (\d{3}) ?(.*)$/.exec(first);
  const request = /^([A-Z]+) (\S+) SIP\/2\.0$/.exec(first);
  if (!status && !request) return null;
  return {
    status: status ? Number(status[1]) : 0,
    reason: status?.[2] ?? '',
    method: request?.[1] ?? '',
    headers,
    header: (name) => headers[name]?.[0] ?? '',
    body: split < 0 ? '' : text.slice(split + 4),
  };
}

/** Where the gateway wants the audio, and in which form. */
export function parseSdp(body, fallbackHost) {
  const audio = /^m=audio (\d+) \S+ (.+)$/m.exec(body);
  const host = /^c=IN IP4 ([\d.]+)/m.exec(body)?.[1];
  const payload = audio?.[2].trim().split(/\s+/).map(Number).find((p) => p in CODECS);
  const port = Number(audio?.[1]);
  if (!port || payload === undefined) return null;
  return { host: !host || host === '0.0.0.0' ? fallbackHost : host, port, payload };
}

const bind = (socket, port, address) =>
  new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.bind({ port, address, exclusive: true }, () => {
      socket.off('error', reject);
      resolve();
    });
  });

/** One outgoing call. `on` gets ringing(), answered(), audio(Int16Array at 8 kHz), marker(name) and ended({code, reason, answered}). */
class Call {
  constructor(phone, to, on) {
    Object.assign(this, { phone, to, on });
    this.callId = `${id(12)}@${phone.localIp}`;
    this.tag = id();
    this.branch = `z9hG4bK${id()}`;
    this.remoteTo = `<sip:${to}@${phone.host}:${phone.port}>`;
    this.target = `sip:${to}@${phone.host}:${phone.port}`;
    this.cseq = 1;
    this.state = 'calling';
    this.queue = [];
    this.timers = new Set();
  }

  after(ms, work) {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      work();
    }, ms);
    this.timers.add(timer);
  }

  async start() {
    this.rtp = dgram.createSocket('udp4');
    for (let tries = 0; ; tries++) {
      try {
        await bind(this.rtp, 41_000 + 2 * crypto.randomInt(500), this.phone.localIp);
        break;
      } catch (err) {
        if (tries === 9) throw err;
        this.rtp = dgram.createSocket('udp4');
      }
    }
    this.rtp.on('error', () => undefined);
    this.rtp.on('message', (packet, from) => this.receiveRtp(packet, from));
    this.sdp = [
      'v=0',
      `o=- ${Date.now()} 1 IN IP4 ${this.phone.localIp}`,
      's=call',
      `c=IN IP4 ${this.phone.localIp}`,
      't=0 0',
      `m=audio ${this.rtp.address().port} RTP/AVP 8 0`,
      'a=rtpmap:8 PCMA/8000',
      'a=rtpmap:0 PCMU/8000',
      'a=ptime:20',
      'a=sendrecv',
      '',
    ].join('\r\n');
    const invite = this.request('INVITE', this.branch, this.sdp);
    const send = (wait) => {
      if (this.state !== 'calling') return;
      this.phone.send(invite);
      this.after(wait, () => send(wait * 2));
    };
    send(500);
    this.after(NO_RESPONSE_MS, () => {
      if (this.state === 'calling') this.finish(408, 'The gateway did not answer. Check the SIP trunk.');
    });
    this.after(RING_LIMIT_MS, () => {
      if (!this.answeredAt) this.hangup();
    });
  }

  request(method, branch, body = '', target = this.target, cseq = this.cseq) {
    const { localIp, localPort } = this.phone;
    return [
      `${method} ${target} SIP/2.0`,
      `Via: SIP/2.0/UDP ${localIp}:${localPort};branch=${branch};rport`,
      'Max-Forwards: 70',
      `From: <sip:solvance@${localIp}>;tag=${this.tag}`,
      `To: ${this.remoteTo}`,
      `Call-ID: ${this.callId}`,
      `CSeq: ${cseq} ${method}`,
      `Contact: <sip:solvance@${localIp}:${localPort}>`,
      `User-Agent: ${AGENT}`,
      ...(body ? ['Content-Type: application/sdp'] : []),
      `Content-Length: ${Buffer.byteLength(body)}`,
      '',
      body,
    ].join('\r\n');
  }

  onResponse(message) {
    const [number, method] = message.header('cseq').split(/\s+/);
    if (method === 'BYE') {
      if (message.status >= 200) this.byeDone = true;
      return;
    }
    if (method !== 'INVITE' || Number(number) !== this.cseq) return;
    const { status } = message;
    if (status < 200) {
      if (this.state === 'calling') this.state = 'proceeding';
      if (this.wantsHangup) this.cancel();
      if (status >= 180 && !this.rang) {
        this.rang = true;
        this.on.ringing?.();
      }
      return;
    }
    if (status >= 300) {
      const to = this.remoteTo;
      this.remoteTo = message.header('to') || to;
      this.phone.send(this.request('ACK', this.branch));
      this.finish(status, message.reason);
      return;
    }
    this.remoteTo = message.header('to') || this.remoteTo;
    this.remoteTarget = /<([^>]+)>/.exec(message.header('contact'))?.[1] ?? this.target;
    this.phone.send(this.request('ACK', `z9hG4bK${id()}`, '', this.remoteTarget));
    if (this.answeredAt || this.state === 'ended') return;
    this.media = parseSdp(message.body, this.phone.host);
    this.answeredAt = Date.now();
    this.state = 'talking';
    if (this.wantsHangup) return this.hangup();
    if (!this.media || this.media.host !== this.phone.host) {
      this.failure = 'The gateway offered call audio that cannot be used. It needs G.711.';
      return this.hangup();
    }
    this.startAudio();
    this.on.answered?.();
  }

  onRequest(message) {
    if (message.method === 'BYE') {
      this.phone.reply(message, 200, 'OK');
      this.byeDone = true;
      this.finish(200, 'The customer hung up');
    } else if (message.method === 'INVITE') {
      // The gateway checks or changes a running call.
      this.media = parseSdp(message.body, this.phone.host) ?? this.media;
      this.phone.reply(message, 200, 'OK', this.sdp);
    } else if (message.method !== 'ACK') this.phone.reply(message, 200, 'OK');
  }

  cancel() {
    if (this.cancelled) return;
    this.cancelled = true;
    this.phone.send(this.request('CANCEL', this.branch));
    this.after(4000, () => this.finish(487, 'Cancelled'));
  }

  hangup() {
    if (this.state === 'ended') return;
    if (!this.answeredAt) {
      this.wantsHangup = true;
      // A call may only be cancelled after the gateway has reacted to it.
      if (this.state === 'proceeding') this.cancel();
      else this.after(4000, () => this.finish(487, 'Cancelled'));
      return;
    }
    this.cseq += 1;
    const bye = this.request('BYE', `z9hG4bK${id()}`, '', this.remoteTarget);
    const { phone } = this;
    for (const wait of [0, 500, 1500, 3500]) setTimeout(() => !this.byeDone && phone.send(bye), wait);
    this.finish(200, this.failure ?? 'Ended');
  }

  finish(code, reason) {
    if (this.state === 'ended') return;
    this.state = 'ended';
    this.timers.forEach(clearTimeout);
    clearInterval(this.pacer);
    this.rtp.close();
    // Late messages about this call are still answered for a while.
    setTimeout(() => this.phone.calls.delete(this.callId), 32_000).unref();
    this.on.ended?.({ code, reason, answered: Boolean(this.answeredAt) });
  }

  startAudio() {
    let sequence = crypto.randomInt(0xffff);
    let timestamp = crypto.randomInt(0x7fffffff);
    const source = crypto.randomInt(0x7fffffff);
    const started = performance.now();
    let sent = 0;
    // Timers on Windows are not exact, so the number of frames follows the clock.
    this.pacer = setInterval(() => {
      const due = Math.floor((performance.now() - started) / FRAME_MS) + 1;
      if (due - sent > 25) sent = due - 1;
      for (; sent < due; sent++) {
        const packet = Buffer.alloc(12 + FRAME_SAMPLES);
        packet[0] = 0x80;
        packet[1] = this.media.payload | (sent === 0 ? 0x80 : 0);
        packet.writeUInt16BE(sequence++ & 0xffff, 2);
        packet.writeUInt32BE(timestamp >>> 0, 4);
        packet.writeUInt32BE(source, 8);
        timestamp += FRAME_SAMPLES;
        this.fillFrame(packet.subarray(12));
        this.rtp.send(packet, this.media.port, this.media.host);
      }
    }, 10);
  }

  fillFrame(frame) {
    const codec = CODECS[this.media.payload];
    let at = 0;
    while (at < frame.length && this.queue.length > 0) {
      const next = this.queue[0];
      if (next.marker !== undefined) {
        this.queue.shift();
        this.on.marker?.(next.marker);
        continue;
      }
      while (at < frame.length && next.at < next.samples.length) frame[at++] = codec.encode(next.samples[next.at++]);
      if (next.at >= next.samples.length) this.queue.shift();
    }
    frame.fill(codec.silence, at);
  }

  receiveRtp(packet, from) {
    if (!this.media || from.address !== this.media.host || packet.length < 13 || packet[0] >> 6 !== 2) return;
    const codec = CODECS[packet[1] & 0x7f];
    if (!codec) return;
    let start = 12 + (packet[0] & 0x0f) * 4;
    if (packet[0] & 0x10) start += 4 + packet.readUInt16BE(start + 2) * 4;
    const end = packet[0] & 0x20 ? packet.length - packet[packet.length - 1] : packet.length;
    if (start < end) this.on.audio?.(Int16Array.from(packet.subarray(start, end), codec.decode));
  }

  /** Samples at 8 kHz, played after what is already waiting. */
  play(samples) {
    if (samples.length > 0) this.queue.push({ samples, at: 0 });
  }
  /** `marker(name)` is called when everything before it has been played. */
  mark(name) {
    this.queue.push({ marker: name });
  }
  clear() {
    this.queue = [];
  }
}

export class SipPhone {
  constructor({ host, port = 5060, localIp, localPort = 5060 }) {
    Object.assign(this, { host, port, localIp, localPort, calls: new Map() });
  }

  async open() {
    this.socket = dgram.createSocket('udp4');
    await bind(this.socket, this.localPort, this.localIp);
    this.localPort = this.socket.address().port;
    this.socket.on('error', () => undefined);
    this.socket.on('message', (data, from) => this.receive(data, from));
  }

  close() {
    this.socket.close();
  }

  send(text) {
    this.socket.send(text, this.port, this.host);
  }

  receive(data, from) {
    if (from.address !== this.host) return;
    const message = parseSip(data.toString('utf8'));
    if (!message) return;
    const call = this.calls.get(message.header('call-id'));
    if (message.status) call?.onResponse(message);
    else if (call) call.onRequest(message);
    // The gateway asks now and then whether this trunk is alive.
    else if (message.method === 'OPTIONS') this.reply(message, 200, 'OK');
    else if (message.method === 'INVITE') this.reply(message, 480, 'Temporarily Unavailable');
    else if (message.method !== 'ACK') this.reply(message, 481, 'Call Does Not Exist');
  }

  reply(message, status, reason, body = '') {
    const to = message.header('to');
    this.send(
      [
        `SIP/2.0 ${status} ${reason}`,
        ...(message.headers.via ?? []).map((v) => `Via: ${v}`),
        `From: ${message.header('from')}`,
        `To: ${/;\s*tag=/.test(to) ? to : `${to};tag=${id()}`}`,
        `Call-ID: ${message.header('call-id')}`,
        `CSeq: ${message.header('cseq')}`,
        `Contact: <sip:solvance@${this.localIp}:${this.localPort}>`,
        'Allow: INVITE, ACK, CANCEL, BYE, OPTIONS',
        ...(body ? ['Content-Type: application/sdp'] : []),
        `Content-Length: ${Buffer.byteLength(body)}`,
        '',
        body,
      ].join('\r\n'),
    );
  }

  async dial(to, on) {
    if (!/^\d{10,15}$/.test(to)) throw new Error('This number cannot be called');
    const call = new Call(this, to, on);
    this.calls.set(call.callId, call);
    await call.start();
    return call;
  }
}

const TAPS = 31;
/** Keeps what a phone line can carry, so that higher sounds do not come back as noise. */
const LOW_PASS = Array.from({ length: TAPS }, (_, i) => {
  const n = i - (TAPS - 1) / 2;
  const sinc = n === 0 ? 2 * 0.225 : Math.sin(2 * Math.PI * 0.225 * n) / (Math.PI * n);
  return sinc * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (TAPS - 1)));
});

/** Turns a stream of 16 kHz samples into 8 kHz. */
export function halveRate() {
  let past = new Int16Array(TAPS - 1);
  return (samples) => {
    const all = new Int16Array(past.length + samples.length);
    all.set(past);
    all.set(samples, past.length);
    const out = [];
    let at = 0;
    for (; at + TAPS <= all.length; at += 2) {
      let sum = 0;
      for (let k = 0; k < TAPS; k++) sum += all[at + k] * LOW_PASS[k];
      out.push(Math.max(-32768, Math.min(32767, Math.round(sum))));
    }
    past = all.slice(at);
    return Int16Array.from(out);
  };
}

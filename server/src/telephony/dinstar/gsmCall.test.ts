// @vitest-environment node
import dgram from 'dgram';
import express from 'express';
import { readFileSync } from 'fs';
import http from 'http';
import type { AddressInfo } from 'net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error The connector is plain JavaScript, so that it runs without a build.
import { AiLine } from '../../../../connector/ai-line.mjs';
// @ts-expect-error The connector is plain JavaScript, so that it runs without a build.
import { echoGuard } from '../../../../connector/echo-guard.mjs';
// @ts-expect-error The connector is plain JavaScript, so that it runs without a build.
import { decodeAlaw, decodeMulaw, encodeAlaw, encodeMulaw } from '../../../../connector/g711.mjs';
// @ts-expect-error The connector is plain JavaScript, so that it runs without a build.
import { playout } from '../../../../connector/playout.mjs';
// @ts-expect-error The connector is plain JavaScript, so that it runs without a build.
import { halveRate, parseSip, SipPhone } from '../../../../connector/sip-phone.mjs';
import { AGENT_BUNDLE, bundleAgent } from '../../../../scripts/build-connector';
import type { User } from '../../types';
import { AiCalls } from '../aiAgents/calls';
import { AiVoiceAgent, aiAgentStore } from '../aiAgents/store';
import type { TelephonyProvider } from '../provider';
import { telephonyStore } from '../store';
import { GsmLine } from './line';
import { sha256 } from './service';
import { dinstarStore } from './store';

const agent = {
  id: 'aia-1', agencyId: 'ag-1', name: 'Asha', language: 'en-IN', voiceGender: 'female', speechRate: 1, objective: '', instructions: '',
  greeting: 'Hello, this is an automated assistant.', closing: '', knowledgeBase: '', rules: '', transferRules: '', followUpRules: '',
  outcomes: [], maxDurationMin: 5, status: 'published', updatedAt: '', updatedBy: '',
} as AiVoiceAgent;
const superAdmin = { id: 's', role: 'Super Admin', name: 'Admin', agencyId: null } as unknown as User;
const KEY = 'k'.repeat(43);

/** Plays the gateway and the customer on this computer. No real gateway and no phone line is used. */
class FakeGateway {
  readonly requests: string[] = [];
  readonly sip = dgram.createSocket('udp4');
  readonly rtp = dgram.createSocket('udp4');
  heardLoud = 0;
  readonly arrivals: number[] = [];
  behaviour: 'answer' | 'busy' | 'ring' = 'answer';
  invited = '';
  private peer: { port: number; address: string } | null = null;
  private talker: ReturnType<typeof setInterval> | undefined;

  async open() {
    for (const s of [this.sip, this.rtp]) await new Promise<void>((done) => s.bind(0, '127.0.0.1', done));
    this.rtp.on('message', (p) => {
      this.arrivals.push(performance.now());
      if (Math.abs(decodeAlaw(p[40])) > 500) this.heardLoud += 1;
    });
    this.sip.on('message', (data, from) => {
      const text = data.toString();
      const m = parseSip(text);
      if (!m?.method) return;
      this.requests.push(m.method);
      this.peer = from;
      if (m.method === 'ACK') return;
      if (m.method === 'INVITE') {
        if (this.invited) return;
        this.invited = text;
        this.answer(text, 100, 'Trying');
        if (this.behaviour === 'busy') return this.answer(text, 486, 'Busy Here');
        this.answer(text, 180, 'Ringing');
        if (this.behaviour === 'ring') return;
        const port = Number(/m=audio (\d+)/.exec(text)![1]);
        const sdp = `v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nc=IN IP4 127.0.0.1\r\nt=0 0\r\nm=audio ${(this.rtp.address() as AddressInfo).port} RTP/AVP 8\r\n`;
        this.answer(text, 200, 'OK', sdp);
        // The customer speaks for one second, one second after picking up, and is quiet otherwise.
        let n = 0;
        this.talker = setInterval(() => {
          const packet = Buffer.alloc(172);
          packet[0] = 0x80;
          packet[1] = 8;
          for (let i = 0; i < 160; i++) packet[12 + i] = encodeAlaw(n > 50 && n < 100 ? Math.round(9000 * Math.sin(i / 3)) : 0);
          n += 1;
          this.rtp.send(packet, port, '127.0.0.1');
        }, 20);
        return;
      }
      if (m.method === 'CANCEL') {
        this.answer(text, 200, 'OK');
        return this.answer(this.invited, 487, 'Request Terminated');
      }
      this.answer(text, 200, 'OK');
      clearInterval(this.talker);
    });
  }
  private answer(request: string, status: number, reason: string, body = '') {
    const pick = (name: string) => new RegExp(`^${name}: .*$`, 'm').exec(request)![0].trim();
    const to = status > 100 ? `${pick('To')};tag=gw1` : pick('To');
    this.sip.send(
      [`SIP/2.0 ${status} ${reason}`, pick('Via'), pick('From'), to, pick('Call-ID'), pick('CSeq'), `Contact: <sip:gw@127.0.0.1:${this.port}>`, `Content-Length: ${body.length}`, '', body].join('\r\n'),
      this.peer!.port,
      this.peer!.address,
    );
  }
  hangUp() {
    const pick = (name: string) => new RegExp(`^${name}: (.*)$`, 'm').exec(this.invited)![1].trim();
    clearInterval(this.talker);
    this.sip.send(
      [`BYE sip:solvance@127.0.0.1 SIP/2.0`, 'Via: SIP/2.0/UDP 127.0.0.1;branch=z9hG4bKbye', `From: ${pick('To')};tag=gw1`, `To: ${pick('From')}`, `Call-ID: ${pick('Call-ID')}`, 'CSeq: 9 BYE', 'Content-Length: 0', '', ''].join('\r\n'),
      this.peer!.port,
      this.peer!.address,
    );
  }
  get port() {
    return (this.sip.address() as AddressInfo).port;
  }
  close() {
    clearInterval(this.talker);
    this.sip.close();
    this.rtp.close();
  }
}

describe('sound for the phone line', () => {
  it('codes and decodes G.711 with little loss, and keeps silence silent', () => {
    for (const [encode, decode] of [[encodeAlaw, decodeAlaw], [encodeMulaw, decodeMulaw]]) {
      for (const v of [0, 5, -5, 100, -100, 1000, -1000, 12_345, -12_345, 32_000, -32_000]) {
        expect(Math.abs(decode(encode(v)) - v)).toBeLessThanOrEqual(Math.max(16, Math.abs(v) * 0.04));
      }
    }
    expect(encodeAlaw(0)).toBe(0xd5);
    expect(encodeMulaw(0)).toBe(0xff);
  });

  it('halves the rate, keeps speech and removes what a phone line cannot carry', () => {
    const level = (hz: number) => {
      const half = halveRate();
      const out: number[] = [];
      for (let block = 0; block < 20; block++) {
        out.push(...half(Int16Array.from({ length: 320 }, (_, i) => Math.round(10_000 * Math.sin((2 * Math.PI * hz * (block * 320 + i)) / 16_000)))));
      }
      expect(Math.abs(out.length - 3200)).toBeLessThan(20);
      return Math.max(...out.slice(200).map(Math.abs));
    };
    // 1.5 times louder, as the phone line needs it.
    expect(level(1000)).toBeGreaterThan(13_500);
    expect(level(1000)).toBeLessThan(16_000);
    expect(level(6000)).toBeLessThan(450);
  });

  it('waits for a small reserve, plays without holes and counts the ones it cannot avoid', () => {
    const queue = playout();
    const piece = (n: number) => new Int16Array(n).fill(1000);
    queue.play(piece(160));
    expect(queue.next(160, 1).samples).toBeNull();
    queue.play(piece(3900));
    for (let i = 0; i < 25; i++) expect(queue.next(160, 21 + i * 20).samples[0]).toBe(1000);
    // The rest is late: a hole, then a new reserve. A short last piece plays as soon as its end is known.
    queue.next(160, 521);
    expect(queue.gaps()).toBe(1);
    queue.play(piece(100));
    expect(queue.next(160, 541).samples).toBeNull();
    queue.mark('end');
    const last = queue.next(160, 561);
    expect([last.samples[99], last.samples[100], last.markers]).toEqual([1000, 0, ['end']]);
    expect(queue.gaps()).toBe(1);
    expect(queue.longestGapMs()).toBe(40);
    expect(queue.isSpeaking()).toBe(false);
  });
});

describe('echo guard', () => {
  /** Loudness of speech: syllables of changing strength with short breaks. */
  const speech = (seed: number) => (t: number) => (Math.sin(t * 0.9 + seed) + Math.sin(t * 0.37 + seed * 2) > -0.3 ? -20 + 6 * Math.sin(t * 0.53 + seed) : -55);
  const agentVoice = speech(1);
  const customer = speech(4);
  const run = (phone: (t: number) => number, until = 700) => {
    const guard = echoGuard();
    const silenced: boolean[] = [];
    for (let t = 0; t < until; t++) {
      // The agent speaks for 8 seconds, listens for 3 seconds, and speaks again.
      guard.sent(t * 20, t < 400 || t >= 550 ? agentVoice(t) : -60);
      silenced.push(guard.isEcho(t * 20 + 4, phone(t)));
    }
    return { guard, share: (from: number, to: number) => silenced.slice(from, to).filter(Boolean).length / (to - from) };
  };
  const echoOf = (t: number, delay: number) => (t >= delay && (t - delay < 400 || t - delay >= 550) ? agentVoice(t - delay) - 3 : -60);

  it('learns a late, loud echo and silences it, but not the customer', () => {
    const { guard, share } = run((t) => Math.max(echoOf(t, 13), t >= 440 && t < 540 ? customer(t) : -60));
    expect(guard.report()).toMatchObject({ delayMs: 260, strengthDb: -3 });
    expect(share(560 + 13, 700)).toBeGreaterThan(0.95);
    expect(share(440, 540)).toBe(0);
  });

  it('lets a customer through who speaks over the agent more loudly than the echo', () => {
    const { share } = run((t) => Math.max(echoOf(t, 13), t >= 600 && t < 650 ? -6 : -60));
    expect(share(600, 650)).toBeLessThan(0.1);
  });

  it('leaves a line without an echo alone', () => {
    const { guard, share } = run((t) => (t % 300 > 150 ? customer(t) : -58));
    expect(guard.report()).toBeNull();
    expect(share(0, 700)).toBe(0);
  });
});

describe('AI call over the GSM gateway', () => {
  let server: http.Server;
  let gateway: FakeGateway;
  let phone: InstanceType<typeof SipPhone>;
  let line: InstanceType<typeof AiLine>;
  let calls: AiCalls;
  const vobiz = { placeCall: vi.fn(), hangup: vi.fn() };
  const saved = { ...telephonyStore.compliance };
  const wait = (check: () => boolean, ms = 4000) => vi.waitFor(() => expect(check()).toBe(true), { timeout: ms, interval: 20 });
  const start = (user = superAdmin) => calls.start(agent, user, '+919812345678', 'gsm');
  const seeSim = (extra = {}) =>
    dinstarStore.live.set('g1', {
      reportedAt: Date.now(), connectorVersion: '1', events: [],
      report: { ok: true, error: null, latencyMs: 1, serial: '', ports: [{ port: 21, type: 'GSM', number: '', reg: 'REGISTER_OK', callstate: 'Idle', signal: 20, ...extra }] },
    });

  beforeEach(async () => {
    Object.assign(telephonyStore.compliance, { dialMode: 'live', outboundKillSwitch: false, callingHoursStart: '00:00', callingHoursEnd: '23:59', testAllowList: [] });
    Object.assign(telephonyStore, { calls: [], recentCallTimestamps: [], walletBalanceInr: 0 });
    telephonyStore.dndList.clear();
    aiAgentStore.calls = [];
    vi.stubEnv('SARVAM_API_KEY', 'test-key');
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (!String(url).startsWith('https://api.sarvam.ai')) return realFetch(url, init);
      if (url.includes('text-to-speech')) {
        const speech = Buffer.alloc(12_800);
        for (let i = 0; i < 6400; i++) speech.writeInt16LE(Math.round(9000 * Math.sin(i / 5)), i * 2);
        return new Response(new Uint8Array(speech));
      }
      if (url.includes('speech-to-text')) return Response.json({ transcript: 'Yes, speaking' });
      if (!JSON.parse(String(init.body)).stream) return Response.json({ choices: [{ message: { content: '{"summary":"Short call.","outcome":null}' } }] });
      return new Response('data: {"choices":[{"delta":{"content":"Thank you, goodbye. [END]"}}]}\n\ndata: [DONE]\n\n');
    });
    dinstarStore.gateways = [{
      id: 'g1', label: 'Office', model: 'UC2000', address: '127.0.0.1', sipPort: 5060, sipTrunkIndex: 31, channelCount: 32, agencyByPort: {},
      connectorKeyHash: sha256(KEY), createdAt: '', updatedAt: '',
    }];
    seeSim();
    server = http.createServer(express());
    const gsm = new GsmLine();
    gsm.attach(server);
    vobiz.placeCall.mockClear();
    vobiz.hangup.mockClear();
    calls = new AiCalls(vobiz as unknown as TelephonyProvider, { emit: vi.fn() }, gsm);
    calls.attach(server);
    await new Promise<void>((done) => server.listen(0, done));
    gateway = new FakeGateway();
    await gateway.open();
    phone = new SipPhone({ host: '127.0.0.1', port: gateway.port, localIp: '127.0.0.1', localPort: 0 });
    await phone.open();
    line = new AiLine({ solvance: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, key: KEY, phone });
    line.start();
    await wait(() => calls.gsmState(superAdmin)?.blocker === null);
  });
  afterEach(async () => {
    for (const c of aiAgentStore.calls) await calls.end(c.id);
    line.stop();
    await new Promise((done) => setTimeout(done, 50));
    phone.close();
    gateway.close();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    Object.assign(telephonyStore.compliance, saved);
    dinstarStore.gateways = [];
    dinstarStore.live.clear();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each([['on the office computer', true], ['on the server', false]])('calls, talks in both directions and hangs up, with the AI %s', async (_where, local) => {
    if (!local) {
      vi.stubEnv('SARVAM_API_KEY', '');
      line.socket.close();
      await wait(() => calls.gsmState(superAdmin)?.blocker !== null);
      await wait(() => calls.gsmState(superAdmin)?.blocker === null, 9000);
      vi.stubEnv('SARVAM_API_KEY', 'test-key');
    }
    const record = await start();
    expect(record).toMatchObject({ line: 'gsm', status: 'dialing' });
    await wait(() => record.status === 'talking');
    expect(gateway.invited).toMatch(/^INVITE sip:9812345678@127\.0\.0\.1/);
    await wait(() => record.status === 'ended', 12_000);
    expect(record.transcript.map((l) => [l.role, l.content])).toEqual([
      ['assistant', agent.greeting],
      ['user', 'Yes, speaking'],
      ['assistant', 'Thank you, goodbye.'],
    ]);
    expect(record.endReason).toBe('completed');
    expect(gateway.heardLoud).toBeGreaterThan(20);
    await wait(() => gateway.requests.includes('BYE'));
    await wait(() => record.summary === 'Short call.');
    expect(vobiz.placeCall).not.toHaveBeenCalled();
    expect(vobiz.hangup).not.toHaveBeenCalled();
  }, 30_000);

  it('has the current AI conversation in the connector', async () => {
    // If this fails, run: npm run build:connector
    const clean = (text: string) => text.replace(/\r\n/g, '\n');
    expect(clean(readFileSync(AGENT_BUNDLE, 'utf8')) === clean(await bundleAgent(false))).toBe(true);
  });

  it('ends when the customer hangs up', async () => {
    const record = await start();
    await wait(() => record.status === 'talking');
    gateway.hangUp();
    await wait(() => record.status === 'ended');
    expect(record.endReason).toBe('customer_hung_up');
  });

  it('can be stopped while it rings', async () => {
    gateway.behaviour = 'ring';
    const record = await start();
    await wait(() => gateway.requests.includes('INVITE'));
    await new Promise((done) => setTimeout(done, 100));
    await calls.end(record.id);
    await wait(() => gateway.requests.includes('CANCEL'));
    expect(record).toMatchObject({ status: 'ended', endReason: 'ended_by_staff' });
  });

  it('reports a busy customer and can call again', async () => {
    gateway.behaviour = 'busy';
    const record = await start();
    await wait(() => record.status === 'ended');
    expect(record.endReason).toBe('no_answer');
    gateway.behaviour = 'answer';
    gateway.invited = '';
    const second = await start();
    await wait(() => second.status === 'talking');
  });

  it('is refused for others, without a free SIM, for blocked numbers and without the connector', async () => {
    await expect(start({ ...superAdmin, role: 'Agency Admin', agencyId: 'ag-1' } as User)).rejects.toMatchObject({ status: 403 });
    telephonyStore.dndList.add('+919812345678');
    await expect(start()).rejects.toMatchObject({ code: 'DNC_WARNING' });
    telephonyStore.dndList.clear();
    seeSim({ reg: 'NO_SIM' });
    await expect(start()).rejects.toMatchObject({ code: 'GSM_NOT_READY' });
    seeSim();
    line.stop();
    await wait(() => calls.gsmState(superAdmin)?.blocker !== null);
    await expect(start()).rejects.toMatchObject({ code: 'GSM_NOT_READY' });
    expect(gateway.requests).toEqual([]);
  });

  it('ends the call when the connection to the office computer is lost', async () => {
    const record = await start();
    await wait(() => record.status === 'talking');
    line.socket.close();
    await wait(() => record.status === 'ended');
    await wait(() => gateway.requests.includes('BYE'));
  });
});

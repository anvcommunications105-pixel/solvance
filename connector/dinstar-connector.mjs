/**
 * Runs on a computer in the same network as the DINSTAR GSM gateway and tells Solvance how the gateway is doing.
 * Solvance on the internet cannot reach 192.168.x.x addresses, so this program always makes the connection itself.
 *
 * From the gateway's HTTP API it only reads GET /api/get_port_info. It changes no setting of the gateway.
 * When Solvance orders a call, it places that call through the gateway with SIP and carries the sound.
 * The gateway password stays on this computer.
 *
 * Start: node --env-file=connector.env dinstar-connector.mjs
 */
import crypto from 'node:crypto';
import https from 'node:https';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { GROQ_MODEL, isGroqConfigured } from './ai-agent.mjs';
import { AiLine } from './ai-line.mjs';
import { SipPhone } from './sip-phone.mjs';

const VERSION = '1.8.0';
const PORT_INFO = '/api/get_port_info?info_type=type,number,reg,callstate,signal';
const TIMEOUT_MS = 8000;
const PRIVATE = /^(127\.0\.0\.1|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;

const md5 = (text) => crypto.createHash('md5').update(text).digest('hex');

/** The answer to an HTTP Digest challenge (RFC 2617, MD5). */
export function digestHeader({ challenge, method, uri, user, password, cnonce = crypto.randomBytes(8).toString('hex') }) {
  const field = (name) => new RegExp(`${name}="?([^",]*)"?`, 'i').exec(challenge)?.[1] ?? '';
  const [realm, nonce, opaque] = ['realm', '\\bnonce', 'opaque'].map(field);
  const qop = field('qop').split(/\s*,\s*/).includes('auth') ? 'auth' : '';
  const nc = '00000001';
  const a1 = md5(`${user}:${realm}:${password}`);
  const a2 = md5(`${method}:${uri}`);
  const response = qop ? md5(`${a1}:${nonce}:${nc}:${cnonce}:${qop}:${a2}`) : md5(`${a1}:${nonce}:${a2}`);
  return (
    `Digest username="${user}", realm="${realm}", nonce="${nonce}", uri="${uri}", algorithm=MD5, response="${response}"` +
    (opaque ? `, opaque="${opaque}"` : '') +
    (qop ? `, qop=${qop}, nc=${nc}, cnonce="${cnonce}"` : '')
  );
}

function get(base, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      // The gateway has a certificate it made itself. It is only reached on the office network.
      { host: base.hostname, port: base.port || 443, path, headers, timeout: TIMEOUT_MS, rejectUnauthorized: false, agent: false },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error('no answer in time')));
    req.on('error', reject);
  });
}

export class WrongLogin extends Error {}

/** Reads the state of all ports, in the form that Solvance expects. */
export async function readGateway({ url, user, password }) {
  const base = new URL(url);
  if (base.protocol !== 'https:' || !PRIVATE.test(base.hostname)) {
    throw new Error('GATEWAY_URL must be https with an address on the office network');
  }
  const started = Date.now();
  let res = await get(base, PORT_INFO);
  const challenge = res.headers['www-authenticate'];
  if (res.status === 401 && challenge) {
    res = await get(base, PORT_INFO, { Authorization: digestHeader({ challenge, method: 'GET', uri: PORT_INFO, user, password }) });
  }
  if (res.status === 401 || res.status === 403) throw new WrongLogin('the gateway did not accept the API user name or password');
  if (/api is disable/i.test(res.body)) {
    throw new Error('the HTTP API of the gateway is off. Choose New Version under Mobile Configuration, Basic Configuration, and press Save.');
  }
  if (res.status !== 200) throw new Error(`the gateway answered with status ${res.status}`);
  let data;
  try {
    data = JSON.parse(res.body);
  } catch {
    throw new Error('the gateway gave an answer that could not be read. Check that its HTTP API is on.');
  }
  if (data.error_code !== 200 || !Array.isArray(data.info)) throw new Error(`the gateway reported error ${data.error_code}`);
  const text = (value) => (value === undefined || value === null ? '' : String(value));
  return {
    ok: true,
    error: null,
    latencyMs: Date.now() - started,
    serial: text(data.sn),
    ports: data.info.map((p) => ({
      port: Number(p.port),
      type: text(p.type),
      number: text(p.number),
      reg: text(p.reg) || 'UNKNOWN',
      callstate: text(p.callstate) || 'Unknown',
      signal: Number.isInteger(Number(p.signal)) && text(p.signal) !== '' ? Number(p.signal) : null,
    })),
  };
}

/** The address of this computer in the network of the gateway. The SIP trunk of the gateway must name this address. */
function ownAddress(gatewayHost) {
  const number = (ip) => ip.split('.').reduce((n, part) => n * 256 + Number(part), 0);
  for (const { address, netmask, family } of Object.values(os.networkInterfaces()).flat()) {
    if (family !== 'IPv4') continue;
    const mask = number(netmask);
    if ((number(address) & mask) === (number(gatewayHost) & mask)) return address;
  }
  return null;
}

async function main() {
  const need = (name) => {
    const value = (process.env[name] ?? '').trim();
    if (!value) {
      console.error(`${name} is missing in connector.env`);
      process.exit(1);
    }
    return value;
  };
  const solvance = need('SOLVANCE_URL').replace(/\/$/, '');
  const key = need('CONNECTOR_KEY');
  const gateway = { url: need('GATEWAY_URL'), user: need('GATEWAY_USER'), password: need('GATEWAY_PASSWORD') };
  if (!/^https:\/\//.test(solvance) && !/^http:\/\/(localhost|127\.0\.0\.1)[:/]?/.test(solvance)) {
    console.error('SOLVANCE_URL must start with https://');
    process.exit(1);
  }

  let last = '';
  const say = (text) => {
    if (text !== last) console.log(`${new Date().toLocaleTimeString()}  ${text}`);
    last = text;
  };

  const host = new URL(gateway.url).hostname;
  const localIp = ownAddress(host);
  if (!localIp) say(`This computer has no address in the network of ${host}, so it cannot make calls.`);
  else {
    const phone = new SipPhone({
      host,
      port: Number(process.env.GATEWAY_SIP_PORT) || 5060,
      localIp,
      localPort: Number(process.env.LOCAL_SIP_PORT) || 5060,
    });
    try {
      // Other programs must not hold up the sound of a call.
      os.setPriority(os.constants.priority.PRIORITY_HIGH);
    } catch {
      // Calls also work without it.
    }
    try {
      await phone.open();
      const line = new AiLine({ solvance, key, phone, say: (text) => console.log(`${new Date().toLocaleTimeString()}  ${text}`) });
      line.start();
      console.log(
        process.env.SARVAM_API_KEY?.trim()
          ? 'The AI conversation runs on this computer, for quick answers.'
          : 'The AI conversation runs on the Solvance server. Add SARVAM_API_KEY to connector.env for quicker answers.',
      );
      console.log(`Connector version ${VERSION}`);
      console.log(isGroqConfigured() ? `Answers come from Groq, ${GROQ_MODEL}.` : 'Answers come from Sarvam. Add GROQ_API_KEY to connector.env to use Groq.');
      console.log(`Calls use the address ${localIp}:${phone.localPort}. The SIP trunk of the gateway must have this address.`);
      for (const signal of ['SIGINT', 'SIGTERM']) {
        process.on(signal, () => {
          line.stop();
          // Leaves time for the hang-up to reach the gateway.
          setTimeout(() => process.exit(0), 1000);
        });
      }
    } catch (err) {
      console.error(`Calls are off: port 5060 on ${localIp} could not be opened (${err.code}). Is another SIP program running?`);
    }
  }

  let failures = 0;
  let loginWait = 0;
  for (;;) {
    let waitSec = 10;
    let report;
    if (Date.now() < loginWait) {
      report = { ok: false, error: 'the gateway did not accept the API user name or password' };
    } else {
      try {
        report = await readGateway(gateway);
      } catch (err) {
        report = { ok: false, error: String(err.message || err.code || 'no connection').slice(0, 200) };
        // Too many wrong attempts could lock the gateway's login.
        if (err instanceof WrongLogin) loginWait = Date.now() + 120_000;
      }
    }
    try {
      const res = await fetch(`${solvance}/api/dinstar/connector/report`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ version: VERSION, ...report }),
        signal: AbortSignal.timeout(20_000),
      });
      const answer = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(answer.error || `Solvance answered with status ${res.status}`);
      failures = 0;
      waitSec = Math.min(60, Math.max(5, Number(answer.everySec) || 10));
      const registered = report.ok ? report.ports.filter((p) => p.reg === 'REGISTER_OK').map((p) => p.port) : [];
      say(report.ok ? `Gateway connected. SIMs on the network, by port: ${registered.join(', ') || 'none'}` : `Gateway problem: ${report.error}`);
    } catch (err) {
      failures += 1;
      waitSec = Math.min(60, 5 * 2 ** Math.min(failures, 4));
      say(`Could not reach Solvance: ${err.message}. Trying again.`);
    }
    await new Promise((done) => setTimeout(done, waitSec * 1000));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();

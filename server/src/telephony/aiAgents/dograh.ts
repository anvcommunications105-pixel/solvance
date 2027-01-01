/** Requests to a Dograh server. Checked against Dograh 1.56.0: /api/v1/openapi.json and its source. */

const START_TIMEOUT_MS = 30_000;
const READ_TIMEOUT_MS = 10_000;
const MAX_TRANSCRIPT_CHARS = 400_000;
const MIN_SECRET_LENGTH = 32;
const TRANSCRIPT_PATH = /^\/api\/v1\/public\/download\/workflow\/[\w-]+\/transcript$/;
/** The connection was never made, so Dograh cannot have received the request. */
const NOT_CONNECTED = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'ERR_TLS_CERT_ALTNAME_INVALID'];

export class DograhError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status = 502,
    /** The phone may be ringing although Dograh did not confirm it. */
    readonly mayHaveStarted = false,
  ) {
    super(message);
  }
}

interface DograhConfig {
  baseUrl: string;
  apiKey: string;
  telephonyConfigId: number;
}

const env = (name: string) => (process.env[name] || '').trim();

/** The https address of Dograh. Plain http is accepted only for this computer, outside production. */
function baseUrl(): string | null {
  try {
    const url = new URL(env('DOGRAH_BASE_URL'));
    const local = process.env.NODE_ENV !== 'production' && ['localhost', '127.0.0.1'].includes(url.hostname);
    return url.protocol === 'https:' || (url.protocol === 'http:' && local) ? url.origin : null;
  } catch {
    return null;
  }
}

export const isDograhEnabled = () => env('DOGRAH_ENABLED') === 'true';

/** Short secrets are treated as missing: this one protects an address on the public internet. */
export function dograhWebhookSecret(): string | null {
  const secret = env('DOGRAH_WEBHOOK_SECRET');
  return secret.length >= MIN_SECRET_LENGTH ? secret : null;
}

function requireConfig(): DograhConfig {
  if (!isDograhEnabled()) throw new DograhError('Dograh calls are switched off.', 'DOGRAH_DISABLED', 503);
  const url = baseUrl();
  const apiKey = env('DOGRAH_API_KEY');
  const telephonyConfigId = Number(env('DOGRAH_TELEPHONY_CONFIG_ID'));
  const missing = [
    !url && 'DOGRAH_BASE_URL (an https address)',
    !apiKey && 'DOGRAH_API_KEY',
    !(Number.isInteger(telephonyConfigId) && telephonyConfigId > 0) && 'DOGRAH_TELEPHONY_CONFIG_ID',
    !dograhWebhookSecret() && `DOGRAH_WEBHOOK_SECRET (at least ${MIN_SECRET_LENGTH} characters)`,
  ].filter(Boolean);
  if (!url || missing.length > 0) {
    throw new DograhError(`Dograh is not set up. Missing or not valid: ${missing.join(', ')}.`, 'DOGRAH_NOT_CONFIGURED', 503);
  }
  return { baseUrl: url, apiKey, telephonyConfigId };
}

/** Whether Dograh can be used right now, in words for an admin. */
export async function checkDograh(): Promise<{ ready: boolean; message: string }> {
  try {
    const { baseUrl: url } = requireConfig();
    const res = await fetch(`${url}/api/v1/health`, { signal: AbortSignal.timeout(READ_TIMEOUT_MS), redirect: 'manual' });
    if (res.ok) return { ready: true, message: 'Dograh is connected.' };
    return { ready: false, message: `The Dograh server answered with an error (${res.status}).` };
  } catch (err) {
    return { ready: false, message: err instanceof DograhError ? err.message : 'The Dograh server cannot be reached.' };
  }
}

const REFUSALS: Record<number, [message: string, code: string]> = {
  401: ['Dograh did not accept the API key. Check DOGRAH_API_KEY.', 'DOGRAH_AUTH_FAILED'],
  402: ['Dograh has no calling quota left.', 'DOGRAH_QUOTA'],
  403: ['The Dograh API key may not use this agent.', 'DOGRAH_AUTH_FAILED'],
  404: ['Dograh did not find this agent or phone setup. Check the workflow UUID, and that the agent is active and published.', 'DOGRAH_NOT_FOUND'],
  429: ['Dograh is busy with other calls. Try again later.', 'DOGRAH_BUSY'],
};

/**
 * Asks Dograh to place one real call with the published version of the agent.
 * Never repeat this request automatically: the customer could be called twice.
 */
export async function startDograhCall(workflowUuid: string, phone: string, context: Record<string, unknown>): Promise<number> {
  const config = requireConfig();
  let res: Response;
  try {
    res = await fetch(`${config.baseUrl}/api/v1/public/agent/workflow/${encodeURIComponent(workflowUuid)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': config.apiKey },
      body: JSON.stringify({
        phone_number: phone,
        initial_context: context,
        telephony_configuration_id: config.telephonyConfigId,
      }),
      redirect: 'manual',
      signal: AbortSignal.timeout(START_TIMEOUT_MS),
    });
  } catch (err) {
    const code = (err as { cause?: { code?: string } }).cause?.code ?? '';
    if (NOT_CONNECTED.includes(code)) {
      throw new DograhError('The Dograh server cannot be reached. No call was placed.', 'DOGRAH_UNREACHABLE');
    }
    throw new DograhError('Dograh did not answer in time.', 'DOGRAH_NO_ANSWER', 502, true);
  }
  // Dograh also answers 5xx when Vobiz may already have accepted the call.
  if (res.status >= 500) throw new DograhError(`Dograh reported an error (${res.status}).`, 'DOGRAH_ERROR', 502, true);
  if (!res.ok) {
    const [message, code] = REFUSALS[res.status] ?? [
      `Dograh did not place the call (${res.status}). Check its phone setup.`,
      'DOGRAH_REFUSED',
    ];
    throw new DograhError(message, code);
  }
  const body = (await res.json().catch(() => null)) as { workflow_run_id?: unknown } | null;
  const runId = body?.workflow_run_id;
  if (typeof runId !== 'number' || !Number.isInteger(runId)) {
    throw new DograhError('Dograh sent an answer that was not understood.', 'DOGRAH_ERROR', 502, true);
  }
  return runId;
}

export interface DograhLine {
  role: 'user' | 'assistant';
  content: string;
  at: string;
}

/** Dograh writes "[time] user: text". Text with a line break continues on the next line. */
export function parseDograhTranscript(text: string, fallbackTime: string): DograhLine[] {
  const lines: DograhLine[] = [];
  for (const raw of text.slice(0, MAX_TRANSCRIPT_CHARS).split(/\r?\n/)) {
    const match = raw.match(/^(?:\[([^\]]*)\] )?(user|assistant): (.*)$/);
    if (match) {
      const at = Date.parse(match[1] ?? '');
      lines.push({
        role: match[2] as DograhLine['role'],
        content: match[3],
        at: Number.isNaN(at) ? fallbackTime : new Date(at).toISOString(),
      });
    } else if (raw.trim() && lines.length > 0) {
      lines[lines.length - 1].content += `\n${raw}`;
    }
  }
  return lines;
}

/**
 * Downloads the transcript that a webhook points to. Only a transcript address on the configured Dograh server is
 * opened, including the storage address it redirects to. Returns null if the link can never work.
 */
export async function fetchDograhTranscript(link: string): Promise<string | null> {
  const base = baseUrl();
  const allowed = (address: string) => {
    try {
      const url = new URL(address, base ?? undefined);
      return base && url.origin === base ? url : null;
    } catch {
      return null;
    }
  };
  const url = allowed(link);
  if (!url || !TRANSCRIPT_PATH.test(url.pathname)) return null;
  const signal = AbortSignal.timeout(READ_TIMEOUT_MS);
  let res = await fetch(url, { redirect: 'manual', signal });
  if (res.status >= 300 && res.status < 400) {
    const storage = allowed(res.headers.get('location') ?? '');
    if (!storage) return null;
    res = await fetch(storage, { redirect: 'manual', signal });
  }
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Dograh transcript request failed (${res.status})`);
  return res.text();
}

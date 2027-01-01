import crypto from 'crypto';
import { Router } from 'express';
import { z } from 'zod';
import { mockDb } from '../../data/mockDb.ts';
import { scheduleSaveDatabase } from '../../data/persistence.ts';
import { resolvePortfolioCategory, splitCustomerName } from '../../routes/tasksAndPayments.ts';
import type { Account, User } from '../../types.ts';
import { maskPhoneNumber } from '../phone.ts';
import { telephonyStore } from '../store.ts';
import { DograhError, dograhWebhookSecret, fetchDograhTranscript, parseDograhTranscript, startDograhCall } from './dograh.ts';
import { openingLines } from './phoneCall.ts';
import { AiCallRecord, aiAgentStore, AiVoiceAgent, DograhCallState, MAX_STORED_CALLS } from './store.ts';

/** Ringing, processing in Dograh, and its webhook retries, which spread over about 8 minutes. */
const RESULT_GRACE_MIN = 10;
const MAX_IDENTITY_TRIES = 3;

type DograhCallRecord = AiCallRecord & { dograh: DograhCallState };
const isDograhCall = (c: AiCallRecord): c is DograhCallRecord => c.dograh !== undefined;

/** Gives up on results that never came. The deadline is stored, so this also works after a server restart. */
export function expireDograhCalls(): void {
  for (const call of aiAgentStore.calls) {
    if (!isDograhCall(call) || call.status === 'ended' || Date.parse(call.dograh.deadline) > Date.now()) continue;
    Object.assign(call, { status: 'ended', endReason: 'result_unknown', endedAt: new Date().toISOString() });
    scheduleSaveDatabase();
  }
}

/** The Dograh call that has not ended yet, as far as this server knows. */
export function activeDograhCall(): AiCallRecord | undefined {
  expireDograhCalls();
  return aiAgentStore.calls.find((c) => isDograhCall(c) && c.status !== 'ended');
}

/** Starts a call in Dograh. Run every calling check before this. */
export async function placeDograhCall(agent: AiVoiceAgent, user: User, to: string, account: Account | undefined): Promise<AiCallRecord> {
  if (!agent.dograhWorkflowUuid) throw new DograhError('This agent has no Dograh workflow UUID.', 'DOGRAH_NOT_CONFIGURED', 409);
  const record: DograhCallRecord = {
    id: `aic-${crypto.randomUUID()}`,
    agencyId: agent.agencyId,
    agentId: agent.id,
    agentName: agent.name,
    callUuid: '',
    maskedTo: maskPhoneNumber(to),
    startedBy: user.name,
    startedAt: new Date().toISOString(),
    status: 'dialing',
    transcript: [],
    engine: 'dograh',
    dograh: {
      to,
      accountId: account?.id,
      startedById: user.id,
      startAnswered: false,
      deadline: new Date(Date.now() + (agent.maxDurationMin + RESULT_GRACE_MIN) * 60_000).toISOString(),
      identityTries: 0,
    },
  };
  // Stored first: this blocks a second call, and the result can arrive before the start request is answered.
  aiAgentStore.calls.unshift(record);
  aiAgentStore.calls.length = Math.min(aiAgentStore.calls.length, MAX_STORED_CALLS);
  scheduleSaveDatabase();
  try {
    record.dograhRunId = await startDograhCall(agent.dograhWorkflowUuid, to, {
      solvance_call_id: record.id,
      customer_name: account?.customerName ?? '',
      agency_name: mockDb.agencies.find((a) => a.id === agent.agencyId)?.agencyName ?? '',
      // Spoken first, so the customer always hears that this is an automated call.
      greeting_override: { type: 'text', text: openingLines(agent).join(' ') },
    });
  } catch (err) {
    if (!(err instanceof DograhError && err.mayHaveStarted)) {
      aiAgentStore.calls.splice(aiAgentStore.calls.indexOf(record), 1);
      throw err;
    }
    console.error(`[Dograh] start of ${record.id} not confirmed: ${err.code}`);
    record.endReason = 'start_not_confirmed';
  }
  record.dograh.startAnswered = true;
  scheduleSaveDatabase();
  return record;
}

const text = (max: number) =>
  z
    .union([z.string(), z.number(), z.null()])
    .optional()
    .transform((v) => String(v ?? '').trim().slice(0, max));

/** Dograh fills in a template, so numbers arrive as text and missing values as empty text. */
const idsSchema = z.object({
  solvance_call_id: z.string().min(1).max(80),
  workflow_run_id: z.coerce.number().int().positive(),
});
const resultSchema = idsSchema.extend({
  call_status: text(80),
  call_disposition: text(80),
  duration_seconds: z.coerce.number().min(0).max(86_400).catch(0),
  summary: text(4000),
  transcript_url: text(2000),
});
const identitySchema = idsSchema.extend({ account_last4: text(40) });

const NOT_CONNECTED: Record<string, string> = {
  'no-answer': 'no_answer',
  busy: 'busy',
  failed: 'call_failed',
  canceled: 'call_failed',
  error: 'call_failed',
  agent_not_started: 'agent_not_started',
};
const END_REASONS: Record<string, string> = {
  user_hangup: 'customer_hung_up',
  end_call: 'completed',
  call_duration_exceeded: 'time_limit',
  user_idle_max_duration_exceeded: 'no_response',
  unexpected_error: 'ai_error',
  pipeline_error: 'ai_error',
};
/** Dograh's own suggested outcomes, as Solvance names them. */
const OUTCOMES: Record<string, string> = {
  do_not_call: 'OPT_OUT',
  opt_out: 'OPT_OUT',
  paid: 'PAID',
  callback_requested: 'CBK',
  wrong_number: 'WRONG_NUMBER',
};

function outcomeOf(disposition: string, call: AiCallRecord): string | null {
  const key = disposition.toLowerCase();
  const configured = aiAgentStore.agents.find((a) => a.id === call.agentId)?.outcomes ?? [];
  return OUTCOMES[key] ?? configured.find((o) => o.toLowerCase() === key) ?? null;
}

/** A person must check what the customer said. The AI never records or confirms a payment. */
function createPaymentCheck(call: DograhCallRecord): void {
  const account = mockDb.accounts.find((a) => a.id === call.dograh.accountId && a.agencyId === call.agencyId);
  if (!account) return;
  const now = new Date();
  const { first, last } = splitCustomerName(account.customerName);
  mockDb.followUpTasks.unshift({
    id: `ftk-${crypto.randomUUID()}`,
    agencyId: call.agencyId,
    taskType: 'CBK',
    accountId: account.id,
    accountNumber: account.accountNumber,
    customerFirstName: first,
    customerLastName: last,
    customerMobile: account.phone,
    portfolioId: account.portfolioId || null,
    portfolioName: mockDb.portfolios.find((p) => p.id === account.portfolioId)?.name || account.campaign || 'Default Portfolio',
    portfolioCategory: resolvePortfolioCategory(account),
    campaign: account.campaign || '',
    group: account.group || '',
    dpCodeId: null,
    dpCode: 'CBK',
    dueDate: now.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }),
    dueTime: now.toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' }),
    promisedAmount: null,
    receivedAmount: 0,
    status: 'Open',
    remarks: 'The customer told the AI agent that they have paid. Check the payment. Nothing was recorded.',
    assignedToId: account.agentId || call.dograh.startedById,
    assignedToName: account.agentName || call.startedBy,
    createdById: call.dograh.startedById,
    createdByName: `${call.agentName} (AI)`,
    idempotencyKey: `dograh-${call.id}`,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  });
}

function saveResult(call: DograhCallRecord, result: z.infer<typeof resultSchema>): void {
  const now = new Date();
  const notConnected = NOT_CONNECTED[result.call_status] ?? NOT_CONNECTED[result.call_disposition];
  call.dograh.resultAt = now.toISOString();
  call.status = 'ended';
  call.endReason = notConnected ?? END_REASONS[result.call_status] ?? (result.call_status || 'completed');
  call.endedAt = now.toISOString();
  if (notConnected) return;
  // Dograh gives the length of the call, not when it was answered.
  if (result.duration_seconds > 0) call.answeredAt = new Date(now.getTime() - result.duration_seconds * 1000).toISOString();
  if (result.summary) call.summary = result.summary;
  call.outcome = outcomeOf(result.call_disposition, call);
  if (call.outcome === 'OPT_OUT') telephonyStore.dndList.add(call.dograh.to);
  if (call.outcome === 'PAID') createPaymentCheck(call);
}

/** Both sides are hashed first, so the comparison takes the same time whatever was sent. */
function hasSecret(header: string | undefined): boolean {
  const secret = dograhWebhookSecret();
  if (!secret) return false;
  const hash = (value: string) => crypto.createHash('sha256').update(value).digest();
  return crypto.timingSafeEqual(hash(header ?? ''), hash(`Bearer ${secret}`));
}

/** Finds the call by both IDs, or gives the status to answer with. Dograh repeats a delivery after 425 and 5xx, not after other errors. */
function findCall(ids: z.infer<typeof idsSchema>): DograhCallRecord | 404 | 409 | 425 {
  const call = aiAgentStore.calls.filter(isDograhCall).find((c) => c.id === ids.solvance_call_id);
  if (!call) return 404;
  if (call.dograhRunId === undefined) {
    if (!call.dograh.startAnswered) return 425;
    // The start was never confirmed. This request has the secret and the random call ID, so it tells which run it was.
    call.dograhRunId = ids.workflow_run_id;
  }
  return call.dograhRunId === ids.workflow_run_id ? call : 409;
}

/** Requests that Dograh sends to Solvance. They work while DOGRAH_ENABLED is off, so calls in progress still get their result. */
export function createDograhWebhookRouter(): Router {
  const router = Router();
  router.use((req, res, next) => {
    res.locals.skipSave = true;
    if (hasSecret(req.header('authorization'))) return next();
    res.status(401).json({ error: 'Not authorized' });
  });

  router.post('/', async (req, res) => {
    const parsed = resultSchema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: 'Not a valid call result' });
    const call = findCall(parsed.data);
    if (typeof call === 'number') return void res.status(call).json({ error: 'No matching call' });

    const duplicate = Boolean(call.dograh.resultAt);
    if (!duplicate) saveResult(call, parsed.data);
    scheduleSaveDatabase();

    if (parsed.data.transcript_url && call.transcript.length === 0) {
      try {
        const transcript = await fetchDograhTranscript(parsed.data.transcript_url);
        if (transcript === null) console.error(`[Dograh] transcript link of ${call.id} cannot be used`);
        else call.transcript = parseDograhTranscript(transcript, call.startedAt);
        scheduleSaveDatabase();
      } catch (err) {
        // The result is saved. Dograh sends it again, and that delivery only fetches the transcript.
        console.error(`[Dograh] transcript of ${call.id} failed:`, err instanceof Error ? err.message : err);
        return void res.status(503).json({ error: 'The transcript could not be read yet' });
      }
    }
    res.json({ ok: true, duplicate });
  });

  /**
   * Called by the agent during the call. Dograh does not know the debt: it gets the amount only
   * after the customer gives the last 4 digits of the loan account.
   */
  router.post('/identity', (req, res) => {
    const parsed = identitySchema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: 'Not a valid identity check' });
    const call = findCall(parsed.data);
    if (typeof call === 'number') return void res.status(call).json({ error: 'No matching call' });
    const state = call.dograh;
    const account = mockDb.accounts.find((a) => a.id === state.accountId && a.agencyId === call.agencyId);
    const expected = (account?.loanAccountNumber || account?.accountNumber || '').replace(/\D/g, '').slice(-4);
    if (call.status === 'ended' || !account || expected.length !== 4 || state.identityTries >= MAX_IDENTITY_TRIES) {
      return void res.json({ verified: false, tries_left: 0 });
    }
    state.identityTries += 1;
    state.identityVerified = parsed.data.account_last4.replace(/\D/g, '') === expected;
    scheduleSaveDatabase();
    if (!state.identityVerified) {
      return void res.json({ verified: false, tries_left: MAX_IDENTITY_TRIES - state.identityTries });
    }
    res.json({ verified: true, overdue_amount_inr: account.overdueAmount });
  });

  return router;
}

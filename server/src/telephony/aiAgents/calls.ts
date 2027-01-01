import crypto from 'crypto';
import type { Server as HttpServer } from 'http';
import type { Server as SocketIOServer } from 'socket.io';
import { WebSocketServer } from 'ws';
import { mockDb } from '../../data/mockDb.ts';
import { scheduleSaveDatabase } from '../../data/persistence.ts';
import type { User } from '../../types.ts';
import { recordAuditLog } from '../../utils/dataVisibility.ts';
import { maskPhoneNumber, normalizeToE164 } from '../phone.ts';
import type { TelephonyProvider } from '../provider.ts';
import { escapeXml, isWithinCallingHours, runPreCallChecks } from '../routing.ts';
import { telephonyStore } from '../store.ts';
import type { TelephonyCallRecord } from '../types.ts';
import { resolveVoiceRouteAndIdentity, upsertVoiceCostLedgerEntry } from '../voiceRoutingService.ts';
import { DograhError } from './dograh.ts';
import { activeDograhCall, placeDograhCall } from './dograhCalls.ts';
import { AiPhoneCall } from './phoneCall.ts';
import { summarizeCall } from './sarvam.ts';
import { AiCallRecord, aiAgentStore, AiVoiceAgent, MAX_STORED_CALLS } from './store.ts';

export const AI_MEDIA_PATH = '/ai-media';
const ANSWER_LIMIT_MS = 150_000;
const STREAM_START_LIMIT_MS = 10_000;
const HANGUP_XML = '<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Hangup/>\n</Response>';

interface LiveCall {
  record: AiCallRecord;
  agent: AiVoiceAgent;
  to: string;
  /** Lets Vobiz connect the audio of this call, once. */
  token: string;
  conversation: AiPhoneCall;
  /** Vobiz asked what to do with the answered call. */
  pickedUp?: boolean;
  closeSocket?: () => void;
  phoneCall?: TelephonyCallRecord;
  endReason?: string;
  timer: ReturnType<typeof setTimeout>;
}

export class AiCallError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

/** Starts AI phone calls, one at a time. Built-in calls go through Vobiz, and their audio is connected to the agent here. */
export class AiCalls {
  private live: LiveCall | null = null;

  constructor(
    private readonly provider: TelephonyProvider,
    private readonly io: Pick<SocketIOServer, 'emit'>,
  ) {}

  /** The number shown to the customer. Everyone except a Super Admin uses the number assigned to them. */
  callerIdFor(user: User): string | null {
    const assigned = mockDb.assignedNumbers.find(
      (n) => n.assignedUserId === user.id && n.agencyId === user.agencyId && n.status === 'active',
    )?.phoneNumber;
    if (assigned || user.role !== 'Super Admin') return assigned ? normalizeToE164(assigned) : null;
    const active = telephonyStore.numbers.filter((n) => n.active);
    const number = (active.find((n) => n.isDefault) ?? active[0])?.number || process.env.VOBIZ_CALLER_ID || '';
    return normalizeToE164(number);
  }

  /** Every rule that an AI call must pass, whichever engine makes it. */
  private checkAllowed(agent: AiVoiceAgent, user: User, phone: string) {
    if (this.live || activeDograhCall()) throw new AiCallError('Another AI call is running. Wait for it to end.', 'AI_CALL_ACTIVE', 409);
    const callerId = this.callerIdFor(user);
    if (!callerId) throw new AiCallError('No Vobiz number is assigned to you. Ask your Super Admin.', 'CALLER_ID_REQUIRED', 403);

    const route = resolveVoiceRouteAndIdentity({
      agencyId: agent.agencyId,
      lenderId: null,
      callPurpose: 'collections',
      requestedRoute: undefined,
      requestedCallerId: callerId,
      isSuperAdmin: user.role === 'Super Admin',
    });
    if (!route.allowed) throw new AiCallError(route.reason || 'This number cannot be used for calls.', route.code || 'ROUTE_BLOCKED', 403);

    const check = runPreCallChecks({
      phone,
      from: callerId,
      agentId: user.id,
      agentName: user.name,
      userRole: user.role,
      agentStatus: 'Available',
      sipRegistered: true,
      micGranted: true,
    });
    if (!check.allowed || !check.e164) {
      throw new AiCallError(check.reason || 'This call is not allowed.', check.code || 'PRE_CALL_CHECK_FAILED');
    }
    const to = check.e164;
    if (telephonyStore.dndList.has(to)) throw new AiCallError('This number is on the do-not-call list.', 'DNC_WARNING', 403);
    // People can switch the calling hours check off for their own calls. Automated calls always follow it.
    if (!telephonyStore.compliance.testAllowList.includes(to)) {
      const hours = isWithinCallingHours(telephonyStore.compliance);
      if (!hours.ok) throw new AiCallError(hours.reason || 'AI calls are not allowed at this time.', 'CALLING_HOURS');
    }

    const account = mockDb.accounts.find(
      (a) =>
        a.agencyId === agent.agencyId &&
        (normalizeToE164(a.phone) === to || normalizeToE164(a.altPhone || '') === to),
    );
    return { to, callerId, route, account };
  }

  async start(agent: AiVoiceAgent, user: User, phone: string): Promise<AiCallRecord> {
    if (agent.engine === 'dograh') {
      const { to, account } = this.checkAllowed(agent, user, phone);
      telephonyStore.recentCallTimestamps.push(Date.now());
      try {
        const record = await placeDograhCall(agent, user, to, account);
        this.auditStart(agent, user, record);
        return record;
      } catch (err) {
        if (err instanceof DograhError) throw new AiCallError(err.message, err.code, err.status);
        throw err;
      }
    }

    const publicBase = (process.env.PUBLIC_BASE_URL || '').trim().replace(/\/$/, '');
    if (!publicBase.startsWith('https://')) {
      throw new AiCallError('AI calls need PUBLIC_BASE_URL set to the https address of this site.', 'PUBLIC_URL_REQUIRED', 503);
    }
    const { to, callerId, route, account } = this.checkAllowed(agent, user, phone);
    const record: AiCallRecord = {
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
    };
    const conversation = new AiPhoneCall({
      agent: { ...agent },
      customerName: account?.customerName || '',
      onFinished: (reason) => this.finishSoon(live, reason),
    });
    record.transcript = conversation.transcript;
    const live: LiveCall = {
      record,
      agent: { ...agent },
      to,
      token: crypto.randomBytes(32).toString('hex'),
      conversation,
      timer: setTimeout(() => void this.end(record.id, 'no_answer'), ANSWER_LIMIT_MS),
    };
    this.live = live;
    telephonyStore.recentCallTimestamps.push(Date.now());

    const secret = (process.env.WEBHOOK_SECRET || process.env.VOBIZ_WEBHOOK_SECRET || '').trim();
    const webhook = (event: string) =>
      `${publicBase}/webhooks/vobiz${secret ? `/${secret}` : ''}/${event}?dir=outbound&source=api&aiCall=${record.id}&callerId=${encodeURIComponent(callerId)}`;
    try {
      const phoneCall = await this.provider.placeCall({
        from: callerId,
        to,
        answerUrl: webhook('answer'),
        hangupUrl: webhook('hangup'),
        accountId: account?.id,
        accountNumber: account?.accountNumber,
        customerName: account?.customerName,
        overdueAmount: account?.overdueAmount,
        agentName: `${agent.name} (AI)`,
        campaign: account?.campaign,
        timeLimitSec: agent.maxDurationMin * 60 + 60,
      });
      record.callUuid = phoneCall.callUuid;
      live.phoneCall = phoneCall;
      Object.assign(phoneCall, {
        aiCall: true,
        agencyId: agent.agencyId,
        userId: user.id,
        callerId: phoneCall.from,
        recipientNumber: phoneCall.to,
        idempotencyKey: `attempt-${phoneCall.callUuid}`,
        providerRoute: route.providerRoute,
        callPurpose: route.callPurpose,
        legType: 'outbound_ai',
        providerReportedCallerId: phoneCall.from,
        callerIdVerified: route.callerIdVerified,
        recordingStatus: 'not_recorded',
      } satisfies Partial<TelephonyCallRecord>);
      upsertVoiceCostLedgerEntry({
        callAttemptId: `attempt-${phoneCall.callUuid}`,
        callUuid: phoneCall.callUuid,
        agencyId: agent.agencyId,
        callPurpose: route.callPurpose,
        providerRoute: route.providerRoute,
        legType: 'outbound_ai',
        selectedOutboundIdentity: route.outboundCallerId || callerId,
        providerCallId: phoneCall.vobizCallUuid || null,
        providerReportedCallerId: phoneCall.from,
        callerIdVerified: route.callerIdVerified,
        status: phoneCall.status,
        startedAt: phoneCall.startedAt,
        costSource: 'unavailable',
      });
    } catch (err) {
      clearTimeout(live.timer);
      this.live = null;
      throw new AiCallError(err instanceof Error ? err.message : 'Vobiz did not accept the call.', 'PROVIDER_ERROR', 502);
    }
    this.auditStart(agent, user, record);
    aiAgentStore.calls.unshift(record);
    aiAgentStore.calls.length = Math.min(aiAgentStore.calls.length, MAX_STORED_CALLS);
    return record;
  }

  private auditStart(agent: AiVoiceAgent, user: User, record: AiCallRecord): void {
    recordAuditLog({
      userId: user.id,
      userName: user.name,
      action: 'AI_CALL_STARTED',
      entity: 'ai_voice_agent',
      entityId: agent.id,
      detailsJson: { agencyId: agent.agencyId, callId: record.id, callUuid: record.callUuid, engine: record.engine ?? 'builtin', to: record.maskedTo, consentConfirmed: true },
    });
  }

  /** What Vobiz should do when the customer picks up. */
  answerXml(id: string): string {
    const live = this.live;
    if (live?.record.id !== id || !live.token) return HANGUP_XML;
    live.pickedUp = true;
    const host = (process.env.PUBLIC_BASE_URL || '').trim().replace(/\/$/, '').replace(/^https:/, 'wss:');
    const url = escapeXml(`${host}${AI_MEDIA_PATH}?token=${live.token}`);
    return `<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Stream bidirectional="true" audioTrack="inbound" keepCallAlive="true" contentType="audio/x-l16;rate=16000">${url}</Stream>\n  <Hangup/>\n</Response>`;
  }

  /** Accepts the call audio from Vobiz on the same port as the website. */
  attach(server: HttpServer): void {
    const sockets = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024, perMessageDeflate: false });
    server.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url || '/', 'http://localhost');
      if (url.pathname !== AI_MEDIA_PATH) return;
      const live = this.live;
      const given = Buffer.from(url.searchParams.get('token') || '');
      const expected = Buffer.from(live?.token || '');
      if (!live || expected.length === 0 || given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
        socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        return;
      }
      live.token = '';
      sockets.handleUpgrade(req, socket, head, (ws) => {
        live.closeSocket = () => ws.close();
        live.conversation.connect((message) => {
          if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
        });
        this.markAnswered(live);
        ws.on('message', (raw) => {
          try {
            live.conversation.handle(JSON.parse(raw.toString()));
          } catch (err) {
            console.error('[AI call] message not understood:', err instanceof Error ? err.message : err);
          }
        });
        ws.on('error', (err) => console.error('[AI call] audio connection failed:', err.message));
        const startTimer = setTimeout(() => {
          if (!live.conversation.hasStarted) void this.end(live.record.id, 'audio_not_connected');
        }, STREAM_START_LIMIT_MS);
        ws.on('close', () => {
          clearTimeout(startTimer);
          this.finish(live, 'customer_hung_up');
        });
      });
    });
  }

  /** Vobiz reports that the call is over. */
  hungUp(id: string): void {
    const live = this.live;
    if (live?.record.id !== id) return;
    if (live.record.answeredAt) this.finish(live, 'customer_hung_up');
    else this.finish(live, live.pickedUp ? 'audio_not_connected' : 'no_answer');
  }

  /** Hangs up the call. */
  async end(id: string, reason = 'ended_by_staff'): Promise<void> {
    const live = this.live;
    if (live?.record.id !== id) return;
    live.endReason ??= reason;
    try {
      if (live.record.callUuid) await this.provider.hangup(live.record.callUuid);
    } catch (err) {
      console.error('[AI call] hangup failed:', err instanceof Error ? err.message : err);
    }
    this.finish(live, reason);
  }

  isLive(id: string): boolean {
    return this.live?.record.id === id;
  }

  private markAnswered(live: LiveCall): void {
    const now = new Date().toISOString();
    live.record.status = 'talking';
    live.record.answeredAt = now;
    clearTimeout(live.timer);
    live.timer = setTimeout(() => void this.end(live.record.id, 'time_limit'), (live.agent.maxDurationMin + 1) * 60_000);
    if (!live.phoneCall) return;
    live.phoneCall.status = 'in-progress';
    live.phoneCall.answeredAt = now;
    this.io.emit('call:updated', live.phoneCall);
  }

  /** The agent asked Vobiz to end the stream, which hangs up. If that has not happened soon, hang up directly. */
  private finishSoon(live: LiveCall, reason: string): void {
    live.endReason ??= reason;
    clearTimeout(live.timer);
    live.timer = setTimeout(() => void this.end(live.record.id, reason), 4000);
  }

  private finish(live: LiveCall, reason: string): void {
    if (this.live !== live) return;
    this.live = null;
    clearTimeout(live.timer);
    live.conversation.close();
    live.closeSocket?.();
    const { record } = live;
    record.status = 'ended';
    record.endedAt = new Date().toISOString();
    record.endReason = live.endReason || reason;
    scheduleSaveDatabase();
    if (record.transcript.some((l) => l.role === 'user')) void this.summarize(live);
  }

  private async summarize({ record, agent, to }: LiveCall): Promise<void> {
    try {
      Object.assign(record, await summarizeCall(agent, record.transcript, AbortSignal.timeout(30_000)));
      if (record.outcome === 'OPT_OUT') telephonyStore.dndList.add(to);
      scheduleSaveDatabase();
    } catch (err) {
      console.error('[AI call] summary failed:', err instanceof Error ? err.message : err);
    }
  }
}

/** Call Logs show this to people who may open the call. It is never sent over Socket.IO. */
export function aiNotesFor(call: TelephonyCallRecord): string | undefined {
  const record = call.aiCall ? aiAgentStore.calls.find((c) => c.callUuid === call.callUuid) : undefined;
  if (!record?.summary) return undefined;
  return `AI summary, not checked by a person: ${record.summary}${record.outcome ? ` Outcome: ${record.outcome}.` : ''}`;
}

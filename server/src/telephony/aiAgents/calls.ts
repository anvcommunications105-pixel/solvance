import crypto from 'crypto';
import type { Server as HttpServer } from 'http';
import type { Server as SocketIOServer } from 'socket.io';
import { WebSocketServer } from 'ws';
import { mockDb } from '../../data/mockDb.ts';
import { scheduleSaveDatabase } from '../../data/persistence.ts';
import type { User } from '../../types.ts';
import { recordAuditLog } from '../../utils/dataVisibility.ts';
import type { GsmCallEnd, GsmLine } from '../dinstar/line.ts';
import { connectorWarning, freePorts } from '../dinstar/service.ts';
import { dinstarStore } from '../dinstar/store.ts';
import { maskPhoneNumber, normalizeToE164 } from '../phone.ts';
import type { TelephonyProvider } from '../provider.ts';
import { escapeXml, isWithinCallingHours, runPreCallChecks } from '../routing.ts';
import { telephonyStore } from '../store.ts';
import type { TelephonyCallRecord } from '../types.ts';
import { resolveVoiceRouteAndIdentity, upsertVoiceCostLedgerEntry } from '../voiceRoutingService.ts';
import { AiPhoneCall } from './phoneCall.ts';
import { summarizeCall } from './sarvam.ts';
import { AiCallRecord, aiAgentStore, AiVoiceAgent } from './store.ts';

export const AI_MEDIA_PATH = '/ai-media';
const ANSWER_LIMIT_MS = 150_000;
const STREAM_START_LIMIT_MS = 10_000;
const MAX_STORED_CALLS = 500;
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
  /** The gateway of a call over an own SIM. */
  gatewayId?: string;
  customerName: string;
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

/** Places AI phone calls through Vobiz and connects their audio to the agent. One call at a time. */
export class AiCalls {
  private live: LiveCall | null = null;

  constructor(
    private readonly provider: TelephonyProvider,
    private readonly io: Pick<SocketIOServer, 'emit'>,
    private readonly gsm?: GsmLine,
  ) {
    if (!gsm) return;
    gsm.onEnded = (id, end) => this.gsmEnded(id, end);
    gsm.onAnswered = (id) => {
      if (this.live?.record.id === id) this.markAnswered(this.live);
    };
    gsm.onTranscript = (id, lines) => {
      const live = this.live;
      if (live?.record.id === id) live.record.transcript.splice(0, live.record.transcript.length, ...lines);
    };
  }

  /** Calls over an own SIM are in test, so only the Super Admin has them. `null` means that there is no gateway. */
  gsmState(user: User): { gatewayId: string; blocker: string | null; warning: string | null } | null {
    const gateway = user.role === 'Super Admin' && this.gsm ? dinstarStore.gateways[0] : undefined;
    if (!gateway) return null;
    const blocker = !this.gsm!.isReady(gateway.id)
      ? 'The connector on the office computer is not running.'
      : freePorts(gateway.id).length === 0
        ? 'No SIM in the gateway is free and on the network.'
        : null;
    return { gatewayId: gateway.id, blocker, warning: blocker ? null : connectorWarning(gateway.id, this.gsm!.runsAi(gateway.id)) };
  }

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

  async start(agent: AiVoiceAgent, user: User, phone: string, line: 'vobiz' | 'gsm' = 'vobiz'): Promise<AiCallRecord> {
    const gsm = line === 'gsm' ? this.gsmState(user) : undefined;
    if (gsm === null) throw new AiCallError('Calls over the GSM gateway are not available to you.', 'GSM_NOT_AVAILABLE', 403);
    if (gsm?.blocker) throw new AiCallError(gsm.blocker, 'GSM_NOT_READY', 409);
    const publicBase = (process.env.PUBLIC_BASE_URL || '').trim().replace(/\/$/, '');
    if (!gsm && !publicBase.startsWith('https://')) {
      throw new AiCallError('AI calls need PUBLIC_BASE_URL set to the https address of this site.', 'PUBLIC_URL_REQUIRED', 503);
    }
    if (this.live) throw new AiCallError('Another AI call is running. Wait for it to end.', 'AI_CALL_ACTIVE', 409);
    const callerId = gsm ? '' : this.callerIdFor(user);
    if (callerId === null) throw new AiCallError('No Vobiz number is assigned to you. Ask your Super Admin.', 'CALLER_ID_REQUIRED', 403);

    const route = gsm
      ? null
      : resolveVoiceRouteAndIdentity({
          agencyId: agent.agencyId,
          lenderId: null,
          callPurpose: agent.kind === 'sales' ? 'sales' : 'collections',
          requestedRoute: undefined,
          requestedCallerId: callerId,
          isSuperAdmin: user.role === 'Super Admin',
        });
    if (route && !route.allowed) throw new AiCallError(route.reason || 'This number cannot be used for calls.', route.code || 'ROUTE_BLOCKED', 403);

    const check = runPreCallChecks({
      phone,
      from: callerId,
      agentId: user.id,
      agentName: user.name,
      userRole: user.role,
      agentStatus: 'Available',
      sipRegistered: true,
      micGranted: true,
      ownSim: Boolean(gsm),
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
      ...(gsm ? { line: 'gsm' as const } : {}),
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
      gatewayId: gsm?.gatewayId,
      customerName: account?.customerName || '',
      timer: setTimeout(() => void this.end(record.id, 'no_answer'), ANSWER_LIMIT_MS),
    };
    this.live = live;
    telephonyStore.recentCallTimestamps.push(Date.now());

    const secret = (process.env.WEBHOOK_SECRET || process.env.VOBIZ_WEBHOOK_SECRET || '').trim();
    const webhook = (event: string) =>
      `${publicBase}/webhooks/vobiz${secret ? `/${secret}` : ''}/${event}?dir=outbound&source=api&aiCall=${record.id}&callerId=${encodeURIComponent(callerId)}`;
    try {
      if (!route) this.orderGsmCall(live);
      else {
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
      }
    } catch (err) {
      clearTimeout(live.timer);
      this.live = null;
      throw new AiCallError(err instanceof Error ? err.message : 'Vobiz did not accept the call.', 'PROVIDER_ERROR', 502);
    }
    recordAuditLog({
      userId: user.id,
      userName: user.name,
      action: 'AI_CALL_STARTED',
      entity: 'ai_voice_agent',
      entityId: agent.id,
      detailsJson: { agencyId: agent.agencyId, callId: record.id, callUuid: record.callUuid, to: record.maskedTo, line, consentConfirmed: true },
    });
    aiAgentStore.calls.unshift(record);
    aiAgentStore.calls.length = Math.min(aiAgentStore.calls.length, MAX_STORED_CALLS);
    return record;
  }

  private orderGsmCall({ record, gatewayId = '', to, token, agent, customerName }: LiveCall): void {
    // Indian networks take the ten digits of a national number. Others need the country code.
    const digits = to.startsWith('+91') ? to.slice(3) : `00${to.slice(1)}`;
    const sent = this.gsm?.call(gatewayId, { id: record.id, to: digits, token, maxSec: agent.maxDurationMin * 60 + 60, ...(this.gsm.runsAi(gatewayId) ? { ai: { agent, customerName } } : {}) });
    if (!sent) throw new Error('The connection to the office computer was lost. Try again.');
    record.callUuid = `gsm-${record.id}`;
  }

  /** The connector reports that a call over the gateway is over. */
  private gsmEnded(id: string, { answered, code, reason, endReason }: GsmCallEnd): void {
    const live = this.live;
    if (live?.record.id !== id) return;
    // 480, 486, 487, 603: not reachable, busy, rang out, refused.
    const notReached = [480, 486, 487, 603].includes(code);
    if (live.record.answeredAt) this.finish(live, endReason ?? 'customer_hung_up');
    else if (answered) this.finish(live, code === 200 && reason === 'Ended' ? 'audio_not_connected' : 'no_answer');
    else this.finish(live, notReached ? 'no_answer' : `The gateway could not place the call: ${reason} (${code}).`);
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
      if (live.gatewayId) this.gsm?.hangup(live.gatewayId, id);
      else if (live.record.callUuid) await this.provider.hangup(live.record.callUuid);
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

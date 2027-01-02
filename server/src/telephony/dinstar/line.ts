import type { Server as HttpServer } from 'http';
import { WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';
import type { AiVoiceAgent } from '../aiAgents/store.ts';
import type { TranscriptLine } from '../aiAgents/phoneCall.ts';
import { gatewayForKey } from './service.ts';
import { dinstarStore } from './store.ts';

export const GSM_CONNECTOR_PATH = '/gsm-connector';
const HELLO_LIMIT_MS = 5000;
const PING_MS = 20_000;

const messageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('hello'), key: z.string().max(200), ai: z.boolean().default(false) }),
  z.object({ type: z.literal('pong') }),
  z.object({ type: z.literal('ringing'), id: z.string().max(80) }),
  z.object({ type: z.literal('answered'), id: z.string().max(80) }),
  z.object({ type: z.literal('sound'), id: z.string().max(80), text: z.string().max(600) }),
  z.object({
    type: z.literal('transcript'),
    id: z.string().max(80),
    lines: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(5000), at: z.string().max(40) })).max(500),
  }),
  z.object({
    type: z.literal('ended'),
    id: z.string().max(80),
    answered: z.boolean(),
    code: z.number().int(),
    reason: z.string().max(200),
    /** Why the agent ended the conversation, if it did. */
    endReason: z.string().max(40).optional(),
  }),
]);

export interface GsmCallEnd {
  answered: boolean;
  code: number;
  reason: string;
  endReason?: string;
}

export interface GsmCallOrder {
  id: string;
  to: string;
  /** Lets the connector join the audio of this one call, if the conversation runs on this server. */
  token: string;
  maxSec: number;
  /** Sent when the conversation runs in the connector. */
  ai?: { agent: AiVoiceAgent; customerName: string };
}

/** Sends call orders to the connector on the office network. Solvance cannot reach the gateway itself. */
export class GsmLine {
  private readonly sockets = new Map<string, WebSocket>();
  /** The running call of each gateway. */
  private readonly running = new Map<string, string>();
  /** Gateways whose connector can run the AI conversation itself. */
  private readonly withAi = new Set<string>();
  /** Set by the owner of the calls. */
  onEnded: (callId: string, end: GsmCallEnd) => void = () => undefined;
  onAnswered: (callId: string) => void = () => undefined;
  onTranscript: (callId: string, lines: TranscriptLine[]) => void = () => undefined;

  runsAi(gatewayId: string): boolean {
    return this.isReady(gatewayId) && this.withAi.has(gatewayId);
  }

  isReady(gatewayId: string): boolean {
    return this.sockets.get(gatewayId)?.readyState === WebSocket.OPEN;
  }

  call(gatewayId: string, order: GsmCallOrder): boolean {
    const sent = this.send(gatewayId, { type: 'call', ...order });
    if (sent) this.running.set(gatewayId, order.id);
    return sent;
  }

  hangup(gatewayId: string, id: string): boolean {
    return this.send(gatewayId, { type: 'hangup', id });
  }

  /** Used when a key is replaced or a gateway is deleted. */
  disconnect(gatewayId: string): void {
    this.sockets.get(gatewayId)?.close();
  }

  private send(gatewayId: string, message: object): boolean {
    const socket = this.sockets.get(gatewayId);
    if (socket?.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify(message));
    return true;
  }

  attach(server: HttpServer): void {
    const connections = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024, perMessageDeflate: false });
    server.on('upgrade', (req, socket, head) => {
      if (new URL(req.url || '/', 'http://localhost').pathname !== GSM_CONNECTOR_PATH) return;
      connections.handleUpgrade(req, socket, head, (ws) => this.welcome(ws));
    });
  }

  private welcome(ws: WebSocket): void {
    let gatewayId = '';
    const helloTimer = setTimeout(() => ws.close(), HELLO_LIMIT_MS);
    const ping = setInterval(() => gatewayId && ws.send(JSON.stringify({ type: 'ping' })), PING_MS);
    ws.on('message', (raw) => {
      let message: z.infer<typeof messageSchema>;
      try {
        message = messageSchema.parse(JSON.parse(raw.toString()));
      } catch {
        return;
      }
      if (!gatewayId) {
        const gateway = message.type === 'hello' ? gatewayForKey(message.key) : undefined;
        if (!gateway) return ws.close();
        clearTimeout(helloTimer);
        gatewayId = gateway.id;
        this.sockets.get(gatewayId)?.close();
        this.sockets.set(gatewayId, ws);
        if (message.type === 'hello' && message.ai) this.withAi.add(gatewayId);
        else this.withAi.delete(gatewayId);
        ws.send(JSON.stringify({ type: 'welcome' }));
      } else if (message.type === 'sound') {
        // Comes just after the end of the call.
        const live = dinstarStore.live.get(gatewayId);
        if (live) live.events = [{ at: new Date().toISOString(), text: message.text }, ...live.events].slice(0, 50);
      } else if ('id' in message && this.running.get(gatewayId) === message.id) {
        if (message.type === 'answered') this.onAnswered(message.id);
        else if (message.type === 'transcript') this.onTranscript(message.id, message.lines);
        else if (message.type === 'ended') {
          this.running.delete(gatewayId);
          this.onEnded(message.id, message);
        }
      }
    });
    ws.on('error', () => undefined);
    ws.on('close', () => {
      clearTimeout(helloTimer);
      clearInterval(ping);
      if (this.sockets.get(gatewayId) !== ws) return;
      this.sockets.delete(gatewayId);
      const callId = this.running.get(gatewayId);
      this.running.delete(gatewayId);
      // Nobody could hang this call up any more.
      if (callId) this.onEnded(callId, { answered: false, code: 0, reason: 'The connection to the office computer was lost' });
    });
  }
}

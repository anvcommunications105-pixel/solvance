import { refreshAccessToken } from '@/services/api';
import { useAuthStore } from '@/store/useAuthStore';
import { audioLevel, encodeWavBase64, VOICE_SAMPLE_RATE, VoiceTurnDetector } from '../../shared/voice/voiceTurn';

export type ConversationState = 'listening' | 'thinking' | 'speaking';
export interface ConversationLine {
  role: 'user' | 'assistant';
  content: string;
}
type TalkEvent =
  | { type: 'heard'; text: string }
  | { type: 'reply'; text: string; audio: string }
  | { type: 'done' }
  | { type: 'error'; error: string };

interface Handlers {
  onState: (state: ConversationState) => void;
  onLines: (lines: ConversationLine[]) => void;
  onLevel: (level: number) => void;
  onError: (message: string) => void;
}

const API_BASE = import.meta.env.VITE_API_BASE_URL || '/api';

const WORKLET = `registerProcessor('voice-capture', class extends AudioWorkletProcessor {
  constructor() { super(); this.buffer = new Float32Array(1024); this.used = 0; }
  process(inputs) {
    const input = inputs[0][0];
    if (input) for (const v of input) {
      this.buffer[this.used++] = v;
      if (this.used === this.buffer.length) { this.port.postMessage(this.buffer.slice()); this.used = 0; }
    }
    return true;
  }
});`;

async function postTurn(agentId: string, body: object, signal: AbortSignal): Promise<Response> {
  const send = () =>
    fetch(`${API_BASE}/ai-agents/${agentId}/talk`, {
      method: 'POST',
      credentials: 'include',
      signal,
      headers: {
        'Content-Type': 'application/json',
        'X-User-Activity': '1',
        Authorization: `Bearer ${useAuthStore.getState().token}`,
      },
      body: JSON.stringify(body),
    });
  const res = await send();
  if (res.status === 401 && (await refreshAccessToken({ extendActivity: true }))) return send();
  return res;
}

/**
 * A live spoken conversation with an AI agent, using the chosen audio input and output. It listens
 * all the time; talking while the agent speaks interrupts it.
 */
export class VoiceConversation {
  private readonly lines: ConversationLine[] = [];
  private readonly detector = new VoiceTurnDetector();
  private readonly player = new Audio();
  private queue: { text: string; audio: string }[] = [];
  private playing = false;
  private turn: AbortController | null = null;
  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;
  private stopped = false;

  constructor(
    private readonly agentId: string,
    private readonly handlers: Handlers,
  ) {}

  async start(inputId: string, outputId: string): Promise<void> {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        ...(inputId ? { deviceId: { exact: inputId } } : {}),
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    const sink = this.player as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
    if (outputId) await sink.setSinkId?.(outputId);

    this.context = new AudioContext({ sampleRate: VOICE_SAMPLE_RATE });
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
    try {
      await this.context.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }
    if (this.stopped) return this.release();

    const capture = new AudioWorkletNode(this.context, 'voice-capture');
    capture.port.onmessage = (e: MessageEvent<Float32Array>) => this.hear(e.data);
    // Connected so that the browser keeps the graph running. The node outputs silence.
    this.context.createMediaStreamSource(this.stream).connect(capture).connect(this.context.destination);
    this.stream.getAudioTracks()[0].onended = () => {
      if (this.stopped) return;
      this.stop();
      this.handlers.onError('The audio input was disconnected.');
    };
    void this.runTurn();
  }

  stop(): void {
    this.stopped = true;
    this.interrupt();
    this.release();
  }

  private release(): void {
    this.stream?.getTracks().forEach((t) => t.stop());
    if (this.context && this.context.state !== 'closed') void this.context.close();
  }

  private hear(chunk: Float32Array): void {
    if (this.stopped) return;
    this.handlers.onLevel(audioLevel(chunk));
    const { started, utterance } = this.detector.push(chunk, this.playing);
    if (started) {
      this.interrupt();
      this.handlers.onState('listening');
    }
    if (utterance) void this.runTurn(encodeWavBase64(utterance));
  }

  private interrupt(): void {
    this.turn?.abort();
    this.turn = null;
    this.queue = [];
    this.playing = false;
    this.player.onended = this.player.onerror = null;
    this.player.pause();
  }

  private addLine(role: ConversationLine['role'], content: string): void {
    const last = this.lines[this.lines.length - 1];
    if (last?.role === role) last.content += ` ${content}`;
    else this.lines.push({ role, content });
    this.handlers.onLines(this.lines.map((l) => ({ ...l })));
  }

  private async runTurn(audio?: string): Promise<void> {
    const turn = new AbortController();
    this.turn = turn;
    this.handlers.onState('thinking');
    try {
      const res = await postTurn(this.agentId, { audio, history: this.lines.slice(-40) }, turn.signal);
      if (!res.ok || !res.body) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error || 'The agent could not answer.');
      }
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        const parts = buffer.split('\n');
        buffer = parts.pop() ?? '';
        for (const part of parts) if (part && !turn.signal.aborted) this.handle(JSON.parse(part) as TalkEvent);
      }
      if (turn.signal.aborted) return;
      this.turn = null;
      if (!this.playing) this.handlers.onState('listening');
    } catch (err) {
      if (turn.signal.aborted) return;
      this.turn = null;
      this.handlers.onError(err instanceof Error ? err.message : 'The agent could not answer.');
      if (!this.playing) this.handlers.onState('listening');
    }
  }

  private handle(event: TalkEvent): void {
    if (event.type === 'heard' && event.text) this.addLine('user', event.text);
    if (event.type === 'error') throw new Error(event.error);
    if (event.type === 'reply') {
      this.queue.push(event);
      if (!this.playing) this.playNext();
    }
  }

  private playNext(): void {
    const next = this.queue.shift();
    if (!next || this.stopped) {
      this.playing = false;
      if (!this.turn && !this.stopped) this.handlers.onState('listening');
      return;
    }
    this.playing = true;
    this.handlers.onState('speaking');
    // Added when it is spoken, so that an interrupted agent only remembers what was heard.
    this.addLine('assistant', next.text);
    this.player.onended = this.player.onerror = () => this.playNext();
    this.player.src = `data:audio/mpeg;base64,${next.audio}`;
    this.player.play().catch((err: Error) => {
      if (err.name === 'AbortError') return;
      this.handlers.onError('The browser could not play the voice.');
      this.playNext();
    });
  }
}

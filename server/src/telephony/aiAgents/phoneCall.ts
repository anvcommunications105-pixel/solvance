import { encodeWavBase64, VOICE_SAMPLE_RATE, VoiceTurnDetector } from '../../../../shared/voice/voiceTurn.ts';
import { ChatMessage, keytermsFor, PHONE_SAMPLE_RATE, replySentences, speakForPhone, transcribe } from './sarvam.ts';
import type { AiVoiceAgent } from './store.ts';
import { spokenLanguage } from './turnNotes.ts';
import { matchVoiceGender } from './voiceGender.ts';

const OUT_RATE = PHONE_SAMPLE_RATE;
const OUT_BYTES_PER_MS = (OUT_RATE * 2) / 1000;
const OUT_CHUNK_BYTES = 20 * OUT_BYTES_PER_MS;
/** Phone lines are quieter than a laptop microphone and carry little of the agent's own voice. */
const PHONE_SPEECH = { speechLevel: 0.012, strictFactor: 3, endSilenceMs: 450 };
const PADDING_SAMPLES = 0.4 * VOICE_SAMPLE_RATE;
const JOIN_GAP_SAMPLES = 0.3 * VOICE_SAMPLE_RATE;
/** Sarvam recognises at most 30 seconds at once. */
const MAX_JOINED_SAMPLES = 25 * VOICE_SAMPLE_RATE;
/** Interrupting the agent takes half a second of speech, so this is about the first second of the answer. */
const CONTINUE_WITHIN_MS = 1500;
const IDLE_MS = 10_000;
const END_MARK = /\[END\]/gi;
/** Vobiz does not promise to confirm playback, so the audio counts as played this long after it should have ended. */
const PLAYBACK_GRACE_MS = 2500;

const PHRASES: Record<AiVoiceAgent['language'], Record<'disclosure' | 'idle' | 'sorry' | 'bye', string>> = {
  'mr-IN': {
    disclosure: 'नमस्कार, मी AI assistant बोलतेय.',
    idle: 'हॅलो, ऐकताय ना?',
    sorry: 'सॉरी, आवाज नीट आला नाही. परत सांगता का?',
    bye: 'बरं, वेळ दिलात, thank you. नमस्कार.',
  },
  'hi-IN': {
    disclosure: 'नमस्ते, मैं AI assistant बोल रही हूँ.',
    idle: 'हैलो, सुन रहे हैं ना?',
    sorry: 'सॉरी, आवाज़ ठीक से नहीं आई. फिर से बताएँगे?',
    bye: 'ठीक है, time दिया आपने, thank you. नमस्ते.',
  },
  'en-IN': {
    disclosure: 'Hello, this is an AI assistant speaking.',
    idle: 'Are you still there?',
    sorry: 'Sorry, I could not hear that. Please say it again.',
    bye: 'Thank you. Goodbye.',
  },
};
const DISCLOSES = /स्वयंचलित|स्वचालित|एआय|एआई|automated|\bAI\b/i;

/** The customer must learn this soon that an automated assistant is speaking. */
const DISCLOSE_WITHIN_CHARS = 250;
/** Sarvam takes a limited length at once. */
const PIECE_CHARS = 600;

/**
 * What is said first on every call. The first line always says that an automated assistant is speaking, and it is
 * heard in full. The customer can speak during the others.
 */
export function openingLines(agent: AiVoiceAgent): string[] {
  // Quotation marks and bullets come along when a greeting is pasted.
  const greeting = matchVoiceGender(agent.greeting, agent).replace(/^[\s*"“”]+|[\s"“”]+$/g, '');
  const sentences = greeting.split(/(?<=[.!?।])\s+|\s*\n\s*/).filter(Boolean);
  const at = sentences.findIndex((s) => DISCLOSES.test(s));
  const start = sentences.slice(0, at + 1).join(' ');
  const isEarly = at >= 0 && start.length <= DISCLOSE_WITHIN_CHARS;
  const pieces: string[] = [];
  for (const sentence of isEarly ? sentences.slice(at + 1) : sentences) {
    const last = pieces.at(-1);
    if (last && last.length + sentence.length < PIECE_CHARS) pieces[pieces.length - 1] = `${last} ${sentence}`;
    else pieces.push(sentence);
  }
  return [isEarly ? start : matchVoiceGender(PHRASES[agent.language].disclosure, agent), ...pieces];
}

export interface TranscriptLine {
  role: 'user' | 'assistant';
  content: string;
  at: string;
}

type VobizMessage = {
  event?: string;
  name?: string;
  start?: { streamId?: string; mediaFormat?: { encoding?: string; sampleRate?: number } };
  media?: { payload?: string };
};

function decodeMulaw(byte: number): number {
  const v = ~byte & 0xff;
  const magnitude = (((v & 0x0f) << 3) + 0x84) << ((v & 0x70) >> 4);
  return v & 0x80 ? 0x84 - magnitude : magnitude - 0x84;
}

/** Caller audio as samples from -1 to 1 at 16 kHz. */
export function decodeCallerAudio(payload: string, encoding: string, sampleRate: number): Float32Array {
  const bytes = Buffer.from(payload, 'base64');
  const isMulaw = encoding.includes('mulaw');
  const length = isMulaw ? bytes.length : bytes.length >> 1;
  const source = Float32Array.from({ length }, (_, i) => (isMulaw ? decodeMulaw(bytes[i]) : bytes.readInt16LE(i * 2)) / 32768);
  if (sampleRate === VOICE_SAMPLE_RATE) return source;
  const ratio = sampleRate / VOICE_SAMPLE_RATE;
  return Float32Array.from({ length: Math.round(length / ratio) }, (_, i) => {
    const at = i * ratio;
    const left = Math.floor(at);
    const a = source[left] ?? 0;
    return a + ((source[left + 1] ?? a) - a) * (at - left);
  });
}

interface Options {
  agent: AiVoiceAgent;
  customerName: string;
  /** Called once, when the agent is done and the call should be hung up. */
  onFinished: (reason: string) => void;
}

/** One live phone conversation over a Vobiz audio stream. */
export class AiPhoneCall {
  readonly transcript: TranscriptLine[] = [];
  private readonly detector = new VoiceTurnDetector(PHONE_SPEECH);
  private streamId = '';
  private encoding = 'audio/x-l16';
  private sampleRate = VOICE_SAMPLE_RATE;
  /** Sentences sent to Vobiz and not yet known to have played. */
  private queued: { name: string; line: TranscriptLine }[] = [];
  private playbackEndsAt = 0;
  private counter = 0;
  private readonly keyterms: string[];
  private opening = true;
  /** The name of the line that says that this is an automated call, once it was sent. */
  private openingLine: string | undefined;
  private turn: AbortController | null = null;
  /** What the customer said last, until the agent's answer to it was heard. */
  private unanswered: { sound: Float32Array; line?: TranscriptLine } | null = null;
  /** When the answer to it started to play. */
  private answerStartedAt = 0;
  /** What the agent was saying when it was interrupted. */
  private cutOff: string[] = [];
  private idleMs = 0;
  private idlePrompts = 0;
  private failures = 0;
  private finishing: string | null = null;
  private closed = false;
  private limitTimer: ReturnType<typeof setTimeout> | undefined;
  private finishTimer: ReturnType<typeof setInterval> | undefined;

  private send: (message: object) => void = () => undefined;

  constructor(private readonly options: Options) {
    this.keyterms = keytermsFor(options.agent);
  }

  get hasStarted(): boolean {
    return this.streamId !== '';
  }

  /** Sets where messages to Vobiz go, once the audio connection is open. */
  connect(send: (message: object) => void): void {
    this.send = send;
  }

  handle(message: VobizMessage): void {
    if (this.closed) return;
    if (message.event === 'start' && !this.streamId) {
      this.streamId = message.start?.streamId || '';
      this.encoding = message.start?.mediaFormat?.encoding || this.encoding;
      this.sampleRate = message.start?.mediaFormat?.sampleRate || this.sampleRate;
      this.limitTimer = setTimeout(() => void this.sayGoodbye('time_limit'), this.options.agent.maxDurationMin * 60_000);
      void this.open();
    } else if (message.event === 'media' && message.media?.payload && this.streamId) {
      this.hear(decodeCallerAudio(message.media.payload, this.encoding, this.sampleRate));
    } else if (message.event === 'playedStream') {
      const index = this.queued.findIndex((q) => q.name === message.name);
      if (index >= 0) this.queued.splice(0, index + 1);
    }
  }

  /** The call is over. Stops all work and timers. */
  close(): void {
    this.closed = true;
    this.turn?.abort();
    clearTimeout(this.limitTimer);
    clearInterval(this.finishTimer);
  }

  private get isPlaying(): boolean {
    if (this.queued.length > 0 && Date.now() > this.playbackEndsAt + PLAYBACK_GRACE_MS) this.queued = [];
    return this.queued.length > 0;
  }

  private async open(): Promise<void> {
    const turn = this.beginTurn();
    try {
      const lines = openingLines(this.options.agent);
      const audio = lines.map((text) => speakForPhone(text, this.options.agent, turn.signal));
      for (const [i, text] of lines.entries()) {
        await this.play(text, audio[i], turn);
        this.openingLine ??= `say-${this.counter}`;
      }
      this.endTurn(turn);
    } catch (err) {
      this.fail(turn, err, 'ai_error');
    }
  }

  private hear(samples: Float32Array): void {
    if (this.finishing) return;
    const playing = this.isPlaying;
    // The first line must be heard in full: it says that this is an automated call.
    if (this.opening) {
      if (this.openingLine ? this.queued.some((q) => q.name === this.openingLine) : playing || this.turn) return;
      this.opening = false;
    }
    const { started, utterance } = this.detector.push(samples, playing);
    if (started) {
      this.idlePrompts = 0;
      this.interrupt();
    }
    if (utterance) void this.answer(this.withEarlierPart(utterance));

    if (playing || this.turn || this.detector.isSpeaking) this.idleMs = 0;
    else this.idleMs += (samples.length / VOICE_SAMPLE_RATE) * 1000;
    if (this.idleMs >= IDLE_MS) {
      this.idleMs = 0;
      this.idlePrompts += 1;
      if (this.idlePrompts > 1) void this.sayGoodbye('no_response');
      else void this.sayPhrase('idle');
    }
  }

  /**
   * People pause in the middle of a sentence. If the customer goes on before the answer has really begun, both parts
   * belong together, and are recognised again as one.
   */
  private withEarlierPart(utterance: Float32Array): Float32Array {
    const earlier = this.unanswered;
    this.unanswered = null;
    if (!earlier || earlier.sound.length + utterance.length > MAX_JOINED_SAMPLES) return utterance;
    if (earlier.line) this.forget(earlier.line);
    const joined = new Float32Array(earlier.sound.length + JOIN_GAP_SAMPLES + utterance.length);
    joined.set(earlier.sound);
    joined.set(utterance, earlier.sound.length + JOIN_GAP_SAMPLES);
    return joined;
  }

  private forget(line: TranscriptLine): void {
    const index = this.transcript.indexOf(line);
    if (index >= 0) this.transcript.splice(index, 1);
  }

  private interrupt(): void {
    this.turn?.abort();
    this.turn = null;
    const hasAnswered = this.answerStartedAt > 0 && (this.queued.length === 0 || Date.now() - this.answerStartedAt >= CONTINUE_WITHIN_MS);
    const isContinuation = this.unanswered !== null && !hasAnswered;
    if (!isContinuation) this.unanswered = null;
    this.cutOff = isContinuation ? [] : this.queued.map((q) => q.line.content);
    if (isContinuation) this.queued.forEach(({ line }) => this.forget(line));
    if (this.queued.length === 0) return;
    this.send({ event: 'clearAudio', streamId: this.streamId });
    // The sentence being spoken was partly heard. Later ones were not, so the agent must not remember them.
    for (const { line } of this.queued.slice(1)) this.forget(line);
    this.queued = [];
    this.playbackEndsAt = 0;
  }

  private async answer(utterance: Float32Array): Promise<void> {
    const { agent, customerName } = this.options;
    const turn = this.beginTurn();
    const unanswered: NonNullable<typeof this.unanswered> = { sound: utterance };
    this.unanswered = unanswered;
    this.answerStartedAt = 0;
    try {
      // Single words are understood better with some silence around them.
      const padded = new Float32Array(utterance.length + 2 * PADDING_SAMPLES);
      padded.set(utterance, PADDING_SAMPLES);
      const wav = Buffer.from(encodeWavBase64(padded), 'base64');
      const heard = await transcribe(wav, spokenLanguage(this.transcript, agent.language), turn.signal, 'wav', this.keyterms);
      if (turn.signal.aborted) return;
      if (!heard) {
        // It was only a noise. The agent goes on with what it was saying.
        this.unanswered = null;
        const again = this.cutOff.join(' ');
        this.cutOff = [];
        if (again) await this.play(again, speakForPhone(again, agent, turn.signal), turn);
        return this.endTurn(turn);
      }
      this.cutOff = [];
      unanswered.line = { role: 'user', content: heard, at: new Date().toISOString() };
      this.transcript.push(unanswered.line);

      let wantsToEnd = false;
      let sending = Promise.resolve();
      const history: ChatMessage[] = this.transcript.map(({ role, content }) => ({ role, content }));
      for await (const part of replySentences(agent, history, turn.signal, { customerName })) {
        if (part.match(END_MARK)) wantsToEnd = true;
        const text = part.replace(END_MARK, '').trim();
        if (!text) continue;
        const audio = speakForPhone(text, agent, turn.signal);
        sending = sending.then(() => this.play(text, audio, turn));
        // Handled by the await below. This only stops Node from reporting it early.
        sending.catch(() => undefined);
      }
      await sending;
      if (turn.signal.aborted) return;
      this.failures = 0;
      this.endTurn(turn);
      if (wantsToEnd) this.finishAfterPlayback('completed');
    } catch (err) {
      this.fail(turn, err);
    }
  }

  private beginTurn(): AbortController {
    this.turn?.abort();
    this.turn = new AbortController();
    return this.turn;
  }

  private endTurn(turn: AbortController): void {
    if (this.turn === turn) this.turn = null;
  }

  private fail(turn: AbortController, err: unknown, finishReason?: string): void {
    if (turn.signal.aborted || this.closed) return;
    console.error('[AI call] turn failed:', err instanceof Error ? err.message : err);
    this.endTurn(turn);
    this.failures += 1;
    if (finishReason || this.failures > 1) this.finishAfterPlayback('ai_error');
    else void this.sayPhrase('sorry');
  }

  /** Passes the speech on to the phone while it is still being made. */
  private async play(text: string, speech: AsyncIterable<Buffer>, turn: AbortController): Promise<void> {
    let name = '';
    let rest = Buffer.alloc(0);
    for await (const pcm of speech) {
      if (turn.signal.aborted || this.closed) return;
      if (!name) {
        name = `say-${++this.counter}`;
        const line: TranscriptLine = { role: 'assistant', content: text, at: new Date().toISOString() };
        this.transcript.push(line);
        this.queued.push({ name, line });
        this.answerStartedAt ||= Date.now();
      }
      this.playbackEndsAt = Math.max(Date.now(), this.playbackEndsAt) + pcm.length / OUT_BYTES_PER_MS;
      rest = Buffer.concat([rest, pcm]);
      while (rest.length >= OUT_CHUNK_BYTES) {
        this.sendAudio(rest.subarray(0, OUT_CHUNK_BYTES));
        rest = rest.subarray(OUT_CHUNK_BYTES);
      }
    }
    if (!name || turn.signal.aborted || this.closed) return;
    if (rest.length > 0) this.sendAudio(rest);
    this.send({ event: 'checkpoint', streamId: this.streamId, name });
  }

  private sendAudio(pcm: Buffer): void {
    this.send({
      event: 'playAudio',
      streamId: this.streamId,
      media: { contentType: 'audio/x-l16', sampleRate: OUT_RATE, payload: pcm.toString('base64') },
    });
  }

  private async sayPhrase(phrase: 'idle' | 'sorry' | 'bye'): Promise<void> {
    const { agent } = this.options;
    const text = phrase === 'bye' && agent.closing ? matchVoiceGender(agent.closing, agent) : PHRASES[agent.language][phrase];
    const turn = this.beginTurn();
    try {
      await this.play(text, speakForPhone(text, agent, turn.signal), turn);
      if (turn.signal.aborted) return;
      this.endTurn(turn);
    } catch (err) {
      this.fail(turn, err, 'ai_error');
    }
  }

  private async sayGoodbye(reason: string): Promise<void> {
    if (this.finishing || this.closed) return;
    this.finishing = reason;
    this.interrupt();
    await this.sayPhrase('bye');
    this.finishAfterPlayback(reason);
  }

  private finishAfterPlayback(reason: string): void {
    this.finishing = reason;
    if (this.closed || this.finishTimer) return;
    this.finishTimer = setInterval(() => {
      if (this.isPlaying) return;
      clearInterval(this.finishTimer);
      this.send({ event: 'stop', streamId: this.streamId });
      this.options.onFinished(reason);
    }, 100);
  }
}

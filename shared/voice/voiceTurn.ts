/** Finds the start and end of speech in a stream of audio samples. */

export const VOICE_SAMPLE_RATE = 16_000;
const MICROPHONE = { speechLevel: 0.015, strictFactor: 3 };
const END_SILENCE_MS = 700;
const MIN_SPEECH_MS = 250;
/** A cough or an echo must not cut the agent off, so interrupting it takes longer speech. */
const MIN_INTERRUPT_MS = 500;
/** Speech must be this much louder than the steady background noise. */
const NOISE_FACTOR = 3;
const MAX_NOISE_LEVEL = 0.02;
const LEAD_IN_MS = 300;
const MAX_TURN_MS = 28_000;

const toMs = (samples: number) => (samples / VOICE_SAMPLE_RATE) * 1000;

export function audioLevel(chunk: Float32Array): number {
  let sum = 0;
  for (const v of chunk) sum += v * v;
  return Math.sqrt(sum / (chunk.length || 1));
}

export class VoiceTurnDetector {
  private chunks: Float32Array[] = [];
  private speechMs = 0;
  private silenceMs = 0;
  private totalMs = 0;
  private started = false;
  private noiseLevel = 0;

  constructor(private readonly sensitivity: { speechLevel: number; strictFactor: number; endSilenceMs?: number } = MICROPHONE) {}

  get isSpeaking(): boolean {
    return this.speechMs > 0;
  }

  /**
   * `strict` asks for louder speech. Use it while the agent is talking, so that its own voice coming
   * back through the microphone does not interrupt it.
   */
  push(chunk: Float32Array, strict = false): { started: boolean; utterance: Float32Array | null } {
    const ms = toMs(chunk.length);
    const level = audioLevel(chunk);
    const threshold = Math.max(this.sensitivity.speechLevel, this.noiseLevel * NOISE_FACTOR);
    const isSpeech = level >= threshold * (strict ? this.sensitivity.strictFactor : 1);
    // Follows the quiet moments quickly and rises slowly, so speech itself does not count as noise.
    if (!strict) {
      const rate = Math.min(1, ms * (level < this.noiseLevel ? 0.01 : 0.0001));
      this.noiseLevel = Math.min(MAX_NOISE_LEVEL, this.noiseLevel + (level - this.noiseLevel) * rate);
    }
    this.chunks.push(chunk);
    this.totalMs += ms;

    if (isSpeech) {
      this.speechMs += ms;
      this.silenceMs = 0;
    } else {
      this.silenceMs += ms;
    }

    let started = false;
    if (!this.started && this.speechMs >= (strict ? MIN_INTERRUPT_MS : MIN_SPEECH_MS)) {
      this.started = true;
      started = true;
    }
    if (!this.started) {
      // Short noises are forgotten. Only a little audio before the speech is kept.
      if (this.silenceMs >= LEAD_IN_MS) {
        this.speechMs = 0;
        while (this.totalMs > LEAD_IN_MS && this.chunks.length > 1) this.totalMs -= toMs(this.chunks.shift()!.length);
      }
      return { started, utterance: null };
    }
    if (this.silenceMs < (this.sensitivity.endSilenceMs ?? END_SILENCE_MS) && this.totalMs < MAX_TURN_MS) return { started, utterance: null };

    const utterance = new Float32Array(this.chunks.reduce((n, c) => n + c.length, 0));
    let offset = 0;
    for (const c of this.chunks) {
      utterance.set(c, offset);
      offset += c.length;
    }
    this.reset();
    return { started, utterance };
  }

  reset(): void {
    this.chunks = [];
    this.speechMs = this.silenceMs = this.totalMs = 0;
    this.started = false;
  }
}

/** 16-bit mono WAV as base64. */
export function encodeWavBase64(samples: Float32Array): string {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const text = (at: number, value: string) => [...value].forEach((ch, i) => view.setUint8(at + i, ch.charCodeAt(0)));
  text(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, VOICE_SAMPLE_RATE, true);
  view.setUint32(28, VOICE_SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((v, i) => view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, v)) * 0x7fff, true));

  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

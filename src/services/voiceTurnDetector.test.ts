import { describe, expect, it } from 'vitest';
import { encodeWavBase64, VOICE_SAMPLE_RATE, VoiceTurnDetector } from '../../shared/voice/voiceTurn';

const CHUNK = 1024;
const chunks = (seconds: number, level: number) =>
  Array.from({ length: Math.ceil((seconds * VOICE_SAMPLE_RATE) / CHUNK) }, () => new Float32Array(CHUNK).fill(level));

const run = (detector: VoiceTurnDetector, parts: Float32Array[], strict = false) => {
  const results = parts.map((p) => detector.push(p, strict));
  return {
    starts: results.filter((r) => r.started).length,
    utterances: results.flatMap((r) => (r.utterance ? [r.utterance.length / VOICE_SAMPLE_RATE] : [])),
  };
};

describe('voice turn detection', () => {
  it('returns one utterance after speech and a pause', () => {
    const result = run(new VoiceTurnDetector(), [...chunks(2, 0), ...chunks(1, 0.1), ...chunks(1, 0)]);
    expect(result.starts).toBe(1);
    expect(result.utterances).toHaveLength(1);
    // Speech, the pause that ended it and a short lead-in, but not the 2 seconds of silence before it.
    expect(result.utterances[0]).toBeGreaterThan(1.6);
    expect(result.utterances[0]).toBeLessThan(2.3);
  });

  it('ignores silence, clicks and, while the agent speaks, its quiet echo', () => {
    expect(run(new VoiceTurnDetector(), chunks(5, 0.005))).toEqual({ starts: 0, utterances: [] });
    expect(run(new VoiceTurnDetector(), [...chunks(0.1, 0.5), ...chunks(2, 0)])).toEqual({ starts: 0, utterances: [] });
    expect(run(new VoiceTurnDetector(), [...chunks(2, 0.03), ...chunks(1, 0)], true)).toEqual({ starts: 0, utterances: [] });
    expect(run(new VoiceTurnDetector(), [...chunks(1, 0.1), ...chunks(1, 0)], true).starts).toBe(1);
  });

  it('learns steady background noise and still hears speech over it', () => {
    const detector = new VoiceTurnDetector({ speechLevel: 0.012, strictFactor: 3 });
    run(detector, chunks(12, 0.018));
    expect(run(detector, chunks(5, 0.018))).toEqual({ starts: 0, utterances: [] });
    expect(run(detector, [...chunks(1, 0.1), ...chunks(1, 0.018)])).toMatchObject({ starts: 1, utterances: [expect.any(Number)] });
  });

  it('is not interrupted by a short sound while the agent speaks', () => {
    expect(run(new VoiceTurnDetector(), [...chunks(0.3, 0.2), ...chunks(1, 0)], true).starts).toBe(0);
  });

  it('cuts speech that never pauses before the server limit of 30 seconds', () => {
    const { utterances } = run(new VoiceTurnDetector(), chunks(30, 0.1));
    expect(utterances[0]).toBeLessThan(28.2);
  });

  it('encodes 16-bit mono WAV', () => {
    const wav = Buffer.from(encodeWavBase64(new Float32Array([0, 1, -1])), 'base64');
    expect(wav.toString('latin1', 0, 4)).toBe('RIFF');
    expect(wav.readUInt32LE(24)).toBe(16000);
    expect(wav.length).toBe(50);
    expect([wav.readInt16LE(44), wav.readInt16LE(46), wav.readInt16LE(48)]).toEqual([0, 32767, -32767]);
  });
});

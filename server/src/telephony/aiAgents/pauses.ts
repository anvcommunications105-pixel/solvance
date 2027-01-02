/**
 * Shortens the silences in speech while it streams. Sarvam leaves up to 0.7 seconds between two pieces, which sounds
 * hesitant in a phone call. People pause for about a quarter of a second.
 */
const FRAME_BYTES = 320;
const SILENCE_RMS = 32768 * 10 ** (-46 / 20);
/** Silence that stays after speech. */
const KEEP_AFTER = 18;
/** Silence that stays right before speech, so that soft first sounds are not cut off. */
const KEEP_BEFORE = 5;

const isSilent = (frame: Buffer) => {
  let sum = 0;
  for (let i = 0; i < frame.length; i += 2) sum += frame.readInt16LE(i) ** 2;
  return Math.sqrt(sum / (frame.length / 2)) < SILENCE_RMS;
};

/** Takes and gives 16-bit mono samples at 16 kHz. Speech itself is not changed or delayed. */
export function shortenPauses(): { push: (pcm: Buffer) => Buffer; end: () => Buffer } {
  let rest: Buffer = Buffer.alloc(0);
  let held: Buffer[] = [];
  let silent = KEEP_AFTER;
  let gaveAny = false;
  return {
    push: (pcm) => {
      rest = Buffer.concat([rest, pcm]);
      const out: Buffer[] = [];
      let at = 0;
      for (; at + FRAME_BYTES <= rest.length; at += FRAME_BYTES) {
        const frame = rest.subarray(at, at + FRAME_BYTES);
        if (!isSilent(frame)) {
          out.push(...held, frame);
          held = [];
          silent = 0;
        } else if (silent++ < KEEP_AFTER) out.push(frame);
        else held = [...held, Buffer.from(frame)].slice(-KEEP_BEFORE);
      }
      rest = Buffer.from(rest.subarray(at));
      gaveAny ||= out.length > 0;
      return Buffer.concat(out);
    },
    // The held silence at the end is dropped, unless there was nothing else.
    end: () => (gaveAny ? rest : Buffer.concat([...held, rest])),
  };
}

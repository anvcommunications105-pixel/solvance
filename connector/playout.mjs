/**
 * This much speech must be there before it starts, so that a late piece does not tear a hole in it. Speech arrives
 * much faster than it is spoken, so this hardly delays it.
 */
const RESERVE_SAMPLES = 4000;
const RESERVE_LIMIT_MS = 600;

/** The speech that waits to be played, at 8 kHz. */
export function playout() {
  let queue = [];
  let flowing = false;
  let waitingSince = 0;
  let gaps = 0;
  let gapSince = 0;
  let longestGapMs = 0;

  const isReady = (now) => {
    if (queue.length === 0) return false;
    waitingSince ||= now;
    let samples = 0;
    for (const item of queue) {
      // The marker means that the sentence is complete.
      if (item.marker !== undefined) return true;
      samples += item.samples.length - item.at;
    }
    return samples >= RESERVE_SAMPLES || now - waitingSince > RESERVE_LIMIT_MS;
  };

  return {
    play: (samples) => samples.length > 0 && queue.push({ samples, at: 0 }),
    mark: (marker) => queue.push({ marker }),
    clear: () => {
      gapSince = 0;
      queue = [];
      flowing = false;
      waitingSince = 0;
    },
    isSpeaking: () => flowing,
    /** How often the speech ran out in the middle of a sentence. */
    gaps: () => gaps,
    longestGapMs: () => Math.round(longestGapMs),
    /** The next piece to send, or `samples: null` for silence, and the markers that were reached. */
    next: (count, now) => {
      const markers = [];
      flowing ||= isReady(now);
      if (!flowing) return { samples: null, markers };
      waitingSince = 0;
      if (gapSince) longestGapMs = Math.max(longestGapMs, now - gapSince);
      gapSince = 0;
      const samples = new Int16Array(count);
      let at = 0;
      let complete = false;
      while (queue.length > 0) {
        const item = queue[0];
        if (item.marker !== undefined) {
          queue.shift();
          markers.push(item.marker);
          complete = true;
          continue;
        }
        if (at === count) break;
        complete = false;
        const part = item.samples.subarray(item.at, item.at + count - at);
        samples.set(part, at);
        at += part.length;
        item.at += part.length;
        if (item.at >= item.samples.length) queue.shift();
      }
      if (queue.length === 0) {
        flowing = false;
        if (!complete) {
          gaps += 1;
          gapSince = now;
        }
      }
      return { samples, markers };
    },
  };
}

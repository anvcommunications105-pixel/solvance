/**
 * Some phone lines send the agent's own voice back, late and almost as loud. The agent would take it for the customer
 * and interrupt itself. This guard learns the delay and the strength of the echo from the loudness of both directions,
 * and silences what comes back. It does nothing on a line without an echo.
 */
const FRAME_MS = 20;
const HISTORY = 500;
const MAX_DELAY = 75;
const LEARN_EVERY = 25;
const MIN_SPEECH_FRAMES = 75;
const MIN_LIKENESS = 0.6;
const FLOOR_DB = -60;
const SPEECH_DB = -40;
/** The customer is heard over the echo when this much louder. */
const MARGIN_DB = 6;

export const loudness = (samples) => {
  let sum = 0;
  for (const v of samples) sum += v * v;
  return Math.max(FLOOR_DB, 10 * Math.log10(sum / (samples.length || 1) / 32768 ** 2 + 1e-9));
};

function likeness(a, b) {
  const n = a.length;
  const [meanA, meanB] = [a, b].map((list) => list.reduce((x, y) => x + y, 0) / n);
  let [ab, aa, bb] = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    ab += (a[i] - meanA) * (b[i] - meanB);
    aa += (a[i] - meanA) ** 2;
    bb += (b[i] - meanB) ** 2;
  }
  return aa && bb ? ab / Math.sqrt(aa * bb) : 0;
}

export function echoGuard() {
  /** Loudness by time slot of 20 ms. */
  const sent = new Map();
  const received = new Map();
  let echo = null;
  let heard = 0;
  let silenced = 0;

  const learn = (slot) => {
    let best = null;
    for (let delay = 0; delay <= MAX_DELAY; delay++) {
      const a = [];
      const b = [];
      for (let t = slot - HISTORY + MAX_DELAY; t <= slot; t++) {
        const s = sent.get(t - delay);
        const r = received.get(t);
        if (s === undefined || r === undefined) continue;
        a.push(s);
        b.push(r);
      }
      if (a.filter((v) => v > SPEECH_DB).length < MIN_SPEECH_FRAMES) continue;
      const score = likeness(a, b);
      if (score > (best?.score ?? MIN_LIKENESS)) {
        const ratios = a.flatMap((v, i) => (v > SPEECH_DB ? [b[i] - v] : [])).sort((x, y) => x - y);
        best = { delay, score, strength: ratios[Math.floor(ratios.length / 2)] };
      }
    }
    // While the customer speaks there is no better estimate. The last good one stays.
    if (best && best.score >= (echo?.score ?? 0) - 0.15) echo = best;
  };

  return {
    sent: (now, db) => {
      const slot = Math.round(now / FRAME_MS);
      sent.set(slot, db);
      sent.delete(slot - HISTORY - MAX_DELAY);
    },
    /** Says whether this piece from the phone is only the agent's echo. */
    isEcho: (now, db) => {
      const slot = Math.round(now / FRAME_MS);
      received.set(slot, db);
      received.delete(slot - HISTORY);
      if (++heard % LEARN_EVERY === 0) learn(slot);
      if (!echo) return false;
      let expected = FLOOR_DB;
      // Around the learned delay, because packets and syllables do not line up exactly.
      for (let t = slot - echo.delay - 5; t <= slot - echo.delay + 3; t++) expected = Math.max(expected, (sent.get(t) ?? FLOOR_DB) + echo.strength);
      const isEcho = expected > SPEECH_DB - 10 && db < expected + MARGIN_DB;
      if (isEcho) silenced += 1;
      return isEcho;
    },
    report: () => echo && { delayMs: echo.delay * FRAME_MS, strengthDb: Math.round(echo.strength), likeness: Math.round(echo.score * 100), silenced },
  };
}

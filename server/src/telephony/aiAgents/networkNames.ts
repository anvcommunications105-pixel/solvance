/** Words that are heard instead of a short network name on a phone line. Each pattern covers the whole short answer. */
const START = '^(?:[^\\p{L}\\p{N}]*(?:हो|मी|आम्ही|हाँ|हम|मैं|अहो|सर|ते|वो)[ ,.]+)*';
const REST = '(?:[ ,.!?-]+\\S+){0,3}[ .!?]*$';
const SOUNDS_LIKE: [string, RegExp][] = [
  ['Airtel', new RegExp(`${START}(?:18|80|88|एटी|ए ?टी|येते|येईटी|येईटेल|एटेल|एरटेल|एअर ?टेल|एयर ?टेल|agar|अगर|hotel|हॉटेल|air ?tel)${REST}`, 'iu')],
  ['Vi', new RegExp(`${START}(?:(?:बी|वी|व्ही|वि|v|b|bi|we|vy|वाय)(?:[ ,.-]*(?:आय|आई|आया|i))?|(?:जी|भी)[ ,.-]+(?:आय|आई|आया|आहे))${REST}`, 'iu')],
  ['Jio', new RegExp(`${START}(?:जियो|जिवो|जीव|जिव|जीओ|geo|g ?o|gio)${REST}`, 'iu')],
];
const ASKS_WHICH = /(?:कुठल|कोणत|कोणच|कौन|which|what).*network|network.*(?:कुठल|कोणत|कोणच|कौन|which)|(?:Airtel|Jio|\bVi\b|BSNL).*(?:\bकी\b|\bका\b|या|or|की ).*\?/iu;
const ASKS_HOW_MANY = /किती|कितने|कितनी|how many/iu;

/**
 * The network that a short answer most likely means, or null. Only right after the agent asked which network is used:
 * "18" is a quantity after any other question.
 */
export function networkMeant(question: string, answer: string): string | null {
  if (!ASKS_WHICH.test(question) || ASKS_HOW_MANY.test(question)) return null;
  const name = SOUNDS_LIKE.find(([, pattern]) => pattern.test(answer.trim()))?.[0];
  return name && !new RegExp(`(?<![A-Za-z])${name}(?![A-Za-z])`).test(answer) ? name : null;
}

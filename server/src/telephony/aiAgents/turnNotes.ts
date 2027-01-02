import type { AiVoiceAgent } from './store.ts';

interface Line {
  role: 'user' | 'assistant';
  content: string;
}

/** What a sales agent usually asks. Two questions of the same kind may be worded quite differently. */
const TOPICS: [string, RegExp][] = [
  ['which network they use', /(?:कुठल|कोणत|कोणच|कौन|which)[^.?!]*network|network[^.?!]*(?:कुठल|कोणत|कोणच|कौन|which)|(?:Jio|Vi|Airtel)[^.?!]*(?: की | या | or )[^.?!]*\?/iu],
  ['how many connections they have', /(?:किती|कितने|कितनी|how many)[^.?!]*(?:SIM|connection|number|नंबर)|(?:SIM|connection|number)[^.?!]*(?:किती|कितने|how many)/iu],
  ['whether there is a problem', /(?:त्रास|problem|दिक्कत|परेशानी|issue)[^.?!]*\?/iu],
  ['when to call back', /(?:कधी|कब|किती वाजता|कितने बजे|when|what time)[^.?!]*\?/iu],
  ['the name', /(?:नाव|नाम|name)[^.?!]*\?/iu],
  ['the PIN code', /PIN[^.?!]*\?/iu],
];
const MAX_ASKS = 2;

const NO = /नको|गरज नाही|गरज नाहीये|इंटरेस्ट नाही|interest(?:ed)? नाही|नहीं चाहिए|ज़?रूरत नहीं|not interested|don't need|no need/iu;
const LATER = /नंतर|कामात|busy|बिझी|driving|गाडी|meeting|मीटिंग|उद्या|परवा|बाद में|कल |later|whatsapp|call नको/iu;
const UNCLEAR = /^(?:हं+|हम्म*|हो|हा|हाँ|हां|ते|तो|ती|आ|अ+|ओ|ए|yes|ok|okay|hmm+|uh+|आमच्या ?कडे|तुमच्या ?कडे|मग|आणि|म्हणजे|वो|हमारे पास)$/iu;
const ASKS_FOR_FACT = /(?:कुठल|कोणत|कोणच|कौन|किती|कितने|कितनी|कधी|कब|काय|which|how many|when|what)[^.?!]*\?\s*$/iu;

const word = (list: string) => new RegExp(`(?<![\\p{L}\\p{M}])(?:${list})(?![\\p{L}\\p{M}])`, 'gu');
const HINDI_WORDS = word('है|हैं|हूँ|हमको|हमें|हमारे|मुझे|में|को|कौन|क्या|कितने|चाहिए|बताओ|बताइए|नहीं|करो|करना|आता है|ज़्यादा|ज्यादा|अभी|हिंदी');
const MARATHI_WORDS = word('आहे|आहेत|नाही|मला|आम्ही|आम्हाला|आमच्या|मध्ये|कोण|काय|किती|हवे|हवेत|सांगा|करा|येतं|जास्त|आत्ता|वापरतो|बोला|नको');

/** The language to listen for next: the one that the person speaks, or else the one of the agent. */
export function spokenLanguage(history: Line[], language: AiVoiceAgent['language']): AiVoiceAgent['language'] {
  const other = otherLanguage(history, language);
  return other === 'Hindi' ? 'hi-IN' : other === 'Marathi' ? 'mr-IN' : language;
}

/** Whether the person speaks Hindi to a Marathi agent, or the other way round. Names and numbers say nothing, so earlier lines count. */
function otherLanguage(history: Line[], language: AiVoiceAgent['language']): string | null {
  if (language === 'en-IN') return null;
  for (const line of history.filter((l) => l.role === 'user').reverse()) {
    const hindi = line.content.match(HINDI_WORDS)?.length ?? 0;
    const marathi = line.content.match(MARATHI_WORDS)?.length ?? 0;
    if (hindi === marathi) continue;
    const spoken = hindi > marathi ? 'hi-IN' : 'mr-IN';
    return spoken === language ? null : spoken === 'hi-IN' ? 'Hindi' : 'Marathi';
  }
  return null;
}

/**
 * What the model must take into account for this one answer. It forgets such things when they are only general rules:
 * a "no", an answer that says nothing, and questions that it has asked twice.
 */
export function turnNote(history: Line[], kind: AiVoiceAgent['kind'], language: AiVoiceAgent['language'] = 'en-IN'): string {
  const last = history.at(-1);
  if (last?.role !== 'user') return '';
  const words = last.content.replace(/[.,!?।]+/g, ' ').trim();
  const question = history.filter((l) => l.role === 'assistant').at(-1)?.content ?? '';
  const notes: string[] = [];
  const other = otherLanguage(history, language);
  if (other) notes.push(`The person speaks ${other}. Answer completely in everyday ${other}. Also say the prepared sentences in ${other}.`);
  if (kind === 'sales' && NO.test(words) && !LATER.test(words) && words.split(/\s+/).length <= 10) {
    notes.push('The person says no. Ask nothing more. Accept it kindly, say goodbye and write [END].');
    return notes.join(' ');
  }
  if (UNCLEAR.test(words) && ASKS_FOR_FACT.test(question.trim())) {
    notes.push('This does not answer your question. You do not know the answer. Say that it did not come through clearly.');
  }
  const asked = TOPICS.filter(([, pattern]) => history.filter((l) => l.role === 'assistant' && pattern.test(l.content)).length >= MAX_ASKS);
  if (kind === 'sales' && asked.length > 0) {
    notes.push(`You already asked ${asked.map(([topic]) => topic).join(' and ')} twice. Do not ask that again, go on without it.`);
  }
  return notes.join(' ');
}

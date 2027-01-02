import type { AiVoiceAgent } from './store.ts';

type Voiced = Pick<AiVoiceAgent, 'language' | 'voiceGender'>;

// \b does not work with Devanagari, where vowel signs are not letters.
const START = '(?<![\\p{L}\\p{M}])';
const END = '(?![\\p{L}\\p{M}])';

/** Verbs that an agent uses about itself, without their ending. */
const MARATHI_SAYING = 'बोल|सांग|विचार|ऐक|थांब';
const MARATHI_DOING = `${MARATHI_SAYING}|कर|दे|घे|पाह|बघ|ठेव|म्हण|इच्छि|पाठव|समजाव|कळव|लाव|जोड|शक|राह`;

interface Rule {
  male: RegExp;
  female: RegExp;
  toFemale: string;
  toMale: string;
}
const rule = (before: string, male: string, female: string, after: string): Rule => ({
  male: new RegExp(`(${before})${male}(${after})`, 'gu'),
  female: new RegExp(`(${before})${female}(${after})`, 'gu'),
  toFemale: `$1${female}$2`,
  toMale: `$1${male}$2`,
});

/** Only forms that clearly mean "I". Words about the customer or about things must stay as they are. */
const RULES: Record<AiVoiceAgent['language'], { always: Rule[]; afterI: Rule[] }> = {
  'mr-IN': {
    always: [rule(`${START}(?:${MARATHI_SAYING})`, 'तो', 'ते', `य?${END}`)],
    afterI: [rule(`${START}(?:${MARATHI_DOING})`, 'तो', 'ते', `य?${END}`), rule(`त\\s+हो`, 'तो', 'ते', END), rule(`${START}(?:समज|चुक|विसर|आ|गे|म्हणा)`, 'लो', 'ले', END)],
  },
  'hi-IN': {
    always: [
      rule(`${START}रह`, 'ा', 'ी', `\\s+(?:हूँ|हूं)`),
      rule(`[\\p{L}\\p{M}]त`, 'ा', 'ी', `\\s+(?:हूँ|हूं)`),
      rule(`(?:ूँ|ूं|ऊँ|ऊं)ग`, 'ा', 'ी', END),
    ],
    afterI: [rule(`${START}रह`, 'ा', 'ी', `\\s+थ`), rule(`रही?ा?\\s+थ`, 'ा', 'ी', END), rule(`${START}ग`, 'या', 'ई', END)],
  },
  'en-IN': { always: [], afterI: [] },
};
const SAYS_I: Record<AiVoiceAgent['language'], RegExp> = {
  'mr-IN': new RegExp(`${START}मी${END}`, 'u'),
  'hi-IN': new RegExp(`${START}मैं${END}`, 'u'),
  'en-IN': /$^/,
};

/** "करतो आम्ही" is right for a group, but from a female voice it sounds like a man. "करू आम्ही" fits both. */
const WE_DO: [string, string][] = [
  ['कर', 'करू'], ['बोल', 'बोलू'], ['सांग', 'सांगू'], ['बघ', 'बघू'], ['पाठव', 'पाठवू'], ['कळव', 'कळवू'], ['दे', 'देऊ'], ['घे', 'घेऊ'], ['ठेव', 'ठेवू'], ['लाव', 'लावू'],
];
function neutralWe(sentence: string): string {
  if (!/(?<![\p{L}\p{M}])आम्ही(?![\p{L}\p{M}])/u.test(sentence)) return sentence;
  return WE_DO.reduce((s, [stem, future]) => s.replace(new RegExp(`${START}${stem}तो(?:य)?${END}`, 'gu'), future), sentence);
}

/** Makes the agent speak about itself as the gender of its voice, such as "बोलतेय" for a female voice. */
export function matchVoiceGender(text: string, { language, voiceGender }: Voiced): string {
  const { always, afterI } = RULES[language];
  if (always.length === 0) return text;
  return text
    .split(/(?<=[.!?|।॥\n])/)
    .map((sentence) => {
      const rules = SAYS_I[language].test(sentence) ? [...always, ...afterI] : always;
      return rules.reduce(
        (s, r) => (voiceGender === 'female' ? s.replace(r.male, r.toFemale) : s.replace(r.female, r.toMale)),
        language === 'mr-IN' && voiceGender === 'female' ? neutralWe(sentence) : sentence,
      );
    })
    .join('');
}

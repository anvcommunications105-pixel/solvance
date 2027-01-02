import type { AiVoiceAgent } from './store.ts';

const MARATHI =
  'शून्य एक दोन तीन चार पाच सहा सात आठ नऊ दहा अकरा बारा तेरा चौदा पंधरा सोळा सतरा अठरा एकोणीस वीस एकवीस बावीस तेवीस चोवीस पंचवीस सव्वीस सत्तावीस अठ्ठावीस एकोणतीस तीस एकतीस बत्तीस तेहेतीस चौतीस पस्तीस छत्तीस सदतीस अडतीस एकोणचाळीस चाळीस एक्केचाळीस बेचाळीस त्रेचाळीस चव्वेचाळीस पंचेचाळीस सेहेचाळीस सत्तेचाळीस अठ्ठेचाळीस एकोणपन्नास पन्नास एक्कावन्न बावन्न त्रेपन्न चोपन्न पंचावन्न छप्पन्न सत्तावन्न अठ्ठावन्न एकोणसाठ साठ एकसष्ट बासष्ट त्रेसष्ट चौसष्ट पासष्ट सहासष्ट सदुसष्ट अडुसष्ट एकोणसत्तर सत्तर एक्काहत्तर बाहत्तर त्र्याहत्तर चौऱ्याहत्तर पंच्याहत्तर शहात्तर सत्याहत्तर अठ्ठ्याहत्तर एकोणऐंशी ऐंशी एक्क्याऐंशी ब्याऐंशी त्र्याऐंशी चौऱ्याऐंशी पंच्याऐंशी शहाऐंशी सत्त्याऐंशी अठ्ठ्याऐंशी एकोणनव्वद नव्वद एक्क्याण्णव ब्याण्णव त्र्याण्णव चौऱ्याण्णव पंच्याण्णव शहाण्णव सत्त्याण्णव अठ्ठ्याण्णव नव्व्याण्णव'.split(
    ' ',
  );
const HINDI =
  'शून्य एक दो तीन चार पाँच छह सात आठ नौ दस ग्यारह बारह तेरह चौदह पंद्रह सोलह सत्रह अठारह उन्नीस बीस इक्कीस बाईस तेईस चौबीस पच्चीस छब्बीस सत्ताईस अट्ठाईस उनतीस तीस इकतीस बत्तीस तैंतीस चौंतीस पैंतीस छत्तीस सैंतीस अड़तीस उनतालीस चालीस इकतालीस बयालीस तैंतालीस चौवालीस पैंतालीस छियालीस सैंतालीस अड़तालीस उनचास पचास इक्यावन बावन तिरपन चौवन पचपन छप्पन सत्तावन अट्ठावन उनसठ साठ इकसठ बासठ तिरसठ चौंसठ पैंसठ छियासठ सड़सठ अड़सठ उनहत्तर सत्तर इकहत्तर बहत्तर तिहत्तर चौहत्तर पचहत्तर छिहत्तर सतहत्तर अठहत्तर उन्यासी अस्सी इक्यासी बयासी तिरासी चौरासी पचासी छियासी सत्तासी अट्ठासी नवासी नब्बे इक्यानवे बानवे तिरानवे चौरानवे पचानवे छियानवे सत्तानवे अट्ठानवे निन्यानवे'.split(
    ' ',
  );

const UNITS = {
  'mr-IN': { below100: MARATHI, hundred: (n: number) => (n === 1 ? 'शंभर' : `${MARATHI[n]}शे`), hundredAnd: (n: number) => `${MARATHI[n]}शे`, thousand: 'हजार', lakh: 'लाख' },
  'hi-IN': { below100: HINDI, hundred: (n: number) => `${HINDI[n]} सौ`, hundredAnd: (n: number) => `${HINDI[n]} सौ`, thousand: 'हज़ार', lakh: 'लाख' },
};

/** A whole number from 0 to 99,99,999 in words. */
export function numberInWords(n: number, language: 'mr-IN' | 'hi-IN'): string {
  const { below100, hundred, hundredAnd, thousand, lakh } = UNITS[language];
  const words: string[] = [];
  let rest = n;
  if (rest >= 100_000) words.push(below100[Math.floor(rest / 100_000)], lakh);
  rest %= 100_000;
  if (rest >= 1000) words.push(below100[Math.floor(rest / 1000)], thousand);
  rest %= 1000;
  if (rest >= 100) words.push((rest % 100 === 0 ? hundred : hundredAnd)(Math.floor(rest / 100)));
  rest %= 100;
  if (rest > 0 || words.length === 0) words.push(below100[rest]);
  return words.join(' ');
}

/**
 * Adds the words to numbers, such as "1000 (एक हजार)". Speech recognition writes digits, and the language model
 * sometimes reads "1000" as a hundred. PIN codes and phone numbers are read digit by digit and stay as they are.
 */
export function explainNumbers(text: string, language: AiVoiceAgent['language']): string {
  if (language === 'en-IN') return text;
  return text.replace(/(?<![\d:.,])\d[\d,]*(?![\d:]|[.,]\d)/g, (match) => {
    const digits = match.replace(/,/g, '');
    const trailing = /,+$/.exec(match)?.[0] ?? '';
    if (digits.length > 7 || digits.length === 6 || (digits.length > 1 && digits.startsWith('0'))) return match;
    return `${digits} (${numberInWords(Number(digits), language)})${trailing}`;
  });
}

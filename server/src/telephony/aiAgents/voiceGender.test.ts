// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { matchVoiceGender } from './voiceGender';

const PAIRS: ['mr-IN' | 'hi-IN', string, string][] = [
  ['mr-IN', 'नमस्कार, मी नेहा, Solvance कडून बोलतोय.', 'नमस्कार, मी नेहा, Solvance कडून बोलतेय.'],
  ['mr-IN', 'बरं, सोपं करून सांगतो.', 'बरं, सोपं करून सांगते.'],
  ['mr-IN', 'मी रवी यांच्याशी बोलू शकतो का?', 'मी रवी यांच्याशी बोलू शकते का?'],
  ['mr-IN', 'मी विचारत होतो, कधी जमेल?', 'मी विचारत होते, कधी जमेल?'],
  ['hi-IN', 'मैं प्रिया बोल रहा हूँ.', 'मैं प्रिया बोल रही हूँ.'],
  ['hi-IN', 'जी, आसान करके बताता हूँ.', 'जी, आसान करके बताती हूँ.'],
  ['hi-IN', 'मैं बाद में फोन करूँगा.', 'मैं बाद में फोन करूँगी.'],
  ['hi-IN', 'मैं पूछ रहा था.', 'मैं पूछ रही थी.'],
];

describe('wording for the gender of the voice', () => {
  it.each(PAIRS)('%s: %s', (language, male, female) => {
    for (const text of [male, female]) {
      expect(matchVoiceGender(text, { language, voiceGender: 'female' })).toBe(female);
      expect(matchVoiceGender(text, { language, voiceGender: 'male' })).toBe(male);
    }
  });

  it.each([
    ['mr-IN', 'तुम्हाला call येऊ शकतो. तो पुढच्या आठवड्यात होतो. Company मदत करते.'],
    ['mr-IN', 'तू काय करू शकतोस?'],
    ['hi-IN', 'आप क्या कर सकते हैं? Payment हो सकता है. वह कल आता है.'],
    ['en-IN', 'I am calling from the agency.'],
  ] as const)('%s: leaves other people and things alone: %s', (language, text) => {
    for (const voiceGender of ['female', 'male'] as const) expect(matchVoiceGender(text, { language, voiceGender })).toBe(text);
  });
});

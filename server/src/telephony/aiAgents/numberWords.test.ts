// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { explainNumbers, numberInWords } from './numberWords';

describe('numbers in words', () => {
  it.each([
    [0, 'शून्य', 'शून्य'],
    [18, 'अठरा', 'अठारह'],
    [40, 'चाळीस', 'चालीस'],
    [99, 'नव्व्याण्णव', 'निन्यानवे'],
    [100, 'शंभर', 'एक सौ'],
    [150, 'एकशे पन्नास', 'एक सौ पचास'],
    [500, 'पाचशे', 'पाँच सौ'],
    [1000, 'एक हजार', 'एक हज़ार'],
    [2550, 'दोन हजार पाचशे पन्नास', 'दो हज़ार पाँच सौ पचास'],
    [125_000, 'एक लाख पंचवीस हजार', 'एक लाख पच्चीस हज़ार'],
  ])('%i', (n, marathi, hindi) => {
    expect(numberInWords(n, 'mr-IN')).toBe(marathi);
    expect(numberInWords(n, 'hi-IN')).toBe(hindi);
  });

  it('explains quantities, but not times, PIN codes and phone numbers', () => {
    expect(explainNumbers('1000 आता तुमचं', 'mr-IN')).toBe('1000 (एक हजार) आता तुमचं');
    expect(explainNumbers('1,000 आहेत, 40.', 'mr-IN')).toBe('1000 (एक हजार) आहेत, 40 (चाळीस).');
    for (const same of ['11:00 वाजता', '411001', '9876543210', '2.5 लाख']) expect(explainNumbers(same, 'mr-IN')).toBe(same);
    expect(explainNumbers('1000 lines', 'en-IN')).toBe('1000 lines');
  });
});

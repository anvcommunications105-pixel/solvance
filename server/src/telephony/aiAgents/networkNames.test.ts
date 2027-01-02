// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { networkMeant } from './networkNames';

const ASK = 'बरं सर. आत्ता तुमच्याकडे कुठलं network आहे?';

describe('misheard network names', () => {
  it.each([
    ['बी आहे.', 'Vi'],
    ['बी आहे आहे.', 'Vi'],
    ['V आया है.', 'Vi'],
    ['भी आया है.', 'Vi'],
    ['जी, आय आहे.', 'Vi'],
    ['आम्ही व्ही आय वापरतो', 'Vi'],
    ['18.', 'Airtel'],
    ['80', 'Airtel'],
    ['मी Agar बोललो', 'Airtel'],
    ['येते.', 'Airtel'],
    ['जियो आहे', 'Jio'],
  ])('"%s" means %s', (answer, name) => expect(networkMeant(ASK, answer)).toBe(name));

  it('leaves clear answers and other words alone', () => {
    for (const answer of ['Airtel बोललो.', 'Vi आहे', 'Jio वापरतो आम्ही', 'जी', 'जी हाँ', 'हो', 'बिल जास्त येतं', 'बीएसएनएल', 'आत्ता नको, कामात आहे मी']) {
      expect(networkMeant(ASK, answer)).toBeNull();
    }
  });

  it('only applies after the question which network is used', () => {
    expect(networkMeant('साधारण किती SIM आहेत?', '18.')).toBeNull();
    expect(networkMeant('Airtel चे साधारण किती SIM आहेत, 20 की 30?', '18.')).toBeNull();
    expect(networkMeant('network चा किंवा bill चा काही त्रास आहे का?', 'बी आहे')).toBeNull();
    expect(networkMeant('Jio, Vi की दुसरं काही?', '18.')).toBe('Airtel');
    expect(networkMeant('अभी आपके पास कौन सा network है?', 'वी आई है')).toBe('Vi');
  });
});

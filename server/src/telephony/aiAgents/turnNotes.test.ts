// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { spokenLanguage, turnNote } from './turnNotes';

const talk = (...lines: string[]) => lines.map((content, i) => ({ role: i % 2 ? ('user' as const) : ('assistant' as const), content }));
const ASK = 'आत्ता तुमच्याकडे कुठलं network आहे?';

describe('notes for the next answer', () => {
  it.each(['अच्छा, नाही नाही नको', 'नको सध्या', 'आम्हाला गरज नाही', 'हमें ज़रूरत नहीं है', 'not interested'])('"%s" is a no', (answer) => {
    expect(turnNote(talk(ASK, answer), 'sales')).toContain('says no');
    expect(turnNote(talk(ASK, answer), 'collection')).not.toContain('says no');
  });

  it.each(['आता नको, कामात आहे', 'नको, उद्या करा', 'call नको, WhatsApp करा'])('"%s" is not a no', (answer) => {
    expect(turnNote(talk(ASK, answer), 'sales')).not.toContain('says no');
  });

  it('notices an answer that says nothing', () => {
    for (const answer of ['ते.', 'हं', 'हो', 'आमच्या कडे']) expect(turnNote(talk(ASK, answer), 'sales')).toContain('does not answer');
    expect(turnNote(talk('एक मिनिट आहे का?', 'हो'), 'sales')).toBe('');
    expect(turnNote(talk(ASK, 'Jio आहे'), 'sales')).toBe('');
  });

  it('follows the language of the person', () => {
    const hindi = talk(ASK, 'हमको हिंदी में बताओ', 'एक मिनट बात हो सकती है?', 'Jio');
    expect(turnNote(hindi, 'sales', 'mr-IN')).toContain('speaks Hindi');
    expect(turnNote(hindi, 'sales', 'hi-IN')).toBe('');
    expect(spokenLanguage(hindi, 'mr-IN')).toBe('hi-IN');
    expect(spokenLanguage(talk(ASK, 'Jio'), 'mr-IN')).toBe('mr-IN');
    expect(turnNote(talk(ASK, 'Jio आहे'), 'sales', 'mr-IN')).toBe('');
    expect(turnNote([...hindi, ...talk('कितने?', 'मला मराठीत सांगा')], 'sales', 'mr-IN')).not.toContain('Hindi');
  });

  it('stops a question that was asked twice, also in other words', () => {
    const note = turnNote(talk(ASK, 'ऑफिस कुठे आहे?', 'तुम्ही कोणतं network वापरताय?', 'आम्हाला 15 नंबर हवेत'), 'sales');
    expect(note).toContain('which network they use');
    expect(note).not.toContain('how many');
  });
});

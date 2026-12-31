import type { AiVoiceAgent } from './store.ts';

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export class SarvamError extends Error {}

export interface Voice {
  id: string;
  label: string;
  language: AiVoiceAgent['language'];
  gender: AiVoiceAgent['voiceGender'];
}

const voice = (id: string, label: string, language: Voice['language'], gender: Voice['gender']): Voice => ({ id, label, language, gender });

/** Each voice was checked against the live API. The first of a language and gender is its default. */
export const VOICES: Voice[] = [
  voice('ishita_mr_conversational', 'Ishita, conversation', 'mr-IN', 'female'),
  voice('ritu_mr_insurance', 'Ritu, insurance', 'mr-IN', 'female'),
  voice('neha_mr_narration', 'Neha, narration', 'mr-IN', 'female'),
  voice('nilesh_mr_conversation', 'Nilesh, conversation', 'mr-IN', 'male'),
  voice('soham_mr_narration', 'Soham, narration', 'mr-IN', 'male'),
  voice('ritu_hi_customer', 'Ritu, customer service', 'hi-IN', 'female'),
  voice('priya_hi_recovery', 'Priya, recovery', 'hi-IN', 'female'),
  voice('simran_hi_recovery', 'Simran, recovery', 'hi-IN', 'female'),
  voice('shubh_hi_customer', 'Shubh, customer service', 'hi-IN', 'male'),
  voice('ratan_hi_recovery', 'Ratan, recovery', 'hi-IN', 'male'),
  voice('simran_en_customer', 'Simran, customer service', 'en-IN', 'female'),
  voice('sanchita_en_recovery', 'Sanchita, recovery', 'en-IN', 'female'),
  voice('dev_en_conversational', 'Dev, conversation', 'en-IN', 'male'),
  voice('shubh_en_recovery', 'Shubh, recovery', 'en-IN', 'male'),
];

type VoiceSettings = Pick<AiVoiceAgent, 'language' | 'voiceGender' | 'voice' | 'speechRate'>;

export function resolveVoice(settings: VoiceSettings): Voice {
  const sameLanguage = VOICES.filter((v) => v.language === settings.language);
  return (
    sameLanguage.find((v) => v.id === settings.voice) ??
    sameLanguage.find((v) => v.gender === settings.voiceGender) ??
    sameLanguage[0]
  );
}

const LANGUAGE_NAMES = { 'mr-IN': 'Marathi', 'hi-IN': 'Hindi', 'en-IN': 'Indian English' };

/** Ends of spoken sentences, including the Devanagari danda. */
const SENTENCE_END = /[.!?|।॥]+["')\]]*\s+|\n+/;
const MIN_SENTENCE_CHARS = 12;

export function isSarvamConfigured(): boolean {
  return Boolean(process.env.SARVAM_API_KEY?.trim());
}

async function call(path: string, body: FormData | object, signal: AbortSignal): Promise<Response> {
  const isForm = body instanceof FormData;
  const res = await fetch(`https://api.sarvam.ai${path}`, {
    method: 'POST',
    headers: {
      'api-subscription-key': process.env.SARVAM_API_KEY?.trim() || '',
      ...(isForm ? {} : { 'Content-Type': 'application/json' }),
    },
    body: isForm ? body : JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
  });
  if (res.ok) return res;
  console.error(`[Sarvam] ${path} failed: ${res.status} ${(await res.text().catch(() => '')).slice(0, 300)}`);
  if (res.status === 401 || res.status === 403) throw new SarvamError('Sarvam rejected the API key. Check SARVAM_API_KEY in Render.');
  if (res.status === 402) throw new SarvamError('The Sarvam credit is used up. Add credit in the Sarvam dashboard.');
  if (res.status === 429) throw new SarvamError('Sarvam is busy. Wait a moment and try again.');
  throw new SarvamError(`Sarvam returned an error (${res.status}). Try again.`);
}

export async function transcribe(
  audio: Buffer,
  language: string,
  signal: AbortSignal,
  format: 'wav' | 'mpeg' = 'wav',
): Promise<string> {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(audio)], { type: `audio/${format}` }), format === 'wav' ? 'speech.wav' : 'speech.mp3');
  form.append('model', 'saaras:v4');
  form.append('mode', 'codemix');
  form.append('language_code', language);
  const data = (await (await call('/speech-to-text', form, signal)).json()) as { transcript?: string };
  return data.transcript?.trim() || '';
}

/** Returns base64 MP3. */
export async function speak(text: string, agent: VoiceSettings, signal: AbortSignal): Promise<string> {
  const res = await call(
    '/text-to-speech',
    {
      text,
      language_code: agent.language,
      speaker: resolveVoice(agent).id,
      model: 'bulbul:v4-flash',
      pace: agent.speechRate,
      enable_preprocessing: true,
      output_audio_codec: 'mp3',
    },
    signal,
  );
  const audio = ((await res.json()) as { audios?: string[] }).audios?.[0];
  if (!audio) throw new SarvamError('Sarvam returned no speech. Try again.');
  return audio;
}

export function buildSystemPrompt(agent: AiVoiceAgent): string {
  const sections: [string, string][] = [
    ['Objective', agent.objective],
    ['Instructions', agent.instructions],
    ['Knowledge base', agent.knowledgeBase],
    ['Conversation rules', agent.rules],
    ['When to offer a person', agent.transferRules],
    ['Follow-up rules', agent.followUpRules],
    ['Closing message', agent.closing],
  ];
  return [
    `You are ${agent.name}, an automated voice assistant in a live spoken conversation.`,
    `Speak ${LANGUAGE_NAMES[agent.language]} in its native script unless the person clearly prefers another language.`,
    'Reply in one or two short spoken sentences. Never use markdown, lists, emoji or symbols.',
    'You are not a human. Say so if asked.',
    'You have no access to customer records. Never invent names, amounts, dates or account details.',
    'You cannot book callbacks, take payments or change anything. Do not promise to. A person from the team can.',
    'If someone is busy or says no, accept it, thank them and end politely. Do not press them to pay.',
    'Never threaten, shame or mislead anyone. If someone asks not to be contacted, accept it and end politely.',
    `You have already opened with: "${agent.greeting}"`,
    ...sections.filter(([, text]) => text).map(([title, text]) => `${title}:\n${text}`),
  ].join('\n\n');
}

/** The model expects turns to alternate and to start with the user. Interruptions break that. */
export function normaliseHistory(history: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (const m of history) {
    const last = out[out.length - 1];
    if (last?.role === m.role) last.content += ` ${m.content}`;
    else if (last || m.role === 'user') out.push({ ...m });
  }
  return out;
}

/** Streams the reply and yields it sentence by sentence, so speech can start early. */
export async function* replySentences(
  agent: AiVoiceAgent,
  history: ChatMessage[],
  signal: AbortSignal,
): AsyncGenerator<string> {
  const res = await call(
    '/v2/chat/completions',
    {
      model: 'sarvam-105b-conversations',
      messages: [{ role: 'system', content: buildSystemPrompt(agent) }, ...normaliseHistory(history)],
      max_tokens: 400,
      stream: true,
    },
    signal,
  );
  if (!res.body) throw new SarvamError('Sarvam returned no reply. Try again.');

  const decoder = new TextDecoder();
  let lines = '';
  let text = '';
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    lines += decoder.decode(chunk, { stream: true });
    let newline: number;
    while ((newline = lines.indexOf('\n')) >= 0) {
      const line = lines.slice(0, newline).trim();
      lines = lines.slice(newline + 1);
      if (!line.startsWith('data:') || line.endsWith('[DONE]')) continue;
      const data = JSON.parse(line.slice(5)) as { choices?: { delta?: { content?: string | null } }[] };
      text += data.choices?.[0]?.delta?.content || '';
      const end = SENTENCE_END.exec(text);
      if (end && end.index >= MIN_SENTENCE_CHARS) {
        const cut = end.index + end[0].length;
        yield text.slice(0, cut).trim();
        text = text.slice(cut);
      }
    }
  }
  if (text.trim()) yield text.trim();
}

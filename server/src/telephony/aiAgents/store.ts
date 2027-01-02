export interface AiVoiceAgent {
  id: string;
  agencyId: string;
  name: string;
  /** Left out means collection. Each kind has its own limits on what the agent may say and ask. */
  kind?: 'collection' | 'sales';
  language: 'mr-IN' | 'hi-IN' | 'en-IN';
  voiceGender: 'female' | 'male';
  /** A Sarvam voice id. Empty or missing means the default for the language and gender. */
  voice?: string;
  speechRate: number;
  objective: string;
  instructions: string;
  greeting: string;
  closing: string;
  knowledgeBase: string;
  rules: string;
  transferRules: string;
  followUpRules: string;
  outcomes: string[];
  maxDurationMin: number;
  /** Only a published agent can make calls. An inactive one was published before. */
  status: 'draft' | 'published' | 'inactive';
  updatedAt: string;
  updatedBy: string;
}

/** An AI phone call. Transcripts stay here: telephony call records are broadcast to every signed-in browser. */
export interface AiCallRecord {
  id: string;
  agencyId: string;
  agentId: string;
  agentName: string;
  callUuid: string;
  /** Left out for Vobiz. */
  line?: 'gsm';
  maskedTo: string;
  startedBy: string;
  startedAt: string;
  answeredAt?: string;
  endedAt?: string;
  status: 'dialing' | 'talking' | 'ended';
  endReason?: string;
  transcript: { role: 'user' | 'assistant'; content: string; at: string }[];
  summary?: string;
  outcome?: string | null;
}

export const aiAgentStore = { agents: [] as AiVoiceAgent[], calls: [] as AiCallRecord[] };

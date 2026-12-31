export interface AiVoiceAgent {
  id: string;
  agencyId: string;
  name: string;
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
  status: 'draft' | 'published';
  updatedAt: string;
  updatedBy: string;
}

export const aiAgentStore = { agents: [] as AiVoiceAgent[] };

export interface AiVoiceAgent {
  id: string;
  agencyId: string;
  name: string;
  language: 'mr-IN' | 'hi-IN' | 'en-IN';
  voiceGender: 'female' | 'male';
  /** Name of a voice installed on the admin's computer when it was chosen, or empty. */
  voiceName: string;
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
  engine: 'local' | 'cloud';
  status: 'draft' | 'published';
  updatedAt: string;
  updatedBy: string;
}

export const aiAgentStore = { agents: [] as AiVoiceAgent[] };

export type AiEngine = 'builtin' | 'dograh';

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
  /** Who runs the phone conversation. Agents saved before Dograh was added have no value, which means built-in. */
  engine?: AiEngine;
  /** The published Dograh agent that makes the calls. */
  dograhWorkflowUuid?: string;
  status: 'draft' | 'published';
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
  engine?: AiEngine;
  dograhRunId?: number;
  dograh?: DograhCallState;
}

/** What the server needs to handle the result of a Dograh call. Never sent to the browser. */
export interface DograhCallState {
  to: string;
  accountId?: string;
  startedById: string;
  /** False while the start request is still waiting for its answer. */
  startAnswered: boolean;
  /** After this the result counts as unknown, so that the next call is not blocked. */
  deadline: string;
  resultAt?: string;
  identityTries: number;
  identityVerified?: boolean;
}

/** The call as the browser may see it. */
export function toClientAiCall({ dograh: _private, ...call }: AiCallRecord): Omit<AiCallRecord, 'dograh'> {
  return call;
}

export const MAX_STORED_CALLS = 500;

export const aiAgentStore = { agents: [] as AiVoiceAgent[], calls: [] as AiCallRecord[] };

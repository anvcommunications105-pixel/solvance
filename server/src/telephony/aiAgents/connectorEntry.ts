/** What the connector on the office computer runs itself. `npm run build:connector` turns it into connector/ai-agent.mjs. */
export { AiPhoneCall } from './phoneCall.ts';
export { GROQ_MODEL, isGroqConfigured } from './groq.ts';
export { isSarvamConfigured } from './sarvam.ts';

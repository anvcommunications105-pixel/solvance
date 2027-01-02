import { describe, expect, it } from 'vitest';
import { VOICES } from '../../../server/src/telephony/aiAgents/sarvam';
import { matchVoiceGender } from '../../../server/src/telephony/aiAgents/voiceGender';
import { READY_AGENTS, readyAgentConfig } from './agentTemplates';

describe('ready-made AI agents', () => {
  it.each(READY_AGENTS)('$name uses a real voice and says that it is automated', (agent) => {
    const config = readyAgentConfig(agent, 'Test Agency');
    expect(VOICES).toContainEqual(expect.objectContaining({ id: config.voice, language: config.language, gender: config.voiceGender }));
    expect(config.greeting).toContain('Test Agency');
    expect(config.greeting).toContain('automated assistant');
    expect(matchVoiceGender(config.greeting, config)).toBe(config.greeting);
    // The reason for the call is only said after the person has confirmed who they are.
    expect(config.greeting).not.toMatch(/payment|loan|debt/i);
    expect(config.objective.length).toBeLessThanOrEqual(500);
  });

  it('has a different name for each agent', () => {
    expect(new Set(READY_AGENTS.map((a) => a.name)).size).toBe(READY_AGENTS.length);
  });
});

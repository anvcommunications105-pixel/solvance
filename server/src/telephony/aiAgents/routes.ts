import crypto from 'crypto';
import { Router } from 'express';
import { z } from 'zod';
import { USB_IVR_CAPABILITIES } from '../../../../shared/usb-ivr/protocol.ts';
import { mockDb } from '../../data/mockDb.ts';
import { authenticate, AuthedRequest, requireActiveSubscription } from '../../middleware/auth.ts';
import { resolveCanonicalRole } from '../../services/rbacPolicy.ts';
import type { User } from '../../types.ts';
import { recordAuditLog } from '../../utils/dataVisibility.ts';
import { AiVoiceAgent, aiAgentStore } from './store.ts';

const text = (max: number) => z.string().trim().max(max).default('');

const agentSchema = z.object({
  name: z.string().trim().min(2).max(80),
  language: z.enum(['mr-IN', 'hi-IN', 'en-IN']),
  voiceGender: z.enum(['female', 'male']),
  voiceName: text(120),
  speechRate: z.number().min(0.5).max(2).default(1),
  objective: text(500),
  instructions: text(8000),
  greeting: z.string().trim().min(1).max(1000),
  closing: text(1000),
  knowledgeBase: text(20000),
  rules: text(4000),
  transferRules: text(2000),
  followUpRules: text(2000),
  outcomes: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  maxDurationMin: z.number().int().min(1).max(30).default(5),
  engine: z.enum(['local', 'cloud']).default('local'),
});

/**
 * Live calls need audio in both directions. No provider in Solvance offers that to an AI engine yet,
 * so agents can be prepared here but not published.
 */
const PUBLISH_BLOCKER = `AI agents cannot take live calls yet. ${USB_IVR_CAPABILITIES.aiVoiceAgent.reason}`;

export function createAiAgentsRouter(): Router {
  const router = Router();
  router.use(authenticate, requireActiveSubscription, (req: AuthedRequest, res, next) => {
    const user = mockDb.users.find((u) => u.id === req.user?.sub);
    if (!user || resolveCanonicalRole(user.role) === 'EMPLOYEE') {
      res.status(403).json({ error: 'Only admins can manage AI voice agents' });
      return;
    }
    res.locals.user = user;
    next();
  });

  const canAccess = (user: User, agent: AiVoiceAgent) =>
    user.role === 'Super Admin' || user.agencyId === agent.agencyId;

  const audit = (user: User, action: string, agent: AiVoiceAgent) =>
    recordAuditLog({
      userId: user.id,
      userName: user.name,
      action,
      entity: 'ai_voice_agent',
      entityId: agent.id,
      detailsJson: { agencyId: agent.agencyId, name: agent.name },
    });

  router.get('/', (_req, res) => {
    const user = res.locals.user as User;
    res.json({
      agents: aiAgentStore.agents.filter((a) => canAccess(user, a)),
      agencies: mockDb.agencies
        .filter((a) => !a.deletedAt && (user.role === 'Super Admin' || a.id === user.agencyId))
        .map((a) => ({ id: a.id, name: a.agencyName })),
      publishBlocker: PUBLISH_BLOCKER,
    });
  });

  router.post('/', (req, res) => {
    const user = res.locals.user as User;
    const parsed = agentSchema.safeParse(req.body);
    const agencyId = user.role === 'Super Admin' ? String(req.body?.agencyId || '') : user.agencyId;
    if (!parsed.success) return void res.status(400).json({ error: 'A name and a greeting are required' });
    if (!agencyId || !mockDb.agencies.some((a) => a.id === agencyId && !a.deletedAt)) {
      return void res.status(400).json({ error: 'Choose the agency for this agent' });
    }
    const agent: AiVoiceAgent = {
      id: `aia-${crypto.randomUUID()}`,
      agencyId,
      ...parsed.data,
      status: 'draft',
      updatedAt: new Date().toISOString(),
      updatedBy: user.name,
    };
    aiAgentStore.agents.push(agent);
    audit(user, 'AI_AGENT_CREATED', agent);
    res.status(201).json({ agent });
  });

  router.put('/:id', (req, res) => {
    const user = res.locals.user as User;
    const agent = aiAgentStore.agents.find((a) => a.id === req.params.id && canAccess(user, a));
    if (!agent) return void res.status(404).json({ error: 'AI agent not found' });
    const parsed = agentSchema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: 'A name and a greeting are required' });
    Object.assign(agent, parsed.data, { updatedAt: new Date().toISOString(), updatedBy: user.name });
    audit(user, 'AI_AGENT_UPDATED', agent);
    res.json({ agent });
  });

  router.delete('/:id', (req, res) => {
    const user = res.locals.user as User;
    const index = aiAgentStore.agents.findIndex((a) => a.id === req.params.id && canAccess(user, a));
    if (index < 0) return void res.status(404).json({ error: 'AI agent not found' });
    audit(user, 'AI_AGENT_DELETED', aiAgentStore.agents[index]);
    aiAgentStore.agents.splice(index, 1);
    res.json({ ok: true });
  });

  router.post('/:id/publish', (_req, res) => {
    res.status(409).json({ error: PUBLISH_BLOCKER, code: 'LIVE_AUDIO_UNAVAILABLE' });
  });

  return router;
}

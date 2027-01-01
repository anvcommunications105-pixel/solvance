import crypto from 'crypto';
import { RequestHandler, Router } from 'express';
import { z } from 'zod';
import { USB_IVR_CAPABILITIES } from '../../../../shared/usb-ivr/protocol.ts';
import { mockDb } from '../../data/mockDb.ts';
import { authenticate, AuthedRequest, requireActiveSubscription } from '../../middleware/auth.ts';
import { resolveCanonicalRole } from '../../services/rbacPolicy.ts';
import type { User } from '../../types.ts';
import { recordAuditLog } from '../../utils/dataVisibility.ts';
import { requireVobizSelected } from '../usbIvr/routes.ts';
import { AiCallError, AiCalls } from './calls.ts';
import { ChatMessage, isSarvamConfigured, replySentences, SarvamError, speak, transcribe, VOICES } from './sarvam.ts';
import { checkDograh, isDograhEnabled } from './dograh.ts';
import { expireDograhCalls } from './dograhCalls.ts';
import { AiVoiceAgent, aiAgentStore, toClientAiCall } from './store.ts';

const text = (max: number) => z.string().trim().max(max).default('');

const agentSchema = z.object({
  name: z.string().trim().min(2).max(80),
  language: z.enum(['mr-IN', 'hi-IN', 'en-IN']),
  voiceGender: z.enum(['female', 'male']),
  voice: z
    .string()
    .refine((id) => !id || VOICES.some((v) => v.id === id))
    .default(''),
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
  /** Left out by pages loaded before Dograh was added. The saved choice then stays. */
  engine: z.enum(['builtin', 'dograh']).optional(),
  dograhWorkflowUuid: z.union([z.string().trim().uuid(), z.literal('')]).optional(),
});

/** 30 seconds of 16 kHz mono WAV, as base64. */
const MAX_AUDIO_BASE64 = 1_300_000;

const previewSchema = agentSchema
  .pick({ language: true, voiceGender: true, voice: true, speechRate: true })
  .extend({ text: z.string().trim().min(1).max(300) });

const talkSchema = z.object({
  /** Left out to hear the greeting. */
  audio: z.string().max(MAX_AUDIO_BASE64).optional(),
  history: z
    .array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().min(1).max(4000) }))
    .max(200)
    .default([]),
});

const callSchema = z.object({
  phone: z.string().trim().min(8).max(20),
  /** Automated calls need the agreement of the person who is called. */
  consentConfirmed: z.literal(true),
});

/** SIM calls need audio in both directions, which the USB IVR does not provide. Vobiz calls are placed one at a time. */
const PUBLISH_BLOCKER = `AI agents cannot make or take calls on the SIM device yet. ${USB_IVR_CAPABILITIES.aiVoiceAgent.reason}`;

export function createAiAgentsRouter(calls: AiCalls): Router {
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

  /** All agencies share one Dograh account, so an agency may not use the Dograh agent of another one. */
  const engineProblem = (agent: Pick<AiVoiceAgent, 'agencyId' | 'engine' | 'dograhWorkflowUuid'>): string | null => {
    if (agent.engine === 'dograh' && !agent.dograhWorkflowUuid) return 'Enter the workflow UUID of the Dograh agent';
    const uuid = agent.dograhWorkflowUuid?.toLowerCase();
    const taken = uuid && aiAgentStore.agents.some((a) => a.agencyId !== agent.agencyId && a.dograhWorkflowUuid?.toLowerCase() === uuid);
    return taken ? 'This Dograh workflow UUID cannot be used for this agency' : null;
  };
  const invalidAgent = (error: z.ZodError) =>
    error.issues.some((i) => i.path[0] === 'dograhWorkflowUuid')
      ? 'The Dograh workflow UUID is not valid'
      : 'A name and a greeting are required';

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
      voiceReady: isSarvamConfigured(),
      voices: VOICES,
      callerId: calls.callerIdFor(user),
      dograhEnabled: isDograhEnabled(),
    });
  });

  router.get('/dograh-status', async (_req, res) => {
    res.json(await checkDograh());
  });

  router.post('/', (req, res) => {
    const user = res.locals.user as User;
    const parsed = agentSchema.safeParse(req.body);
    const agencyId = user.role === 'Super Admin' ? String(req.body?.agencyId || '') : user.agencyId;
    if (!parsed.success) return void res.status(400).json({ error: invalidAgent(parsed.error) });
    if (!agencyId || !mockDb.agencies.some((a) => a.id === agencyId && !a.deletedAt)) {
      return void res.status(400).json({ error: 'Choose the agency for this agent' });
    }
    const agent: AiVoiceAgent = {
      id: `aia-${crypto.randomUUID()}`,
      agencyId,
      engine: 'builtin',
      ...parsed.data,
      status: 'draft',
      updatedAt: new Date().toISOString(),
      updatedBy: user.name,
    };
    const problem = engineProblem(agent);
    if (problem) return void res.status(400).json({ error: problem });
    aiAgentStore.agents.push(agent);
    audit(user, 'AI_AGENT_CREATED', agent);
    res.status(201).json({ agent });
  });

  router.put('/:id', (req, res) => {
    const user = res.locals.user as User;
    const agent = aiAgentStore.agents.find((a) => a.id === req.params.id && canAccess(user, a));
    if (!agent) return void res.status(404).json({ error: 'AI agent not found' });
    const parsed = agentSchema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: invalidAgent(parsed.error) });
    const problem = engineProblem({ ...agent, ...parsed.data });
    if (problem) return void res.status(400).json({ error: problem });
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

  const requireSarvam: RequestHandler = (_req, res, next) => {
    res.locals.skipSave = true;
    if (isSarvamConfigured()) return next();
    res.status(503).json({ error: 'Add SARVAM_API_KEY in Render to use the AI voice.', code: 'SARVAM_NOT_CONFIGURED' });
  };

  const describeError = (err: unknown): string => {
    if (err instanceof SarvamError) return err.message;
    console.error('[AI agent] Sarvam request failed:', err);
    return 'Sarvam could not be reached. Try again.';
  };

  router.post('/preview', requireSarvam, async (req, res) => {
    const parsed = previewSchema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: 'Choose a voice and a text of up to 300 characters' });
    try {
      res.json({ audio: await speak(parsed.data.text, parsed.data, AbortSignal.timeout(30_000)) });
    } catch (err) {
      res.status(502).json({ error: describeError(err) });
    }
  });

  /** Tries each part for real, in Marathi: speaks a sentence, listens to that audio, then answers it. */
  router.post('/check', requireSarvam, async (_req, res) => {
    const signal = AbortSignal.timeout(45_000);
    const agent = {
      name: 'Solvance', language: 'mr-IN', voiceGender: 'female', speechRate: 1, greeting: 'नमस्कार', objective: '',
      instructions: '', closing: '', knowledgeBase: '', rules: '', transferRules: '', followUpRules: '',
    } as unknown as AiVoiceAgent;
    const sentence = 'नमस्कार, तुम्ही कोण आहात?';
    const steps: { name: string; ok: boolean; ms: number; detail: string }[] = [];
    const run = async (name: string, work: () => Promise<string>) => {
      const startedAt = Date.now();
      try {
        const detail = await work();
        steps.push({ name, ok: Boolean(detail), ms: Date.now() - startedAt, detail: detail || 'No answer came back.' });
      } catch (err) {
        steps.push({ name, ok: false, ms: Date.now() - startedAt, detail: describeError(err) });
      }
    };
    let audio = '';
    await run('Marathi voice', async () => {
      audio = await speak(sentence, agent, signal);
      return `Said: ${sentence}`;
    });
    await run('Speech recognition', async () => {
      if (!audio) return '';
      const heard = await transcribe(Buffer.from(audio, 'base64'), 'mr-IN', signal, 'mpeg');
      return heard && `Heard: ${heard}`;
    });
    await run('Conversation', async () => {
      const reply: string[] = [];
      for await (const part of replySentences(agent, [{ role: 'user', content: sentence }], signal)) reply.push(part);
      return reply.length ? `Answered: ${reply.join(' ')}` : '';
    });
    res.json({ steps });
  });

  /**
   * One turn of a spoken conversation. Streams one JSON object per line:
   * {type:'heard',text}, then {type:'reply',text,audio} per sentence, then {type:'done'}.
   * Audio and transcripts are not stored.
   */
  router.post('/:id/talk', async (req, res) => {
    const user = res.locals.user as User;
    res.locals.skipSave = true;
    const agent = aiAgentStore.agents.find((a) => a.id === req.params.id && canAccess(user, a));
    if (!agent) return void res.status(404).json({ error: 'AI agent not found' });
    const parsed = talkSchema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: 'The recording is too long or not valid' });
    if (!isSarvamConfigured()) {
      return void res.status(503).json({ error: 'Add SARVAM_API_KEY in Render to talk to the agent.', code: 'SARVAM_NOT_CONFIGURED' });
    }

    const abort = new AbortController();
    res.on('close', () => abort.abort());
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Accel-Buffering', 'no');
    const send = (event: object) => {
      if (!abort.signal.aborted) res.write(`${JSON.stringify(event)}\n`);
    };
    const sendReply = async (text: string, audio: Promise<string>) =>
      send({ type: 'reply', text, audio: await audio });

    try {
      if (!parsed.data.audio) {
        await sendReply(agent.greeting, speak(agent.greeting, agent, abort.signal));
      } else {
        const heard = await transcribe(Buffer.from(parsed.data.audio, 'base64'), agent.language, abort.signal);
        send({ type: 'heard', text: heard });
        if (heard) {
          const history: ChatMessage[] = [...parsed.data.history, { role: 'user', content: heard }];
          // Speech for the next sentence is prepared while the previous one is still being sent.
          let sending = Promise.resolve();
          for await (const sentence of replySentences(agent, history, abort.signal)) {
            const audio = speak(sentence, agent, abort.signal);
            sending = sending.then(() => sendReply(sentence, audio));
            // Handled by the await below; this only stops Node from reporting it early.
            audio.catch(() => undefined);
            sending.catch(() => undefined);
          }
          await sending;
        }
      }
      send({ type: 'done' });
    } catch (err) {
      if (!abort.signal.aborted && !(err instanceof SarvamError)) console.error('[AI agent] talk failed:', err);
      send({
        type: 'error',
        error: err instanceof SarvamError ? err.message : 'Sarvam could not be reached. Try again.',
      });
    }
    res.end();
  });

  /** Places a real, paid phone call. */
  router.post('/:id/call', requireVobizSelected, async (req, res) => {
    const user = res.locals.user as User;
    const agent = aiAgentStore.agents.find((a) => a.id === req.params.id && canAccess(user, a));
    if (!agent) return void res.status(404).json({ error: 'AI agent not found' });
    const parsed = callSchema.safeParse(req.body);
    if (!parsed.success) {
      return void res.status(400).json({ error: 'Enter a phone number and confirm that the person agreed to an automated call' });
    }
    if (agent.engine !== 'dograh' && !isSarvamConfigured()) {
      return void res.status(503).json({ error: 'Add SARVAM_API_KEY in Render to use the AI voice.', code: 'SARVAM_NOT_CONFIGURED' });
    }
    try {
      res.status(201).json({ call: toClientAiCall(await calls.start(agent, user, parsed.data.phone)) });
    } catch (err) {
      if (err instanceof AiCallError) return void res.status(err.status).json({ error: err.message, code: err.code });
      console.error('[AI call] could not start:', err);
      res.status(500).json({ error: 'The call could not be started. Try again.' });
    }
  });

  router.get('/calls', (_req, res) => {
    const user = res.locals.user as User;
    expireDograhCalls();
    const own = aiAgentStore.calls.filter((c) => user.role === 'Super Admin' || c.agencyId === user.agencyId);
    res.json({ calls: own.slice(0, 50).map(toClientAiCall) });
  });

  const findCall = (user: User, id: string) =>
    aiAgentStore.calls.find((c) => c.id === id && (user.role === 'Super Admin' || c.agencyId === user.agencyId));

  router.get('/calls/:callId', (req, res) => {
    expireDograhCalls();
    const call = findCall(res.locals.user as User, req.params.callId);
    if (!call) return void res.status(404).json({ error: 'AI call not found' });
    res.json({ call: toClientAiCall(call) });
  });

  router.post('/calls/:callId/end', async (req, res) => {
    const call = findCall(res.locals.user as User, req.params.callId);
    if (!call) return void res.status(404).json({ error: 'AI call not found' });
    if (call.engine === 'dograh') {
      return void res.status(409).json({ error: 'Dograh has no way to end a call from Solvance.', code: 'DOGRAH_END_UNSUPPORTED' });
    }
    await calls.end(call.id);
    res.json({ call: toClientAiCall(call) });
  });

  router.post('/:id/publish', (_req, res) => {
    res.status(409).json({ error: PUBLISH_BLOCKER, code: 'LIVE_AUDIO_UNAVAILABLE' });
  });

  return router;
}

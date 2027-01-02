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
import { ChatMessage, isSarvamConfigured, keytermsFor, replySentences, resolveVoice, SarvamError, speak, speakerOf, transcribe, VOICES } from './sarvam.ts';
import { isGroqConfigured, startGroqReply } from './groq.ts';
import { openingLines } from './phoneCall.ts';
import { AiVoiceAgent, aiAgentStore } from './store.ts';


const text = (max: number) => z.string().trim().max(max).default('');

const agentSchema = z.object({
  name: z.string().trim().min(2).max(80),
  kind: z.enum(['collection', 'sales']).default('collection'),
  language: z.enum(['mr-IN', 'hi-IN', 'en-IN']),
  voiceGender: z.enum(['female', 'male']),
  voice: z
    .string()
    .default('')
    .transform(speakerOf)
    .refine((id) => !id || VOICES.some((v) => v.id === id)),
  speechRate: z.number().min(0.5).max(2).default(1),
  objective: text(3000),
  instructions: text(20000),
  greeting: z.string().trim().min(1).max(5000),
  closing: text(2000),
  knowledgeBase: text(30000),
  rules: text(10000),
  transferRules: text(5000),
  followUpRules: text(5000),
  outcomes: z.array(z.string().trim().min(1).max(80)).max(30).default([]),
  maxDurationMin: z.number().int().min(1).max(30).default(5),
});

/** The names that the form uses. */
const FIELD_LABELS: Record<string, string> = {
  name: 'Agent name',
  kind: 'Type of call',
  language: 'Language',
  voiceGender: 'Voice',
  voice: 'Voice',
  speechRate: 'Speech rate',
  objective: 'Conversation objective',
  instructions: 'Instructions',
  greeting: 'Greeting',
  closing: 'Closing message',
  knowledgeBase: 'Knowledge base',
  rules: 'Conversation rules',
  transferRules: 'When to transfer to a person',
  followUpRules: 'Follow-up rules',
  outcomes: 'Call outcomes',
  maxDurationMin: 'Maximum call minutes',
};

/** Says which field is wrong and what to change. */
function explainProblem({ issues: [issue] }: z.ZodError): string {
  const key = String(issue.path[0] ?? '');
  const label = FIELD_LABELS[key] ?? 'The form';
  if (issue.code === 'too_big') {
    if (issue.type === 'number') return `${label}: the highest value is ${issue.maximum}.`;
    if (issue.type === 'array') return `${label}: at most ${issue.maximum} are possible.`;
    return `${label} is too long. At most ${Number(issue.maximum).toLocaleString('en-IN')} characters are possible${key === 'outcomes' ? ' for each one' : ''}.`;
  }
  if (issue.code === 'too_small') {
    if (issue.type === 'number') return `${label}: the lowest value is ${issue.minimum}.`;
    return Number(issue.minimum) > 1 ? `${label} needs at least ${issue.minimum} characters.` : `${label} is empty. Please fill it in.`;
  }
  return `${label} is missing or not valid.`;
}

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
  line: z.enum(['vobiz', 'gsm']).default('vobiz'),
});

/** SIM calls need audio in both directions, which the USB IVR does not provide. */
const SIM_NOTICE = `AI agents cannot make or take calls on the SIM device yet. ${USB_IVR_CAPABILITIES.aiVoiceAgent.reason}`;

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
      agents: aiAgentStore.agents.filter((a) => canAccess(user, a)).map((a) => ({ ...a, voice: resolveVoice(a).id })),
      agencies: mockDb.agencies
        .filter((a) => !a.deletedAt && (user.role === 'Super Admin' || a.id === user.agencyId))
        .map((a) => ({ id: a.id, name: a.agencyName })),
      simNotice: SIM_NOTICE,
      voiceReady: isSarvamConfigured(),
      voices: VOICES,
      callerId: calls.callerIdFor(user),
    });
  });

  /** Published agents of agencies that are in use. */
  const isCallable = (agent: AiVoiceAgent) =>
    agent.status === 'published' &&
    mockDb.agencies.some((a) => a.id === agent.agencyId && !a.deletedAt && a.status !== 'suspended');

  /** What the dialers need. Everything else about the agent is loaded from its id when the call starts. */
  router.get('/callable', (_req, res) => {
    const user = res.locals.user as User;
    res.json({
      agents: aiAgentStore.agents
        .filter((a) => canAccess(user, a) && isCallable(a))
        .map((a) => ({ id: a.id, name: a.name }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      voiceReady: isSarvamConfigured(),
      callerId: calls.callerIdFor(user),
      gsm: calls.gsmState(user),
    });
  });

  router.post('/', (req, res) => {
    const user = res.locals.user as User;
    const parsed = agentSchema.safeParse(req.body);
    const agencyId = user.role === 'Super Admin' ? String(req.body?.agencyId || '') : user.agencyId;
    if (!parsed.success) return void res.status(400).json({ error: explainProblem(parsed.error) });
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
    if (!parsed.success) return void res.status(400).json({ error: explainProblem(parsed.error) });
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
    await run(isGroqConfigured() ? 'Groq answers' : 'Conversation', async () => {
      if (isGroqConfigured() && !(await startGroqReply([{ role: 'user', content: 'Say yes.' }], signal))) {
        throw new SarvamError('Groq did not answer, so Sarvam answers instead. Check GROQ_API_KEY in Render.');
      }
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
        for (const line of openingLines(agent)) await sendReply(line, speak(line, agent, abort.signal));
      } else {
        const heard = await transcribe(Buffer.from(parsed.data.audio, 'base64'), agent.language, abort.signal, 'wav', keytermsFor(agent));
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
    if (!isCallable(agent)) {
      return void res.status(409).json({ error: 'This AI agent is not active. Publish it or select another one.', code: 'AGENT_NOT_ACTIVE' });
    }
    const parsed = callSchema.safeParse(req.body);
    if (!parsed.success) {
      return void res.status(400).json({ error: 'Enter a phone number and confirm that the person agreed to an automated call' });
    }
    if (!isSarvamConfigured()) {
      return void res.status(503).json({ error: 'Add SARVAM_API_KEY in Render to use the AI voice.', code: 'SARVAM_NOT_CONFIGURED' });
    }
    try {
      res.status(201).json({ call: await calls.start(agent, user, parsed.data.phone, parsed.data.line) });
    } catch (err) {
      if (err instanceof AiCallError) return void res.status(err.status).json({ error: err.message, code: err.code });
      console.error('[AI call] could not start:', err);
      res.status(500).json({ error: 'The call could not be started. Try again.' });
    }
  });

  router.get('/calls', (_req, res) => {
    const user = res.locals.user as User;
    const own = aiAgentStore.calls.filter((c) => user.role === 'Super Admin' || c.agencyId === user.agencyId);
    res.json({ calls: own.slice(0, 50) });
  });

  const findCall = (user: User, id: string) =>
    aiAgentStore.calls.find((c) => c.id === id && (user.role === 'Super Admin' || c.agencyId === user.agencyId));

  router.get('/calls/:callId', (req, res) => {
    const call = findCall(res.locals.user as User, req.params.callId);
    if (!call) return void res.status(404).json({ error: 'AI call not found' });
    res.json({ call });
  });

  router.post('/calls/:callId/end', async (req, res) => {
    const call = findCall(res.locals.user as User, req.params.callId);
    if (!call) return void res.status(404).json({ error: 'AI call not found' });
    await calls.end(call.id);
    res.json({ call });
  });

  const setStatus = (status: 'published' | 'inactive', action: string): RequestHandler => (req, res) => {
    const user = res.locals.user as User;
    const agent = aiAgentStore.agents.find((a) => a.id === req.params.id && canAccess(user, a));
    if (!agent) return void res.status(404).json({ error: 'AI agent not found' });
    Object.assign(agent, { status, updatedAt: new Date().toISOString(), updatedBy: user.name });
    audit(user, action, agent);
    res.json({ agent });
  };
  router.post('/:id/publish', setStatus('published', 'AI_AGENT_PUBLISHED'));
  router.post('/:id/deactivate', setStatus('inactive', 'AI_AGENT_DEACTIVATED'));

  return router;
}

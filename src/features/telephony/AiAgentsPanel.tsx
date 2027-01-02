import { useCallback, useEffect, useRef, useState } from 'react';
import { Badge, Button, Card, ConfirmDialog, EmptyState, FloatingInput } from '@/components/ui/Primitives';
import { apiFetch } from '@/services/api';
import { useUIStore } from '@/store/useUIStore';
import { announceAgentChange, useCallableAgents } from './AgentSelect';
import { KIND_DEFAULTS, READY_AGENTS, purposeLabel, readyAgentConfig } from './agentTemplates';
import { AiVoiceChecks } from './AiVoiceChecks';
import { AiCallHistory, AiDialer } from './CallWithAi';
import { TalkToAgent } from './TalkToAgent';

type Language = 'mr-IN' | 'hi-IN' | 'en-IN';

interface AgentConfig {
  agencyId: string;
  name: string;
  /** Missing on agents that were saved before sales calls existed. */
  kind?: 'collection' | 'sales';
  language: Language;
  voiceGender: 'female' | 'male';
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
}
interface Agent extends AgentConfig {
  id: string;
  status: 'draft' | 'published' | 'inactive';
  updatedAt: string;
  updatedBy: string;
}
interface AgentsResponse {
  agents: Agent[];
  agencies: { id: string; name: string }[];
  simNotice: string;
  voiceReady: boolean;
  voices: { id: string; label: string; language: Language; gender: 'female' | 'male' }[];
}

const SAMPLE_TEXT: Record<Language, string> = {
  'mr-IN': 'नमस्कार, मी स्वयंचलित सहाय्यक बोलत आहे.',
  'hi-IN': 'नमस्ते, मैं स्वचालित सहायक बोल रहा हूँ।',
  'en-IN': 'Hello, this is an automated assistant.',
};

const LANGUAGES: Record<Language, string> = { 'mr-IN': 'Marathi', 'hi-IN': 'Hindi', 'en-IN': 'English' };

const STATUS_LABELS: Record<Agent['status'], string> = { draft: 'Draft', published: 'Published', inactive: 'Inactive' };

const TEXT_FIELDS: [keyof AgentConfig, string, number][] = [
  ['objective', 'Conversation objective', 2],
  ['greeting', 'Greeting. The agent must say it is an automated assistant.', 2],
  ['closing', 'Closing message', 2],
  ['instructions', 'Instructions', 4],
  ['knowledgeBase', 'Knowledge base', 4],
  ['rules', 'Conversation rules', 3],
  ['transferRules', 'When to transfer to a person', 2],
  ['followUpRules', 'Follow-up rules', 2],
];

const DEFAULTS: Omit<AgentConfig, 'agencyId'> = {
  name: '',
  kind: 'collection',
  language: 'mr-IN',
  voiceGender: 'female',
  speechRate: 1,
  objective: '',
  instructions: '',
  greeting: '',
  closing: '',
  knowledgeBase: '',
  followUpRules: '',
  ...KIND_DEFAULTS.collection,
  maxDurationMin: 5,
};

/** The customer hears the whole greeting before they can answer. */
const GREETING_LIMIT_SEC = 15;
const speakingSeconds = (text: string) => Math.round(text.trim().length / 14);

export function AiAgentsPanel() {
  const addToast = useUIStore((s) => s.addToast);
  const [data, setData] = useState<AgentsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<(AgentConfig & { id?: string }) | null>(null);
  const [deleting, setDeleting] = useState<Agent | null>(null);
  const [talking, setTalking] = useState<Agent | null>(null);
  const callable = useCallableAgents();
  const form = useRef<HTMLFormElement | null>(null);
  const [changingStatus, setChangingStatus] = useState('');
  const [callChanges, setCallChanges] = useState(0);
  const onCallChange = useCallback(() => setCallChanges((n) => n + 1), []);
  const dialer = useRef<HTMLDivElement | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const player = useRef<HTMLAudioElement | null>(null);
  useEffect(() => () => player.current?.pause(), []);

  const load = useCallback(async () => {
    try {
      setData(await apiFetch<AgentsResponse>('/ai-agents'));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load AI agents');
    }
  }, []);
  useEffect(() => void load(), [load]);

  const draftKey = draft && (draft.id ?? 'new');
  useEffect(() => {
    if (draftKey) form.current?.scrollIntoView({ behavior: 'smooth' });
  }, [draftKey]);

  const reloadAll = async () => {
    announceAgentChange();
    await load();
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    const { id, ...body } = draft;
    try {
      await apiFetch(id ? `/ai-agents/${id}` : '/ai-agents', { method: id ? 'PUT' : 'POST', body: JSON.stringify(body) });
      setDraft(null);
      addToast({ title: id ? 'AI agent saved' : 'AI agent saved as draft. Publish it to make calls.', variant: 'success' });
      await reloadAll();
    } catch (err) {
      addToast({ title: 'AI agent not saved', description: (err as Error).message, variant: 'error' });
    }
  };

  const remove = async () => {
    if (!deleting) return;
    try {
      await apiFetch(`/ai-agents/${deleting.id}`, { method: 'DELETE' });
      await reloadAll();
    } catch (err) {
      addToast({ title: 'AI agent not deleted', description: (err as Error).message, variant: 'error' });
    } finally {
      setDeleting(null);
    }
  };

  const changeStatus = async (agent: Agent) => {
    const action = agent.status === 'published' ? 'deactivate' : 'publish';
    setChangingStatus(agent.id);
    try {
      await apiFetch(`/ai-agents/${agent.id}/${action}`, { method: 'POST' });
      await reloadAll();
    } catch (err) {
      addToast({ title: 'AI agent not changed', description: (err as Error).message, variant: 'error' });
    } finally {
      setChangingStatus('');
    }
  };

  const copy = (agent: Agent) => {
    const { id: _id, ...settings } = agent;
    setDraft({ ...settings, name: `${agent.name} copy` });
  };

  const agencyName = (id: string) => data?.agencies.find((a) => a.id === id)?.name ?? '';
  /** The greeting of a ready-made agent names the agency. */
  const changeAgency = (agencyId: string) => {
    if (!draft) return;
    const old = agencyName(draft.agencyId);
    setDraft({ ...draft, agencyId, greeting: old ? draft.greeting.split(old).join(agencyName(agencyId)) : draft.greeting });
  };

  /** Fields that still have the starting text of the old kind get the one of the new kind. */
  const changeKind = (kind: 'collection' | 'sales') => {
    if (!draft) return;
    const old = KIND_DEFAULTS[draft.kind ?? 'collection'];
    const next = KIND_DEFAULTS[kind];
    setDraft({
      ...draft,
      kind,
      rules: draft.rules === old.rules ? next.rules : draft.rules,
      transferRules: draft.transferRules === old.transferRules ? next.transferRules : draft.transferRules,
      outcomes: draft.outcomes.join() === old.outcomes.join() ? next.outcomes : draft.outcomes,
    });
  };

  const voicesFor = (language: Language) => data?.voices.filter((v) => v.language === language) ?? [];
  const chosenVoice = (a: AgentConfig) =>
    voicesFor(a.language).find((v) => v.id === a.voice) ?? voicesFor(a.language).find((v) => v.gender === a.voiceGender);

  const preview = async () => {
    if (!draft) return;
    setPreviewing(true);
    try {
      const { audio } = await apiFetch<{ audio: string }>('/ai-agents/preview', {
        method: 'POST',
        body: JSON.stringify({
          language: draft.language,
          voiceGender: draft.voiceGender,
          voice: chosenVoice(draft)?.id ?? '',
          speechRate: draft.speechRate,
          text: draft.greeting.trim().slice(0, 300) || SAMPLE_TEXT[draft.language],
        }),
      });
      player.current?.pause();
      player.current = new Audio(`data:audio/mpeg;base64,${audio}`);
      await player.current.play();
    } catch (err) {
      addToast({ title: 'Voice preview did not play', description: (err as Error).message, variant: 'error' });
    } finally {
      setPreviewing(false);
    }
  };

  const selectClass = 'min-h-[48px] w-full rounded-control border border-border bg-bg-surface px-3 text-sm';

  return (
    <div className="space-y-6">
      {error && (
        <Card role="alert" className="border-danger/30 bg-danger-soft p-3 text-xs text-danger-fg">
          {error}
        </Card>
      )}
      {data && (
        <div ref={dialer} className="scroll-mt-20 space-y-6">
          <AiDialer
            callable={callable}
            onCallChange={onCallChange}
          />
          <AiCallHistory refreshKey={callChanges} />
        </div>
      )}
      {data && (
        <Card className="border-warning/40 bg-warning-soft p-4 text-xs text-warning-fg">
          <p className="font-semibold">AI calls go through Vobiz. AI agents cannot use your SIM device yet</p>
          <p className="mt-1">{data.simNotice}</p>
          {!data.voiceReady && (
            <p className="mt-1 font-semibold">To use the AI voice, add SARVAM_API_KEY in Render, under Environment.</p>
          )}
        </Card>
      )}

      <Card className="p-4">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="text-sm font-bold text-text">AI voice agents</h2>
          <Button size="sm" disabled={!data} onClick={() => setDraft({ ...DEFAULTS, agencyId: data?.agencies[0]?.id ?? '' })}>
            Create agent
          </Button>
        </div>
        {data?.agents.length === 0 && (
          <EmptyState title="No AI agents yet" description="Create one to prepare its language, voice and conversation rules." />
        )}
        <ul className="divide-y divide-border">
          {data?.agents.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs">
              <div>
                <p className="text-sm font-semibold text-text">{a.name}</p>
                <p className="text-text-muted">
                  {LANGUAGES[a.language]} • {chosenVoice(a)?.label ?? a.voiceGender} • up to {a.maxDurationMin} min • saved by {a.updatedBy}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={a.status === 'published' ? 'success' : 'neutral'}>{STATUS_LABELS[a.status]}</Badge>
                <Button size="sm" disabled={!data.voiceReady} onClick={() => setTalking(a)}>
                  Talk
                </Button>
                <Button size="sm" disabled={!data.voiceReady || a.status !== 'published'} title={a.status === 'published' ? undefined : 'Publish this agent first'} onClick={() => {
                  callable.setAgentId(a.id);
                  dialer.current?.scrollIntoView({ behavior: 'smooth' });
                }}>
                  Call with AI
                </Button>
                <Button size="sm" variant="outline" disabled={changingStatus === a.id} onClick={() => void changeStatus(a)}>
                  {a.status === 'published' ? 'Deactivate' : 'Publish'}
                </Button>
                <Button size="sm" variant="outline" onClick={() => setDraft(a)}>
                  Edit
                </Button>
                <Button size="sm" variant="outline" onClick={() => copy(a)}>
                  Copy
                </Button>
                <Button size="sm" variant="outline" onClick={() => setDeleting(a)}>
                  Delete
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </Card>

      {talking && <TalkToAgent key={talking.id} agent={talking} onClose={() => setTalking(null)} />}

      {data && <AiVoiceChecks voiceReady={data.voiceReady} />}

      {draft && (
        <Card className="p-4">
          <form ref={form} onSubmit={(e) => void save(e)} className="scroll-mt-24 space-y-4">
            <h2 className="text-sm font-bold text-text">{draft.id ? 'Edit agent' : 'Create agent'}</h2>
            {!draft.id && (
              <div className="space-y-2">
                <p className="text-xs text-text-muted">Start with a ready-made agent, then change anything you like. Or fill in the form yourself.</p>
                <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
                  {READY_AGENTS.map((ready) => (
                    <button
                      key={ready.name}
                      type="button"
                      onClick={() => setDraft({ ...DEFAULTS, agencyId: draft.agencyId, ...readyAgentConfig(ready, agencyName(draft.agencyId)) })}
                      className="min-h-[64px] rounded-control border border-border bg-bg p-3 text-left hover:border-primary"
                    >
                      <span className="block text-sm font-semibold text-text">{ready.name}</span>
                      <span className="block text-xs text-text-muted">
                        {LANGUAGES[ready.language]}, {ready.voiceGender}
                      </span>
                      <span className="block text-xs text-primary">{purposeLabel(ready)}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <FloatingInput label="Agent name" required minLength={2} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
              {!draft.id && data && data.agencies.length > 1 && (
                <select aria-label="Agency" value={draft.agencyId} onChange={(e) => changeAgency(e.target.value)} className={selectClass}>
                  {data.agencies.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              )}
              <select aria-label="Type of call" value={draft.kind ?? 'collection'} onChange={(e) => changeKind(e.target.value as 'collection' | 'sales')} className={selectClass}>
                <option value="collection">Payment collection or service</option>
                <option value="sales">Sales and leads</option>
              </select>
              <select aria-label="Language" value={draft.language} onChange={(e) => setDraft({ ...draft, language: e.target.value as Language, voice: '' })} className={selectClass}>
                {Object.entries(LANGUAGES).map(([code, label]) => (
                  <option key={code} value={code}>
                    {label}
                  </option>
                ))}
              </select>
              <div className="flex gap-2">
                <select
                  aria-label="Voice"
                  value={chosenVoice(draft)?.id ?? ''}
                  onChange={(e) => {
                    const next = data?.voices.find((v) => v.id === e.target.value);
                    if (next) setDraft({ ...draft, voice: next.id, voiceGender: next.gender });
                  }}
                  className={selectClass}
                >
                  {voicesFor(draft.language).map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label} ({v.gender})
                    </option>
                  ))}
                </select>
                <Button variant="outline" disabled={!data?.voiceReady || previewing} onClick={() => void preview()}>
                  {previewing ? 'Loading' : 'Preview'}
                </Button>
              </div>
              <FloatingInput label="Speech rate (0.5 to 2)" type="number" min={0.5} max={2} step={0.1} value={draft.speechRate} onChange={(e) => setDraft({ ...draft, speechRate: Number(e.target.value) })} />
              <FloatingInput label="Maximum call minutes" type="number" min={1} max={30} value={draft.maxDurationMin} onChange={(e) => setDraft({ ...draft, maxDurationMin: Number(e.target.value) })} />
            </div>
            {TEXT_FIELDS.map(([key, label, rows]) => (
              <label key={key} className="block text-xs font-medium text-text-muted">
                {label}
                <textarea
                  rows={rows}
                  required={key === 'greeting'}
                  value={String(draft[key])}
                  onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
                  className="mt-1 w-full rounded-control border border-border bg-bg-surface p-2.5 text-sm text-text"
                />
                {key === 'greeting' && speakingSeconds(draft.greeting) > GREETING_LIMIT_SEC && (
                  <span className="mt-1 block text-warning-fg">
                    This takes about {speakingSeconds(draft.greeting)} seconds to say, and the customer cannot answer before it ends. Under {GREETING_LIMIT_SEC} seconds works best.
                  </span>
                )}
              </label>
            ))}
            <FloatingInput
              label="Call outcomes, separated by commas"
              key={draft.outcomes.join()}
              defaultValue={draft.outcomes.join(', ')}
              onBlur={(e) => setDraft({ ...draft, outcomes: e.target.value.split(',').map((o) => o.trim()).filter(Boolean) })}
            />
            <div className="flex gap-2">
              <Button type="submit" size="sm">
                {draft.id ? 'Save' : 'Save draft'}
              </Button>
              <Button size="sm" variant="outline" onClick={() => setDraft(null)}>
                Cancel
              </Button>
            </div>
          </form>
        </Card>
      )}

      <ConfirmDialog
        open={Boolean(deleting)}
        title="Delete AI agent?"
        description={`${deleting?.name ?? ''} will be deleted for good.`}
        confirmLabel="Delete"
        onConfirm={() => void remove()}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}

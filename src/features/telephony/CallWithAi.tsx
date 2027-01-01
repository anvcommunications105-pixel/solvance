import { useCallback, useEffect, useState } from 'react';
import { Delete, Phone, PhoneOff } from 'lucide-react';
import { Badge, Button, Card, FloatingInput } from '@/components/ui/Primitives';
import { apiFetch } from '@/services/api';
import { useUsbIvrStore } from '@/store/useUsbIvrStore';

interface AiCall {
  id: string;
  agentName: string;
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
  engine?: Engine;
}

export type Engine = 'builtin' | 'dograh';
export const ENGINES: Record<Engine, string> = { builtin: 'Built-in', dograh: 'Dograh' };
export interface DograhStatus {
  ready: boolean;
  message: string;
}

const STATUS: Record<AiCall['status'], string> = { dialing: 'Ringing', talking: 'Talking', ended: 'Ended' };
/** Dograh reports only the end of a call, so this page cannot know whether the phone still rings. */
const statusLabel = (call: AiCall) =>
  call.engine === 'dograh' && call.status !== 'ended'
    ? 'Waiting for the result'
    : call.endReason === 'result_unknown'
      ? 'Unknown'
      : STATUS[call.status];
const END_REASONS: Record<string, string> = {
  completed: 'The agent finished the conversation.',
  customer_hung_up: 'The customer hung up.',
  ended_by_staff: 'You ended the call.',
  no_answer: 'Nobody answered.',
  no_response: 'The customer did not speak.',
  time_limit: 'The call reached its time limit.',
  ai_error: 'The AI voice stopped working, so the call was ended.',
  audio_not_connected: 'The call was answered, but Vobiz did not connect the audio. Ask Vobiz if audio streaming is on for your account.',
  busy: 'The line was busy.',
  call_failed: 'The call could not be connected.',
  agent_not_started: 'The call was answered, but the Dograh agent did not start.',
  voicemail_detected: 'The call reached voicemail.',
  start_not_confirmed: 'Dograh did not confirm the call, so the phone may be ringing. Do not call again until the result is known.',
  result_unknown: 'Dograh sent no result, so nobody knows how this call went. Check it in Dograh before you call again.',
  server_restarted: 'The server restarted during the call.',
};

/** An AI call is no proof of payment. */
const outcomeLabel = (outcome: string) => (outcome === 'PAID' ? 'Says they paid, not confirmed' : outcome);

const errorText = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong. Try again.');

function CallDetails({ call, agentLabel }: { call: AiCall; agentLabel: string }) {
  return (
    <div className="space-y-2 text-xs">
      {call.endReason && <p className="text-text-muted">{END_REASONS[call.endReason] ?? call.endReason}</p>}
      {call.summary && (
        <p className="text-text">
          <span className="font-semibold">AI summary, please check it:</span> {call.summary}
          {call.outcome && ` Outcome: ${outcomeLabel(call.outcome)}.`}
        </p>
      )}
      {call.transcript.length > 0 && (
        <ul className="max-h-80 space-y-2 overflow-y-auto" aria-live="polite">
          {call.transcript.map((line, i) => (
            <li key={i} className="text-sm text-text">
              <span className="font-semibold">{line.role === 'user' ? 'Customer' : agentLabel}:</span> {line.content}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '+', '0'];

/** Places an AI call and follows it live. */
export function AiDialer({
  agents,
  agentId,
  onAgentChange,
  voiceReady,
  dograh,
  callerId,
  onCallChange,
}: {
  agents: { id: string; name: string; maxDurationMin: number; engine?: Engine }[];
  agentId: string;
  onAgentChange: (id: string) => void;
  voiceReady: boolean;
  /** Null while it is being checked. */
  dograh: DograhStatus | null;
  callerId: string | null;
  /** Called when a call starts, ends or gets its summary. */
  onCallChange: () => void;
}) {
  const [phone, setPhone] = useState('');
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [call, setCall] = useState<AiCall | null>(null);
  const usbSelected = useUsbIvrStore((st) => st.provider === 'usb_ivr');
  const selectProvider = useUsbIvrStore((st) => st.selectProvider);
  const agent = agents.find((x) => x.id === agentId) ?? agents[0];
  const usesDograh = agent?.engine === 'dograh';
  const active = call !== null && call.status !== 'ended';
  const dograhCall = call?.engine === 'dograh';
  const callId = call?.id;
  const waitingForSummary = call?.status === 'ended' && !dograhCall && !call.summary && call.transcript.some((l) => l.role === 'user');

  useEffect(() => {
    if (!callId || (!active && !waitingForSummary)) return;
    const timer = setInterval(() => {
      apiFetch<{ call: AiCall }>(`/ai-agents/calls/${callId}`)
        .then((res) => {
          setCall(res.call);
          setError(null);
        })
        .catch((err) => setError(errorText(err)));
    }, dograhCall ? 5000 : 1000);
    // The summary normally arrives within seconds. Stop asking if it does not.
    const giveUp = waitingForSummary ? setTimeout(() => clearInterval(timer), 35_000) : undefined;
    return () => {
      clearInterval(timer);
      clearTimeout(giveUp);
    };
  }, [callId, active, waitingForSummary, dograhCall]);

  useEffect(() => {
    if (callId) onCallChange();
  }, [callId, call?.status, call?.summary, onCallChange]);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const post = (path: string, body: object = {}) =>
    run(async () => setCall((await apiFetch<{ call: AiCall }>(path, { method: 'POST', body: JSON.stringify(body) })).call));

  return (
    <div className="grid gap-6 lg:grid-cols-[360px_1fr]">
      <Card className="space-y-4 p-4">
        <div>
          <h2 className="text-sm font-bold text-text">AI dialer</h2>
          <p className="text-xs text-text-muted">
            {usesDograh
              ? 'A real call through Dograh and its Vobiz account.'
              : 'A real call through Vobiz. It uses Vobiz balance and Sarvam credit.'}
          </p>
        </div>
        {!agent ? (
          <p className="text-xs text-text-muted">Create an AI agent below to start calling.</p>
        ) : (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void post(`/ai-agents/${agent.id}/call`, { phone, consentConfirmed: consent });
            }}
          >
            <select
              aria-label="AI agent"
              value={agent.id}
              disabled={active}
              onChange={(e) => onAgentChange(e.target.value)}
              className="min-h-[48px] w-full rounded-control border border-border bg-bg-surface px-3 text-sm"
            >
              {agents.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}, up to {x.maxDurationMin} min{x.engine === 'dograh' && ', Dograh'}
                </option>
              ))}
            </select>
            <FloatingInput label="Phone number" type="tel" required disabled={active} value={phone} onChange={(e) => setPhone(e.target.value)} />
            <div className="grid grid-cols-3 gap-2">
              {KEYS.map((k) => (
                <Button key={k} variant="outline" disabled={active} onClick={() => setPhone((p) => p + k)}>
                  {k}
                </Button>
              ))}
              <Button variant="outline" aria-label="Delete last digit" disabled={active || !phone} onClick={() => setPhone((p) => p.slice(0, -1))}>
                <Delete className="h-4 w-4" />
              </Button>
            </div>
            <p className="text-xs text-text-muted">
              {!callerId
                ? 'No Vobiz number is assigned to you. Ask your Super Admin.'
                : usesDograh
                  ? 'The customer sees the number set up in Dograh.'
                  : `The customer sees ${callerId}.`}
            </p>
            <label className="flex items-start gap-2 text-xs text-text">
              <input type="checkbox" className="mt-0.5" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
              This person has agreed to an automated call. The call text is saved for admins of this agency.
            </label>
            {usesDograh && dograh && !dograh.ready && (
              <p className="rounded-control bg-warning-soft p-3 text-xs text-warning-fg">{dograh.message}</p>
            )}
            {usbSelected && !active && (
              <div className="space-y-2 rounded-control bg-warning-soft p-3 text-xs text-warning-fg">
                <p>USB IVR is selected. The AI cannot talk through the SIM device yet, so switch to Vobiz to call.</p>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(() => selectProvider('vobiz'))}>
                  Switch to Vobiz
                </Button>
              </div>
            )}
            {active && dograhCall ? (
              <p className="text-xs text-text-muted">
                This call runs in Dograh. It cannot be ended from here, and the next AI call can start when its result arrives.
              </p>
            ) : active && call ? (
              <Button variant="danger" className="w-full" disabled={busy} onClick={() => void post(`/ai-agents/calls/${call.id}/end`)}>
                <PhoneOff className="h-4 w-4" /> End call
              </Button>
            ) : (
              <Button
                type="submit"
                className="w-full"
                disabled={busy || usbSelected || (usesDograh ? !dograh?.ready : !voiceReady) || !consent || !phone.trim() || !callerId}
              >
                <Phone className="h-4 w-4" /> {busy ? 'Calling' : 'Call now'}
              </Button>
            )}
            {error && (
              <p role="alert" className="text-xs text-danger-fg">
                {error}
              </p>
            )}
          </form>
        )}
      </Card>

      <Card className="space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-sm font-bold text-text">Live conversation</h2>
          {call && (
            <Badge variant={call.status === 'talking' ? 'success' : 'warning'}>{statusLabel(call)}</Badge>
          )}
          {call && <span className="text-xs text-text-muted">{call.maskedTo}</span>}
        </div>
        {call ? (
          <>
            {dograhCall && active && (
              <p className="text-xs text-text-muted">Dograh calls have no live text. The result appears here after the call.</p>
            )}
            <CallDetails call={call} agentLabel={call.agentName} />
          </>
        ) : (
          <p className="text-xs text-text-muted">When you start a call, what the AI and the customer say appears here.</p>
        )}
      </Card>
    </div>
  );
}

/** How long the two sides were connected, such as 1:05. */
function talkTime(call: AiCall): string {
  if (!call.answeredAt || !call.endedAt) return '';
  const seconds = Math.max(0, Math.round((Date.parse(call.endedAt) - Date.parse(call.answeredAt)) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export function AiCallHistory({ refreshKey }: { refreshKey: number }) {
  const [calls, setCalls] = useState<AiCall[]>([]);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    apiFetch<{ calls: AiCall[] }>('/ai-agents/calls')
      .then((res) => {
        setCalls(res.calls);
        setError(null);
      })
      .catch((err) => setError(errorText(err)));
  }, []);
  useEffect(load, [load, refreshKey]);

  return (
    <Card className="space-y-3 p-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-bold text-text">AI call history</h2>
        <Button size="sm" variant="outline" onClick={load}>
          Refresh
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-xs text-danger-fg">
          {error}
        </p>
      )}
      {!error && calls.length === 0 && <p className="text-xs text-text-muted">No AI calls yet.</p>}
      <ul className="divide-y divide-border">
        {calls.map((c) => (
          <li key={c.id} className="py-3">
            <details>
              <summary className="cursor-pointer text-xs text-text">
                {new Date(c.startedAt).toLocaleString('en-IN')} • {c.maskedTo} • {c.agentName} • {ENGINES[c.engine ?? 'builtin']} • {statusLabel(c)}
                {talkTime(c) && ` • ${talkTime(c)}`}
                {c.outcome && ` • ${outcomeLabel(c.outcome)}`}
              </summary>
              <div className="mt-2">
                <CallDetails call={c} agentLabel={c.agentName} />
              </div>
            </details>
          </li>
        ))}
      </ul>
    </Card>
  );
}

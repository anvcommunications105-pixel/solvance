import { useCallback, useEffect, useState } from 'react';
import { Phone, PhoneOff } from 'lucide-react';
import { Badge, Button, Card, FloatingInput } from '@/components/ui/Primitives';
import { apiFetch } from '@/services/api';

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
}

const STATUS: Record<AiCall['status'], string> = { dialing: 'Ringing', talking: 'Talking', ended: 'Ended' };
const END_REASONS: Record<string, string> = {
  completed: 'The agent finished the conversation.',
  customer_hung_up: 'The customer hung up.',
  ended_by_staff: 'You ended the call.',
  no_answer: 'Nobody answered.',
  no_response: 'The customer did not speak.',
  time_limit: 'The call reached its time limit.',
  ai_error: 'The AI voice stopped working, so the call was ended.',
  audio_not_connected: 'The call was answered, but Vobiz did not connect the audio. Ask Vobiz if audio streaming is on for your account.',
  server_restarted: 'The server restarted during the call.',
};

const errorText = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong. Try again.');

function CallDetails({ call, agentLabel }: { call: AiCall; agentLabel: string }) {
  return (
    <div className="space-y-2 text-xs">
      {call.endReason && <p className="text-text-muted">{END_REASONS[call.endReason] ?? call.endReason}</p>}
      {call.summary && (
        <p className="text-text">
          <span className="font-semibold">AI summary, please check it:</span> {call.summary}
          {call.outcome && ` Outcome: ${call.outcome}.`}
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

export function CallWithAi({
  agent,
  callerId,
  onClose,
}: {
  agent: { id: string; name: string; maxDurationMin: number };
  callerId: string | null;
  onClose: () => void;
}) {
  const [phone, setPhone] = useState('');
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [call, setCall] = useState<AiCall | null>(null);
  const active = call !== null && call.status !== 'ended';
  const callId = call?.id;
  const waitingForSummary = call?.status === 'ended' && !call.summary && call.transcript.some((l) => l.role === 'user');

  useEffect(() => {
    if (!callId || (!active && !waitingForSummary)) return;
    const timer = setInterval(() => {
      apiFetch<{ call: AiCall }>(`/ai-agents/calls/${callId}`)
        .then((res) => {
          setCall(res.call);
          setError(null);
        })
        .catch((err) => setError(errorText(err)));
    }, 1000);
    // The summary normally arrives within seconds. Stop asking if it does not.
    const giveUp = waitingForSummary ? setTimeout(() => clearInterval(timer), 35_000) : undefined;
    return () => {
      clearInterval(timer);
      clearTimeout(giveUp);
    };
  }, [callId, active, waitingForSummary]);

  const run = async (path: string, body?: object) => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ call: AiCall }>(path, { method: 'POST', body: JSON.stringify(body ?? {}) });
      setCall(res.call);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-bold text-text">Call with {agent.name}</h2>
          <p className="text-xs text-text-muted">
            A real phone call through Vobiz. It uses Vobiz balance and Sarvam credit. Up to {agent.maxDurationMin} minutes.
          </p>
        </div>
        <Button size="sm" variant="outline" disabled={active} onClick={onClose}>
          Close
        </Button>
      </div>

      {!active && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void run(`/ai-agents/${agent.id}/call`, { phone, consentConfirmed: consent });
          }}
        >
          <FloatingInput label="Phone number" type="tel" required value={phone} onChange={(e) => setPhone(e.target.value)} />
          <p className="text-xs text-text-muted">
            {callerId ? `The customer sees ${callerId}.` : 'No Vobiz number is assigned to you. Ask your Super Admin.'}
          </p>
          <label className="flex items-start gap-2 text-xs text-text">
            <input type="checkbox" className="mt-0.5" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
            This person has agreed to an automated call. The call text is saved for admins of this agency.
          </label>
          <Button type="submit" disabled={busy || !consent || !phone.trim() || !callerId}>
            <Phone className="h-4 w-4" /> {busy ? 'Calling' : 'Call now'}
          </Button>
        </form>
      )}

      {error && (
        <p role="alert" className="text-xs text-danger-fg">
          {error}
        </p>
      )}

      {call && (
        <div className="space-y-3 border-t border-border pt-3">
          <div className="flex flex-wrap items-center gap-3">
            <Badge variant={call.status === 'talking' ? 'success' : 'warning'}>{STATUS[call.status]}</Badge>
            <span className="text-xs text-text-muted">{call.maskedTo}</span>
            {active && (
              <Button variant="danger" size="sm" disabled={busy} onClick={() => void run(`/ai-agents/calls/${call.id}/end`)}>
                <PhoneOff className="h-4 w-4" /> End call
              </Button>
            )}
          </div>
          <CallDetails call={call} agentLabel={agent.name} />
        </div>
      )}
    </Card>
  );
}

export function RecentAiCalls({ refreshKey }: { refreshKey: string }) {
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

  if (!error && calls.length === 0) return null;
  return (
    <Card className="space-y-3 p-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-bold text-text">Recent AI calls</h2>
        <Button size="sm" variant="outline" onClick={load}>
          Refresh
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-xs text-danger-fg">
          {error}
        </p>
      )}
      <ul className="divide-y divide-border">
        {calls.map((c) => (
          <li key={c.id} className="py-3">
            <details>
              <summary className="cursor-pointer text-xs text-text">
                {new Date(c.startedAt).toLocaleString('en-IN')} • {c.maskedTo} • {c.agentName} • {STATUS[c.status]}
                {c.outcome && ` • ${c.outcome}`}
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

import { useEffect, useState } from 'react';
import { Bot, Phone, PhoneOff } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/Primitives';
import { CallDetails, STATUS, useAiCall } from '@/features/telephony/CallWithAi';
import { apiFetch } from '@/services/api';
import { normalizePhoneToE164 } from '@/store/useTelephonyStore';
import { DialKeypad, DialNumberInput } from './DialPad';

interface AiSetup {
  agents: { id: string; name: string; maxDurationMin: number }[];
  voiceReady: boolean;
  callerId: string | null;
}

function talkingFor(answeredAt: string): string {
  const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(answeredAt)) / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

/** The softphone tab where an AI agent makes the call. It shares the number field with the normal dialer. */
export function AiSoftphonePanel({ phone, onPhoneChange, large }: { phone: string; onPhoneChange: (phone: string) => void; large: boolean }) {
  const [setup, setSetup] = useState<AiSetup | null>(null);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [agentId, setAgentId] = useState('');
  /** The number that agreed to an automated call. Another number needs its own agreement. */
  const [consentFor, setConsentFor] = useState('');
  const { call, active, busy, error, start, end, clear } = useAiCall();

  useEffect(() => {
    apiFetch<AiSetup>('/ai-agents')
      .then(setSetup)
      .catch((err) => setSetupError(err instanceof Error ? err.message : 'Could not load the AI agents'));
  }, []);

  const errorNote = (error || setupError) && (
    <p role="alert" className="rounded-xl bg-danger-soft p-2.5 text-[11px] font-medium text-danger-fg">
      {error || setupError}
    </p>
  );

  if (call) {
    return (
      <div className="flex flex-1 flex-col justify-between gap-4">
        <div className="space-y-4">
          <div className="rounded-xl border border-border bg-bg p-4 text-center">
            <div className="mx-auto mb-2.5 flex h-12 w-12 items-center justify-center rounded-full bg-primary-soft text-primary">
              <Bot className="h-6 w-6" />
            </div>
            <p className="text-base font-bold text-text">{call.maskedTo}</p>
            <p className="mt-0.5 text-[11px] text-text-muted">
              {call.agentName} • {STATUS[call.status]}
            </p>
            {call.status === 'talking' && call.answeredAt && (
              <p className="mt-3 font-mono text-2xl font-bold tabular-nums tracking-tight text-primary">{talkingFor(call.answeredAt)}</p>
            )}
          </div>
          <CallDetails call={call} agentLabel={call.agentName} />
          {errorNote}
        </div>
        {active ? (
          <Button variant="danger" className="min-h-[46px] w-full rounded-xl text-sm font-semibold" disabled={busy} onClick={() => void end()}>
            <PhoneOff className="h-4 w-4" /> End call
          </Button>
        ) : (
          <Button className="min-h-[46px] w-full rounded-xl text-sm font-semibold" onClick={clear}>
            New call
          </Button>
        )}
      </div>
    );
  }

  if (!setup) return errorNote || <p className="text-xs text-text-muted">Loading AI agents</p>;

  const agent = setup.agents.find((a) => a.id === agentId) ?? setup.agents[0];
  if (!agent) {
    return (
      <p className="text-xs text-text-muted">
        There is no AI agent yet.{' '}
        <Link to="/ai-voice-agent" className="font-semibold text-primary underline">
          Create one
        </Link>{' '}
        to start calling.
      </p>
    );
  }

  const number = normalizePhoneToE164(phone);
  const consent = number !== null && consentFor === number;
  const blocker = !setup.voiceReady
    ? 'The AI voice is not set up. Add SARVAM_API_KEY in Render, under Environment.'
    : !setup.callerId
      ? 'No Vobiz number is assigned to you. Ask your Super Admin.'
      : null;

  return (
    <form
      className="flex flex-1 flex-col justify-between gap-3.5"
      onSubmit={(e) => {
        e.preventDefault();
        if (number && consent) void start(agent.id, number, true);
      }}
    >
      <div className="space-y-3.5">
        <label className="block text-[11px] font-semibold text-text-muted">
          AI agent
          <select
            value={agent.id}
            onChange={(e) => setAgentId(e.target.value)}
            className="mt-1.5 min-h-[40px] w-full rounded-xl border border-border bg-bg-muted px-3 text-xs font-medium text-text focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
          >
            {setup.agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}, up to {a.maxDurationMin} min
              </option>
            ))}
          </select>
        </label>
        <DialNumberInput value={phone} onChange={onPhoneChange} />
        <DialKeypad large={large} onDigit={(digit) => onPhoneChange(`${phone}${digit}`)} />
      </div>
      <div className="space-y-3">
        <label className="flex items-start gap-2 text-[11px] text-text">
          <input type="checkbox" className="mt-0.5" disabled={!number} checked={consent} onChange={(e) => setConsentFor(e.target.checked && number ? number : '')} />
          This person has agreed to an automated call. The call text is saved for admins of this agency.
        </label>
        {errorNote}
        <Button
          type="submit"
          className="min-h-[46px] w-full rounded-xl text-sm font-semibold shadow-sm"
          disabled={busy || Boolean(blocker) || !consent}
        >
          <Phone className="h-4 w-4" /> {busy ? 'Calling' : 'Call with AI'}
        </Button>
        <p className="text-center text-[10px] text-text-muted">
          {blocker ?? `The customer sees ${setup.callerId}. Uses Vobiz balance and Sarvam credit.`}
        </p>
      </div>
    </form>
  );
}

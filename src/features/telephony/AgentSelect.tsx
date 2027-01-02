import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '@/services/api';

interface CallableAgents {
  /** Published agents that this user may call with. Their settings stay on the server. */
  agents: { id: string; name: string }[];
  voiceReady: boolean;
  /** The Vobiz number that customers see, if the user may place calls. */
  callerId: string | null;
  /** The GSM gateway with own SIM cards. `null` if the user may not call through it. */
  gsm: { blocker: string | null; warning: string | null } | null;
}

export type CallLine = 'vobiz' | 'gsm';

const CHANGED = 'ai-agents-changed';
const REFRESH_MS = 20_000;

/** Tells every agent list on the page to load again. */
export const announceAgentChange = () => window.dispatchEvent(new Event(CHANGED));

/** The agents that can be called with right now, and the chosen one. Follows changes made by anyone. */
export function useCallableAgents() {
  const [setup, setSetup] = useState<CallableAgents | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosenId, setAgentId] = useState('');

  const reload = useCallback(async () => {
    try {
      setSetup(await apiFetch<CallableAgents>('/ai-agents/callable', { skipActivityHeader: true }));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the AI agents');
    }
  }, []);

  useEffect(() => {
    void reload();
    const whenVisible = () => {
      if (document.visibilityState === 'visible') void reload();
    };
    const timer = setInterval(whenVisible, REFRESH_MS);
    window.addEventListener(CHANGED, reload);
    document.addEventListener('visibilitychange', whenVisible);
    return () => {
      clearInterval(timer);
      window.removeEventListener(CHANGED, reload);
      document.removeEventListener('visibilitychange', whenVisible);
    };
  }, [reload]);

  // An agent that was deactivated or deleted is no longer chosen.
  const agentId = setup?.agents.some((a) => a.id === chosenId) ? chosenId : '';
  return { setup, error, agentId, setAgentId, reload };
}

/** Chooses between Vobiz and the own SIM. Shown only to people who have both. */
export function LineSelect({ value, onChange, disabled, className }: { value: CallLine; onChange: (line: CallLine) => void; disabled?: boolean; className: string }) {
  return (
    <select aria-label="Call line" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as CallLine)} className={className}>
      <option value="vobiz">Vobiz</option>
      <option value="gsm">Own SIM, GSM gateway (test)</option>
    </select>
  );
}

/** Shown above the call button when a call would work, but badly. */
export function LineWarning({ line, setup }: { line: CallLine; setup: CallableAgents }) {
  if (line !== 'gsm' || !setup.gsm?.warning) return null;
  return (
    <p role="alert" className="rounded-control bg-warning-soft p-3 text-xs font-medium text-warning-fg">
      {setup.gsm.warning}
    </p>
  );
}

/** Why no call can be made over this line right now. */
export function lineBlocker(line: CallLine, { gsm, callerId }: CallableAgents): string | null {
  if (line === 'gsm') return gsm ? gsm.blocker : 'The GSM gateway is not available to you.';
  return callerId ? null : 'No Vobiz number is assigned to you. Ask your Super Admin.';
}

export function AgentSelect({
  agents,
  value,
  onChange,
  disabled,
  className,
}: {
  agents: CallableAgents['agents'];
  value: string;
  onChange: (id: string) => void;
  disabled?: boolean;
  className: string;
}) {
  return (
    <select
      aria-label="AI agent"
      value={value}
      disabled={disabled || agents.length === 0}
      onChange={(e) => onChange(e.target.value)}
      className={className}
    >
      <option value="">{agents.length === 0 ? 'No active AI agents available' : 'Select AI Agent'}</option>
      {agents.map((a) => (
        <option key={a.id} value={a.id}>
          {a.name}
        </option>
      ))}
    </select>
  );
}

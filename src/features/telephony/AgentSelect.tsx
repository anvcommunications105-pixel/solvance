import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '@/services/api';

interface CallableAgents {
  /** Published agents that this user may call with. Their settings stay on the server. */
  agents: { id: string; name: string }[];
  voiceReady: boolean;
  /** The Vobiz number that customers see, if the user may place calls. */
  callerId: string | null;
}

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

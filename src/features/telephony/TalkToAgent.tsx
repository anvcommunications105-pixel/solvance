import { useEffect, useRef, useState } from 'react';
import { Mic, Square } from 'lucide-react';
import { Badge, Button, Card } from '@/components/ui/Primitives';
import { ConversationLine, ConversationState, VoiceConversation } from '@/services/voiceConversation';

const STATE_LABELS: Record<ConversationState, string> = {
  listening: 'Listening',
  thinking: 'Thinking',
  speaking: 'Speaking',
};

interface Props {
  agent: { id: string; name: string; maxDurationMin: number };
  onClose: () => void;
}

export function TalkToAgent({ agent, onClose }: Props) {
  const conversation = useRef<VoiceConversation | null>(null);
  const [state, setState] = useState<ConversationState | 'connecting' | null>(null);
  const [lines, setLines] = useState<ConversationLine[]>([]);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [input, setInput] = useState('');
  const [output, setOutput] = useState('');
  const active = state !== null;

  const loadDevices = async () => setDevices((await navigator.mediaDevices?.enumerateDevices()) ?? []);
  useEffect(() => {
    void loadDevices().catch(() => undefined);
    return () => conversation.current?.stop();
  }, []);

  const stop = () => {
    conversation.current?.stop();
    conversation.current = null;
    setState(null);
    setLevel(0);
  };

  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => {
      stop();
      setError(`Stopped at the limit of ${agent.maxDurationMin} minutes.`);
    }, agent.maxDurationMin * 60_000);
    return () => clearTimeout(timer);
  }, [active, agent.maxDurationMin]);

  const start = async () => {
    setError(null);
    setLines([]);
    setState('connecting');
    const talk = new VoiceConversation(agent.id, {
      onState: setState,
      onLines: setLines,
      onLevel: setLevel,
      onError: setError,
    });
    conversation.current = talk;
    try {
      await talk.start(input, output);
      await loadDevices();
    } catch (err) {
      stop();
      setError(
        err instanceof DOMException && err.name === 'NotAllowedError'
          ? 'Allow the microphone in the browser, then try again.'
          : 'The audio device could not be opened. Choose another one and try again.',
      );
    }
  };

  const picker = (label: string, kind: MediaDeviceKind, value: string, onChange: (id: string) => void) => (
    <label className="block text-xs font-medium text-text-muted">
      {label}
      <select
        value={value}
        disabled={active}
        onChange={(e) => onChange(e.target.value)}
        className="mt-1 min-h-[42px] w-full rounded-control border border-border bg-bg-surface px-3 text-sm text-text"
      >
        <option value="">Computer default</option>
        {devices
          .filter((d) => d.kind === kind && d.deviceId && d.deviceId !== 'default' && d.label)
          .map((d) => (
            <option key={d.deviceId} value={d.deviceId}>
              {d.label}
            </option>
          ))}
      </select>
    </label>
  );

  return (
    <Card className="space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-bold text-text">Talk to {agent.name}</h2>
          <p className="text-xs text-text-muted">
            A live voice test in this browser, not a phone call. It uses Sarvam credit. Nothing is saved.
          </p>
        </div>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            stop();
            onClose();
          }}
        >
          Close
        </Button>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        {picker('Agent hears from', 'audioinput', input, setInput)}
        {picker('Agent speaks to', 'audiooutput', output, setOutput)}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        {active ? (
          <Button variant="danger" onClick={stop}>
            <Square className="h-4 w-4" /> End conversation
          </Button>
        ) : (
          <Button onClick={() => void start()}>
            <Mic className="h-4 w-4" /> Start talking
          </Button>
        )}
        {active && (
          <>
            <Badge variant={state === 'speaking' ? 'primary' : state === 'listening' ? 'success' : 'neutral'}>
              {state === 'connecting' ? 'Connecting' : STATE_LABELS[state]}
            </Badge>
            <div className="h-1.5 w-32 overflow-hidden rounded-full bg-bg-muted" aria-hidden="true">
              <div className="h-full bg-primary" style={{ width: `${Math.min(100, level * 600)}%` }} />
            </div>
          </>
        )}
      </div>

      {error && (
        <p role="alert" className="rounded-lg border border-danger/25 bg-danger-soft p-2.5 text-xs text-danger-fg">
          {error}
        </p>
      )}

      {lines.length > 0 && (
        <ul aria-live="polite" className="max-h-80 space-y-2 overflow-y-auto text-sm">
          {lines.map((l, i) => (
            <li key={i} className={`rounded-lg p-2.5 ${l.role === 'user' ? 'bg-bg-muted' : 'bg-primary-soft'}`}>
              <span className="block text-[11px] font-semibold text-text-muted">
                {l.role === 'user' ? 'You' : agent.name}
              </span>
              {l.content}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

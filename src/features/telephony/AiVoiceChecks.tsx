import { useEffect, useRef, useState } from 'react';
import { Badge, Button, Card } from '@/components/ui/Primitives';
import { apiFetch } from '@/services/api';

interface Step {
  name: string;
  ok: boolean;
  ms: number;
  detail: string;
}

const RECORD_MS = 4000;
const QUIET_LEVEL = 0.01;

/** Records a few seconds from the microphone and returns the audio with its loudest level, 0 to 1. */
async function recordSample(onLevel: (level: number) => void): Promise<{ url: string; peak: number }> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const context = new AudioContext();
  try {
    const analyser = context.createAnalyser();
    context.createMediaStreamSource(stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    let peak = 0;
    const meter = setInterval(() => {
      analyser.getFloatTimeDomainData(samples);
      const level = samples.reduce((max, v) => Math.max(max, Math.abs(v)), 0);
      peak = Math.max(peak, level);
      onLevel(level);
    }, 80);
    const recorder = new MediaRecorder(stream);
    const parts: Blob[] = [];
    recorder.ondataavailable = (e) => parts.push(e.data);
    const stopped = new Promise((resolve) => (recorder.onstop = resolve));
    recorder.start();
    await new Promise((resolve) => setTimeout(resolve, RECORD_MS));
    recorder.stop();
    await stopped;
    clearInterval(meter);
    return { url: URL.createObjectURL(new Blob(parts, { type: recorder.mimeType })), peak };
  } finally {
    stream.getTracks().forEach((t) => t.stop());
    await context.close();
  }
}

export function AiVoiceChecks({ voiceReady }: { voiceReady: boolean }) {
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [mic, setMic] = useState<'idle' | 'recording' | 'playing'>('idle');
  const [micResult, setMicResult] = useState<string | null>(null);
  const [level, setLevel] = useState(0);
  const player = useRef<HTMLAudioElement | null>(null);
  useEffect(() => () => player.current?.pause(), []);

  const check = async () => {
    setChecking(true);
    setCheckError(null);
    setSteps(null);
    try {
      setSteps((await apiFetch<{ steps: Step[] }>('/ai-agents/check', { method: 'POST' })).steps);
    } catch (err) {
      setCheckError((err as Error).message);
    } finally {
      setChecking(false);
    }
  };

  const testMic = async () => {
    setMicResult(null);
    setMic('recording');
    try {
      const { url, peak } = await recordSample(setLevel);
      setLevel(0);
      if (peak < QUIET_LEVEL) {
        setMicResult('The microphone picked up no sound. Check that it is not muted and is the default input in Windows.');
        URL.revokeObjectURL(url);
        return;
      }
      setMic('playing');
      setMicResult('The microphone works. If you cannot hear your recording now, check the speaker.');
      const audio = new Audio(url);
      player.current = audio;
      await new Promise<void>((resolve, reject) => {
        audio.onended = audio.onpause = () => resolve();
        audio.onerror = () => reject(new Error('playback'));
        audio.play().catch(reject);
      });
      URL.revokeObjectURL(url);
    } catch (err) {
      setMicResult(
        err instanceof DOMException && err.name === 'NotAllowedError'
          ? 'Allow the microphone in the browser, then try again.'
          : 'The microphone or speaker could not be used. Check the devices in Windows sound settings.',
      );
    } finally {
      setMic('idle');
      setLevel(0);
    }
  };

  return (
    <Card className="grid gap-6 p-4 text-xs sm:grid-cols-2">
      <div className="space-y-3">
        <h2 className="text-sm font-bold text-text">AI engine check</h2>
        <p className="text-text-muted">Makes three small real requests to Sarvam. It uses a little credit.</p>
        <Button size="sm" variant="outline" disabled={!voiceReady || checking} onClick={() => void check()}>
          {checking ? 'Checking' : 'Check AI engine'}
        </Button>
        {!voiceReady && <p className="text-text-muted">Sarvam is not set up. Add SARVAM_API_KEY in Render first.</p>}
        {checkError && (
          <p role="alert" className="text-danger-fg">
            {checkError}
          </p>
        )}
        {steps && (
          <ul className="space-y-2" aria-live="polite">
            {steps.map((s) => (
              <li key={s.name} className="flex items-start justify-between gap-3">
                <span>
                  <span className="font-semibold text-text">{s.name}</span>
                  <span className="block text-text-muted">{s.detail}</span>
                </span>
                <Badge variant={s.ok ? 'success' : 'danger'}>{s.ok ? `Works, ${(s.ms / 1000).toFixed(1)} s` : 'Failed'}</Badge>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="space-y-3">
        <h2 className="text-sm font-bold text-text">Microphone and speaker test</h2>
        <p className="text-text-muted">
          Records 4 seconds and plays them back. This tests the computer, not the audio of a phone call.
        </p>
        <Button size="sm" variant="outline" disabled={mic !== 'idle'} onClick={() => void testMic()}>
          {mic === 'recording' ? 'Speak now' : mic === 'playing' ? 'Playing back' : 'Test microphone'}
        </Button>
        {mic === 'recording' && (
          <div className="h-1.5 w-40 overflow-hidden rounded-full bg-bg-muted" aria-hidden="true">
            <div className="h-full bg-primary" style={{ width: `${Math.min(100, level * 200)}%` }} />
          </div>
        )}
        {micResult && (
          <p aria-live="polite" className="text-text">
            {micResult}
          </p>
        )}
      </div>
    </Card>
  );
}

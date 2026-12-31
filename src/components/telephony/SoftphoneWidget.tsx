import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Delete,
  Grid3X3,
  Lock,
  Mic,
  MicOff,
  Minimize2,
  Pause,
  Phone,
  PhoneForwarded,
  PhoneIncoming,
  PhoneOff,
  Play,
  RotateCcw,
  Signal,
  Volume2,
  X,
} from 'lucide-react';
import { Badge, Button, Card } from '@/components/ui/Primitives';
import { ApiError, apiFetch } from '@/services/api';
import { getSocket } from '@/services/socket';
import {
  acquireSelectedMicStream,
  applyAudioOutputDevice,
  sendWebRtcDtmf,
  setVobizMicDevice,
  startSipRegistration,
  stopLocalMediaStream,
  stopSipRegistration,
} from '@/services/sipClient';
import {
  normalizePhoneToE164,
  TelephonyCall,
  useTelephonyStore,
  VobizNumberOption,
} from '@/store/useTelephonyStore';
import { useUsbIvrStore } from '@/store/useUsbIvrStore';
import { ProviderSwitch, UsbIncomingPopup, UsbIvrPanel } from './UsbIvrPanel';
import { useAppMode } from '@/hooks/useAppMode';
import { useAuthStore } from '@/store/useAuthStore';
import { useUIStore } from '@/store/useUIStore';
import { formatCurrency } from '@/lib/utils';

const DIAL_KEYS: { digit: string; sub?: string }[] = [
  { digit: '1' },
  { digit: '2', sub: 'ABC' },
  { digit: '3', sub: 'DEF' },
  { digit: '4', sub: 'GHI' },
  { digit: '5', sub: 'JKL' },
  { digit: '6', sub: 'MNO' },
  { digit: '7', sub: 'PQRS' },
  { digit: '8', sub: 'TUV' },
  { digit: '9', sub: 'WXYZ' },
  { digit: '*' },
  { digit: '0', sub: '+' },
  { digit: '#' },
];

const MIC_STORAGE_KEY = 'solvance_mic_device_id';
const SPEAKER_STORAGE_KEY = 'solvance_speaker_device_id';

export function SoftphoneWidget() {
  const { isMobileApp } = useAppMode();
  const userId = useAuthStore((s) => s.user?.id || null);
  const authState = useAuthStore((s) => s.authState);
  const isSessionActive =
    Boolean(userId) &&
    (authState === 'authenticated' || authState === 'refreshing' || authState === 'disconnected');
  const addToast = useUIStore((s) => s.addToast);

  const {
    providerMode,
    sipStatus,
    sipError,
    micPermission,
    softphoneOpen,
    dialInFlight,
    activeCall,
    incomingCall,
    wrapUpCall,
    callerId,
    assignedMobileNumber,
    canEditCallerId,
    dialMode,
    numbers,
    muted,
    onHold,
    setSoftphoneOpen,
    setSipStatus,
    setMicPermission,
    setConfig,
    setCallerId,
    setActiveCall,
    setIncomingCall,
    setWrapUpCall,
    setMuted,
    setOnHold,
    setCallStatusOverride,
    dialOutbound,
    hangupActiveCall,
    answerIncomingCall,
    rejectIncomingCall,
  } = useTelephonyStore();

  const usbSelected = useUsbIvrStore((s) => s.provider === 'usb_ivr');
  const usbAvailable = useUsbIvrStore((s) => Boolean(s.overview?.usbAvailable));
  const usbConnected = useUsbIvrStore((s) => s.connection === 'connected');

  useEffect(() => {
    if (!isSessionActive) return;
    const { loadOverview, reset } = useUsbIvrStore.getState();
    void loadOverview().catch(() => undefined);
    return () => void reset();
  }, [isSessionActive, userId]);

  const [dialInput, setDialInput] = useState('');
  const [dialError, setDialError] = useState<string | null>(null);
  const [dncPrompt, setDncPrompt] = useState<{ canOverride: boolean } | null>(null);
  const [dncOverrideReason, setDncOverrideReason] = useState('');
  const [dtmfOpen, setDtmfOpen] = useState(false);
  const [micLevelPct, setMicLevelPct] = useState(0);
  const [transferOpen, setTransferOpen] = useState(false);
  const [transferTarget, setTransferTarget] = useState('');
  const [transferMode, setTransferMode] = useState<'blind' | 'attended'>('blind');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [quickNote, setQuickNote] = useState('');
  const [inputDevices, setInputDevices] = useState<MediaDeviceInfo[]>([]);
  const [outputDevices, setOutputDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedMic, setSelectedMic] = useState(() => localStorage.getItem(MIC_STORAGE_KEY) || '');
  const [selectedSpeaker, setSelectedSpeaker] = useState(
    () => localStorage.getItem(SPEAKER_STORAGE_KEY) || '',
  );
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const retryCountRef = useRef(0);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastEndpointRef = useRef<{ username: string; password: string } | null>(null);
  const registerRef = useRef<((username: string, password: string) => void) | null>(null);
  const dialLockRef = useRef(false);
  const [reconnecting, setReconnecting] = useState(false);

  const refreshAudioDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devs = await navigator.mediaDevices.enumerateDevices();
      const inputs = devs.filter((d) => d.kind === 'audioinput');
      const outputs = devs.filter((d) => d.kind === 'audiooutput');
      setInputDevices(inputs);
      setOutputDevices(outputs);
      setSelectedMic((prev) => {
        if (prev && inputs.some((d) => d.deviceId === prev)) return prev;
        return inputs[0]?.deviceId || '';
      });
      setSelectedSpeaker((prev) => {
        if (prev && outputs.some((d) => d.deviceId === prev)) return prev;
        return outputs[0]?.deviceId || '';
      });
    } catch {
      // ignore enumeration errors
    }
  }, []);

  // Wrap-up state (disposition starts blank — never defaulted to PTP; remarks optional)
  const [wrapDisp, setWrapDisp] = useState('');
  const [wrapNotes, setWrapNotes] = useState('');
  const [wrapAnswered, setWrapAnswered] = useState<'' | 'yes' | 'no'>('');
  const [wrapError, setWrapError] = useState<string | null>(null);
  const [wrapNextDate, setWrapNextDate] = useState(
    new Date(Date.now() + 86400000).toISOString().slice(0, 10),
  );

  useEffect(() => {
    if (!wrapUpCall) return;
    if (wrapUpCall.disposition) {
      setWrapDisp(wrapUpCall.disposition);
    } else if (wrapUpCall.status === 'busy') {
      setWrapDisp('BUSY');
    } else if (wrapUpCall.status === 'no_answer' || wrapUpCall.status === 'no-answer' || wrapUpCall.status === 'missed') {
      setWrapDisp('NO_ANSWER');
    } else {
      setWrapDisp('');
    }
    setWrapNotes('');
    setWrapAnswered('');
    setWrapError(null);
  }, [wrapUpCall]);

  // Initialize softphone config, vobiz-webrtc-sdk registration & recover active calls on refresh.
  // Skipped while USB IVR is selected so that Vobiz stays disconnected.
  useEffect(() => {
    if (!isSessionActive || usbSelected) return;
    let mounted = true;

    const syncWebRtcState = (
      action: 'ringing' | 'connected' | 'ended' | 'failed',
      statusReason?: string,
      vobizCallUuid?: string,
    ) => {
      const current = useTelephonyStore.getState().activeCall;
      if (!current) return;
      void apiFetch<{ call: TelephonyCall }>('/telephony/calls/webrtc-session', {
        method: 'POST',
        body: JSON.stringify({
          action,
          callUuid: current.callUuid,
          ...(vobizCallUuid ? { vobizCallUuid } : {}),
          statusReason,
        }),
      })
        .then((res) => {
          if (!res.call) return;
          if (action === 'ringing' || action === 'connected') {
            setActiveCall(res.call);
          } else {
            setActiveCall(null);
            setWrapUpCall(res.call);
            setCallStatusOverride('Wrap-up');
          }
        })
        .catch(() => undefined);
    };

    const init = async () => {
      try {
        const cfg = await apiFetch<{
          providerMode: 'vobiz' | 'unconfigured';
          wssUrl: string;
          endpoint: { username: string; password: string; sipUri: string } | null;
          numbers: VobizNumberOption[];
          assignedMobileNumber?: string | null;
          canEditCallerId?: boolean;
          dialMode?: 'live' | 'test';
          walletBalanceInr: number;
          compliance: { lowWalletWarningInr: number; dialMode?: 'live' | 'test' };
        }>('/telephony/softphone-config');
        if (!mounted) return;
        setConfig({
          providerMode: cfg.providerMode,
          numbers: cfg.numbers,
          assignedMobileNumber: cfg.assignedMobileNumber,
          canEditCallerId: cfg.canEditCallerId,
          dialMode: cfg.dialMode || cfg.compliance?.dialMode || 'live',
          walletBalanceInr: cfg.walletBalanceInr,
          lowWalletWarningInr: cfg.compliance?.lowWalletWarningInr,
        });

        const registerEndpoint = (username: string, password: string) => {
          startSipRegistration({
            username,
            password,
            onState: (st, err) => {
              if (!mounted) return;
              setSipStatus(st, err || null);
              if (st === 'registered') {
                retryCountRef.current = 0;
                setReconnecting(false);
              } else if (
                st === 'error' &&
                retryCountRef.current < 3 &&
                lastEndpointRef.current &&
                !err?.toLowerCase().includes('denied')
              ) {
                retryCountRef.current += 1;
                setReconnecting(true);
                if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
                const delayMs = retryCountRef.current * 3000;
                retryTimerRef.current = setTimeout(() => {
                  if (mounted && lastEndpointRef.current) {
                    registerEndpoint(
                      lastEndpointRef.current.username,
                      lastEndpointRef.current.password,
                    );
                  }
                }, delayMs);
              } else if (st === 'error') {
                setReconnecting(false);
              }
              if (st === 'registered' || st === 'unregistered' || st === 'error') {
                void apiFetch('/telephony/softphone/registration', {
                  method: 'POST',
                  body: JSON.stringify({
                    registered: st === 'registered',
                    username,
                  }),
                }).catch(() => undefined);
              }
            },
            onIncomingCall: (inc) => {
              if (!mounted) return;
              setIncomingCall({
                id: `inc-${Date.now()}`,
                callUuid: inc.callUuid,
                source: 'inbound',
                direction: 'inbound',
                from: inc.callerId || 'Unknown',
                to: useTelephonyStore.getState().callerId || '',
                maskedFrom: inc.callerId || 'Unknown',
                maskedTo: useTelephonyStore.getState().callerId || '',
                customerName: inc.callerName || 'Incoming Caller',
                status: 'ringing',
                startedAt: new Date().toISOString(),
                durationSec: 0,
                billsec: 0,
                costInr: 0,
                recordingReady: false,
              });
            },
            onCallRinging: (info) => syncWebRtcState('ringing', undefined, info?.callUuid),
            onCallConnected: (info) => {
              void applyAudioOutputDevice(
                remoteAudioRef.current,
                localStorage.getItem(SPEAKER_STORAGE_KEY) || undefined,
              );
              syncWebRtcState('connected', undefined, info?.callUuid);
            },
            onCallTerminated: (info) => {
              syncWebRtcState('ended', info?.reason, info?.callUuid);
            },
            onCallFailed: (reason) => {
              syncWebRtcState('failed', reason);
            },
          });
        };

        registerRef.current = registerEndpoint;

        if (cfg.endpoint?.username && cfg.endpoint?.password) {
          lastEndpointRef.current = {
            username: cfg.endpoint.username,
            password: cfg.endpoint.password,
          };
          retryCountRef.current = 0;
          registerEndpoint(cfg.endpoint.username, cfg.endpoint.password);
        } else {
          setSipStatus('unregistered', 'No VOBIZ SIP endpoint assigned');
        }

        // Do NOT automatically resume previous outgoing calls on login/refresh.
        // WebRTC initialization establishes connectivity only; calls must start via explicit user action.
      } catch {
        setSipStatus('error', 'Failed to load softphone configuration');
      }

      await refreshAudioDevices();
      if (navigator.permissions?.query) {
        try {
          const res = await navigator.permissions.query({ name: 'microphone' as PermissionName });
          if (mounted && (res.state === 'granted' || res.state === 'denied' || res.state === 'prompt')) {
            setMicPermission(res.state);
          }
        } catch {
          // ignore
        }
      }
    };

    void init();
    const mediaDevices = navigator.mediaDevices;
    const handleDeviceChange = () => {
      void refreshAudioDevices();
    };
    mediaDevices?.addEventListener?.('devicechange', handleDeviceChange);
    return () => {
      mounted = false;
      registerRef.current = null;
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      mediaDevices?.removeEventListener?.('devicechange', handleDeviceChange);
      stopSipRegistration();
    };
  }, [isSessionActive, usbSelected, userId, refreshAudioDevices, setConfig, setSipStatus, setActiveCall, setIncomingCall, setWrapUpCall, setCallStatusOverride, setMicPermission]);

  useEffect(() => {
    void applyAudioOutputDevice(remoteAudioRef.current, selectedSpeaker || undefined);
  }, [selectedSpeaker, activeCall]);

  useEffect(() => {
    if (!activeCall) {
      stopLocalMediaStream();
    }
  }, [activeCall]);

  // Socket.IO telephony events
  useEffect(() => {
    if (!isSessionActive) return;
    const socket = getSocket();

    const onIncoming = (call: TelephonyCall) => {
      setIncomingCall(call);
      if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
        new Notification('Incoming Call — Solvance', {
          body: `${call.customerName || 'Unknown Caller'} (${call.maskedFrom})`,
        });
      }
    };

    const onUpdated = (call: TelephonyCall) => {
      const current = useTelephonyStore.getState().activeCall;
      if (current && current.callUuid === call.callUuid) {
        setActiveCall(call);
      }
    };

    const onEnded = (call: TelephonyCall) => {
      const current = useTelephonyStore.getState().activeCall;
      if (current && current.callUuid === call.callUuid) {
        setActiveCall(null);
        setWrapUpCall(call);
        setCallStatusOverride('Wrap-up');
      }
    };

    const onRecordingReady = () => {
      addToast({ title: 'Call recording ready', variant: 'default' });
    };

    socket.on('call:incoming', onIncoming);
    socket.on('call:updated', onUpdated);
    socket.on('call:ended', onEnded);
    socket.on('call:recording_ready', onRecordingReady);

    return () => {
      socket.off('call:incoming', onIncoming);
      socket.off('call:updated', onUpdated);
      socket.off('call:ended', onEnded);
      socket.off('call:recording_ready', onRecordingReady);
    };
  }, [isSessionActive, userId, setIncomingCall, setActiveCall, setWrapUpCall, setCallStatusOverride, addToast]);

  // Live call timer
  useEffect(() => {
    if (!activeCall) {
      setElapsedSec(0);
      return;
    }
    const base = activeCall.answeredAt ? Date.parse(activeCall.answeredAt) : Date.parse(activeCall.startedAt);
    const interval = setInterval(() => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - base) / 1000)));
    }, 1000);
    return () => clearInterval(interval);
  }, [activeCall]);

  const formatTimer = (sec: number) => {
    const m = String(Math.floor(sec / 60)).padStart(2, '0');
    const s = String(sec % 60).padStart(2, '0');
    return `${m}:${s}`;
  };

  // Live mic level meter while active call stream is running
  useEffect(() => {
    if (!activeCall || muted) {
      setMicLevelPct(0);
      return;
    }
    let cancelled = false;
    let rafId = 0;
    let ctx: AudioContext | null = null;
    let stream: MediaStream | null = null;
    const startMeter = async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: selectedMic ? { deviceId: { exact: selectedMic } } : true });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        ctx = new AudioCtx();
        const src = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 128;
        src.connect(analyser);
        const data = new Uint8Array(analyser.frequencyBinCount);
        const loop = () => {
          if (cancelled) return;
          analyser.getByteTimeDomainData(data);
          let peak = 0;
          for (let i = 0; i < data.length; i++) {
            const amp = Math.abs(data[i] - 128) / 128;
            if (amp > peak) peak = amp;
          }
          setMicLevelPct(Math.min(100, Math.round(peak * 190)));
          rafId = requestAnimationFrame(loop);
        };
        rafId = requestAnimationFrame(loop);
      } catch {
        // Ignore meter error when mic unavailable
      }
    };
    void startMeter();
    return () => {
      cancelled = true;
      if (rafId) cancelAnimationFrame(rafId);
      stream?.getTracks().forEach((t) => t.stop());
      void ctx?.close();
    };
  }, [activeCall, muted, selectedMic]);

  const isDialNumberValid = Boolean(normalizePhoneToE164(dialInput));

  const handleDial = async (overrideReason?: string) => {
    if (dialLockRef.current || dialInFlight || activeCall) return;
    const normalized = normalizePhoneToE164(dialInput);
    if (!normalized) {
      setDialError('Enter a valid 10-digit Indian mobile/landline, 0-prefix, or +91 E.164 number.');
      return;
    }
    dialLockRef.current = true;
    setDialError(null);
    if (!overrideReason) setDncPrompt(null);
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        await ctx.resume().catch(() => undefined);
        await ctx.close().catch(() => undefined);
      }
      await acquireSelectedMicStream(selectedMic || undefined);
      await dialOutbound({
        to: normalized,
        ...(overrideReason ? { dncOverrideReason: overrideReason } : {}),
      });
      setDncPrompt(null);
      setDncOverrideReason('');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Call blocked';
      setDialError(msg);
      if (err instanceof ApiError && err.code === 'DNC_WARNING') {
        setDncPrompt({ canOverride: Boolean(err.canOverride) });
      }
    } finally {
      dialLockRef.current = false;
    }
  };

  const handleToggleHold = async () => {
    if (!activeCall) return;
    const next = !onHold;
    setOnHold(next);
    await apiFetch(`/telephony/calls/${encodeURIComponent(activeCall.callUuid)}/hold`, {
      method: 'POST',
      body: JSON.stringify({ onHold: next }),
    });
  };

  const handleSendDtmf = async (digit: string) => {
    if (activeCall) {
      if (activeCall.source === 'webrtc' || activeCall.callUuid.startsWith('webrtc-')) {
        sendWebRtcDtmf(digit);
      } else {
        await apiFetch(`/telephony/calls/${encodeURIComponent(activeCall.callUuid)}/dtmf`, {
          method: 'POST',
          body: JSON.stringify({ digits: digit }),
        });
      }
    } else {
      setDialInput((prev) => `${prev}${digit}`);
    }
  };

  const handleTransfer = async () => {
    if (!activeCall || !transferTarget.trim()) return;
    await apiFetch(`/telephony/calls/${encodeURIComponent(activeCall.callUuid)}/transfer`, {
      method: 'POST',
      body: JSON.stringify({ target: transferTarget.trim(), mode: transferMode }),
    });
    addToast({ title: `Call transferred (${transferMode})`, variant: 'success' });
    setTransferOpen(false);
    if (transferMode === 'blind') {
      setActiveCall(null);
      setWrapUpCall(activeCall);
      setCallStatusOverride('Wrap-up');
    }
  };

  const handleQuickNote = async () => {
    if (!activeCall?.accountId || !quickNote.trim()) return;
    await apiFetch(`/accounts/${activeCall.accountId}/notes`, {
      method: 'POST',
      body: JSON.stringify({ content: quickNote.trim() }),
    });
    setQuickNote('');
    addToast({ title: 'Note saved to account', variant: 'success' });
  };

  const handleSaveWrapUp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!wrapUpCall) return;
    if (!wrapDisp) {
      setWrapError('Please select a call disposition.');
      return;
    }
    setWrapError(null);
    await apiFetch(`/telephony/calls/${encodeURIComponent(wrapUpCall.callUuid)}/wrapup`, {
      method: 'POST',
      body: JSON.stringify({
        disposition: wrapDisp,
        notes: wrapNotes.trim(),
        nextActionDate: wrapNextDate,
        ...(wrapUpCall.source === 'usb_ivr' && wrapAnswered ? { answered: wrapAnswered === 'yes' } : {}),
      }),
    });
    setWrapUpCall(null);
    setWrapNotes('');
    setCallStatusOverride(null);
    addToast({ title: 'Call wrap-up saved', description: 'Dashboard KPIs & call log updated.', variant: 'success' });
  };

  if (!isSessionActive) return null;

  return (
    <>
      <UsbIncomingPopup />
      {/* Incoming Call Screen-Pop Modal */}
      {incomingCall && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Incoming call"
          className="fixed right-4 top-20 z-50 w-80 rounded-card border border-primary bg-bg-surface p-4 text-text shadow-elevated ring-2 ring-primary ring-offset-2 ring-offset-bg"
        >
          <div className="flex items-center justify-between">
            <Badge variant="success">
              <PhoneIncoming className="h-3.5 w-3.5 animate-bounce" />
              Incoming Call
            </Badge>
            <span className="text-[11px] text-text-muted">{incomingCall.maskedFrom}</span>
          </div>

          <div className="mt-3">
            <p className="text-base font-bold text-text">{incomingCall.customerName || 'Unknown Caller'}</p>
            {incomingCall.accountNumber ? (
              <p className="text-xs text-text-muted">
                {incomingCall.accountNumber} • Overdue{' '}
                <span className="font-semibold text-primary">
                  {formatCurrency(incomingCall.overdueAmount || 0)}
                </span>
              </p>
            ) : (
              <div className="mt-1 flex items-center justify-between gap-2">
                <p className="text-xs text-primary">Unmatched caller</p>
                <button
                  type="button"
                  onClick={async () => {
                    await apiFetch('/telephony/leads', {
                      method: 'POST',
                      body: JSON.stringify({
                        customerName: `Lead ${incomingCall.maskedFrom}`,
                        phone: incomingCall.from,
                      }),
                    });
                    addToast({ title: 'Lead created from incoming caller', variant: 'success' });
                  }}
                  className="text-[11px] font-semibold text-primary hover:underline"
                >
                  + Create Lead
                </button>
              </div>
            )}
          </div>

          <div className="mt-4 flex gap-2">
            <Button
              variant="primary"
              className="flex-1"
              onClick={async () => {
                await acquireSelectedMicStream(selectedMic || undefined);
                await answerIncomingCall();
              }}
            >
              <Phone className="h-4 w-4" />
              Answer
            </Button>
            <Button variant="danger" className="flex-1" onClick={() => void rejectIncomingCall()}>
              <PhoneOff className="h-4 w-4" />
              Reject
            </Button>
          </div>
        </div>
      )}

      {/* Required After-Call Wrap-Up Modal */}
      {wrapUpCall && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="After-call wrap-up"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--backdrop)] p-4 backdrop-blur-sm"
        >
          <Card className="w-full max-w-md p-6 shadow-elevated">
            <h2 className="text-lg font-bold text-text">After-Call Wrap-Up (Required)</h2>
            <p className="mt-1 text-xs text-text-muted">
              {wrapUpCall.customerName ||
                (wrapUpCall.source === 'usb_ivr' ? wrapUpCall.maskedFrom : wrapUpCall.maskedTo)}{' '}
              • {wrapUpCall.accountNumber || 'Lead'}
              {wrapUpCall.simulated && ' • Simulation, not saved'}
            </p>

            <form onSubmit={handleSaveWrapUp} className="mt-4 space-y-3">
              {wrapUpCall.source === 'usb_ivr' && (
                <div>
                  <label htmlFor="usb-answered" className="mb-1 block text-xs font-medium text-text-muted">
                    Was the call answered? The device cannot tell.
                  </label>
                  <select
                    id="usb-answered"
                    value={wrapAnswered}
                    onChange={(e) => setWrapAnswered(e.target.value as '' | 'yes' | 'no')}
                    className="min-h-[42px] w-full rounded-control border border-border bg-bg-surface px-3 text-sm"
                  >
                    <option value="">Not sure</option>
                    <option value="yes">Yes, answered</option>
                    <option value="no">No, missed</option>
                  </select>
                </div>
              )}
              <div>
                <label className="mb-1 block text-xs font-medium text-text-muted">Disposition Code</label>
                <select
                  aria-label="Wrap-up disposition"
                  value={wrapDisp}
                  onChange={(e) => {
                    setWrapDisp(e.target.value);
                    if (wrapError) setWrapError(null);
                  }}
                  className="min-h-[42px] w-full rounded-control border border-border bg-bg-surface px-3 text-sm"
                >
                  <option value="">Select Disposition...</option>
                  <option value="PTP">PTP — Promise to Pay</option>
                  <option value="CBK">CBK — Callback Scheduled</option>
                  <option value="PAID">PAID — Payment Confirmed</option>
                  <option value="NO_ANSWER">No Answer</option>
                  <option value="BUSY">Busy</option>
                  <option value="WRONG_NUMBER">Wrong Number</option>
                  <option value="REFUSED">Refused to Pay</option>
                  <option value="NOT_REACHABLE">Not Reachable</option>
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-text-muted">Next Action Date</label>
                <input
                  type="date"
                  value={wrapNextDate}
                  onChange={(e) => setWrapNextDate(e.target.value)}
                  className="min-h-[42px] w-full rounded-control border border-border bg-bg-surface px-3 text-sm"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-text-muted">
                  Call Remarks <span className="text-text-placeholder">(Optional)</span>
                </label>
                <textarea
                  rows={3}
                  placeholder="Optional call remark..."
                  value={wrapNotes}
                  onChange={(e) => {
                    setWrapNotes(e.target.value);
                    if (wrapError) setWrapError(null);
                  }}
                  className={`w-full rounded-control border bg-bg-surface p-2.5 text-sm ${
                    wrapError ? 'border-danger ring-1 ring-danger' : 'border-border'
                  }`}
                />
                {wrapError && (
                  <p role="alert" className="mt-1 text-xs font-medium text-danger-fg">
                    {wrapError}
                  </p>
                )}
              </div>

              <div className="flex gap-2">
                <Button type="submit" className="flex-1">
                  Save Wrap-Up &amp; Return Available
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setWrapUpCall(null);
                    setCallStatusOverride(null);
                  }}
                >
                  Skip
                </Button>
              </div>
            </form>
          </Card>
        </div>
      )}

      {/* Dockable Softphone Widget — Obsidian Header + Clean White Keypad + Violet CTA */}
      {!softphoneOpen ? (
        isMobileApp ? null : (
        <button
          type="button"
          data-tour="softphone-trigger"
          onClick={() => setSoftphoneOpen(true)}
          aria-label="Open softphone"
          className="fixed bottom-5 right-5 z-40 flex h-13 items-center gap-2.5 rounded-full border border-[#0B2A2F] bg-[#0B2A2F] py-2 pl-2.5 pr-4 text-sm font-semibold text-white shadow-elevated transition-transform duration-150 ease-in-out hover:scale-105"
        >
          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-primary text-white">
            <Phone className="h-4 w-4" />
          </span>
          <span className="hidden sm:inline">{usbSelected ? 'USB IVR' : 'Softphone'}</span>
          <span
            className={`h-2.5 w-2.5 rounded-full ${
              (usbSelected ? usbConnected : sipStatus === 'registered')
                ? 'bg-[var(--ptp)]'
                : !usbSelected && sipStatus === 'error'
                  ? 'bg-red-500'
                  : usbSelected || sipStatus === 'unregistered'
                    ? 'bg-slate-400'
                    : 'bg-amber-400'
            }`}
          />
        </button>
        )
      ) : (
        <Card
          data-tour="softphone-trigger"
          style={
            isMobileApp
              ? {
                  paddingTop: 'env(safe-area-inset-top)',
                  paddingBottom: 'env(safe-area-inset-bottom)',
                }
              : undefined
          }
          className={
            isMobileApp
              ? 'fixed inset-0 z-50 flex flex-col rounded-none border-0 bg-bg-surface text-text overflow-hidden'
              : 'fixed bottom-4 right-4 z-40 flex max-h-[calc(100dvh-2rem)] w-[368px] max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-2xl border border-border bg-bg-surface text-text shadow-elevated'
          }
        >
          {/* Dark Obsidian Header */}
          <div className="shrink-0 bg-navy-900 px-4 py-3.5 text-white">
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-navy-800 text-brand ring-1 ring-white/10">
                  <Phone className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <p className="truncate text-[13px] font-bold leading-tight text-white">
                      Solvance Softphone
                    </p>
                    {dialMode === 'test' && (
                      <span className="shrink-0 rounded border border-amber-400/40 bg-amber-400/20 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-amber-300">
                        Test
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-[10px] font-medium text-slate-400">
                    {usbSelected ? 'Physical SIM (USB IVR)' : 'VoBiz WebRTC'}
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {!usbSelected && (sipStatus === 'error' || sipStatus === 'unregistered') && lastEndpointRef.current && (
                  <button
                    type="button"
                    aria-label="Reconnect softphone"
                    title="Reconnect VoBiz WebRTC"
                    onClick={() => {
                      if (!lastEndpointRef.current) return;
                      retryCountRef.current = 0;
                      setReconnecting(false);
                      if (registerRef.current) {
                        registerRef.current(
                          lastEndpointRef.current.username,
                          lastEndpointRef.current.password,
                        );
                      } else {
                        startSipRegistration({
                          username: lastEndpointRef.current.username,
                          password: lastEndpointRef.current.password,
                          onState: (st, err) => setSipStatus(st, err || null),
                        });
                      }
                    }}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/15 bg-navy-800 px-2 text-[10px] font-semibold text-white transition-colors hover:bg-white/10"
                  >
                    <RotateCcw className="h-3 w-3" />
                    Retry
                  </button>
                )}
                <button
                  type="button"
                  aria-label="Minimize softphone"
                  onClick={() => setSoftphoneOpen(false)}
                  className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-navy-800 text-slate-300 transition-colors hover:bg-white/10 hover:text-white"
                >
                  <Minimize2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {(usbAvailable || usbSelected) && <ProviderSwitch disabled={Boolean(activeCall)} />}
            {!usbSelected && <div className="mt-2.5 flex items-center justify-between gap-2">
              <span
                title={sipError || sipStatus}
                className={`inline-flex max-w-full items-center gap-1.5 rounded-full border border-white/10 bg-navy-800/90 px-2.5 py-1 text-[11px] font-medium ${
                  sipStatus === 'registered'
                    ? 'text-emerald-400'
                    : sipStatus === 'error'
                      ? 'text-red-400'
                      : sipStatus === 'unregistered'
                        ? 'text-slate-300'
                        : 'text-amber-300'
                }`}
              >
                <span
                  className={`h-2 w-2 shrink-0 rounded-full ${
                    sipStatus === 'registered'
                      ? 'bg-emerald-400'
                      : sipStatus === 'error'
                        ? 'bg-red-500'
                        : sipStatus === 'unregistered'
                          ? 'bg-slate-400'
                          : 'bg-amber-400'
                  }`}
                />
                <span className="truncate">
                  {activeCall
                    ? onHold
                      ? 'On Hold'
                      : activeCall.status === 'ringing' || activeCall.status === 'initiating'
                        ? activeCall.status === 'initiating'
                          ? 'Dialing...'
                          : 'Ringing...'
                        : 'Call Connected'
                    : providerMode === 'unconfigured'
                      ? 'Not Configured'
                      : micPermission === 'denied'
                        ? 'Mic Permission Required'
                        : reconnecting
                          ? 'Reconnecting...'
                          : sipStatus === 'registered'
                            ? 'Ready to Call'
                            : sipStatus === 'error'
                              ? sipError?.toLowerCase().includes('login') || sipError?.toLowerCase().includes('auth')
                                ? 'Authentication Failed'
                                : 'Connection Failed'
                              : sipStatus === 'unregistered'
                                ? 'Disconnected'
                                : 'Connecting...'}
                </span>
              </span>
              {activeCall && (
                <span className="inline-flex shrink-0 items-center gap-1 text-[10px] font-medium text-emerald-400">
                  <Signal className="h-3 w-3" /> HD Audio
                </span>
              )}
            </div>}
          </div>

          <div
            className={
              isMobileApp
                ? 'flex flex-1 flex-col overflow-y-auto p-4 text-xs'
                : 'flex flex-1 flex-col overflow-y-auto p-4 text-xs'
            }
          >
            {usbSelected ? (
              <UsbIvrPanel />
            ) : activeCall ? (
              /* Active Call Controls */
              <div className="flex flex-1 flex-col justify-between gap-4">
                <div className="space-y-4">
                  <div className="rounded-xl border border-border bg-bg p-4 text-center">
                    <div className="mx-auto mb-2.5 flex h-12 w-12 items-center justify-center rounded-full bg-primary-soft text-base font-bold text-primary">
                      {(activeCall.customerName && !activeCall.customerName.includes('TEST')
                        ? activeCall.customerName
                        : activeCall.maskedTo
                      )
                        .slice(0, 2)
                        .toUpperCase()}
                    </div>
                    <p className="truncate text-base font-bold text-text">
                      {activeCall.customerName && !activeCall.customerName.includes('TEST')
                        ? activeCall.customerName
                        : activeCall.maskedTo}
                    </p>
                    <p className="mt-0.5 truncate text-[11px] text-text-muted">
                      {activeCall.accountNumber && !activeCall.accountNumber.includes('TEST')
                        ? activeCall.accountNumber
                        : activeCall.callUuid.slice(0, 12)}{' '}
                      • <span className="capitalize">{activeCall.status.replace(/[-_]/g, ' ')}</span>
                    </p>
                    <p className="mt-3 font-mono text-2xl font-bold tabular-nums tracking-tight text-primary">
                      {formatTimer(elapsedSec)}
                    </p>
                    <div className="mt-3 flex items-center gap-2 px-2">
                      <Mic className="h-3.5 w-3.5 shrink-0 text-text-muted" />
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-bg-muted">
                        <div
                          className="h-full bg-emerald-500 transition-all duration-75"
                          style={{ width: `${micLevelPct}%` }}
                        />
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-4 gap-2">
                    <button
                      type="button"
                      onClick={() => setMuted(!muted)}
                      aria-label="Toggle mute"
                      className={`flex flex-col items-center justify-center gap-1.5 rounded-xl border py-3 text-[10px] font-semibold transition-colors ${
                        muted
                          ? 'border-primary bg-primary-soft text-primary'
                          : 'border-border bg-bg-surface text-text hover:bg-bg-muted'
                      }`}
                    >
                      {muted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                      <span>{muted ? 'Unmute' : 'Mute'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleToggleHold()}
                      aria-label="Toggle hold"
                      className={`flex flex-col items-center justify-center gap-1.5 rounded-xl border py-3 text-[10px] font-semibold transition-colors ${
                        onHold
                          ? 'border-primary bg-primary-soft text-primary'
                          : 'border-border bg-bg-surface text-text hover:bg-bg-muted'
                      }`}
                    >
                      {onHold ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
                      <span>{onHold ? 'Resume' : 'Hold'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDtmfOpen((v) => !v)}
                      aria-label="DTMF keypad"
                      className={`flex flex-col items-center justify-center gap-1.5 rounded-xl border py-3 text-[10px] font-semibold transition-colors ${
                        dtmfOpen
                          ? 'border-primary bg-primary-soft text-primary'
                          : 'border-border bg-bg-surface text-text hover:bg-bg-muted'
                      }`}
                    >
                      <Grid3X3 className="h-4 w-4" />
                      <span>Keypad</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setTransferOpen((v) => !v)}
                      aria-label="Transfer call"
                      className={`flex flex-col items-center justify-center gap-1.5 rounded-xl border py-3 text-[10px] font-semibold transition-colors ${
                        transferOpen
                          ? 'border-primary bg-primary-soft text-primary'
                          : 'border-border bg-bg-surface text-text hover:bg-bg-muted'
                      }`}
                    >
                      <PhoneForwarded className="h-4 w-4" />
                      <span>Transfer</span>
                    </button>
                  </div>

                  {dtmfOpen && (
                    <div className="grid grid-cols-3 gap-2 rounded-xl border border-border bg-bg p-2.5">
                      {DIAL_KEYS.map(({ digit, sub }) => (
                        <button
                          key={digit}
                          type="button"
                          onClick={() => void handleSendDtmf(digit)}
                          className="flex h-11 flex-col items-center justify-center rounded-xl border border-border bg-bg-surface font-semibold text-text shadow-2xs transition-colors hover:bg-bg-muted active:scale-[0.98]"
                        >
                          <span className="text-sm leading-none">{digit}</span>
                          {sub && (
                            <span className="mt-0.5 text-[9px] font-semibold tracking-wider text-text-placeholder">
                              {sub}
                            </span>
                          )}
                        </button>
                      ))}
                    </div>
                  )}

                  {transferOpen && (
                    <div className="space-y-2 rounded-xl border border-border bg-bg p-3">
                      <input
                        type="text"
                        placeholder="Target SIP / phone..."
                        value={transferTarget}
                        onChange={(e) => setTransferTarget(e.target.value)}
                        className="min-h-[38px] w-full rounded-lg border border-border bg-bg-surface px-3 text-xs text-text focus:border-primary focus:outline-none"
                      />
                      <div className="flex gap-2">
                        <select
                          value={transferMode}
                          onChange={(e) => setTransferMode(e.target.value as 'blind' | 'attended')}
                          className="min-h-[36px] rounded-lg border border-border bg-bg-surface px-2.5 text-xs text-text"
                        >
                          <option value="blind">Blind</option>
                          <option value="attended">Attended</option>
                        </select>
                        <Button size="sm" className="flex-1" onClick={() => void handleTransfer()}>
                          Transfer
                        </Button>
                      </div>
                    </div>
                  )}

                  {activeCall.accountId && (
                    <div className="flex gap-2">
                      <input
                        type="text"
                        placeholder="Quick in-call note..."
                        value={quickNote}
                        onChange={(e) => setQuickNote(e.target.value)}
                        className="min-h-[38px] flex-1 rounded-lg border border-border bg-bg-muted px-3 text-xs text-text placeholder:text-text-placeholder focus:border-primary focus:outline-none"
                      />
                      <Button variant="outline" size="sm" onClick={() => void handleQuickNote()}>
                        Save
                      </Button>
                    </div>
                  )}
                </div>

                <Button
                  variant="danger"
                  className="min-h-[46px] w-full rounded-xl text-sm font-semibold"
                  onClick={() => void hangupActiveCall()}
                >
                  <PhoneOff className="h-4 w-4" />
                  Hang Up
                </Button>
              </div>
            ) : (
              /* Manual Dial Pad */
              <div className="flex flex-1 flex-col justify-between gap-3.5">
                <div className="space-y-3.5">
                  <div>
                    <label className="mb-1.5 flex items-center justify-between text-[11px] font-semibold text-text-muted">
                      <span>Caller ID</span>
                      {!canEditCallerId && (
                        <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-primary">
                          <Lock className="h-3 w-3" /> Read-Only
                        </span>
                      )}
                    </label>
                    {sipStatus === 'error' && sipError && (
                      <div
                        role="alert"
                        className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-danger/30 bg-danger-soft px-3 py-2 text-[11px] text-danger-fg"
                      >
                        <span className="flex-1 break-words">{sipError}</span>
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              setSipStatus('registering', null);
                              const cfg = await apiFetch<{
                                endpoint: { username: string; password: string } | null;
                              }>('/telephony/softphone-config?reprovision=1');
                              if (cfg.endpoint) {
                                lastEndpointRef.current = {
                                  username: cfg.endpoint.username,
                                  password: cfg.endpoint.password,
                                };
                                retryCountRef.current = 0;
                                if (registerRef.current) {
                                  registerRef.current(
                                    cfg.endpoint.username,
                                    cfg.endpoint.password,
                                  );
                                } else {
                                  startSipRegistration({
                                    username: cfg.endpoint.username,
                                    password: cfg.endpoint.password,
                                    onState: (st, err) => setSipStatus(st, err || null),
                                  });
                                }
                              } else {
                                setSipStatus('unregistered', 'No VOBIZ SIP endpoint assigned');
                              }
                            } catch {
                              setSipStatus('error', 'Retry failed — check server connectivity');
                            }
                          }}
                          className="shrink-0 rounded-md border border-danger/40 bg-white px-2.5 py-1 text-[10px] font-semibold text-danger-fg hover:bg-danger-soft"
                        >
                          Retry
                        </button>
                      </div>
                    )}

                    {canEditCallerId ? (
                      <select
                        aria-label="Caller ID"
                        value={callerId}
                        onChange={(e) => {
                          const val = e.target.value;
                          setCallerId(val);
                          try {
                            const uid = useAuthStore.getState().user?.id || 'default';
                            localStorage.setItem(`solvance_last_caller_id_${uid}`, val);
                          } catch {
                            // ignore storage error
                          }
                        }}
                        className="min-h-[40px] w-full rounded-xl border border-border bg-bg-muted px-3 text-xs font-medium text-text focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                      >
                        <option value="">Select Caller ID...</option>
                        {numbers.map((n) => (
                          <option key={n.id} value={n.number}>
                            {n.label || n.number}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <div className="space-y-1.5">
                        <input
                          type="text"
                          readOnly
                          disabled
                          aria-label="Assigned Mobile Number (Read-Only)"
                          title="To update or change your assigned mobile number, please contact your Super Admin."
                          value={assignedMobileNumber || callerId || 'No mobile number assigned'}
                          className="min-h-[40px] w-full cursor-not-allowed rounded-xl border border-border bg-bg-muted px-3 font-mono text-xs font-semibold text-text-secondary"
                        />
                        <p className="rounded-lg bg-primary-soft px-2.5 py-1.5 text-[10px] font-medium text-primary">
                          To update or change your assigned mobile number, please contact your Super Admin.
                        </p>
                      </div>
                    )}
                  </div>

                  <div className="relative">
                    <input
                      type="tel"
                      value={dialInput}
                      onChange={(e) => setDialInput(e.target.value)}
                      placeholder="Enter 10-digit or +91..."
                      aria-label="Phone number to dial"
                      className="min-h-[50px] w-full rounded-xl border border-border bg-bg-muted px-3.5 pr-16 font-mono text-base font-semibold tabular-nums tracking-wide text-text placeholder:font-sans placeholder:text-sm placeholder:font-normal placeholder:tracking-normal placeholder:text-text-placeholder focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                    />
                    {dialInput && (
                      <div className="absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => setDialInput((prev) => prev.slice(0, -1))}
                          aria-label="Backspace digit"
                          className="flex h-8 w-8 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-bg-surface hover:text-text"
                        >
                          <Delete className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDialInput('')}
                          aria-label="Clear number"
                          className="flex h-8 w-8 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-bg-surface hover:text-text"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </div>
                    )}
                  </div>

                  {dialError && (
                    <div
                      role="alert"
                      className="space-y-2 rounded-xl bg-danger-soft p-2.5 text-[11px] font-medium text-danger-fg"
                    >
                      <p>{dialError}</p>
                      {dncPrompt?.canOverride && (
                        <div className="space-y-1.5 border-t border-danger/20 pt-2">
                          <input
                            type="text"
                            value={dncOverrideReason}
                            onChange={(e) => setDncOverrideReason(e.target.value)}
                            placeholder="Enter Admin override reason (audit logged)..."
                            className="w-full rounded-lg border border-border bg-bg-surface px-2.5 py-1.5 text-[11px] text-text"
                          />
                          <Button
                            size="sm"
                            variant="outline"
                            className="w-full"
                            disabled={dncOverrideReason.trim().length < 3}
                            onClick={() => void handleDial(dncOverrideReason.trim())}
                          >
                            Override DND &amp; Dial
                          </Button>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="grid grid-cols-3 gap-2.5">
                    {DIAL_KEYS.map(({ digit, sub }) => (
                      <button
                        key={digit}
                        type="button"
                        onClick={() => setDialInput((prev) => `${prev}${digit}`)}
                        className={
                          isMobileApp
                            ? 'flex min-h-[60px] flex-col items-center justify-center rounded-2xl border border-border bg-bg-surface font-semibold text-text shadow-2xs transition-all hover:border-primary/40 hover:bg-bg-muted active:scale-95'
                            : 'flex h-12 flex-col items-center justify-center rounded-xl border border-border bg-bg-surface font-semibold text-text shadow-2xs transition-all hover:border-primary/40 hover:bg-bg-muted active:scale-[0.97]'
                        }
                      >
                        <span className="text-base font-bold leading-none">{digit}</span>
                        {sub && (
                          <span className="mt-1 text-[9px] font-semibold tracking-widest text-text-placeholder">
                            {sub}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-3 pt-1">
                  <div className="grid grid-cols-1 gap-2 rounded-xl border border-border bg-bg p-2.5 sm:grid-cols-2">
                    <label className="flex min-w-0 flex-col gap-1">
                      <span className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-text-muted">
                        <Mic className="h-3 w-3 shrink-0" /> Microphone
                      </span>
                      <select
                        aria-label="Microphone input device"
                        value={selectedMic}
                        onChange={(e) => {
                          const val = e.target.value;
                          setSelectedMic(val);
                          localStorage.setItem(MIC_STORAGE_KEY, val);
                          setVobizMicDevice(val || undefined);
                          if (activeCall) {
                            void acquireSelectedMicStream(val || undefined);
                          }
                        }}
                        className="w-full truncate rounded-lg border border-border bg-bg-surface px-2 py-1.5 text-[11px] font-medium text-text focus:border-primary focus:outline-none"
                      >
                        {inputDevices.length === 0 ? (
                          <option value="">Default Microphone</option>
                        ) : (
                          inputDevices.map((d, i) => (
                            <option key={d.deviceId || i} value={d.deviceId}>
                              {d.label || `Microphone ${i + 1}`}
                            </option>
                          ))
                        )}
                      </select>
                    </label>
                    <label className="flex min-w-0 flex-col gap-1">
                      <span className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-text-muted">
                        <Volume2 className="h-3 w-3 shrink-0" /> Speaker
                      </span>
                      <select
                        aria-label="Speaker output device"
                        value={selectedSpeaker}
                        onChange={(e) => {
                          const val = e.target.value;
                          setSelectedSpeaker(val);
                          localStorage.setItem(SPEAKER_STORAGE_KEY, val);
                          void applyAudioOutputDevice(remoteAudioRef.current, val || undefined);
                        }}
                        className="w-full truncate rounded-lg border border-border bg-bg-surface px-2 py-1.5 text-[11px] font-medium text-text focus:border-primary focus:outline-none"
                      >
                        {outputDevices.length === 0 ? (
                          <option value="">Default Speaker</option>
                        ) : (
                          outputDevices.map((d, i) => (
                            <option key={d.deviceId || i} value={d.deviceId}>
                              {d.label || `Speaker ${i + 1}`}
                            </option>
                          ))
                        )}
                      </select>
                    </label>
                  </div>

                  <Button
                    className="min-h-[46px] w-full rounded-xl text-sm font-semibold shadow-sm"
                    onClick={() => void handleDial()}
                    disabled={
                      dialInFlight ||
                      sipStatus !== 'registered' ||
                      !isDialNumberValid ||
                      !(canEditCallerId ? callerId : assignedMobileNumber || callerId)
                    }
                  >
                    <Phone className="h-4 w-4" />
                    {dialInFlight ? 'Connecting...' : 'Call (+91)'}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </Card>
      )}
      <audio id="remoteAudio" ref={remoteAudioRef} autoPlay playsInline className="hidden" />
    </>
  );
}

import { useState } from 'react';
import { PhoneIncoming, Usb } from 'lucide-react';
import { Link } from 'react-router-dom';
import { maskRawLine } from '../../../shared/usb-ivr/protocol';
import { Badge, Button, Card } from '@/components/ui/Primitives';
import { formatCurrency } from '@/lib/utils';
import { isWebSerialSupported } from '@/services/usbSerial';
import { useUIStore } from '@/store/useUIStore';
import { useUsbIvrStore } from '@/store/useUsbIvrStore';

const TAB_LABELS = { vobiz: 'Vobiz', usb_ivr: 'USB IVR', ai: 'AI Agent' };
export type SoftphoneTab = keyof typeof TAB_LABELS;

/** AI calls go through Vobiz, so the AI tab also selects Vobiz. */
export function SoftphoneTabs({
  tabs,
  selected,
  disabled,
  onSelect,
}: {
  tabs: SoftphoneTab[];
  selected: SoftphoneTab;
  disabled: boolean;
  onSelect: (tab: SoftphoneTab) => void;
}) {
  return (
    <div role="group" aria-label="Calling method" className="mt-2.5 grid auto-cols-fr grid-flow-col gap-1 rounded-lg bg-navy-800 p-1">
      {tabs.map((id) => (
        <button
          key={id}
          type="button"
          disabled={disabled}
          aria-pressed={selected === id}
          onClick={() => onSelect(id)}
          className={`min-h-[32px] rounded-md text-[11px] font-semibold transition-colors disabled:opacity-50 ${
            selected === id ? 'bg-primary text-white' : 'text-slate-300 hover:bg-white/10'
          }`}
        >
          {TAB_LABELS[id]}
        </button>
      ))}
    </div>
  );
}

const SIM_NUMBER = '+919800000001';

function SimulationControls() {
  const simulateLine = useUsbIvrStore((s) => s.simulateLine);
  const [eventId, setEventId] = useState('');
  return (
    <div className="space-y-2 rounded-xl border border-warning/40 bg-warning-soft p-3">
      <p className="font-semibold text-warning-fg">Simulation. No real device or call.</p>
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={Boolean(eventId)}
          onClick={() => {
            const id = String(Date.now()).slice(-9);
            setEventId(id);
            simulateLine('BUSY');
            simulateLine(`INUM:${SIM_NUMBER}:${id}`);
          }}
        >
          Incoming call
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!eventId}
          onClick={() => {
            simulateLine('FREE');
            setEventId('');
          }}
        >
          End call
        </Button>
      </div>
    </div>
  );
}

export function UsbIvrPanel() {
  const s = useUsbIvrStore();
  const devices = s.overview?.devices ?? [];
  const [deviceId, setDeviceId] = useState('');
  const selected = devices.find((d) => d.id === deviceId) ?? devices[0];
  const supported = isWebSerialSupported();
  const connected = s.connection === 'connected' || s.connection === 'simulation';
  const caps = s.overview?.capabilities;

  const status = !connected
    ? { label: s.connection === 'connecting' ? 'Connecting...' : 'Disconnected', variant: 'neutral' as const }
    : s.lineStatus === 'busy'
      ? { label: 'Busy', variant: 'warning' as const }
      : s.lineStatus === 'free'
        ? { label: 'Available', variant: 'success' as const }
        : { label: 'Connected, waiting for status', variant: 'info' as const };

  return (
    <div className="space-y-3">
      <div className="rounded-xl border border-border bg-bg p-3">
        <div className="flex items-center justify-between gap-2">
          <p className="flex min-w-0 items-center gap-2 text-sm font-bold text-text">
            <Usb className="h-4 w-4 shrink-0 text-primary" />
            <span className="truncate">{(s.device ?? selected)?.label ?? 'No device assigned'}</span>
          </p>
          <Badge variant={status.variant}>{status.label}</Badge>
        </div>
        {selected && (
          <p className="mt-1.5 text-text-muted">
            SIM: {selected.simOperator || 'Operator not set'}
            {selected.simNumber ? ` • ${selected.simNumber}` : ''}
          </p>
        )}

        {!connected && devices.length > 1 && (
          <select
            aria-label="USB device"
            value={selected?.id}
            onChange={(e) => setDeviceId(e.target.value)}
            className="mt-2 min-h-[40px] w-full rounded-control border border-border bg-bg-surface px-3"
          >
            {devices.map((d) => (
              <option key={d.id} value={d.id}>
                {d.label}
              </option>
            ))}
          </select>
        )}

        <div className="mt-3 flex flex-wrap gap-2">
          {connected ? (
            <Button size="sm" variant="outline" onClick={() => void s.disconnect()}>
              Disconnect
            </Button>
          ) : (
            <Button
              size="sm"
              disabled={!supported || !selected || s.connection === 'connecting'}
              onClick={() => selected && void s.connect(selected.id)}
            >
              Connect device
            </Button>
          )}
          {!connected && s.overview?.simulationAllowed && selected && (
            <Button size="sm" variant="ghost" onClick={() => void s.startSimulation(selected.id)}>
              Simulate
            </Button>
          )}
        </div>
        {!supported && (
          <p className="mt-2 text-text-muted">
            This browser cannot use USB serial devices. Open Solvance in Chrome or Edge on a Windows computer.
          </p>
        )}
      </div>

      {s.error && (
        <p role="alert" className="rounded-lg border border-danger/25 bg-danger-soft p-2.5 text-danger-fg">
          {s.error}
        </p>
      )}

      {s.connection === 'simulation' && <SimulationControls />}

      <div className="rounded-xl border border-border p-3">
        <p className="font-semibold text-text">Dialling, answering and AI calls are off</p>
        <p className="mt-1 text-text-muted">{caps?.dial.reason}</p>
        <p className="mt-1 text-text-muted">{caps?.liveAudio.reason}</p>
        <p className="mt-1 text-text-muted">Incoming calls are detected and saved here. Vobiz is not used in this mode.</p>
      </div>

      <div>
        <p className="mb-1.5 font-semibold text-text">Live activity</p>
        {s.activity.length === 0 ? (
          <p className="text-text-muted">Nothing received yet.</p>
        ) : (
          <ul className="max-h-40 space-y-1 overflow-y-auto">
            {s.activity.map((a) => (
              <li key={a.id} className="flex gap-2 rounded-md bg-bg-muted px-2 py-1 font-mono text-[10px]">
                <span className="shrink-0 text-text-muted">{new Date(a.at).toLocaleTimeString('en-IN')}</span>
                <span className="break-all text-text">{maskRawLine(a.raw)}</span>
              </li>
            ))}
          </ul>
        )}
        {s.pendingUploads > 0 && (
          <p className="mt-1 text-text-muted">{s.pendingUploads} event(s) waiting to be saved</p>
        )}
      </div>

      <Link to="/call-logs" className="inline-block font-semibold text-primary hover:underline">
        Open call history
      </Link>
    </div>
  );
}

/** Shown on every screen, also while the softphone is minimised. It never blocks the page. */
export function UsbIncomingPopup() {
  const view = useUsbIvrStore((s) => s.current);
  const linkAccount = useUsbIvrStore((s) => s.linkAccount);
  const addToast = useUIStore((s) => s.addToast);
  if (!view) return null;
  const { call, caller } = view;
  const linked = caller.matches.find((m) => m.id === call.accountId);

  return (
    <div
      role="alertdialog"
      aria-label="Incoming call on USB IVR"
      className="fixed left-1/2 top-4 z-[60] w-[380px] max-w-[calc(100vw-1.5rem)] -translate-x-1/2"
    >
      <Card className="border-primary/40 p-4 shadow-elevated">
        <div className="flex items-center justify-between gap-2">
          <p className="flex items-center gap-2 text-sm font-bold text-text">
            <PhoneIncoming className="h-4 w-4 text-primary" /> Incoming call
          </p>
          {call.simulated && <Badge variant="warning">Simulation</Badge>}
        </div>
        <p className="mt-2 font-mono text-base font-bold text-text">{call.from}</p>

        {linked ? (
          <div className="mt-1 text-xs text-text-muted">
            <p className="text-sm font-semibold text-text">{linked.customerName}</p>
            <p>
              {linked.accountNumber} • {linked.campaign} • {linked.bucket}
            </p>
            {linked.overdueAmount !== null && <p>Overdue {formatCurrency(linked.overdueAmount)}</p>}
          </div>
        ) : caller.matches.length > 1 ? (
          <div className="mt-2 space-y-1.5">
            <p className="text-xs text-text-muted">Several accounts use this number. Choose one:</p>
            {caller.matches.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() =>
                  void linkAccount(m.id).catch((err: Error) =>
                    addToast({ title: 'Could not link the account', description: err.message, variant: 'error' }),
                  )
                }
                className="block min-h-[40px] w-full rounded-control border border-border px-3 text-left text-xs hover:bg-bg-muted"
              >
                <span className="font-semibold text-text">{m.customerName}</span> • {m.accountNumber}
              </button>
            ))}
          </div>
        ) : (
          <p className="mt-1 text-xs text-text-muted">
            {caller.restricted
              ? 'This caller is a customer assigned to someone else.'
              : 'No customer has this number.'}
          </p>
        )}
        <p className="mt-3 text-[11px] text-text-muted">
          Answer on the device. Solvance cannot answer or hang up calls on it yet.
        </p>
      </Card>
    </div>
  );
}

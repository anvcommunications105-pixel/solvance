import { useCallback, useEffect, useState } from 'react';
import {
  CapabilityInfo,
  maskRawLine,
  parseUsbIvrLine,
  USB_IVR_CAPABILITIES,
  USB_IVR_DEFAULT_BAUD_RATE,
} from '../../../shared/usb-ivr/protocol';
import { Badge, Button, Card, EmptyState, FloatingInput } from '@/components/ui/Primitives';
import { apiFetch } from '@/services/api';
import { findAllowedPort, isWebSerialSupported } from '@/services/usbSerial';
import { useUIStore } from '@/store/useUIStore';
import { UsbDeviceSummary, useUsbIvrStore } from '@/store/useUsbIvrStore';

interface AdminDevice extends UsbDeviceSummary {
  agencyId: string;
  agencyName: string;
  assignedUserIds: string[];
  assignedTeams: string[];
}
interface AdminData {
  devices: AdminDevice[];
  users: { id: string; name: string; role: string; team: string; agencyId: string }[];
  agencies: { id: string; name: string }[];
}
interface Activity {
  sessions: { id: string; userName: string; client: string; startedAt: string; endedAt: string | null; endReason: string | null }[];
  events: { id: string; type: string; raw: string; receivedAt: string; duplicate: boolean }[];
  audit: { id: string; action: string; userName: string; createdAt: string }[];
}
type Draft = Pick<
  AdminDevice,
  'label' | 'simOperator' | 'branch' | 'baudRate' | 'active' | 'agencyId' | 'assignedUserIds' | 'assignedTeams'
> & { id: string | null; simNumber: string };

const CAPABILITY_LABELS: Record<keyof typeof USB_IVR_CAPABILITIES, string> = {
  incomingCallDetection: 'Detect incoming calls',
  callerNumber: 'Caller number',
  deviceStatus: 'Available / busy status',
  dial: 'Place calls',
  answer: 'Answer calls',
  reject: 'Reject calls',
  hangup: 'Hang up',
  callAnsweredDetection: 'Know if a call was answered',
  simStatus: 'SIM status',
  networkStatus: 'Signal strength',
  recording: 'Call recording',
  liveAudio: 'Live call audio',
  aiVoiceAgent: 'AI voice agent',
};
const CAPABILITIES = Object.entries(USB_IVR_CAPABILITIES) as [keyof typeof USB_IVR_CAPABILITIES, CapabilityInfo][];

const time = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-IN') : 'Never');

export function UsbDevicesPanel() {
  const addToast = useUIStore((s) => s.addToast);
  const loadOverview = useUsbIvrStore((s) => s.loadOverview);
  const [data, setData] = useState<AdminData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [history, setHistory] = useState<{ device: AdminDevice; activity: Activity } | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await apiFetch<AdminData>('/usb-ivr/admin/devices'));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load devices');
    }
  }, []);
  useEffect(() => void load(), [load]);

  const newDraft = (): Draft => ({
    id: null,
    label: '',
    simNumber: '',
    simOperator: '',
    branch: '',
    baudRate: USB_IVR_DEFAULT_BAUD_RATE,
    active: true,
    agencyId: data?.agencies[0]?.id ?? '',
    assignedUserIds: [],
    assignedTeams: [],
  });

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    setSaving(true);
    const { id, ...body } = draft;
    try {
      await apiFetch(id ? `/usb-ivr/admin/devices/${id}` : '/usb-ivr/admin/devices', {
        method: id ? 'PATCH' : 'POST',
        body: JSON.stringify({ ...body, simNumber: body.simNumber || null }),
      });
      setDraft(null);
      addToast({ title: 'Device saved', variant: 'success' });
      await Promise.all([load(), loadOverview()]);
    } catch (err) {
      addToast({ title: 'Device not saved', description: (err as Error).message, variant: 'error' });
    } finally {
      setSaving(false);
    }
  };

  const showHistory = async (device: AdminDevice) => {
    try {
      setHistory({ device, activity: await apiFetch<Activity>(`/usb-ivr/admin/devices/${device.id}/activity`) });
    } catch (err) {
      addToast({ title: 'Could not load activity', description: (err as Error).message, variant: 'error' });
    }
  };

  const users = data?.users.filter((u) => u.agencyId === draft?.agencyId) ?? [];
  const teams = [...new Set(users.map((u) => u.team).filter(Boolean))];
  const toggle = (list: string[], value: string) =>
    list.includes(value) ? list.filter((v) => v !== value) : [...list, value];

  return (
    <div className="space-y-6">
      {error && (
        <Card role="alert" className="border-danger/30 bg-danger-soft p-3 text-xs text-danger-fg">
          {error}
        </Card>
      )}

      <Card className="p-4">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="text-sm font-bold text-text">USB IVR devices</h2>
          <Button size="sm" disabled={!data} onClick={() => setDraft(newDraft())}>
            Register device
          </Button>
        </div>
        {data?.devices.length === 0 && (
          <EmptyState
            title="No devices registered"
            description="Register the USB IVR and assign it to agents. They can then select USB IVR in the softphone."
          />
        )}
        <ul className="divide-y divide-border">
          {data?.devices.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs">
              <div>
                <p className="text-sm font-semibold text-text">{d.label}</p>
                <p className="text-text-muted">
                  {d.agencyName}
                  {d.branch && ` • ${d.branch}`} • SIM {d.simOperator || 'not set'} {d.simNumber ?? ''}
                </p>
                <p className="text-text-muted">
                  Last seen: {time(d.lastSeenAt)}
                  {d.connectedBy && ` • In use by ${d.connectedBy}`}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Badge variant={!d.active ? 'danger' : !d.online ? 'neutral' : d.status === 'busy' ? 'warning' : 'success'}>
                  {!d.active ? 'Deactivated' : !d.online ? 'Offline' : d.status === 'busy' ? 'Busy' : 'Online'}
                </Badge>
                <Button size="sm" variant="outline" onClick={() => void showHistory(d)}>
                  Activity
                </Button>
                <Button size="sm" variant="outline" onClick={() => setDraft({ ...d, simNumber: d.simNumber ?? '' })}>
                  Edit
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </Card>

      {draft && (
        <Card className="p-4">
          <form onSubmit={(e) => void save(e)} className="space-y-4">
            <h2 className="text-sm font-bold text-text">{draft.id ? 'Edit device' : 'Register device'}</h2>
            <div className="grid gap-3 sm:grid-cols-2">
              <FloatingInput label="Device name" required minLength={2} value={draft.label} onChange={(e) => setDraft({ ...draft, label: e.target.value })} />
              {!draft.id && data && data.agencies.length > 1 && (
                <select
                  aria-label="Agency"
                  value={draft.agencyId}
                  onChange={(e) => setDraft({ ...draft, agencyId: e.target.value, assignedUserIds: [], assignedTeams: [] })}
                  className="min-h-[48px] rounded-control border border-border bg-bg-surface px-3 text-sm"
                >
                  {data.agencies.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              )}
              <FloatingInput label="SIM number" type="tel" value={draft.simNumber} onChange={(e) => setDraft({ ...draft, simNumber: e.target.value })} />
              <FloatingInput label="SIM operator" value={draft.simOperator} onChange={(e) => setDraft({ ...draft, simOperator: e.target.value })} />
              <FloatingInput label="Branch" value={draft.branch} onChange={(e) => setDraft({ ...draft, branch: e.target.value })} />
              <FloatingInput label="Baud rate" type="number" min={1200} max={921600} value={draft.baudRate} onChange={(e) => setDraft({ ...draft, baudRate: Number(e.target.value) })} />
            </div>
            <fieldset className="text-xs">
              <legend className="mb-1 font-semibold text-text">Teams that may use it</legend>
              <div className="flex flex-wrap gap-3">
                {teams.length === 0 && <span className="text-text-muted">This agency has no teams.</span>}
                {teams.map((t) => (
                  <label key={t} className="flex items-center gap-1.5">
                    <input type="checkbox" checked={draft.assignedTeams.includes(t)} onChange={() => setDraft({ ...draft, assignedTeams: toggle(draft.assignedTeams, t) })} />
                    {t}
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset className="text-xs">
              <legend className="mb-1 font-semibold text-text">Agents who may use it</legend>
              <div className="grid max-h-40 gap-1.5 overflow-y-auto sm:grid-cols-3">
                {users.map((u) => (
                  <label key={u.id} className="flex items-center gap-1.5">
                    <input type="checkbox" checked={draft.assignedUserIds.includes(u.id)} onChange={() => setDraft({ ...draft, assignedUserIds: toggle(draft.assignedUserIds, u.id) })} />
                    {u.name}
                  </label>
                ))}
              </div>
            </fieldset>
            <label className="flex items-center gap-2 text-xs font-medium text-text">
              <input type="checkbox" checked={draft.active} onChange={(e) => setDraft({ ...draft, active: e.target.checked })} />
              Active. Clearing this disconnects anyone using the device.
            </label>
            <div className="flex gap-2">
              <Button type="submit" size="sm" disabled={saving}>
                {saving ? 'Saving...' : 'Save device'}
              </Button>
              <Button size="sm" variant="outline" onClick={() => setDraft(null)}>
                Cancel
              </Button>
            </div>
          </form>
        </Card>
      )}

      {history && (
        <Card className="space-y-4 p-4 text-xs">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-text">Activity: {history.device.label}</h2>
            <Button size="sm" variant="outline" onClick={() => setHistory(null)}>
              Close
            </Button>
          </div>
          <div className="grid gap-4 lg:grid-cols-3">
            <HistoryList title="Connections" rows={history.activity.sessions.map((s) => [s.id, `${time(s.startedAt)} • ${s.userName} • ${s.client}${s.endReason ? ` • ${s.endReason.replace(/_/g, ' ')}` : ' • active'}`])} />
            <HistoryList title="Device events" rows={history.activity.events.map((e) => [e.id, `${time(e.receivedAt)} • ${e.raw}${e.duplicate ? ' (repeat)' : ''}`])} />
            <HistoryList title="Changes" rows={history.activity.audit.map((a) => [a.id, `${time(a.createdAt)} • ${a.userName} • ${a.action.replace(/_/g, ' ').toLowerCase()}`])} />
          </div>
        </Card>
      )}

      <Diagnostics />
    </div>
  );
}

function HistoryList({ title, rows }: { title: string; rows: [string, string][] }) {
  return (
    <div>
      <h3 className="mb-1 font-semibold text-text">{title}</h3>
      <ul className="max-h-60 space-y-1 overflow-y-auto text-text-muted">
        {rows.length === 0 && <li>None yet</li>}
        {rows.map(([id, text]) => (
          <li key={id} className="break-words">
            {text}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Diagnostics() {
  const { connection, lineStatus, device, activity, error } = useUsbIvrStore();
  const [portAllowed, setPortAllowed] = useState<boolean | null>(null);
  const [audio, setAudio] = useState<{ mics: number; speakers: number } | null>(null);
  const supported = isWebSerialSupported();

  const check = useCallback(async () => {
    setPortAllowed(supported ? Boolean(await findAllowedPort()) : null);
    const list = (await navigator.mediaDevices?.enumerateDevices()) ?? [];
    setAudio({
      mics: list.filter((d) => d.kind === 'audioinput').length,
      speakers: list.filter((d) => d.kind === 'audiooutput').length,
    });
  }, [supported]);
  useEffect(() => void check().catch(() => undefined), [check, connection]);

  const facts: [string, string][] = [
    ['Browser support', supported ? 'Yes' : 'No. Use Chrome or Edge on Windows over HTTPS.'],
    ['USB device (VID 0483, PID 5740)', portAllowed ? 'Plugged in and allowed' : 'Not found, or not yet allowed in this browser'],
    ['COM port', 'Hidden by the browser. See Ports in Windows Device Manager.'],
    ['Connection', connection === 'simulation' ? 'Simulation (no hardware)' : connection],
    ['Baud rate', String(device?.baudRate ?? USB_IVR_DEFAULT_BAUD_RATE)],
    ['Line status', lineStatus],
    ['SIM status and signal', 'Not available: no documented command'],
    ['Audio from the USB device', 'None: it exposes a serial port only'],
    ['Microphones on this computer', audio ? `${audio.mics} (not connected to the SIM call)` : 'Checking...'],
    ['Speakers on this computer', audio ? `${audio.speakers} (not connected to the SIM call)` : 'Checking...'],
    ['Last error', error ?? 'None'],
  ];

  const exportLog = () => {
    const body = {
      exportedAt: new Date().toISOString(),
      simulation: connection === 'simulation',
      facts: Object.fromEntries(facts),
      capabilities: USB_IVR_CAPABILITIES,
      events: activity.map((a) => ({ at: a.at, type: a.type, raw: maskRawLine(a.raw) })),
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(body, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `usb-ivr-diagnostics-${Date.now()}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Card className="space-y-4 p-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-bold text-text">Diagnostics on this computer</h2>
          <p className="text-text-muted">Read-only. Solvance never sends a command to the device.</p>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => void check()}>
            Check again
          </Button>
          <Button size="sm" variant="outline" onClick={exportLog}>
            Export log
          </Button>
        </div>
      </div>

      <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
        {facts.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-3 border-b border-border pb-1.5">
            <dt className="text-text-muted">{k}</dt>
            <dd className="text-right font-medium text-text">{v}</dd>
          </div>
        ))}
      </dl>

      <div>
        <h3 className="mb-1.5 font-semibold text-text">Incoming event monitor</h3>
        {activity.length === 0 ? (
          <p className="text-text-muted">Nothing received. Connect the device from the softphone with USB IVR selected.</p>
        ) : (
          <div className="max-h-60 overflow-auto">
            <table className="w-full text-left">
              <thead className="text-text-muted">
                <tr>
                  <th className="pr-3 font-medium">Time</th>
                  <th className="pr-3 font-medium">Raw data</th>
                  <th className="font-medium">Understood as</th>
                </tr>
              </thead>
              <tbody className="font-mono text-[11px]">
                {activity.map((a) => {
                  const parsed = parseUsbIvrLine(a.raw);
                  const fields = parsed
                    ? Object.entries(parsed)
                        .filter(([k]) => k !== 'raw')
                        .map(([k, v]) => `${k}=${String(v)}`)
                        .join(', ')
                    : '';
                  return (
                    <tr key={a.id} className="align-top">
                      <td className="whitespace-nowrap pr-3">{new Date(a.at).toLocaleTimeString('en-IN')}</td>
                      <td className="break-all pr-3">{maskRawLine(a.raw)}</td>
                      <td className="break-all">{maskRawLine(fields)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div>
        <h3 className="mb-1.5 font-semibold text-text">What the device can do</h3>
        <ul className="space-y-1.5">
          {CAPABILITIES.map(([key, cap]) => (
            <li key={key} className="flex flex-wrap items-center gap-2">
              <Badge variant={cap.state === 'supported' ? 'success' : 'neutral'}>
                {cap.state === 'supported' ? 'Works' : cap.state === 'blocked_audio' ? 'No audio interface' : 'No documented command'}
              </Badge>
              <span className="text-text">{CAPABILITY_LABELS[key]}</span>
            </li>
          ))}
        </ul>
      </div>
    </Card>
  );
}

import { useCallback, useEffect, useState } from 'react';
import { Badge, Button, Card, ConfirmDialog, EmptyState, FloatingInput } from '@/components/ui/Primitives';
import { apiFetch } from '@/services/api';
import { useUIStore } from '@/store/useUIStore';

interface PortState {
  type: string;
  number: string;
  reg: string;
  callstate: string;
  signal: number | null;
}
interface GatewaySettings {
  label: string;
  model: string;
  address: string;
  sipPort: number;
  sipTrunkIndex: number;
  channelCount: number;
}
/** The settings and connector details are only sent to the Super Admin. */
interface Gateway extends Partial<GatewaySettings> {
  id: string;
  label: string;
  model: string;
  connectorOnline: boolean;
  online: boolean;
  callingNote: string;
  canCall: boolean;
  warning: string | null;
  connectorVersion?: string;
  runsAi?: boolean;
  ports: { port: number; agencyId: string | null; agencyName: string | null; state: PortState | null }[];
  channels: { total: number; registered: number; available: number; busy: number };
  events: { at: string; text: string }[];
  hasConnectorKey?: boolean;
  lastReportAt?: string | null;
  error?: string | null;
  latencyMs?: number | null;
  serial?: string;
}
interface GatewayData {
  gateways: Gateway[];
  canManage: boolean;
  agencies: { id: string; name: string }[];
}

const DEFAULTS: GatewaySettings = {
  label: 'Office GSM gateway',
  model: 'DINSTAR UC2000-VG-32G',
  address: '192.168.11.1',
  sipPort: 5060,
  sipTrunkIndex: 31,
  channelCount: 32,
};
const REFRESH_MS = 10_000;
const REG_LABELS: Record<string, string> = {
  REGISTER_OK: 'On network',
  NO_SIM: 'No SIM',
  UNREGISTER: 'Not on network',
  SEARCHING_NETWORK: 'Searching network',
  PIN_REQUIRE: 'Needs PIN',
  PUK_REQUIRE: 'Needs PUK',
  POWER_OFF: 'Switched off',
  UNKNOWN: 'Unknown',
};
const messageOf = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong. Try again.');

function status(g: Gateway): { text: string; variant: 'success' | 'warning' | 'danger' | 'neutral' } {
  if (g.online) return { text: 'Online', variant: 'success' };
  if (g.connectorOnline) return { text: 'Gateway not answering', variant: 'danger' };
  if (g.hasConnectorKey === false) return { text: 'Not connected yet', variant: 'neutral' };
  return { text: 'Connector offline', variant: 'warning' };
}

export function GsmGatewayPanel() {
  const addToast = useUIStore((s) => s.addToast);
  const [data, setData] = useState<GatewayData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<(GatewaySettings & { id?: string }) | null>(null);
  const [newKey, setNewKey] = useState<{ id: string; key: string } | null>(null);
  const [confirming, setConfirming] = useState<{ gateway: Gateway; action: 'delete' | 'key' } | null>(null);
  const [onlyWithSim, setOnlyWithSim] = useState(true);
  const [checking, setChecking] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await apiFetch<GatewayData>('/dinstar/gateways', { skipActivityHeader: true }));
      setError(null);
    } catch (err) {
      setError(messageOf(err));
    }
  }, []);
  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  const change = async (path: string, method: string, body?: object) => {
    try {
      const res = await apiFetch<{ key?: string }>(`/dinstar/gateways${path}`, { method, body: body && JSON.stringify(body) });
      await load();
      return res;
    } catch (err) {
      addToast({ title: 'Not saved', description: messageOf(err), variant: 'error' });
      return null;
    }
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    const { id, ...body } = draft;
    if (await change(id ? `/${id}` : '', id ? 'PUT' : 'POST', body)) setDraft(null);
  };

  const confirm = async () => {
    if (!confirming) return;
    const { gateway, action } = confirming;
    setConfirming(null);
    if (action === 'delete') return void (await change(`/${gateway.id}`, 'DELETE'));
    const res = await change(`/${gateway.id}/connector-key`, 'POST');
    if (res?.key) setNewKey({ id: gateway.id, key: res.key });
  };

  const check = async () => {
    setChecking(true);
    await load();
    setChecking(false);
  };

  const number = (key: 'sipPort' | 'sipTrunkIndex' | 'channelCount', label: string, min: number, max: number) =>
    draft && (
      <FloatingInput label={label} type="number" required min={min} max={max} value={draft[key]} onChange={(e) => setDraft({ ...draft, [key]: Number(e.target.value) })} />
    );

  if (!data) return <p className="text-sm text-text-muted">{error ?? 'Loading GSM gateways'}</p>;

  return (
    <div className="space-y-6">
      {error && (
        <Card role="alert" className="border-danger/30 bg-danger-soft p-3 text-xs text-danger-fg">
          {error}
        </Card>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-xl text-xs text-text-muted">
          A GSM gateway holds your own SIM cards. A small program on the office computer tells Solvance how it is doing.
        </p>
        {data.canManage && (
          <Button size="sm" onClick={() => setDraft(DEFAULTS)}>
            Add GSM gateway
          </Button>
        )}
      </div>

      {draft && (
        <Card className="p-4">
          <form onSubmit={(e) => void save(e)} className="space-y-4">
            <h2 className="text-sm font-bold text-text">{draft.id ? 'Edit gateway' : 'Add GSM gateway'}</h2>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <FloatingInput label="Name" required minLength={2} value={draft.label} onChange={(e) => setDraft({ ...draft, label: e.target.value })} />
              <FloatingInput label="Model" required minLength={2} value={draft.model} onChange={(e) => setDraft({ ...draft, model: e.target.value })} />
              <FloatingInput label="Address on the office network" required value={draft.address} onChange={(e) => setDraft({ ...draft, address: e.target.value })} />
              {number('sipPort', 'SIP port', 1, 65535)}
              {number('sipTrunkIndex', 'SIP trunk index', 0, 31)}
              {number('channelCount', 'SIM ports', 1, 32)}
            </div>
            <p className="text-xs text-text-muted">The gateway password is never entered here. It stays on the office computer.</p>
            <div className="flex gap-2">
              <Button type="submit" size="sm">
                Save
              </Button>
              <Button size="sm" variant="outline" onClick={() => setDraft(null)}>
                Cancel
              </Button>
            </div>
          </form>
        </Card>
      )}

      {data.gateways.length === 0 && !draft && (
        <EmptyState
          title="No GSM gateway"
          description={data.canManage ? 'Add your DINSTAR gateway to see its SIM cards here.' : 'No SIM port is assigned to your agency yet.'}
        />
      )}

      {data.gateways.map((g) => {
        const { text, variant } = status(g);
        const rows = g.ports.filter((p) => !onlyWithSim || !g.online || p.agencyId || (p.state && p.state.reg !== 'NO_SIM'));
        return (
          <Card key={g.id} className="space-y-4 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-sm font-bold text-text">{g.label}</h2>
                  <Badge variant={variant}>{text}</Badge>
                </div>
                <p className="mt-1 text-xs text-text-muted">
                  {g.model}
                  {g.address && ` • ${g.address} • SIP port ${g.sipPort} • trunk ${g.sipTrunkIndex}`}
                  {g.latencyMs != null && ` • answers in ${g.latencyMs} ms`}
                </p>
                {data.canManage && (
                  <p className="text-xs text-text-muted">Last report: {g.lastReportAt ? new Date(g.lastReportAt).toLocaleString('en-IN') : 'never'}</p>
                )}
                {g.error && <p className="mt-1 text-xs text-danger-fg">Problem: {g.error}</p>}
              </div>
              {data.canManage && (
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" disabled={checking} onClick={() => void check()}>
                    {checking ? 'Checking' : 'Check now'}
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setConfirming({ gateway: g, action: 'key' })}>
                    {g.hasConnectorKey ? 'New connector key' : 'Create connector key'}
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setDraft({ ...DEFAULTS, ...pickSettings(g), id: g.id })}>
                    Edit
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setConfirming({ gateway: g, action: 'delete' })}>
                    Delete
                  </Button>
                </div>
              )}
            </div>

            {newKey?.id === g.id && (
              <div className="space-y-2 rounded-control bg-warning-soft p-3 text-xs text-warning-fg">
                <p className="font-semibold">Connector key. It is shown only once. Put it in connector.env on the office computer.</p>
                <code className="block break-all rounded bg-bg-surface p-2 text-text">{newKey.key}</code>
                <Button size="sm" variant="outline" onClick={() => setNewKey(null)}>
                  I have saved it
                </Button>
              </div>
            )}

            <p className="rounded-control bg-bg-muted p-3 text-xs text-text-secondary">
              {g.callingNote} {g.canCall ? 'The line to the office computer is ready.' : 'The line to the office computer is not connected.'}
            </p>

            {g.warning && (
              <p role="alert" className="rounded-control bg-warning-soft p-3 text-xs font-medium text-warning-fg">
                {g.warning}
              </p>
            )}
            {g.connectorVersion && (
              <p className="text-xs text-text-muted">
                Connector {g.connectorVersion} • AI conversation runs on {g.runsAi ? 'the office computer (fast)' : 'the Solvance server (slow)'}
              </p>
            )}

            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {(
                [
                  ['SIM ports', g.channels.total, true],
                  ['On network', g.channels.registered, g.online],
                  ['Free', g.channels.available, g.online],
                  ['In a call', g.channels.busy, g.online],
                ] as const
              ).map(([label, value, known]) => (
                <div key={label} className="rounded-control border border-border p-3">
                  <dt className="text-xs text-text-muted">{label}</dt>
                  <dd className="text-xl font-bold tabular-nums text-text">{known ? value : 'Unknown'}</dd>
                </div>
              ))}
            </dl>

            <div>
              <label className="mb-2 flex items-center gap-2 text-xs text-text">
                <input type="checkbox" checked={onlyWithSim} onChange={(e) => setOnlyWithSim(e.target.checked)} />
                Show only ports with a SIM or an agency
              </label>
              {rows.length === 0 ? (
                <p className="text-xs text-text-muted">No SIM card is in the gateway.</p>
              ) : (
                <ul className="divide-y divide-border">
                  {rows.map((p) => (
                    <li key={p.port} className="flex flex-wrap items-center justify-between gap-3 py-2.5 text-xs">
                      <div>
                        <p className="text-sm font-semibold text-text">Port {p.port}</p>
                        <p className="text-text-muted">
                          {p.state
                            ? [p.state.type, p.state.number || 'number not known', p.state.signal === null ? null : `signal ${p.state.signal} of 31`, p.state.callstate]
                                .filter(Boolean)
                                .join(' • ')
                            : 'State unknown'}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {p.state && <Badge variant={p.state.reg === 'REGISTER_OK' ? 'success' : 'neutral'}>{REG_LABELS[p.state.reg] ?? p.state.reg}</Badge>}
                        {data.canManage && (
                          <select
                            aria-label={`Agency for port ${p.port}`}
                            value={p.agencyId ?? ''}
                            onChange={(e) => void change(`/${g.id}/ports/${p.port}`, 'PUT', { agencyId: e.target.value || null })}
                            className="min-h-[40px] rounded-control border border-border bg-bg-surface px-2 text-xs"
                          >
                            <option value="">No agency</option>
                            {data.agencies.map((a) => (
                              <option key={a.id} value={a.id}>
                                {a.name}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {g.events.length > 0 && (
              <details className="text-xs text-text">
                <summary className="cursor-pointer font-semibold">Recent changes</summary>
                <ul className="mt-2 space-y-1 text-text-muted">
                  {g.events.map((e, i) => (
                    <li key={i}>
                      {new Date(e.at).toLocaleString('en-IN')} • {e.text}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </Card>
        );
      })}

      <ConfirmDialog
        open={confirming !== null}
        title={confirming?.action === 'delete' ? 'Delete gateway?' : 'Create a connector key?'}
        description={
          confirming?.action === 'delete'
            ? `${confirming.gateway.label} and its agency assignments will be removed from Solvance. The gateway itself is not changed.`
            : 'The office computer signs in with this key. An older key stops working at once.'
        }
        confirmLabel={confirming?.action === 'delete' ? 'Delete' : 'Create key'}
        onConfirm={() => void confirm()}
        onCancel={() => setConfirming(null)}
      />
    </div>
  );
}

function pickSettings({ label, model, address = '', sipPort = 5060, sipTrunkIndex = 31, channelCount = 32 }: Gateway): GatewaySettings {
  return { label, model, address, sipPort, sipTrunkIndex, channelCount };
}

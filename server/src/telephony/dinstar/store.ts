/** What a port of the gateway last reported. Field names and values follow the DINSTAR HTTP API. */
export interface DinstarPort {
  port: number;
  /** GSM, WCDMA, LTE and so on. */
  type: string;
  number: string;
  /** REGISTER_OK, NO_SIM, SEARCHING_NETWORK and so on. */
  reg: string;
  /** Idle, Ringing, Active and so on. */
  callstate: string;
  /** 0 to 31. */
  signal: number | null;
}

export interface DinstarGateway {
  id: string;
  label: string;
  model: string;
  /** Address on the office network. Only the connector on that network can use it. */
  address: string;
  sipPort: number;
  sipTrunkIndex: number;
  channelCount: number;
  /** Which agency may use the SIM in a port. A port that is not listed belongs to nobody. */
  agencyByPort: Record<string, string>;
  /** SHA-256 of the key with which the connector signs in. The key itself is shown once and never stored. */
  connectorKeyHash: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DinstarReport {
  ok: boolean;
  error: string | null;
  latencyMs: number | null;
  serial: string;
  ports: DinstarPort[];
}

export interface DinstarEvent {
  at: string;
  text: string;
  /** Left out for events about the whole gateway. */
  port?: number;
}

/** Kept in memory only: after a restart the state is unknown until the connector reports again. */
export interface DinstarLive {
  reportedAt: number;
  connectorVersion: string;
  report: DinstarReport;
  events: DinstarEvent[];
}

export const dinstarStore = {
  gateways: [] as DinstarGateway[],
  live: new Map<string, DinstarLive>(),
};

/** Snapshots written before this feature have no gateways. */
export function applyDinstarSnapshot(gateways?: DinstarGateway[]): void {
  dinstarStore.gateways = Array.isArray(gateways) ? gateways : [];
  dinstarStore.live.clear();
}

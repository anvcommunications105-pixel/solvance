import crypto from 'crypto';
import { DinstarGateway, DinstarPort, dinstarStore } from './store.ts';

/** The connector reports every 10 seconds. Older news says nothing about now. */
const STALE_MS = 45_000;

export const sha256 = (text: string) => crypto.createHash('sha256').update(text).digest('hex');

export function gatewayForKey(key: string): DinstarGateway | undefined {
  const hash = Buffer.from(sha256(key));
  return dinstarStore.gateways.find(
    (g) => g.connectorKeyHash?.length === hash.length && crypto.timingSafeEqual(Buffer.from(g.connectorKeyHash), hash),
  );
}

export const isConnectorOnline = (gatewayId: string): boolean =>
  Date.now() - (dinstarStore.live.get(gatewayId)?.reportedAt ?? 0) < STALE_MS;

/** The connector that belongs to this server. An older one on the office computer lacks fixes for the calls. */
export const CONNECTOR_VERSION = '1.8.0';

/** Why calls over this gateway will be worse than they could be, or null. */
export function connectorWarning(gatewayId: string, runsAi: boolean): string | null {
  const version = dinstarStore.live.get(gatewayId)?.connectorVersion;
  if (version && version !== CONNECTOR_VERSION) {
    return `The office computer runs connector version ${version}. Copy the connector folder again to get version ${CONNECTOR_VERSION}.`;
  }
  if (!runsAi) {
    return 'The Sarvam key is missing on the office computer, so answers are slow and have gaps. Add SARVAM_API_KEY to connector.env there and start the connector again.';
  }
  return null;
}

export const isRegistered = (p: DinstarPort) => p.reg === 'REGISTER_OK';
export const isIdle = (p: DinstarPort) => p.callstate.toLowerCase() === 'idle';

/** Ports with a SIM that can call right now. Empty when the state is not known. */
export function freePorts(gatewayId: string): DinstarPort[] {
  const report = dinstarStore.live.get(gatewayId)?.report;
  return report?.ok && isConnectorOnline(gatewayId) ? report.ports.filter((p) => isRegistered(p) && isIdle(p)) : [];
}

/**
 * Renderer-safe TypeScript contracts for Remote Control (`electron/main/domains/remote-control`).
 * Secrets, private keys, and route tokens never cross IPC.
 */

export type RemoteControlScope = 'read' | 'write' | 'control' | 'approve';

export type RemoteControlRelayStatus = 'disabled' | 'connecting' | 'online' | 'degraded' | 'error';

export type RemoteControlDeviceStatus = 'pending_first_connect' | 'active' | 'revoked';

export interface RemoteControlConfig {
  enabled: boolean;
  relayOrigin: string;
  appOrigin: string;
  hostName: string;
  directEndpoint: string;
  defaultScopes: RemoteControlScope[];
  autoKeepAwake: boolean;
}

export interface RemoteControlPendingPairing {
  pairingId: string;
  routeId: string;
  expiresAt: number;
  hasPendingRequest: boolean;
}

export interface RemoteControlState {
  status: RemoteControlRelayStatus;
  relayOrigin: string;
  relayRttMs: number | null;
  hostId: string;
  hostFingerprint: string;
  hostName: string;
  onlineDeviceCount: number;
  pendingPairing: RemoteControlPendingPairing | null;
  config: RemoteControlConfig;
}

export interface RemoteControlRelayTestResult {
  ok: boolean;
  status: number;
  rttMs: number;
  data: { status?: string; version?: string; activeRoutes?: number; connectedSockets?: number } | null;
}

export interface RemoteControlPairingStartResult {
  pairingId: string;
  routeId: string;
  qrUrl: string;
  manualCode: string;
  hostFingerprint: string;
  expiresAt: number;
}

export interface RemoteControlDevice {
  id: string;
  name: string;
  platform: string;
  devStaticPub: string;
  routeId: string;
  scopes: RemoteControlScope[];
  allowWorkspaceEditApprove: boolean;
  status: RemoteControlDeviceStatus;
  createdAt: number;
  lastSeenAt: number | null;
  lastTransport: string;
  online?: boolean;
}

export interface RemoteControlPairingDecisionResult {
  accepted: boolean;
  device?: RemoteControlDevice;
  activated?: boolean;
}

export interface RemoteControlAuditEntry {
  id: number;
  ts: number;
  event: string;
  deviceId: string;
  detail: Record<string, unknown>;
}

export type RemoteControlPushEvent =
  | { type: 'state.changed'; status: RemoteControlRelayStatus }
  | {
      type: 'pairing.confirmation_required';
      pairingId: string;
      deviceIdShort: string;
      deviceName: string;
      platform: string;
      hostFingerprint: string;
      deviceFingerprint: string;
      expiresAt: number;
    }
  | { type: 'pairing.ended'; pairingId: string; reason: string }
  | { type: 'device.paired'; device: RemoteControlDevice }
  | { type: 'device.online'; deviceId: string; routeId: string; transport: string }
  | { type: 'device.offline'; deviceId: string; routeId: string }
  | { type: 'device.updated'; device: RemoteControlDevice }
  | { type: 'device.revoked'; deviceId: string; routeId: string }
  | { type: 'host.identity_reset'; hostId: string; hostFingerprint: string }
  | { type: 'conversation.remote_submit'; deviceId: string; convId: string; submissionId: string };

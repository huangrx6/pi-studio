export type RemoteScope = 'read' | 'write' | 'control' | 'approve';

export interface StoredDeviceKeypair {
  publicKeyB64: string;
  privateKeyB64: string;
  fingerprint: string;
  createdAt: number;
}

export interface PairedHostRecord {
  hostId: string;
  hostName: string;
  hostStaticPubB64: string;
  hostFingerprint: string;
  routeId: string;
  devTokB64: string;
  relayOrigin: string;
  scopes: RemoteScope[];
  pairedAt: number;
  lastConnectedAt: number | null;
}

export interface HostStatusSnapshot {
  hostName: string;
  version: string;
  onlineDeviceCount: number;
  autoKeepAwake: boolean;
  scopes: RemoteScope[];
  deviceName: string;
}

export interface WorkspaceSummary {
  cwd: string;
  name: string;
  sessionCount: number;
}

export interface ConversationSummary {
  id: string;
  cwd: string;
  workspaceName: string;
  title: string;
  running: boolean;
  updatedAt: number;
  pinned: boolean;
}

export interface MessageContentBlock {
  type: string;
  text?: string;
  name?: string;
  thinking?: string;
  [key: string]: unknown;
}

export interface ConversationMessage {
  id?: string;
  role: string;
  content: string | MessageContentBlock[];
  timestamp?: number;
  [key: string]: unknown;
}

export interface ConversationSnapshotPayload {
  id: string;
  title?: string;
  running?: boolean;
  messages: ConversationMessage[];
  page?: {
    hasOlder?: boolean;
    hasNewer?: boolean;
    oldestCursor?: string;
  };
  snapshot?: Record<string, unknown>;
}

export type ConnectionPhase =
  | 'idle'
  | 'connecting'
  | 'waiting_host'
  | 'handshaking'
  | 'online'
  | 'reconnecting'
  | 'replaced'
  | 'revoked'
  | 'error';

export interface PairingProgress {
  phase: 'connecting' | 'handshaking' | 'awaiting_confirm' | 'accepted' | 'failed';
  hostFingerprint?: string;
  deviceFingerprint?: string;
  error?: string;
}

export interface RemoteConversationEvent {
  t: 'evt';
  stream?: string;
  convId: string;
  epochId: string;
  rev: number;
  type: string;
  data: Record<string, unknown>;
}

export interface RemoteModelOption {
  ref: string;
  name: string;
  provider: string;
  reasoning: boolean;
  thinkingLevels: string[];
}

export interface RemoteApprovalItem {
  requestId: string;
  convId: string;
  cwd: string;
  toolName: string;
  title: string;
  detail: string;
  explanation: string;
  category: string;
  remoteApprovable: boolean;
  desktopOnlyReason: string;
}

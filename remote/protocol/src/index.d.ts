export type RemoteScope = 'read' | 'write' | 'approve' | 'control';
export type TransportKind = 'relay' | 'direct';
export type RiskCategory =
  | 'read_only'
  | 'workspace_edit'
  | 'shell'
  | 'network'
  | 'outside_workspace'
  | 'credential'
  | 'mode_change';

export type RemoteErrorCode =
  | 'unauthorized'
  | 'scope_denied'
  | 'not_found'
  | 'conflict'
  | 'busy'
  | 'invalid_params'
  | 'unsupported_method'
  | 'rate_limited'
  | 'host_busy'
  | 'snapshot_required'
  | 'internal';

export type RemoteReq = { t: 'req'; id: string; method: string; params?: unknown };
export type RemoteRes =
  | { t: 'res'; id: string; ok: true; result?: unknown }
  | { t: 'res'; id: string; ok: false; error: { code: RemoteErrorCode; message: string } };
export type RemoteEvt = {
  t: 'evt';
  stream: string;
  epochId: string;
  rev: number;
  type: string;
  data: unknown;
};

export type Keypair = { privateKey: Uint8Array; publicKey: Uint8Array };

export const PROTOCOL_VERSION: 1;
export const RELAY_SUBPROTOCOL: 'pi-relay.v1';
export const REMOTE_SCOPES: readonly RemoteScope[];
export const DEFAULT_DEVICE_SCOPES: readonly RemoteScope[];
export const RISK_CATEGORIES: readonly RiskCategory[];
export const NEVER_REMOTE_APPROVABLE_RISKS: readonly RiskCategory[];
export const REMOTE_ERROR_CODES: Record<string, RemoteErrorCode>;
export const RELAY_CLOSE_CODES: { readonly REPLACED: 4001; readonly REVOKED: 4002 };

export const NOISE_MAX_MESSAGE_BYTES: number;
export const NOISE_TAG_BYTES: number;
export const NOISE_MAX_PLAINTEXT_BYTES: number;
export const DEFAULT_REKEY_INTERVAL: number;
export const NOISE_PROTOCOLS: {
  readonly XXpsk0: 'Noise_XXpsk0_25519_ChaChaPoly_SHA256';
  readonly IK: 'Noise_IK_25519_ChaChaPoly_SHA256';
};

export const PADDING_BUCKET_BYTES: number;
export const FRAME_HEADER_BYTES: number;
export const MAX_CHUNK_PAYLOAD_BYTES: number;
export const MAX_LOGICAL_MESSAGE_BYTES: number;
export const MAX_CHUNKS_PER_MESSAGE: number;
export const CHUNK_IDLE_TIMEOUT_MS: number;
export const CHUNK_TOTAL_TIMEOUT_MS: number;
export const MAX_PENDING_ASSEMBLIES: number;
export const FRAME_KIND: { readonly DATA_CHUNK: 1; readonly PING: 3; readonly PONG: 4 };

export const PAIRING_TTL_MS: number;
export const PAIRING_CONFIRM_TIMEOUT_MS: number;
export const CONTROL_API_CLOCK_SKEW_MS: number;
export const MAX_PEER_LABEL_LENGTH: number;

export function randomBytes(length: number): Uint8Array;
export function concatBytes(...arrays: Uint8Array[]): Uint8Array;
export function equalBytes(a: Uint8Array, b: Uint8Array): boolean;
export function zeroBytes(bytes: Uint8Array): void;
export function utf8ToBytes(text: string): Uint8Array;
export function bytesToUtf8(bytes: Uint8Array): string;
export function bytesToHex(bytes: Uint8Array): string;
export function hexToBytes(hex: string): Uint8Array;
export function base64UrlEncode(bytes: Uint8Array): string;
export function base64UrlDecode(input: string): Uint8Array;
export function sha256Bytes(bytes: Uint8Array): Uint8Array;
export function sha256Hex(bytes: Uint8Array): string;
export function base32Lower(bytes: Uint8Array): string;
export function derivePublicId(publicKeyBytes: Uint8Array): string;
export function formatFingerprint(publicKeyBytes: Uint8Array): string;
export function encodeManualPairingCode(secretBytes: Uint8Array): string;
export function decodeManualPairingCode(input: string): Uint8Array;
export function sanitizePeerString(value: unknown, maxLen?: number): string;

export function generateX25519Keypair(): Keypair;
export function generateEd25519Keypair(): Keypair;
export function generatePairingSecret(): Uint8Array;
export function generateRouteToken(): Uint8Array;
export function buildPrologue(transportKind: TransportKind): Uint8Array;
export function derivePairingKeys(secretBytes: Uint8Array): {
  proofKey: Uint8Array;
  pskKey: Uint8Array;
  proofHashHex: string;
};
export const NATIVE_PAIRING_APP_ORIGIN: 'pistudio://pair';
export function isLocalOrPrivateHost(hostname: string): boolean;
export function buildPairingQrUrl(
  appOrigin: string | null | undefined,
  relayOrigin: string,
  secretBytes: Uint8Array,
): string;
export function parsePairingQrUrl(rawUrl: string): { relayOrigin: string; secretBytes: Uint8Array };
export function buildControlSigningInput(input: {
  method: string;
  path: string;
  ts: string | number;
  nonce: string;
  bodyBytes?: Uint8Array | string;
}): Uint8Array;
export function signControlRequest(input: {
  method: string;
  path: string;
  bodyBytes?: Uint8Array | string;
  hostSigPrivateKey: Uint8Array;
  hostSigPublicKey?: Uint8Array;
  ts?: number;
  nonce?: string;
}): { 'X-Pi-Host': string; 'X-Pi-Ts': string; 'X-Pi-Nonce': string; 'X-Pi-Sig': string };
export function verifyControlRequest(input: {
  method: string;
  path: string;
  ts: string | number;
  nonce: string;
  bodyBytes?: Uint8Array | string;
  hostSigPublicKey: Uint8Array;
  sigBase64Url: string;
}): boolean;

export class CipherState {
  constructor(key?: Uint8Array | null, options?: { rekeyInterval?: number });
  readonly nonce: bigint;
  readonly rekeyCount: number;
  hasKey(): boolean;
  initializeKey(key: Uint8Array | null): void;
  setNonce(n: bigint | number): void;
  rekey(): void;
  encryptWithAd(ad: Uint8Array, plaintext: Uint8Array): Uint8Array;
  decryptWithAd(ad: Uint8Array, ciphertext: Uint8Array): Uint8Array;
  destroy(): void;
}

export function extractBinary(data: unknown): Uint8Array | null;

export class ClientNoiseChannel {
  constructor(options: {
    mode: 'XXpsk0' | 'IK';
    localStatic: Keypair;
    remoteStaticPublicKey?: Uint8Array;
    psk?: Uint8Array;
    handshakeTimeoutMs?: number;
    sendRaw: (bytes: Uint8Array) => void;
    onReady: (remotePub: Uint8Array) => void;
    onMessage: (msg: Record<string, unknown>) => void;
    onFatal: (reason: string) => void;
  });
  readonly state: 'handshaking' | 'ready' | 'closed';
  readonly remoteStaticPub: Uint8Array | null;
  start(caps?: string[]): void;
  handleBinary(bytes: Uint8Array): void;
  sendJson(obj: Record<string, unknown>): void;
  destroy(): void;
}

export class HandshakeState {
  constructor(options: {
    protocolName: 'Noise_XXpsk0_25519_ChaChaPoly_SHA256' | 'Noise_IK_25519_ChaChaPoly_SHA256';
    initiator: boolean;
    prologue?: Uint8Array;
    s?: Keypair | null;
    e?: Keypair | null;
    rs?: Uint8Array | null;
    psk?: Uint8Array | null;
    rekeyInterval?: number;
  });
  readonly remoteStaticPublicKey: Uint8Array | null;
  readonly isComplete: boolean;
  isMyTurn(): boolean;
  writeMessage(payload?: Uint8Array): {
    done: boolean;
    message: Uint8Array;
    payload: null;
    handshakeHash?: Uint8Array;
    remoteStaticPublicKey: Uint8Array | null;
    sendCipher?: CipherState;
    recvCipher?: CipherState;
  };
  readMessage(message: Uint8Array): {
    done: boolean;
    message: null;
    payload: Uint8Array;
    handshakeHash?: Uint8Array;
    remoteStaticPublicKey: Uint8Array | null;
    sendCipher?: CipherState;
    recvCipher?: CipherState;
  };
  destroy(): void;
}

export function padPlaintext(frame: Uint8Array): Uint8Array;
export function unpadPlaintext(padded: Uint8Array): Uint8Array;
export function encodeDataChunks(payload: Uint8Array, msgId: number): Uint8Array[];
export function encodeControlFrame(kind: 3 | 4, msgId?: number): Uint8Array;
export function decodeFrame(frame: Uint8Array): {
  kind: number;
  msgId: number;
  idx: number;
  total: number;
  payload: Uint8Array;
};

export class ChunkReassembler {
  constructor(options?: {
    now?: () => number;
    idleTimeoutMs?: number;
    totalTimeoutMs?: number;
    maxPending?: number;
  });
  readonly pendingCount: number;
  prune(nowMs?: number): number;
  push(frameBytes: Uint8Array):
    | { kind: 'ping' | 'pong'; msgId: number }
    | { kind: 'message'; msgId: number; payload: Uint8Array }
    | null;
  clear(): void;
}

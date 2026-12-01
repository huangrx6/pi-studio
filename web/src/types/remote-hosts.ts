/**
 * JSON-safe renderer contracts for Remote Hosts (Phase 1).
 * Secrets (password / private key body / passphrase) never leave Electron main.
 */

export type RemoteHostKind = 'ssh';
export type RemoteHostRiskTier = 'dev' | 'staging' | 'prod';
export type RemoteHostAuthMethod = 'agent' | 'key-file' | 'key-vault' | 'password';
export type RemoteHostStatus = 'unknown' | 'reachable' | 'unreachable' | 'fingerprint_mismatch';
export type RemoteCliProbeState = 'installed' | 'missing' | 'unknown';

export type RemoteProbeCliItem = {
  name: string;
  status: RemoteCliProbeState;
  path?: string;
  version?: string;
  reason?: string;
  category: 'agent' | 'language' | 'runtime' | 'custom';
};

export type RemoteHostCapabilities = {
  platform?: 'linux' | 'darwin' | 'windows' | 'unknown';
  osPretty?: string;
  arch?: string;
  kernel?: string;
  hostBootId?: string | null;
  cpuCores?: number;
  memoryGb?: number;
  gpuSummary?: string;
  defaultWorkdirExists?: boolean;
  probedShell?: string;
  detectedClis?: RemoteProbeCliItem[];
  probedAt?: number;
  lastError?: string;
};

export type RemoteHost = {
  id: string;
  name: string;
  groupName: string;
  tags: string[];
  kind: RemoteHostKind;
  riskTier: RemoteHostRiskTier;
  hostRevision: number;
  host: string;
  port: number;
  username: string;
  authMethod: RemoteHostAuthMethod;
  privateKeyPath: string;
  agentSocketPath: string;
  hasPasswordSecret: boolean;
  hasPrivateKeySecret: boolean;
  hasPassphraseSecret: boolean;
  jumpHostId?: string | null;
  defaultWorkdir: string;
  hostKeyAlgorithm: string;
  hostKeyFingerprint: string;
  customProbeCommands: string[];
  capabilities: RemoteHostCapabilities;
  lastStatus: RemoteHostStatus;
  lastLatencyMs: number | null;
  lastCheckedAt: number | null;
  activeTerminalCount?: number;
  createdAt: number;
  updatedAt: number;
};

export type RemoteHostInput = {
  id?: string;
  name: string;
  groupName?: string;
  tags?: string[];
  riskTier?: RemoteHostRiskTier;
  host: string;
  port?: number;
  username: string;
  authMethod: RemoteHostAuthMethod;
  privateKeyPath?: string;
  agentSocketPath?: string;
  /** Write-only secret fields; omit or pass undefined to keep existing secret. Pass '' to clear. */
  password?: string;
  privateKeyContent?: string;
  passphrase?: string;
  jumpHostId?: string | null;
  defaultWorkdir?: string;
  customProbeCommands?: string[];
};

export type RemoteHostFingerprintChallenge = {
  code: 'FINGERPRINT_UNTRUSTED' | 'FINGERPRINT_MISMATCH';
  reason?: 'first_connect' | 'algorithm_changed' | 'fingerprint_changed';
  hostId: string;
  hostName?: string;
  isJumpHost?: boolean;
  host: string;
  port: number;
  riskTier: RemoteHostRiskTier;
  algorithm: string;
  fingerprint: string;
  expectedAlgorithm?: string;
  expectedFingerprint?: string;
  message: string;
};

export type RemoteHostErrorCode =
  | 'FINGERPRINT_UNTRUSTED'
  | 'FINGERPRINT_MISMATCH'
  | 'AUTH_KEYBOARD_INTERACTIVE_UNRECOGNIZED_PROMPT'
  | 'AUTH_KEYBOARD_INTERACTIVE_MULTISTEP_UNSUPPORTED'
  | 'AUTH_FAILED'
  | 'AGENT_UNAVAILABLE'
  | 'CONNECTION_TIMEOUT'
  | 'CONNECTION_FAILED'
  | 'HOST_NOT_FOUND';

export type RemoteHostProbeResponse =
  | {
      ok: true;
      host: RemoteHost;
      latencyMs: number;
      capabilities: RemoteHostCapabilities;
    }
  | {
      ok: false;
      code: RemoteHostErrorCode;
      message: string;
      challenge?: RemoteHostFingerprintChallenge;
      host?: RemoteHost;
    };

export type SshConfigImportCandidate = {
  alias: string;
  host: string;
  port: number;
  username: string;
  privateKeyPath: string;
  authMethod: RemoteHostAuthMethod;
  duplicateOfId?: string;
  duplicateOfName?: string;
  warnings: string[];
};

export type SshConfigImportPreview = {
  configPath: string;
  exists: boolean;
  candidates: SshConfigImportCandidate[];
  warnings: string[];
};

export type RemoteHostTerminalOpenResult =
  | {
      ok: true;
      sessionId: string;
      host: RemoteHost;
    }
  | {
      ok: false;
      code: RemoteHostErrorCode;
      message: string;
      challenge?: RemoteHostFingerprintChallenge;
    };

export type RemoteTunnelStatus = 'stopped' | 'running' | 'error';

export type RemoteTunnel = {
  id: string;
  hostId: string;
  hostName?: string;
  name: string;
  localHost: string;
  localPort: number;
  remoteHost: string;
  remotePort: number;
  status: RemoteTunnelStatus;
  boundPort: number | null;
  activeConnections: number;
  lastError: string;
  startedAt: number | null;
  createdAt: number;
  updatedAt: number;
};

export type RemoteTunnelInput = {
  id?: string;
  hostId: string;
  name: string;
  localHost?: string;
  localPort: number;
  remoteHost?: string;
  remotePort: number;
};

export type RemoteTunnelStartResult =
  | {
      ok: true;
      tunnel: RemoteTunnel;
    }
  | {
      ok: false;
      code: RemoteHostErrorCode | 'TUNNEL_BIND_FAILED';
      message: string;
      challenge?: RemoteHostFingerprintChallenge;
      tunnel?: RemoteTunnel;
    };

export type RemoteWorkspace = {
  id: string;
  hostId: string;
  hostName?: string;
  hostEndpoint?: string;
  name: string;
  remotePath: string;
  description: string;
  createdAt: number;
  updatedAt: number;
};

export type RemoteWorkspaceInput = {
  id?: string;
  hostId: string;
  name: string;
  remotePath: string;
  description?: string;
};

export type RemoteSftpEntry = {
  name: string;
  path: string;
  kind: 'directory' | 'file' | 'symlink';
  size: number;
  mtimeMs: number;
};

export type RemoteWorkspaceListDirResult =
  | {
      ok: true;
      path: string;
      entries: RemoteSftpEntry[];
      truncated: boolean;
    }
  | {
      ok: false;
      code: RemoteHostErrorCode | 'PATH_OUT_OF_BOUNDS' | 'SFTP_ERROR';
      message: string;
      challenge?: RemoteHostFingerprintChallenge;
    };

export type RemoteWorkspaceReadFileResult =
  | {
      ok: true;
      path: string;
      content: string;
      size: number;
      sha256: string;
      mtimeMs: number;
      isBinary: boolean;
    }
  | {
      ok: false;
      code: RemoteHostErrorCode | 'PATH_OUT_OF_BOUNDS' | 'FILE_TOO_LARGE' | 'SFTP_ERROR';
      message: string;
      challenge?: RemoteHostFingerprintChallenge;
    };

export type RemoteWorkspaceWriteFileResult =
  | {
      ok: true;
      path: string;
      sha256: string;
      size: number;
      atomicRename: 'posix-rename' | 'sftp-rename-fallback';
    }
  | {
      ok: false;
      code:
        | RemoteHostErrorCode
        | 'PATH_OUT_OF_BOUNDS'
        | 'CAS_CONFLICT'
        | 'FILE_NOT_FOUND'
        | 'FILE_TOO_LARGE'
        | 'SFTP_ERROR';
      message: string;
      actualSha256?: string;
      challenge?: RemoteHostFingerprintChallenge;
    };

export type RemotePlacementState =
  | 'reserved'
  | 'dispatching'
  | 'accepted'
  | 'running'
  | 'stopping'
  | 'exited'
  | 'stopped'
  | 'failed'
  | 'start_unknown'
  | 'stop_unknown'
  | 'abandoned'
  | 'fenced';

export type RemotePlacementDriver = 'claude' | 'codex' | 'opencode' | 'pi' | 'custom';

export type RemotePlacementSummary = {
  requestKey: string;
  dispatchId: string;
  taskId: string;
  taskTitle: string;
  hostId: string;
  hostName?: string;
  driver: RemotePlacementDriver;
  hostRevision: number;
  ownerGeneration: number;
  hostBootId: string;
  agentPid: number | null;
  agentProcStartTime: string;
  wrapperPid: number | null;
  consumerGeneration: number;
  workdir: string;
  commandSummary: string;
  hasTmux: boolean;
  tmuxSession: string;
  state: RemotePlacementState;
  dispatchStartedAt: number | null;
  neverSentAt: number | null;
  acceptedAt: number | null;
  finishedAt: number | null;
  exitCodeHint: number | null;
  exitSignalHint: string;
  failureReason: string;
  adjudicationNote: string;
  advisoryConflict: boolean;
  createdAt: number;
  updatedAt: number;
};

export type RemotePlacementLaunchInput = {
  hostId: string;
  workspaceId?: string;
  taskTitle: string;
  description?: string;
  parentTaskId?: string;
  driver: RemotePlacementDriver;
  command: string;
  workdir?: string;
  forceTakeover?: boolean;
  allowStaleBase?: boolean;
};

export type RemotePlacementLogsResult =
  | {
      ok: true;
      source: 'tmux' | 'log-files';
      stdout: string;
      stderr: string;
      truncated: boolean;
    }
  | {
      ok: false;
      code: RemoteHostErrorCode | 'PLACEMENT_NOT_FOUND';
      message: string;
      challenge?: RemoteHostFingerprintChallenge;
    };

export type RemotePlacementActionResult =
  | {
      ok: true;
      placement: RemotePlacementSummary;
      note?: string;
    }
  | {
      ok: false;
      code:
        | RemoteHostErrorCode
        | 'FENCE_REJECTED'
        | 'OWNER_FENCED'
        | 'CIRCUIT_BROKEN'
        | 'NESTING_LIMIT'
        | 'WORKTREE_STALE_BASE'
        | 'ILLEGAL_TRANSITION'
        | 'PLACEMENT_NOT_FOUND';
      behindCount?: number;
      message: string;
      placement?: RemotePlacementSummary;
      challenge?: RemoteHostFingerprintChallenge;
    };

export type RemotePlacementAdjudicationDecision =
  | 'confirm_running'
  | 'confirm_never_started'
  | 'confirm_stopped'
  | 'abandon';

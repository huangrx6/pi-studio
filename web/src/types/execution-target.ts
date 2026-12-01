/**
 * Shared execution-target and workspace-reference contracts.
 * Reserved cleanly from Phase 1 so main chat workspaces, terminals, plans,
 * subagents, and heterogeneous Team Bots can target either local or remote hosts
 * without ad-hoc fields or breaking schema migrations.
 */

export type ExecutionTarget =
  | { kind: 'local' }
  | { kind: 'remote-host'; hostId: string };

export type WorkspaceRef = {
  /** Local canonical path or `remote://<hostId>/<encodedPath>`. */
  key: string;
  target: ExecutionTarget;
  /** Local absolute path or remote POSIX path. */
  path: string;
  hostId?: string;
  displayName?: string;
};

/** Read-only remote fence (probe / reconcile / sftp.read). */
export type ReadRemoteFence = {
  hostId: string;
  hostRevision: number;
  expectedHostBootId?: string;
  readyOnly: boolean;
};

/** Fail-closed mutating remote fence (Phase 2/3 remote write/launch/stop). */
export type MutateRemoteFence = {
  hostId: string;
  hostRevision: number;
  expectedHostBootId: string;
  ownerGeneration: number;
  readyOnly: true;
};

export type AgentDriver =
  | 'pi'
  | 'claude-code'
  | 'opencode'
  | 'codex'
  | 'zcode'
  | 'workbuddy'
  | 'antigravity'
  | 'custom-cli'
  | 'remote-acp';

export type AgentRuntimeBinding = {
  driver: AgentDriver;
  target: ExecutionTarget;
  command?: string;
  workdir?: string;
  args?: string[];
  persistSession?: 'none' | 'tmux';
  tunnelPort?: number;
  envSecretIds?: string[];
};

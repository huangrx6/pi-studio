import type { ExtensionSettingsPage } from './extension-types';

export type ToolWindowContext = {
  key: string;
  title: string;
  cwd?: string;
  sessionId?: string;
  workspaces?: Array<{ name: string; path: string }>;
};

export type ToolWindowRequest =
  | { kind: 'browser'; tabId?: string; url?: string; library?: 'history' | 'downloads'; background?: boolean }
  | { kind: 'terminal'; tabId?: string; remoteHostId?: string; title?: string }
  | { kind: 'extension'; panelId: string; title?: string };

export type ToolWindowAction =
  | { kind: 'file'; path: string }
  | { kind: 'prompt'; text: string; submit: boolean }
  | { kind: 'temporary'; options: { prompt?: string; title?: string; autoSubmit?: boolean } }
  | { kind: 'settings'; page: ExtensionSettingsPage | 'terminal' | 'browser' }
  | { kind: 'focus-owner'; targetOwnerKey: string; cwd?: string };

export type ToolTab = {
  id: string;
  kind: ToolWindowRequest['kind'];
  title: string;
  customTitle?: string;
  url?: string;
  panelId?: string;
  remoteHostId?: string;
  originKey?: string;
  originTitle?: string;
  originCwd?: string;
  originSessionId?: string;
  originWorkspaceName?: string;
  contextLocked?: boolean;
  suspended?: boolean;
  loadGuest?: boolean;
  loadRequest?: string;
  agentOwnerKey?: string;
  interrupted?: boolean;
  libraryRequest?: { id: string; view: 'history' | 'downloads' };
};

export type ToolWindowGroup = {
  mountId: string;
  context: ToolWindowContext;
  tabs: ToolTab[];
  active: string;
  lastManualActive?: string;
};
export type AgentStageMountState = 'slot' | 'parked' | 'window';
export type AgentTabStatusKind = 'idle' | 'running' | 'paused' | 'needs_you' | 'done' | 'error';
export type AgentTabStateProjection = {
  state: AgentTabStatusKind;
  step: number;
  total: number;
  action: string;
  label: string;
  needsYou: string;
  error: string;
  updatedAt?: number;
};
export type ToolWindowNativeMenuItem = {
  id?: string;
  label?: string;
  type?: 'normal' | 'separator';
  dividerBefore?: boolean;
  disabled?: boolean;
};
export type ToolWindowState = {
  groups: ToolWindowGroup[];
  key: string;
  visible: boolean;
  maximized: boolean;
  detached: boolean;
  alwaysOnTop?: boolean;
  globalPaused?: boolean;
  browserStage?: boolean;
  stageInPanel?: boolean;
  mountState?: AgentStageMountState;
  agentStageStates?: Record<string, AgentStageMountState>;
  agentTabStates?: Record<string, AgentTabStateProjection>;
};

export type ToolWindowDragHandle = 'move' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw';
export type ToolWindowDrag = {
  phase: 'start' | 'update' | 'end' | 'cancel';
  handle: ToolWindowDragHandle;
  x: number;
  y: number;
};

export type ToolWindowCommand =
  | { kind: 'open'; request: ToolWindowRequest }
  | { kind: 'activate' | 'close' | 'restart'; id: string }
  | { kind: 'close-tabs'; ids: string[]; keepId?: string }
  | { kind: 'rename'; id: string; title: string }
  | { kind: 'toggle-context-lock'; id: string }
  | { kind: 'update'; id: string; title?: string; url?: string; acknowledged?: string }
  | { kind: 'action'; action: ToolWindowAction }
  | { kind: 'status-detail'; panelId: string }
  | { kind: 'overlay'; open: boolean }
  | { kind: 'open-stage-window'; id: string }
  | { kind: 'start' | 'hide' | 'maximize' | 'detach' | 'embed' | 'toggle-always-on-top' };

export type QuitConfirmTerminalItem = {
  id: string;
  tabTitle: string;
  ownerKey: string;
  ownerTitle: string;
  ownerScope: 'session' | 'studio';
  remote: boolean;
  childProcesses: string[];
};

export type QuitConfirmActivity = {
  panelVisible: boolean;
  terminals: QuitConfirmTerminalItem[];
  totalRunningTerminals: number;
  busyTerminalCount: number;
  tunnelCount: number;
};

export type QuitConfirmRequest = {
  requestId: string;
  activity: QuitConfirmActivity;
};

export type QuitConfirmAction = 'cancel' | 'quit' | 'quit-clear';

export type FloatingWorkspaceLauncherPosition = 'statusbar' | 'floating' | 'both' | 'hidden';
export type FloatingWorkspaceTerminalCwdPolicy = 'workspace-first' | 'always-default';
export type FloatingWorkspaceEmptyPanelAction = 'picker' | 'terminal' | 'browser';
export type FloatingWorkspaceWindowMode = 'embedded' | 'detached';
export type FloatingWorkspaceSizePreset = 'compact' | 'standard' | 'large' | 'maximized';
export type FloatingWorkspaceScopeMode = 'per-session' | 'global';
export type FloatingWorkspaceQuitPolicy = 'ask' | 'keep' | 'clear';

export type FloatingWorkspacePreferences = {
  enabled: boolean;
  launcherPosition: FloatingWorkspaceLauncherPosition;
  defaultTerminalCwd: string;
  terminalCwdPolicy: FloatingWorkspaceTerminalCwdPolicy;
  emptyPanelAction: FloatingWorkspaceEmptyPanelAction;
  defaultWindowMode: FloatingWorkspaceWindowMode;
  defaultSizePreset: FloatingWorkspaceSizePreset;
  rememberPlacement: boolean;
  alwaysOnTop: boolean;
  scopeMode: FloatingWorkspaceScopeMode;
  autoHideOnDialog: boolean;
  quitPolicy: FloatingWorkspaceQuitPolicy;
};

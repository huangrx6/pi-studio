export type NotificationCompletedMode = 'all' | 'errors-only';
export type NotificationFocusSuppressionMode = 'active-item' | 'window';

export type NotificationCategory =
  | 'agent-completed'
  | 'agent-error'
  | 'agent-input'
  | 'terminal-bell'
  | 'plan'
  | 'team'
  | 'disk-space'
  | 'browser-tabs'
  | 'test';

export type NotificationPreferences = {
  enabled: boolean;
  agentCompleted: boolean;
  agentCompletedMode: NotificationCompletedMode;
  agentNeedsInput: boolean;
  terminalBell: boolean;
  scheduledPlans: boolean;
  teamUpdates: boolean;
  notifyHiddenWorkspaces: boolean;
  enabledSources: Record<string, boolean>;
  sound: string;
  urgentSound: string;
  suppressWhenFocused: boolean;
  focusSuppressionMode: NotificationFocusSuppressionMode;
  quietHoursEnabled: boolean;
  quietHoursStart: string;
  quietHoursEnd: string;
  quietHoursAllowUrgent: boolean;
  dockBounce: boolean;
  dockBadge: boolean;
  privacyMode: boolean;
  lowDiskSpace: boolean;
  lowDiskThresholdGb: number;
  hiddenBrowserTabs: boolean;
  hiddenBrowserTabsThreshold: number;
};

export type NotificationDeliveryStatus = {
  supported: boolean;
  state: 'unknown' | 'delivered' | 'failed' | 'unsupported';
  lastAttemptAt: number;
  lastDeliveredAt: number;
  lastError: string;
  unreadCount: number;
};

export type NotificationSoundOption = {
  id: string;
  label: string;
  description: string;
  previewable: boolean;
};

export type NotificationSourceItem = {
  id: string;
  label: string;
  kind: 'local' | 'remote-host';
  detail: string;
};

export type NotificationRoute =
  | { kind: 'session'; id: string; cwd?: string; title?: string }
  | { kind: 'terminal'; terminalId?: string }
  | { kind: 'browser'; tabId?: string }
  | { kind: 'settings'; tab?: string }
  | { kind: 'plans'; planId?: string }
  | { kind: 'team'; view?: 'inbox' | 'board' };

export type NotificationHistoryItem = {
  id: string;
  category: NotificationCategory;
  title: string;
  body: string;
  urgent: boolean;
  sourceId: string;
  sourceLabel: string;
  createdAt: number;
  read: boolean;
  route: NotificationRoute | null;
};

export type NotificationHealthSummary = {
  diskFreeGb: number | null;
  diskTotalGb: number | null;
  diskCheckedAt: number;
  hiddenBrowserTabs: number;
  totalBrowserTabs: number;
  browserMemorySaverEnabled: boolean;
};

export type NotificationsSnapshot = {
  preferences: NotificationPreferences;
  status: NotificationDeliveryStatus;
  sounds: NotificationSoundOption[];
  sources: NotificationSourceItem[];
  history: NotificationHistoryItem[];
  health: NotificationHealthSummary;
  platform: string;
};

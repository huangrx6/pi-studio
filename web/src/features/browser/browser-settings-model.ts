import type { useActionConfirmation } from '../../shared/ui/ConfirmDialog';

export const ZOOM_OPTIONS = [
  { value: '75', label: '75%' },
  { value: '80', label: '80%' },
  { value: '90', label: '90%' },
  { value: '100', label: '100%' },
  { value: '110', label: '110%' },
  { value: '125', label: '125%' },
  { value: '150', label: '150%' },
];

export const APPEARANCE_OPTIONS: ReadonlyArray<{ value: 'system' | 'light' | 'dark'; label: string }> = [
  { value: 'system', label: '跟随应用' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
];

export const LINK_TARGET_OPTIONS: ReadonlyArray<{ value: 'workbench' | 'system'; label: string }> = [
  { value: 'workbench', label: '工作台浏览器' },
  { value: 'system', label: '系统浏览器' },
];

export const PROFILE_MODE_OPTIONS: ReadonlyArray<{ value: 'shared' | 'workspace'; label: string }> = [
  { value: 'shared', label: '共享默认' },
  { value: 'workspace', label: '按工作区隔离' },
];

export type BrowserMediaPermissions = {
  camera: boolean;
  microphone: boolean;
  notifications: boolean;
  clipboard: boolean;
  geolocation: boolean;
  fullscreen: boolean;
};

export type BrowserProfile = {
  id: string;
  name: string;
  partition: string;
  builtIn?: boolean;
};

export type BrowserPreferences = {
  agentControlEnabled: boolean;
  defaultHomepage?: string;
  defaultSearchEngine?: string;
  defaultZoom?: number;
  memorySaverEnabled?: boolean;
  memorySaverIdleHours?: number;
  browserAppearance?: string;
  showFullUrl: boolean;
  webLinkOpenTarget: string;
  localLinkOpenTarget: string;
  openLinksInBackground?: boolean;
  linkOpenInstructAgent?: boolean;
  linkOpenBlockExternal?: boolean;
  mediaPermissions?: BrowserMediaPermissions;
  profileMode?: string;
  activeProfileId?: string;
  profiles?: BrowserProfile[];
  requireBiometricForPasswords?: boolean;
  extensionsEnabled?: boolean;
  annotatedScreenshots: string;
  askDownloadPath: boolean;
  downloadDirectory: string;
  historyAccess: string;
  evaluateEnabled: boolean;
  cdpEnabled: boolean;
  externalChromeEnabled: boolean;
  externalChromeEndpoint: string;
  defaultDownloadDirectory?: string;
  biometricSupported?: boolean;
  biometricLabel?: string;
};

export const MEDIA_PERMISSION_ITEMS: ReadonlyArray<{
  key: keyof BrowserMediaPermissions;
  title: string;
  description: string;
}> = [
  { key: 'camera', title: '摄像头', description: '视频会议与网页拍摄' },
  { key: 'microphone', title: '麦克风', description: '语音输入与在线通话' },
  { key: 'notifications', title: '桌面通知', description: '允许站点推送系统提醒' },
  { key: 'clipboard', title: '剪贴板读取', description: '允许站点读取剪贴板内容' },
  { key: 'geolocation', title: '地理位置', description: '地图与定位服务' },
  { key: 'fullscreen', title: '网页全屏', description: '视频与演示页面全屏' },
];

export const ACTION_OPTIONS = [
  { value: 'navigate', label: '浏览' },
  { value: 'read', label: '读取' },
  { value: 'act', label: '操作' },
  { value: 'download', label: '下载' },
  { value: 'dialog', label: '对话框' },
  { value: 'evaluate', label: '脚本' },
  { value: 'cdp', label: 'CDP' },
];

export const DECISION_OPTIONS = [
  { value: 'allow', label: '允许' },
  { value: 'ask', label: '需要批准' },
  { value: 'deny', label: '拒绝' },
];

export type SitePolicy = {
  id: string;
  originPattern: string;
  actionClass: string;
  decision: string;
  note?: string;
};

export type ExternalTarget = {
  id: string;
  type: string;
  title: string;
  url: string;
};

export type PasswordRow = {
  id: string;
  origin: string;
  username: string;
  note?: string;
  updatedAt?: number;
};

export type ContactRow = {
  id: string;
  name: string;
  phone?: string;
  email?: string;
  address?: string;
  updatedAt?: number;
};

export type ExtensionRow = {
  id: string;
  name: string;
  version?: string;
  path?: string;
  enabled?: boolean;
  loaded?: boolean;
};

export type ChromeExtensionCandidate = {
  id: string;
  name: string;
  description?: string;
  version?: string;
  browser: string;
  profile?: string;
  path: string;
  installed?: boolean;
};

export type ExtensionPermissionDenied = {
  browser: string;
  dir: string;
  code: string;
};

export type CookieStats = {
  count: number;
  domains: Array<{ domain: string; count: number }>;
};

export const DEFAULT_MEDIA_PERMISSIONS: BrowserMediaPermissions = {
  camera: false,
  microphone: false,
  notifications: false,
  clipboard: false,
  geolocation: false,
  fullscreen: true,
};

export const DEFAULT_PROFILES: BrowserProfile[] = [
  { id: 'default', name: '默认', partition: 'persist:pi-browser', builtIn: true },
];

export const emptyPrefs = (): BrowserPreferences => ({
  agentControlEnabled: true,
  defaultHomepage: '',
  defaultSearchEngine: 'google',
  defaultZoom: 100,
  memorySaverEnabled: false,
  memorySaverIdleHours: 4,
  browserAppearance: 'system',
  showFullUrl: false,
  webLinkOpenTarget: 'workbench',
  localLinkOpenTarget: 'workbench',
  openLinksInBackground: false,
  linkOpenInstructAgent: true,
  linkOpenBlockExternal: true,
  mediaPermissions: { ...DEFAULT_MEDIA_PERMISSIONS },
  profileMode: 'shared',
  activeProfileId: 'default',
  profiles: DEFAULT_PROFILES,
  requireBiometricForPasswords: false,
  extensionsEnabled: true,
  annotatedScreenshots: 'always',
  askDownloadPath: false,
  downloadDirectory: '',
  historyAccess: 'ask',
  evaluateEnabled: false,
  cdpEnabled: false,
  externalChromeEnabled: false,
  externalChromeEndpoint: 'http://127.0.0.1:9222',
  biometricSupported: false,
  biometricLabel: 'Touch ID',
});

export function labelForAction(value: string) {
  return ACTION_OPTIONS.find((row) => row.value === value)?.label || value;
}

export function labelForDecision(value: string) {
  return DECISION_OPTIONS.find((row) => row.value === value)?.label || value;
}

// All sections share one in-flight settings operation and its cancellation generation.
export type BrowserSectionProps = {
  prefs: BrowserPreferences;
  busy: string;
  setBusy: (value: string) => void;
  generation: { current: number };
  confirmation: ReturnType<typeof useActionConfirmation>;
  patch: (partial: Partial<BrowserPreferences>) => Promise<void>;
};

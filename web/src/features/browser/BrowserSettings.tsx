import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  AppWindow,
  Check,
  ChevronLeft,
  ChevronRight,
  Cookie,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  Globe,
  History,
  KeyRound,
  Link2,
  Mail,
  MapPin,
  Phone,
  Plus,
  RefreshCw,
  Search,
  TerminalSquare,
  Trash2,
  Upload,
  UserRound,
} from 'lucide-react';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import { SettingsEmptyState } from '../../shared/settings/SettingsEmptyState';
import { BrowserInlineBadge } from '../../shared/settings/SettingsEmptyVisuals';
import { PreferenceGroup, PreferenceRow } from '../../shared/settings/PreferenceGroup';
import { SegmentedControl } from '../../shared/settings/SegmentedControl';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { LoadingState } from '../../shared/ui/LoadingState';
import { useDeferredEnter } from '../../shared/ui/useDeferredEnter';
import { Select } from '../../shared/ui/Select';
import { Stepper } from '../../shared/ui/Stepper';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import type { ModalDismiss } from '../../shared/ui/useModalDialog';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { errorText } from '../../shared/lib/error-text';
import { BROWSER_CLEAR_DESCRIPTION, clearBrowserProfile, type BrowserLibraryView } from './browser-history';
import { SEARCH_ENGINE_CATALOG } from './browser-target';
import { BrowserLibraryDialog } from './BrowserLibraryDialog';
import './styles/browser-settings.css';

const VAULT_PAGE_SIZE = 5;
const emptyPasswordDraft = () => ({ origin: '', username: '', password: '', note: '' });
const emptyContactDraft = () => ({ name: '', phone: '', email: '', address: '' });

function displayOriginHost(origin: string) {
  try {
    const parsed = new URL(origin);
    return parsed.host || origin;
  } catch {
    return origin;
  }
}

const ZOOM_OPTIONS = [
  { value: '75', label: '75%' },
  { value: '80', label: '80%' },
  { value: '90', label: '90%' },
  { value: '100', label: '100%' },
  { value: '110', label: '110%' },
  { value: '125', label: '125%' },
  { value: '150', label: '150%' },
];

const APPEARANCE_OPTIONS: ReadonlyArray<{ value: 'system' | 'light' | 'dark'; label: string }> = [
  { value: 'system', label: '跟随应用' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
];

const LINK_TARGET_OPTIONS: ReadonlyArray<{ value: 'workbench' | 'system'; label: string }> = [
  { value: 'workbench', label: '工作台浏览器' },
  { value: 'system', label: '系统浏览器' },
];

const PROFILE_MODE_OPTIONS: ReadonlyArray<{ value: 'shared' | 'workspace'; label: string }> = [
  { value: 'shared', label: '共享默认' },
  { value: 'workspace', label: '按工作区隔离' },
];

type BrowserMediaPermissions = {
  camera: boolean;
  microphone: boolean;
  notifications: boolean;
  clipboard: boolean;
  geolocation: boolean;
  fullscreen: boolean;
};

type BrowserProfile = {
  id: string;
  name: string;
  partition: string;
  builtIn?: boolean;
};

type BrowserPreferences = {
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

const MEDIA_PERMISSION_ITEMS: ReadonlyArray<{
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

const ACTION_OPTIONS = [
  { value: 'navigate', label: '浏览' },
  { value: 'read', label: '读取' },
  { value: 'act', label: '操作' },
  { value: 'download', label: '下载' },
  { value: 'dialog', label: '对话框' },
  { value: 'evaluate', label: '脚本' },
  { value: 'cdp', label: 'CDP' },
];

const DECISION_OPTIONS = [
  { value: 'allow', label: '允许' },
  { value: 'ask', label: '需要批准' },
  { value: 'deny', label: '拒绝' },
];

type SitePolicy = {
  id: string;
  originPattern: string;
  actionClass: string;
  decision: string;
  note?: string;
};

type ExternalTarget = {
  id: string;
  type: string;
  title: string;
  url: string;
};

type PasswordRow = {
  id: string;
  origin: string;
  username: string;
  note?: string;
  updatedAt?: number;
};

type ContactRow = {
  id: string;
  name: string;
  phone?: string;
  email?: string;
  address?: string;
  updatedAt?: number;
};

type ExtensionRow = {
  id: string;
  name: string;
  version?: string;
  path?: string;
  enabled?: boolean;
  loaded?: boolean;
};

type ChromeExtensionCandidate = {
  id: string;
  name: string;
  description?: string;
  version?: string;
  browser: string;
  profile?: string;
  path: string;
  installed?: boolean;
};

type ExtensionPermissionDenied = {
  browser: string;
  dir: string;
  code: string;
};

type CookieStats = {
  count: number;
  domains: Array<{ domain: string; count: number }>;
};

const DEFAULT_MEDIA_PERMISSIONS: BrowserMediaPermissions = {
  camera: false,
  microphone: false,
  notifications: false,
  clipboard: false,
  geolocation: false,
  fullscreen: true,
};

const DEFAULT_PROFILES: BrowserProfile[] = [
  { id: 'default', name: '默认', partition: 'persist:pi-browser', builtIn: true },
];

const emptyPrefs = (): BrowserPreferences => ({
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

let cachedBrowserPrefs: BrowserPreferences | null = null;
let cachedBrowserPolicies: SitePolicy[] = [];

export function BrowserSettings({ onOpenBrowser }: { onOpenBrowser?: (url?: string) => void } = {}) {
  const [prefs, setPrefs] = useState<BrowserPreferences | null>(cachedBrowserPrefs);
  const [homepageDraft, setHomepageDraft] = useState(cachedBrowserPrefs?.defaultHomepage || '');
  const [idleHoursDraft, setIdleHoursDraft] = useState(String(cachedBrowserPrefs?.memorySaverIdleHours ?? 4));
  const [libraryView, setLibraryView] = useState<BrowserLibraryView | null>(null);
  const [policies, setPolicies] = useState<SitePolicy[]>(cachedBrowserPolicies);
  const [busy, setBusy] = useState(cachedBrowserPrefs ? '' : 'load');
  const [policyDraft, setPolicyDraft] = useState({ originPattern: '', actionClass: 'act', decision: 'allow' });
  const [externalTargets, setExternalTargets] = useState<ExternalTarget[]>([]);
  const [externalWarning, setExternalWarning] = useState('');
  const [externalEndpointLabel, setExternalEndpointLabel] = useState('');

  // Profiles & Cookies
  const [cookieStatsByProfile, setCookieStatsByProfile] = useState<Record<string, CookieStats>>({});
  const [profileDialogOpen, setProfileDialogOpen] = useState(false);
  const [profileNameDraft, setProfileNameDraft] = useState('');

  // Passwords & Contacts
  const [passwords, setPasswords] = useState<PasswordRow[]>([]);
  const [passwordAvailable, setPasswordAvailable] = useState(true);
  const [passwordLocked, setPasswordLocked] = useState(false);
  const [passwordDraft, setPasswordDraft] = useState(emptyPasswordDraft);
  const [passwordDialogOpen, setPasswordDialogOpen] = useState(false);
  const [passwordQuery, setPasswordQuery] = useState('');
  const [passwordPage, setPasswordPage] = useState(1);
  const revealRequest = useRef(0);
  const [revealedPasswordId, setRevealedPasswordId] = useState('');
  const [revealedPasswordValue, setRevealedPasswordValue] = useState('');
  const [contacts, setContacts] = useState<ContactRow[]>([]);
  const [contactDraft, setContactDraft] = useState(emptyContactDraft);
  const [contactDialogOpen, setContactDialogOpen] = useState(false);
  const [contactQuery, setContactQuery] = useState('');
  const [contactPage, setContactPage] = useState(1);

  // Extensions
  const [extensions, setExtensions] = useState<ExtensionRow[]>([]);
  const [extensionsSupported, setExtensionsSupported] = useState(true);
  const [storeInput, setStoreInput] = useState('');
  const [chromeScanned, setChromeScanned] = useState<ChromeExtensionCandidate[] | null>(null);
  const [chromeScanDenied, setChromeScanDenied] = useState<ExtensionPermissionDenied[]>([]);

  const generation = useRef(0);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const confirmation = useActionConfirmation();
  const showToast = useSettingsToast();

  const refreshCookieStats = useCallback(async (profiles: BrowserProfile[]) => {
    if (!window.piApi.browserCookiesStats) return;
    const entries = await Promise.all(
      profiles.map(async (profile) => {
        try {
          const res = await window.piApi.browserCookiesStats?.({ profileId: profile.id, partition: profile.partition });
          return [profile.id, { count: Number(res?.count || 0), domains: Array.isArray(res?.domains) ? res.domains : [] }] as const;
        } catch {
          return [profile.id, { count: 0, domains: [] }] as const;
        }
      }),
    );
    setCookieStatsByProfile(Object.fromEntries(entries));
  }, []);

  const load = useCallback(async () => {
    const id = ++generation.current;
    if (!cachedBrowserPrefs) setBusy('load');
    try {
      const [settings, policyResult, passwordResult, contactResult, extensionResult] = await Promise.all([
        window.piApi.browserAdvancedSettings(),
        window.piApi.browserSitePolicies(),
        window.piApi.browserPasswords().catch(() => ({ ok: false, passwords: [], available: false, locked: false })),
        window.piApi.browserContacts().catch(() => ({ ok: false, contacts: [] })),
        window.piApi.browserExtensions().catch(() => ({ ok: false, extensions: [], supported: false })),
      ]);
      if (id !== generation.current) return;
      const nextPrefs: BrowserPreferences = {
        ...emptyPrefs(),
        ...settings,
        mediaPermissions: { ...DEFAULT_MEDIA_PERMISSIONS, ...(settings?.mediaPermissions || {}) },
        profiles: Array.isArray(settings?.profiles) && settings.profiles.length > 0 ? settings.profiles : DEFAULT_PROFILES,
      };
      const nextPolicies = Array.isArray(policyResult?.policies) ? policyResult.policies as SitePolicy[] : [];
      cachedBrowserPrefs = nextPrefs;
      cachedBrowserPolicies = nextPolicies;
      setPrefs(nextPrefs);
      setHomepageDraft(nextPrefs.defaultHomepage || '');
      setIdleHoursDraft(String(nextPrefs.memorySaverIdleHours ?? 4));
      setPolicies(nextPolicies);
      setPasswords(Array.isArray(passwordResult?.passwords) ? passwordResult.passwords as PasswordRow[] : []);
      setPasswordAvailable(passwordResult?.available !== false);
      setPasswordLocked(passwordResult?.locked === true);
      setContacts(Array.isArray(contactResult?.contacts) ? contactResult.contacts as ContactRow[] : []);
      setExtensions(Array.isArray(extensionResult?.extensions) ? extensionResult.extensions as ExtensionRow[] : []);
      setExtensionsSupported(extensionResult?.supported !== false);
      void refreshCookieStats(nextPrefs.profiles || DEFAULT_PROFILES);
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }, [refreshCookieStats, showToast]);

  useEffect(() => {
    if (prefs) cachedBrowserPrefs = prefs;
  }, [prefs]);
  useEffect(() => {
    cachedBrowserPolicies = policies;
  }, [policies]);

  useEffect(() => {
    void load();
    return () => {
      generation.current += 1;
    };
  }, [load]);

  const filteredPasswords = useMemo(() => {
    const q = passwordQuery.trim().toLowerCase();
    if (!q) return passwords;
    return passwords.filter((row) => (
      row.origin.toLowerCase().includes(q)
      || row.username.toLowerCase().includes(q)
      || String(row.note || '').toLowerCase().includes(q)
    ));
  }, [passwords, passwordQuery]);

  const passwordTotalPages = Math.max(1, Math.ceil(filteredPasswords.length / VAULT_PAGE_SIZE));
  const safePasswordPage = Math.min(passwordPage, passwordTotalPages);
  const visiblePasswords = useMemo(
    () => filteredPasswords.slice((safePasswordPage - 1) * VAULT_PAGE_SIZE, safePasswordPage * VAULT_PAGE_SIZE),
    [filteredPasswords, safePasswordPage],
  );

  const filteredContacts = useMemo(() => {
    const q = contactQuery.trim().toLowerCase();
    if (!q) return contacts;
    return contacts.filter((row) => (
      row.name.toLowerCase().includes(q)
      || String(row.phone || '').toLowerCase().includes(q)
      || String(row.email || '').toLowerCase().includes(q)
      || String(row.address || '').toLowerCase().includes(q)
    ));
  }, [contacts, contactQuery]);

  const contactTotalPages = Math.max(1, Math.ceil(filteredContacts.length / VAULT_PAGE_SIZE));
  const safeContactPage = Math.min(contactPage, contactTotalPages);
  const visibleContacts = useMemo(
    () => filteredContacts.slice((safeContactPage - 1) * VAULT_PAGE_SIZE, safeContactPage * VAULT_PAGE_SIZE),
    [filteredContacts, safeContactPage],
  );

  useEffect(() => {
    if (passwordPage > passwordTotalPages) setPasswordPage(passwordTotalPages);
  }, [passwordPage, passwordTotalPages]);

  useEffect(() => {
    if (contactPage > contactTotalPages) setContactPage(contactTotalPages);
  }, [contactPage, contactTotalPages]);

  function passwordDraftDirty() {
    return Boolean(
      passwordDraft.origin.trim()
      || passwordDraft.username.trim()
      || passwordDraft.password
      || passwordDraft.note.trim(),
    );
  }

  function contactDraftDirty() {
    return Boolean(
      contactDraft.name.trim()
      || contactDraft.phone.trim()
      || contactDraft.email.trim()
      || contactDraft.address.trim(),
    );
  }

  async function openPasswordDialog() {
    setPasswordDraft(emptyPasswordDraft());
    setPasswordDialogOpen(true);
  }

  async function closePasswordDialog(dismiss?: ModalDismiss) {
    if (busy === 'password') return;
    if (passwordDraftDirty()) {
      const accepted = await confirmation.confirm({
        title: '丢弃未保存的密码？',
        description: '关闭后将清空当前填写的内容，不会写入本机。',
        confirmLabel: '丢弃并关闭',
        tone: 'danger',
      });
      if (!accepted) return;
    }
    const close = () => {
      setPasswordDialogOpen(false);
      setPasswordDraft(emptyPasswordDraft());
    };
    if (dismiss) await dismiss(close); else close();
  }

  async function openContactDialog() {
    setContactDraft(emptyContactDraft());
    setContactDialogOpen(true);
  }

  async function closeContactDialog(dismiss?: ModalDismiss) {
    if (busy === 'contact') return;
    if (contactDraftDirty()) {
      const accepted = await confirmation.confirm({
        title: '丢弃未保存的联系人？',
        description: '关闭后将清空当前填写的内容，不会写入本机。',
        confirmLabel: '丢弃并关闭',
        tone: 'danger',
      });
      if (!accepted) return;
    }
    const close = () => {
      setContactDialogOpen(false);
      setContactDraft(emptyContactDraft());
    };
    if (dismiss) await dismiss(close); else close();
  }

  async function patch(
    partial: Partial<BrowserPreferences>,
    confirmOptions?: { title: string; description?: string; confirmLabel?: string; tone?: 'default' | 'danger' },
  ) {
    const current = prefsRef.current;
    if (!current || busy) return;
    if (confirmOptions) {
      const accepted = await confirmation.confirm({
        title: confirmOptions.title,
        description: confirmOptions.description,
        confirmLabel: confirmOptions.confirmLabel || '开启',
        tone: confirmOptions.tone || 'default',
      });
      if (!accepted) return;
    }
    const id = ++generation.current;
    const optimistic: BrowserPreferences = {
      ...current,
      ...partial,
      mediaPermissions: partial.mediaPermissions
        ? { ...DEFAULT_MEDIA_PERMISSIONS, ...partial.mediaPermissions }
        : current.mediaPermissions,
    };
    cachedBrowserPrefs = optimistic;
    prefsRef.current = optimistic;
    setPrefs(optimistic);
    if (partial.defaultHomepage !== undefined) setHomepageDraft(optimistic.defaultHomepage || '');
    if (partial.memorySaverIdleHours !== undefined) setIdleHoursDraft(String(optimistic.memorySaverIdleHours ?? 4));
    try {
      const result = await window.piApi.browserSetPreferences(partial);
      if (id !== generation.current) return;
      const merged = result.preferences || result;
      const next: BrowserPreferences = {
        ...emptyPrefs(),
        ...merged,
        mediaPermissions: { ...DEFAULT_MEDIA_PERMISSIONS, ...(merged?.mediaPermissions || {}) },
        profiles: Array.isArray(merged?.profiles) && merged.profiles.length > 0 ? merged.profiles : DEFAULT_PROFILES,
      };
      cachedBrowserPrefs = next;
      prefsRef.current = next;
      setPrefs(next);
      if (partial.defaultHomepage !== undefined) setHomepageDraft(next.defaultHomepage || '');
      if (partial.memorySaverIdleHours !== undefined) setIdleHoursDraft(String(next.memorySaverIdleHours ?? 4));
      if (partial.extensionsEnabled !== undefined) {
        const extRes = await window.piApi.browserExtensions().catch(() => null);
        if (extRes && Array.isArray(extRes.extensions)) setExtensions(extRes.extensions as ExtensionRow[]);
      }
      showToast('已保存');
    } catch (cause) {
      if (id !== generation.current) return;
      cachedBrowserPrefs = current;
      prefsRef.current = current;
      setPrefs(current);
      if (partial.defaultHomepage !== undefined) setHomepageDraft(current.defaultHomepage || '');
      if (partial.memorySaverIdleHours !== undefined) setIdleHoursDraft(String(current.memorySaverIdleHours ?? 4));
      showToast(errorText(cause), 'error');
    }
  }

  async function saveHomepage() {
    if (!prefs || busy) return;
    const trimmed = homepageDraft.trim();
    if (trimmed && !/^https?:\/\//i.test(trimmed) && !/^[\w-]+(\.[\w-]+)+/.test(trimmed)) {
      showToast('请输入有效的 http(s) 主页地址，或留空使用空白页', 'error');
      return;
    }
    await patch({ defaultHomepage: trimmed });
  }

  async function saveIdleHours() {
    if (!prefs || busy) return;
    const num = Number(idleHoursDraft);
    if (!Number.isFinite(num) || num < 0.25 || num > 48) {
      showToast('休眠时长需在 0.25 到 48 小时之间', 'error');
      setIdleHoursDraft(String(prefs.memorySaverIdleHours ?? 4));
      return;
    }
    await patch({ memorySaverIdleHours: num });
  }

  async function toggleMediaPermission(key: keyof BrowserMediaPermissions, checked: boolean) {
    if (!prefs || busy) return;
    const current = { ...DEFAULT_MEDIA_PERMISSIONS, ...(prefs.mediaPermissions || {}) };
    await patch({ mediaPermissions: { ...current, [key]: checked } });
  }

  async function clearData(profile?: BrowserProfile) {
    const accepted = await confirmation.confirm({
      title: profile ? `清除「${profile.name}」的浏览数据？` : '清除浏览数据？',
      description: BROWSER_CLEAR_DESCRIPTION,
      confirmLabel: '清除数据',
      tone: 'danger',
    });
    if (!accepted) return;
    const id = ++generation.current;
    setBusy('clear');
    try {
      await clearBrowserProfile();
      if (profile && profile.id !== 'default') {
        await window.piApi.browserClearData({ profileId: profile.id, partition: profile.partition });
      }
      if (id === generation.current) {
        showToast('已清除浏览数据');
        if (prefs?.profiles) void refreshCookieStats(prefs.profiles);
      }
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  async function createProfile(dismiss: ModalDismiss) {
    const name = profileNameDraft.trim();
    if (!name) {
      showToast('请输入配置文件名称', 'error');
      return;
    }
    const id = ++generation.current;
    setBusy('profile');
    try {
      const result = await window.piApi.browserProfileCreate?.({ name });
      if (id !== generation.current) return;
      if (result?.preferences) {
        const next: BrowserPreferences = {
          ...emptyPrefs(),
          ...result.preferences,
          mediaPermissions: { ...DEFAULT_MEDIA_PERMISSIONS, ...(result.preferences.mediaPermissions || {}) },
          profiles: result.preferences.profiles || DEFAULT_PROFILES,
        };
        setPrefs(next);
        void refreshCookieStats(next.profiles || DEFAULT_PROFILES);
      }
      await dismiss(() => {
        setProfileDialogOpen(false);
        setProfileNameDraft('');
        showToast(`已创建配置文件「${name}」`);
      });
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  async function removeProfile(profile: BrowserProfile) {
    const accepted = await confirmation.confirm({
      title: `删除配置文件「${profile.name}」？`,
      description: '将删除该配置文件及其隔离存储的 Cookie 和登录状态，无法恢复。',
      confirmLabel: '删除配置',
      tone: 'danger',
    });
    if (!accepted) return;
    const id = ++generation.current;
    setBusy('profile');
    try {
      const result = await window.piApi.browserProfileRemove?.({ id: profile.id });
      if (id !== generation.current) return;
      if (result?.preferences) {
        const next: BrowserPreferences = {
          ...emptyPrefs(),
          ...result.preferences,
          mediaPermissions: { ...DEFAULT_MEDIA_PERMISSIONS, ...(result.preferences.mediaPermissions || {}) },
          profiles: result.preferences.profiles || DEFAULT_PROFILES,
        };
        setPrefs(next);
        void refreshCookieStats(next.profiles || DEFAULT_PROFILES);
      }
      showToast(`已删除配置文件「${profile.name}」`);
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  async function clearProfileCookies(profile: BrowserProfile) {
    const accepted = await confirmation.confirm({
      title: `清除「${profile.name}」的所有 Cookie？`,
      description: '清除后需要重新登录该配置文件中访问过的网站，不影响历史记录与已保存密码。',
      confirmLabel: '清除 Cookie',
      tone: 'danger',
    });
    if (!accepted) return;
    const id = ++generation.current;
    setBusy('cookie');
    try {
      const res = await window.piApi.browserCookiesClear?.({ profileId: profile.id, partition: profile.partition });
      if (id !== generation.current) return;
      showToast(`已清除 ${res?.cleared ?? 0} 条 Cookie`);
      if (prefs?.profiles) void refreshCookieStats(prefs.profiles);
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  async function importProfileCookies(profile: BrowserProfile) {
    const id = ++generation.current;
    setBusy('cookie');
    try {
      const res = await window.piApi.browserCookiesImport?.({ profileId: profile.id, partition: profile.partition });
      if (id !== generation.current || res?.cancelled) return;
      showToast(`已向「${profile.name}」导入 ${res?.imported ?? 0} 条 Cookie${res?.failed ? `（${res.failed} 条跳过）` : ''}`);
      if (prefs?.profiles) void refreshCookieStats(prefs.profiles);
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  async function pickDownloadDir() {
    const id = ++generation.current;
    setBusy('folder');
    try {
      const result = await window.piApi.browserPickDownloadDirectory();
      if (id !== generation.current) return;
      if (result.ok && result.preferences) {
        setPrefs({ ...emptyPrefs(), ...result.preferences });
        showToast(`下载目录：${result.path}`);
      }
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  async function addPolicy() {
    const originPattern = policyDraft.originPattern.trim();
    if (!originPattern) {
      showToast('请填写网站或模式，例如 example.com 或 *.example.com', 'error');
      return;
    }
    const id = ++generation.current;
    setBusy('policy');
    try {
      const result = await window.piApi.browserSitePolicyUpsert({
        originPattern,
        actionClass: policyDraft.actionClass,
        decision: policyDraft.decision,
      });
      if (id !== generation.current) return;
      setPolicies(Array.isArray(result.policies) ? result.policies as SitePolicy[] : []);
      setPolicyDraft((current) => ({ ...current, originPattern: '' }));
      showToast('已更新网站权限');
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  async function removePolicy(row: SitePolicy) {
    const accepted = await confirmation.confirm({
      title: '删除网站权限？',
      description: `将移除「${row.originPattern}」的自定义权限规则。`,
      confirmLabel: '删除规则',
      tone: 'danger',
    });
    if (!accepted) return;
    const id = ++generation.current;
    setBusy('policy');
    try {
      const result = await window.piApi.browserSitePolicyRemove({
        id: row.id,
        originPattern: row.originPattern,
        actionClass: row.actionClass,
      });
      if (id !== generation.current) return;
      setPolicies(Array.isArray(result.policies) ? result.policies as SitePolicy[] : []);
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  async function refreshExternal() {
    const id = ++generation.current;
    setBusy('external');
    setExternalWarning('');
    try {
      const result = await window.piApi.browserExternalTargets();
      if (id !== generation.current) return;
      setExternalTargets(Array.isArray(result.targets) ? result.targets : []);
      setExternalEndpointLabel(result.endpoint || '');
      setExternalWarning(result.warning || '');
      showToast(result.ok ? `已发现 ${result.targets?.length || 0} 个页面目标` : '未连接');
    } catch (cause) {
      if (id === generation.current) {
        setExternalTargets([]);
        showToast(errorText(cause), 'error');
      }
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  async function attachExternal(targetId: string) {
    const id = ++generation.current;
    setBusy('external');
    try {
      const result = await window.piApi.browserExternalAttach({ targetId });
      if (id !== generation.current) return;
      showToast(result.ok ? '已连接到外部 Chrome 标签' : '连接失败');
      if (result.warning) setExternalWarning(String(result.warning));
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  async function detachExternal() {
    const id = ++generation.current;
    setBusy('external');
    try {
      await window.piApi.browserExternalDetach({});
      if (id === generation.current) showToast('已断开全部外接会话');
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  async function savePassword(dismiss: ModalDismiss) {
    const origin = passwordDraft.origin.trim();
    const username = passwordDraft.username.trim();
    if (!origin || !username || !passwordDraft.password) {
      showToast('请填写网站、用户名和密码', 'error');
      return;
    }
    const id = ++generation.current;
    setBusy('password');
    try {
      const result = await window.piApi.browserPasswordUpsert({
        origin,
        username,
        password: passwordDraft.password,
        note: passwordDraft.note,
      });
      if (id !== generation.current) return;
      setPasswords(Array.isArray(result.passwords) ? result.passwords as PasswordRow[] : []);
      setPasswordDraft(emptyPasswordDraft());
      setPasswordPage(1);
      setRevealedPasswordId('');
      setRevealedPasswordValue('');
      await dismiss(() => {
        setPasswordDialogOpen(false);
        showToast('已保存密码');
      });
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  async function importPasswordsCsv() {
    const id = ++generation.current;
    setBusy('password');
    try {
      const res = await window.piApi.browserPasswordsImportCsv?.({});
      if (id !== generation.current || res?.cancelled) return;
      if (Array.isArray(res?.passwords)) setPasswords(res.passwords as PasswordRow[]);
      showToast(`已导入 ${res?.imported ?? 0} 条密码${res?.updated ? `，更新 ${res.updated} 条` : ''}`);
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  async function clearAllPasswords() {
    const accepted = await confirmation.confirm({
      title: '删除所有已保存的密码？',
      description: `将永久删除本机安全存储中的全部 ${passwords.length} 条密码，此操作不可恢复。`,
      confirmLabel: '全部删除',
      tone: 'danger',
    });
    if (!accepted) return;
    const id = ++generation.current;
    setBusy('password');
    try {
      await window.piApi.browserPasswordsClearAll?.();
      if (id !== generation.current) return;
      setPasswords([]);
      setRevealedPasswordId('');
      setRevealedPasswordValue('');
      showToast('已删除全部保存的密码');
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  async function removePassword(row: PasswordRow) {
    const accepted = await confirmation.confirm({
      title: '删除保存的密码？',
      description: `将删除 ${row.origin} 上账号 ${row.username} 的本机保存密码，此操作不可恢复。`,
      confirmLabel: '删除密码',
      tone: 'danger',
    });
    if (!accepted) return;
    const id = ++generation.current;
    setBusy('password');
    try {
      const result = await window.piApi.browserPasswordRemove({ id: row.id });
      if (id !== generation.current) return;
      setPasswords(Array.isArray(result.passwords) ? result.passwords as PasswordRow[] : []);
      if (revealedPasswordId === row.id) {
        setRevealedPasswordId('');
        setRevealedPasswordValue('');
      }
      showToast('已删除密码');
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  function hideRevealedPassword() {
    revealRequest.current++;
    setRevealedPasswordId('');
    setRevealedPasswordValue('');
  }

  async function toggleRevealPassword(row: PasswordRow) {
    if (revealedPasswordId === row.id) {
      hideRevealedPassword();
      return;
    }
    const id = ++generation.current;
    setBusy('password');
    try {
      const request = ++revealRequest.current;
      const result = await window.piApi.browserPasswordReveal({ id: row.id });
      if (id !== generation.current || request !== revealRequest.current) return;
      setRevealedPasswordId(row.id);
      setRevealedPasswordValue(result.password?.password || '');
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  async function copyRevealedPassword() {
    if (!revealedPasswordValue) return;
    try {
      await navigator.clipboard.writeText(revealedPasswordValue);
      showToast('密码已复制到剪贴板');
    } catch (cause) {
      showToast(errorText(cause), 'error');
    }
  }

  async function saveContact(dismiss: ModalDismiss) {
    const name = contactDraft.name.trim();
    if (!name) {
      showToast('请填写联系人姓名', 'error');
      return;
    }
    const id = ++generation.current;
    setBusy('contact');
    try {
      const result = await window.piApi.browserContactUpsert({ ...contactDraft, name });
      if (id !== generation.current) return;
      setContacts(Array.isArray(result.contacts) ? result.contacts as ContactRow[] : []);
      setContactPage(1);
      await dismiss(() => {
        setContactDraft(emptyContactDraft());
        setContactDialogOpen(false);
        showToast('已保存联系信息');
      });
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  async function removeContact(row: ContactRow) {
    const accepted = await confirmation.confirm({
      title: '删除联系人？',
      description: `将删除联系人「${row.name}」，此操作不可恢复。`,
      confirmLabel: '删除联系人',
      tone: 'danger',
    });
    if (!accepted) return;
    const id = ++generation.current;
    setBusy('contact');
    try {
      const result = await window.piApi.browserContactRemove({ id: row.id });
      if (id !== generation.current) return;
      setContacts(Array.isArray(result.contacts) ? result.contacts as ContactRow[] : []);
      showToast('已删除联系人');
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  async function loadExtension(explicitPath?: string) {
    const id = ++generation.current;
    setBusy('extension');
    try {
      const result = await window.piApi.browserExtensionLoad(explicitPath ? { path: explicitPath } : {});
      if (id !== generation.current) return;
      if (result.cancelled) return;
      setExtensions(Array.isArray(result.extensions) ? result.extensions as ExtensionRow[] : []);
      if (explicitPath && chromeScanned) {
        setChromeScanned((prev) => prev?.map((item) => (
          item.path === explicitPath ? { ...item, installed: true } : item
        )) || null);
      }
      showToast(result.ok ? '已加载扩展' : '未能加载扩展');
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  async function installStoreExtension() {
    const value = storeInput.trim();
    if (!value) {
      showToast('请输入 Chrome 应用商店链接或 32 位扩展 ID', 'error');
      return;
    }
    const id = ++generation.current;
    setBusy('extension-store');
    try {
      const result = await window.piApi.browserExtensionInstallStore?.({ input: value });
      if (id !== generation.current) return;
      if (Array.isArray(result?.extensions)) setExtensions(result.extensions as ExtensionRow[]);
      setStoreInput('');
      showToast('已安装并加载 Chrome 扩展');
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  async function scanLocalChrome(pickDirectory = false) {
    const id = ++generation.current;
    setBusy('extension-scan');
    try {
      const result = await window.piApi.browserExtensionScanChrome?.(pickDirectory ? { pickDirectory: true } : {});
      if (id !== generation.current || result?.cancelled) return;
      const list = Array.isArray(result?.extensions) ? result.extensions : [];
      const denied = Array.isArray(result?.permissionDenied) ? result.permissionDenied : [];
      setChromeScanned(list);
      setChromeScanDenied(denied);
      if (list.length === 0 && denied.length === 0) {
        showToast(pickDirectory ? '所选目录中未发现 Chrome 扩展（请选择 Chrome 用户目录或 Extensions 目录）' : '未在本机 Chrome / Edge / Brave / Arc 中发现可导入扩展');
      } else if (list.length === 0 && denied.length > 0) {
        showToast('系统隐私权限阻止了自动扫描，请手动选择 Chrome 目录或授予权限', 'error');
      }
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  async function openExtensionPrivacySettings() {
    try {
      await window.piApi.browserExtensionOpenPrivacySettings?.();
    } catch (cause) {
      showToast(errorText(cause), 'error');
    }
  }

  async function toggleExtension(row: ExtensionRow, enabled: boolean) {
    const id = ++generation.current;
    setBusy('extension');
    try {
      const result = await window.piApi.browserExtensionToggle?.({ id: row.id, path: row.path, enabled });
      if (id !== generation.current) return;
      if (Array.isArray(result?.extensions)) setExtensions(result.extensions as ExtensionRow[]);
      showToast(enabled ? `已启用「${row.name}」` : `已停用「${row.name}」`);
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  async function removeExtension(row: ExtensionRow) {
    const accepted = await confirmation.confirm({
      title: '移除浏览器扩展？',
      description: `将移除扩展「${row.name}」。`,
      confirmLabel: '移除扩展',
      tone: 'danger',
    });
    if (!accepted) return;
    const id = ++generation.current;
    setBusy('extension');
    try {
      const result = await window.piApi.browserExtensionRemove({ id: row.id, path: row.path });
      if (id !== generation.current) return;
      setExtensions(Array.isArray(result.extensions) ? result.extensions as ExtensionRow[] : []);
      showToast('已移除扩展');
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  const disabled = Boolean(busy);
  const groupsReveal = useDeferredEnter(Boolean(prefs));
  const mediaPerms = { ...DEFAULT_MEDIA_PERMISSIONS, ...(prefs?.mediaPermissions || {}) };
  const profiles = prefs?.profiles?.length ? prefs.profiles : DEFAULT_PROFILES;
  const activeProfile = profiles.find((p) => p.id === prefs?.activeProfileId) || profiles[0];
  const homepageDirty = (homepageDraft.trim()) !== (prefs?.defaultHomepage || '');
  const idleHoursDirty = Number(idleHoursDraft) !== Number(prefs?.memorySaverIdleHours ?? 4);

  return (
    <div className="settings-preference-page browser-settings">
      <SettingsPageHeader title="浏览器" iconPosition="end" iconName="browser" meta="主页、搜索引擎、缩放、内存节省、配置文件、Cookie、密码与扩展。" />

      {!prefs && busy && <div className="settings-loading-card"><LoadingState variant="section">正在读取浏览器设置…</LoadingState></div>}
      {!prefs && !busy && (
        <div className="settings-load-error">
          <p role="alert">无法读取浏览器设置，请重试。</p>
          <button type="button" className="settings-outline" onClick={() => void load()}>重新加载</button>
        </div>
      )}

      {prefs && (
        <div className={`settings-preference-groups${groupsReveal ? ' settings-async-ready' : ''}`}>
          {/* 顶部快捷状态栏 */}
          <div className="settings-preference-card browser-command-bar" role="region" aria-label="快捷操作">
            <div className="browser-command-lead">
              <span className={`browser-live-dot${prefs.agentControlEnabled ? ' is-on' : ''}`} aria-hidden="true" />
              <strong>工作台浏览器</strong>
              <span>{prefs.agentControlEnabled ? '智能体可操控' : '仅手动浏览'}</span>
            </div>
            <div className="browser-command-actions">
              <button type="button" className="browser-ghost-btn" aria-label="管理浏览历史" aria-haspopup="dialog" onClick={() => setLibraryView('history')}>
                <History aria-hidden="true" />历史
              </button>
              <button type="button" className="browser-ghost-btn" aria-label="管理下载历史" aria-haspopup="dialog" onClick={() => setLibraryView('downloads')}>
                <Download aria-hidden="true" />下载
              </button>
              <button type="button" className="browser-ghost-btn is-danger" disabled={disabled} onClick={() => void clearData(activeProfile)}>
                {busy === 'clear' ? '清除中…' : '清除数据'}
              </button>
              {onOpenBrowser && (
                <button type="button" className="settings-save" onClick={() => onOpenBrowser()}>
                  <AppWindow aria-hidden="true" />打开浏览器
                </button>
              )}
            </div>
          </div>

          {/* 1. 基础浏览体验 */}
          <PreferenceGroup title="常规浏览">
            <PreferenceRow
              title="默认主页"
              description="新标签页打开时自动加载的网址，留空则打开空白起始页"
              controlClassName="browser-inline-input-control"
              control={(
                <form
                  className="browser-inline-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void saveHomepage();
                  }}
                >
                  <input
                    className="browser-inline-input"
                    value={homepageDraft}
                    disabled={disabled}
                    placeholder="未设置，打开空白页"
                    aria-label="默认主页"
                    spellCheck={false}
                    onChange={(event) => setHomepageDraft(event.target.value)}
                  />
                  <button type="submit" className="settings-outline" disabled={disabled || !homepageDirty}>
                    保存
                  </button>
                </form>
              )}
            />
            <PreferenceRow
              title="默认搜索引擎"
              description="在地址栏输入非网址关键词时自动调用"
              control={(
                <div className="browser-compact-select">
                  <Select
                    value={prefs.defaultSearchEngine || 'google'}
                    disabled={disabled}
                    label="默认搜索引擎"
                    options={SEARCH_ENGINE_CATALOG.map((item) => ({ value: item.id, label: item.label }))}
                    onChange={(value) => void patch({ defaultSearchEngine: value })}
                  />
                </div>
              )}
            />
            <PreferenceRow
              title="默认缩放"
              description="新建浏览器标签页的默认页面缩放比例"
              control={(
                <div className="browser-compact-select">
                  <Select
                    value={String(prefs.defaultZoom ?? 100)}
                    disabled={disabled}
                    label="默认缩放"
                    options={ZOOM_OPTIONS}
                    onChange={(value) => void patch({ defaultZoom: Number(value) })}
                  />
                </div>
              )}
            />
            <PreferenceRow
              title="内存节省"
              description="休眠闲置的后台标签页以释放内存，再次切回时自动恢复"
              control={(
                <Toggle
                  checked={Boolean(prefs.memorySaverEnabled)}
                  disabled={disabled}
                  label="内存节省"
                  onChange={(checked) => void patch({ memorySaverEnabled: checked })}
                />
              )}
            />
            {prefs.memorySaverEnabled && (
              <div className="browser-nested-row">
                <PreferenceRow
                  title="休眠等待时长"
                  description="后台标签页闲置超过该时长后自动释放渲染内存（点击中间数值可直接输入）"
                  control={(
                    <Stepper
                      compact
                      label="休眠等待时长"
                      value={prefs.memorySaverIdleHours ?? 4}
                      min={0.5}
                      max={48}
                      step={0.5}
                      unit=" 小时"
                      disabled={disabled}
                      onChange={(value) => {
                        setIdleHoursDraft(String(value));
                        void patch({ memorySaverIdleHours: value });
                      }}
                    />
                  )}
                />
              </div>
            )}
            <PreferenceRow
              title="网页外观"
              description="为内置浏览器页面声明首选明暗色彩模式（color-scheme）"
              control={(
                <SegmentedControl
                  label="网页外观"
                  value={(prefs.browserAppearance || 'system') as 'system' | 'light' | 'dark'}
                  options={APPEARANCE_OPTIONS}
                  disabled={disabled}
                  onChange={(value) => void patch({ browserAppearance: value })}
                />
              )}
            />
            <PreferenceRow
              title="地址栏显示完整网址"
              description="展开显示协议、完整路径与查询参数"
              control={(
                <Toggle
                  checked={prefs.showFullUrl}
                  disabled={disabled}
                  label="显示完整网址"
                  onChange={(checked) => void patch({ showFullUrl: checked })}
                />
              )}
            />
          </PreferenceGroup>

          {/* 2. 链接与打开行为 */}
          <PreferenceGroup title="链接与打开方式" description="控制对话、终端与 Markdown 中的链接打开位置与聚焦行为。">
            <PreferenceRow
              title="网页链接打开位置"
              description="点击 http(s) 外部网址时的默认打开位置"
              control={(
                <SegmentedControl
                  label="网页链接打开位置"
                  value={(prefs.webLinkOpenTarget || 'workbench') as 'workbench' | 'system'}
                  options={LINK_TARGET_OPTIONS}
                  disabled={disabled}
                  onChange={(value) => void patch({ webLinkOpenTarget: value })}
                />
              )}
            />
            <PreferenceRow
              title="本地链接打开位置"
              description="localhost、本地端口与 HTML 文件的默认打开位置"
              control={(
                <SegmentedControl
                  label="本地链接打开位置"
                  value={(prefs.localLinkOpenTarget || 'workbench') as 'workbench' | 'system'}
                  options={LINK_TARGET_OPTIONS}
                  disabled={disabled}
                  onChange={(value) => void patch({ localLinkOpenTarget: value })}
                />
              )}
            />
            <PreferenceRow
              title="在后台打开链接"
              description="在对话或 Markdown 中点击链接时于后台新建标签页，不打断当前面板焦点"
              control={(
                <Toggle
                  checked={Boolean(prefs.openLinksInBackground)}
                  disabled={disabled}
                  label="在后台打开链接"
                  onChange={(checked) => void patch({ openLinksInBackground: checked })}
                />
              )}
            />
            <PreferenceRow
              title="拦截终端外部浏览器命令"
              description="优先要求智能体在工作台浏览器内预览，阻止 bash open / Playwright 弹出系统浏览器"
              control={(
                <Toggle
                  checked={prefs.linkOpenBlockExternal !== false}
                  disabled={disabled}
                  label="拦截终端外部浏览器命令"
                  onChange={(checked) => void patch({ linkOpenBlockExternal: checked })}
                />
              )}
            />
          </PreferenceGroup>

          {/* 3. 会话配置文件与 Cookie */}
          <PreferenceGroup
            title="会话与 Cookie"
            description="为不同工作场景隔离登录状态与 Cookie，支持导入 JSON / Netscape cookies.txt。"
            actions={(
              <button type="button" className="settings-outline" disabled={disabled} onClick={() => setProfileDialogOpen(true)}>
                <Plus aria-hidden="true" />添加配置文件
              </button>
            )}
          >
            <PreferenceRow
              title="新标签页配置文件策略"
              description="共享默认配置文件，或自动为每个工作区分配独立隔离的 Cookie 空间"
              control={(
                <SegmentedControl
                  label="新标签页配置文件策略"
                  value={(prefs.profileMode || 'shared') as 'shared' | 'workspace'}
                  options={PROFILE_MODE_OPTIONS}
                  disabled={disabled}
                  onChange={(value) => void patch({ profileMode: value })}
                />
              )}
            />
            <div className="browser-profile-list">
              {profiles.map((profile) => {
                const isActive = profile.id === activeProfile.id;
                const stats = cookieStatsByProfile[profile.id];
                const cookieCount = stats?.count ?? 0;
                return (
                  <div key={profile.id} className={`browser-profile-card${isActive ? ' is-current' : ''}`}>
                    <div className="browser-profile-copy">
                      <div className="browser-profile-title-row">
                        <strong>{profile.name}</strong>
                        {isActive && <span className="browser-profile-badge">当前默认</span>}
                        {profile.builtIn && <span className="browser-profile-meta">内置</span>}
                      </div>
                      <small>
                        <Cookie aria-hidden="true" />
                        {cookieCount > 0
                          ? `${cookieCount} 条 Cookie${stats?.domains?.length ? ` · ${stats.domains.slice(0, 3).map((d) => d.domain).join('、')}` : ''}`
                          : '暂无已存储的 Cookie'}
                      </small>
                    </div>
                    <div className="browser-profile-actions">
                      {!isActive && (
                        <button
                          type="button"
                          className="settings-text-button"
                          disabled={disabled}
                          onClick={() => void patch({ activeProfileId: profile.id })}
                        >
                          设为默认
                        </button>
                      )}
                      <button
                        type="button"
                        className="settings-outline browser-compact-btn"
                        disabled={disabled}
                        onClick={() => void importProfileCookies(profile)}
                      >
                        <Upload aria-hidden="true" />导入 Cookie
                      </button>
                      <button
                        type="button"
                        className="browser-danger-pill"
                        disabled={disabled || cookieCount === 0}
                        onClick={() => void clearProfileCookies(profile)}
                      >
                        清除 Cookie
                      </button>
                      {!profile.builtIn && (
                        <button
                          type="button"
                          className="icon-button browser-icon-danger"
                          title={`删除配置文件「${profile.name}」`}
                          aria-label={`删除配置文件 ${profile.name}`}
                          disabled={disabled}
                          onClick={() => void removeProfile(profile)}
                        >
                          <Trash2 aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </PreferenceGroup>

          {/* 4. 媒体与站点能力权限 */}
          <PreferenceGroup title="媒体与设备权限" description="控制网页对摄像头、麦克风、通知与剪贴板等硬件能力的访问。">
            <div className="browser-media-grid">
              {MEDIA_PERMISSION_ITEMS.map((item) => (
                <div key={item.key} className="browser-media-tile">
                  <div>
                    <strong>{item.title}</strong>
                    <small>{item.description}</small>
                  </div>
                  <Toggle
                    checked={Boolean(mediaPerms[item.key])}
                    disabled={disabled}
                    label={item.title}
                    onChange={(checked) => void toggleMediaPermission(item.key, checked)}
                  />
                </div>
              ))}
            </div>
          </PreferenceGroup>

          {/* 5. 密码与自动填充 */}
          <PreferenceGroup
            title="密码与自动填充"
            description={passwordLocked
              ? '系统钥匙串已拒绝访问，已保存密码暂不可见。'
              : passwordAvailable
                ? '使用系统钥匙串（safeStorage）加密存储，支持 Chrome / Edge / 1Password CSV 导入。'
                : '当前环境不支持系统级安全存储。'}
            actions={(
              <div className="browser-group-header-actions">
                <button
                  type="button"
                  className="settings-outline"
                  disabled={disabled || !passwordAvailable || passwordLocked}
                  onClick={() => void importPasswordsCsv()}
                >
                  <Upload aria-hidden="true" />导入 CSV
                </button>
                <button
                  type="button"
                  className="settings-outline"
                  disabled={disabled || !passwordAvailable || passwordLocked}
                  onClick={() => void openPasswordDialog()}
                >
                  <Plus aria-hidden="true" />添加
                </button>
              </div>
            )}
          >
            {prefs.biometricSupported && (
              <PreferenceRow
                title={`查看密码前要求 ${prefs.biometricLabel || 'Touch ID'} 验证`}
                description="查看明文密码前需先通过本机生物识别认证"
                control={(
                  <Toggle
                    checked={Boolean(prefs.requireBiometricForPasswords)}
                    disabled={disabled}
                    label="查看密码前要求生物识别验证"
                    onChange={(checked) => void patch({ requireBiometricForPasswords: checked })}
                  />
                )}
              />
            )}
            <div className="browser-vault-section">
              {passwords.length > 0 && (
                <div className="browser-vault-toolbar">
                  <div className="browser-vault-search">
                    <Search aria-hidden="true" />
                    <input
                      value={passwordQuery}
                      disabled={disabled}
                      placeholder="搜索网站、用户名或备注"
                      aria-label="搜索保存的密码"
                      onChange={(event) => {
                        setPasswordQuery(event.target.value);
                        setPasswordPage(1);
                      }}
                    />
                  </div>
                  <span className="browser-vault-count">
                    {passwordQuery.trim() ? `${filteredPasswords.length} / ${passwords.length} 条` : `共 ${passwords.length} 条`}
                  </span>
                </div>
              )}
              {passwords.length === 0 ? (
                <div className="browser-vault-empty">
                  <KeyRound aria-hidden="true" />
                  <strong>{passwordLocked ? '密码库已被系统钥匙串锁定' : '还没有保存的密码'}</strong>
                  <p>{passwordLocked ? '请在系统钥匙串中允许 Pi Studio 访问后重新打开设置' : '可手动添加账号密码，或直接导入浏览器导出的 .csv 文件'}</p>
                </div>
              ) : filteredPasswords.length === 0 ? (
                <p className="browser-settings-empty">没有匹配「{passwordQuery.trim()}」的密码</p>
              ) : (
                <>
                  <ul className="browser-vault-list">
                    {visiblePasswords.map((row) => {
                      const revealed = revealedPasswordId === row.id && Boolean(revealedPasswordValue);
                      return (
                        <li key={row.id} className="browser-vault-item">
                          <span className="browser-vault-avatar" aria-hidden="true">
                            <Globe />
                          </span>
                          <div className="browser-vault-copy">
                            <div className="browser-vault-title-row">
                              <strong title={row.origin}>{displayOriginHost(row.origin)}</strong>
                              {row.note && <span className="browser-vault-note-tag">{row.note}</span>}
                            </div>
                            <div className="browser-vault-meta-row">
                              <span className="browser-vault-user">{row.username}</span>
                              <span className="browser-vault-dot" aria-hidden="true">·</span>
                              <code className={`browser-vault-secret-chip${revealed ? ' is-revealed' : ''}`}>
                                {revealed ? revealedPasswordValue : '••••••••'}
                              </code>
                            </div>
                          </div>
                          <div className="browser-vault-actions">
                            <button
                              type="button"
                              className="icon-button browser-vault-icon-btn"
                              title={revealed ? '隐藏密码' : '显示密码'}
                              aria-label={revealed ? `隐藏 ${row.origin} 密码` : `显示 ${row.origin} 密码`}
                              disabled={disabled}
                              onClick={() => void toggleRevealPassword(row)}
                            >
                              {revealed ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                            </button>
                            <button
                              type="button"
                              className="icon-button browser-vault-icon-btn"
                              title="复制密码"
                              aria-label={`复制 ${row.origin} 密码`}
                              disabled={disabled}
                              onClick={() => {
                                if (revealed) {
                                  void copyRevealedPassword();
                                } else {
                                  void (async () => {
                                    setBusy('password');
                                    try {
                                      const res = await window.piApi.browserPasswordReveal({ id: row.id });
                                      if (res.password?.password) {
                                        await navigator.clipboard.writeText(res.password.password);
                                        showToast('密码已复制到剪贴板');
                                      }
                                    } catch (cause) {
                                      showToast(errorText(cause), 'error');
                                    } finally {
                                      setBusy('');
                                    }
                                  })();
                                }
                              }}
                            >
                              <Copy aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              className="icon-button browser-icon-danger"
                              title="删除密码"
                              aria-label={`删除 ${row.origin} 密码`}
                              disabled={disabled}
                              onClick={() => void removePassword(row)}
                            >
                              <Trash2 aria-hidden="true" />
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                  {passwordTotalPages > 1 && (
                    <div className="browser-pagination" role="navigation" aria-label="密码分页">
                      <span className="browser-pagination-summary" role="status">
                        第 {(safePasswordPage - 1) * VAULT_PAGE_SIZE + 1}–{Math.min(safePasswordPage * VAULT_PAGE_SIZE, filteredPasswords.length)} 条，共 {filteredPasswords.length} 条
                      </span>
                      <div className="browser-pagination-controls">
                        <button
                          type="button"
                          className="browser-page-btn"
                          aria-label="上一页"
                          disabled={disabled || safePasswordPage <= 1}
                          onClick={() => setPasswordPage((p) => Math.max(1, p - 1))}
                        >
                          <ChevronLeft aria-hidden="true" />
                        </button>
                        <span className="browser-page-indicator">{safePasswordPage} / {passwordTotalPages}</span>
                        <button
                          type="button"
                          className="browser-page-btn"
                          aria-label="下一页"
                          disabled={disabled || safePasswordPage >= passwordTotalPages}
                          onClick={() => setPasswordPage((p) => Math.min(passwordTotalPages, p + 1))}
                        >
                          <ChevronRight aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
            {passwords.length > 0 && (
              <PreferenceRow
                title="删除所有保存的密码"
                description="永久清空本机安全存储中的全部网站账号密码"
                control={(
                  <button
                    type="button"
                    className="browser-danger-pill"
                    disabled={disabled || passwordLocked}
                    onClick={() => void clearAllPasswords()}
                  >
                    删除全部
                  </button>
                )}
              />
            )}
          </PreferenceGroup>

          {/* 5b. 联系信息（独立卡片，与其它分组左边界严格对齐） */}
          <PreferenceGroup
            title="联系信息"
            description="本机保存的姓名、电话、邮箱与地址，便于自动填写常见表单。"
            actions={(
              <button type="button" className="settings-outline" disabled={disabled} onClick={() => void openContactDialog()}>
                <Plus aria-hidden="true" />添加
              </button>
            )}
          >
            <div className="browser-vault-section">
              {contacts.length > 0 && (
                <div className="browser-vault-toolbar">
                  <div className="browser-vault-search">
                    <Search aria-hidden="true" />
                    <input
                      value={contactQuery}
                      disabled={disabled}
                      placeholder="搜索姓名、电话、邮箱或地址"
                      aria-label="搜索联系人"
                      onChange={(event) => {
                        setContactQuery(event.target.value);
                        setContactPage(1);
                      }}
                    />
                  </div>
                  <span className="browser-vault-count">
                    {contactQuery.trim() ? `${filteredContacts.length} / ${contacts.length} 条` : `共 ${contacts.length} 条`}
                  </span>
                </div>
              )}
              {contacts.length === 0 ? (
                <div className="browser-vault-empty">
                  <UserRound aria-hidden="true" />
                  <strong>还没有联系信息</strong>
                  <p>添加常用收件或个人联系资料，填写网页表单时可快速复用</p>
                </div>
              ) : filteredContacts.length === 0 ? (
                <p className="browser-settings-empty">没有匹配「{contactQuery.trim()}」的联系人</p>
              ) : (
                <>
                  <ul className="browser-vault-list">
                    {visibleContacts.map((row) => {
                      const hasMeta = Boolean(row.phone || row.email || row.address);
                      return (
                        <li key={row.id} className="browser-vault-item">
                          <span className="browser-vault-avatar" aria-hidden="true">
                            <UserRound />
                          </span>
                          <div className="browser-vault-copy">
                            <div className="browser-vault-title-row">
                              <strong>{row.name}</strong>
                            </div>
                            <div className="browser-vault-meta-row">
                              {row.phone && (
                                <span className="browser-vault-meta-chip">
                                  <Phone aria-hidden="true" />{row.phone}
                                </span>
                              )}
                              {row.email && (
                                <span className="browser-vault-meta-chip">
                                  <Mail aria-hidden="true" />{row.email}
                                </span>
                              )}
                              {row.address && (
                                <span className="browser-vault-meta-chip">
                                  <MapPin aria-hidden="true" />{row.address}
                                </span>
                              )}
                              {!hasMeta && <span className="browser-vault-user">无附加信息</span>}
                            </div>
                          </div>
                          <div className="browser-vault-actions">
                            <button
                              type="button"
                              className="icon-button browser-icon-danger"
                              title="删除联系人"
                              aria-label={`删除联系人 ${row.name}`}
                              disabled={disabled}
                              onClick={() => void removeContact(row)}
                            >
                              <Trash2 aria-hidden="true" />
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                  {contactTotalPages > 1 && (
                    <div className="browser-pagination" role="navigation" aria-label="联系人分页">
                      <span className="browser-pagination-summary" role="status">
                        第 {(safeContactPage - 1) * VAULT_PAGE_SIZE + 1}–{Math.min(safeContactPage * VAULT_PAGE_SIZE, filteredContacts.length)} 条，共 {filteredContacts.length} 条
                      </span>
                      <div className="browser-pagination-controls">
                        <button
                          type="button"
                          className="browser-page-btn"
                          aria-label="上一页"
                          disabled={disabled || safeContactPage <= 1}
                          onClick={() => setContactPage((p) => Math.max(1, p - 1))}
                        >
                          <ChevronLeft aria-hidden="true" />
                        </button>
                        <span className="browser-page-indicator">{safeContactPage} / {contactTotalPages}</span>
                        <button
                          type="button"
                          className="browser-page-btn"
                          aria-label="下一页"
                          disabled={disabled || safeContactPage >= contactTotalPages}
                          onClick={() => setContactPage((p) => Math.min(contactTotalPages, p + 1))}
                        >
                          <ChevronRight aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </PreferenceGroup>

          {/* 6. 浏览器扩展程序 */}
          <PreferenceGroup
            title="扩展程序"
            description={extensionsSupported ? '支持 Chrome 应用商店链接/扩展 ID、导入本机 Chrome 扩展或加载本地解压目录。' : '当前运行环境不支持加载浏览器扩展。'}
            actions={(
              <div className="browser-group-header-actions">
                <button
                  type="button"
                  className="settings-outline"
                  disabled={disabled || !extensionsSupported}
                  onClick={() => void loadExtension()}
                >
                  <FolderOpen aria-hidden="true" />加载目录
                </button>
                <Toggle
                  checked={prefs.extensionsEnabled !== false}
                  disabled={disabled || !extensionsSupported}
                  label="启用浏览器扩展程序"
                  onChange={(checked) => void patch({ extensionsEnabled: checked })}
                />
              </div>
            )}
          >
            {extensionsSupported && (
              <div className="browser-settings-manage-block">
                <form
                  className="browser-extension-install-bar"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void installStoreExtension();
                  }}
                >
                  <input
                    value={storeInput}
                    disabled={disabled}
                    placeholder="粘贴 Chrome 应用商店链接或 32 位扩展 ID"
                    aria-label="Chrome 应用商店链接或扩展 ID"
                    spellCheck={false}
                    onChange={(event) => setStoreInput(event.target.value)}
                  />
                  <button type="submit" className="settings-outline" disabled={disabled || !storeInput.trim()}>
                    {busy === 'extension-store' ? '安装中…' : '添加'}
                  </button>
                </form>

                <div className="browser-chrome-import-row">
                  <div>
                    <strong>从本机 Chrome / Edge / Arc 导入扩展</strong>
                    <small>自动扫描所有配置文件（Default / Profile 1…）并复制到 Studio 托管目录，不受原浏览器更新影响</small>
                  </div>
                  <div className="browser-settings-manage-actions">
                    <button
                      type="button"
                      className="settings-outline browser-compact-btn"
                      disabled={disabled}
                      onClick={() => void scanLocalChrome(true)}
                    >
                      <FolderOpen aria-hidden="true" />
                      选择目录
                    </button>
                    <button
                      type="button"
                      className="settings-outline browser-compact-btn"
                      disabled={disabled}
                      onClick={() => void scanLocalChrome(false)}
                    >
                      {busy === 'extension-scan' ? <RefreshCw className="spin" aria-hidden="true" /> : <Search aria-hidden="true" />}
                      {busy === 'extension-scan' ? '扫描中…' : '扫描本机扩展'}
                    </button>
                  </div>
                </div>

                {chromeScanDenied.length > 0 && (
                  <div className="browser-chrome-permission-notice" role="status">
                    <AlertTriangle aria-hidden="true" />
                    <div className="browser-chrome-permission-copy">
                      <strong>系统隐私保护拦截了自动读取（{chromeScanDenied.map((item) => item.browser).filter((v, i, arr) => arr.indexOf(v) === i).join(' / ')}）</strong>
                      <p>macOS 默认限制静默读取其他浏览器数据目录。可点击「选择浏览器目录」直接选中 Chrome / Extensions 文件夹导入，或在系统设置中授予完全磁盘访问权限后重新扫描。</p>
                      <div className="browser-chrome-permission-actions">
                        <button
                          type="button"
                          className="settings-outline browser-compact-btn"
                          disabled={disabled}
                          onClick={() => void scanLocalChrome(true)}
                        >
                          <FolderOpen aria-hidden="true" />
                          选择浏览器目录
                        </button>
                        {window.piApi?.platform === 'darwin' && (
                          <button
                            type="button"
                            className="settings-outline browser-compact-btn"
                            disabled={disabled}
                            onClick={() => void openExtensionPrivacySettings()}
                          >
                            <ExternalLink aria-hidden="true" />
                            打开系统隐私设置
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {chromeScanned && chromeScanned.length > 0 && (
                  <div className="browser-chrome-scan-panel">
                    <div className="browser-chrome-scan-head">
                      <span>发现 {chromeScanned.length} 个本机扩展</span>
                      <button type="button" className="settings-text-button" onClick={() => setChromeScanned(null)}>收起</button>
                    </div>
                    <ul className="browser-settings-manage-list">
                      {chromeScanned.map((item) => (
                        <li key={`${item.browser}:${item.profile || ''}:${item.id}`}>
                          <div>
                            <strong>{item.name}</strong>
                            <small>
                              {[item.browser, item.profile, item.version ? `v${item.version}` : '', item.id]
                                .filter(Boolean)
                                .join(' · ')}
                            </small>
                          </div>
                          <div className="browser-settings-manage-actions">
                            {item.installed ? (
                              <span className="browser-installed-tag"><Check aria-hidden="true" />已导入</span>
                            ) : (
                              <button
                                type="button"
                                className="settings-outline browser-compact-btn"
                                disabled={disabled}
                                onClick={() => void loadExtension(item.path)}
                              >
                                导入
                              </button>
                            )}
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {extensions.length === 0 ? (
                  <SettingsEmptyState
                    variant="inline"
                    visual={<BrowserInlineBadge kind="extension" />}
                    title="还没有已安装的扩展"
                  />
                ) : (
                  <ul className="browser-settings-manage-list">
                    {extensions.map((row) => (
                      <li key={row.id || row.path}>
                        <div>
                          <strong>{row.name}</strong>
                          <small>
                            {[row.version && `v${row.version}`, row.loaded ? '已加载' : row.enabled === false ? '已停用' : '未加载', row.path]
                              .filter(Boolean)
                              .join(' · ')}
                          </small>
                        </div>
                        <div className="browser-settings-manage-actions">
                          <Toggle
                            checked={row.enabled !== false}
                            disabled={disabled}
                            label={`启用扩展 ${row.name}`}
                            onChange={(checked) => void toggleExtension(row, checked)}
                          />
                          <button type="button" className="settings-text-button" disabled={disabled} onClick={() => void removeExtension(row)}>
                            移除
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </PreferenceGroup>

          {/* 7. 下载设置 */}
          <PreferenceGroup title="下载">
            <div className="browser-download-path-field">
              <h3>默认保存位置</h3>
              <div className="browser-download-path-row">
                <code title={prefs.downloadDirectory || prefs.defaultDownloadDirectory || ''}>
                  {prefs.downloadDirectory || prefs.defaultDownloadDirectory || 'Studio 托管的下载目录'}
                </code>
                <button type="button" className="settings-outline" disabled={disabled} onClick={() => void pickDownloadDir()}>
                  <Download aria-hidden="true" />更改
                </button>
              </div>
            </div>
            <PreferenceRow
              title="下载前询问保存位置"
              control={(
                <Toggle
                  checked={prefs.askDownloadPath}
                  disabled={disabled}
                  label="下载前询问保存位置"
                  onChange={(checked) => void patch({ askDownloadPath: checked })}
                />
              )}
            />
          </PreferenceGroup>

          {/* 8. 智能体控制与站点权限策略 */}
          <PreferenceGroup title="智能体控制与站点策略" description={`${policies.length ? `${policies.length} 条站点例外。` : '控制 AI 智能体对内置浏览器的操作、历史读取与站点例外规则。'}跨域 iframe 需要按框自身的来源分别允许读取和操作。`}>
            <PreferenceRow
              title="允许智能体控制浏览器"
              description="开启后，智能体可打开页面、读取快照并执行点击、输入与截图操作"
              control={(
                <Toggle
                  checked={prefs.agentControlEnabled}
                  disabled={disabled}
                  label="允许智能体控制浏览器"
                  onChange={(checked) => void patch({ agentControlEnabled: checked })}
                />
              )}
            />
            <div className="browser-link-grid">
              <div className="browser-link-tile">
                <h3>历史记录访问</h3>
                <Select
                  value={prefs.historyAccess}
                  disabled={disabled}
                  label="历史记录访问"
                  options={[
                    { value: 'ask', label: '始终询问' },
                    { value: 'allow', label: '始终允许' },
                    { value: 'deny', label: '拒绝' },
                  ]}
                  onChange={(value) => void patch({ historyAccess: value })}
                />
              </div>
              <div className="browser-link-tile">
                <h3>批注截图</h3>
                <Select
                  value={prefs.annotatedScreenshots}
                  disabled={disabled}
                  label="批注截图"
                  options={[
                    { value: 'always', label: '始终包含' },
                    { value: 'never', label: '关闭' },
                  ]}
                  onChange={(value) => void patch({ annotatedScreenshots: value })}
                />
              </div>
            </div>
            <div className="browser-settings-policy-block">
              <div className="browser-settings-policy-head">
                <h3>网站例外</h3>
              </div>
              <form className="browser-settings-policy-form" onSubmit={event => {
                event.preventDefault();
                if (!disabled) void addPolicy();
              }}>
                <label><span>网站或模式</span>
                  <input
                    required value={policyDraft.originPattern} disabled={disabled}
                    placeholder="example.com 或 *.example.com" spellCheck={false}
                    onChange={event => setPolicyDraft(current => ({ ...current, originPattern: event.target.value }))}
                  />
                </label>
                <div><span>动作类型</span>
                  <Select value={policyDraft.actionClass} disabled={disabled} label="动作类型" options={ACTION_OPTIONS}
                    onChange={value => setPolicyDraft(current => ({ ...current, actionClass: value }))} />
                </div>
                <div><span>决策</span>
                  <Select value={policyDraft.decision} disabled={disabled} label="决策" options={DECISION_OPTIONS}
                    onChange={value => setPolicyDraft(current => ({ ...current, decision: value }))} />
                </div>
                <button type="submit" className="settings-outline" disabled={disabled}>
                  <Link2 aria-hidden="true" />添加
                </button>
              </form>
              {policies.length === 0 ? (
                <SettingsEmptyState
                  variant="inline"
                  visual={<BrowserInlineBadge kind="policy" />}
                  title="此处仅显示设置了自定义权限的网站"
                />
              ) : (
                <table className="browser-settings-policy-table">
                  <thead>
                    <tr>
                      <th>网站或模式</th>
                      <th>动作</th>
                      <th>决策</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {policies.map((row) => (
                      <tr key={row.id}>
                        <td>{row.originPattern}</td>
                        <td>{labelForAction(row.actionClass)}</td>
                        <td>{labelForDecision(row.decision)}</td>
                        <td>
                          <button type="button" className="settings-text-button" disabled={disabled} onClick={() => void removePolicy(row)}>
                            删除
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </PreferenceGroup>

          {/* 9. 开发者模式 */}
          <PreferenceGroup title="开发者模式" summary={prefs.evaluateEnabled || prefs.cdpEnabled || prefs.externalChromeEnabled ? '已开启' : '已关闭'}>
            <div className="browser-settings-risk" role="status">
              <AlertTriangle aria-hidden="true" />
              <span>高风险调试能力，默认关闭；开启后仍按站点授权。</span>
            </div>
            <PreferenceRow
              title="页面脚本求值"
              description="browser_evaluate"
              control={(
                <Toggle
                  checked={prefs.evaluateEnabled}
                  disabled={disabled}
                  label="页面脚本求值"
                  onChange={(checked) => void patch(
                    { evaluateEnabled: checked },
                    checked ? {
                      title: '开启页面脚本求值？',
                      description: '开启后，智能体可在你授权的站点上执行页面脚本（browser_evaluate）。',
                      confirmLabel: '开启',
                      tone: 'danger',
                    } : undefined,
                  )}
                />
              )}
            />
            <PreferenceRow
              title="完整 CDP 访问"
              description="Chrome DevTools Protocol"
              control={(
                <Toggle
                  checked={prefs.cdpEnabled}
                  disabled={disabled}
                  label="完整 CDP"
                  onChange={(checked) => void patch(
                    { cdpEnabled: checked, ...(checked ? {} : { externalChromeEnabled: false }) },
                    checked ? {
                      title: '启用完整 CDP 访问？',
                      description: '开启后，智能体可检查并控制更底层的浏览器功能，可能使你的数据面临风险。请仅在理解风险时开启。',
                      confirmLabel: '启用 CDP',
                      tone: 'danger',
                    } : undefined,
                  )}
                />
              )}
            />
            <PreferenceRow
              title="外接本机 Chrome"
              description="需同时开启完整 CDP"
              control={(
                <Toggle
                  checked={prefs.externalChromeEnabled}
                  disabled={disabled || !prefs.cdpEnabled}
                  label="外接 Chrome"
                  onChange={(checked) => void patch(
                    { externalChromeEnabled: checked },
                    checked ? {
                      title: '外接本机 Chrome？',
                      description: '外接 Chrome 可触及该调试实例中的已登录会话。请确认调试端口仅本机可用，且你信任当前环境。',
                      confirmLabel: '开启外接',
                      tone: 'danger',
                    } : undefined,
                  )}
                />
              )}
            />
            {prefs.externalChromeEnabled && (
              <div className="browser-settings-external">
                <label className="browser-settings-field">
                  <span>调试端点</span>
                  <input
                    value={prefs.externalChromeEndpoint}
                    disabled={disabled}
                    spellCheck={false}
                    placeholder="http://127.0.0.1:9222"
                    onChange={(event) => setPrefs((current) => current ? { ...current, externalChromeEndpoint: event.target.value } : current)}
                    onBlur={() => void patch({ externalChromeEndpoint: prefs.externalChromeEndpoint })}
                  />
                  <small>示例：在终端运行 <code>chrome --remote-debugging-port=9222</code>（命令因系统而异）</small>
                </label>
                <div className="browser-settings-external-actions">
                  <button type="button" className="settings-outline" disabled={disabled} onClick={() => void refreshExternal()}>
                    <TerminalSquare aria-hidden="true" />{busy === 'external' ? '连接中…' : '发现目标'}
                  </button>
                  <button type="button" className="settings-outline" disabled={disabled} onClick={() => void detachExternal()}>
                    断开全部
                  </button>
                </div>
                {externalEndpointLabel && <p className="browser-settings-help">当前端点：{externalEndpointLabel}</p>}
                {externalWarning && <p className="browser-settings-warning">{externalWarning}</p>}
                {externalTargets.length > 0 && (
                  <ul className="browser-settings-external-list">
                    {externalTargets.map((target) => (
                      <li key={target.id}>
                        <div>
                          <strong>{target.title || target.url || target.id}</strong>
                          <small>{target.url}</small>
                        </div>
                        <button type="button" className="settings-outline" disabled={disabled} onClick={() => void attachExternal(target.id)}>
                          <ExternalLink aria-hidden="true" />连接
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </PreferenceGroup>
        </div>
      )}

      {profileDialogOpen && (
        <SettingsDialog
          title="添加浏览器配置文件"
          action="创建配置"
          busyAction="正在创建…"
          busy={busy === 'profile'}
          loading={false}
          error={null}
          onClose={() => { setProfileDialogOpen(false); setProfileNameDraft(''); }}
          onSubmit={(dismiss) => void createProfile(dismiss)}
        >
          <div className="settings-form-grid browser-settings-dialog-form">
            <label>
              <span>配置文件名称</span>
              <input
                required
                autoFocus
                maxLength={48}
                value={profileNameDraft}
                placeholder="例如：工作账号、测试环境、个人"
                onChange={(event) => setProfileNameDraft(event.target.value)}
              />
            </label>
          </div>
        </SettingsDialog>
      )}

      {passwordDialogOpen && (
        <SettingsDialog
          title="添加保存的密码"
          action="保存密码"
          busyAction="正在保存…"
          busy={busy === 'password'}
          loading={false}
          error={null}
          onClose={() => void closePasswordDialog()}
          onRequestClose={dismiss => void closePasswordDialog(dismiss)}
          onSubmit={dismiss => void savePassword(dismiss)}
        >
          <div className="settings-form-grid browser-settings-dialog-form">
            <label>
              <span>网站</span>
              <input
                required
                value={passwordDraft.origin}
                placeholder="例如 example.com"
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setPasswordDraft((current) => ({ ...current, origin: event.target.value }))}
              />
            </label>
            <label>
              <span>用户名</span>
              <input
                required
                value={passwordDraft.username}
                placeholder="登录名或邮箱"
                autoComplete="username"
                onChange={(event) => setPasswordDraft((current) => ({ ...current, username: event.target.value }))}
              />
            </label>
            <label>
              <span>密码</span>
              <input
                type="password"
                required
                value={passwordDraft.password}
                placeholder="密码"
                autoComplete="new-password"
                onChange={(event) => setPasswordDraft((current) => ({ ...current, password: event.target.value }))}
              />
            </label>
            <label>
              <span>备注（可选）</span>
              <input
                value={passwordDraft.note}
                placeholder="例如工作账号"
                onChange={(event) => setPasswordDraft((current) => ({ ...current, note: event.target.value }))}
              />
            </label>
          </div>
        </SettingsDialog>
      )}

      {contactDialogOpen && (
        <SettingsDialog
          title="添加联系人"
          action="保存联系人"
          busyAction="正在保存…"
          busy={busy === 'contact'}
          loading={false}
          error={null}
          onClose={() => void closeContactDialog()}
          onRequestClose={dismiss => void closeContactDialog(dismiss)}
          onSubmit={dismiss => void saveContact(dismiss)}
        >
          <div className="settings-form-grid browser-settings-dialog-form">
            <label>
              <span>姓名</span>
              <input
                required
                value={contactDraft.name}
                placeholder="姓名"
                autoComplete="name"
                onChange={(event) => setContactDraft((current) => ({ ...current, name: event.target.value }))}
              />
            </label>
            <label>
              <span>电话</span>
              <input
                type="tel"
                value={contactDraft.phone}
                placeholder="电话"
                autoComplete="tel"
                onChange={(event) => setContactDraft((current) => ({ ...current, phone: event.target.value }))}
              />
            </label>
            <label>
              <span>邮箱</span>
              <input
                value={contactDraft.email}
                placeholder="邮箱"
                autoComplete="email"
                onChange={(event) => setContactDraft((current) => ({ ...current, email: event.target.value }))}
              />
            </label>
            <label>
              <span>地址</span>
              <input
                value={contactDraft.address}
                placeholder="地址"
                autoComplete="street-address"
                onChange={(event) => setContactDraft((current) => ({ ...current, address: event.target.value }))}
              />
            </label>
          </div>
        </SettingsDialog>
      )}

      {libraryView && (
        <BrowserLibraryDialog
          view={libraryView}
          onClose={() => setLibraryView(null)}
          onOpenUrl={onOpenBrowser}
        />
      )}

      {confirmation.dialog}
    </div>
  );
}

function Toggle({
  checked,
  disabled,
  label,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  onChange: (checked: boolean) => void;
}) {
  return (
    <button
      type="button"
      className={`switch ${checked ? 'is-on' : ''}`}
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      aria-label={label}
      onClick={() => onChange(!checked)}
    >
      <span />
    </button>
  );
}

function labelForAction(value: string) {
  return ACTION_OPTIONS.find((row) => row.value === value)?.label || value;
}

function labelForDecision(value: string) {
  return DECISION_OPTIONS.find((row) => row.value === value)?.label || value;
}

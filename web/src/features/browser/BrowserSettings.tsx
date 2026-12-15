import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle, AppWindow, Cookie, Download, ExternalLink, History, Link2,
  Plus, TerminalSquare, Trash2, Upload,
} from 'lucide-react';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import { SettingsEmptyState } from '../../shared/settings/SettingsEmptyState';
import { PreferenceGroup, PreferenceRow } from '../../shared/settings/PreferenceGroup';
import { SegmentedControl } from '../../shared/settings/SegmentedControl';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { PageLoading } from '../../shared/ui/PageLoading';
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
import { BrowserToggle as Toggle } from './BrowserToggle';
import { BrowserAutofillSettings } from './BrowserAutofillSettings';
import { BrowserExtensionSettings } from './BrowserExtensionSettings';
import {
  ACTION_OPTIONS, APPEARANCE_OPTIONS, DECISION_OPTIONS, DEFAULT_MEDIA_PERMISSIONS, DEFAULT_PROFILES,
  LINK_TARGET_OPTIONS, MEDIA_PERMISSION_ITEMS, PROFILE_MODE_OPTIONS, ZOOM_OPTIONS,
  emptyPrefs, labelForAction, labelForDecision,
  type BrowserMediaPermissions, type BrowserPreferences, type BrowserProfile, type ContactRow,
  type CookieStats, type ExtensionRow, type ExternalTarget, type PasswordRow, type SitePolicy,
} from './browser-settings-model';
import './styles/browser-settings.css';

let cachedBrowserPrefs: BrowserPreferences | null = null;
let cachedBrowserPolicies: SitePolicy[] = [];

export function BrowserSettings({ onOpenBrowser }: { onOpenBrowser?: (url?: string) => void } = {}) {
  const [prefs, setPrefs] = useState<BrowserPreferences | null>(cachedBrowserPrefs);
  const [homepageDraft, setHomepageDraft] = useState(cachedBrowserPrefs?.defaultHomepage || '');
  const [endpointDraft, setEndpointDraft] = useState(cachedBrowserPrefs?.externalChromeEndpoint || 'http://127.0.0.1:9222');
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
  const [contacts, setContacts] = useState<ContactRow[]>([]);

  // Extensions
  const [extensions, setExtensions] = useState<ExtensionRow[]>([]);
  const [extensionsSupported, setExtensionsSupported] = useState(true);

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
      setEndpointDraft(nextPrefs.externalChromeEndpoint || 'http://127.0.0.1:9222');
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
    if (partial.externalChromeEndpoint !== undefined) setEndpointDraft(optimistic.externalChromeEndpoint || '');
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
      if (partial.externalChromeEndpoint !== undefined) setEndpointDraft(next.externalChromeEndpoint || '');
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
      if (partial.externalChromeEndpoint !== undefined) setEndpointDraft(current.externalChromeEndpoint || '');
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
      if (!profile || profile.id === 'default') {
        await clearBrowserProfile();
      } else {
        const res = await window.piApi.browserClearData({ profileId: profile.id, partition: profile.partition });
        if (!res.ok) throw new Error('无法清除浏览数据');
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
    const trimmed = endpointDraft.trim();
    if (prefs && trimmed !== (prefs.externalChromeEndpoint || '')) {
      await patch({ externalChromeEndpoint: trimmed });
    }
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

  const disabled = Boolean(busy);
  const groupsReveal = useDeferredEnter(Boolean(prefs));
  const mediaPerms = { ...DEFAULT_MEDIA_PERMISSIONS, ...(prefs?.mediaPermissions || {}) };
  const profiles = prefs?.profiles?.length ? prefs.profiles : DEFAULT_PROFILES;
  const activeProfile = profiles.find((p) => p.id === prefs?.activeProfileId) || profiles[0];
  const homepageDirty = (homepageDraft.trim()) !== (prefs?.defaultHomepage || '');

  return (
    <div className="settings-preference-page browser-settings">
      <SettingsPageHeader title="浏览器" iconPosition="end" iconName="browser" meta="主页、搜索引擎、缩放、内存节省、配置文件、Cookie、密码与扩展。" />

      {!prefs && busy && <PageLoading>正在读取浏览器设置…</PageLoading>}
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

          <BrowserAutofillSettings
            prefs={prefs} busy={busy} setBusy={setBusy} generation={generation} confirmation={confirmation} patch={patch}
            passwords={passwords} setPasswords={setPasswords} passwordAvailable={passwordAvailable}
            passwordLocked={passwordLocked} contacts={contacts} setContacts={setContacts}
          />

          <BrowserExtensionSettings
            prefs={prefs} busy={busy} setBusy={setBusy} generation={generation} confirmation={confirmation} patch={patch}
            extensions={extensions} setExtensions={setExtensions} extensionsSupported={extensionsSupported}
          />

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
                  scene="permissions"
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
                    value={endpointDraft}
                    disabled={disabled}
                    spellCheck={false}
                    placeholder="http://127.0.0.1:9222"
                    onChange={(event) => setEndpointDraft(event.target.value)}
                    onBlur={() => {
                      const trimmed = endpointDraft.trim();
                      if (trimmed !== (prefs.externalChromeEndpoint || '')) {
                        void patch({ externalChromeEndpoint: trimmed });
                      }
                    }}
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

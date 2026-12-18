import { LoadingIndicator } from '../../shared/ui/LoadingState';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SettingsEmptyState } from '../../shared/settings/SettingsEmptyState';
import {
  ArrowUpRight,
  BellRing,
  Bot,
  CalendarClock,
  CheckCheck,
  ChevronRight,
  CircleAlert,
  ExternalLink,
  EyeOff,
  Globe,
  HardDrive,
  HelpCircle,
  Moon,
  Send,
  Server,
  Terminal,
  Trash2,
  UsersRound,
  Volume2,
} from 'lucide-react';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import { PreferenceGroup, PreferenceRow } from '../../shared/settings/PreferenceGroup';
import { SegmentedControl } from '../../shared/settings/SegmentedControl';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { Select, type SelectOption } from '../../shared/ui/Select';
import { Stepper } from '../../shared/ui/Stepper';
import { TimePicker } from '../../shared/ui/TimePicker';
import { PageLoading } from '../../shared/ui/PageLoading';
import { useDeferredEnter } from '../../shared/ui/useDeferredEnter';
import { errorText } from '../../shared/lib/error-text';
import type {
  NotificationCategory,
  NotificationCompletedMode,
  NotificationFocusSuppressionMode,
  NotificationHistoryItem,
  NotificationPreferences,
  NotificationsSnapshot,
} from '../../types/notifications';
import './styles/notification-settings.css';

const COMPLETED_MODE_OPTIONS: ReadonlyArray<{ value: NotificationCompletedMode; label: string }> = [
  { value: 'all', label: '全部结果' },
  { value: 'errors-only', label: '仅出错' },
];

const FOCUS_MODE_OPTIONS: ReadonlyArray<{ value: NotificationFocusSuppressionMode; label: string }> = [
  { value: 'active-item', label: '当前会话或终端' },
  { value: 'window', label: '整个窗口' },
];

let cachedSnapshot: NotificationsSnapshot | null = null;

function categoryLabel(category: NotificationCategory): string {
  switch (category) {
    case 'agent-completed': return '任务完成';
    case 'agent-error': return '运行出错';
    case 'agent-input': return '等待确认';
    case 'terminal-bell': return '终端响铃';
    case 'plan': return '定时计划';
    case 'team': return '团队协作';
    case 'disk-space': return '磁盘空间';
    case 'browser-tabs': return '浏览器内存';
    default: return '通知';
  }
}

function isQuietHoursActiveNow(start: string, end: string): boolean {
  const parse = (value: string) => {
    const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
    return match ? Number(match[1]) * 60 + Number(match[2]) : null;
  };
  const s = parse(start);
  const e = parse(end);
  if (s === null || e === null || s === e) return false;
  const now = new Date();
  const current = now.getHours() * 60 + now.getMinutes();
  return s < e ? (current >= s && current < e) : (current >= s || current < e);
}

function formatRelativeTime(ts: number): string {
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  return new Date(ts).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function NotificationSettings({
  onOpenStorage,
  onOpenBrowserSettings,
}: {
  onOpenStorage?: () => void;
  onOpenBrowserSettings?: () => void;
} = {}) {
  const showToast = useSettingsToast();
  const [snapshot, setSnapshot] = useState<NotificationsSnapshot | null>(cachedSnapshot);
  const [loading, setLoading] = useState(!cachedSnapshot);
  const [loadError, setLoadError] = useState('');
  const [testingKind, setTestingKind] = useState<'' | 'completed' | 'input'>('');
  const [machinesOpen, setMachinesOpen] = useState(false);
  const generation = useRef(0);
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;

  const load = useCallback(async () => {
    const id = ++generation.current;
    if (!cachedSnapshot) setLoading(true);
    setLoadError('');
    try {
      const next = await window.piApi?.notificationsSnapshot?.();
      if (id !== generation.current || !next) return;
      cachedSnapshot = next;
      snapshotRef.current = next;
      setSnapshot(next);
    } catch (cause) {
      if (id === generation.current && !cachedSnapshot) {
        setLoadError(errorText(cause));
      }
    } finally {
      if (id === generation.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const offPrefs = window.piApi?.onNotificationsChanged?.((preferences) => {
      setSnapshot((prev) => {
        if (!prev) return prev;
        const next = { ...prev, preferences };
        cachedSnapshot = next;
        return next;
      });
    });
    const offHistory = window.piApi?.onNotificationsHistoryChanged?.((history) => {
      setSnapshot((prev) => {
        if (!prev) return prev;
        const next = { ...prev, history };
        cachedSnapshot = next;
        return next;
      });
    });
    const offStatus = window.piApi?.onNotificationsStatusChanged?.((nextStatus) => {
      setSnapshot((prev) => {
        if (!prev) return prev;
        const next = { ...prev, status: nextStatus };
        cachedSnapshot = next;
        return next;
      });
    });
    return () => {
      offPrefs?.();
      offHistory?.();
      offStatus?.();
    };
  }, [load]);

  async function patch(update: Partial<NotificationPreferences>, notice?: string) {
    const current = snapshotRef.current;
    if (!current || typeof window.piApi?.notificationsSetSettings !== 'function') return;
    const id = ++generation.current;
    const nextPrefs: NotificationPreferences = {
      ...current.preferences,
      ...update,
      enabledSources: update.enabledSources
        ? { ...current.preferences.enabledSources, ...update.enabledSources }
        : current.preferences.enabledSources,
    };
    const optimistic: NotificationsSnapshot = { ...current, preferences: nextPrefs };
    cachedSnapshot = optimistic;
    snapshotRef.current = optimistic;
    setSnapshot(optimistic);
    try {
      const result = await window.piApi.notificationsSetSettings(update);
      if (id !== generation.current) return;
      const synced: NotificationsSnapshot = {
        ...optimistic,
        preferences: result.preferences,
        status: result.status || optimistic.status,
      };
      cachedSnapshot = synced;
      snapshotRef.current = synced;
      setSnapshot(synced);
      if (notice) showToast(notice);
    } catch (cause) {
      if (id !== generation.current) return;
      cachedSnapshot = current;
      snapshotRef.current = current;
      setSnapshot(current);
      showToast(errorText(cause), 'error');
    }
  }

  async function sendTest(kind: 'completed' | 'input') {
    if (testingKind || typeof window.piApi?.notificationsTest !== 'function') return;
    setTestingKind(kind);
    try {
      const result = await window.piApi.notificationsTest(kind);
      setSnapshot((prev) => {
        if (!prev) return prev;
        const next = { ...prev, status: result.status || prev.status };
        cachedSnapshot = next;
        return next;
      });
      if (result.delivered) {
        showToast(kind === 'input' ? '已发送测试审批通知' : '已发送测试通知');
      } else {
        showToast('未能送达系统通知，请检查系统通知权限', 'error');
      }
    } catch (cause) {
      showToast(errorText(cause), 'error');
    } finally {
      setTestingKind('');
    }
  }

  async function previewSound(soundId: string) {
    if (!soundId || soundId === 'none') return;
    try {
      await window.piApi?.notificationsPreviewSound?.(soundId);
    } catch (cause) {
      showToast(errorText(cause), 'error');
    }
  }

  async function openSystemSettings() {
    try {
      const res = await window.piApi?.notificationsOpenSystemSettings?.();
      if (!res?.opened) {
        showToast('请在操作系统设置中手动开启 Weave 通知权限', 'info');
      }
    } catch (cause) {
      showToast(errorText(cause), 'error');
    }
  }

  async function clearHistory() {
    try {
      await window.piApi?.notificationsClearHistory?.();
      setSnapshot((prev) => {
        if (!prev) return prev;
        const next = { ...prev, history: [] };
        cachedSnapshot = next;
        return next;
      });
      showToast('已清空通知记录');
    } catch (cause) {
      showToast(errorText(cause), 'error');
    }
  }

  async function markAllRead() {
    try {
      await window.piApi?.notificationsMarkAllRead?.();
      setSnapshot((prev) => {
        if (!prev) return prev;
        const next = {
          ...prev,
          history: prev.history.map((item) => ({ ...item, read: true })),
        };
        cachedSnapshot = next;
        return next;
      });
    } catch (cause) {
      showToast(errorText(cause), 'error');
    }
  }

  async function openHistoryItem(item: NotificationHistoryItem) {
    if (!item.route) return;
    if (!item.read) {
      setSnapshot((prev) => {
        if (!prev) return prev;
        const next = {
          ...prev,
          history: prev.history.map((row) => (row.id === item.id ? { ...row, read: true } : row)),
        };
        cachedSnapshot = next;
        return next;
      });
    }
    try {
      await window.piApi?.notificationsNavigate?.(item.route, item.id);
    } catch (cause) {
      showToast(errorText(cause), 'error');
    }
  }

  const prefs = snapshot?.preferences;
  const status = snapshot?.status;
  const sounds = snapshot?.sounds || [];
  const sources = snapshot?.sources || [];
  const history = snapshot?.history || [];
  const health = snapshot?.health;
  const platform = snapshot?.platform || window.piApi?.platform || 'darwin';
  const isMac = platform === 'darwin';

  const soundOptions = useMemo<SelectOption[]>(
    () => sounds.map((item) => ({ value: item.id, label: item.label, description: item.description })),
    [sounds],
  );

  const urgentSoundOptions = useMemo<SelectOption[]>(
    () => [
      { value: 'same', label: '跟随常规提示音' },
      ...soundOptions,
    ],
    [soundOptions],
  );

  const enabledSourceCount = useMemo(() => {
    if (!prefs) return sources.length;
    return sources.filter((item) => prefs.enabledSources[item.id] !== false).length;
  }, [prefs, sources]);

  const showPermissionWarning = Boolean(
    status && (!status.supported || status.state === 'failed'),
  );

  const activeSoundLabel = useMemo(() => {
    if (!prefs) return '';
    return sounds.find((item) => item.id === prefs.sound)?.label.split('（')[0] || prefs.sound;
  }, [prefs, sounds]);

  const quietHoursSameTime = Boolean(prefs?.quietHoursEnabled && prefs.quietHoursStart === prefs.quietHoursEnd);
  const quietHoursNow = Boolean(prefs?.enabled && prefs.quietHoursEnabled && isQuietHoursActiveNow(prefs.quietHoursStart, prefs.quietHoursEnd));

  const groupsReveal = useDeferredEnter(Boolean(snapshot));

  return (
    <div className="settings-preference-page nf-settings">
      <SettingsPageHeader
        title="通知"
        meta={snapshot && prefs && status && (
          <div className="nf-command-lead">
            <span className={`nf-live-dot${prefs.enabled && status.supported ? (quietHoursNow ? ' is-quiet' : ' is-on') : ''}`} aria-hidden="true" />
            <span>
              {!prefs.enabled
                ? '已停用'
                : enabledSourceCount === 0
                  ? '所有设备已静音'
                  : quietHoursNow
                    ? `免打扰中（${prefs.quietHoursStart}–${prefs.quietHoursEnd}）`
                    : `${prefs.suppressWhenFocused
                      ? (prefs.focusSuppressionMode === 'active-item' ? '当前会话或终端静音' : '窗口在前台时静音')
                      : '始终提醒'} · ${activeSoundLabel}`}
            </span>
          </div>
        )}
        actions={snapshot && prefs && status && (
          <div className="nf-command-actions">
            {(isMac || platform === 'win32') && (
              <button type="button" className="settings-outline" onClick={() => void openSystemSettings()}>
                <ExternalLink aria-hidden="true" />
                系统设置
              </button>
            )}
            <button
              type="button"
              className="settings-outline"
              aria-disabled={Boolean(testingKind)}
              aria-busy={testingKind === 'input'}
              onClick={() => void sendTest('input')}
            >
              {testingKind === 'input' ? <LoadingIndicator /> : <BellRing aria-hidden="true" />}
              测试审批
            </button>
            <button
              type="button"
              className="settings-save"
              aria-disabled={Boolean(testingKind)}
              aria-busy={testingKind === 'completed'}
              onClick={() => void sendTest('completed')}
            >
              {testingKind === 'completed' ? <LoadingIndicator /> : <Send aria-hidden="true" />}
              发送测试通知
            </button>
          </div>
        )}
      />

      {!snapshot && loading && (
        <PageLoading>正在读取通知设置…</PageLoading>
      )}

      {!snapshot && !loading && (
        <div className="settings-load-error">
          <p role="alert">{loadError || '无法读取通知设置，请重试。'}</p>
          <button type="button" className="settings-outline" onClick={() => void load()}>重新加载</button>
        </div>
      )}

      {snapshot && prefs && status && (
        <div className={`settings-preference-groups${groupsReveal ? ' settings-async-ready' : ''}`}>
          {/* 系统权限诊断横幅（仅在不支持或送达失败时显示） */}
          {showPermissionWarning && (
            <div className="nf-permission-banner" role="alert">
              <div className="nf-permission-copy">
                <CircleAlert aria-hidden="true" />
                <div>
                  <strong>{status.supported ? '通知未送达' : '当前系统不支持桌面通知'}</strong>
                  <p>{status.lastError || '请在系统设置中为 Weave 开启允许通知，或关闭当前免打扰模式。'}</p>
                </div>
              </div>
              <button type="button" className="nf-permission-link" onClick={() => void openSystemSettings()}>
                打开系统设置
                <ArrowUpRight aria-hidden="true" />
              </button>
            </div>
          )}

          {/* 1. 核心事件提醒 */}
          <PreferenceGroup title="桌面通知"
            actions={
              <Toggle
                checked={prefs.enabled}
                label="启用通知"
                onChange={(checked) => void patch({ enabled: checked }, checked ? '已启用桌面通知' : '已停用桌面通知')}
              />
            }
          >
            <PreferenceRow
              title={(
                <span className="nf-row-title">
                  <Bot aria-hidden="true" />
                  任务完成或出错
                </span>
              )}
              control={(
                <div className="nf-inline-control">
                  {prefs.agentCompleted && (
                    <SegmentedControl
                      label="任务完成通知范围"
                      value={prefs.agentCompletedMode}
                      options={COMPLETED_MODE_OPTIONS}
                      disabled={!prefs.enabled}
                      onChange={(value) => void patch({ agentCompletedMode: value })}
                    />
                  )}
                  <Toggle
                    checked={prefs.agentCompleted}
                    disabled={!prefs.enabled}
                    label="任务完成或出错"
                    onChange={(checked) => void patch({ agentCompleted: checked })}
                  />
                </div>
              )}
            />
            <PreferenceRow
              title={(
                <span className="nf-row-title" title="工具权限、电脑操控授权和待回复的问题会优先提醒。">
                  <HelpCircle aria-hidden="true" />
                  等待回复或审批
                </span>
              )}
              control={(
                <Toggle
                  checked={prefs.agentNeedsInput}
                  disabled={!prefs.enabled}
                  label="等待回复或审批"
                  onChange={(checked) => void patch({ agentNeedsInput: checked })}
                />
              )}
            />
            <PreferenceRow
              title={(
                <span className="nf-row-title" title="后台终端响铃时提醒，连续响铃自动合并。">
                  <Terminal aria-hidden="true" />
                  终端响铃
                </span>
              )}
              control={(
                <Toggle
                  checked={prefs.terminalBell}
                  disabled={!prefs.enabled}
                  label="终端响铃"
                  onChange={(checked) => void patch({ terminalBell: checked })}
                />
              )}
            />
            <PreferenceRow
              title={(
                <span className="nf-row-title" title="完成、出错或需要重新确认风险时提醒。">
                  <CalendarClock aria-hidden="true" />
                  定时计划
                </span>
              )}
              control={(
                <Toggle
                  checked={prefs.scheduledPlans}
                  disabled={!prefs.enabled}
                  label="定时计划"
                  onChange={(checked) => void patch({ scheduledPlans: checked })}
                />
              )}
            />
            <PreferenceRow
              title={(
                <span className="nf-row-title" title="有待确认决策或待验收任务时提醒。">
                  <UsersRound aria-hidden="true" />
                  团队决策与验收
                </span>
              )}
              control={(
                <Toggle
                  checked={prefs.teamUpdates}
                  disabled={!prefs.enabled}
                  label="团队决策与验收"
                  onChange={(checked) => void patch({ teamUpdates: checked })}
                />
              )}
            />
          </PreferenceGroup>

          {/* 2. 通知来源 */}
          <PreferenceGroup title="通知来源">
            <div className="nf-machines-row">
              <button
                type="button"
                className="nf-machines-trigger"
                aria-expanded={machinesOpen}
                onClick={() => setMachinesOpen((open) => !open)}
              >
                <div className="nf-machines-copy">
                  <span className="nf-row-title">
                    <Server aria-hidden="true" />
                    本机与远程主机
                  </span>
                </div>
                <span className="nf-machines-meta">
                  <span className="nf-count-pill">已启用 {enabledSourceCount} / {sources.length}</span>
                  <ChevronRight className={`nf-chevron${machinesOpen ? ' is-open' : ''}`} aria-hidden="true" />
                </span>
              </button>
              {machinesOpen && (
                <div className="nf-machines-list">
                  {sources.map((source) => {
                    const checked = prefs.enabledSources[source.id] !== false;
                    return (
                      <div key={source.id} className="nf-machine-item">
                        <div className="nf-machine-copy">
                          <strong>{source.label}</strong>
                          <span>{source.detail}</span>
                        </div>
                        <Toggle
                          checked={checked}
                          disabled={!prefs.enabled}
                          label={`允许来自 ${source.label} 的通知`}
                          onChange={(nextChecked) => void patch({
                            enabledSources: { [source.id]: nextChecked },
                          })}
                        />
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
            <PreferenceRow
              title={(
                <span className="nf-row-title">
                  <EyeOff aria-hidden="true" />
                  包含已隐藏或归档的工作区
                </span>
              )}
              control={(
                <Toggle
                  checked={prefs.notifyHiddenWorkspaces}
                  disabled={!prefs.enabled}
                  label="包含已隐藏或归档的工作区"
                  onChange={(checked) => void patch({ notifyHiddenWorkspaces: checked })}
                />
              )}
            />
          </PreferenceGroup>

          {/* 3. 声音、抑制与免打扰 */}
          <PreferenceGroup title="提示音">
            <PreferenceRow
              title={(
                <span className="nf-row-title">
                  <Volume2 aria-hidden="true" />
                  常规提示音
                </span>
              )}
              controlClassName="nf-sound-control"
              control={(
                <div className="nf-sound-picker">
                  <Select
                    label="常规提示音"
                    value={prefs.sound}
                    options={soundOptions}
                    disabled={!prefs.enabled}
                    onChange={(value) => {
                      void patch({ sound: value });
                      if (value !== 'none') void previewSound(value);
                    }}
                  />
                  <button
                    type="button"
                    className="settings-outline nf-preview-btn"
                    disabled={!prefs.enabled || prefs.sound === 'none'}
                    onClick={() => void previewSound(prefs.sound)}
                  >
                    试听
                  </button>
                </div>
              )}
            />
            <PreferenceRow
              title="审批和错误提示音"
              controlClassName="nf-sound-control"
              control={(
                <div className="nf-sound-picker">
                  <Select
                    label="审批和错误提示音"
                    value={prefs.urgentSound}
                    options={urgentSoundOptions}
                    disabled={!prefs.enabled}
                    onChange={(value) => {
                      void patch({ urgentSound: value });
                      const target = value === 'same' ? prefs.sound : value;
                      if (target !== 'none') void previewSound(target);
                    }}
                  />
                  <button
                    type="button"
                    className="settings-outline nf-preview-btn"
                    disabled={!prefs.enabled || (prefs.urgentSound === 'same' ? prefs.sound === 'none' : prefs.urgentSound === 'none')}
                    onClick={() => void previewSound(prefs.urgentSound === 'same' ? prefs.sound : prefs.urgentSound)}
                  >
                    试听
                  </button>
                </div>
              )}
            />
          </PreferenceGroup>

          <PreferenceGroup title="免打扰">
            <PreferenceRow
              title="窗口在前台时静音"
              control={(
                <Toggle
                  checked={prefs.suppressWhenFocused}
                  disabled={!prefs.enabled}
                  label="窗口在前台时静音"
                  onChange={(checked) => void patch({ suppressWhenFocused: checked })}
                />
              )}
            />
            {prefs.suppressWhenFocused && (
              <div className="nf-nested-row">
                <PreferenceRow
                  title="静音范围"
                  control={(
                    <SegmentedControl
                      label="静音范围"
                      value={prefs.focusSuppressionMode}
                      options={FOCUS_MODE_OPTIONS}
                      disabled={!prefs.enabled}
                      onChange={(value) => void patch({ focusSuppressionMode: value })}
                    />
                  )}
                />
              </div>
            )}
            <PreferenceRow
              title={(
                <span className="nf-row-title" title="仅静音常规通知，支持跨午夜。">
                  <Moon aria-hidden="true" />
                  免打扰时段
                </span>
              )}
              control={(
                <Toggle
                  checked={prefs.quietHoursEnabled}
                  disabled={!prefs.enabled}
                  label="免打扰时段"
                  onChange={(checked) => void patch({ quietHoursEnabled: checked })}
                />
              )}
            />
            {prefs.quietHoursEnabled && (
              <div className="nf-nested-row">
                <PreferenceRow
                  title="起止时间"
                  description={quietHoursSameTime ? '开始与结束时间相同，免打扰暂不生效' : undefined}
                  control={(
                    <div className="nf-time-range">
                      <TimePicker
                        label="免打扰开始时间"
                        className="nf-time-picker"
                        disabled={!prefs.enabled}
                        value={prefs.quietHoursStart}
                        onChange={(value) => void patch({ quietHoursStart: value })}
                      />
                      <span className="nf-time-sep">至</span>
                      <TimePicker
                        label="免打扰结束时间"
                        className="nf-time-picker"
                        disabled={!prefs.enabled}
                        value={prefs.quietHoursEnd}
                        onChange={(value) => void patch({ quietHoursEnd: value })}
                      />
                    </div>
                  )}
                />
                <PreferenceRow
                  title="审批和出错仍提醒"
                  control={(
                    <Toggle
                      checked={prefs.quietHoursAllowUrgent}
                      disabled={!prefs.enabled}
                      label="审批和出错仍提醒"
                      onChange={(checked) => void patch({ quietHoursAllowUrgent: checked })}
                    />
                  )}
                />
              </div>
            )}
          </PreferenceGroup>

          <PreferenceGroup title="通知显示">
            <PreferenceRow
              title="隐私模式"
              description="隐藏会话标题、路径和命令摘要。"
              control={(
                <Toggle
                  checked={prefs.privacyMode}
                  disabled={!prefs.enabled}
                  label="隐私模式"
                  onChange={(checked) => void patch({ privacyMode: checked })}
                />
              )}
            />
            <PreferenceRow
              title={isMac ? 'Dock 未读角标' : '应用未读角标'}
              control={(
                <Toggle
                  checked={prefs.dockBadge}
                  disabled={!prefs.enabled}
                  label="未读角标"
                  onChange={(checked) => void patch({ dockBadge: checked })}
                />
              )}
            />
            <PreferenceRow
              title={isMac ? '审批或出错时弹跳 Dock 图标' : '审批或出错时闪烁任务栏图标'}
              control={(
                <Toggle
                  checked={prefs.dockBounce}
                  disabled={!prefs.enabled}
                  label="紧急事件图标提醒"
                  onChange={(checked) => void patch({ dockBounce: checked })}
                />
              )}
            />
          </PreferenceGroup>

          {/* 4. 系统健康守护 */}
          <PreferenceGroup title="系统提醒">
            <PreferenceRow
              title={(
                <span className="nf-row-title">
                  <HardDrive aria-hidden="true" />
                  磁盘空间不足
                  {health && health.diskFreeGb !== null && (
                    <span className="nf-health-pill">剩余 {health.diskFreeGb} GB</span>
                  )}
                </span>
              )}
              control={(
                <div className="nf-inline-control">
                  {prefs.lowDiskSpace && (
                    <div className="nf-threshold-field">
                      <span>低于</span>
                      <Stepper
                        compact
                        label="磁盘空间告警阈值"
                        value={prefs.lowDiskThresholdGb}
                        min={1}
                        max={50}
                        step={1}
                        unit=" GB"
                        disabled={!prefs.enabled}
                        onChange={(value) => void patch({ lowDiskThresholdGb: value })}
                      />
                    </div>
                  )}
                  {onOpenStorage && (
                    <button type="button" className="settings-outline" onClick={onOpenStorage}>
                      清理空间
                    </button>
                  )}
                  <Toggle
                    checked={prefs.lowDiskSpace}
                    disabled={!prefs.enabled}
                    label="磁盘空间不足"
                    onChange={(checked) => void patch({ lowDiskSpace: checked })}
                  />
                </div>
              )}
            />
            <PreferenceRow
              title={(
                <span className="nf-row-title" title="后台标签页过多且未启用内存节省时提醒。">
                  <Globe aria-hidden="true" />
                  后台标签页过多
                  {health && health.totalBrowserTabs > 0 && (
                    <span className="nf-health-pill">后台 {health.hiddenBrowserTabs} 个</span>
                  )}
                </span>
              )}
              control={(
                <div className="nf-inline-control">
                  {prefs.hiddenBrowserTabs && (
                    <div className="nf-threshold-field">
                      <span>超过</span>
                      <Stepper
                        compact
                        label="后台浏览器标签阈值"
                        value={prefs.hiddenBrowserTabsThreshold}
                        min={3}
                        max={30}
                        step={1}
                        unit=" 个"
                        disabled={!prefs.enabled}
                        onChange={(value) => void patch({ hiddenBrowserTabsThreshold: value })}
                      />
                    </div>
                  )}
                  {onOpenBrowserSettings && (
                    <button type="button" className="settings-outline" onClick={onOpenBrowserSettings}>
                      浏览器设置
                    </button>
                  )}
                  <Toggle
                    checked={prefs.hiddenBrowserTabs}
                    disabled={!prefs.enabled}
                    label="后台标签页过多"
                    onChange={(checked) => void patch({ hiddenBrowserTabs: checked })}
                  />
                </div>
              )}
            />
          </PreferenceGroup>

          {/* 5. 最近通知记录 */}
          <PreferenceGroup
            title="最近通知"
            actions={history.length > 0 ? (
              <div className="nf-history-actions">
                <button type="button" className="settings-outline" onClick={() => void markAllRead()}>
                  <CheckCheck aria-hidden="true" />
                  全部已读
                </button>
                <button type="button" className="settings-outline is-danger" onClick={() => void clearHistory()}>
                  <Trash2 aria-hidden="true" />
                  清空
                </button>
              </div>
            ) : undefined}
          >
            {history.length === 0 ? (
              <SettingsEmptyState variant="inline" bare scene="notifications" title="暂无通知" />
            ) : (
              <ul className="nf-history-list">
                {history.map((item) => (
                  <li key={item.id} className={`nf-history-item${item.read ? '' : ' is-unread'}`}>
                    <button
                      type="button"
                      className="nf-history-btn"
                      disabled={!item.route}
                      onClick={() => void openHistoryItem(item)}
                    >
                      <span className={`nf-history-badge${item.urgent ? ' is-urgent' : ''}`}>
                        {categoryLabel(item.category)}
                      </span>
                      <div className="nf-history-copy">
                        <strong>{item.title}</strong>
                        {item.body && <span>{item.body}</span>}
                      </div>
                      <span className="nf-history-time">{formatRelativeTime(item.createdAt)}</span>
                      {item.route && <ChevronRight className="nf-history-arrow" aria-hidden="true" />}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </PreferenceGroup>
        </div>
      )}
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

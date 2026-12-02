import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  BellRing,
  Bot,
  CalendarClock,
  CheckCheck,
  ChevronRight,
  ExternalLink,
  EyeOff,
  Globe,
  HardDrive,
  HelpCircle,
  Moon,
  Send,
  Server,
  Settings,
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
import { LoadingState } from '../../shared/ui/LoadingState';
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
  { value: 'active-item', label: '按会话 / 终端' },
  { value: 'window', label: '整个主窗口' },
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
        showToast('请在操作系统设置中手动开启 Pi Studio 通知权限', 'info');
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
      { value: 'same', label: '跟随常规提示音', description: '与普通通知使用相同音效' },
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
        iconPosition="end"
        icon={<Bell />}
        meta="智能体、终端、定时计划、团队协作与系统健康的桌面通知。"
      />

      {!snapshot && loading && (
        <div className="settings-loading-card">
          <LoadingState variant="section">正在读取通知设置…</LoadingState>
        </div>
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
                <AlertTriangle aria-hidden="true" />
                <div>
                  <strong>{isMac ? 'macOS 未送达 Pi Studio 的通知' : '系统未能送达 Pi Studio 的通知'}</strong>
                  <p>{status.lastError || '请在系统设置中为 Pi Studio 开启允许通知，或关闭当前免打扰模式。'}</p>
                </div>
              </div>
              <button type="button" className="settings-save nf-system-btn" onClick={() => void openSystemSettings()}>
                <Settings aria-hidden="true" />
                打开系统设置
              </button>
            </div>
          )}

          {/* 顶部快捷状态栏 */}
          <div className="settings-preference-card nf-command-bar" role="region" aria-label="通知快捷操作">
            <div className="nf-command-lead">
              <span className={`nf-live-dot${prefs.enabled && status.supported ? (quietHoursNow ? ' is-quiet' : ' is-on') : ''}`} aria-hidden="true" />
              <strong>桌面通知</strong>
              <span>
                {!prefs.enabled
                  ? '已停用'
                  : enabledSourceCount === 0
                    ? '所有来源主机均已静音'
                    : quietHoursNow
                      ? `免打扰中（${prefs.quietHoursStart}–${prefs.quietHoursEnd}）`
                      : `${prefs.suppressWhenFocused
                        ? (prefs.focusSuppressionMode === 'active-item' ? '按会话智能抑制' : '窗口聚焦抑制')
                        : '始终提醒'} / ${activeSoundLabel}`}
              </span>
            </div>
            <div className="nf-command-actions">
              {(isMac || platform === 'win32') && (
                <button type="button" className="nf-ghost-btn" onClick={() => void openSystemSettings()}>
                  <ExternalLink aria-hidden="true" />
                  系统设置
                </button>
              )}
              <button
                type="button"
                className="nf-ghost-btn"
                disabled={Boolean(testingKind)}
                onClick={() => void sendTest('input')}
              >
                <BellRing aria-hidden="true" />
                {testingKind === 'input' ? '发送中…' : '测试审批'}
              </button>
              <button
                type="button"
                className="settings-save"
                disabled={Boolean(testingKind)}
                onClick={() => void sendTest('completed')}
              >
                <Send aria-hidden="true" />
                {testingKind === 'completed' ? '发送中…' : '发送测试通知'}
              </button>
            </div>
          </div>

          {/* 1. 核心事件提醒 */}
          <PreferenceGroup title="事件提醒" description="选择需要推送系统桌面通知的后台事件类型。">
            <PreferenceRow
              title="启用通知"
              description="后台事件的本机系统通知总开关"
              control={(
                <Toggle
                  checked={prefs.enabled}
                  label="启用通知"
                  onChange={(checked) => void patch({ enabled: checked }, checked ? '已启用桌面通知' : '已停用桌面通知')}
                />
              )}
            />
            <PreferenceRow
              title={(
                <span className="nf-row-title">
                  <Bot aria-hidden="true" />
                  智能体任务完成
                </span>
              )}
              description="智能体完成本轮工作或运行出错时推送通知"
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
                    label="智能体任务完成"
                    onChange={(checked) => void patch({ agentCompleted: checked })}
                  />
                </div>
              )}
            />
            <PreferenceRow
              title={(
                <span className="nf-row-title">
                  <HelpCircle aria-hidden="true" />
                  智能体需要输入与审批
                </span>
              )}
              description="智能体请求工具权限、桌面操控授权或提出问题等待回复时高优先级提醒"
              control={(
                <Toggle
                  checked={prefs.agentNeedsInput}
                  disabled={!prefs.enabled}
                  label="智能体需要输入与审批"
                  onChange={(checked) => void patch({ agentNeedsInput: checked })}
                />
              )}
            />
            <PreferenceRow
              title={(
                <span className="nf-row-title">
                  <Terminal aria-hidden="true" />
                  终端响铃
                </span>
              )}
              description="后台或未聚焦终端输出响铃字符（BEL）时推送通知，自动合并防刷屏"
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
                <span className="nf-row-title">
                  <CalendarClock aria-hidden="true" />
                  定时计划提醒
                </span>
              )}
              description="定时计划自动执行完成、出错或需要重新确认风险时发送桌面通知"
              control={(
                <Toggle
                  checked={prefs.scheduledPlans}
                  disabled={!prefs.enabled}
                  label="定时计划提醒"
                  onChange={(checked) => void patch({ scheduledPlans: checked })}
                />
              )}
            />
            <PreferenceRow
              title={(
                <span className="nf-row-title">
                  <UsersRound aria-hidden="true" />
                  团队协作指挥台
                </span>
              )}
              description="多智能体协作出现待确认决策或新待验收任务时提醒"
              control={(
                <Toggle
                  checked={prefs.teamUpdates}
                  disabled={!prefs.enabled}
                  label="团队协作指挥台"
                  onChange={(checked) => void patch({ teamUpdates: checked })}
                />
              )}
            />
          </PreferenceGroup>

          {/* 2. 机器与工作区范围 */}
          <PreferenceGroup title="机器与工作区范围" description="按本机、已配置远程 SSH 主机和隐藏工作区细粒度控制通知来源。">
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
                    机器与远程主机
                  </span>
                  <p>选择哪些机器（本机或已配置的远程 SSH 主机）可以在这台电脑上显示通知</p>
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
                  通知已隐藏或归档的工作区
                </span>
              )}
              description="关闭时，已隐藏工作区或归档会话在后台完成时不推送桌面通知"
              control={(
                <Toggle
                  checked={prefs.notifyHiddenWorkspaces}
                  disabled={!prefs.enabled}
                  label="通知已隐藏或归档的工作区"
                  onChange={(checked) => void patch({ notifyHiddenWorkspaces: checked })}
                />
              )}
            />
          </PreferenceGroup>

          {/* 3. 声音、抑制与免打扰 */}
          <PreferenceGroup title="声音与专注保护" description="配置通知警报音、专注时抑制粒度、免打扰时段与隐私脱敏。">
            <PreferenceRow
              title={(
                <span className="nf-row-title">
                  <Volume2 aria-hidden="true" />
                  通知声音
                </span>
              )}
              description="发送常规桌面通知时播放的警报音效"
              controlClassName="nf-sound-control"
              control={(
                <div className="nf-sound-picker">
                  <Select
                    label="通知声音"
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
              title="审批与出错提示音"
              description="智能体等待授权、提问或任务异常时可指定更有辨识度的音效"
              controlClassName="nf-sound-control"
              control={(
                <div className="nf-sound-picker">
                  <Select
                    label="审批与出错提示音"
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
            <PreferenceRow
              title="专注时抑制"
              description="当前已聚焦正在查看的内容时跳过桌面通知，避免重复打扰"
              control={(
                <Toggle
                  checked={prefs.suppressWhenFocused}
                  disabled={!prefs.enabled}
                  label="专注时抑制"
                  onChange={(checked) => void patch({ suppressWhenFocused: checked })}
                />
              )}
            />
            {prefs.suppressWhenFocused && (
              <div className="nf-nested-row">
                <PreferenceRow
                  title="抑制粒度"
                  description="按会话 / 终端：正在看项目 A 时，后台项目 B 照常提醒；整个主窗口：窗口在前台时全部静音"
                  control={(
                    <SegmentedControl
                      label="抑制粒度"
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
                <span className="nf-row-title">
                  <Moon aria-hidden="true" />
                  免打扰时段
                </span>
              )}
              description="在指定时间段内静音常规桌面通知（支持跨午夜时段）"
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
                  title="免打扰时间范围"
                  description={quietHoursSameTime ? '开始与结束时间相同，免打扰暂不生效' : '在此时间段内自动静默普通通知'}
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
                  title="允许审批与出错突破免打扰"
                  description="避免长时间后台任务卡在权限审批或报错时被遗漏"
                  control={(
                    <Toggle
                      checked={prefs.quietHoursAllowUrgent}
                      disabled={!prefs.enabled}
                      label="允许审批与出错突破免打扰"
                      onChange={(checked) => void patch({ quietHoursAllowUrgent: checked })}
                    />
                  )}
                />
              </div>
            )}
            <PreferenceRow
              title="隐私模式"
              description="隐藏通知横幅里的会话标题、路径与命令摘要，适合投屏或会议场景"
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
              description="后台收到新通知时在应用图标上显示未读数字，切回窗口后自动清空"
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
              title={isMac ? '紧急事件 Dock 弹跳' : '紧急事件任务栏闪烁'}
              description="后台出现待审批请求或运行出错时引起注意"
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
          <PreferenceGroup title="系统健康提醒" description="低开销巡检磁盘剩余空间与后台浏览器负载，避免工作区异常或内存膨胀。">
            <PreferenceRow
              title={(
                <span className="nf-row-title">
                  <HardDrive aria-hidden="true" />
                  磁盘空间即将用尽
                  {health && health.diskFreeGb !== null && (
                    <span className="nf-health-pill">剩余 {health.diskFreeGb} GB</span>
                  )}
                </span>
              )}
              description="可用磁盘空间低于阈值时提醒你前往存储空间清理旧工作树、附件或缓存"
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
                    <button type="button" className="nf-ghost-btn" onClick={onOpenStorage}>
                      清理空间
                    </button>
                  )}
                  <Toggle
                    checked={prefs.lowDiskSpace}
                    disabled={!prefs.enabled}
                    label="磁盘空间即将用尽"
                    onChange={(checked) => void patch({ lowDiskSpace: checked })}
                  />
                </div>
              )}
            />
            <PreferenceRow
              title={(
                <span className="nf-row-title">
                  <Globe aria-hidden="true" />
                  隐藏的浏览器标签页
                  {health && health.totalBrowserTabs > 0 && (
                    <span className="nf-health-pill">后台 {health.hiddenBrowserTabs} 个</span>
                  )}
                </span>
              )}
              description="大量后台浏览器标签页保持加载且未开启内存节省时，提示你前往开启内存节省"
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
                    <button type="button" className="nf-ghost-btn" onClick={onOpenBrowserSettings}>
                      浏览器设置
                    </button>
                  )}
                  <Toggle
                    checked={prefs.hiddenBrowserTabs}
                    disabled={!prefs.enabled}
                    label="隐藏的浏览器标签页"
                    onChange={(checked) => void patch({ hiddenBrowserTabs: checked })}
                  />
                </div>
              )}
            />
          </PreferenceGroup>

          {/* 5. 最近通知记录 */}
          <PreferenceGroup
            title="最近通知记录"
            description="保留最近 30 条已发出的桌面通知，点击条目可直接跳转回对应会话或页面。"
            actions={history.length > 0 ? (
              <div className="nf-history-actions">
                <button type="button" className="nf-ghost-btn" onClick={() => void markAllRead()}>
                  <CheckCheck aria-hidden="true" />
                  全部已读
                </button>
                <button type="button" className="nf-ghost-btn is-danger" onClick={() => void clearHistory()}>
                  <Trash2 aria-hidden="true" />
                  清空
                </button>
              </div>
            ) : undefined}
          >
            {history.length === 0 ? (
              <div className="nf-history-empty">
                <Bell aria-hidden="true" />
                <span>暂无通知记录，后台事件触发后会在此留档以便回看。</span>
              </div>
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

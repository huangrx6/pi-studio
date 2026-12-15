import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, FolderOpen, Keyboard, PanelsTopLeft, RotateCcw } from 'lucide-react';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import { PreferenceGroup, PreferenceRow } from '../../shared/settings/PreferenceGroup';
import { SegmentedControl } from '../../shared/settings/SegmentedControl';
import { publishFloatingWorkspacePrefs } from '../../shell/layout/ToolPanelLauncher';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { PageLoading } from '../../shared/ui/PageLoading';
import { useDeferredEnter } from '../../shared/ui/useDeferredEnter';
import { errorText } from '../../shared/lib/error-text';
import { getActivePreferences } from '../../shared/lib/preferences';
import { formatShortcut, normalizeShortcuts } from '../../shared/lib/shortcuts';
import type {
  FloatingWorkspaceEmptyPanelAction,
  FloatingWorkspaceLauncherPosition,
  FloatingWorkspacePreferences,
  FloatingWorkspaceQuitPolicy,
  FloatingWorkspaceScopeMode,
  FloatingWorkspaceSizePreset,
  FloatingWorkspaceTerminalCwdPolicy,
  FloatingWorkspaceWindowMode,
} from '../../types/tool-window';
import './styles/floating-workspace-settings.css';

const LAUNCHER_OPTIONS: ReadonlyArray<{ value: FloatingWorkspaceLauncherPosition; label: string }> = [
  { value: 'statusbar', label: '状态栏' },
  { value: 'floating', label: '浮动按钮' },
  { value: 'both', label: '两者' },
  { value: 'hidden', label: '仅快捷键' },
];

const CWD_POLICY_OPTIONS: ReadonlyArray<{ value: FloatingWorkspaceTerminalCwdPolicy; label: string }> = [
  { value: 'workspace-first', label: '优先当前项目' },
  { value: 'always-default', label: '始终默认目录' },
];

const EMPTY_ACTION_OPTIONS: ReadonlyArray<{ value: FloatingWorkspaceEmptyPanelAction; label: string }> = [
  { value: 'picker', label: '工具起始页' },
  { value: 'terminal', label: '终端' },
  { value: 'browser', label: '浏览器' },
];

const WINDOW_MODE_OPTIONS: ReadonlyArray<{ value: FloatingWorkspaceWindowMode; label: string }> = [
  { value: 'embedded', label: '主窗口内' },
  { value: 'detached', label: '独立窗口' },
];

const SCOPE_OPTIONS: ReadonlyArray<{ value: FloatingWorkspaceScopeMode; label: string }> = [
  { value: 'global', label: '全局统一' },
  { value: 'per-session', label: '按会话独立' },
];

const SIZE_PRESET_OPTIONS: ReadonlyArray<{ value: FloatingWorkspaceSizePreset; label: string }> = [
  { value: 'compact', label: '紧凑' },
  { value: 'standard', label: '标准' },
  { value: 'large', label: '宽屏' },
  { value: 'maximized', label: '铺满内容区' },
];

const QUIT_POLICY_OPTIONS: ReadonlyArray<{ value: FloatingWorkspaceQuitPolicy; label: string }> = [
  { value: 'ask', label: '弹窗确认' },
  { value: 'keep', label: '直接保留' },
  { value: 'clear', label: '退出并清空' },
];

function launcherSummary(position: FloatingWorkspaceLauncherPosition): string {
  switch (position) {
    case 'floating': return '浮动按钮入口';
    case 'both': return '状态栏 + 浮动按钮';
    case 'hidden': return '仅快捷键唤起';
    default: return '状态栏入口';
  }
}

let cachedFloatingWorkspacePrefs: FloatingWorkspacePreferences | null = null;

export function FloatingWorkspaceSettings({
  onOpenToolPanel,
  onOpenShortcuts,
  onOpenTerminalSettings,
  onOpenBrowserSettings,
}: {
  onOpenToolPanel?: () => void;
  onOpenShortcuts?: () => void;
  onOpenTerminalSettings?: () => void;
  onOpenBrowserSettings?: () => void;
}) {
  const showToast = useSettingsToast();
  const [prefs, setPrefs] = useState<FloatingWorkspacePreferences | null>(cachedFloatingWorkspacePrefs);
  const [cwdDraft, setCwdDraft] = useState(cachedFloatingWorkspacePrefs?.defaultTerminalCwd || '~');
  const [busy, setBusy] = useState(cachedFloatingWorkspacePrefs ? '' : 'load');
  const generation = useRef(0);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;

  const load = useCallback(async () => {
    const id = ++generation.current;
    if (!cachedFloatingWorkspacePrefs) setBusy('load');
    try {
      const next = await window.piApi.floatingWorkspaceSettings();
      if (id !== generation.current) return;
      cachedFloatingWorkspacePrefs = next;
      setPrefs(next);
      setCwdDraft(next.defaultTerminalCwd || '~');
    } catch (cause) {
      if (id === generation.current && !cachedFloatingWorkspacePrefs) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }, [showToast]);

  useEffect(() => {
    void load();
    const off = window.piApi.onFloatingWorkspaceChanged?.((next) => {
      if (!next) return;
      const previousCwd = cachedFloatingWorkspacePrefs?.defaultTerminalCwd || '~';
      cachedFloatingWorkspacePrefs = next;
      setPrefs(next);
      setCwdDraft(draft => draft === previousCwd ? next.defaultTerminalCwd : draft);
    });
    return () => { off?.(); };
  }, [load]);

  async function patch(update: Partial<FloatingWorkspacePreferences>, message?: string) {
    const current = prefsRef.current;
    const id = ++generation.current;
    if (current) {
      const optimistic: FloatingWorkspacePreferences = { ...current, ...update };
      cachedFloatingWorkspacePrefs = optimistic;
      prefsRef.current = optimistic;
      setPrefs(optimistic);
      publishFloatingWorkspacePrefs(optimistic);
    }
    try {
      const next = await window.piApi.floatingWorkspaceSetSettings(update);
      if (id !== generation.current) return;
      cachedFloatingWorkspacePrefs = next;
      prefsRef.current = next;
      setPrefs(next);
      publishFloatingWorkspacePrefs(next);
      if (update.defaultTerminalCwd !== undefined) setCwdDraft(next.defaultTerminalCwd);
      if (message) showToast(message);
    } catch (cause) {
      if (id !== generation.current) return;
      if (current) {
        cachedFloatingWorkspacePrefs = current;
        prefsRef.current = current;
        setPrefs(current);
        publishFloatingWorkspacePrefs(current);
      }
      showToast(errorText(cause), 'error');
    }
  }

  async function saveTerminalCwd() {
    const trimmed = cwdDraft.trim() || '~';
    await patch({ defaultTerminalCwd: trimmed }, '已保存默认终端目录');
  }

  async function pickDirectory() {
    const id = ++generation.current;
    setBusy('pick');
    try {
      const result = await window.piApi.floatingWorkspacePickDirectory();
      if (id !== generation.current || result?.cancelled) return;
      if (result?.preferences) {
        setPrefs(result.preferences);
        setCwdDraft(result.preferences.defaultTerminalCwd || '~');
      }
      showToast('已更新默认终端目录');
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  async function resetPlacement() {
    const id = ++generation.current;
    setBusy('reset');
    try {
      await window.piApi.floatingWorkspaceResetPlacement();
      if (id === generation.current) showToast('已重置两个窗口模式的位置与尺寸');
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  const shortcuts = useMemo(() => {
    const active = normalizeShortcuts(getActivePreferences().shortcuts);
    return [
      { label: '打开 / 收起', keys: formatShortcut(active.toggleToolWindow) },
      { label: '放大 / 还原', keys: formatShortcut(active.toggleToolWindowMaximize) },
      { label: '新建终端', keys: formatShortcut(active.newToolTerminal) },
    ];
  }, []);

  const disabled = Boolean(busy);
  const groupsReveal = useDeferredEnter(Boolean(prefs));
  const cwdDirty = (cwdDraft.trim() || '~') !== (prefs?.defaultTerminalCwd || '~');

  return (
    <div className="settings-preference-page fw-settings">
      <SettingsPageHeader
        title="工具面板"
        iconPosition="end"
        iconName="tools"
        meta="终端、浏览器与插件面板的入口与行为。"
      />

      {!prefs && busy && (
        <PageLoading>正在读取工具面板设置…</PageLoading>
      )}
      {!prefs && !busy && (
        <div className="settings-load-error">
          <p role="alert">无法读取工具面板设置，请重试。</p>
          <button type="button" className="settings-outline" onClick={() => void load()}>重新加载</button>
        </div>
      )}

      {prefs && (
        <div className={`settings-preference-groups${groupsReveal ? ' settings-async-ready' : ''}`}>
          {/* 顶部快捷状态栏 */}
          <div className="settings-preference-card fw-command-bar" role="region" aria-label="快捷操作">
            <div className="fw-command-lead">
              <span className={`fw-live-dot${prefs.enabled ? ' is-on' : ''}`} aria-hidden="true" />
              <strong>工具面板</strong>
              <span>
                {prefs.enabled
                  ? `${launcherSummary(prefs.launcherPosition)} / ${prefs.scopeMode === 'global' ? '全局统一' : '按会话独立'}`
                  : '已停用'}
              </span>
            </div>
            <div className="fw-command-actions">
              <button
                type="button"
                className="settings-outline fw-reset-btn"
                disabled={disabled}
                onClick={() => void resetPlacement()}
              >
                <RotateCcw aria-hidden="true" />
                重置窗口位置
              </button>
              {onOpenToolPanel && (
                <button
                  type="button"
                  className="settings-save"
                  disabled={disabled || !prefs.enabled}
                  title={prefs.enabled ? '立即打开工具面板' : '请先启用工具面板'}
                  onClick={onOpenToolPanel}
                >
                  <PanelsTopLeft aria-hidden="true" />
                  打开面板
                </button>
              )}
            </div>
          </div>

          <PreferenceGroup title="默认打开">
            <PreferenceRow
              title="默认窗口方式"
              description="新建面板的默认形态，使用中可随时切换。"
              control={(
                <SegmentedControl
                  label="默认窗口方式"
                  value={prefs.defaultWindowMode}
                  options={WINDOW_MODE_OPTIONS}
                  disabled={disabled || !prefs.enabled}
                  onChange={(value) => void patch({ defaultWindowMode: value })}
                />
              )}
            />
            <PreferenceRow
              title="没有标签页时打开"
              description="空面板时默认打开的内容。"
              control={(
                <SegmentedControl
                  label="没有标签页时打开"
                  value={prefs.emptyPanelAction}
                  options={EMPTY_ACTION_OPTIONS}
                  disabled={disabled || !prefs.enabled}
                  onChange={(value) => void patch({ emptyPanelAction: value })}
                />
              )}
            />
          </PreferenceGroup>

          <PreferenceGroup title="显示与入口">
            <PreferenceRow
              title="启用工具面板"
              description="开启入口按钮与快捷键呼出。"
              control={(
                <Toggle
                  checked={prefs.enabled}
                  disabled={disabled}
                  label="启用工具面板"
                  onChange={(checked) => void patch({ enabled: checked }, checked ? '已启用工具面板' : '已停用工具面板')}
                />
              )}
            />
            <PreferenceRow
              title="切换按钮位置"
              description="控制面板入口按钮的显示位置。"
              control={(
                <SegmentedControl
                  label="切换按钮位置"
                  value={prefs.launcherPosition}
                  options={LAUNCHER_OPTIONS}
                  disabled={disabled || !prefs.enabled}
                  onChange={(value) => void patch({ launcherPosition: value })}
                />
              )}
            />
            <PreferenceRow
              title="快捷呼出"
              description="键盘快速开关或新建标签。"
              controlClassName="fw-shortcuts-control"
              control={(
                <div className="fw-shortcuts-strip">
                  <div className="fw-shortcut-chips" aria-label="当前快捷键">
                    {shortcuts.map((item) => (
                      <span key={item.label} className="fw-shortcut-chip">
                        <span className="fw-shortcut-name">{item.label}</span>
                        <kbd className="fw-shortcut-kbd">{item.keys}</kbd>
                      </span>
                    ))}
                  </div>
                  {onOpenShortcuts && (
                    <button type="button" className="settings-outline fw-shortcut-btn" onClick={onOpenShortcuts}>
                      <Keyboard aria-hidden="true" />
                      自定义
                    </button>
                  )}
                </div>
              )}
            />
          </PreferenceGroup>

          <PreferenceGroup title="终端与浏览器">
            <PreferenceRow
              title="默认终端目录"
              description="新建终端的初始路径，支持 ~。"
              controlClassName="fw-dir-control"
              control={(
                <form
                  className="fw-dir-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void saveTerminalCwd();
                  }}
                >
                  <input
                    className="fw-dir-input"
                    value={cwdDraft}
                    disabled={disabled}
                    placeholder="~"
                    aria-label="默认终端目录"
                    spellCheck={false}
                    onChange={(event) => setCwdDraft(event.target.value)}
                  />
                  <button type="submit" className="settings-outline fw-dir-save" disabled={disabled || !cwdDirty}>
                    保存
                  </button>
                  <button
                    type="button"
                    className="fw-icon-outline"
                    disabled={disabled}
                    aria-label="选择文件夹"
                    title="选择文件夹"
                    onClick={() => void pickDirectory()}
                  >
                    <FolderOpen aria-hidden="true" />
                  </button>
                </form>
              )}
            />
            <PreferenceRow
              title="终端目录策略"
              description="项目内新建终端时优先进入项目目录或默认目录。"
              control={(
                <SegmentedControl
                  label="终端目录策略"
                  value={prefs.terminalCwdPolicy}
                  options={CWD_POLICY_OPTIONS}
                  disabled={disabled}
                  onChange={(value) => void patch({ terminalCwdPolicy: value })}
                />
              )}
            />
            <PreferenceRow
              title="终端设置"
              description="Shell、字体、主题与交互。"
              control={onOpenTerminalSettings && <button type="button" className="settings-outline fw-tool-settings-link" onClick={onOpenTerminalSettings}>打开终端设置<ChevronRight aria-hidden="true" /></button>}
            />
            <PreferenceRow
              title="浏览器设置"
              description="主页、搜索引擎与链接打开方式。"
              control={onOpenBrowserSettings && <button type="button" className="settings-outline fw-tool-settings-link" onClick={onOpenBrowserSettings}>打开浏览器设置<ChevronRight aria-hidden="true" /></button>}
            />
          </PreferenceGroup>

          <PreferenceGroup title="窗口形态与作用域">
            <PreferenceRow
              title="标签页作用域"
              description="全局统一跨会话共用标签；按会话独立则各自保存。"
              control={(
                <SegmentedControl
                  label="标签页作用域"
                  value={prefs.scopeMode}
                  options={SCOPE_OPTIONS}
                  disabled={disabled}
                  onChange={(value) => void patch(
                    { scopeMode: value },
                    value === 'global' ? '已切换为全局统一模式' : '已切换为按会话独立模式',
                  )}
                />
              )}
            />
            <PreferenceRow
              title="主窗口内默认尺寸"
              description="面板嵌入主窗口时的初始大小。"
              control={(
                <SegmentedControl
                  label="主窗口内默认尺寸"
                  value={prefs.defaultSizePreset}
                  options={SIZE_PRESET_OPTIONS}
                  disabled={disabled}
                  onChange={(value) => void patch({ defaultSizePreset: value })}
                />
              )}
            />
            <PreferenceRow
              title="记住位置与尺寸"
              description="重启后恢复上次的窗口位置与大小。"
              control={(
                <Toggle
                  checked={prefs.rememberPlacement}
                  disabled={disabled}
                  label="记住位置与尺寸"
                  onChange={(checked) => void patch({ rememberPlacement: checked })}
                />
              )}
            />
            <PreferenceRow
              title="独立窗口置顶"
              description="保持独立窗口始终位于最前。"
              control={(
                <Toggle
                  checked={prefs.alwaysOnTop}
                  disabled={disabled}
                  label="独立窗口置顶"
                  onChange={(checked) => void patch({ alwaysOnTop: checked }, checked ? '已开启独立窗口置顶' : '已关闭独立窗口置顶')}
                />
              )}
            />
          </PreferenceGroup>

          {/* 4. 运行与退出保护 */}
          <PreferenceGroup title="运行与退出保护">
            <PreferenceRow
              title="弹窗打开时自动收起"
              description="主窗口弹出对话框时自动收起内嵌面板。"
              control={(
                <Toggle
                  checked={prefs.autoHideOnDialog}
                  disabled={disabled}
                  label="弹窗打开时自动收起"
                  onChange={(checked) => void patch({ autoHideOnDialog: checked })}
                />
              )}
            />
            <PreferenceRow
              title="退出时存在运行中终端"
              description="退出应用时有未结束终端或隧道的处理方式。"
              control={(
                <SegmentedControl
                  label="退出时存在运行中终端"
                  value={prefs.quitPolicy}
                  options={QUIT_POLICY_OPTIONS}
                  disabled={disabled}
                  onChange={(value) => void patch({ quitPolicy: value })}
                />
              )}
            />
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

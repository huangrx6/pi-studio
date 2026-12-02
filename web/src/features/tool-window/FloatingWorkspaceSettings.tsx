import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FolderOpen, Keyboard, PanelsTopLeft, RotateCcw } from 'lucide-react';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import { PreferenceGroup, PreferenceRow } from '../../shared/settings/PreferenceGroup';
import { SegmentedControl } from '../../shared/settings/SegmentedControl';
import { publishFloatingWorkspacePrefs } from '../../shell/layout/ToolPanelLauncher';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { LoadingState } from '../../shared/ui/LoadingState';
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
  { value: 'terminal', label: '新建终端' },
  { value: 'browser', label: '打开浏览器' },
];

const SCOPE_OPTIONS: ReadonlyArray<{ value: FloatingWorkspaceScopeMode; label: string }> = [
  { value: 'per-session', label: '按会话独立' },
  { value: 'global', label: '全局共享' },
];

const SIZE_PRESET_OPTIONS: ReadonlyArray<{ value: FloatingWorkspaceSizePreset; label: string }> = [
  { value: 'compact', label: '紧凑' },
  { value: 'standard', label: '标准' },
  { value: 'large', label: '宽屏' },
  { value: 'maximized', label: '默认全屏' },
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
}: {
  onOpenToolPanel?: () => void;
  onOpenShortcuts?: () => void;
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
      cachedFloatingWorkspacePrefs = next;
      setPrefs(next);
      setCwdDraft(next.defaultTerminalCwd || '~');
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
      if (update.defaultTerminalCwd !== undefined) setCwdDraft(optimistic.defaultTerminalCwd || '~');
    }
    try {
      const next = await window.piApi.floatingWorkspaceSetSettings(update);
      if (id !== generation.current) return;
      cachedFloatingWorkspacePrefs = next;
      prefsRef.current = next;
      setPrefs(next);
      publishFloatingWorkspacePrefs(next);
      setCwdDraft(next.defaultTerminalCwd || '~');
      if (message) showToast(message);
    } catch (cause) {
      if (id !== generation.current) return;
      if (current) {
        cachedFloatingWorkspacePrefs = current;
        prefsRef.current = current;
        setPrefs(current);
        publishFloatingWorkspacePrefs(current);
        setCwdDraft(current.defaultTerminalCwd || '~');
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
      if (id === generation.current) showToast('已恢复默认居中位置与尺寸');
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
        title="浮动工作区"
        iconPosition="end"
        iconName="tools"
        meta="全局或按会话的终端、浏览器与插件浮窗入口、目录、窗口形态与退出保护。"
      />

      {!prefs && busy && (
        <div className="settings-loading-card">
          <LoadingState variant="section">正在读取浮动工作区设置…</LoadingState>
        </div>
      )}
      {!prefs && !busy && (
        <div className="settings-load-error">
          <p role="alert">无法读取浮动工作区设置，请重试。</p>
          <button type="button" className="settings-outline" onClick={() => void load()}>重新加载</button>
        </div>
      )}

      {prefs && (
        <div className={`settings-preference-groups${groupsReveal ? ' settings-async-ready' : ''}`}>
          {/* 顶部快捷状态栏 */}
          <div className="settings-preference-card fw-command-bar" role="region" aria-label="快捷操作">
            <div className="fw-command-lead">
              <span className={`fw-live-dot${prefs.enabled ? ' is-on' : ''}`} aria-hidden="true" />
              <strong>浮动工作区</strong>
              <span>
                {prefs.enabled
                  ? `${launcherSummary(prefs.launcherPosition)} / ${prefs.scopeMode === 'global' ? '全局共享' : '按会话独立'}`
                  : '已停用'}
              </span>
            </div>
            <div className="fw-command-actions">
              <button
                type="button"
                className="fw-ghost-btn"
                disabled={disabled}
                onClick={() => void resetPlacement()}
              >
                <RotateCcw aria-hidden="true" />
                恢复居中
              </button>
              {onOpenToolPanel && (
                <button
                  type="button"
                  className="settings-save"
                  disabled={disabled || !prefs.enabled}
                  title={prefs.enabled ? '立即打开浮动工作区面板' : '请先启用浮动工作区'}
                  onClick={onOpenToolPanel}
                >
                  <PanelsTopLeft aria-hidden="true" />
                  打开面板
                </button>
              )}
            </div>
          </div>

          {/* 1. 显示与入口 */}
          <PreferenceGroup title="显示与入口">
            <PreferenceRow
              title="启用浮动工作区"
              description="显示浮动工作区入口并允许通过按钮或快捷键展开终端、浏览器与插件浮窗"
              control={(
                <Toggle
                  checked={prefs.enabled}
                  disabled={disabled}
                  label="启用浮动工作区"
                  onChange={(checked) => void patch({ enabled: checked }, checked ? '已启用浮动工作区' : '已停用浮动工作区')}
                />
              )}
            />
            <PreferenceRow
              title="切换按钮位置"
              description="无论切换按钮显示在何处，键盘快捷键始终有效"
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
              description="通过键盘随时切换浮动工作区或直接新建终端标签"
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

          {/* 2. 目录与默认打开 */}
          <PreferenceGroup title="目录与默认打开">
            <PreferenceRow
              title="默认终端目录"
              description="新浮动终端标签页的默认起始路径，支持 ~ 表示用户主目录"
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
                  <button type="submit" className="settings-outline" disabled={disabled || !cwdDirty}>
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
              description="在项目对话内打开浮动终端时，优先进入当前项目目录，或始终使用上述默认目录"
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
              title="空面板默认打开"
              description="当浮动工作区尚无已打开的标签页时，呼出面板自动进入的视图"
              control={(
                <SegmentedControl
                  label="空面板默认打开"
                  value={prefs.emptyPanelAction}
                  options={EMPTY_ACTION_OPTIONS}
                  disabled={disabled}
                  onChange={(value) => void patch({ emptyPanelAction: value })}
                />
              )}
            />
          </PreferenceGroup>

          {/* 3. 窗口形态与作用域 */}
          <PreferenceGroup title="窗口形态与作用域">
            <PreferenceRow
              title="标签页作用域"
              description="按会话独立为每个对话保存各自的终端与浏览器标签；全局共享则跨对话共用一套浮动标签"
              control={(
                <SegmentedControl
                  label="标签页作用域"
                  value={prefs.scopeMode}
                  options={SCOPE_OPTIONS}
                  disabled={disabled}
                  onChange={(value) => void patch(
                    { scopeMode: value },
                    value === 'global' ? '已切换为全局共享模式' : '已切换为按会话独立模式',
                  )}
                />
              )}
            />
            <PreferenceRow
              title="默认窗口尺寸"
              description="未手动拖拽调整大小时，浮动工作区打开的默认窗口比例"
              control={(
                <SegmentedControl
                  label="默认窗口尺寸"
                  value={prefs.defaultSizePreset}
                  options={SIZE_PRESET_OPTIONS}
                  disabled={disabled}
                  onChange={(value) => void patch({ defaultSizePreset: value })}
                />
              )}
            />
            <PreferenceRow
              title="记住位置与自定义尺寸"
              description="跨会话及应用重启后自动恢复上次拖拽停靠的位置与自定义宽高"
              control={(
                <Toggle
                  checked={prefs.rememberPlacement}
                  disabled={disabled}
                  label="记住位置与自定义尺寸"
                  onChange={(checked) => void patch({ rememberPlacement: checked })}
                />
              )}
            />
          </PreferenceGroup>

          {/* 4. 运行与退出保护 */}
          <PreferenceGroup title="运行与退出保护">
            <PreferenceRow
              title="弹窗打开时自动收起"
              description="当应用内弹出确认框或设置对话框时自动隐藏浮窗，避免遮挡交互"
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
              description="退出应用时若仍有运行中的本地终端或 SSH 端口转发隧道时的默认处理方式"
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

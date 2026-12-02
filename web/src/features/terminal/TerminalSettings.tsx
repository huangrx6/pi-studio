import { useCallback, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import {
  FileUp,
  Layers,
  Plus,
  RefreshCw,
  RotateCcw,
  Terminal as TerminalIcon,
  Trash2,
  X,
} from 'lucide-react';
import { PreferenceGroup, PreferenceRow } from '../../shared/settings/PreferenceGroup';
import { SegmentedControl } from '../../shared/settings/SegmentedControl';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { Select } from '../../shared/ui/Select';
import { Stepper } from '../../shared/ui/Stepper';
import { desktopPlatform } from '../../shared/lib/desktop-platform';
import { errorText } from '../../shared/lib/error-text';
import {
  DEFAULT_TERMINAL_WORD_SEPARATOR,
  resolveTheme,
  type CustomTerminalTheme,
  type Preferences,
  type TerminalBackgroundMode,
  type TerminalBellStyle,
  type TerminalContrastMode,
  type TerminalGpuAcceleration,
  type TerminalMacOptionMode,
  type TerminalPadding,
  type TerminalRightClickBehavior,
  type TerminalThemeMode,
} from '../../shared/lib/preferences';
import {
  STUDIO_TERMINAL_THEME,
  TERMINAL_THEMES,
  colorTone,
  customThemeCssVariables,
  isBuiltinTerminalTheme,
  isTerminalTheme,
  normalizeHexColor,
  terminalThemeTone,
} from './terminal-themes';
import { parseImportedTerminalTheme } from './terminal-theme-import';
import './styles/terminal-settings.css';

const CUSTOM_FONT_SENTINEL = '__custom__';
const CUSTOM_SHELL_SENTINEL = '__custom__';
const SCROLLBACK_PRESETS = [5_000, 10_000, 25_000, 50_000] as const;

const PRESET_TERMINAL_FONTS = [
  ...(desktopPlatform() === 'win32' ? ['Cascadia Mono', 'Consolas'] : []),
  'SF Mono',
  'Menlo',
  'JetBrains Mono',
  'Fira Code',
  'Berkeley Mono',
  'IBM Plex Mono',
];

const TERMINAL_FONT_OPTIONS = [
  { value: '', label: '系统等宽' },
  ...PRESET_TERMINAL_FONTS.map((value) => ({
    value,
    label: value,
    labelStyle: { fontFamily: `"${value}", var(--mono)` },
  })),
  { value: CUSTOM_FONT_SENTINEL, label: '自定义字体…' },
];

const TERMINAL_THEME_MODE_OPTIONS: readonly { value: TerminalThemeMode; label: string }[] = [
  { value: 'follow', label: '跟随应用' },
  { value: 'dark', label: '始终深色' },
  { value: 'light', label: '始终浅色' },
];

const TERMINAL_BACKGROUND_OPTIONS: readonly { value: TerminalBackgroundMode; label: string }[] = [
  { value: 'theme', label: '跟随主题' },
  { value: 'system', label: '跟随界面' },
  { value: 'custom', label: '自定义' },
];

const TERMINAL_PADDING_OPTIONS: readonly { value: TerminalPadding; label: string }[] = [
  { value: 'compact', label: '紧凑' },
  { value: 'comfortable', label: '舒适' },
];

const TERMINAL_GPU_OPTIONS: readonly { value: TerminalGpuAcceleration; label: string }[] = [
  { value: 'auto', label: '自动' },
  { value: 'on', label: '开' },
  { value: 'off', label: '关' },
];

const TERMINAL_CONTRAST_OPTIONS: readonly { value: TerminalContrastMode; label: string }[] = [
  { value: 'auto', label: '自动' },
  { value: 'off', label: '关闭' },
  { value: 'custom', label: '自定义' },
];

const TERMINAL_RIGHT_CLICK_OPTIONS: readonly { value: TerminalRightClickBehavior; label: string }[] = [
  { value: 'menu', label: '弹出菜单' },
  { value: 'copy-paste', label: '复制或粘贴' },
  { value: 'paste', label: '直接粘贴' },
];

const TERMINAL_BELL_OPTIONS: readonly { value: TerminalBellStyle; label: string }[] = [
  { value: 'none', label: '静音' },
  { value: 'visual', label: '视觉闪烁' },
  { value: 'sound', label: '提示音' },
];

const TERMINAL_MAC_OPTION_MODES: readonly { value: TerminalMacOptionMode; label: string }[] = [
  { value: 'auto', label: '自动' },
  { value: 'both', label: '两个键' },
  { value: 'left', label: '左键' },
  { value: 'right', label: '右键' },
  { value: 'off', label: '关' },
];

type DetectedShell = {
  path: string;
  name: string;
  label: string;
  isDefault: boolean;
  integrationSupported: boolean;
};

type ManagedTerminalSession = {
  id: string;
  title: string;
  shell: string;
  cwd: string;
  status: 'running' | 'exited';
  createdAt: number;
  exitedAt?: number;
  exitCode?: number;
  pid?: number;
  remote?: boolean;
};

function SettingRow({
  label,
  description,
  children,
  wideControl = false,
}: {
  label: string;
  description?: ReactNode;
  children: ReactNode;
  wideControl?: boolean;
}) {
  return (
    <PreferenceRow
      title={label}
      description={description}
      control={children}
      className={`terminal-setting-row${wideControl ? ' is-wide-control' : ''}`}
      copyClassName="terminal-setting-label"
      descriptionClassName="terminal-setting-description"
      controlClassName="terminal-setting-control"
    />
  );
}

function SegmentedOptions<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return <SegmentedControl label={label} value={value} options={options} onChange={onChange} />;
}

function SwitchControl({
  checked,
  label,
  onToggle,
}: {
  checked: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      className={`switch ${checked ? 'is-on' : ''}`}
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={onToggle}
    >
      <span />
    </button>
  );
}

function shellBaseName(shellPath: string): string {
  const trimmed = shellPath.trim();
  if (!trimmed) return '';
  const parts = trimmed.split(/[\\/]/);
  return (parts[parts.length - 1] || '').replace(/\.exe$/i, '').toLowerCase();
}

function formatDuration(createdAt: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - createdAt) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `${min}m`;
  const hrs = Math.floor(min / 60);
  return `${hrs}h ${min % 60}m`;
}

function buildThemeOptions(
  toneFilter: 'dark' | 'light',
  customThemes: Record<string, CustomTerminalTheme>,
) {
  const customs = Object.values(customThemes || {});
  const sortedCustoms = [
    ...customs.filter((item) => item.tone === toneFilter),
    ...customs.filter((item) => item.tone !== toneFilter),
  ];
  const sortedBuiltins = [
    ...TERMINAL_THEMES.filter((item) => item.tone === toneFilter),
    ...TERMINAL_THEMES.filter((item) => item.tone !== toneFilter),
  ];
  return [
    {
      value: STUDIO_TERMINAL_THEME,
      label: '跟随界面',
      description: '随应用明暗与强调色变化',
      icon: <span className="terminal-settings-swatch is-studio" aria-hidden="true" />,
    },
    ...sortedCustoms.map((theme) => ({
      value: theme.id,
      label: theme.label,
      description: `已导入 · ${theme.tone === 'dark' ? '深色' : '浅色'}`,
      icon: (
        <span
          className="terminal-settings-swatch"
          style={customThemeCssVariables(theme) as CSSProperties}
          aria-hidden="true"
        />
      ),
    })),
    ...sortedBuiltins.map((theme) => ({
      value: theme.id,
      label: theme.label,
      description: theme.tone === 'dark' ? '深色' : '浅色',
      icon: <span className="terminal-settings-swatch" data-terminal-theme={theme.id} aria-hidden="true" />,
    })),
  ];
}

export function TerminalSettings({
  preferences,
  onChange,
}: {
  preferences: Preferences;
  onChange: <K extends keyof Preferences>(key: K, value: Preferences[K]) => void;
}) {
  const showToast = useSettingsToast();
  const platform = desktopPlatform();
  const windows = platform === 'win32';
  const mac = platform === 'darwin';
  const resolvedAppTone = resolveTheme(preferences.theme);

  const [previewTone, setPreviewTone] = useState<'dark' | 'light'>(() => (
    preferences.terminalThemeMode === 'dark'
      ? 'dark'
      : preferences.terminalThemeMode === 'light'
        ? 'light'
        : resolvedAppTone
  ));

  const customThemes = preferences.terminalCustomThemes || {};
  const customThemeList = useMemo(() => Object.values(customThemes), [customThemes]);
  const darkThemeOptions = useMemo(() => buildThemeOptions('dark', customThemes), [customThemes]);
  const lightThemeOptions = useMemo(() => buildThemeOptions('light', customThemes), [customThemes]);

  const activeThemeId = previewTone === 'dark'
    ? (preferences.terminalDarkTheme || preferences.terminalTheme || STUDIO_TERMINAL_THEME)
    : (preferences.terminalLightTheme || STUDIO_TERMINAL_THEME);
  const activeThemeOptions = previewTone === 'dark' ? darkThemeOptions : lightThemeOptions;
  const activeThemeLabel = activeThemeOptions.find((option) => option.value === activeThemeId)?.label ?? '跟随界面';

  const terminalBackgroundMode = preferences.terminalBackgroundMode;
  const normalizedCustomTerminalBg = normalizeHexColor(preferences.terminalCustomBackground);
  const [customBgInput, setCustomBgInput] = useState(normalizedCustomTerminalBg);

  const isPresetFont = !preferences.terminalFontFamily || PRESET_TERMINAL_FONTS.includes(preferences.terminalFontFamily);
  const [customFontMode, setCustomFontMode] = useState(!isPresetFont);
  const [customFontDraft, setCustomFontDraft] = useState(preferences.terminalFontFamily);

  const [shellCatalog, setShellCatalog] = useState<{ defaultShell: string; shells: DetectedShell[] }>({
    defaultShell: '',
    shells: [],
  });
  const [customShellMode, setCustomShellMode] = useState(false);
  const [customShellDraft, setCustomShellDraft] = useState(preferences.terminalShellPath);

  const [sessions, setSessions] = useState<ManagedTerminalSession[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [systemPtyLimit, setSystemPtyLimit] = useState<number | null>(null);
  const [maxSessionsDraft, setMaxSessionsDraft] = useState(String(preferences.terminalMaxSessions ?? 16));

  const scrollback = Number.isFinite(preferences.terminalScrollback) ? preferences.terminalScrollback : 10_000;
  const isPresetScrollback = (SCROLLBACK_PRESETS as readonly number[]).includes(scrollback);
  const [customScrollbackMode, setCustomScrollbackMode] = useState(!isPresetScrollback);
  const [scrollbackDraft, setScrollbackDraft] = useState(String(scrollback));
  const [wordSepDraft, setWordSepDraft] = useState(preferences.terminalWordSeparator || DEFAULT_TERMINAL_WORD_SEPARATOR);

  const [newEnvKey, setNewEnvKey] = useState('');
  const [newEnvValue, setNewEnvValue] = useState('');
  const [envError, setEnvError] = useState('');
  const [importingTheme, setImportingTheme] = useState(false);

  useEffect(() => {
    setCustomBgInput(normalizedCustomTerminalBg);
  }, [normalizedCustomTerminalBg]);

  useEffect(() => {
    setCustomFontDraft(preferences.terminalFontFamily);
    if (preferences.terminalFontFamily && !PRESET_TERMINAL_FONTS.includes(preferences.terminalFontFamily)) {
      setCustomFontMode(true);
    }
  }, [preferences.terminalFontFamily]);

  useEffect(() => {
    setCustomShellDraft(preferences.terminalShellPath);
  }, [preferences.terminalShellPath]);

  useEffect(() => {
    setScrollbackDraft(String(scrollback));
  }, [scrollback]);

  useEffect(() => {
    setWordSepDraft(preferences.terminalWordSeparator || DEFAULT_TERMINAL_WORD_SEPARATOR);
  }, [preferences.terminalWordSeparator]);

  useEffect(() => {
    setMaxSessionsDraft(String(preferences.terminalMaxSessions ?? 16));
  }, [preferences.terminalMaxSessions]);

  const refreshSessions = useCallback(async () => {
    const loader = window.piApi?.terminalSessionsList;
    if (typeof loader !== 'function') return;
    setSessionsLoading(true);
    try {
      const res = await loader();
      if (res) {
        setSessions(Array.isArray(res.sessions) ? res.sessions : []);
        if (typeof res.systemPtyLimit === 'number') setSystemPtyLimit(res.systemPtyLimit);
        if (typeof res.maxSessions === 'number') setMaxSessionsDraft(String(res.maxSessions));
      }
    } catch {
      // Ignore transient query errors.
    } finally {
      setSessionsLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshSessions();
  }, [refreshSessions]);

  useEffect(() => {
    let active = true;
    const loader = window.piApi?.terminalShells;
    if (typeof loader !== 'function') return () => { active = false; };
    void loader()
      .then((result) => {
        if (!active || !result) return;
        setShellCatalog({
          defaultShell: result.defaultShell || '',
          shells: Array.isArray(result.shells) ? result.shells : [],
        });
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  const knownShellPaths = useMemo(
    () => new Set(shellCatalog.shells.map((item) => item.path)),
    [shellCatalog.shells],
  );

  useEffect(() => {
    if (preferences.terminalShellPath && shellCatalog.shells.length > 0 && !knownShellPaths.has(preferences.terminalShellPath)) {
      setCustomShellMode(true);
    }
  }, [knownShellPaths, preferences.terminalShellPath, shellCatalog.shells.length]);

  const shellSelectOptions = useMemo(() => {
    const defaultLabel = shellCatalog.defaultShell
      ? `系统 Shell (${shellCatalog.defaultShell})`
      : '跟随系统默认';
    return [
      {
        value: '',
        label: defaultLabel,
        description: shellCatalog.defaultShell || undefined,
      },
      ...shellCatalog.shells.map((item) => ({
        value: item.path,
        label: item.label,
        description: item.path,
      })),
      { value: CUSTOM_SHELL_SENTINEL, label: '自定义路径…' },
    ];
  }, [shellCatalog]);

  const effectiveShellPath = preferences.terminalShellPath || shellCatalog.defaultShell;
  const effectiveShellBase = shellBaseName(effectiveShellPath);
  const integrationSupportedForSelected = !windows
    && (!effectiveShellBase || ['zsh', 'bash', 'fish'].includes(effectiveShellBase));

  const selectedIsBuiltin = isBuiltinTerminalTheme(activeThemeId);
  const selectedCustomObj = !selectedIsBuiltin && isTerminalTheme(activeThemeId, customThemes)
    ? customThemes[activeThemeId]
    : undefined;
  const selectedThemeTone = terminalThemeTone(activeThemeId, customThemes);
  const surfaceHex = normalizeHexColor(getComputedStyle(document.documentElement).getPropertyValue('--surface').trim());

  const terminalPreviewStyle: CSSProperties | undefined = (() => {
    const vars: Record<string, string> = {};
    if (selectedCustomObj) {
      Object.assign(vars, customThemeCssVariables(selectedCustomObj));
    }
    if (terminalBackgroundMode === 'system') {
      vars['--terminal-bg'] = 'var(--surface)';
      if (selectedThemeTone && selectedThemeTone !== resolvedAppTone) {
        vars['--terminal-fg'] = 'var(--text)';
      }
    } else if (terminalBackgroundMode === 'custom' && normalizedCustomTerminalBg) {
      const customTone = colorTone(normalizedCustomTerminalBg);
      const sourceTone = selectedThemeTone ?? previewTone;
      vars['--terminal-bg'] = normalizedCustomTerminalBg;
      if (customTone && sourceTone !== customTone) {
        vars['--terminal-fg'] = customTone === 'dark' ? 'var(--terminal-ansi-bright-white)' : 'var(--terminal-ansi-black)';
      }
    }
    return Object.keys(vars).length > 0 ? (vars as CSSProperties) : undefined;
  })();

  const terminalBackgroundHint = terminalBackgroundMode === 'system'
    ? ' · 背景跟随界面'
    : terminalBackgroundMode === 'custom'
      ? ` · ${normalizedCustomTerminalBg || '自定义背景'}`
      : '';

  const terminalEnvVars = preferences.terminalEnvVars && typeof preferences.terminalEnvVars === 'object' ? preferences.terminalEnvVars : {};
  const envEntries = Object.entries(terminalEnvVars);

  function applyThemeSelection(nextId: string) {
    if (previewTone === 'dark') {
      onChange('terminalDarkTheme', nextId);
      onChange('terminalTheme', nextId);
    } else {
      onChange('terminalLightTheme', nextId);
    }
  }

  function registerImportedThemes(themes: CustomTerminalTheme[]) {
    if (themes.length === 0) return;
    const merged = { ...customThemes };
    for (const item of themes) merged[item.id] = item;
    onChange('terminalCustomThemes', merged);
    const first = themes[0];
    if (first.tone === 'dark') {
      onChange('terminalDarkTheme', first.id);
      onChange('terminalTheme', first.id);
      setPreviewTone('dark');
    } else {
      onChange('terminalLightTheme', first.id);
      setPreviewTone('light');
    }
  }

  async function importThemeFromFile() {
    const picker = window.piApi?.terminalImportThemeFile;
    if (typeof picker !== 'function') return;
    setImportingTheme(true);
    try {
      const res = await picker();
      if (!res || res.cancelled || !res.content) return;
      const parsed = parseImportedTerminalTheme(res.content, res.filename);
      registerImportedThemes([parsed]);
      showToast(`已导入主题「${parsed.label}」`);
    } catch (cause) {
      showToast(errorText(cause), 'error');
    } finally {
      setImportingTheme(false);
    }
  }

  async function importThemesFromWarp() {
    const scanner = window.piApi?.terminalScanWarpThemes;
    if (typeof scanner !== 'function') return;
    setImportingTheme(true);
    try {
      const res = await scanner();
      const rawList = Array.isArray(res?.themes) ? res.themes : [];
      if (rawList.length === 0) {
        showToast('未在 ~/.warp/themes 目录发现 Warp 主题，可使用「从 YAML 导入」手动选择文件');
        return;
      }
      const parsed: CustomTerminalTheme[] = [];
      for (const file of rawList) {
        try {
          parsed.push(parseImportedTerminalTheme(file.content, file.filename));
        } catch {
          // Skip malformed Warp theme files.
        }
      }
      if (parsed.length === 0) {
        showToast('未解析到有效的 Warp 主题文件', 'error');
        return;
      }
      registerImportedThemes(parsed);
      showToast(`已从 Warp 导入 ${parsed.length} 套主题`);
    } catch (cause) {
      showToast(errorText(cause), 'error');
    } finally {
      setImportingTheme(false);
    }
  }

  function removeCustomTheme(id: string) {
    const next = { ...customThemes };
    delete next[id];
    onChange('terminalCustomThemes', next);
    if (preferences.terminalDarkTheme === id) {
      onChange('terminalDarkTheme', STUDIO_TERMINAL_THEME);
      onChange('terminalTheme', STUDIO_TERMINAL_THEME);
    }
    if (preferences.terminalLightTheme === id) {
      onChange('terminalLightTheme', STUDIO_TERMINAL_THEME);
    }
    showToast('已删除自定义主题');
  }

  async function killSession(id: string) {
    const killer = window.piApi?.terminalSessionKill;
    if (typeof killer !== 'function') return;
    try {
      await killer(id);
      await refreshSessions();
      showToast('已终止终端会话');
    } catch (cause) {
      showToast(errorText(cause), 'error');
    }
  }

  async function killAllSessions() {
    const killer = window.piApi?.terminalSessionsKillAll;
    if (typeof killer !== 'function') return;
    try {
      const res = await killer();
      await refreshSessions();
      showToast(`已终止 ${res?.killed ?? 0} 个终端会话`);
    } catch (cause) {
      showToast(errorText(cause), 'error');
    }
  }

  async function commitMaxSessions(raw: string) {
    const num = Math.round(Number(raw));
    const clamped = Number.isFinite(num) ? Math.min(64, Math.max(4, num)) : 16;
    setMaxSessionsDraft(String(clamped));
    onChange('terminalMaxSessions', clamped);
    try {
      await window.piApi?.terminalSetMaxSessions?.(clamped);
    } catch {
      // Renderer preference already saved.
    }
  }

  function commitCustomScrollback(raw: string) {
    const num = Math.round(Number(raw));
    const clamped = Number.isFinite(num) ? Math.min(100_000, Math.max(1_000, num)) : 10_000;
    setScrollbackDraft(String(clamped));
    onChange('terminalScrollback', clamped);
  }

  function commitEnvVar() {
    const key = newEnvKey.trim();
    if (!key) return;
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key)) {
      setEnvError('变量名只能包含字母、数字和下划线，且不能以数字开头。');
      return;
    }
    if (['PI_STUDIO_TERMINAL', 'ZDOTDIR', 'PI_STUDIO_SHELL_INTEGRATION', 'PI_STUDIO_USER_ZDOTDIR'].includes(key)) {
      setEnvError(`${key} 由 Pi Studio 内部保留，不能覆盖。`);
      return;
    }
    setEnvError('');
    onChange('terminalEnvVars', { ...preferences.terminalEnvVars, [key]: newEnvValue });
    setNewEnvKey('');
    setNewEnvValue('');
  }

  function removeEnvVar(key: string) {
    const next = { ...preferences.terminalEnvVars };
    delete next[key];
    onChange('terminalEnvVars', next);
  }

  const scrollSensitivity = preferences.terminalScrollSensitivity ?? 1;
  const fastScrollSensitivity = preferences.terminalFastScrollSensitivity ?? 5;
  const smoothScrollDuration = preferences.terminalSmoothScrollDuration ?? 0;

  return (
    <div className="settings-preference-page terminal-settings-page">
      <SettingsPageHeader
        title="终端"
        iconName="terminal"
        iconPosition="end"
        meta="Shell、主题配色、GPU 渲染、交互手感、会话管理与高级行为。"
      />

      <div className="settings-preference-groups terminal-settings">
        {/* 1. 终端主题与实时预览 */}
        <PreferenceGroup
          title="终端主题"
          description="为深色与浅色外观分别配置终端配色，支持从 Warp、Ghostty 或 JSON 导入"
          actions={(
            <div className="terminal-theme-import-actions">
              <button
                type="button"
                className="settings-outline terminal-import-btn"
                disabled={importingTheme}
                onClick={() => void importThemesFromWarp()}
              >
                <Layers aria-hidden="true" />
                从 Warp 导入
              </button>
              <button
                type="button"
                className="settings-outline terminal-import-btn"
                disabled={importingTheme}
                onClick={() => void importThemeFromFile()}
              >
                <FileUp aria-hidden="true" />
                从 YAML 导入
              </button>
            </div>
          )}
        >
          <div className="terminal-dual-mode-bar" role="tablist" aria-label="编辑深色或浅色终端主题">
            <button
              type="button"
              role="tab"
              aria-selected={previewTone === 'dark'}
              onClick={() => setPreviewTone('dark')}
            >
              深色
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={previewTone === 'light'}
              onClick={() => setPreviewTone('light')}
            >
              浅色
            </button>
          </div>

          <SettingRow
            label={previewTone === 'dark' ? '深色主题' : '浅色主题'}
            description={previewTone === 'dark' ? '选择深色模式下使用的终端主题' : '选择浅色模式下使用的终端主题'}
          >
            <div className="terminal-theme-select-wrap">
              <Select
                label={previewTone === 'dark' ? '深色终端主题' : '浅色终端主题'}
                value={activeThemeId}
                options={activeThemeOptions}
                onChange={applyThemeSelection}
              />
            </div>
          </SettingRow>

          <SettingRow
            label="主题切换策略"
            description="控制终端自动随应用明暗切换深/浅主题，或始终锁定单一外观"
          >
            <SegmentedOptions
              label="终端主题切换策略"
              value={preferences.terminalThemeMode || 'follow'}
              onChange={(value) => {
                onChange('terminalThemeMode', value);
                if (value === 'dark' || value === 'light') setPreviewTone(value);
              }}
              options={TERMINAL_THEME_MODE_OPTIONS}
            />
          </SettingRow>

          {customThemeList.length > 0 && (
            <div className="terminal-imported-themes">
              <span className="terminal-imported-label">已导入主题（{customThemeList.length}）</span>
              <div className="terminal-imported-chips">
                {customThemeList.map((item) => (
                  <span key={item.id} className="terminal-imported-chip">
                    <span
                      className="terminal-settings-swatch"
                      style={customThemeCssVariables(item) as CSSProperties}
                      aria-hidden="true"
                    />
                    <span>{item.label}</span>
                    <button
                      type="button"
                      className="terminal-imported-remove"
                      aria-label={`删除主题 ${item.label}`}
                      onClick={() => removeCustomTheme(item.id)}
                    >
                      <X aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            </div>
          )}

          <figure
            className="terminal-settings-preview"
            data-theme={!selectedIsBuiltin && !selectedCustomObj ? previewTone : undefined}
            data-terminal-theme={selectedIsBuiltin ? activeThemeId : undefined}
            data-preview-tone={previewTone}
            data-padding={preferences.terminalPadding}
            data-ligatures={preferences.terminalFontLigatures === false ? 'off' : 'on'}
            style={terminalPreviewStyle}
          >
            <figcaption className="terminal-settings-chrome">
              <span className="terminal-settings-dots" aria-hidden="true"><i /><i /><i /></span>
              <span className="terminal-settings-caption">
                {previewTone === 'dark' ? '深色模式预览' : '浅色模式预览'}
              </span>
              <span className="terminal-settings-ansi-dots" aria-hidden="true">
                <i className="ansi-red" />
                <i className="ansi-yellow" />
                <i className="ansi-green" />
                <i className="ansi-cyan" />
                <i className="ansi-blue" />
                <i className="ansi-magenta" />
              </span>
              <span className="terminal-settings-meta">
                {activeThemeLabel}{terminalBackgroundHint} · {preferences.terminalFontSize}px
              </span>
            </figcaption>
            <samp style={{
              fontFamily: preferences.terminalFontFamily ? `"${preferences.terminalFontFamily.replaceAll('"', '')}", var(--mono)` : 'var(--mono)',
              fontSize: preferences.terminalFontSize,
              lineHeight: preferences.terminalLineHeight,
              letterSpacing: preferences.terminalLetterSpacing ? `${preferences.terminalLetterSpacing}px` : undefined,
            }}>
              <span><span className="t-blue">~/pi-studio</span> <span className="t-magenta">main</span> <span className="t-yellow">*</span> $ npm test</span>
              <span><span className="t-badge-pass">PASS</span> src/preview.test.ts</span>
              <span><span className="t-green">✓</span> renders sample output <span className="t-dim">(3ms)</span></span>
              <span><span className="t-red">✗</span> ligatures: <span className="t-cyan">=&gt; != &gt;= &lt;= ===</span></span>
              <span className="t-spacer" aria-hidden="true" />
              <span><span className="t-yellow">def</span> <span className="t-blue">total</span>(xs: list[<span className="t-cyan">int</span>]) -&gt; <span className="t-cyan">int</span>:</span>
              <span>{'    '}<span className="t-green">"""Sum the values."""</span></span>
              <span>{'    '}<span className="t-yellow">return</span> <span className="t-cyan">sum</span>(x <span className="t-yellow">for</span> x <span className="t-yellow">in</span> xs)</span>
              <span className="t-spacer" aria-hidden="true" />
              <span><span className="t-blue">~/pi-studio</span> <span className="t-magenta">main</span> <span className="t-yellow">*</span> $ git diff</span>
              <span><span className="t-cyan">@@ -1,2 +1,3 @@</span></span>
              <span><span className="t-red">-const size = 13</span></span>
              <span><span className="t-green">+const size = 14</span></span>
              <span className="t-spacer" aria-hidden="true" />
              <span>
                <span className="t-blue">~/pi-studio</span> <span className="t-magenta">main</span> <span className="t-yellow">*</span> ${' '}
                <i
                  className={`terminal-settings-cursor ${preferences.terminalCursorBlink ? 'is-blinking' : ''}`}
                  aria-hidden="true"
                  data-shape={preferences.terminalCursorStyle}
                />
              </span>
            </samp>
          </figure>

          <div className="terminal-settings-grid">
            <label className="terminal-settings-field">
              <span>字体</span>
              <Select
                label="终端字体"
                value={customFontMode ? CUSTOM_FONT_SENTINEL : preferences.terminalFontFamily}
                onChange={(value) => {
                  if (value === CUSTOM_FONT_SENTINEL) {
                    setCustomFontMode(true);
                  } else {
                    setCustomFontMode(false);
                    onChange('terminalFontFamily', value);
                  }
                }}
                options={TERMINAL_FONT_OPTIONS}
              />
            </label>
            <div className="terminal-settings-field">
              <span>字号</span>
              <Stepper label="终端字号" value={preferences.terminalFontSize} min={11} max={20} unit=" px" onChange={(value) => onChange('terminalFontSize', value)} />
            </div>
            {customFontMode && (
              <div className="terminal-settings-field terminal-settings-field-wide">
                <span>自定义字体名称</span>
                <input
                  type="text"
                  className="terminal-settings-text-input"
                  aria-label="自定义终端字体名称"
                  placeholder="例如：Maple Mono NF CN、MesloLGS NF"
                  value={customFontDraft}
                  onChange={(event) => setCustomFontDraft(event.target.value)}
                  onBlur={() => onChange('terminalFontFamily', customFontDraft.trim().slice(0, 120))}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') event.currentTarget.blur();
                  }}
                />
              </div>
            )}
            <div className="terminal-settings-field">
              <span>行高</span>
              <Stepper label="终端行高" value={preferences.terminalLineHeight} min={1} max={1.8} step={0.05} unit="" onChange={(value) => onChange('terminalLineHeight', value)} />
            </div>
            <div className="terminal-settings-field">
              <span>字间距</span>
              <Stepper label="终端字间距" value={preferences.terminalLetterSpacing} min={-1} max={3} step={0.5} unit=" px" onChange={(value) => onChange('terminalLetterSpacing', value)} />
            </div>
            <div className="terminal-settings-field">
              <span>内边距密度</span>
              <SegmentedOptions
                label="终端内边距密度"
                value={preferences.terminalPadding}
                onChange={(value) => onChange('terminalPadding', value)}
                options={TERMINAL_PADDING_OPTIONS}
              />
            </div>
            <div className="terminal-settings-field">
              <span>光标形状</span>
              <SegmentedOptions
                label="终端光标形状"
                value={preferences.terminalCursorStyle}
                onChange={(value) => onChange('terminalCursorStyle', value)}
                options={[
                  { value: 'bar', label: '竖线' },
                  { value: 'block', label: '方块' },
                  { value: 'underline', label: '下划线' },
                ]}
              />
            </div>
          </div>

          <SettingRow
            label="终端背景"
            description="背景可独立跟随界面明暗或自定义纯色，内容文本与高亮仍采用所选主题。"
          >
            <SegmentedOptions
              label="终端背景来源"
              value={terminalBackgroundMode}
              onChange={(value) => onChange('terminalBackgroundMode', value)}
              options={TERMINAL_BACKGROUND_OPTIONS}
            />
          </SettingRow>
          {terminalBackgroundMode === 'custom' && (
            <SettingRow
              label="自定义背景色"
              description="输入或拾取十六进制颜色；若背景与文本主题明暗反差较大，会自动调整前景以保证可读性。"
            >
              <div className="terminal-settings-custom-bg">
                <input
                  type="color"
                  className="terminal-settings-color-picker"
                  aria-label="选择终端自定义背景色"
                  value={normalizedCustomTerminalBg || surfaceHex}
                  onChange={(event) => {
                    const next = normalizeHexColor(event.target.value);
                    if (next) {
                      setCustomBgInput(next);
                      onChange('terminalCustomBackground', next);
                    }
                  }}
                />
                <input
                  type="text"
                  className="terminal-settings-color-hex"
                  aria-label="终端自定义背景色十六进制值"
                  maxLength={7}
                  placeholder="#18181b"
                  value={customBgInput}
                  onChange={(event) => {
                    const nextRaw = event.target.value;
                    setCustomBgInput(nextRaw);
                    const normalized = normalizeHexColor(nextRaw);
                    if (normalized) onChange('terminalCustomBackground', normalized);
                  }}
                  onBlur={() => {
                    const trimmed = customBgInput.trim();
                    if (!trimmed) {
                      if (normalizedCustomTerminalBg) onChange('terminalCustomBackground', '');
                      return;
                    }
                    const normalized = normalizeHexColor(trimmed);
                    if (normalized) {
                      setCustomBgInput(normalized);
                      onChange('terminalCustomBackground', normalized);
                    } else {
                      setCustomBgInput(normalizedCustomTerminalBg);
                    }
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') event.currentTarget.blur();
                  }}
                />
                {normalizedCustomTerminalBg && (
                  <button
                    type="button"
                    className="settings-outline"
                    onClick={() => {
                      setCustomBgInput('');
                      onChange('terminalCustomBackground', '');
                    }}
                  >
                    清除
                  </button>
                )}
              </div>
            </SettingRow>
          )}

          <SettingRow
            label="字体连字（Ligatures）"
            description="使用 JetBrains Mono、Fira Code 等编程字体时，将 =>、!=、=== 等操作符渲染为连字"
          >
            <SwitchControl
              checked={preferences.terminalFontLigatures !== false}
              label="字体连字"
              onToggle={() => onChange('terminalFontLigatures', preferences.terminalFontLigatures === false)}
            />
          </SettingRow>
          <SettingRow
            label="光标闪烁"
            description="关闭后光标保持静止显示，减少高密度日志阅读时的视觉干扰。"
          >
            <SwitchControl
              checked={preferences.terminalCursorBlink}
              label="光标闪烁"
              onToggle={() => onChange('terminalCursorBlink', !preferences.terminalCursorBlink)}
            />
          </SettingRow>
        </PreferenceGroup>

        {/* 2. 渲染 */}
        <PreferenceGroup
          title="渲染"
          description="实时调整终端图形加速与文字可读性对比度"
        >
          <SettingRow
            label="GPU 加速"
            description="自动模式会在可用时使用 WebGL，并在图形上下文丢失或异常时自动回退到 DOM 渲染"
          >
            <SegmentedOptions
              label="GPU 加速"
              value={preferences.terminalGpuAcceleration || 'auto'}
              onChange={(value) => onChange('terminalGpuAcceleration', value)}
              options={TERMINAL_GPU_OPTIONS}
            />
          </SettingRow>
          <SettingRow
            label="色彩对比度"
            description="动态提升低对比度 ANSI 文本的可读性，自动模式仅在背景冲突时补偿"
          >
            <SegmentedOptions
              label="色彩对比度"
              value={preferences.terminalContrastMode || 'auto'}
              onChange={(value) => onChange('terminalContrastMode', value)}
              options={TERMINAL_CONTRAST_OPTIONS}
            />
          </SettingRow>
          {preferences.terminalContrastMode === 'custom' && (
            <SettingRow
              label="最小对比度比例"
              description="WCAG 对比度阈值（1.0 不强制调整，4.5 为 AA 级可读标准，7.0 为 AAA 级）"
            >
              <Stepper
                label="最小对比度比例"
                value={preferences.terminalContrastRatio ?? 4.5}
                min={1}
                max={21}
                step={0.5}
                unit=":1"
                onChange={(value) => onChange('terminalContrastRatio', value)}
              />
            </SettingRow>
          )}
        </PreferenceGroup>

        {/* 3. 终端交互 */}
        <PreferenceGroup
          title="终端交互"
          description="调整滚动速度、焦点、剪贴板与粘贴行为"
        >
          <div className="terminal-scroll-card">
            <div className="terminal-scroll-head">
              <div>
                <h3>滚动速度</h3>
                <p>调整滚轮输入在普通滚动、快速翻页与平滑过渡中的手感</p>
              </div>
              <button
                type="button"
                className="settings-outline terminal-scroll-reset"
                onClick={() => {
                  onChange('terminalScrollSensitivity', 1);
                  onChange('terminalFastScrollSensitivity', 5);
                  onChange('terminalSmoothScrollDuration', 0);
                }}
              >
                <RotateCcw aria-hidden="true" />
                重置
              </button>
            </div>
            <div className="terminal-scroll-grid">
              <label className="terminal-slider-tile">
                <div className="terminal-slider-meta">
                  <strong>普通</strong>
                  <span>{scrollSensitivity.toFixed(2).replace(/\.00$/, '')}x</span>
                </div>
                <p>常规滚轮滚动倍率</p>
                <input
                  type="range"
                  min={0.5}
                  max={5}
                  step={0.25}
                  aria-label="普通滚动速度"
                  value={scrollSensitivity}
                  onChange={(event) => onChange('terminalScrollSensitivity', Number(event.target.value))}
                />
                <div className="terminal-slider-scale" aria-hidden="true">
                  <span>0.5x</span>
                  <span>5x</span>
                </div>
              </label>

              <label className="terminal-slider-tile">
                <div className="terminal-slider-meta">
                  <strong>快速</strong>
                  <span>{fastScrollSensitivity}x</span>
                </div>
                <p>按住修饰键快速滚动倍率</p>
                <input
                  type="range"
                  min={1}
                  max={10}
                  step={1}
                  aria-label="快速滚动速度"
                  value={fastScrollSensitivity}
                  onChange={(event) => onChange('terminalFastScrollSensitivity', Number(event.target.value))}
                />
                <div className="terminal-slider-scale" aria-hidden="true">
                  <span>1x</span>
                  <span>10x</span>
                </div>
              </label>

              <label className="terminal-slider-tile">
                <div className="terminal-slider-meta">
                  <strong>平滑过渡</strong>
                  <span>{smoothScrollDuration}ms</span>
                </div>
                <p>0ms 即时响应，数值越大越柔和</p>
                <input
                  type="range"
                  min={0}
                  max={250}
                  step={25}
                  aria-label="平滑滚动时长"
                  value={smoothScrollDuration}
                  onChange={(event) => onChange('terminalSmoothScrollDuration', Number(event.target.value))}
                />
                <div className="terminal-slider-scale" aria-hidden="true">
                  <span>0ms</span>
                  <span>250ms</span>
                </div>
              </label>
            </div>
          </div>

          <SettingRow
            label="输入时滚动到底部"
            description="敲击键盘时自动跳转到输出底部，仅浏览历史时不打断当前阅读位置"
          >
            <SwitchControl
              checked={preferences.terminalScrollOnUserInput !== false}
              label="输入时滚动到底部"
              onToggle={() => onChange('terminalScrollOnUserInput', preferences.terminalScrollOnUserInput === false)}
            />
          </SettingRow>
          <SettingRow
            label="右键行为"
            description="右键点击终端时的动作；选择直接粘贴或复制粘贴时，按住 Ctrl / Shift 右键仍可打开菜单"
            wideControl
          >
            <SegmentedOptions
              label="终端右键行为"
              value={preferences.terminalRightClickBehavior}
              onChange={(value) => onChange('terminalRightClickBehavior', value)}
              options={TERMINAL_RIGHT_CLICK_OPTIONS}
            />
          </SettingRow>
          <SettingRow
            label="焦点跟随鼠标"
            description="将鼠标悬停在终端区域上方时自动获取输入焦点，无需点击"
          >
            <SwitchControl
              checked={Boolean(preferences.terminalFocusFollowsMouse)}
              label="焦点跟随鼠标"
              onToggle={() => onChange('terminalFocusFollowsMouse', !preferences.terminalFocusFollowsMouse)}
            />
          </SettingRow>
          <SettingRow
            label="选中即复制"
            description="在终端中划选文本后自动写入系统剪贴板，无需再按复制快捷键"
          >
            <SwitchControl
              checked={preferences.terminalCopyOnSelect}
              label="选中即复制"
              onToggle={() => onChange('terminalCopyOnSelect', !preferences.terminalCopyOnSelect)}
            />
          </SettingRow>
          <SettingRow
            label="允许 TUI 剪贴板写入 (OSC 52)"
            description="允许终端应用（tmux、Neovim、fzf、SSH 等）通过 OSC 52 直接复制文本到系统剪贴板"
          >
            <SwitchControl
              checked={preferences.terminalAllowOsc52Clipboard !== false}
              label="允许 TUI 剪贴板写入"
              onToggle={() => onChange('terminalAllowOsc52Clipboard', preferences.terminalAllowOsc52Clipboard === false)}
            />
          </SettingRow>
          <SettingRow
            label="多行与长文本粘贴确认"
            description="粘贴包含换行或超过 400 字符的文本前弹出预览确认，防止误执行多条命令"
          >
            <SwitchControl
              checked={preferences.terminalConfirmMultiLinePaste}
              label="多行与长文本粘贴确认"
              onToggle={() => onChange('terminalConfirmMultiLinePaste', !preferences.terminalConfirmMultiLinePaste)}
            />
          </SettingRow>
          <SettingRow
            label="终端响铃（Bell）"
            description="当命令行触发响铃字符（BEL）时的提示方式"
          >
            <SegmentedOptions
              label="终端响铃方式"
              value={preferences.terminalBellStyle}
              onChange={(value) => onChange('terminalBellStyle', value)}
              options={TERMINAL_BELL_OPTIONS}
            />
          </SettingRow>
        </PreferenceGroup>

        {/* 4. 管理会话 */}
        <PreferenceGroup
          title="管理会话"
          description="查看正在运行或已退出的底层 PTY 会话，可随时清理残留进程"
        >
          <div className="terminal-sessions-box">
            <div className="terminal-sessions-bar">
              <div className="terminal-sessions-title">
                <span>会话 ({sessions.length})</span>
                <button
                  type="button"
                  className="icon-button"
                  aria-label="刷新终端会话列表"
                  title="刷新"
                  disabled={sessionsLoading}
                  onClick={() => void refreshSessions()}
                >
                  <RefreshCw aria-hidden="true" />
                </button>
              </div>
              {sessions.length > 0 && (
                <button
                  type="button"
                  className="settings-outline terminal-sessions-kill-all"
                  onClick={() => void killAllSessions()}
                >
                  全部终止
                </button>
              )}
            </div>
            {sessions.length === 0 ? (
              <div className="terminal-sessions-empty">没有运行中的终端会话</div>
            ) : (
              <ul className="terminal-sessions-list" aria-label="终端会话列表">
                {sessions.map((item) => (
                  <li key={item.id} className="terminal-session-item">
                    <span className={`terminal-session-dot${item.status === 'running' ? ' is-live' : ''}`} aria-hidden="true" />
                    <div className="terminal-session-meta">
                      <div className="terminal-session-headline">
                        <TerminalIcon aria-hidden="true" />
                        <strong>{item.title || shellBaseName(item.shell) || '终端'}</strong>
                        {item.remote ? (
                          <span className="terminal-session-pill">SSH 远程</span>
                        ) : item.pid ? (
                          <span className="terminal-session-pill">PID {item.pid}</span>
                        ) : null}
                        <span className="terminal-session-age">{formatDuration(item.createdAt)}</span>
                      </div>
                      <span className="terminal-session-cwd" title={item.cwd || item.shell}>
                        {item.cwd || item.shell}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="settings-outline terminal-session-kill"
                      onClick={() => void killSession(item.id)}
                    >
                      终止
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </PreferenceGroup>

        {/* 5. Shell 与启动 */}
        <PreferenceGroup
          title="Shell 与启动"
          description="选择新建终端时启动的 Shell、集成钩子与自定义环境变量"
        >
          <div className="terminal-settings-grid">
            <label className="terminal-settings-field">
              <span>默认 Shell</span>
              <Select
                label="默认 Shell"
                value={customShellMode ? CUSTOM_SHELL_SENTINEL : preferences.terminalShellPath}
                options={shellSelectOptions}
                onChange={(value) => {
                  if (value === CUSTOM_SHELL_SENTINEL) {
                    setCustomShellMode(true);
                  } else {
                    setCustomShellMode(false);
                    onChange('terminalShellPath', value);
                  }
                }}
              />
            </label>
            <label className="terminal-settings-field">
              <span>附加启动参数</span>
              <input
                type="text"
                className="terminal-settings-text-input"
                aria-label="Shell 附加启动参数"
                placeholder="可选，空格分隔（如 -i）"
                value={preferences.terminalShellArgs}
                onChange={(event) => onChange('terminalShellArgs', event.target.value.slice(0, 512))}
              />
            </label>
            {customShellMode && (
              <div className="terminal-settings-field terminal-settings-field-wide">
                <span>自定义 Shell 绝对路径</span>
                <input
                  type="text"
                  className="terminal-settings-text-input"
                  aria-label="自定义 Shell 绝对路径"
                  placeholder={windows ? '例如：C:\\Program Files\\PowerShell\\7\\pwsh.exe' : '例如：/opt/homebrew/bin/fish'}
                  value={customShellDraft}
                  onChange={(event) => setCustomShellDraft(event.target.value)}
                  onBlur={() => onChange('terminalShellPath', customShellDraft.trim().slice(0, 512))}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') event.currentTarget.blur();
                  }}
                />
              </div>
            )}
          </div>
          {!windows && (
            <SettingRow
              label="启用 Shell 集成"
              description={
                integrationSupportedForSelected
                  ? '在 Studio 托管目录写入 zsh / bash / fish 钩子，标记命令起点、退出码与工作目录；支持命令间跳转与失败命令 AI 一键排查。'
                  : `当前所选 Shell（${effectiveShellBase}）暂不支持 OSC 133 集成；仅 zsh、bash 与 fish 支持。`
              }
            >
              <SwitchControl
                checked={preferences.terminalShellIntegration}
                label="Shell 集成"
                onToggle={() => onChange('terminalShellIntegration', !preferences.terminalShellIntegration)}
              />
            </SettingRow>
          )}
          <div className="terminal-env-section">
            <div className="terminal-env-header">
              <strong>附加环境变量</strong>
              <span>新建或重连终端时注入，例如 <code>EDITOR</code>、<code>LANG</code> 或 <code>NODE_OPTIONS</code>。</span>
            </div>
            {envEntries.length > 0 && (
              <ul className="terminal-env-list" aria-label="自定义终端环境变量">
                {envEntries.map(([key, value]) => (
                  <li key={key} className="terminal-env-row">
                    <code className="terminal-env-key">{key}</code>
                    <code className="terminal-env-value" title={value}>{value || '（空值）'}</code>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={`删除环境变量 ${key}`}
                      title="删除"
                      onClick={() => removeEnvVar(key)}
                    >
                      <Trash2 aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="terminal-env-add">
              <input
                type="text"
                className="terminal-settings-text-input terminal-env-key-input"
                aria-label="环境变量名"
                placeholder="变量名（如 EDITOR）"
                value={newEnvKey}
                onChange={(event) => {
                  setNewEnvKey(event.target.value);
                  if (envError) setEnvError('');
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    commitEnvVar();
                  }
                }}
              />
              <input
                type="text"
                className="terminal-settings-text-input terminal-env-value-input"
                aria-label="环境变量值"
                placeholder="变量值（如 vim）"
                value={newEnvValue}
                onChange={(event) => setNewEnvValue(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    commitEnvVar();
                  }
                }}
              />
              <button
                type="button"
                className="settings-outline terminal-env-add-btn"
                disabled={!newEnvKey.trim()}
                onClick={commitEnvVar}
              >
                <Plus aria-hidden="true" />
                添加
              </button>
            </div>
            {envError && <p className="terminal-env-error" role="alert">{envError}</p>}
          </div>
        </PreferenceGroup>

        {/* 6. 高级 */}
        <PreferenceGroup
          title="高级"
          description="回滚缓冲上限、并发终端数、选词边界与平台按键行为"
        >
          <SettingRow
            label="回滚行数"
            description="为新终端和已打开终端保留的最大历史输出行数（1,000 ~ 100,000）"
            wideControl
          >
            <div className="terminal-scrollback-control">
              <SegmentedControl
                label="回滚行数预设"
                value={customScrollbackMode ? 'custom' : (SCROLLBACK_PRESETS.some((preset) => preset === scrollback) ? String(scrollback) : 'custom')}
                options={[
                  ...SCROLLBACK_PRESETS.map((preset) => ({ value: String(preset), label: `${preset / 1000}k` })),
                  { value: 'custom', label: '自定义' },
                ]}
                onChange={(next) => {
                  if (next === 'custom') {
                    setCustomScrollbackMode(true);
                  } else {
                    setCustomScrollbackMode(false);
                    onChange('terminalScrollback', Number(next));
                  }
                }}
              />
              {customScrollbackMode && (
                <div className="terminal-inline-unit-row">
                  <Stepper
                    compact
                    label="自定义回滚行数"
                    value={scrollback}
                    min={1000}
                    max={100000}
                    step={1000}
                    unit=" 行"
                    onChange={(next) => {
                      setScrollbackDraft(String(next));
                      onChange('terminalScrollback', next);
                    }}
                  />
                </div>
              )}
            </div>
          </SettingRow>

          <SettingRow
            label="运行中终端最大数量"
            description={
              systemPtyLimit
                ? `限制本机同时运行的本地终端数（4 ~ 64）。当前系统 PTY 上限：${systemPtyLimit}。`
                : '限制本机同时运行的本地终端数（4 ~ 64），避免过多子进程占用系统 PTY 资源。'
            }
          >
            <Stepper
              compact
              label="运行中终端最大数量"
              value={Number(maxSessionsDraft) || preferences.terminalMaxSessions || 16}
              min={4}
              max={64}
              step={1}
              unit=" 个终端"
              onChange={(next) => {
                setMaxSessionsDraft(String(next));
                void commitMaxSessions(String(next));
              }}
            />
          </SettingRow>

          <SettingRow
            label="单词分隔符"
            description="双击选中文本时视为单词边界的字符集合（包含空格）"
            wideControl
          >
            <div className="terminal-word-sep-row">
              <input
                type="text"
                className="terminal-settings-text-input terminal-word-sep-input"
                aria-label="单词分隔符"
                spellCheck={false}
                value={wordSepDraft}
                onChange={(event) => setWordSepDraft(event.target.value)}
                onBlur={() => {
                  const next = wordSepDraft || DEFAULT_TERMINAL_WORD_SEPARATOR;
                  setWordSepDraft(next);
                  onChange('terminalWordSeparator', next);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') event.currentTarget.blur();
                }}
              />
              {wordSepDraft !== DEFAULT_TERMINAL_WORD_SEPARATOR && (
                <button
                  type="button"
                  className="icon-button"
                  aria-label="恢复默认单词分隔符"
                  title="恢复默认"
                  onClick={() => {
                    setWordSepDraft(DEFAULT_TERMINAL_WORD_SEPARATOR);
                    onChange('terminalWordSeparator', DEFAULT_TERMINAL_WORD_SEPARATOR);
                  }}
                >
                  <RotateCcw aria-hidden="true" />
                </button>
              )}
            </div>
          </SettingRow>

          {mac && (
            <SettingRow
              label="Option 作为 Alt"
              description="开启后可用 ⌥← / ⌥→ 按词移动或触发 Vim/Emacs Meta 键；选择单侧可保留另一侧 Option 输入特殊符号"
              wideControl
            >
              <SegmentedOptions
                label="Option 作为 Alt"
                value={preferences.terminalMacOptionMode || (preferences.terminalMacOptionIsMeta ? 'auto' : 'off')}
                onChange={(value) => {
                  onChange('terminalMacOptionMode', value);
                  onChange('terminalMacOptionIsMeta', value !== 'off');
                }}
                options={TERMINAL_MAC_OPTION_MODES}
              />
            </SettingRow>
          )}
        </PreferenceGroup>
      </div>
    </div>
  );
}

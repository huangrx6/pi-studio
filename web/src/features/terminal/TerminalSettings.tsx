import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { Plus, SquareTerminal, Trash2 } from 'lucide-react';
import { PreferenceGroup, PreferenceRow } from '../../shared/settings/PreferenceGroup';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import { Select } from '../../shared/ui/Select';
import { Stepper } from '../../shared/ui/Stepper';
import { desktopPlatform } from '../../shared/lib/desktop-platform';
import {
  resolveTheme,
  type Preferences,
  type TerminalBackgroundMode,
  type TerminalBellStyle,
  type TerminalPadding,
  type TerminalRightClickBehavior,
} from '../../shared/lib/preferences';
import {
  STUDIO_TERMINAL_THEME,
  TERMINAL_THEMES,
  colorTone,
  isTerminalTheme,
  normalizeHexColor,
  terminalThemeTone,
} from './terminal-themes';
import './styles/terminal-settings.css';

const CUSTOM_FONT_SENTINEL = '__custom__';
const CUSTOM_SHELL_SENTINEL = '__custom__';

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
  ...PRESET_TERMINAL_FONTS.map((value) => ({ value, label: value })),
  { value: CUSTOM_FONT_SENTINEL, label: '自定义字体…' },
];

const TERMINAL_THEME_OPTIONS = [
  {
    value: STUDIO_TERMINAL_THEME,
    label: '跟随界面',
    description: '随应用明暗与强调色变化',
    icon: <span className="terminal-settings-swatch is-studio" aria-hidden="true" />,
  },
  ...TERMINAL_THEMES.map((theme) => ({
    value: theme.id,
    label: theme.label,
    description: theme.tone === 'dark' ? '深色' : '浅色',
    icon: <span className="terminal-settings-swatch" data-terminal-theme={theme.id} aria-hidden="true" />,
  })),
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

const TERMINAL_RIGHT_CLICK_OPTIONS: readonly { value: TerminalRightClickBehavior; label: string }[] = [
  { value: 'menu', label: '弹出菜单' },
  { value: 'copy-paste', label: '复制或粘贴' },
];

const TERMINAL_BELL_OPTIONS: readonly { value: TerminalBellStyle; label: string }[] = [
  { value: 'none', label: '静音' },
  { value: 'visual', label: '视觉闪烁' },
  { value: 'sound', label: '提示音' },
];

type DetectedShell = {
  path: string;
  name: string;
  label: string;
  isDefault: boolean;
  integrationSupported: boolean;
};

function SettingRow({ label, description, children }: { label: string; description?: string; children: ReactNode }) {
  return (
    <PreferenceRow
      title={label}
      description={description}
      control={children}
      className="terminal-setting-row"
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
  return (
    <div className="settings-segments" role="group" aria-label={label}>
      {options.map(({ value: option, label: optionLabel }) => (
        <button type="button" key={option} aria-pressed={value === option} onClick={() => onChange(option)}>
          {optionLabel}
        </button>
      ))}
    </div>
  );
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

export function TerminalSettings({
  preferences,
  onChange,
}: {
  preferences: Preferences;
  onChange: <K extends keyof Preferences>(key: K, value: Preferences[K]) => void;
}) {
  const platform = desktopPlatform();
  const windows = platform === 'win32';
  const mac = platform === 'darwin';

  const terminalTheme = TERMINAL_THEME_OPTIONS.find((option) => option.value === preferences.terminalTheme)?.label ?? '跟随界面';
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

  const [newEnvKey, setNewEnvKey] = useState('');
  const [newEnvValue, setNewEnvValue] = useState('');
  const [envError, setEnvError] = useState('');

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
      ? `跟随系统默认 (${shellBaseName(shellCatalog.defaultShell) || shellCatalog.defaultShell})`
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

  const resolvedAppTone = resolveTheme(preferences.theme);
  const selectedTerminalTheme = isTerminalTheme(preferences.terminalTheme) ? preferences.terminalTheme : undefined;
  const selectedThemeTone = terminalThemeTone(preferences.terminalTheme);
  const surfaceHex = normalizeHexColor(getComputedStyle(document.documentElement).getPropertyValue('--surface').trim());

  const terminalPreviewStyle: CSSProperties | undefined = (() => {
    if (terminalBackgroundMode === 'system') {
      return {
        '--terminal-bg': 'var(--surface)',
        ...(selectedThemeTone && selectedThemeTone !== resolvedAppTone ? { '--terminal-fg': 'var(--text)' } : {}),
      } as CSSProperties;
    }
    if (terminalBackgroundMode === 'custom' && normalizedCustomTerminalBg) {
      const customTone = colorTone(normalizedCustomTerminalBg);
      const sourceTone = selectedThemeTone ?? resolvedAppTone;
      return {
        '--terminal-bg': normalizedCustomTerminalBg,
        ...(customTone && sourceTone !== customTone
          ? { '--terminal-fg': customTone === 'dark' ? 'var(--terminal-ansi-bright-white)' : 'var(--terminal-ansi-black)' }
          : {}),
      } as CSSProperties;
    }
    return undefined;
  })();

  const terminalBackgroundHint = terminalBackgroundMode === 'system'
    ? ' · 背景跟随界面'
    : terminalBackgroundMode === 'custom'
      ? ` · ${normalizedCustomTerminalBg || '自定义背景'}`
      : '';
  const terminalScrollback = Number.isFinite(preferences.terminalScrollback) ? preferences.terminalScrollback : 8000;
  const terminalEnvVars = preferences.terminalEnvVars && typeof preferences.terminalEnvVars === 'object' ? preferences.terminalEnvVars : {};
  const terminalSummary = `${terminalTheme}${terminalBackgroundHint} · ${preferences.terminalFontSize} px`;
  const behaviorSummary = `${terminalScrollback.toLocaleString()} 行回溯${preferences.terminalCopyOnSelect ? ' · 选中即复制' : ''}`;
  const envEntries = Object.entries(terminalEnvVars);
  const shellSummary = `${effectiveShellBase || '系统默认'}${preferences.terminalShellIntegration && integrationSupportedForSelected ? ' · 已集成' : ''}${envEntries.length ? ` · ${envEntries.length} 项变量` : ''}`;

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

  return (
    <div className="settings-preference-page terminal-settings-page">
      <SettingsPageHeader
        title="终端"
        icon={<SquareTerminal />}
        iconPosition="end"
        meta="调整内置终端的配色主题、排版交互、默认 Shell 与环境变量。"
      />
      <div className="settings-preference-groups terminal-settings">
        <PreferenceGroup title="外观与排版" summary={terminalSummary} defaultOpen>
          <figure
            className="terminal-settings-preview"
            data-terminal-theme={selectedTerminalTheme}
            data-padding={preferences.terminalPadding}
            style={terminalPreviewStyle}
          >
            <figcaption className="terminal-settings-chrome">
              <span className="terminal-settings-dots" aria-hidden="true"><i /><i /><i /></span>
              <span className="terminal-settings-caption">终端预览</span>
              <span className="terminal-settings-ansi-dots" aria-hidden="true">
                <i className="ansi-red" />
                <i className="ansi-yellow" />
                <i className="ansi-green" />
                <i className="ansi-cyan" />
                <i className="ansi-blue" />
                <i className="ansi-magenta" />
              </span>
              <span className="terminal-settings-meta">{terminalTheme}{terminalBackgroundHint} · {preferences.terminalFontSize}px</span>
            </figcaption>
            <samp style={{
              fontFamily: preferences.terminalFontFamily ? `"${preferences.terminalFontFamily.replaceAll('"', '')}", var(--mono)` : 'var(--mono)',
              fontSize: preferences.terminalFontSize,
              lineHeight: preferences.terminalLineHeight,
              letterSpacing: preferences.terminalLetterSpacing ? `${preferences.terminalLetterSpacing}px` : undefined,
            }}>
              <span><b aria-hidden="true">❯ </b><span className="t-blue">git</span> status <span className="t-cyan">--short</span></span>
              <span><span className="t-yellow"> M </span>src/theme.ts <span className="t-green">+24</span> <span className="t-red">-6</span></span>
              <span>
                <b aria-hidden="true">❯ </b>
                <span className="t-magenta">echo</span> <span className="t-yellow">"Pi Studio"</span>{' '}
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
              <span>内容主题</span>
              <Select
                label="终端内容配色主题"
                value={preferences.terminalTheme}
                options={TERMINAL_THEME_OPTIONS}
                onChange={(value) => onChange('terminalTheme', value)}
              />
            </label>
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
              <span>字号</span>
              <Stepper label="终端字号" value={preferences.terminalFontSize} min={11} max={20} unit=" px" onChange={(value) => onChange('terminalFontSize', value)} />
            </div>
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
          <SettingRow label="光标形状">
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

        <PreferenceGroup title="交互与行为" summary={behaviorSummary} defaultOpen>
          <SettingRow
            label="选中即复制"
            description="在终端中划选文本后自动写入系统剪贴板，无需再按复制快捷键。"
          >
            <SwitchControl
              checked={preferences.terminalCopyOnSelect}
              label="选中即复制"
              onToggle={() => onChange('terminalCopyOnSelect', !preferences.terminalCopyOnSelect)}
            />
          </SettingRow>
          <SettingRow
            label="右键行为"
            description="选择右键点击终端时弹出操作菜单，或直接复制选区 / 粘贴剪贴板内容。"
          >
            <SegmentedOptions
              label="终端右键行为"
              value={preferences.terminalRightClickBehavior}
              onChange={(value) => onChange('terminalRightClickBehavior', value)}
              options={TERMINAL_RIGHT_CLICK_OPTIONS}
            />
          </SettingRow>
          <SettingRow
            label="多行与长文本粘贴确认"
            description="粘贴包含换行或超过 400 字符的文本前弹出预览确认，防止误执行多条命令。"
          >
            <SwitchControl
              checked={preferences.terminalConfirmMultiLinePaste}
              label="多行与长文本粘贴确认"
              onToggle={() => onChange('terminalConfirmMultiLinePaste', !preferences.terminalConfirmMultiLinePaste)}
            />
          </SettingRow>
          {mac && (
            <SettingRow
              label="Option 作为 Meta 键"
              description="开启后可用 ⌥← / ⌥→ 按词移动光标；若需要用 Option 键输入特殊符号可关闭。"
            >
              <SwitchControl
                checked={preferences.terminalMacOptionIsMeta}
                label="Option 作为 Meta 键"
                onToggle={() => onChange('terminalMacOptionIsMeta', !preferences.terminalMacOptionIsMeta)}
              />
            </SettingRow>
          )}
          <SettingRow
            label="滚屏回溯行数"
            description="终端输出保留的历史行数上限（1,000 ~ 50,000）。改动即时生效。"
          >
            <Stepper
              label="终端回溯行数"
              value={preferences.terminalScrollback}
              min={1_000}
              max={50_000}
              step={1_000}
              unit=" 行"
              onChange={(value) => onChange('terminalScrollback', value)}
            />
          </SettingRow>
          <SettingRow
            label="终端响铃（Bell）"
            description="当命令行触发响铃字符（BEL）时的提示方式。"
          >
            <SegmentedOptions
              label="终端响铃方式"
              value={preferences.terminalBellStyle}
              onChange={(value) => onChange('terminalBellStyle', value)}
              options={TERMINAL_BELL_OPTIONS}
            />
          </SettingRow>
        </PreferenceGroup>

        <PreferenceGroup title="Shell 与启动" summary={shellSummary} defaultOpen>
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
                  ? '在 Studio 托管目录写入 zsh / bash / fish 钩子，标记命令起点、退出码与工作目录；支持命令间跳转与失败命令 AI 一键排查。新建或重连终端后生效。'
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
      </div>
    </div>
  );
}

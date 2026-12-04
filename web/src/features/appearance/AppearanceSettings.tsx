import { useEffect, useState } from 'react';
import { RotateCcw, X } from 'lucide-react';
import { PreferenceGroup } from '../../shared/settings/PreferenceGroup';
import { LoadingIndicator } from '../../shared/ui/LoadingState';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import { Select, type SelectOption } from '../../shared/ui/Select';
import { Stepper } from '../../shared/ui/Stepper';
import { RangeControl } from '../../shared/ui/RangeControl';
import { MediaUploadHint } from '../../shared/ui/MediaUploadHint';
import { desktopPlatform } from '../../shared/lib/desktop-platform';
import {
  buildCodeFontStack,
  buildUiFontStack,
  CHAT_FONT_SIZE_RANGE,
  COMPOSER_ATMOSPHERE_STYLES,
  DEFAULT_PREFERENCES,
  DEFAULT_TYPOGRAPHY,
  GLOW_PALETTES,
  LIVE_INDICATOR_STYLES,
  LOCKED_TYPOGRAPHY_ROLES,
  matchTypographyPreset,
  PALETTE_PRESETS,
  THINKING_SLIDER_PALETTES,
  THINKING_SLIDER_STYLES,
  TYPOGRAPHY_PRESETS,
  TYPOGRAPHY_ROLES,
  VISUAL_STYLES,
  WELCOME_BACKDROP_STYLES,
  type TypographyPresetId,
  type TypographyRole,
} from '../../shared/lib/preferences';
import { WelcomeBackdrop } from '../../shared/ui/WelcomeBackdrop';
import { BackgroundMediaPreview } from '../../shell/layout/BackgroundLayer';
import type { ConcreteThinkingLevel, ThinkingLevel } from '../../types/model-types';
import { LiveIndicatorGlyph } from '../conversation/transcript/LiveIndicatorGlyph';
import { ComposerAtmosphere } from '../conversation/composer/ComposerAtmosphere';
import { ThinkingIntensitySlider, ThinkingStyleSwatch } from '../models/ThinkingIntensitySlider';
import { ThemeModePicker } from './ThemeModePicker';
import { SegmentedOptions, SettingRow, type AppearanceSettingsProps } from './appearance-controls';
import './styles/general-settings.css';

const PREVIEW_THINKING_LEVELS: ThinkingLevel[] = ['off', 'low', 'medium', 'high', 'max'];
const CUSTOM_FONT_SENTINEL = '__custom__';

const PRESET_UI_FONTS = [
  'Geist',
  'Inter',
  ...(desktopPlatform() === 'win32' ? ['Segoe UI', 'Microsoft YaHei UI'] : ['SF Pro Text', 'PingFang SC']),
  'HarmonyOS Sans',
  'MiSans',
  'IBM Plex Sans',
  'SF Mono',
  'Menlo',
  'JetBrains Mono',
  'Fira Code',
];

const PRESET_CODE_FONTS = [
  ...(desktopPlatform() === 'win32' ? ['Cascadia Mono', 'Consolas'] : []),
  'SF Mono',
  'Menlo',
  'Monaco',
  'JetBrains Mono',
  'Fira Code',
  'Berkeley Mono',
  'IBM Plex Mono',
  'Maple Mono',
];

const UI_FONT_OPTIONS: SelectOption[] = [
  { value: '', label: '系统默认' },
  ...PRESET_UI_FONTS.map((font) => ({
    value: font,
    label: font,
    labelStyle: { fontFamily: buildUiFontStack(font) },
  })),
  { value: CUSTOM_FONT_SENTINEL, label: '自定义字体…' },
];

const CODE_FONT_OPTIONS: SelectOption[] = [
  { value: '', label: '系统等宽' },
  ...PRESET_CODE_FONTS.map((font) => ({
    value: font,
    label: font,
    labelStyle: { fontFamily: buildCodeFontStack(font) },
  })),
  { value: CUSTOM_FONT_SENTINEL, label: '自定义字体…' },
];

export function AppearanceSettings({
  preferences,
  onChange,
  backgroundBusy,
  onChooseBackground,
  onRemoveBackground,
  onBackgroundUnavailable,
}: Pick<
  AppearanceSettingsProps,
  'preferences' | 'onChange' | 'backgroundBusy' | 'onChooseBackground' | 'onRemoveBackground' | 'onBackgroundUnavailable'
>) {
  const [previewThinkingLevel, setPreviewThinkingLevel] = useState<ConcreteThinkingLevel>('high');
  const isPresetUiFont = !preferences.uiFontFamily || PRESET_UI_FONTS.includes(preferences.uiFontFamily);
  const [customUiFontMode, setCustomUiFontMode] = useState(!isPresetUiFont);
  const [customUiFontDraft, setCustomUiFontDraft] = useState(preferences.uiFontFamily);

  const isPresetCodeFont = !preferences.codeFontFamily || PRESET_CODE_FONTS.includes(preferences.codeFontFamily);
  const [customCodeFontMode, setCustomCodeFontMode] = useState(!isPresetCodeFont);
  const [customCodeFontDraft, setCustomCodeFontDraft] = useState(preferences.codeFontFamily);

  useEffect(() => {
    setCustomUiFontDraft(preferences.uiFontFamily);
    if (preferences.uiFontFamily && !PRESET_UI_FONTS.includes(preferences.uiFontFamily)) {
      setCustomUiFontMode(true);
    }
  }, [preferences.uiFontFamily]);

  useEffect(() => {
    setCustomCodeFontDraft(preferences.codeFontFamily);
    if (preferences.codeFontFamily && !PRESET_CODE_FONTS.includes(preferences.codeFontFamily)) {
      setCustomCodeFontMode(true);
    }
  }, [preferences.codeFontFamily]);

  const media = preferences.backgroundMedia;
  const typography = preferences.typography;
  const uiZoom = preferences.uiZoom ?? 100;
  const activeTypographyPreset = matchTypographyPreset(typography);
  const typographyCustomized = TYPOGRAPHY_ROLES.some(
    (role) => typography[role.id] !== DEFAULT_TYPOGRAPHY[role.id],
  ) || preferences.fontSize !== null
    || Boolean(preferences.uiFontFamily)
    || Boolean(preferences.codeFontFamily)
    || uiZoom !== 100;
  const defaultChatFontSize = typography.body;
  const chatFontSize = preferences.fontSize ?? defaultChatFontSize;
  const backgroundAdjusted = Boolean(media) && (
    preferences.backgroundOpacity !== DEFAULT_PREFERENCES.backgroundOpacity
    || preferences.backgroundBlur !== DEFAULT_PREFERENCES.backgroundBlur
    || preferences.backgroundSurfaceOpacity !== DEFAULT_PREFERENCES.backgroundSurfaceOpacity
    || preferences.backgroundInsideVisibility !== DEFAULT_PREFERENCES.backgroundInsideVisibility
  );

  const welcomeLabel = WELCOME_BACKDROP_STYLES.find((item) => item.id === preferences.welcomeBackdrop)?.label ?? '极简';
  const backgroundSummary = media
    ? `${welcomeLabel}氛围 · 已设${media.kind === 'video' ? '视频' : '图片'}壁纸`
    : `${welcomeLabel}氛围 · 无壁纸`;

  const glowOn = preferences.composerGlow || preferences.sidebarGlow;
  const atmosphereLabel = COMPOSER_ATMOSPHERE_STYLES.find((item) => item.id === preferences.composerAtmosphere)?.label ?? '关闭';
  const liveIndicatorLabel = LIVE_INDICATOR_STYLES.find((item) => item.id === preferences.liveIndicatorStyle)?.label ?? '微点阵波浪';
  const thinkingStyleLabel = THINKING_SLIDER_STYLES.find((item) => item.id === preferences.thinkingSliderStyle)?.label ?? '默认';
  const motionSummary = `${preferences.composerAtmosphere !== 'off' ? `输入框${atmosphereLabel}` : '氛围关闭'} · ${glowOn ? '流光已开' : '流光关闭'} · 加载 ${liveIndicatorLabel} · 思考滑块 ${thinkingStyleLabel}`;

  const uiFontLabel = preferences.uiFontFamily || '系统默认';
  const codeFontLabel = preferences.codeFontFamily || '系统等宽';
  const typographySummary = `${uiFontLabel} · 正文 ${typography.body} px · 代码 ${typography.code} px${uiZoom !== 100 ? ` · ${uiZoom}%` : ''}`;

  function updateTypographyRole(role: TypographyRole, value: number) {
    onChange('typography', { ...typography, [role]: value });
    if (role === 'body' && preferences.fontSize !== null && (
      preferences.fontSize === typography.body || preferences.fontSize === value
    )) {
      onChange('fontSize', null);
    }
  }

  function applyTypographyPreset(presetId: TypographyPresetId) {
    const preset = TYPOGRAPHY_PRESETS.find((item) => item.id === presetId);
    if (!preset) return;
    onChange('typography', { ...preset.sizes });
    if (preferences.fontSize !== null) onChange('fontSize', null);
  }

  function resetTypography() {
    onChange('typography', { ...DEFAULT_TYPOGRAPHY });
    if (preferences.fontSize !== null) onChange('fontSize', null);
    if (preferences.uiFontFamily) onChange('uiFontFamily', '');
    if (preferences.codeFontFamily) onChange('codeFontFamily', '');
    if (uiZoom !== 100) onChange('uiZoom', 100);
    setCustomUiFontMode(false);
    setCustomCodeFontMode(false);
  }

  function resetBackgroundAdjustments() {
    onChange('backgroundOpacity', DEFAULT_PREFERENCES.backgroundOpacity);
    onChange('backgroundBlur', DEFAULT_PREFERENCES.backgroundBlur);
    onChange('backgroundSurfaceOpacity', DEFAULT_PREFERENCES.backgroundSurfaceOpacity);
    onChange('backgroundInsideVisibility', DEFAULT_PREFERENCES.backgroundInsideVisibility);
  }

  return <div className="settings-preference-page general-settings-page">
    <SettingsPageHeader
      className="general-page-header"
      iconPosition="end"
      iconName="appearance"
      title="外观"
      meta="主题配色、字号、背景与动效。"
    />
    <div className="settings-preference-groups general-settings">
      <PreferenceGroup title="主题与风格">
        <ThemeModePicker value={preferences.theme} onChange={value => onChange('theme', value)} />
        <div className="appearance-visual-style-block">
          <div className="general-thinking-subhead">
            <span>全局视觉风格</span>
            <small>统一联动启动页、全站主视觉配图与桌面运行时应用图标</small>
          </div>
          <div className="appearance-visual-style-grid" role="radiogroup" aria-label="全局视觉风格">
            {VISUAL_STYLES.map((preset) => {
              const selected = preferences.visualStyle === preset.id;
              return (
                <label
                  key={preset.id}
                  className={`appearance-visual-style-card is-${preset.id}${selected ? ' is-selected' : ''}`}
                  title={preset.description}
                >
                  <input
                    type="radio"
                    name="visual-style"
                    value={preset.id}
                    checked={selected}
                    onChange={() => onChange('visualStyle', preset.id)}
                  />
                  <span className="appearance-visual-style-badge" aria-hidden="true">
                    <svg viewBox="-8 -8 86 82" fill="none">
                      <g className="visual-preview-sculpt">
                        <g className="visual-preview-outline">
                          <rect x="11" y="15" width="11.5" height="40" rx="1.5" />
                          <rect x="36.5" y="15" width="11.5" height="40" rx="1.5" />
                          <rect x="1.5" y="7" width="54.5" height="11.5" rx="1.5" />
                          <rect x="53.5" y="43" width="12" height="12" rx="1.5" />
                        </g>
                        <g className="visual-preview-fill">
                          <rect className="visual-preview-body" x="11" y="15" width="11.5" height="40" rx="1.5" />
                          <rect className="visual-preview-body" x="36.5" y="15" width="11.5" height="40" rx="1.5" />
                          <rect className="visual-preview-body" x="1.5" y="7" width="54.5" height="11.5" rx="1.5" />
                          <rect className="visual-preview-cube" x="53.5" y="43" width="12" height="12" rx="1.5" />
                        </g>
                      </g>
                    </svg>
                  </span>
                  <span className="appearance-visual-style-copy">
                    <strong>{preset.label}</strong>
                    <small>{preset.description}</small>
                  </span>
                </label>
              );
            })}
          </div>
        </div>
        <SettingRow label="强调色">
          <div className="general-swatch-grid" role="radiogroup" aria-label="强调色">
            {PALETTE_PRESETS.map((preset) => (
              <label
                key={preset.id}
                className={`general-swatch-chip general-palette-option${preferences.palette === preset.id ? ' is-selected' : ''}`}
                data-palette-choice={preset.id}
                title={preset.description}
              >
                <input
                  type="radio"
                  name="palette"
                  value={preset.id}
                  checked={preferences.palette === preset.id}
                  onChange={() => onChange('palette', preset.id)}
                />
                <span className="general-palette-swatch" aria-hidden="true" />
                <span>{preset.label}</span>
              </label>
            ))}
          </div>
        </SettingRow>
        <SettingRow label="圆角风格">
          <SegmentedOptions
            label="圆角风格"
            className="general-radius-options"
            value={preferences.radiusStyle}
            onChange={(value) => onChange('radiusStyle', value)}
            options={[
              { value: 'square', label: '直角' },
              { value: 'compact', label: '紧凑' },
              { value: 'standard', label: '标准' },
              { value: 'soft', label: '柔和' },
            ]}
          />
        </SettingRow>
      </PreferenceGroup>

      <PreferenceGroup
        title="字体与排版"
        summary={typographySummary}
        defaultOpen
      >
        <SettingRow
          label="用户界面缩放"
          description="等比缩放整个窗口界面（75% ~ 150%），浮动工具面板将自动同步比例"
        >
          <div className="appearance-zoom-control">
            <Stepper
              label="用户界面缩放"
              value={uiZoom}
              min={75}
              max={150}
              step={5}
              unit="%"
              onChange={(value) => onChange('uiZoom', value)}
            />
            <button
              type="button"
              className="settings-outline appearance-zoom-reset"
              disabled={uiZoom === 100}
              onClick={() => onChange('uiZoom', 100)}
            >
              <RotateCcw aria-hidden="true" />
              重置
            </button>
          </div>
        </SettingRow>
        <SettingRow
          label="界面字体"
          description="应用于侧边栏、设置页、对话正文与按钮等全部界面文字"
        >
          <div className="appearance-font-picker">
            <Select
              label="界面字体"
              value={customUiFontMode ? CUSTOM_FONT_SENTINEL : preferences.uiFontFamily}
              options={UI_FONT_OPTIONS}
              onChange={(value) => {
                if (value === CUSTOM_FONT_SENTINEL) {
                  setCustomUiFontMode(true);
                } else {
                  setCustomUiFontMode(false);
                  onChange('uiFontFamily', value);
                }
              }}
            />
            {(preferences.uiFontFamily || customUiFontMode) && (
              <button
                type="button"
                className="icon-button appearance-font-clear"
                aria-label="恢复默认界面字体"
                title="恢复系统默认"
                onClick={() => {
                  setCustomUiFontMode(false);
                  setCustomUiFontDraft('');
                  onChange('uiFontFamily', '');
                }}
              >
                <X aria-hidden="true" />
              </button>
            )}
          </div>
        </SettingRow>
        {customUiFontMode && (
          <SettingRow
            label="自定义界面字体名"
            description="输入本机已安装的字体名称，例如 Geist、Inter、HarmonyOS Sans SC"
          >
            <input
              type="text"
              className="appearance-font-input"
              aria-label="自定义界面字体名称"
              placeholder="例如：Geist、Inter、LXGW WenKai"
              value={customUiFontDraft}
              onChange={(event) => setCustomUiFontDraft(event.target.value)}
              onBlur={() => onChange('uiFontFamily', customUiFontDraft.trim().slice(0, 120))}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur();
              }}
            />
          </SettingRow>
        )}
        <SettingRow
          label="代码字体"
          description="应用于代码块、行内代码、Git 差异视图与等宽数据展示"
        >
          <div className="appearance-font-picker">
            <Select
              label="代码字体"
              value={customCodeFontMode ? CUSTOM_FONT_SENTINEL : preferences.codeFontFamily}
              options={CODE_FONT_OPTIONS}
              onChange={(value) => {
                if (value === CUSTOM_FONT_SENTINEL) {
                  setCustomCodeFontMode(true);
                } else {
                  setCustomCodeFontMode(false);
                  onChange('codeFontFamily', value);
                }
              }}
            />
            {(preferences.codeFontFamily || customCodeFontMode) && (
              <button
                type="button"
                className="icon-button appearance-font-clear"
                aria-label="恢复默认代码字体"
                title="恢复系统等宽"
                onClick={() => {
                  setCustomCodeFontMode(false);
                  setCustomCodeFontDraft('');
                  onChange('codeFontFamily', '');
                }}
              >
                <X aria-hidden="true" />
              </button>
            )}
          </div>
        </SettingRow>
        {customCodeFontMode && (
          <SettingRow
            label="自定义代码字体名"
            description="输入本机已安装的等宽字体名称，例如 Maple Mono NF CN、Sarasa Mono SC"
          >
            <input
              type="text"
              className="appearance-font-input"
              aria-label="自定义代码字体名称"
              placeholder="例如：Maple Mono NF CN、MesloLGS NF"
              value={customCodeFontDraft}
              onChange={(event) => setCustomCodeFontDraft(event.target.value)}
              onBlur={() => onChange('codeFontFamily', customCodeFontDraft.trim().slice(0, 120))}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur();
              }}
            />
          </SettingRow>
        )}
        <SettingRow label="阅读比例">
          <SegmentedOptions
            label="阅读比例"
            className="general-typography-presets"
            value={activeTypographyPreset}
            onChange={applyTypographyPreset}
            options={TYPOGRAPHY_PRESETS.map((preset) => ({ value: preset.id, label: preset.label }))}
          />
        </SettingRow>
        {TYPOGRAPHY_ROLES.map((role) => (
          <SettingRow key={role.id} label={role.label} description={role.description}>
            <Stepper
              label={role.label}
              value={typography[role.id]}
              min={role.min}
              max={role.max}
              unit=" px"
              onChange={(value) => updateTypographyRole(role.id, value)}
            />
          </SettingRow>
        ))}
        <SettingRow
          label="对话单独字号"
          description={`默认跟随正文（${defaultChatFontSize} px）`}
        >
          <Stepper
            label="对话字号"
            value={chatFontSize}
            {...CHAT_FONT_SIZE_RANGE}
            unit=" px"
            onChange={(value) => onChange('fontSize', value === defaultChatFontSize ? null : value)}
          />
        </SettingRow>
        <div className="general-typography-preview" aria-label="字体与字号实时预览">
          <div className="general-typography-preview-head">
            <span>排版预览</span>
            <div className="appearance-inline-actions">
              <span className="general-typography-preview-badge">{uiFontLabel} / {codeFontLabel}</span>
              <button
                type="button"
                className="settings-outline appearance-compact-btn"
                disabled={!typographyCustomized}
                onClick={resetTypography}
              >
                恢复默认
              </button>
            </div>
          </div>
          <p className="general-typography-preview-body">
            正文与对话字号会同步应用于对话消息、输入框及文档阅读区域。
          </p>
          <code className="general-typography-preview-code">
            {`const typography = { body: ${typography.body}, chat: ${chatFontSize}, code: ${typography.code} };`}
          </code>
          <p className="general-typography-preview-desc">
            说明与摘要用于参数解释、列表副标题和轻量反馈提示。
          </p>
        </div>
        <div className="general-typography-locked" aria-label="系统锁定的界面字号">
          <span className="general-typography-locked-label">系统锁定（保障控件与对齐稳定）</span>
          <div className="general-typography-locked-list">
            {LOCKED_TYPOGRAPHY_ROLES.map((item) => (
              <span key={item.id} className="general-typography-locked-chip">
                <span>{item.label}</span>
                <strong>{item.size} px</strong>
              </span>
            ))}
          </div>
        </div>
      </PreferenceGroup>

      <PreferenceGroup
        title="背景与欢迎页"
        summary={backgroundSummary}
        defaultOpen
      >
        <SettingRow label="欢迎页氛围">
          <SegmentedOptions
            label="欢迎页氛围"
            className="general-welcome-options"
            value={preferences.welcomeBackdrop}
            onChange={(value) => onChange('welcomeBackdrop', value)}
            options={WELCOME_BACKDROP_STYLES.map((item) => ({ value: item.id, label: item.label }))}
          />
        </SettingRow>
        <div className="general-welcome-preview" aria-label="欢迎页氛围实时预览">
          <WelcomeBackdrop styleOverride={preferences.welcomeBackdrop} variant="conversation" preview />
          <div className="general-welcome-preview-content">
            <span className="general-welcome-preview-badge">
              <i aria-hidden="true" />
              <span>新对话 · 保存会话历史</span>
            </span>
            <strong>早安，今天从哪件事开始？</strong>
            <small>
              {WELCOME_BACKDROP_STYLES.find((item) => item.id === preferences.welcomeBackdrop)?.description}
            </small>
          </div>
        </div>

        <div className="appearance-subsection">
          <SettingRow
            label="自定义壁纸"
            description={media ? `当前使用：${media.name}` : '可使用图片或静音循环视频，最大 2 GB。'}
          >
            <div className="appearance-inline-actions">
              <button
                type="button"
                className="settings-outline"
                disabled={backgroundBusy}
                onClick={onChooseBackground}
                title="PNG、JPEG、WebP、GIF、AVIF、MP4、MOV、M4V、WebM。MOV 和 WebM 的播放取决于编码。"
              >
                {backgroundBusy && <LoadingIndicator />}
                {media ? '更换媒体' : '选择媒体'}
              </button>
              {media && (
                <button
                  type="button"
                  className="settings-outline"
                  disabled={backgroundBusy}
                  onClick={onRemoveBackground}
                >
                  移除
                </button>
              )}
            </div>
          </SettingRow>
          <MediaUploadHint variant="wallpaper" compact />
          {media && (
            <div className="appearance-wallpaper-adjustments">
              <BackgroundMediaPreview media={media} onError={() => onBackgroundUnavailable(media.url)} />
              <div className="general-background-ranges">
                <div className="general-background-range-grid">
                  <RangeControl
                    id="background-opacity"
                    label="透明度"
                    description="四周留白里的背景浓度"
                    value={preferences.backgroundOpacity}
                    onChange={(value) => onChange('backgroundOpacity', value)}
                  />
                  <RangeControl
                    id="background-blur"
                    label="柔化"
                    description="窗口四周壁纸的模糊程度"
                    value={preferences.backgroundBlur}
                    onChange={(value) => onChange('backgroundBlur', value)}
                  />
                  <RangeControl
                    id="background-surface"
                    label="遮罩"
                    description="窗口四周壁纸上的遮罩强度"
                    value={preferences.backgroundSurfaceOpacity}
                    onChange={(value) => onChange('backgroundSurfaceOpacity', value)}
                  />
                  <RangeControl
                    id="background-inside"
                    label="窗口内"
                    description="侧栏与对话区透出的背景"
                    value={preferences.backgroundInsideVisibility}
                    onChange={(value) => onChange('backgroundInsideVisibility', value)}
                  />
                </div>
                <div className="appearance-range-foot">
                  <button
                    type="button"
                    className="settings-outline"
                    disabled={!backgroundAdjusted}
                    onClick={resetBackgroundAdjustments}
                  >
                    恢复默认
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </PreferenceGroup>

      <PreferenceGroup
        title="动效与光效"
        summary={motionSummary}
        defaultOpen
      >
        <SettingRow
          label="输入框氛围动效"
          description={COMPOSER_ATMOSPHERE_STYLES.find((item) => item.id === preferences.composerAtmosphere)?.description}
        >
          <SegmentedOptions
            label="输入框氛围动效"
            value={preferences.composerAtmosphere}
            options={COMPOSER_ATMOSPHERE_STYLES.map((item) => ({ value: item.id, label: item.label }))}
            onChange={(value) => onChange('composerAtmosphere', value)}
          />
        </SettingRow>
        {preferences.composerAtmosphere !== 'off' && (
          <div className="general-atmosphere-preview-wrap" aria-label="输入框氛围动效预览">
            <div className="composer general-atmosphere-preview-composer">
              <ComposerAtmosphere styleOverride={preferences.composerAtmosphere} preview />
              <span>输入框氛围动效预览</span>
              <small>悬浮输入框可一键隐藏</small>
            </div>
          </div>
        )}
        <SettingRow label="输入框流光边" description="运行期间沿输入框边缘流转">
          <button
            type="button"
            className={`switch ${preferences.composerGlow ? 'is-on' : ''}`}
            role="switch"
            aria-checked={preferences.composerGlow}
            aria-label="开启输入框工作流光"
            onClick={() => onChange('composerGlow', !preferences.composerGlow)}
          >
            <span />
          </button>
        </SettingRow>
        <SettingRow label="侧栏运行扫光" description="运行中的会话底部显示扫光">
          <button
            type="button"
            className={`switch ${preferences.sidebarGlow ? 'is-on' : ''}`}
            role="switch"
            aria-checked={preferences.sidebarGlow}
            aria-label="开启侧栏运行扫光"
            onClick={() => onChange('sidebarGlow', !preferences.sidebarGlow)}
          >
            <span />
          </button>
        </SettingRow>
        {glowOn && (
          <>
            <SettingRow label="流光配色">
              <div className="general-swatch-grid" role="radiogroup" aria-label="流光配色">
                {GLOW_PALETTES.map((preset) => (
                  <label
                    key={preset.id}
                    className={`general-swatch-chip general-palette-option general-glow-palette-option${preferences.glowPalette === preset.id ? ' is-selected' : ''}`}
                    data-glow-choice={preset.id}
                    title={preset.description}
                  >
                    <input
                      type="radio"
                      name="glow-palette"
                      value={preset.id}
                      checked={preferences.glowPalette === preset.id}
                      onChange={() => onChange('glowPalette', preset.id)}
                    />
                    <span className="general-glow-swatch" aria-hidden="true" />
                    <span>{preset.label}</span>
                  </label>
                ))}
              </div>
            </SettingRow>
            <div className="general-glow-preview" aria-label="工作流光效果预览">
              {preferences.composerGlow && (
                <div className="composer general-glow-preview-composer is-working">
                  <span>输入框运行流光预览</span>
                  <small>运行中</small>
                </div>
              )}
              {preferences.sidebarGlow && (
                <div className="general-glow-preview-session is-running">
                  <span>侧栏进行中的会话</span>
                  <span className="general-glow-preview-pill">运行中</span>
                </div>
              )}
            </div>
          </>
        )}

        <div className="appearance-subsection">
          <div className="general-thinking-style-block">
            <div className="general-thinking-subhead">
              <span>回复加载样式</span>
              <small>选择对话处理中与重试态的实时状态图标</small>
            </div>
            <div className="general-thinking-style-grid" role="radiogroup" aria-label="回复加载样式">
              {LIVE_INDICATOR_STYLES.map((preset) => {
                const selected = preferences.liveIndicatorStyle === preset.id;
                return (
                  <label
                    key={preset.id}
                    className={`general-thinking-style-card${selected ? ' is-selected' : ''}`}
                    title={preset.description}
                  >
                    <input
                      type="radio"
                      name="live-indicator-style"
                      value={preset.id}
                      checked={selected}
                      onChange={() => onChange('liveIndicatorStyle', preset.id)}
                    />
                    <span className="general-live-indicator-swatch" aria-hidden="true">
                      <LiveIndicatorGlyph style={preset.id} />
                    </span>
                    <span className="general-thinking-style-name">{preset.label}</span>
                  </label>
                );
              })}
            </div>
          </div>
          <div className="general-live-indicator-preview" aria-label="回复加载效果预览">
            <span className="general-live-indicator-preview-row">
              <LiveIndicatorGlyph style={preferences.liveIndicatorStyle} />
              <span className="general-live-indicator-preview-label">正在处理</span>
              <span className="general-live-indicator-preview-meta" aria-hidden="true">·</span>
              <span className="general-live-indicator-preview-meta">用时 5秒</span>
            </span>
            <span className="general-live-indicator-preview-row is-retrying">
              <LiveIndicatorGlyph style={preferences.liveIndicatorStyle} />
              <span className="general-live-indicator-preview-label">正在重试请求（1/3）</span>
            </span>
          </div>
        </div>

        <div className="appearance-subsection">
          <div className="general-thinking-style-block">
            <div className="general-thinking-subhead">
              <span>思考滑块样式</span>
              <small>悬停或选中卡片可预览实时动态效果</small>
            </div>
            <div className="general-thinking-style-grid" role="radiogroup" aria-label="思考滑块样式">
              {THINKING_SLIDER_STYLES.map((preset) => {
                const selected = preferences.thinkingSliderStyle === preset.id;
                return (
                  <label
                    key={preset.id}
                    className={`general-thinking-style-card${selected ? ' is-selected' : ''}`}
                    title={preset.description}
                  >
                    <input
                      type="radio"
                      name="thinking-slider-style"
                      value={preset.id}
                      checked={selected}
                      onChange={() => onChange('thinkingSliderStyle', preset.id)}
                    />
                    <ThinkingStyleSwatch
                      style={preset.id}
                      palette={preferences.thinkingSliderPalette}
                      active={selected}
                    />
                    <span className="general-thinking-style-name">{preset.label}</span>
                  </label>
                );
              })}
            </div>
          </div>

          {preferences.thinkingSliderStyle !== 'none' && (
            <SettingRow label="思考滑块配色">
              <div className="general-swatch-grid" role="radiogroup" aria-label="思考滑块配色">
                {THINKING_SLIDER_PALETTES.map((preset) => (
                  <label
                    key={preset.id}
                    className={`general-swatch-chip general-palette-option general-thinking-palette-option${preferences.thinkingSliderPalette === preset.id ? ' is-selected' : ''}`}
                    data-thinking-palette-choice={preset.id}
                    title={preset.description}
                  >
                    <input
                      type="radio"
                      name="thinking-slider-palette"
                      value={preset.id}
                      checked={preferences.thinkingSliderPalette === preset.id}
                      onChange={() => onChange('thinkingSliderPalette', preset.id)}
                    />
                    <span className="general-thinking-swatch" aria-hidden="true" />
                    <span>{preset.label}</span>
                  </label>
                ))}
              </div>
            </SettingRow>
          )}

          <div className="general-thinking-live-preview" aria-label="思考滑块交互预览">
            <ThinkingIntensitySlider
              title="实时试用"
              levels={PREVIEW_THINKING_LEVELS}
              value={previewThinkingLevel}
              effectiveLevel={previewThinkingLevel}
              defaultLevel="medium"
              styleOverride={preferences.thinkingSliderStyle}
              paletteOverride={preferences.thinkingSliderPalette}
              onSelect={(next) => {
                if (next !== 'default') setPreviewThinkingLevel(next);
              }}
            />
          </div>
        </div>
      </PreferenceGroup>
    </div>
  </div>;
}

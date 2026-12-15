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
  DEFAULT_PREFERENCES,
  DEFAULT_TYPOGRAPHY,
  LIVE_INDICATOR_STYLES,
  matchTypographyPreset,
  PALETTE_PRESETS,
  THINKING_SLIDER_PALETTES,
  THINKING_SLIDER_STYLES,
  TYPOGRAPHY_PRESETS,
  TYPOGRAPHY_ROLES,
  type TypographyPresetId,
} from '../../shared/lib/preferences';
import { BackgroundMediaPreview } from '../../shell/layout/BackgroundLayer';
import { LiveIndicatorGlyph } from '../../shared/ui/LiveIndicatorGlyph';
import type { ConcreteThinkingLevel, ThinkingLevel } from '../../types/model-types';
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

  const [previewThinkingLevel, setPreviewThinkingLevel] = useState<ConcreteThinkingLevel>('high');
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

  const uiFontLabel = preferences.uiFontFamily || '系统默认';
  const codeFontLabel = preferences.codeFontFamily || '系统等宽';
  const typographySummary = `${uiFontLabel} · ${typography.body}px${uiZoom !== 100 ? ` · ${uiZoom}%` : ''}`;
  const motionSummary = `${LIVE_INDICATOR_STYLES.find((s) => s.id === preferences.liveIndicatorStyle)?.label ?? '微点阵波浪'}${preferences.reducedMotion ? ' · 减少动效' : ''}`;
  const wallpaperSummary = media ? media.name : '未设置';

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

  function commitUiFont() {
    const cleaned = customUiFontDraft.trim();
    onChange('uiFontFamily', cleaned);
    if (!cleaned || PRESET_UI_FONTS.includes(cleaned)) setCustomUiFontMode(false);
  }

  function commitCodeFont() {
    const cleaned = customCodeFontDraft.trim();
    onChange('codeFontFamily', cleaned);
    if (!cleaned || PRESET_CODE_FONTS.includes(cleaned)) setCustomCodeFontMode(false);
  }

  return (
    <div className="settings-preference-page general-settings-page">
      <SettingsPageHeader
        className="general-page-header"
        iconPosition="end"
        iconName="appearance"
        title="外观"
        meta="明暗主题、强调色、字体与动效。"
      />

      <div className="settings-preference-groups general-settings">
        {/* 1. 主题与强调色 */}
        <PreferenceGroup title="主题与强调色" defaultOpen>
          <ThemeModePicker value={preferences.theme} onChange={(value) => onChange('theme', value)} />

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
              value={preferences.radiusStyle === 'square' ? 'compact' : preferences.radiusStyle}
              onChange={(value) => onChange('radiusStyle', value)}
              options={[
                { value: 'compact', label: '紧凑' },
                { value: 'standard', label: '标准' },
                { value: 'soft', label: '柔和' },
              ]}
            />
          </SettingRow>
        </PreferenceGroup>

        {/* 2. 字体与缩放 */}
        <PreferenceGroup title="字体与缩放" summary={typographySummary} defaultOpen>
          <SettingRow label="界面缩放">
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
              {uiZoom !== 100 && (
                <button
                  type="button"
                  className="settings-outline appearance-compact-btn"
                  title="恢复 100% 默认缩放"
                  onClick={() => onChange('uiZoom', 100)}
                >
                  <RotateCcw size={12} aria-hidden="true" />
                  <span>100%</span>
                </button>
              )}
            </div>
          </SettingRow>

          <SettingRow label="阅读字号">
            <SegmentedOptions
              label="阅读字号预设"
              value={activeTypographyPreset ?? 'standard'}
              onChange={(value) => applyTypographyPreset(value as TypographyPresetId)}
              options={TYPOGRAPHY_PRESETS.map((preset) => ({ value: preset.id, label: preset.label }))}
            />
          </SettingRow>

          <SettingRow label="界面字体">
            <div className="appearance-font-control">
              <Select
                label="界面字体"
                value={customUiFontMode ? CUSTOM_FONT_SENTINEL : preferences.uiFontFamily}
                options={UI_FONT_OPTIONS}
                onChange={(value) => {
                  if (value === CUSTOM_FONT_SENTINEL) {
                    setCustomUiFontMode(true);
                    return;
                  }
                  setCustomUiFontMode(false);
                  setCustomUiFontDraft(value);
                  onChange('uiFontFamily', value);
                }}
              />
              {customUiFontMode && (
                <div className="appearance-custom-font-row">
                  <input
                    value={customUiFontDraft}
                    placeholder="输入本机已安装字体名，如 PingFang SC"
                    aria-label="自定义界面字体"
                    onChange={(e) => setCustomUiFontDraft(e.target.value)}
                    onBlur={commitUiFont}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) commitUiFont();
                    }}
                  />
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="清除自定义界面字体"
                    onClick={() => {
                      setCustomUiFontMode(false);
                      setCustomUiFontDraft('');
                      onChange('uiFontFamily', '');
                    }}
                  >
                    <X size={13} aria-hidden="true" />
                  </button>
                </div>
              )}
            </div>
          </SettingRow>

          <SettingRow label="代码字体">
            <div className="appearance-font-control">
              <Select
                label="代码字体"
                value={customCodeFontMode ? CUSTOM_FONT_SENTINEL : preferences.codeFontFamily}
                options={CODE_FONT_OPTIONS}
                onChange={(value) => {
                  if (value === CUSTOM_FONT_SENTINEL) {
                    setCustomCodeFontMode(true);
                    return;
                  }
                  setCustomCodeFontMode(false);
                  setCustomCodeFontDraft(value);
                  onChange('codeFontFamily', value);
                }}
              />
              {customCodeFontMode && (
                <div className="appearance-custom-font-row">
                  <input
                    value={customCodeFontDraft}
                    placeholder="输入等宽字体名，如 JetBrains Mono"
                    aria-label="自定义代码字体"
                    onChange={(e) => setCustomCodeFontDraft(e.target.value)}
                    onBlur={commitCodeFont}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) commitCodeFont();
                    }}
                  />
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="清除自定义代码字体"
                    onClick={() => {
                      setCustomCodeFontMode(false);
                      setCustomCodeFontDraft('');
                      onChange('codeFontFamily', '');
                    }}
                  >
                    <X size={13} aria-hidden="true" />
                  </button>
                </div>
              )}
            </div>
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
              正文与对话字号同步应用于空间画板、原始对话流与文档阅读区域。
            </p>
            <code className="general-typography-preview-code">
              {`const typography = { body: ${typography.body}px, code: ${typography.code}px };`}
            </code>
          </div>
        </PreferenceGroup>

        {/* 3. 加载与动效 */}
        <PreferenceGroup title="加载与动效" summary={motionSummary} defaultOpen>
          <div className="general-thinking-style-block">
            <div className="general-thinking-subhead">
              <span>运行加载样式</span>
              <small>统一用于画板卡片、顶栏与流式执行状态</small>
            </div>
            <div className="general-thinking-style-grid" role="radiogroup" aria-label="运行加载样式">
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

          <SettingRow
            label="减少界面动效"
            description="关闭过渡缩放与呼吸脉冲动画，保持最克制的静态阅读体验"
          >
            <button
              type="button"
              className={`switch ${preferences.reducedMotion ? 'is-on' : ''}`}
              role="switch"
              aria-checked={preferences.reducedMotion}
              aria-label="减少界面动效"
              onClick={() => onChange('reducedMotion', !preferences.reducedMotion)}
            >
              <span />
            </button>
          </SettingRow>
        </PreferenceGroup>

        <PreferenceGroup title="思考强度" summary={THINKING_SLIDER_STYLES.find(item => item.id === preferences.thinkingSliderStyle)?.label} defaultOpen>
          <div className="appearance-subsection">
            <div className="general-thinking-style-block">
              <div className="general-thinking-subhead">
                <span>思考滑块样式</span>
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

        {/* 自定义壁纸（默认折叠，按需展开） */}
        <PreferenceGroup title="自定义壁纸" summary={wallpaperSummary} defaultOpen={Boolean(media)}>
          <SettingRow
            label="桌面背景媒体"
            description={media ? `当前：${media.name}` : '可选：为空间桌面添加图片或视频壁纸'}
          >
            <div className="appearance-inline-actions">
              <button
                type="button"
                className="settings-outline"
                disabled={backgroundBusy}
                onClick={onChooseBackground}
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
                    label="背景浓度"
                    description="壁纸在底层的可见浓度"
                    value={preferences.backgroundOpacity}
                    onChange={(value) => onChange('backgroundOpacity', value)}
                  />
                  <RangeControl
                    id="background-surface-opacity"
                    label="面板不透明度"
                    description="侧边栏、内容区与卡片的遮盖程度"
                    value={preferences.backgroundSurfaceOpacity}
                    onChange={(value) => onChange('backgroundSurfaceOpacity', value)}
                  />
                  <RangeControl
                    id="background-blur"
                    label="背景柔化"
                    description="壁纸高斯模糊柔化程度"
                    value={preferences.backgroundBlur}
                    onChange={(value) => onChange('backgroundBlur', value)}
                  />
                </div>
                <div className="appearance-range-foot">
                  <button
                    type="button"
                    className="settings-outline"
                    onClick={() => {
                      onChange('backgroundOpacity', DEFAULT_PREFERENCES.backgroundOpacity);
                      onChange('backgroundSurfaceOpacity', DEFAULT_PREFERENCES.backgroundSurfaceOpacity);
                      onChange('backgroundBlur', DEFAULT_PREFERENCES.backgroundBlur);
                    }}
                  >
                    恢复默认
                  </button>
                </div>
              </div>
            </div>
          )}
        </PreferenceGroup>
      </div>
    </div>
  );
}

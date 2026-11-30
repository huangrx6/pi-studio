import { useRef, useState, type ReactNode } from 'react';
import { PreferenceGroup, PreferenceRow } from '../../shared/settings/PreferenceGroup';
import { Accordion } from '../../shared/ui/Accordion';
import { LoadingIndicator } from '../../shared/ui/LoadingState';
import { desktopPlatform } from '../../shared/lib/desktop-platform';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import { Select } from '../../shared/ui/Select';
import { Stepper } from '../../shared/ui/Stepper';
import { RangeControl } from '../../shared/ui/RangeControl';
import {
  CHAT_FONT_SIZE_RANGE,
  DEFAULT_PREFERENCES,
  GLOW_PALETTES,
  PALETTE_PRESETS,
  THINKING_SLIDER_PALETTES,
  THINKING_SLIDER_STYLES,
  WELCOME_BACKDROP_STYLES,
  type BackgroundMedia,
  type Preferences,
} from '../../shared/lib/preferences';
import { WelcomeBackdrop } from '../../shared/ui/WelcomeBackdrop';
import { BackgroundMediaPreview } from '../../shell/layout/BackgroundLayer';
import type { ConcreteThinkingLevel, ModelOption, ThinkingLevel } from '../../types/model-types';
import { ThinkingIntensitySlider, ThinkingStyleSwatch } from '../models/ThinkingIntensitySlider';
import { ConversationTitleSettings } from './ConversationTitleSettings';
import { ThemeModePicker } from './ThemeModePicker';
import './styles/general-settings.css';

type Props = {
  preferences: Preferences;
  onChange: <K extends keyof Preferences>(key: K, value: Preferences[K]) => void;
  backgroundBusy: boolean;
  onChooseBackground: () => void;
  onRemoveBackground: () => void;
  onBackgroundUnavailable: (url: string) => void;
  menuBar: { available: boolean; enabled: boolean };
  menuBarBusy: boolean;
  onMenuBarChange: (enabled: boolean) => void;
  models?: ModelOption[];
};

function SettingRow({ label, description, children }: { label: string; description?: string; children: ReactNode }) {
  return <PreferenceRow title={label} description={description} control={children}
    className="general-setting-row" copyClassName="general-setting-label"
    descriptionClassName="general-setting-description" controlClassName="general-setting-control" />;
}

const STEP_DISPLAY_OPTIONS = [
  { value: 'compact', label: '精简' },
  { value: 'standard', label: '标准' },
  { value: 'detailed', label: '详细' },
] as const;

function SegmentedOptions<T extends string>({
  label,
  value,
  options,
  onChange,
  className = '',
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  className?: string;
}) {
  return <div className={`settings-segments ${className}`.trim()} role="group" aria-label={label}>
    {options.map(({ value: option, label: optionLabel }) => (
      <button type="button" key={option} aria-pressed={value === option} onClick={() => onChange(option)}>
        {optionLabel}
      </button>
    ))}
  </div>;
}

function BackgroundAdjustments({ media, initiallyOpen, onUnavailable, children }: {
  media: BackgroundMedia;
  initiallyOpen: boolean;
  onUnavailable: (url: string) => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  return <Accordion className="general-background-settings" open={open}
    onToggle={event => setOpen(event.currentTarget.open)}
    summary={<>
      <span className="general-background-label">调节背景</span>
      <span className="general-background-file">
        <span className="general-background-name" dir="auto" title={media.name}>{media.name}</span>
        <span className="pi-accordion-badge">{media.kind === 'video' ? '视频' : '图片'}</span>
      </span>
    </>}
    summaryClassName="general-background-summary">
    {open && <div className="general-background-adjustments">
      <BackgroundMediaPreview media={media} onError={() => onUnavailable(media.url)} />
      {children}
    </div>}
  </Accordion>;
}

const PREVIEW_THINKING_LEVELS: ThinkingLevel[] = ['off', 'low', 'medium', 'high', 'max'];

/** Preference persistence and native media operations remain owned by App. */
export function GeneralSettings({
  preferences,
  onChange,
  backgroundBusy,
  onChooseBackground,
  onRemoveBackground,
  onBackgroundUnavailable,
  menuBar,
  menuBarBusy,
  onMenuBarChange,
  models,
}: Props) {
  const [previewThinkingLevel, setPreviewThinkingLevel] = useState<ConcreteThinkingLevel>('high');
  const media = preferences.backgroundMedia;
  const defaultChatFontSize = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--text-body'));
  const chatFontSize = preferences.fontSize ?? defaultChatFontSize;
  const initialMediaUrl = useRef(media?.url);
  const windows = desktopPlatform() === 'win32';
  const trayLabel = windows ? '系统托盘图标' : '菜单栏图标';
  const stepDisplay = STEP_DISPLAY_OPTIONS.find(option => option.value === preferences.stepDisplay)?.label ?? '标准';
  const backgroundAdjusted = Boolean(media) && (
    preferences.backgroundOpacity !== DEFAULT_PREFERENCES.backgroundOpacity
    || preferences.backgroundBlur !== DEFAULT_PREFERENCES.backgroundBlur
    || preferences.backgroundSurfaceOpacity !== DEFAULT_PREFERENCES.backgroundSurfaceOpacity
    || preferences.backgroundInsideVisibility !== DEFAULT_PREFERENCES.backgroundInsideVisibility
  );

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
      icon={
        <svg className="general-tuning-mark" viewBox="0 0 32 32" fill="none" stroke="currentColor"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
          <path d="M1 10h18m6 0h6M1 22h6m6 0h18" />
          <rect className="general-tuning-accent" x="19" y="6" width="6" height="8" rx="2.5" />
          <rect x="7" y="18" width="6" height="8" rx="2.5" />
        </svg>
      }
      title="通用"
      meta="调整窗口外观、对话阅读与桌面驻留偏好。"
    />
    <div className="settings-preference-groups general-settings">
      <PreferenceGroup title="外观">
        <ThemeModePicker value={preferences.theme} onChange={value => onChange('theme', value)} />
        <SettingRow label="强调色" description="用于按钮、开关和选中项，亮暗双模式均已校准对比度。">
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
        <SettingRow label="圆角风格" description="应用于卡片、输入框和按钮。">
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
        <SettingRow label="欢迎页氛围" description="用于新聊天与临时聊天欢迎页；启用自定义壁纸时自动柔和避让。">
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
      </PreferenceGroup>

      <PreferenceGroup
        title="工作动效"
        description="智能体运行时给出轻盈的视觉反馈，空闲自动淡出零占用。"
      >
        <SettingRow label="输入框流光边" description="回答生成或工具执行期间沿输入框边缘缓慢流转。">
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
        <SettingRow label="侧栏运行扫光" description="在侧边栏运行中的会话底部呈现柔和扫光提示。">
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
        {(preferences.composerGlow || preferences.sidebarGlow) && (
          <>
            <SettingRow label="流光配色" description="选择克制的运行渐变色板。">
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
      </PreferenceGroup>

      <PreferenceGroup
        title="思考滑块"
        description="自定义模型思考强度滑块的视觉光效与配色，可选择「简洁」关闭特效，或保持默认跟随主题色。"
      >
        <div className="general-thinking-style-block">
          <div className="general-thinking-subhead">
            <span>滑块样式</span>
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
          <SettingRow label="光效配色" description="默认跟随当前主题强调色，也可单独选用渐变色板。">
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
      </PreferenceGroup>

      <PreferenceGroup
        title="背景"
        description="可使用图片或静音循环视频，最大 2 GB。"
        actions={<>
          <button type="button" className="settings-outline" disabled={backgroundBusy} onClick={onChooseBackground}
            title="PNG、JPEG、WebP、GIF、AVIF、MP4、MOV、M4V、WebM。MOV 和 WebM 的播放取决于编码。">
            {backgroundBusy && <LoadingIndicator />}
            {media ? '更换媒体' : '选择媒体'}
          </button>
          {media && (
            <button type="button" className="settings-outline" disabled={backgroundBusy} onClick={onRemoveBackground}>
              移除
            </button>
          )}
        </>}
      >
        {media && (
          <BackgroundAdjustments key={media.url} media={media}
            initiallyOpen={media.url !== initialMediaUrl.current} onUnavailable={onBackgroundUnavailable}>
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
              <div className="general-background-range-foot">
                <button type="button" className="settings-outline" disabled={!backgroundAdjusted} onClick={resetBackgroundAdjustments}>
                  恢复默认
                </button>
              </div>
            </div>
          </BackgroundAdjustments>
        )}
      </PreferenceGroup>

      <PreferenceGroup title="对话" summary={`${chatFontSize} px · ${stepDisplay}步骤`} defaultOpen>
        <SettingRow label="对话字号">
          <Stepper label="字号" value={chatFontSize} {...CHAT_FONT_SIZE_RANGE} unit=" px"
            onChange={(value) => onChange('fontSize', value === defaultChatFontSize ? null : value)} />
        </SettingRow>
        <SettingRow label="工作步骤" description="选择对话中显示多少过程信息。">
          <SegmentedOptions
            label="工作步骤展示"
            value={preferences.stepDisplay}
            onChange={(value) => onChange('stepDisplay', value)}
            options={STEP_DISPLAY_OPTIONS}
          />
        </SettingRow>
        <SettingRow label="步骤收起">
          <Select
            label="工作步骤收起时机"
            value={preferences.stepCollapse}
            onChange={(value) => onChange('stepCollapse', value as Preferences['stepCollapse'])}
            options={[
              { value: 'after-answer', label: '回答结束后' },
              { value: 'keep-open', label: '保持展开' },
              { value: 'manual', label: '手动控制' },
            ]}
          />
        </SettingRow>
        <SettingRow label="代码工作视图" description="显示本轮代码差异与文件变更审阅。">
          <button
            type="button"
            className={`switch ${preferences.showCodeView ? 'is-on' : ''}`}
            role="switch"
            aria-checked={preferences.showCodeView}
            aria-label="显示代码工作视图"
            title={preferences.showCodeView ? '隐藏本轮代码差异' : '显示本轮代码差异'}
            onClick={() => onChange('showCodeView', !preferences.showCodeView)}
          >
            <span />
          </button>
        </SettingRow>
      </PreferenceGroup>

      <ConversationTitleSettings models={models} />

      <PreferenceGroup title="桌面驻留" summary={menuBar.available ? `${trayLabel}${menuBar.enabled ? '已开启' : '已关闭'}` : '当前平台不可用'} defaultOpen>
        <SettingRow
          label={trayLabel}
          description={windows ? '开启后，关闭主窗口会收起到托盘，后台任务可继续运行。' : '在菜单栏显示 Studio 图标，便于快速回到会话。'}
        >
          <button
            type="button"
            className={`switch ${menuBar.enabled ? 'is-on' : ''}`}
            role="switch"
            aria-checked={menuBar.enabled}
            disabled={!menuBar.available || menuBarBusy}
            aria-label={`${menuBar.enabled ? '隐藏' : '显示'}${trayLabel}`}
            title={menuBar.available ? undefined : `当前平台不支持${trayLabel}`}
            onClick={() => onMenuBarChange(!menuBar.enabled)}
          >
            <span />
          </button>
        </SettingRow>
      </PreferenceGroup>
    </div>
  </div>;
}

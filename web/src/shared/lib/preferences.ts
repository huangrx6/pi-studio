/**
 * 渲染进程的偏好设置：类型、默认值、localStorage 持久化与主题解析。
 *
 * 状态流：App 用 useState 持有 Preferences；偏好变化时统一调用
 * savePreferences + setActivePreferences，并把主题、字号、圆角写成 CSS 变量。
 * 非 React 树里的代码（例如 Markdown 的链接渲染器）通过 getActivePreferences()
 * 读取同一份最新值，避免层层传 props。
 *
 * 与主进程的关系：本文件只写 localStorage，不直接走 IPC；原生窗口主题由 App
 * 调用 `window.piApi.setAppearance` 同步给 electron 主进程（见 App.tsx 的偏好 effect）。
 */

import { normalizeAppearanceOverrides, type AppearanceOverrides } from './extension-appearance.ts';
import { applyWindowTheme } from './theme-transition.ts';

/** 主题偏好；system 表示跟随 macOS 外观。 */
export type ThemePreference = 'light' | 'dark' | 'system';
/** ID 用于主窗口和菜单栏的持久化偏好。更新色板时沿用已有 ID。 */
export const PALETTE_PRESETS = [
  { id: 'ocean', label: '海蓝', description: '清澈沉稳的海蓝色' },
  { id: 'teal', label: '松青', description: '冷冽通透的松石青' },
  { id: 'jade', label: '翠绿', description: '沉静耐看的翡翠绿' },
  { id: 'gold', label: '琥珀', description: '温润内敛的古铜金' },
  { id: 'amber', label: '珊瑚', description: '带橙调的暖珊瑚红' },
  { id: 'rose', label: '绯樱', description: '柔雅克制的玫瑰绯红' },
  { id: 'berry', label: '鸢尾', description: '带蓝调的冷艳鸢尾紫' },
  { id: 'slate', label: '钛灰', description: '极简无彩感的石墨钛灰' },
] as const;
export type PalettePreference = typeof PALETTE_PRESETS[number]['id'];
/** 工作步骤（工具调用/思考）的展示密度。 */
export type StepDisplay = 'compact' | 'standard' | 'detailed';
/** 工作步骤的自动收起时机。 */
export type StepCollapse = 'after-answer' | 'keep-open' | 'manual';
/** 对话内网页链接的打开方式：系统浏览器或应用内窗口。 */
export type LinkPreference = 'external' | 'window';
/** 会话进展浮卡的默认展示状态：隐藏 / 收起为胶囊 / 展开。 */
export type InspectorDefaultMode = 'hidden' | 'compact' | 'expanded';
export type ExtensionPlacement = 'header' | 'above' | 'below' | 'statusbar' | 'hidden';
/** 全局圆角风格，映射到 RADIUS_PRESETS。 */
export type RadiusStyle = 'square' | 'compact' | 'standard' | 'soft';
/** 工作流光配色：跟随主题强调色及 7 套独立校准的高清渐变色板。 */
export const GLOW_PALETTES = [
  { id: 'accent', label: '主题色', description: '跟随当前强调色，最克制耐看' },
  { id: 'aurora', label: '极光青紫', description: '晴空冰蓝、冷翠青与星云淡紫的北极光渐层' },
  { id: 'glacier', label: '霜蓝月白', description: '冷湛蓝过渡到清澈月白的霜雪冷光' },
  { id: 'emerald', label: '翡翠流萤', description: '通透翠绿与嫩玉萤光的清新自然光晕' },
  { id: 'warm', label: '鎏金落日', description: '琥珀金、暖橘与香槟高光的温润暖光' },
  { id: 'sakura', label: '浅樱蜜桃', description: '浅樱粉过渡到柔和蜜桃奶油的轻盈粉调' },
  { id: 'dusk', label: '深空电紫', description: '深空靛蓝、电光紫罗兰与星云品红的夜幕流光' },
  { id: 'prism', label: '星云幻彩', description: '天青、星紫与晚霞珊瑚交织的丝滑虹光' },
] as const;
export type GlowPalette = typeof GLOW_PALETTES[number]['id'];
/** 思考强度滑块视觉样式：简洁（无特效）+ 9 种 MetalForge 风格光效。 */
export const THINKING_SLIDER_STYLES = [
  { id: 'none', label: '简洁', description: '关闭光效，采用原生纯色进度条' },
  { id: 'bands', label: '阶梯光带', description: '9 条错落金属光带，前缘锐利高光与分层残影' },
  { id: 'threads', label: '纤光丝束', description: '高密度水平光纤丝束，针状错落锐利锋面' },
  { id: 'hex', label: '蜂巢矩阵', description: '六边形蜂巢光学点阵，前缘高能脉动衰减' },
  { id: 'diamond', label: '棋盘光砖', description: '交错菱格光砖阵列，逐块呼吸渐灭' },
  { id: 'drops', label: '微粒雨滴', description: '像素微粒雨阵，前缘自然稀薄散射' },
  { id: 'grain', label: '星尘颗粒', description: '细腻雾化星尘颗粒云，柔滑溶入暗槽' },
  { id: 'slosh', label: '液态弧波', description: '饱满弧面液态光幕，前缘柔和曲面折射' },
  { id: 'spring', label: '柔波曲线', description: '多峰弹性柔波光墙，切换档位顺滑摇曳' },
  { id: 'smoke', label: '轻烟流雾', description: '丝绒光雾与飘散烟缕，边缘柔和扩散' },
] as const;
export type ThinkingSliderStyle = typeof THINKING_SLIDER_STYLES[number]['id'];
/** 思考强度滑块配色：默认跟随主题，亦可跟随工作流光或指定专属色板。 */
export const THINKING_SLIDER_PALETTES = [
  { id: 'theme', label: '跟随主题', description: '默认不单独配色，随界面强调色实时变化' },
  { id: 'glow', label: '跟随流光', description: '与工作流光配色保持一致' },
  { id: 'aurora', label: '极光青紫', description: '晴空冰蓝 × 冷翠青 × 星云淡紫' },
  { id: 'glacier', label: '霜蓝月白', description: '冷湛蓝与清澈月白霜光' },
  { id: 'emerald', label: '翡翠流萤', description: '通透翠绿与微光萤绿' },
  { id: 'warm', label: '鎏金落日', description: '琥珀金、暖橘与香槟高光' },
  { id: 'sakura', label: '浅樱蜜桃', description: '浅樱粉与柔和蜜桃奶油光' },
  { id: 'dusk', label: '深空电紫', description: '深空靛蓝、电光紫与品红高光' },
  { id: 'prism', label: '星云幻彩', description: '天青 × 星紫 × 晚霞珊瑚丝滑虹光' },
  { id: 'mono', label: '钛银单色', description: '无彩感高级冷银金属单色' },
] as const;
export type ThinkingSliderPalette = typeof THINKING_SLIDER_PALETTES[number]['id'];
/** 全局画布风格：纯代码驱动的双风格体系，零内置场景大图。 */
export const CANVAS_STYLES = [
  { id: 'sketch', label: '手绘白板', description: '点阵纸、手绘连线和便签' },
  { id: 'minimal', label: '极简工程', description: '纯色画布和清晰的细线边框' },
] as const;
export type CanvasStyle = typeof CANVAS_STYLES[number]['id'];
/** 全局视觉风格：保留类型兼容；新界面统一消费 canvasStyle。 */
export const VISUAL_STYLES = [
  { id: 'sculpture', label: '3D 雕塑风', description: '黑曜石钛金属与磨砂水晶工业雕塑，端正克制' },
  { id: 'pop3d', label: '粗描边潮酷风', description: '粗黑描边、实心 3D 挤出底厚与高对比色块，启动页同款潮流质感' },
] as const;
export type VisualStyle = typeof VISUAL_STYLES[number]['id'];
/** 回复处理中的实时加载指示样式：默认微点阵波浪，可在外观设置中自由切换。 */
export const LIVE_INDICATOR_STYLES = [
  { id: 'matrix', label: '微点阵波浪', description: '3×3 精密像素点阵沿对角线柔光流转，极客终端质感' },
  { id: 'spark', label: '四芒微星', description: '锐利内凹四芒星与卫星微点缓慢呼吸，原生 AI 思考感' },
  { id: 'orbit', label: '双星斜轨', description: '倾角椭圆细轨与一明一暗双核交错穿梭，灵动立体' },
  { id: 'bars', label: '律动竖条', description: '4 根极细圆角条居中对称呼吸起伏，克制仪器风' },
  { id: 'beam', label: '流光胶囊', description: '微缩蓝光束在暗槽内往返滑行，呼应输入框流光边' },
  { id: 'ring', label: '极细微弧', description: '极淡静态底环与渐隐尾迹弧线匀速旋转，经典克制' },
] as const;
export type LiveIndicatorStyle = typeof LIVE_INDICATOR_STYLES[number]['id'];
/** 欢迎页氛围背景风格：微光点阵 / 丝绸光纹 / 穹顶光幕 / 流动暗光 / 极简纯色。 */
export const WELCOME_BACKDROP_STYLES = [
  { id: 'spotlight', label: '微光点阵', description: '活体呼吸点阵叠加指针磁吸微膨胀与主题柔光，精致极客感' },
  { id: 'waves', label: '丝绸光纹', description: '多层极细发光丝带在背景轻盈律动，通透克制的 AI 氛围' },
  { id: 'aurora', label: '穹顶光幕', description: '建筑感弧光地平线与天顶柔光垂幕，静谧省电且耐看' },
  { id: 'shader', label: '流动暗光', description: 'WebGL 活体流雾与柔和主题光晕，随指针轻柔牵引' },
  { id: 'minimal', label: '极简纯色', description: '关闭氛围背景，仅保留纯色画布与问候语' },
] as const;
export type WelcomeBackdropStyle = typeof WELCOME_BACKDROP_STYLES[number]['id'];
/** 输入框上方与内部联动的氛围动效风格：关闭 / 飘雪 / 樱花 / 细雨。 */
export const COMPOSER_ATMOSPHERE_STYLES = [
  { id: 'off', label: '关闭', hideLabel: '', description: '不显示输入框氛围动效，保持纯粹克制' },
  { id: 'snow', label: '飘雪', hideLabel: '隐藏飘雪', description: '轻雪飘落，框沿堆起柔和起伏的薄雪' },
  { id: 'sakura', label: '樱花', hideLabel: '隐藏樱花', description: '薄透的樱瓣缓缓翻面，淡粉色光影落在框沿' },
  { id: 'rain', label: '细雨', hideLabel: '隐藏细雨', description: '细雨斜落，水面折光随涟漪向两侧散开' },
] as const;
export type ComposerAtmosphereStyle = typeof COMPOSER_ATMOSPHERE_STYLES[number]['id'];
/** 全局 Toast 提示的展示位置。 */
export const TOAST_POSITIONS = [
  { id: 'bottom-right', label: '右下角' },
  { id: 'top-right', label: '右上角' },
  { id: 'bottom-center', label: '底部居中' },
  { id: 'top-center', label: '顶部居中' },
] as const;
export type ToastPosition = typeof TOAST_POSITIONS[number]['id'];

/** 可安全调整的阅读与内容字号角色：避免修改固定高度控件、导航与标注导致界面错位。 */
export type TypographyRole = 'body' | 'code' | 'description';

export type TypographySizes = Record<TypographyRole, number>;

export const TYPOGRAPHY_ROLES: readonly {
  id: TypographyRole;
  cssVar: `--text-${TypographyRole}`;
  label: string;
  description: string;
  defaultSize: number;
  min: number;
  max: number;
}[] = [
  { id: 'body', cssVar: '--text-body', label: '正文与对话', description: '对话内容、输入框与文档正文默认字号', defaultSize: 14, min: 12, max: 18 },
  { id: 'code', cssVar: '--text-code', label: '代码与等宽', description: '代码块、行内代码、源码视图与结构化日志', defaultSize: 12, min: 11, max: 16 },
  { id: 'description', cssVar: '--text-description', label: '说明与摘要', description: '设置说明、辅助提示与卡片摘要文字', defaultSize: 11, min: 11, max: 13 },
] as const;

/** 由系统锁定的结构性字号，仅用于通用设置展示，确保固定高度控件与对齐结构稳定。 */
export const LOCKED_TYPOGRAPHY_ROLES = [
  { id: 'title', label: '页面标题', size: 21 },
  { id: 'heading', label: '区块标题', size: 17 },
  { id: 'subtitle', label: '小标题', size: 15 },
  { id: 'label', label: '控件与导航', size: 12 },
  { id: 'caption', label: '标注与时间', size: 10 },
] as const;

export const DEFAULT_TYPOGRAPHY: TypographySizes = {
  body: 14,
  code: 12,
  description: 11,
};

export const TYPOGRAPHY_PRESETS: readonly {
  id: 'compact' | 'standard' | 'comfortable';
  label: string;
  sizes: TypographySizes;
}[] = [
  {
    id: 'compact',
    label: '紧凑',
    sizes: { body: 13, code: 11, description: 11 },
  },
  {
    id: 'standard',
    label: '标准',
    sizes: { ...DEFAULT_TYPOGRAPHY },
  },
  {
    id: 'comfortable',
    label: '舒适',
    sizes: { body: 16, code: 13, description: 12 },
  },
] as const;

export type TypographyPresetId = typeof TYPOGRAPHY_PRESETS[number]['id'];

export function matchTypographyPreset(sizes: TypographySizes): TypographyPresetId | null {
  for (const preset of TYPOGRAPHY_PRESETS) {
    if (TYPOGRAPHY_ROLES.every((role) => sizes[role.id] === preset.sizes[role.id])) {
      return preset.id;
    }
  }
  return null;
}

/** 终端光标形状。 */
export type TerminalCursorStyle = 'bar' | 'block' | 'underline';
/** 终端背景来源：跟随主题 / 跟随界面明暗 / 自定义纯色。 */
export type TerminalBackgroundMode = 'theme' | 'system' | 'custom';
/** 终端右键行为：弹出菜单 / 有选区复制无选区粘贴 / 直接粘贴。 */
export type TerminalRightClickBehavior = 'menu' | 'copy-paste' | 'paste';
/** 终端响铃提示方式。 */
export type TerminalBellStyle = 'none' | 'visual' | 'sound';
/** 终端内边距密度。 */
export type TerminalPadding = 'compact' | 'comfortable';
/** 终端 GPU 渲染加速模式。 */
export type TerminalGpuAcceleration = 'auto' | 'on' | 'off';
/** 终端最小对比度模式。 */
export type TerminalContrastMode = 'auto' | 'off' | 'custom';
/** 终端深浅主题模式：跟随应用明暗 / 始终深色主题 / 始终浅色主题。 */
export type TerminalThemeMode = 'follow' | 'dark' | 'light';
/** macOS Option 作为 Alt/Meta 的按键策略。 */
export type TerminalMacOptionMode = 'auto' | 'both' | 'left' | 'right' | 'off';
/** 用户从 Warp YAML / Ghostty / JSON 导入的自定义终端主题。 */
export type CustomTerminalTheme = {
  id: string;
  label: string;
  tone: 'dark' | 'light';
  colors: Record<string, string>;
};
export const DEFAULT_TERMINAL_WORD_SEPARATOR = " ()[]{}'\",;`─‘’“”|";
/** 由主进程复制到应用私有目录的背景媒体。 */
export type BackgroundMedia = {
  kind: 'image' | 'video';
  url: string;
  name: string;
  mime: string;
  bytes: number;
};

import { DEFAULT_SHORTCUTS, normalizeShortcuts } from './shortcuts.ts';

export type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem'>;

/** 用户可调整的全部偏好。 */
export type Preferences = {
  schemaVersion: 1;
  /** 主题偏好。 */
  theme: ThemePreference;
  /** 全局配色方案；只改变品牌强调色，不改变中性背景与语义状态色。 */
  palette: PalettePreference;
  /** 全局语义字号表（px）；对应 typography.css 的 --text-* 令牌。 */
  typography: TypographySizes;
  /** 全局界面字体族；空串表示跟随系统默认无衬线字体栈。 */
  uiFontFamily: string;
  /** 全局代码与等宽字体族；空串表示跟随系统默认等宽字体栈。 */
  codeFontFamily: string;
  /** 用户界面缩放百分比（75–150，默认 100）。 */
  uiZoom: number;
  /** null 跟随全局正文字号，数字是用户选择的对话字号（px）。 */
  fontSize: number | null;
  /** 终端字号（px），独立于对话正文；终端需要比正文更紧凑的等宽排版。 */
  terminalFontSize: number;
  /** 终端配色主题 id；studio 表示跟随界面明暗（兼容旧版单主题）。 */
  terminalTheme: string;
  /** 终端深浅主题模式：follow 随应用切换深/浅主题，dark/light 固定采用对应主题。 */
  terminalThemeMode: TerminalThemeMode;
  /** 深色模式下使用的终端主题 id。 */
  terminalDarkTheme: string;
  /** 浅色模式下使用的终端主题 id。 */
  terminalLightTheme: string;
  /** 已导入的自定义终端主题表（Warp YAML / Ghostty / JSON）。 */
  terminalCustomThemes: Record<string, CustomTerminalTheme>;
  /** 终端背景模式：跟随所选主题、跟随界面明暗或使用自定义纯色。 */
  terminalBackgroundMode: TerminalBackgroundMode;
  /** 自定义终端背景色（#rrggbb），仅在 terminalBackgroundMode === 'custom' 时生效。 */
  terminalCustomBackground: string;
  /** 终端 GPU 加速模式（WebGL / DOM 回退）。 */
  terminalGpuAcceleration: TerminalGpuAcceleration;
  /** 终端最小色彩对比度模式。 */
  terminalContrastMode: TerminalContrastMode;
  /** 自定义最小色彩对比度比例（1–21）。 */
  terminalContrastRatio: number;
  /** 是否启用编程字体连字（Ligatures）。 */
  terminalFontLigatures: boolean;
  /** 终端字体族；空串表示跟随系统的等宽字体栈。 */
  terminalFontFamily: string;
  /** 终端行高倍数。 */
  terminalLineHeight: number;
  /** 终端光标形状。 */
  terminalCursorStyle: TerminalCursorStyle;
  /** 终端光标是否闪烁。 */
  terminalCursorBlink: boolean;
  /** 终端字间距（px）。 */
  terminalLetterSpacing: number;
  /** 终端内边距密度。 */
  terminalPadding: TerminalPadding;
  /** 普通滚轮速度倍率（0.5–5）。 */
  terminalScrollSensitivity: number;
  /** 按住修饰键快速滚动时的倍率（1–10）。 */
  terminalFastScrollSensitivity: number;
  /** 平滑滚动动画时长（0–250 ms，0 为即时滚动）。 */
  terminalSmoothScrollDuration: number;
  /** 键盘输入时自动滚动到底部。 */
  terminalScrollOnUserInput: boolean;
  /** 鼠标悬停在终端区域上时自动聚焦。 */
  terminalFocusFollowsMouse: boolean;
  /** 允许终端 TUI 应用通过 OSC 52 写入系统剪贴板。 */
  terminalAllowOsc52Clipboard: boolean;
  /** 是否在划选文本后自动复制到剪贴板。 */
  terminalCopyOnSelect: boolean;
  /** 终端右键行为。 */
  terminalRightClickBehavior: TerminalRightClickBehavior;
  /** macOS 上是否将 Option 键映射为 Meta 键（与 terminalMacOptionMode 保持同步）。 */
  terminalMacOptionIsMeta: boolean;
  /** macOS Option 作为 Alt/Meta 的按键范围。 */
  terminalMacOptionMode: TerminalMacOptionMode;
  /** 多行或长文本粘贴前是否弹出确认框。 */
  terminalConfirmMultiLinePaste: boolean;
  /** 终端滚屏回溯行数。 */
  terminalScrollback: number;
  /** 双击选词时的单词分隔符集合。 */
  terminalWordSeparator: string;
  /** 允许同时运行的最大本地终端数量。 */
  terminalMaxSessions: number;
  /** 终端响铃提示方式。 */
  terminalBellStyle: TerminalBellStyle;
  /** 自定义默认 Shell 路径；空串表示跟随系统默认。 */
  terminalShellPath: string;
  /** 自定义 Shell 附加启动参数。 */
  terminalShellArgs: string;
  /** 自定义附加环境变量（新开终端时注入）。 */
  terminalEnvVars: Record<string, string>;
  /** 是否给终端注入 OSC 133 shell 集成（支持 zsh / bash / fish）。 */
  terminalShellIntegration: boolean;
  /** 步骤展示密度。 */
  stepDisplay: StepDisplay;
  /** 步骤收起时机。 */
  stepCollapse: StepCollapse;
  /** 是否展示「代码工作视图」文件清单。 */
  showCodeView: boolean;
  /** 打开会话时右上角会话进展浮卡的默认状态。 */
  inspectorDefaultMode: InspectorDefaultMode;
  gitDiffLayout: 'auto' | 'unified' | 'split';
  gitDiffWrap: boolean;
  usageIncludeRemovedProjects: boolean;
  /** 网页链接打开方式。 */
  linkOpen: LinkPreference;
  /** 全局 Toast 提示位置。 */
  toastPosition: ToastPosition;
  /** 圆角风格。 */
  radiusStyle: RadiusStyle;
  /** 智能体工作时输入框是否显示微光流光边。 */
  composerGlow: boolean;
  /** 输入框上方与内部联动的氛围动效风格（关闭 / 飘雪 / 樱花 / 萤火虫 / 细雨 / 极光）。 */
  composerAtmosphere: ComposerAtmosphereStyle;
  /** 侧栏运行中会话是否显示底部柔扫光。 */
  sidebarGlow: boolean;
  /** 工作流光配色。 */
  glowPalette: GlowPalette;
  /** 思考强度滑块视觉风格；none 表示简洁无特效。 */
  thinkingSliderStyle: ThinkingSliderStyle;
  /** 思考强度滑块配色；theme 表示默认跟随主题强调色。 */
  thinkingSliderPalette: ThinkingSliderPalette;
  /** 全局画布风格：手绘白板（sketch）或极简工程（minimal）。 */
  canvasStyle: CanvasStyle;
  /** 是否减少界面装饰与过渡动效。 */
  reducedMotion: boolean;
  /** 全局视觉风格（历史兼容字段，新界面统一使用 canvasStyle）。 */
  visualStyle: VisualStyle;
  /** 回复处理中的实时加载指示样式。 */
  liveIndicatorStyle: LiveIndicatorStyle;
  /** 新聊天与临时聊天欢迎页的氛围背景风格。 */
  welcomeBackdrop: WelcomeBackdropStyle;
  /** 当前背景媒体；null 表示使用纯色背景。 */
  backgroundMedia: BackgroundMedia | null;
  /** 背景媒体自身可见度，0–100。 */
  backgroundOpacity: number;
  /** 背景媒体柔化强度，0–100%；渲染时映射为有上限的模糊像素值。 */
  backgroundBlur: number;
  /** 窗口四周留白的壁纸遮罩强度，0–100%。 */
  backgroundSurfaceOpacity: number;
  /** 窗口内的壁纸可见度，0–100；0 表示窗口内完全用纯色，只在四周留白看到壁纸。 */
  backgroundInsideVisibility: number;
  /** 可配置的快捷键：动作 id → 规范化的按键组合。 */
  shortcuts: Record<string, string>;
  /** 扩展落点偏好：panel contribution id → 落点；缺省时采用该摘要的默认位置。 */
  extensionPlacements: Record<string, ExtensionPlacement>;
  extensionAppearances: AppearanceOverrides;
};

export type GitDiffPreferences = Pick<Preferences, 'gitDiffLayout' | 'gitDiffWrap'>;

/** localStorage 键名；改动会导致旧用户偏好失效，需谨慎。 */
const STORAGE_KEY = 'pi-studio:preferences';
export const CHAT_FONT_SIZE_RANGE = { min: 10, max: 20 } as const;

/** 首次启动或存储损坏时使用的默认偏好。 */
export const DEFAULT_PREFERENCES: Preferences = {
  schemaVersion: 1,
  theme: 'light',
  palette: 'ocean',
  typography: { ...DEFAULT_TYPOGRAPHY },
  uiFontFamily: '',
  codeFontFamily: '',
  uiZoom: 100,
  fontSize: null,
  terminalFontSize: 12,
  terminalTheme: 'studio',
  terminalThemeMode: 'follow',
  terminalDarkTheme: 'studio',
  terminalLightTheme: 'studio',
  terminalCustomThemes: {},
  terminalBackgroundMode: 'theme',
  terminalCustomBackground: '',
  terminalGpuAcceleration: 'auto',
  terminalContrastMode: 'auto',
  terminalContrastRatio: 4.5,
  terminalFontLigatures: true,
  terminalFontFamily: '',
  terminalLineHeight: 1.25,
  terminalCursorStyle: 'bar',
  terminalCursorBlink: true,
  terminalLetterSpacing: 0,
  terminalPadding: 'comfortable',
  terminalScrollSensitivity: 1,
  terminalFastScrollSensitivity: 5,
  terminalSmoothScrollDuration: 0,
  terminalScrollOnUserInput: true,
  terminalFocusFollowsMouse: false,
  terminalAllowOsc52Clipboard: true,
  terminalCopyOnSelect: false,
  terminalRightClickBehavior: 'menu',
  terminalMacOptionIsMeta: true,
  terminalMacOptionMode: 'auto',
  terminalConfirmMultiLinePaste: true,
  terminalScrollback: 10_000,
  terminalWordSeparator: DEFAULT_TERMINAL_WORD_SEPARATOR,
  terminalMaxSessions: 16,
  terminalBellStyle: 'none',
  terminalShellPath: '',
  terminalShellArgs: '',
  terminalEnvVars: {},
  terminalShellIntegration: false,
  stepDisplay: 'standard',
  stepCollapse: 'after-answer',
  showCodeView: false,
  inspectorDefaultMode: 'compact',
  gitDiffLayout: 'auto',
  gitDiffWrap: false,
  usageIncludeRemovedProjects: true,
  linkOpen: 'external',
  toastPosition: 'bottom-right',
  radiusStyle: 'standard',
  canvasStyle: 'sketch',
  reducedMotion: false,
  composerGlow: false,
  composerAtmosphere: 'off',
  sidebarGlow: false,
  glowPalette: 'accent',
  thinkingSliderStyle: 'none',
  thinkingSliderPalette: 'theme',
  visualStyle: 'sculpture',
  liveIndicatorStyle: 'matrix',
  welcomeBackdrop: 'minimal',
  backgroundMedia: null,
  backgroundOpacity: 68,
  backgroundBlur: 0,
  backgroundSurfaceOpacity: 76,
  backgroundInsideVisibility: 8,
  shortcuts: { ...DEFAULT_SHORTCUTS },
  extensionPlacements: {},
  extensionAppearances: {},
};

const THEMES = new Set<ThemePreference>(['light', 'dark', 'system']);
const STEP_DISPLAYS = new Set<StepDisplay>(['compact', 'standard', 'detailed']);
const STEP_COLLAPSES = new Set<StepCollapse>(['after-answer', 'keep-open', 'manual']);
const INSPECTOR_DEFAULT_MODES = new Set<InspectorDefaultMode>(['hidden', 'compact', 'expanded']);
const LINK_PREFERENCES = new Set<LinkPreference>(['external', 'window']);
const TOAST_POSITION_IDS = new Set<ToastPosition>(TOAST_POSITIONS.map((item) => item.id));
const RADIUS_STYLES = new Set<RadiusStyle>(['square', 'compact', 'standard', 'soft']);
const GLOW_PALETTE_IDS = new Set<GlowPalette>(GLOW_PALETTES.map((item) => item.id));
const THINKING_SLIDER_STYLE_IDS = new Set<ThinkingSliderStyle>(THINKING_SLIDER_STYLES.map((item) => item.id));
const THINKING_SLIDER_PALETTE_IDS = new Set<ThinkingSliderPalette>(THINKING_SLIDER_PALETTES.map((item) => item.id));
const CANVAS_STYLE_IDS = new Set<CanvasStyle>(CANVAS_STYLES.map((item) => item.id));
const VISUAL_STYLE_IDS = new Set<VisualStyle>(VISUAL_STYLES.map((item) => item.id));
const LIVE_INDICATOR_STYLE_IDS = new Set<LiveIndicatorStyle>(LIVE_INDICATOR_STYLES.map((item) => item.id));
const WELCOME_BACKDROP_STYLE_IDS = new Set<WelcomeBackdropStyle>(WELCOME_BACKDROP_STYLES.map((item) => item.id));
const COMPOSER_ATMOSPHERE_STYLE_IDS = new Set<ComposerAtmosphereStyle>(COMPOSER_ATMOSPHERE_STYLES.map((item) => item.id));
const EXTENSION_PLACEMENTS = new Set<ExtensionPlacement>(['header', 'above', 'below', 'statusbar', 'hidden']);
const TERMINAL_CURSOR_STYLES = new Set<TerminalCursorStyle>(['bar', 'block', 'underline']);
const TERMINAL_BACKGROUND_MODES = new Set<TerminalBackgroundMode>(['theme', 'system', 'custom']);
const TERMINAL_RIGHT_CLICK_BEHAVIORS = new Set<TerminalRightClickBehavior>(['menu', 'copy-paste', 'paste']);
const TERMINAL_BELL_STYLES = new Set<TerminalBellStyle>(['none', 'visual', 'sound']);
const TERMINAL_PADDINGS = new Set<TerminalPadding>(['compact', 'comfortable']);
const TERMINAL_GPU_MODES = new Set<TerminalGpuAcceleration>(['auto', 'on', 'off']);
const TERMINAL_CONTRAST_MODES = new Set<TerminalContrastMode>(['auto', 'off', 'custom']);
const TERMINAL_THEME_MODES = new Set<TerminalThemeMode>(['follow', 'dark', 'light']);
const TERMINAL_MAC_OPTION_MODES = new Set<TerminalMacOptionMode>(['auto', 'both', 'left', 'right', 'off']);
const MAX_MEDIA_FIELD_LENGTH = 4_096;

function normalizeCustomTerminalThemes(value: unknown): Record<string, CustomTerminalTheme> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result: Record<string, CustomTerminalTheme> = {};
  let count = 0;
  for (const [rawId, rawTheme] of Object.entries(value as Record<string, unknown>)) {
    if (count >= 40) break;
    if (!rawTheme || typeof rawTheme !== 'object' || Array.isArray(rawTheme)) continue;
    const item = rawTheme as Partial<CustomTerminalTheme>;
    const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim().slice(0, 64) : rawId.trim().slice(0, 64);
    const label = typeof item.label === 'string' && item.label.trim() ? item.label.trim().slice(0, 64) : '';
    const tone = item.tone === 'light' || item.tone === 'dark' ? item.tone : 'dark';
    if (!id || !label || !item.colors || typeof item.colors !== 'object' || Array.isArray(item.colors)) continue;
    const colors: Record<string, string> = {};
    for (const [ck, cv] of Object.entries(item.colors)) {
      const hex = normalizeTerminalCustomBackground(cv);
      if (hex && ck.length <= 32) colors[ck] = hex;
    }
    if (!colors.background || !colors.foreground) continue;
    result[id] = { id, label, tone, colors };
    count += 1;
  }
  return result;
}

function normalizeTerminalEnvVars(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result: Record<string, string> = {};
  let count = 0;
  for (const [rawKey, rawValue] of Object.entries(value as Record<string, unknown>)) {
    if (count >= 64) break;
    const key = rawKey.trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key)) continue;
    if (typeof rawValue !== 'string') continue;
    result[key] = rawValue.slice(0, 4_096);
    count += 1;
  }
  return result;
}

function normalizeTerminalCustomBackground(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim().toLowerCase();
  if (/^#[\da-f]{6}$/.test(trimmed)) return trimmed;
  if (/^#[\da-f]{3}$/.test(trimmed)) {
    return `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`;
  }
  return '';
}

function normalizeTypography(value: unknown): TypographySizes {
  const source = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Partial<Record<TypographyRole, unknown>>
    : {};
  const result = { ...DEFAULT_TYPOGRAPHY };
  for (const role of TYPOGRAPHY_ROLES) {
    result[role.id] = clampNumber(source[role.id], role.defaultSize, role.min, role.max);
  }
  return result;
}

function cloneDefaults(): Preferences {
  return {
    ...DEFAULT_PREFERENCES,
    typography: { ...DEFAULT_TYPOGRAPHY },
    shortcuts: { ...DEFAULT_SHORTCUTS },
  };
}

function clampNumber<T extends number | null>(
  value: unknown,
  fallback: T,
  min: number,
  max: number,
): number | T {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** 保留两位小数：行高这类步进不是整数的偏好不能四舍五入到整数。 */
function clampDecimal(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value * 100) / 100));
}

function normalizePalette(value: unknown): PalettePreference {
  return PALETTE_PRESETS.some((preset) => preset.id === value)
    ? value as PalettePreference
    : DEFAULT_PREFERENCES.palette;
}

function normalizeBackgroundMedia(value: unknown): BackgroundMedia | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const media = value as Partial<BackgroundMedia>;
  if (media.kind !== 'image' && media.kind !== 'video') return null;
  const url = typeof media.url === 'string' ? media.url.trim() : '';
  const name = typeof media.name === 'string' ? media.name.trim() : '';
  const mime = typeof media.mime === 'string' ? media.mime.trim() : '';
  if (
    !url
    || url.length > MAX_MEDIA_FIELD_LENGTH
    || !url.startsWith('pi-media://background/')
    || !name
    || name.length > MAX_MEDIA_FIELD_LENGTH
    || !mime
    || mime.length > MAX_MEDIA_FIELD_LENGTH
  ) return null;
  const bytes = typeof media.bytes === 'number'
    && Number.isSafeInteger(media.bytes)
    && media.bytes >= 0
    ? media.bytes
    : 0;
  return {
    kind: media.kind,
    url,
    name,
    mime,
    bytes,
  };
}

/** Validate every persisted field and return a fresh JSON-safe preference object. */
export function normalizePreferences(value: unknown): Preferences {
  const source = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Partial<Preferences>
    : {};
  return {
    schemaVersion: 1,
    theme: THEMES.has(source.theme as ThemePreference)
      ? source.theme as ThemePreference
      : DEFAULT_PREFERENCES.theme,
    palette: normalizePalette(source.palette),
    typography: normalizeTypography(source.typography),
    uiFontFamily: typeof source.uiFontFamily === 'string' && source.uiFontFamily.length <= 120
      ? source.uiFontFamily.trim()
      : DEFAULT_PREFERENCES.uiFontFamily,
    codeFontFamily: typeof source.codeFontFamily === 'string' && source.codeFontFamily.length <= 120
      ? source.codeFontFamily.trim()
      : DEFAULT_PREFERENCES.codeFontFamily,
    uiZoom: clampNumber(source.uiZoom, DEFAULT_PREFERENCES.uiZoom, 75, 150),
    // 旧版启动时会把默认的 15 px 一并保存。迁移一次后，用户仍可显式选回 15。
    fontSize: source.schemaVersion === undefined && source.fontSize === 15
      ? null : clampNumber(source.fontSize, null, CHAT_FONT_SIZE_RANGE.min, CHAT_FONT_SIZE_RANGE.max),
    terminalFontSize: clampNumber(
      source.terminalFontSize,
      DEFAULT_PREFERENCES.terminalFontSize,
      11,
      20,
    ),
    terminalTheme: typeof source.terminalTheme === 'string' && source.terminalTheme.length <= 64
      ? source.terminalTheme
      : DEFAULT_PREFERENCES.terminalTheme,
    terminalThemeMode: TERMINAL_THEME_MODES.has(source.terminalThemeMode as TerminalThemeMode)
      ? source.terminalThemeMode as TerminalThemeMode
      : DEFAULT_PREFERENCES.terminalThemeMode,
    terminalDarkTheme: typeof source.terminalDarkTheme === 'string' && source.terminalDarkTheme.length <= 64
      ? source.terminalDarkTheme
      : (typeof source.terminalTheme === 'string' && source.terminalTheme.length <= 64
        ? source.terminalTheme
        : DEFAULT_PREFERENCES.terminalDarkTheme),
    terminalLightTheme: typeof source.terminalLightTheme === 'string' && source.terminalLightTheme.length <= 64
      ? source.terminalLightTheme
      : DEFAULT_PREFERENCES.terminalLightTheme,
    terminalCustomThemes: normalizeCustomTerminalThemes(source.terminalCustomThemes),
    terminalBackgroundMode: TERMINAL_BACKGROUND_MODES.has(source.terminalBackgroundMode as TerminalBackgroundMode)
      ? source.terminalBackgroundMode as TerminalBackgroundMode
      : DEFAULT_PREFERENCES.terminalBackgroundMode,
    terminalCustomBackground: normalizeTerminalCustomBackground(source.terminalCustomBackground),
    terminalGpuAcceleration: TERMINAL_GPU_MODES.has(source.terminalGpuAcceleration as TerminalGpuAcceleration)
      ? source.terminalGpuAcceleration as TerminalGpuAcceleration
      : DEFAULT_PREFERENCES.terminalGpuAcceleration,
    terminalContrastMode: TERMINAL_CONTRAST_MODES.has(source.terminalContrastMode as TerminalContrastMode)
      ? source.terminalContrastMode as TerminalContrastMode
      : DEFAULT_PREFERENCES.terminalContrastMode,
    terminalContrastRatio: clampDecimal(
      source.terminalContrastRatio,
      DEFAULT_PREFERENCES.terminalContrastRatio,
      1,
      21,
    ),
    terminalFontLigatures: typeof source.terminalFontLigatures === 'boolean'
      ? source.terminalFontLigatures
      : DEFAULT_PREFERENCES.terminalFontLigatures,
    terminalFontFamily: typeof source.terminalFontFamily === 'string' && source.terminalFontFamily.length <= 120
      ? source.terminalFontFamily
      : DEFAULT_PREFERENCES.terminalFontFamily,
    terminalLineHeight: clampDecimal(
      source.terminalLineHeight,
      DEFAULT_PREFERENCES.terminalLineHeight,
      1,
      1.8,
    ),
    terminalCursorStyle: TERMINAL_CURSOR_STYLES.has(source.terminalCursorStyle as TerminalCursorStyle)
      ? source.terminalCursorStyle as TerminalCursorStyle
      : DEFAULT_PREFERENCES.terminalCursorStyle,
    terminalCursorBlink: typeof source.terminalCursorBlink === 'boolean'
      ? source.terminalCursorBlink
      : DEFAULT_PREFERENCES.terminalCursorBlink,
    terminalLetterSpacing: clampDecimal(
      source.terminalLetterSpacing,
      DEFAULT_PREFERENCES.terminalLetterSpacing,
      -1,
      3,
    ),
    terminalPadding: TERMINAL_PADDINGS.has(source.terminalPadding as TerminalPadding)
      ? source.terminalPadding as TerminalPadding
      : DEFAULT_PREFERENCES.terminalPadding,
    terminalScrollSensitivity: clampDecimal(
      source.terminalScrollSensitivity,
      DEFAULT_PREFERENCES.terminalScrollSensitivity,
      0.5,
      5,
    ),
    terminalFastScrollSensitivity: clampDecimal(
      source.terminalFastScrollSensitivity,
      DEFAULT_PREFERENCES.terminalFastScrollSensitivity,
      1,
      10,
    ),
    terminalSmoothScrollDuration: clampNumber(
      source.terminalSmoothScrollDuration,
      DEFAULT_PREFERENCES.terminalSmoothScrollDuration,
      0,
      250,
    ),
    terminalScrollOnUserInput: typeof source.terminalScrollOnUserInput === 'boolean'
      ? source.terminalScrollOnUserInput
      : DEFAULT_PREFERENCES.terminalScrollOnUserInput,
    terminalFocusFollowsMouse: typeof source.terminalFocusFollowsMouse === 'boolean'
      ? source.terminalFocusFollowsMouse
      : DEFAULT_PREFERENCES.terminalFocusFollowsMouse,
    terminalAllowOsc52Clipboard: typeof source.terminalAllowOsc52Clipboard === 'boolean'
      ? source.terminalAllowOsc52Clipboard
      : DEFAULT_PREFERENCES.terminalAllowOsc52Clipboard,
    terminalCopyOnSelect: typeof source.terminalCopyOnSelect === 'boolean'
      ? source.terminalCopyOnSelect
      : DEFAULT_PREFERENCES.terminalCopyOnSelect,
    terminalRightClickBehavior: TERMINAL_RIGHT_CLICK_BEHAVIORS.has(source.terminalRightClickBehavior as TerminalRightClickBehavior)
      ? source.terminalRightClickBehavior as TerminalRightClickBehavior
      : DEFAULT_PREFERENCES.terminalRightClickBehavior,
    terminalMacOptionIsMeta: typeof source.terminalMacOptionIsMeta === 'boolean'
      ? source.terminalMacOptionIsMeta
      : DEFAULT_PREFERENCES.terminalMacOptionIsMeta,
    terminalMacOptionMode: TERMINAL_MAC_OPTION_MODES.has(source.terminalMacOptionMode as TerminalMacOptionMode)
      ? source.terminalMacOptionMode as TerminalMacOptionMode
      : (source.terminalMacOptionIsMeta === false ? 'off' : DEFAULT_PREFERENCES.terminalMacOptionMode),
    terminalConfirmMultiLinePaste: typeof source.terminalConfirmMultiLinePaste === 'boolean'
      ? source.terminalConfirmMultiLinePaste
      : DEFAULT_PREFERENCES.terminalConfirmMultiLinePaste,
    terminalScrollback: clampNumber(
      source.terminalScrollback,
      DEFAULT_PREFERENCES.terminalScrollback,
      1_000,
      100_000,
    ),
    terminalWordSeparator: typeof source.terminalWordSeparator === 'string' && source.terminalWordSeparator.length > 0 && source.terminalWordSeparator.length <= 128
      ? source.terminalWordSeparator
      : DEFAULT_PREFERENCES.terminalWordSeparator,
    terminalMaxSessions: clampNumber(
      source.terminalMaxSessions,
      DEFAULT_PREFERENCES.terminalMaxSessions,
      4,
      64,
    ),
    terminalBellStyle: TERMINAL_BELL_STYLES.has(source.terminalBellStyle as TerminalBellStyle)
      ? source.terminalBellStyle as TerminalBellStyle
      : DEFAULT_PREFERENCES.terminalBellStyle,
    terminalShellPath: typeof source.terminalShellPath === 'string' && source.terminalShellPath.length <= 512
      ? source.terminalShellPath.trim()
      : DEFAULT_PREFERENCES.terminalShellPath,
    terminalShellArgs: typeof source.terminalShellArgs === 'string' && source.terminalShellArgs.length <= 512
      ? source.terminalShellArgs
      : DEFAULT_PREFERENCES.terminalShellArgs,
    terminalEnvVars: normalizeTerminalEnvVars(source.terminalEnvVars),
    terminalShellIntegration: typeof source.terminalShellIntegration === 'boolean'
      ? source.terminalShellIntegration
      : DEFAULT_PREFERENCES.terminalShellIntegration,
    stepDisplay: STEP_DISPLAYS.has(source.stepDisplay as StepDisplay)
      ? source.stepDisplay as StepDisplay
      : DEFAULT_PREFERENCES.stepDisplay,
    stepCollapse: STEP_COLLAPSES.has(source.stepCollapse as StepCollapse)
      ? source.stepCollapse as StepCollapse
      : DEFAULT_PREFERENCES.stepCollapse,
    showCodeView: typeof source.showCodeView === 'boolean'
      ? source.showCodeView
      : DEFAULT_PREFERENCES.showCodeView,
    inspectorDefaultMode: INSPECTOR_DEFAULT_MODES.has(source.inspectorDefaultMode as InspectorDefaultMode)
      ? source.inspectorDefaultMode as InspectorDefaultMode
      : DEFAULT_PREFERENCES.inspectorDefaultMode,
    gitDiffLayout: source.gitDiffLayout === 'split' || source.gitDiffLayout === 'unified'
      ? source.gitDiffLayout : DEFAULT_PREFERENCES.gitDiffLayout,
    usageIncludeRemovedProjects: source.usageIncludeRemovedProjects !== false,
    gitDiffWrap: typeof source.gitDiffWrap === 'boolean' ? source.gitDiffWrap : DEFAULT_PREFERENCES.gitDiffWrap,
    linkOpen: LINK_PREFERENCES.has(source.linkOpen as LinkPreference)
      ? source.linkOpen as LinkPreference
      : DEFAULT_PREFERENCES.linkOpen,
    toastPosition: TOAST_POSITION_IDS.has(source.toastPosition as ToastPosition)
      ? source.toastPosition as ToastPosition
      : DEFAULT_PREFERENCES.toastPosition,
    radiusStyle: RADIUS_STYLES.has(source.radiusStyle as RadiusStyle)
      ? source.radiusStyle as RadiusStyle
      : DEFAULT_PREFERENCES.radiusStyle,
    canvasStyle: CANVAS_STYLE_IDS.has(source.canvasStyle as CanvasStyle)
      ? source.canvasStyle as CanvasStyle
      : DEFAULT_PREFERENCES.canvasStyle,
    reducedMotion: typeof source.reducedMotion === 'boolean'
      ? source.reducedMotion
      : DEFAULT_PREFERENCES.reducedMotion,
    composerGlow: typeof source.composerGlow === 'boolean'
      ? source.composerGlow
      : DEFAULT_PREFERENCES.composerGlow,
    composerAtmosphere: COMPOSER_ATMOSPHERE_STYLE_IDS.has(source.composerAtmosphere as ComposerAtmosphereStyle)
      ? source.composerAtmosphere as ComposerAtmosphereStyle
      : DEFAULT_PREFERENCES.composerAtmosphere,
    sidebarGlow: typeof source.sidebarGlow === 'boolean'
      ? source.sidebarGlow
      : DEFAULT_PREFERENCES.sidebarGlow,
    glowPalette: GLOW_PALETTE_IDS.has(source.glowPalette as GlowPalette)
      ? source.glowPalette as GlowPalette
      : DEFAULT_PREFERENCES.glowPalette,
    thinkingSliderStyle: THINKING_SLIDER_STYLE_IDS.has(source.thinkingSliderStyle as ThinkingSliderStyle)
      ? source.thinkingSliderStyle as ThinkingSliderStyle
      : DEFAULT_PREFERENCES.thinkingSliderStyle,
    thinkingSliderPalette: THINKING_SLIDER_PALETTE_IDS.has(source.thinkingSliderPalette as ThinkingSliderPalette)
      ? source.thinkingSliderPalette as ThinkingSliderPalette
      : DEFAULT_PREFERENCES.thinkingSliderPalette,
    visualStyle: VISUAL_STYLE_IDS.has(source.visualStyle as VisualStyle)
      ? source.visualStyle as VisualStyle
      : DEFAULT_PREFERENCES.visualStyle,
    liveIndicatorStyle: LIVE_INDICATOR_STYLE_IDS.has(source.liveIndicatorStyle as LiveIndicatorStyle)
      ? source.liveIndicatorStyle as LiveIndicatorStyle
      : DEFAULT_PREFERENCES.liveIndicatorStyle,
    welcomeBackdrop: WELCOME_BACKDROP_STYLE_IDS.has(source.welcomeBackdrop as WelcomeBackdropStyle)
      ? source.welcomeBackdrop as WelcomeBackdropStyle
      : DEFAULT_PREFERENCES.welcomeBackdrop,
    backgroundMedia: normalizeBackgroundMedia(source.backgroundMedia),
    backgroundOpacity: clampNumber(
      source.backgroundOpacity,
      DEFAULT_PREFERENCES.backgroundOpacity,
      0,
      100,
    ),
    backgroundBlur: clampNumber(
      source.backgroundBlur,
      DEFAULT_PREFERENCES.backgroundBlur,
      0,
      100,
    ),
    backgroundSurfaceOpacity: clampNumber(
      source.backgroundSurfaceOpacity,
      DEFAULT_PREFERENCES.backgroundSurfaceOpacity,
      0,
      100,
    ),
    backgroundInsideVisibility: clampNumber(
      source.backgroundInsideVisibility,
      DEFAULT_PREFERENCES.backgroundInsideVisibility,
      0,
      100,
    ),
    shortcuts: normalizeShortcuts(source.shortcuts) as Record<string, string>,
    extensionPlacements: normalizeExtensionPlacements(source.extensionPlacements),
    extensionAppearances: normalizeAppearanceOverrides(source.extensionAppearances),
  };
}

/**
 * 只保存非默认的落点：chip 等于「产品默认 / 没用过这个设置」，不写进存储。
 * 用户显式选择 both / footer / hidden 时才持久化。
 */
function normalizeExtensionPlacements(value: unknown): Record<string, ExtensionPlacement> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key, item]) => key.length > 0 && EXTENSION_PLACEMENTS.has(item as ExtensionPlacement))
      .map(([key, item]) => [key, item as ExtensionPlacement]),
  );
}

function browserStorage(): KeyValueStorage | null {
  try {
    return typeof globalThis.localStorage === 'undefined'
      ? null
      : globalThis.localStorage;
  } catch {
    return null;
  }
}

/**
 * 圆角风格到各组件的像素预设。
 * tag/control/card/panel 分别对应标签、输入控件、卡片、浮层面板，
 * round 是胶囊类元素（999 表示完全圆角）。App 会把这些值写成 CSS 变量。
 */
export const RADIUS_PRESETS: Record<RadiusStyle, { tag: number; control: number; card: number; panel: number; round: number }> = {
  square: { tag: 0, control: 0, card: 0, panel: 0, round: 0 },
  compact: { tag: 2, control: 4, card: 6, panel: 8, round: 999 },
  standard: { tag: 3, control: 6, card: 10, panel: 12, round: 999 },
  soft: { tag: 4, control: 8, card: 12, panel: 16, round: 999 },
};

/** 最近一次生效的偏好；供 React 树外的工具函数同步读取。 */
let activePreferences = DEFAULT_PREFERENCES;

/**
 * 从 localStorage 读取偏好，并与默认值合并。
 *
 * 每个字段都经过类型与取值校验。读取到非法 JSON 或需要纠正的值时，会把
 * 规范化结果最佳努力写回一次；缺失、合法且规范的值不会产生写操作。
 */
export function loadPreferences(
  storage: KeyValueStorage | null = browserStorage(),
): Preferences {
  if (!storage) return cloneDefaults();
  let raw: string | null;
  try {
    raw = storage.getItem(STORAGE_KEY);
  } catch {
    return cloneDefaults();
  }
  if (raw === null) return cloneDefaults();

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = undefined;
  }
  const normalized = normalizePreferences(parsed);
  const canonical = JSON.stringify(normalized);
  if (canonical !== raw) {
    try { storage.setItem(STORAGE_KEY, canonical); } catch {
      // Corrupt storage still degrades safely when the browser refuses writes.
    }
  }
  return normalized;
}

/**
 * 持久化偏好。
 * 存储不可用时返回 false，应用仍可在当前窗口使用偏好。
 */
export function savePreferences(
  preferences: Preferences,
  storage: KeyValueStorage | null = browserStorage(),
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(normalizePreferences(preferences)));
    return true;
  } catch {
    return false;
  }
}

const preferenceListeners = new Set<() => void>();

/** 更新模块级偏好缓存；应在每次偏好变化且保存后调用。 */
export function setActivePreferences(preferences: Preferences): void {
  activePreferences = normalizePreferences(preferences);
  for (const listener of preferenceListeners) {
    try { listener(); } catch { /* ignore */ }
  }
}

/** 订阅模块级偏好缓存变化，用于未直连外层 props 的终端等组件即时同步外观与行为。 */
export function subscribeActivePreferences(listener: () => void): () => void {
  preferenceListeners.add(listener);
  return () => { preferenceListeners.delete(listener); };
}

/** 读取模块级偏好缓存，供 Markdown 等非 React 上下文使用。 */
export function getActivePreferences(): Preferences {
  return activePreferences;
}

/**
 * 把主题偏好解析成实际配色。
 * system 通过 matchMedia 读取当前系统外观；返回的只可能是 light / dark。
 */
export function resolveTheme(theme: ThemePreference): 'light' | 'dark' {
  if (theme === 'system') return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  return theme;
}

const SYSTEM_UI_FONT_FALLBACK = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
const SYSTEM_CODE_FONT_FALLBACK = '"SF Mono", "JetBrains Mono", "Fira Code", Consolas, monospace';

export function buildUiFontStack(fontFamily: string): string {
  const cleaned = fontFamily.trim().replaceAll('"', '').slice(0, 120);
  return cleaned ? `"${cleaned}", ${SYSTEM_UI_FONT_FALLBACK}` : SYSTEM_UI_FONT_FALLBACK;
}

export function buildCodeFontStack(fontFamily: string): string {
  const cleaned = fontFamily.trim().replaceAll('"', '').slice(0, 120);
  return cleaned ? `"${cleaned}", ${SYSTEM_CODE_FONT_FALLBACK}` : SYSTEM_CODE_FONT_FALLBACK;
}

export const PREFERENCE_PATCH_EVENT = 'pi-studio:preference-patch';

export function requestPreferenceUpdate<K extends keyof Preferences>(key: K, value: Preferences[K]) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(PREFERENCE_PATCH_EVENT, { detail: { key, value } }));
}

export function applyWindowAppearance(preferences: Preferences, root = document.documentElement) {
  root.dataset.palette = preferences.palette;
  root.dataset.canvasStyle = preferences.canvasStyle;
  root.dataset.reducedMotion = preferences.reducedMotion ? 'true' : 'false';
  root.dataset.composerGlow = preferences.composerGlow ? 'on' : 'off';
  root.dataset.composerAtmosphere = preferences.composerAtmosphere;
  root.dataset.sidebarGlow = preferences.sidebarGlow ? 'on' : 'off';
  root.dataset.glowPalette = preferences.glowPalette;
  root.dataset.thinkingStyle = preferences.thinkingSliderStyle;
  root.dataset.thinkingPalette = preferences.thinkingSliderPalette;
  root.dataset.visualStyle = preferences.visualStyle;
  root.dataset.liveIndicatorStyle = preferences.liveIndicatorStyle;
  root.dataset.welcomeBackdrop = preferences.welcomeBackdrop;
  root.dataset.toastPosition = preferences.toastPosition;
  root.style.setProperty('--background-surface-opacity', String(preferences.backgroundSurfaceOpacity / 100));
  const radii = RADIUS_PRESETS[preferences.radiusStyle] || RADIUS_PRESETS.standard;
  for (const [role, radius] of Object.entries(radii)) {
    root.style.setProperty(`--radius-${role}`, `${radius}px`);
  }
  for (const role of TYPOGRAPHY_ROLES) {
    const size = preferences.typography[role.id];
    if (size === role.defaultSize) root.style.removeProperty(role.cssVar);
    else root.style.setProperty(role.cssVar, `${size}px`);
  }
  if (preferences.uiFontFamily) root.style.setProperty('--font', buildUiFontStack(preferences.uiFontFamily));
  else root.style.removeProperty('--font');
  if (preferences.codeFontFamily) root.style.setProperty('--mono', buildCodeFontStack(preferences.codeFontFamily));
  else root.style.removeProperty('--mono');
  applyWindowTheme(resolveTheme(preferences.theme), root);
}

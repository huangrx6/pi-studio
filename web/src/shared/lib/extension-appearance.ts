import type { ExtensionIconColor, ExtensionUiSlot } from '../../types/extension-types';
import type { IconBadgeColor } from '../ui/IconBadge';

export const iconLabels = {
  activity: '波形', gauge: '仪表盘', timer: '计时器', terminal: '终端', chart: '柱状图',
  wallet: '钱包', database: '数据库', cloud: '云', coffee: '咖啡杯', cpu: '芯片', layers: '图层', plug: '插头', zap: '闪电',
} as const;

export const LEGACY_ICON_TO_LUCIDE: Record<keyof typeof iconLabels, string> = {
  activity: 'Activity',
  gauge: 'Gauge',
  timer: 'Timer',
  terminal: 'Terminal',
  chart: 'ChartBarIncreasing',
  wallet: 'Wallet',
  database: 'Database',
  cloud: 'Cloud',
  coffee: 'Coffee',
  cpu: 'Cpu',
  layers: 'Layers3',
  plug: 'Plug',
  zap: 'Zap',
};

export const colorLabels = {
  neutral: '默认灰', accent: '跟随主题', info: '信息蓝', success: '成功绿', warning: '琥珀黄', error: '提示红',
  ocean: '深海蓝', teal: '青碧', emerald: '翡翠绿', amber: '琥珀金', rose: '玫瑰红', violet: '藤萝紫', slate: '星岩灰',
} as const satisfies Record<ExtensionIconColor | IconBadgeColor, string>;

export type ExtensionAppearanceColor = keyof typeof colorLabels;
export type StatusIconName = keyof typeof iconLabels | (string & {});
export type StatusAppearance = { icon: StatusIconName; color: ExtensionAppearanceColor };
export type AppearanceOverrides = Record<string, Partial<StatusAppearance>>;
export type StatusPanel = {
  id: string;
  icon?: string;
  color?: ExtensionAppearanceColor;
  slot?: ExtensionUiSlot;
  iconDataUrl?: string;
};

const LUCIDE_ICON_NAME_RE = /^[A-Z][A-Za-z0-9]{1,47}$/;

function iconName(value: unknown): StatusIconName | undefined {
  if (value === 'pulse') return 'activity';
  if (typeof value !== 'string') return undefined;
  if (Object.hasOwn(iconLabels, value)) return value as keyof typeof iconLabels;
  if (LUCIDE_ICON_NAME_RE.test(value)) return value;
  return undefined;
}

function colorName(value: unknown): ExtensionAppearanceColor | undefined {
  return typeof value === 'string' && Object.hasOwn(colorLabels, value)
    ? value as ExtensionAppearanceColor
    : undefined;
}

export function extensionIconToLucideName(icon: string | undefined): string {
  if (!icon) return 'Activity';
  if (Object.hasOwn(LEGACY_ICON_TO_LUCIDE, icon)) {
    return LEGACY_ICON_TO_LUCIDE[icon as keyof typeof LEGACY_ICON_TO_LUCIDE];
  }
  return LUCIDE_ICON_NAME_RE.test(icon) ? icon : 'Activity';
}

export function extensionColorToBadgeColor(color: ExtensionAppearanceColor | undefined): IconBadgeColor {
  switch (color) {
    case 'ocean':
    case 'teal':
    case 'emerald':
    case 'amber':
    case 'rose':
    case 'violet':
    case 'slate':
    case 'accent':
      return color;
    case 'info':
      return 'ocean';
    case 'success':
      return 'emerald';
    case 'warning':
      return 'amber';
    case 'error':
      return 'rose';
    case 'neutral':
    default:
      return 'neutral';
  }
}

export function extensionIconColorVar(color: ExtensionAppearanceColor): string {
  switch (color) {
    case 'ocean':
    case 'teal':
    case 'emerald':
    case 'amber':
    case 'rose':
    case 'violet':
    case 'slate':
      return `var(--badge-${color})`;
    case 'accent':
      return 'var(--accent)';
    default:
      return `var(--extension-icon-${color})`;
  }
}

export function extensionIconLabel(icon: StatusIconName): string {
  return Object.hasOwn(iconLabels, icon)
    ? iconLabels[icon as keyof typeof iconLabels]
    : icon;
}

export function statusIconDataUrl(panel: StatusPanel, override?: Partial<StatusAppearance>): string | undefined {
  const source = panel.iconDataUrl;
  return source?.startsWith('data:image/png;base64,') && !iconName(override?.icon) ? source : undefined;
}

export function statusAppearance(panel: StatusPanel, override?: Partial<StatusAppearance>): StatusAppearance {
  return {
    icon: iconName(override?.icon) ?? iconName(panel.icon) ?? ((panel.slot === 'tool.view' || panel.slot === 'status.detail') ? 'plug' : 'activity'),
    color: colorName(override?.color) ?? colorName(panel.color) ?? 'neutral',
  };
}

export function normalizeAppearanceOverrides(value: unknown): AppearanceOverrides {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result: AppearanceOverrides = {};
  for (const [id, override] of Object.entries(value)) {
    if (!/^(builtin|user|project):[a-z0-9][a-z0-9._-]{1,63}\/[a-z0-9][a-z0-9._-]{0,63}$/.test(id)
      || !override || typeof override !== 'object') continue;
    const icon = iconName(override.icon);
    const color = colorName(override.color);
    if (icon || color) result[id] = { ...(icon && { icon }), ...(color && { color }) };
  }
  return result;
}

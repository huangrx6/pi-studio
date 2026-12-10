import { icons, Sparkles, type LucideIcon } from 'lucide-react';
import { useVisualStyle } from '../lib/visual-style';
import '../styles/icon-badge-picker.css';

export type IconBadgeColor =
  | 'neutral'
  | 'accent'
  | 'ocean'
  | 'teal'
  | 'emerald'
  | 'amber'
  | 'rose'
  | 'violet'
  | 'slate';

export type IconBadgePreset = {
  id: string;
  label: string;
  src: string;
  popDarkSrc?: string;
  popLightSrc?: string;
  description?: string;
};

export type IconBadgeValue =
  | { kind: 'lucide'; name: string; color: IconBadgeColor }
  | { kind: 'preset'; id: string }
  | { kind: 'custom'; url: string; dataUrl?: string };

export const ICON_BADGE_COLORS: ReadonlyArray<{ id: IconBadgeColor; label: string }> = [
  { id: 'neutral', label: '默认灰' },
  { id: 'accent', label: '跟随主题' },
  { id: 'ocean', label: '深海蓝' },
  { id: 'teal', label: '青碧' },
  { id: 'emerald', label: '翡翠绿' },
  { id: 'amber', label: '琥珀金' },
  { id: 'rose', label: '玫瑰红' },
  { id: 'violet', label: '藤萝紫' },
  { id: 'slate', label: '星岩灰' },
];

export function resolveLucideIcon(name: string | undefined | null): LucideIcon {
  if (!name) return Sparkles;
  const registry = icons as Record<string, LucideIcon>;
  return registry[name] || Sparkles;
}

export function customIconBadgeSrc(value: IconBadgeValue | null | undefined): string {
  if (!value || value.kind !== 'custom') return '';
  return value.url || value.dataUrl || '';
}

export function IconBadge({
  value,
  presets = [],
  size = 'md',
  fallbackIcon = 'Sparkles',
  fallbackColor = 'accent',
  className = '',
}: {
  value?: IconBadgeValue | null;
  presets?: readonly IconBadgePreset[];
  size?: 'sm' | 'md' | 'lg';
  fallbackIcon?: string;
  fallbackColor?: IconBadgeColor;
  className?: string;
}) {
  const visualStyle = useVisualStyle();
  const iconPixel = size === 'sm' ? 14 : size === 'lg' ? 22 : 17;

  if (value?.kind === 'custom') {
    const src = customIconBadgeSrc(value);
    if (src) {
      return (
        <span className={`pi-icon-badge is-size-${size} is-image is-custom${className ? ` ${className}` : ''}`} aria-hidden="true">
          <img src={src} alt="" draggable={false} />
        </span>
      );
    }
  }

  if (value?.kind === 'preset') {
    const matched = presets.find((item) => item.id === value.id);
    if (matched) {
      const usePop = visualStyle === 'pop3d' && Boolean(matched.popDarkSrc && matched.popLightSrc);
      return (
        <span className={`pi-icon-badge is-size-${size} is-image is-preset${className ? ` ${className}` : ''}`} aria-hidden="true">
          {usePop ? (
            <>
              <img src={matched.popDarkSrc} alt="" className="is-dark-art" draggable={false} decoding="async" />
              <img src={matched.popLightSrc} alt="" className="is-light-art" draggable={false} decoding="async" />
            </>
          ) : (
            <img src={matched.src} alt="" draggable={false} decoding="async" />
          )}
        </span>
      );
    }
  }

  const iconName = value?.kind === 'lucide' ? value.name : fallbackIcon;
  const color: IconBadgeColor = value?.kind === 'lucide' ? value.color : fallbackColor;
  const Glyph = resolveLucideIcon(iconName);

  return (
    <span
      className={`pi-icon-badge is-size-${size} is-lucide is-color-${color}${className ? ` ${className}` : ''}`}
      aria-hidden="true"
    >
      <Glyph size={iconPixel} />
    </span>
  );
}

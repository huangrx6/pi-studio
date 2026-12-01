import { createContext, useContext } from 'react';
import {
  extensionIconColorVar,
  extensionIconToLucideName,
  statusAppearance,
  statusIconDataUrl,
  type AppearanceOverrides,
  type StatusAppearance,
  type StatusPanel,
} from '../../shared/lib/extension-appearance';
import { resolveLucideIcon } from '../../shared/ui/IconBadge';
import { PackageIcon } from '../../shared/ui/PackageIcon';

export const ExtensionAppearanceContext = createContext<AppearanceOverrides>({});

export function StatusGlyph({ icon, color }: StatusAppearance) {
  const Icon = resolveLucideIcon(extensionIconToLucideName(icon));
  return (
    <Icon
      className="extension-status-glyph"
      data-icon={icon}
      data-color={color}
      aria-hidden="true"
      style={{ color: extensionIconColorVar(color) }}
    />
  );
}

export function ExtensionStatusIcon({ item }: { item: StatusPanel }) {
  const override = useContext(ExtensionAppearanceContext)[item.id];
  const source = statusIconDataUrl(item, override);
  return source ? <PackageIcon source={source} fallback={false} /> : <StatusGlyph {...statusAppearance(item, override)} />;
}

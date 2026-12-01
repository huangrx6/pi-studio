import { useContext, useId, useMemo, useState } from 'react';
import { ChevronRight, RotateCcw } from 'lucide-react';
import {
  colorLabels,
  extensionColorToBadgeColor,
  extensionIconLabel,
  extensionIconToLucideName,
  statusAppearance,
  statusIconDataUrl,
  type StatusAppearance,
  type StatusPanel,
} from '../../shared/lib/extension-appearance';
import { IconBadgePicker } from '../../shared/ui/IconBadgePicker';
import type { IconBadgePreset, IconBadgeValue } from '../../shared/ui/IconBadge';
import { ExtensionAppearanceContext, ExtensionStatusIcon } from './ExtensionStatusIcon';

export type ChangePanelAppearance = (id: string, override?: Partial<StatusAppearance>) => void;

const PACKAGE_PRESET_ID = '__package_default__';

export function ExtensionAppearancePicker({ panel, label, onChange }: {
  panel: StatusPanel & { title: string };
  label?: string;
  onChange: ChangePanelAppearance;
}) {
  const [open, setOpen] = useState(false);
  const editorId = useId();
  const override = useContext(ExtensionAppearanceContext)[panel.id];
  const appearance = statusAppearance(panel, override);
  const packageIcon = statusIconDataUrl(panel);
  const packageSelected = Boolean(statusIconDataUrl(panel, override));
  const colorLabel = packageSelected ? '插件原色' : colorLabels[appearance.color];
  const detailView = panel.slot === 'tool.view' || panel.slot === 'status.detail';
  const action = detailView ? '视图图标与配色' : '图标与配色';

  const presets = useMemo<IconBadgePreset[]>(
    () => (packageIcon ? [{ id: PACKAGE_PRESET_ID, label: '插件默认图标', src: packageIcon }] : []),
    [packageIcon],
  );

  const defaultAppearance = statusAppearance(panel);
  const defaultLucide = extensionIconToLucideName(defaultAppearance.icon);
  const defaultColor = extensionColorToBadgeColor(defaultAppearance.color);

  const pickerValue: IconBadgeValue | null = packageSelected
    ? { kind: 'preset', id: PACKAGE_PRESET_ID }
    : override
      ? {
          kind: 'lucide',
          name: extensionIconToLucideName(appearance.icon),
          color: extensionColorToBadgeColor(appearance.color),
        }
      : null;

  function handlePickerChange(next: IconBadgeValue | null) {
    if (!next) {
      onChange(panel.id);
      return;
    }
    if (next.kind === 'preset' && next.id === PACKAGE_PRESET_ID) {
      onChange(panel.id, override?.color ? { color: override.color } : undefined);
      return;
    }
    if (next.kind === 'lucide') {
      onChange(panel.id, { icon: next.name, color: next.color });
    }
  }

  return <>
    <button
      className="extension-appearance-trigger"
      type="button"
      aria-label={`${panel.title} ${action}`}
      aria-expanded={open}
      aria-controls={open ? editorId : undefined}
      onClick={() => setOpen(!open)}
    >
      <span>{label ?? action}</span>
      <span className="extension-appearance-value">
        <ExtensionStatusIcon item={panel} />
        {packageSelected ? '插件默认图标' : `${extensionIconLabel(appearance.icon)} · ${colorLabel}`}
      </span>
      <ChevronRight aria-hidden="true" />
    </button>
    {open && (
      <div
        id={editorId}
        className="extension-appearance-editor is-unified-picker"
        role="group"
        aria-label={`${panel.title} ${detailView ? '视图外观' : '外观'}`}
      >
        <IconBadgePicker
          value={pickerValue}
          onChange={handlePickerChange}
          presets={presets}
          presetsLabel="插件原图标"
          allowUpload={false}
          defaultIcon={defaultLucide}
          defaultColor={defaultColor}
          label={panel.title}
        />
        <div className="extension-appearance-preview">
          <span>
            <small>状态栏预览</small>
            <ExtensionStatusIcon item={panel} />
            <strong>{panel.title}</strong>
          </span>
          <button type="button" disabled={!override} onClick={() => onChange(panel.id)}>
            <RotateCcw aria-hidden="true" />恢复默认
          </button>
        </div>
      </div>
    )}
  </>;
}

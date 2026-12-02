import type { ReactNode } from 'react';
import { PreferenceRow } from '../../shared/settings/PreferenceGroup';
import { SegmentedControl } from '../../shared/settings/SegmentedControl';
import type { Preferences } from '../../shared/lib/preferences';
import type { ModelOption } from '../../types/model-types';

export type AppearanceSettingsProps = {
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

export function SettingRow({ label, description, children }: { label: string; description?: string; children: ReactNode }) {
  return <PreferenceRow title={label} description={description} control={children}
    className="general-setting-row" copyClassName="general-setting-label"
    descriptionClassName="general-setting-description" controlClassName="general-setting-control" />;
}

export function SegmentedOptions<T extends string>({
  label,
  value,
  options,
  onChange,
  className = '',
}: {
  label: string;
  value: T | null;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <SegmentedControl
      label={label}
      value={value}
      options={options}
      onChange={onChange}
      className={className}
    />
  );
}

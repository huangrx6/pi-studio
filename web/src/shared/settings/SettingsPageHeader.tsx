import type { ReactNode } from 'react';
import generalLight from './assets/icons/general-light.jpg';
import generalDark from './assets/icons/general-dark.jpg';
import appearanceLight from './assets/icons/appearance-light.jpg';
import appearanceDark from './assets/icons/appearance-dark.jpg';
import shortcutsLight from './assets/icons/shortcuts-light.jpg';
import shortcutsDark from './assets/icons/shortcuts-dark.jpg';
import speechLight from './assets/icons/speech-light.jpg';
import speechDark from './assets/icons/speech-dark.jpg';
import modelsLight from './assets/icons/models-light.jpg';
import modelsDark from './assets/icons/models-dark.jpg';
import usageLight from './assets/icons/usage-light.jpg';
import usageDark from './assets/icons/usage-dark.jpg';
import requestEventsLight from './assets/icons/request-events-light.jpg';
import requestEventsDark from './assets/icons/request-events-dark.jpg';
import agentsLight from './assets/icons/agents-light.jpg';
import agentsDark from './assets/icons/agents-dark.jpg';
import subagentsLight from './assets/icons/subagents-light.jpg';
import subagentsDark from './assets/icons/subagents-dark.jpg';
import toolsLight from './assets/icons/tools-light.jpg';
import toolsDark from './assets/icons/tools-dark.jpg';
import permissionsLight from './assets/icons/permissions-light.jpg';
import permissionsDark from './assets/icons/permissions-dark.jpg';
import harnessLight from './assets/icons/harness-light.jpg';
import harnessDark from './assets/icons/harness-dark.jpg';
import secretsLight from './assets/icons/secrets-light.jpg';
import secretsDark from './assets/icons/secrets-dark.jpg';
import terminalLight from './assets/icons/terminal-light.jpg';
import terminalDark from './assets/icons/terminal-dark.jpg';
import browserLight from './assets/icons/browser-light.jpg';
import browserDark from './assets/icons/browser-dark.jpg';
import desktopControlLight from './assets/icons/desktop-control-light.jpg';
import desktopControlDark from './assets/icons/desktop-control-dark.jpg';
import gitLight from './assets/icons/git-light.jpg';
import gitDark from './assets/icons/git-dark.jpg';
import networkLight from './assets/icons/network-light.jpg';
import networkDark from './assets/icons/network-dark.jpg';
import archivesLight from './assets/icons/archives-light.jpg';
import archivesDark from './assets/icons/archives-dark.jpg';
import storageLight from './assets/icons/storage-light.jpg';
import storageDark from './assets/icons/storage-dark.jpg';
import mobileLight from './assets/icons/mobile-light.jpg';
import mobileDark from './assets/icons/mobile-dark.jpg';
import '../styles/settings-page-header.css';

export type Settings3DIconName =
  | 'general'
  | 'appearance'
  | 'shortcuts'
  | 'speech'
  | 'models'
  | 'usage'
  | 'request-events'
  | 'agents'
  | 'subagents'
  | 'tools'
  | 'permissions'
  | 'harness'
  | 'secrets'
  | 'terminal'
  | 'browser'
  | 'desktop-control'
  | 'git'
  | 'network'
  | 'archives'
  | 'storage'
  | 'mobile';

const SETTINGS_3D_ICONS: Record<Settings3DIconName, { light: string; dark: string }> = {
  general: { light: generalLight, dark: generalDark },
  appearance: { light: appearanceLight, dark: appearanceDark },
  shortcuts: { light: shortcutsLight, dark: shortcutsDark },
  speech: { light: speechLight, dark: speechDark },
  models: { light: modelsLight, dark: modelsDark },
  usage: { light: usageLight, dark: usageDark },
  'request-events': { light: requestEventsLight, dark: requestEventsDark },
  agents: { light: agentsLight, dark: agentsDark },
  subagents: { light: subagentsLight, dark: subagentsDark },
  tools: { light: toolsLight, dark: toolsDark },
  permissions: { light: permissionsLight, dark: permissionsDark },
  harness: { light: harnessLight, dark: harnessDark },
  secrets: { light: secretsLight, dark: secretsDark },
  terminal: { light: terminalLight, dark: terminalDark },
  browser: { light: browserLight, dark: browserDark },
  'desktop-control': { light: desktopControlLight, dark: desktopControlDark },
  git: { light: gitLight, dark: gitDark },
  network: { light: networkLight, dark: networkDark },
  archives: { light: archivesLight, dark: archivesDark },
  storage: { light: storageLight, dark: storageDark },
  mobile: { light: mobileLight, dark: mobileDark },
};

export function SettingsIcon3D({ name }: { name: Settings3DIconName }) {
  const pair = SETTINGS_3D_ICONS[name];
  return (
    <>
      <img src={pair.dark} alt="" className="settings-header-art-3d is-dark-art" decoding="async" />
      <img src={pair.light} alt="" className="settings-header-art-3d is-light-art" decoding="async" />
    </>
  );
}

/** A page title on the settings surface, separate from its editable cards. */
export function SettingsPageHeader({
  icon,
  iconName,
  iconPosition = 'start',
  title,
  meta,
  actions,
  className = '',
}: {
  icon?: ReactNode;
  iconName?: Settings3DIconName;
  iconPosition?: 'start' | 'end';
  title: string;
  meta?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  const renderedIcon = iconName ? <SettingsIcon3D name={iconName} /> : icon;
  return <header className={`settings-page-header${iconPosition === 'end' ? ' has-trailing-icon' : ''} ${className}`.trim()}>
    <div className="settings-page-header-copy">
      {renderedIcon && <span className="settings-page-header-icon" aria-hidden="true">{renderedIcon}</span>}
      <div className="settings-page-header-title">
        <h1>{title}</h1>
        {meta && <div className="settings-page-header-meta">{meta}</div>}
      </div>
    </div>
    {actions && <div className="settings-page-header-actions">{actions}</div>}
  </header>;
}

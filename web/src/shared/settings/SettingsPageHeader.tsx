import type { ReactNode } from 'react';
import { useVisualStyle } from '../lib/visual-style';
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
import popGeneralLight from './assets/icons/pop-general-light.webp';
import popGeneralDark from './assets/icons/pop-general-dark.webp';
import popAppearanceLight from './assets/icons/pop-appearance-light.webp';
import popAppearanceDark from './assets/icons/pop-appearance-dark.webp';
import popShortcutsLight from './assets/icons/pop-shortcuts-light.webp';
import popShortcutsDark from './assets/icons/pop-shortcuts-dark.webp';
import popSpeechLight from './assets/icons/pop-speech-light.webp';
import popSpeechDark from './assets/icons/pop-speech-dark.webp';
import popModelsLight from './assets/icons/pop-models-light.webp';
import popModelsDark from './assets/icons/pop-models-dark.webp';
import popUsageLight from './assets/icons/pop-usage-light.webp';
import popUsageDark from './assets/icons/pop-usage-dark.webp';
import popRequestEventsLight from './assets/icons/pop-request-events-light.webp';
import popRequestEventsDark from './assets/icons/pop-request-events-dark.webp';
import popAgentsLight from './assets/icons/pop-agents-light.webp';
import popAgentsDark from './assets/icons/pop-agents-dark.webp';
import popSubagentsLight from './assets/icons/pop-subagents-light.webp';
import popSubagentsDark from './assets/icons/pop-subagents-dark.webp';
import popToolsLight from './assets/icons/pop-tools-light.webp';
import popToolsDark from './assets/icons/pop-tools-dark.webp';
import popPermissionsLight from './assets/icons/pop-permissions-light.webp';
import popPermissionsDark from './assets/icons/pop-permissions-dark.webp';
import popHarnessLight from './assets/icons/pop-harness-light.webp';
import popHarnessDark from './assets/icons/pop-harness-dark.webp';
import popSecretsLight from './assets/icons/pop-secrets-light.webp';
import popSecretsDark from './assets/icons/pop-secrets-dark.webp';
import popTerminalLight from './assets/icons/pop-terminal-light.webp';
import popTerminalDark from './assets/icons/pop-terminal-dark.webp';
import popBrowserLight from './assets/icons/pop-browser-light.webp';
import popBrowserDark from './assets/icons/pop-browser-dark.webp';
import popDesktopControlLight from './assets/icons/pop-desktop-control-light.webp';
import popDesktopControlDark from './assets/icons/pop-desktop-control-dark.webp';
import popGitLight from './assets/icons/pop-git-light.webp';
import popGitDark from './assets/icons/pop-git-dark.webp';
import popNetworkLight from './assets/icons/pop-network-light.webp';
import popNetworkDark from './assets/icons/pop-network-dark.webp';
import popArchivesLight from './assets/icons/pop-archives-light.webp';
import popArchivesDark from './assets/icons/pop-archives-dark.webp';
import popStorageLight from './assets/icons/pop-storage-light.webp';
import popStorageDark from './assets/icons/pop-storage-dark.webp';
import popMobileLight from './assets/icons/pop-mobile-light.webp';
import popMobileDark from './assets/icons/pop-mobile-dark.webp';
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

const SETTINGS_POP_ICONS: Record<Settings3DIconName, { light: string; dark: string }> = {
  general: { light: popGeneralLight, dark: popGeneralDark },
  appearance: { light: popAppearanceLight, dark: popAppearanceDark },
  shortcuts: { light: popShortcutsLight, dark: popShortcutsDark },
  speech: { light: popSpeechLight, dark: popSpeechDark },
  models: { light: popModelsLight, dark: popModelsDark },
  usage: { light: popUsageLight, dark: popUsageDark },
  'request-events': { light: popRequestEventsLight, dark: popRequestEventsDark },
  agents: { light: popAgentsLight, dark: popAgentsDark },
  subagents: { light: popSubagentsLight, dark: popSubagentsDark },
  tools: { light: popToolsLight, dark: popToolsDark },
  permissions: { light: popPermissionsLight, dark: popPermissionsDark },
  harness: { light: popHarnessLight, dark: popHarnessDark },
  secrets: { light: popSecretsLight, dark: popSecretsDark },
  terminal: { light: popTerminalLight, dark: popTerminalDark },
  browser: { light: popBrowserLight, dark: popBrowserDark },
  'desktop-control': { light: popDesktopControlLight, dark: popDesktopControlDark },
  git: { light: popGitLight, dark: popGitDark },
  network: { light: popNetworkLight, dark: popNetworkDark },
  archives: { light: popArchivesLight, dark: popArchivesDark },
  storage: { light: popStorageLight, dark: popStorageDark },
  mobile: { light: popMobileLight, dark: popMobileDark },
};

export function SettingsIcon3D({ name }: { name: Settings3DIconName }) {
  const visualStyle = useVisualStyle();
  const pair = visualStyle === 'pop3d' ? SETTINGS_POP_ICONS[name] : SETTINGS_3D_ICONS[name];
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

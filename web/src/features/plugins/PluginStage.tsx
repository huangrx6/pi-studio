import type { ReactNode } from 'react';
import { PluginWorkspaceHeader, type PluginWorkspaceHeaderProps } from './PluginWorkspaceHeader';
import './styles/plugin-stage.css';

export function PluginWorkspaceShell({ children, ...header }: PluginWorkspaceHeaderProps & { children: ReactNode }) {
  return (
    <div className="plg-workspace plugin-workspace" data-section={header.section}>
      <div className="plg-workspace-shell">
        <PluginWorkspaceHeader {...header} />
        <div className="plg-workspace-body">{children}</div>
      </div>
    </div>
  );
}

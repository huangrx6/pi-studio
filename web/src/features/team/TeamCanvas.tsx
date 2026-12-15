import type { ReactNode } from 'react';
import { PanelLeft } from 'lucide-react';
import type { SettingsTab } from '../../shell/layout/app-shell-config';
import type { PiWorkspace } from '../../shell/layout/app-types';
import type { TeamRoute } from '../../types/team';
import { HintButton } from '../../shared/ui/HintButton';
import { TeamCommandInbox } from './TeamCommandInbox';
import { TeamMembersView } from './TeamMembersView';
import { TeamNewThreadComposer } from './TeamNewThreadComposer';
import { TeamTemplatesView } from './TeamTemplatesView';
import { TeamThreadCanvas } from './TeamThreadCanvas';
import './styles/team-canvas.css';
import './styles/team-threads.css';

export type { TeamRoute };

export function TeamCanvas({
  route,
  onNavigate,
  workspaces,
  onOpenSettings,
  onExpandSidebar,
  fileTrigger,
  onOpenFile,
}: {
  route: TeamRoute;
  fileTrigger?: ReactNode;
  onOpenFile?: (path: string) => void;
  onNavigate: (route: TeamRoute) => void;
  workspaces: PiWorkspace[];
  loadingProjects?: boolean;
  projectsError?: boolean;
  onReloadProjects?: () => void;
  onOpenSettings?: (page?: SettingsTab) => void;
  onExpandSidebar?: () => void;
}) {
  return (
    <main className="team-canvas" aria-label="多智能体协作工作台">
      {onExpandSidebar && (
        <div className="team-canvas-expand-sidebar">
          <HintButton
            className="icon-button"
            aria-label="展开侧边栏"
            hint="展开侧边栏"
            onClick={onExpandSidebar}
          >
            <PanelLeft size={15} />
          </HintButton>
        </div>
      )}

      {route.view === 'inbox' && (
        <TeamCommandInbox
          workspaces={workspaces}
          initialCwd={route.cwd}
          onNavigate={onNavigate}
        />
      )}

      {route.view === 'new' && (
        <TeamNewThreadComposer
          workspaces={workspaces}
          initialCwd={route.cwd}
          onNavigate={onNavigate}
          onOpenSettings={onOpenSettings}
        />
      )}

      {route.view === 'thread' && (
        <TeamThreadCanvas
          fileTrigger={fileTrigger}
          onOpenFile={onOpenFile}
          onOpenSettings={onOpenSettings}
          cwd={route.cwd}
          threadId={route.threadId}
          activeTab={route.tab || 'board'}
          onNavigate={onNavigate}
        />
      )}

      {route.view === 'members' && (
        route.subview === 'templates' ? (
          <TeamTemplatesView
            workspaces={workspaces}
            onOpenMembers={() => onNavigate({ view: 'members', subview: 'bots' })}
          />
        ) : (
          <TeamMembersView
            workspaces={workspaces}
            onOpenTemplates={() => onNavigate({ view: 'members', subview: 'templates' })}
            onOpenSettings={onOpenSettings}
          />
        )
      )}
    </main>
  );
}

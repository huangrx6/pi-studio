import { ChevronDown, FolderPlus, Plus, UsersRound } from 'lucide-react';
import type { PiWorkspace } from '../../shell/layout/app-types';
import type { TeamRoute } from './TeamCanvas';
import { groupSidebarProjects, workspaceRowTitle } from '../../shell/sidebar/sidebar-projects';
import { SidebarWorkspaceLabel } from '../../shell/sidebar/SidebarWorkspaceLabel';
import { HintButton } from '../../shared/ui/HintButton';
import { LiveIndicatorGlyph } from '../../shared/ui/LiveIndicatorGlyph';
import { TeamRoomActions } from './TeamRoomActions';

export function TeamSidebarProjects({ workspaces, expanded, runningRoomIds, toggle, route, navigate, onAddProject }: {
  workspaces: PiWorkspace[];
  expanded: Set<string>;
  runningRoomIds?: ReadonlySet<string>;
  toggle: (key: string, open: boolean) => void;
  route: TeamRoute;
  navigate: (route: TeamRoute) => void;
  onAddProject?: () => void;
}) {
  const current = route.view === 'workspace' ? route : undefined;
  return <div className="sidebar-context-scroll team-sidebar-projects">
    <div className="workspace-head">
      <span>项目协作</span>
      {onAddProject && (
        <div>
          <HintButton className="icon-button" onClick={onAddProject} aria-label="添加项目" hint="打开项目文件夹">
            <FolderPlus aria-hidden="true" />
          </HintButton>
        </div>
      )}
    </div>
    {groupSidebarProjects(workspaces).map(project => <div key={project.key} className="sidebar-project">
      {project.nested && <button type="button" className="workspace-row" title={project.name} aria-expanded={expanded.has(project.key)}
        onClick={() => toggle(project.key, expanded.has(project.key))}>
        <SidebarWorkspaceLabel name={project.name} open={expanded.has(project.key)} />
        <span className="workspace-meta"><ChevronDown className={expanded.has(project.key) ? 'chevron open' : 'chevron'} /></span>
      </button>}
      {(!project.nested || expanded.has(project.key)) && project.workspaces.map(workspace => {
        const { cwd, rooms = [], worktree } = workspace;
        const open = expanded.has(cwd);
        const selected = current?.cwd === cwd;
        const activeRoomIdInWs = selected ? (current?.roomId || rooms[0]?.id) : undefined;
        const openProject = () => navigate({ view: 'workspace', cwd });
        return <div key={cwd} className={`workspace${project.nested ? ' sidebar-worktree' : ''}${selected ? ' is-current' : ''}`}>
          <div className="sidebar-row-shell workspace-row-shell">
            <HintButton className={'workspace-row' + (selected && !activeRoomIdInWs ? ' is-active' : '')}
              hint={workspaceRowTitle(workspace)} placement="right" disabled={workspace.missing && !rooms.length} aria-expanded={rooms.length ? open : undefined}
              onClick={() => {
                openProject();
                if (rooms.length > 0 && !open) toggle(cwd, false);
              }}>
              <SidebarWorkspaceLabel name={workspace.name} worktree={worktree} open={open} />
              {workspace.missing && <small className="workspace-missing-label">目录已移除</small>}
              {rooms.length > 0 && <span className="workspace-meta" onClick={(e) => { e.stopPropagation(); toggle(cwd, open); }}><ChevronDown className={open ? 'chevron open' : 'chevron'} /></span>}
            </HintButton>
            {!workspace.missing && <div className="sidebar-row-actions">
              <button
                type="button"
                title="新建群聊"
                aria-label={'在 ' + workspace.name + ' 新建群聊'}
                onClick={() => navigate({ view: 'workspace', cwd, createRoom: Date.now() })}
              >
                <Plus />
              </button>
            </div>}
          </div>
          {open && rooms.length > 0 && <div className="sessions">{rooms.map(room => {
            const roomRunning = Boolean(runningRoomIds?.has(room.id));
            return <div
              key={room.id}
              className="sidebar-row-shell session-row-shell"
              onContextMenu={(event) => {
                event.preventDefault();
                event.currentTarget.dispatchEvent(new CustomEvent('pi:open-sidebar-context-menu', {
                  detail: { x: event.clientX, y: event.clientY },
                }));
              }}
            >
              <button
                type="button"
                className={'session-row' + (activeRoomIdInWs === room.id ? ' is-active' : '') + (roomRunning ? ' is-running' : '')}
                aria-current={activeRoomIdInWs === room.id ? 'page' : undefined}
                title={room.name}
                onClick={() => navigate({ view: 'workspace', cwd, roomId: room.id })}
              >
                <UsersRound size={14} /><span className="session-title">{room.name}</span>
                {roomRunning && (
                  <span className="session-meta">
                    <span className="session-running" role="status" aria-label="频道正在运行" title="频道正在运行">
                      <LiveIndicatorGlyph />
                    </span>
                  </span>
                )}
              </button>
              <TeamRoomActions
                cwd={cwd}
                roomId={room.id}
                name={room.name}
                onAfterDelete={() => {
                  if (selected && current?.roomId === room.id) {
                    const remaining = rooms.filter((item) => item.id !== room.id);
                    navigate(remaining.length > 0
                      ? { view: 'workspace', cwd, roomId: remaining[0].id }
                      : { view: 'workspace', cwd });
                  }
                }}
              />
            </div>;
          })}</div>}
        </div>;
      })}
    </div>)}
  </div>;
}

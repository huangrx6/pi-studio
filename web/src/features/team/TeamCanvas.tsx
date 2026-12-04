import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronRight, FolderOpen } from 'lucide-react';
import { TeamCollection } from './TeamCollection';
import { TeamMembersView } from './TeamMembersView';
import { TeamTemplatesView } from './TeamTemplatesView';
import { TeamBoardView } from './TeamBoardView';
import { TeamCommandInbox } from './TeamCommandInbox';
import { TeamHeroSculpture } from './TeamStage';
import { TeamRoomTabs } from './TeamRoomTabs';
import {
  closeRoomTab,
  ensureRoomTabOpen,
  readOpenRoomTabsMap,
  readRoomViewModesMap,
  resolveRoomTabShortcut,
  resolveRoomViewMode,
  writeOpenRoomTabsMap,
  writeRoomViewModesMap,
} from './team-room-tabs';
import { LoadingState } from '../../shared/ui/LoadingState';
import { errorText } from '../../shared/lib/error-text';
import { ShellHeader } from '../../shell/layout/ShellLayout';
import { teamMenu, type SettingsTab } from '../../shell/layout/app-shell-config';
import type { PiWorkspace } from '../../shell/layout/app-types';
import type { TeamRoom, TeamRoomViewMode, TeamWallRoomBadge } from '../../types/team';
import './styles/team-canvas.css';
import './styles/team-workbench.css';
import './styles/team-cli-wall.css';

const EMPTY_ROOMS: TeamRoom[] = [];

export type TeamRoute =
  | { view: 'inbox'; cwd?: string }
  | { view: 'members' }
  | { view: 'templates' }
  | { view: 'board'; cwd?: string; taskId?: string; openWorkbench?: boolean; sourceRoomId?: string }
  | { view: 'workspace'; cwd?: string; roomId?: string; createRoom?: number };

export function TeamCanvas({ tabs, route, onNavigate, workspaces, loadingProjects, projectsError, onReloadProjects, onOpenSettings, onExpandSidebar }: {
  tabs?: import('react').ReactNode;
  route: TeamRoute;
  onNavigate: (next: TeamRoute) => void;
  workspaces: PiWorkspace[];
  loadingProjects: boolean;
  projectsError: boolean;
  onReloadProjects: () => Promise<void>;
  onOpenSettings?: (page?: SettingsTab) => void;
  onExpandSidebar?: () => void;
}) {
  const [browsing, setBrowsing] = useState(false);
  const [browseError, setBrowseError] = useState('');
  const [roomSnapshot, setRoomSnapshot] = useState<{ cwd: string; rooms: TeamRoom[] }>();
  const [defaultRoomViewMode, setDefaultRoomViewMode] = useState<TeamRoomViewMode>('chat');
  const [openTabsByWorkspace, setOpenTabsByWorkspace] = useState<Record<string, string[]>>(() => readOpenRoomTabsMap());
  const [roomViewModes, setRoomViewModes] = useState<Record<string, TeamRoomViewMode>>(() => readRoomViewModesMap());
  const [wallBadges, setWallBadges] = useState<Record<string, TeamWallRoomBadge>>({});
  const [unreadRoomIds, setUnreadRoomIds] = useState<Set<string>>(() => new Set());
  const [localCreateToken, setLocalCreateToken] = useState(0);
  const [memberRoomId, setMemberRoomId] = useState<string>();

  const project = route.view === 'workspace'
    ? (workspaces.find((item) => item.cwd === route.cwd) ?? workspaces[0])
    : undefined;
  const projectCwd = project?.cwd || '';
  const workspaceRooms = roomSnapshot?.cwd === projectCwd ? roomSnapshot.rooms : EMPTY_ROOMS;
  const sectionLabel = teamMenu.find((item) => item.id === route.view)?.label ?? '项目群聊';
  const openProject = useCallback(
    (cwd: string, roomId?: string) => onNavigate({ view: 'workspace', cwd, roomId }),
    [onNavigate],
  );

  const syncWorkspaceRooms = useCallback((rooms: TeamRoom[]) => {
    setRoomSnapshot({ cwd: projectCwd, rooms });
  }, [projectCwd]);

  const activeRoomId = useMemo(() => {
    if (route.view !== 'workspace') return undefined;
    if (route.roomId && workspaceRooms.some((r) => r.id === route.roomId)) {
      return route.roomId;
    }
    return workspaceRooms[0]?.id;
  }, [route, workspaceRooms]);
  const activeRoom = workspaceRooms.find((room) => room.id === activeRoomId);

  useEffect(() => {
    setMemberRoomId(undefined);
  }, [projectCwd, activeRoomId]);

  const openRoomIds = useMemo(() => {
    if (!projectCwd || workspaceRooms.length === 0) return [];
    const validIds = workspaceRooms.map((r) => r.id);
    const saved = openTabsByWorkspace[projectCwd] || [];
    return ensureRoomTabOpen(saved, activeRoomId, validIds);
  }, [activeRoomId, openTabsByWorkspace, projectCwd, workspaceRooms]);

  // Persist open tabs whenever activeRoomId opens a new tab.
  useEffect(() => {
    if (!projectCwd || !openRoomIds.length) return;
    setOpenTabsByWorkspace((prev) => {
      const current = prev[projectCwd] || [];
      if (current.length === openRoomIds.length && current.every((id, i) => id === openRoomIds[i])) {
        return prev;
      }
      const next = { ...prev, [projectCwd]: openRoomIds };
      writeOpenRoomTabsMap(next);
      return next;
    });
  }, [openRoomIds, projectCwd]);

  // Clear unread indicator when entering a room.
  useEffect(() => {
    if (!activeRoomId) return;
    setUnreadRoomIds((prev) => {
      if (!prev.has(activeRoomId)) return prev;
      const next = new Set(prev);
      next.delete(activeRoomId);
      return next;
    });
  }, [activeRoomId]);

  // Keep per-room CLI wall badges live for top tabs.
  useEffect(() => {
    if (!projectCwd) return;
    let alive = true;
    const refreshBadges = async () => {
      try {
        const res = await window.piApi.teamWallBadges?.(projectCwd);
        if (alive && res) setWallBadges(res);
      } catch {
        // Ignore if not available in minimal environments.
      }
    };
    void refreshBadges();
    const unsubWall = window.piApi.onTeamWallEvent?.((ev) => {
      if (ev?.type === 'slot' || ev?.type === 'exit') {
        void refreshBadges();
      }
    });
    const unsubTeam = window.piApi.onTeamStateChanged?.((ev) => {
      if (ev?.kind === 'room' && ev.id && !ev.meta && !ev.streaming && ev.id !== activeRoomId) {
        setUnreadRoomIds((prev) => {
          if (prev.has(ev.id!)) return prev;
          const next = new Set(prev);
          next.add(ev.id!);
          return next;
        });
      }
    });
    return () => {
      alive = false;
      unsubWall?.();
      unsubTeam?.();
    };
  }, [activeRoomId, projectCwd]);

  const activeViewMode = resolveRoomViewMode(activeRoomId, roomViewModes, defaultRoomViewMode);

  const handleChangeViewMode = useCallback((mode: TeamRoomViewMode) => {
    if (!activeRoomId) return;
    setRoomViewModes((prev) => {
      if (prev[activeRoomId] === mode) return prev;
      const next = { ...prev, [activeRoomId]: mode };
      writeRoomViewModesMap(next);
      return next;
    });
  }, [activeRoomId]);

  const handleCloseRoomTab = useCallback((closingId: string) => {
    if (!projectCwd) return;
    const { nextOpenIds, nextActiveId } = closeRoomTab(openRoomIds, closingId, activeRoomId);
    setOpenTabsByWorkspace((prev) => {
      const next = { ...prev, [projectCwd]: nextOpenIds };
      writeOpenRoomTabsMap(next);
      return next;
    });
    if (nextActiveId && nextActiveId !== activeRoomId) {
      openProject(projectCwd, nextActiveId);
    }
  }, [activeRoomId, openProject, openRoomIds, projectCwd]);

  // Keyboard shortcuts: Cmd/Ctrl+1..9 switches open room tab; Cmd/Ctrl+W closes tab (only when >1 tab open).
  useEffect(() => {
    if (route.view !== 'workspace' || !projectCwd || openRoomIds.length === 0) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      const targetId = resolveRoomTabShortcut(openRoomIds, event.key);
      if (targetId) {
        event.preventDefault();
        openProject(projectCwd, targetId);
        return;
      }
      if (event.key.toLowerCase() === 'w' && openRoomIds.length > 1 && activeRoomId) {
        event.preventDefault();
        handleCloseRoomTab(activeRoomId);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeRoomId, handleCloseRoomTab, openProject, openRoomIds, projectCwd, route.view]);

  async function browseProjects(pick: boolean) {
    setBrowsing(true);
    setBrowseError('');
    try {
      const cwd = pick ? await window.piApi.chooseWorkspace() : undefined;
      if (pick && !cwd) return;
      await onReloadProjects();
      if (cwd) {
        if (route.view === 'board') onNavigate({ view: 'board', cwd });
        else openProject(cwd);
      }
    } catch (error) {
      setBrowseError(errorText(error));
    } finally {
      setBrowsing(false);
    }
  }

  const openTask = (cwd: string, taskId: string, openWorkbench = false) => {
    onNavigate({ view: 'board', cwd, taskId, openWorkbench, sourceRoomId: route.view === 'workspace' ? activeRoomId : undefined });
  };

  const mergedCreateRoomToken = (route.view === 'workspace' ? (route.createRoom || 0) : 0) + localCreateToken;

  return (
    <>
      <ShellHeader className={activeRoom ? 'chat-header tm-room-header' : 'chat-header'} onExpandSidebar={onExpandSidebar}>
        {project && activeRoom ? (
          <TeamRoomTabs
            projectName={project.name}
            rooms={workspaceRooms}
            openRoomIds={openRoomIds}
            activeRoom={activeRoom}
            viewMode={activeViewMode}
            badges={wallBadges}
            unreadRoomIds={unreadRoomIds}
            onSelectRoom={(id) => openProject(project.cwd, id)}
            onCloseRoom={handleCloseRoomTab}
            onOpenExistingRoom={(id) => openProject(project.cwd, id)}
            onCreateRoom={() => setLocalCreateToken((n) => n + 1)}
            onChangeViewMode={handleChangeViewMode}
            onManageMembers={() => setMemberRoomId(activeRoom.id)}
            onOpenBoard={() => onNavigate({ view: 'board', cwd: project.cwd })}
          />
        ) : (tabs ?? (project ? (
          <nav className="team-breadcrumb" aria-label="项目群聊路径">
            <span>项目群聊</span>
            <ChevronRight aria-hidden="true" />
            {route.view === 'workspace' && route.roomId
              ? <button onClick={() => openProject(project.cwd)}>{project.name}</button>
              : <span aria-current="page">{project.name}</span>}
          </nav>
        ) : (
          <span className="main-app-title">{sectionLabel}</span>
        )))}
      </ShellHeader>
      <main className="main shell-canvas tm-canvas" aria-label={project?.name ?? sectionLabel}>
        <div className="tm-scroll">
          {route.view === 'inbox' && (
            <TeamCommandInbox
              workspaces={workspaces}
              selectedCwd={route.cwd}
              onSelectProject={(cwd) => onNavigate({ view: 'inbox', cwd: cwd || undefined })}
              onOpenTask={openTask}
              onOpenRoom={(cwd, roomId) => openProject(cwd, roomId)}
              onOpenBoard={() => onNavigate({ view: 'board', cwd: route.cwd || workspaces[0]?.cwd })}
              onOpenMembers={() => onNavigate({ view: 'members' })}
            />
          )}
          {route.view === 'members' && (
            <TeamMembersView
              workspaces={workspaces}
              onOpenTemplates={() => onNavigate({ view: 'templates' })}
              onOpenSettings={onOpenSettings}
            />
          )}
          {route.view === 'templates' && (
            <TeamTemplatesView
              workspaces={workspaces}
              onOpenMembers={() => onNavigate({ view: 'members' })}
            />
          )}
          {route.view === 'board' && (
            <TeamBoardView
              workspaces={workspaces}
              selectedCwd={route.cwd}
              initialTaskId={route.taskId}
              initialOpenWorkbench={route.openWorkbench}
              sourceRoomId={route.sourceRoomId}
              onSelectProject={(cwd) => onNavigate({ view: 'board', cwd })}
              onOpenRoom={openProject}
              onOpenMembers={() => onNavigate({ view: 'members' })}
              onOpenProjectPicker={() => browseProjects(true)}
            />
          )}
          {route.view === 'workspace' && (project ? (
            <TeamCollection
              key={project.cwd}
              project={project}
              roomId={activeRoomId ?? route.roomId}
              viewMode={activeViewMode}
              createRoomToken={mergedCreateRoomToken}
              memberRoomId={memberRoomId}
              onManageMembers={setMemberRoomId}
              onCloseMembers={() => setMemberRoomId(undefined)}
              onOpenRoom={(id) => openProject(project.cwd, id)}
              onOpenBoard={() => onNavigate({ view: 'board', cwd: project.cwd })}
              onOpenTask={openTask}
              onRoomsSync={syncWorkspaceRooms}
              onDefaultViewModeSync={setDefaultRoomViewMode}
              onChangeViewMode={handleChangeViewMode}
            />
          ) : (
            <div className="tr-stage">
              <div className="tr-no-rooms">
                <div className="tr-no-rooms-inner">
                  {loadingProjects && !workspaces.length && (
                    <LoadingState variant="section">正在读取已登记的项目工作区…</LoadingState>
                  )}

                  {(projectsError || browseError) && (
                    <div className="team-notice" role="alert">
                      <span>{browseError || '项目列表加载失败'}</span>
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={browsing}
                        onClick={() => void browseProjects(false)}
                      >
                        重新加载
                      </button>
                    </div>
                  )}

                  {!loadingProjects && !projectsError && !browseError && (
                    <div className="tm-empty-stage">
                      <TeamHeroSculpture art="workspace" />
                      <h3>打开你的第一个项目工作区</h3>
                      <p>
                        打开任意本机代码仓库后，即可在左侧「项目群聊」中创建频道，使用 @成员 与 /plan 拆解依赖图，
                        并进入看板并行开发与审阅交付。
                      </p>
                      <div className="tm-empty-actions">
                        <button
                          type="button"
                          className="primary-button"
                          disabled={browsing}
                          onClick={() => void browseProjects(true)}
                        >
                          <FolderOpen size={14} aria-hidden="true" />
                          选择项目文件夹
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      </main>
    </>
  );
}

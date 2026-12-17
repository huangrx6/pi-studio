import { PanelOutlet, usePanelNavigation } from '../../shared/ui/PanelDock';
import { FolderTree, MessageSquare, SquarePen } from 'lucide-react';
import { Suspense, lazy, useCallback, useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import type { PiWorkspace } from '../layout/app-types';
import { ToolPanelAnchor } from '../layout/ToolPanelLauncher';
import type { TeamBot, TeamRoute, TeamThread, TeamThreadCreateInput } from '../../types/team';
import type { SettingsTab, SidebarSection } from '../layout/app-shell-config';
import { NeedsYouModal } from '../../features/team/NeedsYouModal';
import { PageLoading, PageRegion } from '../../shared/ui/PageLoading';
import { errorText } from '../../shared/lib/error-text';
import { formatShortcut, matchesShortcut } from '../../shared/lib/shortcuts';
import { isComposingKey } from '../../shared/lib/keyboard-navigation';
import {
  pushSpatialHistory,
  readLastBoardRoute,
  readSpatialRoute,
  stepSpatialHistory,
  writeLastBoardRoute,
  writeSpatialRoute,
  type BoardRoute,
  type SpatialHistoryState,
  type SpatialLocation,
  type SpatialRoute,
} from './spatial-types';
import { shortPath } from './boards';
import { changeStudioPage } from './pageTransition';
import { invalidateSubagentProfiles } from '../../features/subagents/useSubagentProfiles';
import { BoardViews, SpatialHeader } from './SpatialHeader';
import { StudioSidebar } from './StudioSidebar';
import { ScratchpadNavigation } from './Scratchpad';
import { coverId } from './project-covers';
import { useProjectCovers } from './ProjectCover';
import { DesktopFoldersView } from './DesktopFoldersView';
import { ProjectGalleryView } from './ProjectGalleryView';
import { SpatialQuickDrawer, type LocationLink, type SwitchMode } from './SpatialQuickDrawer';
import { CapabilitiesHub, CapabilitiesNavigation, capabilityNavigation, type CapabilityPages } from './CapabilitiesHub';
import '../styles/spatial.css';
import '../styles/project-gallery.css';
import '../styles/page-transition.css';

const ProjectFiles = lazy(() => import('./ProjectFiles'));
const TeamCanvas = lazy(() => import('../../features/team/TeamCanvas').then(m => ({ default: m.TeamCanvas })));
type Page = Exclude<SpatialRoute, { level: 'scratchpad' }>;

type SpatialStudioShellProps = {
  workspaces: PiWorkspace[];
  loadingProjects?: boolean;
  onAddProject: () => void;
  onRemoveProject?: (cwd: string) => Promise<void>;
  onReloadProjects: () => void;
  onOpenSettings: (page?: SettingsTab) => void;
  section: SidebarSection;
  requestedProject: { cwd: string } | null;
  settingsOpen: boolean;
  shortcuts: Record<string, string>;
  onWorkspaceChange: (cwd: string) => void;
  onSectionChange: (section: SidebarSection) => void;
  onTeamRoute: (route: TeamRoute) => void;
  onLocationChange?: (location: SpatialLocation) => void;
  onCloseSettings: (options?: { restoreFocus?: boolean; navigate?: () => void; transition?: 'workspace' }) => Promise<boolean>;
  onCloseScratchpad: () => void;
  onNewScratchpad: () => void;
  settingsLinks: LocationLink[];
  renderSettingsNavigation: (collapsed: boolean, toggle: (closed: boolean) => void) => ReactNode;
  scratchHistoryList: ReactNode;
  scratchHistory: { active?: string | null; items: readonly { id: string; title?: string | null }[]; open: (id: string) => void };
  children: ReactNode;
  capabilityPages: CapabilityPages;
  renderPluginsHub: () => ReactNode;
  renderPlans: () => ReactNode;
  renderHosts: () => ReactNode;
  renderMobile: () => ReactNode;
};

function pageSection(route: Page): SidebarSection {
  if (route.level === 'capabilities') return route.tab;
  return route.level === 'board' ? 'team' : 'conversations';
}

export function SpatialStudioShell({
  workspaces, loadingProjects, onAddProject, onRemoveProject, onReloadProjects, onOpenSettings, section, requestedProject, settingsOpen, shortcuts,
  onWorkspaceChange, onSectionChange, onTeamRoute, onLocationChange, onCloseSettings, onCloseScratchpad, onNewScratchpad,
  settingsLinks, renderSettingsNavigation, scratchHistory, scratchHistoryList, capabilityPages, renderPluginsHub, renderPlans, renderHosts, renderMobile, children,
}: SpatialStudioShellProps) {
  const [route, setRoute] = useState<Page>(() => {
    const saved = readSpatialRoute();
    return saved.level === 'scratchpad' ? { level: 'desktop' } : saved;
  });
  const [lastBoardRoute, setLastBoardRoute] = useState<BoardRoute | null>(() => {
    const saved = readSpatialRoute();
    return saved.level === 'board' ? saved : readLastBoardRoute();
  });
  const { covers, choose } = useProjectCovers(workspaces);
  const [loadingBoards, setLoadingBoards] = useState(true);
  const [threads, setThreads] = useState<TeamThread[]>([]);
  const [bots, setBots] = useState<TeamBot[]>([]);
  const [needsYouCount, setNeedsYouCount] = useState(0);
  const [filesOpen, setFilesOpen] = useState(false);
  const [fileRequest, setFileRequest] = useState<{ cwd: string; path: string }>();
  const [switcher, setSwitcher] = useState<SwitchMode | null>(null);
  const { activate: activatePanel, activeLabel } = usePanelNavigation();
  const toggleFiles = useCallback(() => {
    if (!filesOpen) setFilesOpen(true);
    else if (activeLabel !== '项目文件') activatePanel('项目文件');
    else setFilesOpen(false);
  }, [activatePanel, activeLabel, filesOpen]);
  const [needsYouOpen, setNeedsYouOpen] = useState(false);
  const [focusComposer, setFocusComposer] = useState(false);
  const [error, setError] = useState('');
  const drafts = useRef(new Map<string, string>());
  const scratchpad = section === 'temporary' && !settingsOpen;
  const location: SpatialLocation = settingsOpen ? { level: 'settings' } : scratchpad ? { level: 'scratchpad' } : route;
  const historyRef = useRef<SpatialHistoryState>({ entries: [location], index: 0 });
  const steppingHistoryRef = useRef(false);
  useEffect(() => {
    onLocationChange?.(location);
    if (steppingHistoryRef.current) {
      steppingHistoryRef.current = false;
      return;
    }
    historyRef.current = pushSpatialHistory(historyRef.current, location);
  }, [
    onLocationChange,
    location.level,
    'cwd' in location ? location.cwd : '',
    'threadId' in location ? location.threadId : '',
    'tab' in location ? location.tab || '' : '',
  ]);
  useEffect(() => {
    if (route.level === 'board') {
      setLastBoardRoute(route);
      writeLastBoardRoute(route);
    }
  }, [route]);
  useEffect(() => {
    if (loadingBoards || !lastBoardRoute) return;
    if (!threads.some(t => t.id === lastBoardRoute.threadId)) {
      setLastBoardRoute(null);
      writeLastBoardRoute(null);
    }
  }, [loadingBoards, threads, lastBoardRoute]);
  const closePage = settingsOpen ? onCloseSettings : scratchpad ? onCloseScratchpad : null;
  const request = useRef(0);
  const currentRoute = useRef(route);
  currentRoute.current = route;
  const previousSection = useRef(section);

  const navigate = useCallback((next: SpatialRoute) => {
    if (next.level === 'scratchpad') {
      onSectionChange('temporary');
      return;
    }
    setRoute(next);
    writeSpatialRoute(next);
    if ('cwd' in next && (!('cwd' in currentRoute.current) || next.cwd !== currentRoute.current.cwd)) onWorkspaceChange(next.cwd);
    onSectionChange(pageSection(next));
    if (next.level === 'board') onTeamRoute({ view: 'thread', cwd: next.cwd, threadId: next.threadId, tab: next.tab });
  }, [onSectionChange, onTeamRoute, onWorkspaceChange]);

  // Global navigation remains available while settings has an unsaved draft.
  const visit = useCallback(async (next: SpatialRoute) => {
    const go = () => navigate(next);
    if (settingsOpen) await onCloseSettings({ restoreFocus: false, navigate: go });
    else await changeStudioPage('workspace', go);
  }, [settingsOpen, onCloseSettings, navigate]);
  const visitSettings = useCallback(() => { void changeStudioPage('workspace', () => onOpenSettings()); }, [onOpenSettings]);

  const applyLocation = useCallback((target: SpatialLocation) => {
    if (target.level === 'settings') {
      visitSettings();
      return;
    }
    void visit(target);
  }, [visit, visitSettings]);

  const stepHistory = useCallback((delta: -1 | 1) => {
    const { next, state } = stepSpatialHistory(historyRef.current, delta);
    if (!next) return false;
    historyRef.current = state;
    steppingHistoryRef.current = true;
    applyLocation(next);
    return true;
  }, [applyLocation]);

  const returnFromCapabilities = useCallback(() => {
    if (lastBoardRoute) {
      void visit(lastBoardRoute);
      return;
    }
    if (stepHistory(-1)) return;
    void visit({ level: 'desktop' });
  }, [lastBoardRoute, stepHistory, visit]);

  const escapeBack = closePage || (route.level === 'capabilities' ? returnFromCapabilities : null);
  // Let search, popovers and child dialogs consume Escape before returning to the previous page.
  useEffect(() => {
    if (!escapeBack) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isComposingKey(event)) return;
      if (document.querySelector('dialog[open], .pi-side-drawer, [popover="auto"]:popover-open, [data-status-popover="open"]')) return;
      event.preventDefault();
      void escapeBack();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [escapeBack]);

  useEffect(() => {
    const manageAgents = () => {
      void changeStudioPage('workspace', () => onOpenSettings('agent-roles'));
    };
    window.addEventListener('pi:manage-agents', manageAgents);
    return () => window.removeEventListener('pi:manage-agents', manageAgents);
  }, [onOpenSettings]);

  const openedProject = useRef(requestedProject);
  useEffect(() => {
    if (!requestedProject || openedProject.current === requestedProject) return;
    openedProject.current = requestedProject;
    setFocusComposer(true);
    navigate({ level: 'project', cwd: requestedProject.cwd });
  }, [navigate, requestedProject]);

  // Deep links from status bar, settings, plugins and notifications.
  useEffect(() => {
    if (section === previousSection.current) return;
    previousSection.current = section;
    if (section === 'plugins' || section === 'plans' || section === 'mobile' || section === 'hosts') {
      if (pageSection(route) !== section) navigate({ level: 'capabilities', tab: section });
    }
  }, [section, navigate, route]);

  const refresh = useCallback(async () => {
    const id = ++request.current;
    try {
      const [allThreads, attention] = await Promise.all([
        window.piApi.teamThreadsList(undefined, { includeSettled: true }),
        window.piApi.teamAttention(),
      ]);
      if (id !== request.current) return;
      setThreads(allThreads);
      setNeedsYouCount(attention.counts.total);
      setError('');
    } catch (cause) {
      if (id === request.current) setError(errorText(cause));
    } finally {
      if (id === request.current) setLoadingBoards(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    let timer: number | undefined;
    const unsubscribe = window.piApi.onTeamStateChanged(event => {
      if (event?.kind === 'bot') invalidateSubagentProfiles();
      if (timer != null) return;
      timer = window.setTimeout(() => { timer = undefined; void refresh(); }, event?.streaming ? 400 : 80);
    });
    const badges = window.piApi.onAttentionBadgeChanged(counts => setNeedsYouCount(counts.total));
    return () => { window.clearTimeout(timer); unsubscribe(); badges(); };
  }, [refresh]);

  useEffect(() => {
    if (route.level !== 'project') return;
    let current = true;
    const loadBots = () => {
      void window.piApi.teamBotsList().then(list => { if (current) setBots(list); })
        .catch(cause => { if (current) setError(errorText(cause)); });
    };
    loadBots();
    const offTeam = window.piApi.onTeamStateChanged(event => {
      if (event?.kind === 'bot') loadBots();
    });
    return () => {
      current = false;
      offTeam();
    };
  }, [route]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || isComposingKey(e)) return;
      if (document.querySelector('dialog[open]:not(.spatial-drawer)')) return;
      const targetEl = e.target as HTMLElement | null;
      const inEditable = Boolean(targetEl?.closest?.('input, textarea, [contenteditable="true"], .xterm, .monaco-editor'));
      const historyBack = !inEditable && (
        (e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && e.key === '[')
        || (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.key === 'ArrowLeft')
      );
      const historyForward = !inEditable && (
        (e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && e.key === ']')
        || (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.key === 'ArrowRight')
      );
      if (historyBack || historyForward) {
        if (stepHistory(historyBack ? -1 : 1)) {
          e.preventDefault();
          setSwitcher(null);
        }
        return;
      }
      const drawer = matchesShortcut(e, shortcuts.toggleSidebar);
      const scratch = matchesShortcut(e, shortcuts.scratchpad);
      // Cmd/Ctrl+K belongs to the settings search while that page is open.
      if (settingsOpen && !drawer && !scratch) return;
      if (!scratchpad && 'cwd' in route && matchesShortcut(e, shortcuts.togglePanel)) {
        e.preventDefault();
        toggleFiles();
        return;
      }
      const search = matchesShortcut(e, shortcuts.palette);
      const create = matchesShortcut(e, shortcuts.newChat);
      if (!search && !drawer && !scratch && !create) return;
      if (search && (e.target as Element)?.closest?.('.xterm')) return;
      e.preventDefault();
      if (search || drawer) {
        const mode = search ? 'search' : 'drawer';
        setSwitcher(previous => previous === mode ? null : mode);
      } else if (scratch) {
        setSwitcher(null);
        void visit({ level: 'scratchpad' });
      } else if (scratchpad) {
        setSwitcher(null);
        onNewScratchpad();
      } else if (route.level === 'project') {
        setSwitcher(null);
        document.querySelector<HTMLElement>('.spatial-quick-launch .composer-editor, .spatial-quick-launch textarea')?.focus();
      } else if (route.level === 'board') {
        setSwitcher(null);
        setFocusComposer(true);
        navigate({ level: 'project', cwd: route.cwd });
      } else setSwitcher('projects');
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [settingsOpen, scratchpad, route, navigate, visit, onNewScratchpad, shortcuts, toggleFiles, stepHistory]);

  const handleTeamRouteBridge = (next: TeamRoute) => {
    if (next.view === 'thread') navigate({ level: 'board', cwd: next.cwd, threadId: next.threadId, tab: next.tab || 'board' });
    else if (next.view === 'members') {
      void changeStudioPage('workspace', () => onOpenSettings(next.subview === 'templates' ? 'agent-templates' : 'agent-roles'));
    } else if (next.cwd) navigate({ level: 'project', cwd: next.cwd });
    else navigate({ level: 'desktop' });
  };

  const projectName = 'cwd' in route ? workspaces.find(ws => ws.cwd === route.cwd)?.name : undefined;
  const activeBoard = route.level === 'board' ? threads.find(t => t.id === route.threadId) : undefined;
  const recentBoardThread = lastBoardRoute ? threads.find(t => t.id === lastBoardRoute.threadId) : undefined;
  const recentBoard = lastBoardRoute
    && (loadingBoards || Boolean(recentBoardThread))
    && !(location.level === 'board' && location.threadId === lastBoardRoute.threadId)
    ? {
        route: lastBoardRoute,
        title: recentBoardThread?.title || '最近会话',
        project: workspaces.find(ws => ws.cwd === lastBoardRoute.cwd)?.name || shortPath(lastBoardRoute.cwd),
        running: recentBoardThread?.displayState === 'running',
      }
    : undefined;
  const teamProps = { onNavigate: handleTeamRouteBridge, workspaces, loadingProjects, onReloadProjects, onOpenSettings };
  const navigation = route.level === 'capabilities' ? capabilityNavigation(
    route.tab, capabilityPages,
    tab => navigate({ level: 'capabilities', tab }),
  ) : [];
  function locationLinks(): LocationLink[] {
    if (location.level === 'settings') return settingsLinks;
    if (location.level === 'scratchpad') return [
      { id: 'new', label: '新建草稿', icon: SquarePen, select: onNewScratchpad },
      ...scratchHistory.items.map(item => ({
        id: item.id, label: item.title || '未命名草稿', icon: MessageSquare, group: '历史记录',
        active: item.id === scratchHistory.active, select: () => scratchHistory.open(item.id),
      })),
    ];
    return navigation.flatMap(group => group.items);
  }
  const fileTrigger = <button type="button" aria-label="项目文件" title={'项目文件 ' + formatShortcut(shortcuts.togglePanel)}
    className="spatial-icon-btn spatial-file-trigger" onClick={toggleFiles}
    aria-pressed={filesOpen && activeLabel === '项目文件'} aria-controls="spatial-files">
    <FolderTree size={16} />
  </button>;

  function sidebarContent(): Pick<ComponentProps<typeof StudioSidebar>, 'name' | 'children'> | null {
    switch (location.level) {
      case 'board':
        if (activeBoard?.kind === 'race_group') return null;
        return { name: 'thread', children: <BoardViews route={location} board={activeBoard} onNavigate={navigate} /> };
      case 'scratchpad':
        return { name: 'scratch', children: <ScratchpadNavigation onNew={onNewScratchpad} history={scratchHistoryList} /> };
      case 'capabilities':
        return { name: 'capabilities', children: <CapabilitiesNavigation navigation={navigation} /> };
      case 'settings':
        return {
          name: 'settings',
          children: (closed, toggle) => <div className="spatial-settings-nav">{renderSettingsNavigation(closed, toggle)}</div>,
        };
      default:
        return null;
    }
  }
  const sidebar = sidebarContent();

  return (
    <div className="spatial-shell">
      <SpatialHeader route={location} projectName={projectName} needsYouCount={needsYouCount}
        switcher={switcher} shortcuts={shortcuts}
        onSwitch={setSwitcher}
        onOpenNeedsYou={() => { activatePanel('待处理事项'); setNeedsYouOpen(true); }}
        board={activeBoard}
        actions={location.level === 'project' ? fileTrigger : undefined} />
      <div className="spatial-workspace" data-page={location.level}>
        <ToolPanelAnchor />
        {sidebar && <StudioSidebar {...sidebar} recentBoard={recentBoard} onNavigate={target => void visit(target)} onOpenSettings={visitSettings} />}
        {/* Preserve terminal, board and editor state while the content area shows another page. */}
        <div className="spatial-base" hidden={!!closePage}>
          <div className="spatial-body" data-page={route.level}>
            <PageRegion>
              {error && <div role="alert" className="spatial-error">{error}<button onClick={() => void refresh()}>重试</button></div>}
              {route.level === 'desktop' && (
                <DesktopFoldersView covers={covers} onChooseCover={choose} workspaces={workspaces} threads={threads} loading={loadingProjects} loadingBoards={loadingBoards}
                  recentBoard={recentBoard}
                  onOpenScratchpad={() => void visit({ level: 'scratchpad' })}
                  onOpenCapabilities={() => void visit({ level: 'capabilities', tab: 'plugins' })}
                  onOpenSettings={visitSettings}
                  onOpenRecentBoard={recentBoard ? () => void visit(recentBoard.route) : undefined}
                  onOpenProject={(cwd, compose) => {
                    setFocusComposer(!!compose);
                    void changeStudioPage('project', () => navigate({ level: 'project', cwd }));
                  }}
                  onOpenBoard={t => void visit({ level: 'board', cwd: t.workspace, threadId: t.id, tab: 'board' })}
                  onAddProject={onAddProject}
                  onDeleteProject={onRemoveProject ? async (ws) => {
                    await onRemoveProject(ws.cwd);
                    drafts.current.delete(ws.cwd);
                    if (lastBoardRoute?.cwd === ws.cwd) {
                      setLastBoardRoute(null);
                      writeLastBoardRoute(null);
                    }
                    if ('cwd' in currentRoute.current && currentRoute.current.cwd === ws.cwd) {
                      navigate({ level: 'desktop' });
                    }
                    await refresh();
                  } : undefined} />
              )}
              {route.level === 'project' && (
                <ProjectGalleryView key={route.cwd} cwd={route.cwd} projectName={projectName || shortPath(route.cwd)}
                  cover={covers[coverId(route.cwd)]} onBack={() => void visit({ level: 'desktop' })}
                  threads={threads} bots={bots} loadingBoards={loadingBoards} drafts={drafts.current} focusComposer={focusComposer}
                  onOpenBoard={threadId => void visit({ level: 'board', cwd: route.cwd, threadId, tab: 'board' })}
                  onDeleteBoard={async (thread) => {
                    await window.piApi.teamThreadDelete(thread.id);
                    if (lastBoardRoute?.threadId === thread.id) {
                      setLastBoardRoute(null);
                      writeLastBoardRoute(null);
                    }
                    await refresh();
                  }}
                  onQuickCreate={async (input: TeamThreadCreateInput) => {
                    const created = await window.piApi.teamThreadCreate(route.cwd, input);
                    const board = 'thread' in created ? created.thread : created;
                    void refresh();
                    if (currentRoute.current !== route) return;
                    navigate({ level: 'board', cwd: route.cwd, threadId: board.id, tab: 'board' });
                  }} />
              )}
              {route.level === 'board' && <Suspense fallback={<PageLoading>正在打开画板…</PageLoading>}>
                <TeamCanvas {...teamProps} key={route.threadId} fileTrigger={fileTrigger}
                  onOpenFile={path => { setFileRequest({ cwd: route.cwd, path }); setFilesOpen(true); }}
                  route={{ view: 'thread', cwd: route.cwd, threadId: route.threadId, tab: route.tab || 'board' }} />
              </Suspense>}
              {route.level === 'capabilities' && (
                <CapabilitiesHub navigation={navigation}>
                  <Suspense fallback={<PageLoading>正在打开能力中心…</PageLoading>}>
                    {route.tab === 'plugins' && renderPluginsHub()}
                    {route.tab === 'plans' && renderPlans()}
                    {route.tab === 'hosts' && renderHosts()}
                    {route.tab === 'mobile' && renderMobile()}
                  </Suspense>
                </CapabilitiesHub>
              )}
            </PageRegion>
          </div>
          {filesOpen && 'cwd' in route && <Suspense fallback={null}>
            <ProjectFiles key={route.cwd} cwd={route.cwd} request={fileRequest} consume={setFileRequest}
              onClose={() => setFilesOpen(false)} />
          </Suspense>}
        </div>
        {children}
        <PanelOutlet />
      </div>
      {switcher && <SpatialQuickDrawer key={switcher} mode={switcher} route={location} workspaces={workspaces} threads={threads}
        locationLinks={switcher === 'location' ? locationLinks() : []}
        recentBoard={recentBoard}
        backLabel={location.level === 'capabilities' && lastBoardRoute ? '返回最近会话' : undefined}
        onBack={closePage || returnFromCapabilities}
        onClose={() => setSwitcher(null)} onNavigate={visit} onOpenSettings={visitSettings} />}
      {needsYouOpen && <NeedsYouModal onClose={() => setNeedsYouOpen(false)}
        onOpenBoard={(cwd, threadId, tab) => void visit({ level: 'board', cwd, threadId, tab: tab || 'board' })}
        onChanged={refresh} />}
    </div>
  );
}

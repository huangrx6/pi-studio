import { PanelOutlet, usePanelNavigation } from '../../shared/ui/PanelDock';
import { FolderTree, MessageSquare, SquarePen } from 'lucide-react';
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import type { PiWorkspace } from '../layout/app-types';
import { ToolPanelAnchor } from '../layout/ToolPanelLauncher';
import type { TeamBot, TeamRoute, TeamThread, TeamThreadCreateInput } from '../../types/team';
import type { SettingsTab, SidebarSection } from '../layout/app-shell-config';
import { hostsMenu, mobileMenu, pluginMenu, settingsPages } from '../layout/app-shell-config';
import type { ThemePreference } from '../../shared/lib/preferences';
import { SUBSTATE_LABEL } from '../../features/team/team-display';
import { buildCommandPaletteItems, type PaletteActionEntry, type PaletteCapabilityEntry } from './command-palette';
import { NeedsYouModal } from '../../features/team/NeedsYouModal';
import { PageLoading, PageRegion } from '../../shared/ui/PageLoading';
import { errorText } from '../../shared/lib/error-text';
import { formatShortcut, matchesShortcut } from '../../shared/lib/shortcuts';
import { isComposingKey } from '../../shared/lib/keyboard-navigation';
import {
  pushSpatialHistory,
  readLastBoardRoute,
  readSpatialRoute,
  sameSpatialLocation,
  stepSpatialHistory,
  writeLastBoardRoute,
  writeSpatialRoute,
  type BoardRoute,
  type SpatialHistoryState,
  type SpatialLocation,
  type SpatialRoute,
} from './spatial-types';
import { groupProjects, shortPath, type ProjectFilter } from './boards';
import { cancelStudioPageTransition, changeStudioPage } from '../../shared/lib/studio-transition';
import { invalidateSubagentProfiles } from '../../features/subagents/useSubagentProfiles';
import { BoardViews, SpatialHeader } from './SpatialHeader';
import { ProjectNavigation, StudioSidebar } from './StudioSidebar';
import { ScratchpadNavigation } from './Scratchpad';
import { DesktopFoldersView, projectCovers } from './DesktopFoldersView';
import { ProjectGalleryView } from './ProjectGalleryView';
import { SpatialQuickDrawer, type LocationLink, type SwitchMode } from './SpatialQuickDrawer';
import { CapabilitiesHub, CapabilitiesNavigation, capabilityNavigation, type CapabilityPages } from './CapabilitiesHub';
import '../styles/spatial.css';
import '../styles/project-desk.css';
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
  theme?: ThemePreference;
  onThemeChange?: (theme: ThemePreference) => void;
  onToggleToolWindow?: () => void;
  onOpenTerminal?: () => void;
  onOpenBrowser?: () => void;
  onOpenUpdateDialog?: () => void;
  updateEntry: ReactNode;
  settingsLinks: LocationLink[];
  renderSettingsNavigation: () => ReactNode;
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
  theme, onThemeChange, onToggleToolWindow, onOpenTerminal, onOpenBrowser, onOpenUpdateDialog,
  updateEntry, settingsLinks, renderSettingsNavigation, scratchHistory, scratchHistoryList, capabilityPages, renderPluginsHub, renderPlans, renderHosts, renderMobile, children,
}: SpatialStudioShellProps) {
  const [route, setRoute] = useState<Page>(() => {
    const saved = readSpatialRoute();
    return saved.level === 'scratchpad' ? { level: 'desktop' } : saved;
  });
  const [lastBoardRoute, setLastBoardRoute] = useState<BoardRoute | null>(() => {
    const saved = readSpatialRoute();
    return saved.level === 'board' ? saved : readLastBoardRoute();
  });
  const [loadingBoards, setLoadingBoards] = useState(true);
  const [threads, setThreads] = useState<TeamThread[]>([]);
  const [projectFilter, setProjectFilter] = useState<ProjectFilter>('all');
  const [switcher, setSwitcher] = useState<SwitchMode | null>(null);
  const showProjects = route.level === 'desktop' || route.level === 'project' || switcher === 'search';
  const projectGroups = useMemo(() => showProjects
    ? groupProjects(workspaces, threads)
    : { all: [], needs_you: [], running: [] }, [showProjects, workspaces, threads]);
  const covers = useMemo(() => projectCovers(projectGroups.all), [projectGroups.all]);
  const [bots, setBots] = useState<TeamBot[]>([]);
  const [needsYouCount, setNeedsYouCount] = useState(0);
  const [filesOpen, setFilesOpen] = useState(false);
  const [fileRequest, setFileRequest] = useState<{ cwd: string; path: string }>();
  const { activate: activatePanel, activeLabel, dismissActive } = usePanelNavigation();
  const toggleFiles = useCallback(() => {
    if (!filesOpen) setFilesOpen(true);
    else if (activeLabel !== '项目文件') activatePanel('项目文件');
    else dismissActive?.();
  }, [activatePanel, activeLabel, dismissActive, filesOpen]);
  const [needsYouOpen, setNeedsYouOpen] = useState(false);
  const needsYouActive = needsYouOpen && activeLabel === '待处理事项';
  const toggleNeedsYou = useCallback(() => {
    if (needsYouActive) dismissActive?.();
    else if (needsYouOpen) activatePanel('待处理事项');
    else setNeedsYouOpen(true);
  }, [activatePanel, dismissActive, needsYouActive, needsYouOpen]);
  const [focusComposer, setFocusComposer] = useState(false);
  const [error, setError] = useState('');
  const drafts = useRef(new Map<string, string>());
  const scratchpad = section === 'temporary' && !settingsOpen;
  const location: SpatialLocation = settingsOpen ? { level: 'settings' } : scratchpad ? { level: 'scratchpad' } : route;
  const historyRef = useRef<SpatialHistoryState>({ entries: [location], index: 0 });
  const steppingHistoryRef = useRef(false);
  const [historyNav, setHistoryNav] = useState({ canBack: false, canForward: false });
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try {
      return localStorage.getItem('studio.sidebar.v6.closed') === 'true';
    } catch {
      return false;
    }
  });
  const syncHistoryNav = useCallback((state: SpatialHistoryState) => {
    setHistoryNav({
      canBack: state.index > 0,
      canForward: state.index < state.entries.length - 1,
    });
  }, []);
  useEffect(() => {
    onLocationChange?.(location);
    if (steppingHistoryRef.current) {
      steppingHistoryRef.current = false;
      syncHistoryNav(historyRef.current);
      return;
    }
    historyRef.current = pushSpatialHistory(historyRef.current, location);
    syncHistoryNav(historyRef.current);
  }, [
    onLocationChange,
    syncHistoryNav,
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
  const visitSettings = useCallback(() => { onOpenSettings(); }, [onOpenSettings]);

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
    syncHistoryNav(state);
    steppingHistoryRef.current = true;
    applyLocation(next);
    return true;
  }, [applyLocation, syncHistoryNav]);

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
      onOpenSettings('agent-roles');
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
      if (!scratchpad && !settingsOpen && 'cwd' in route && matchesShortcut(e, shortcuts.togglePanel)) {
        e.preventDefault();
        toggleFiles();
        return;
      }
      const search = matchesShortcut(e, shortcuts.palette);
      const create = !settingsOpen && matchesShortcut(e, shortcuts.newChat);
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
      onOpenSettings(next.subview === 'templates' ? 'agent-templates' : 'agent-roles');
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
  const sourceTitle = location.level === 'board' ? activeBoard?.title || '画板'
    : location.level === 'project' ? projectName || shortPath(location.cwd)
    : location.level === 'desktop' ? '项目'
    : locationLinks().find(item => item.active)?.label || (location.level === 'scratchpad' ? '临时对话' : '设置');
  const fileTrigger = <button type="button" aria-label="项目文件" title={'项目文件 ' + formatShortcut(shortcuts.togglePanel)}
    className="window-nav-btn spatial-file-trigger" onClick={toggleFiles}
    aria-pressed={filesOpen && activeLabel === '项目文件'} aria-controls="spatial-files">
    <FolderTree size={16} />
  </button>;

  function openProject(cwd: string) {
    if (route.level === 'project' && route.cwd === cwd) return;
    setFocusComposer(false);
    void changeStudioPage('project', () => navigate({ level: 'project', cwd }));
  }

  function sidebarContent(): Pick<ComponentProps<typeof StudioSidebar>, 'name' | 'children'> | null {
    switch (location.level) {
      case 'desktop':
      case 'project':
        return {
          name: 'projects',
          children: <ProjectNavigation groups={projectGroups} active={location.level === 'desktop' ? projectFilter : undefined}
            current={location.level === 'project' ? location.cwd : undefined} onOpenProject={openProject}
            onFilter={filter => {
              if (location.level === 'desktop' && filter === projectFilter) return;
              void changeStudioPage('project', () => {
                setProjectFilter(filter);
                if (location.level === 'project') navigate({ level: 'desktop' });
              });
            }}
            onAddProject={onAddProject} onSearch={() => setSwitcher('projects')} />,
        };
      case 'board':
        if (activeBoard?.kind === 'race_group') return null;
        return { name: 'thread', children: <BoardViews route={location} board={activeBoard}
          onNavigate={next => void changeStudioPage('project', () => navigate(next))} /> };
      case 'scratchpad':
        return { name: 'scratch', children: <ScratchpadNavigation onNew={onNewScratchpad} history={scratchHistoryList} /> };
      case 'capabilities':
        return { name: 'capabilities', children: <CapabilitiesNavigation navigation={navigation} /> };
      case 'settings':
        return {
          name: 'settings',
          children: <div className="spatial-settings-nav">{renderSettingsNavigation()}</div>,
        };
      default:
        return null;
    }
  }
  const sidebar = sidebarContent();

  const historyControls = useMemo(() => ({
    canBack: historyNav.canBack,
    canForward: historyNav.canForward,
    onBack: () => { stepHistory(-1); },
    onForward: () => { stepHistory(1); },
  }), [historyNav.canBack, historyNav.canForward, stepHistory]);

  const openGlobalSearch = useCallback(() => {
    setSwitcher(previous => previous === 'search' ? null : 'search');
  }, []);

  const paletteItems = useMemo(() => {
    if (switcher !== 'search') return undefined;

    const openProjectFilter = (filter: ProjectFilter) => {
      setProjectFilter(filter);
      if (location.level === 'desktop') return;
      void visit({ level: 'desktop' });
    };

    const openScratchpadAction = (action: () => void) => {
      if (settingsOpen) {
        void onCloseSettings({ restoreFocus: false, navigate: action });
      } else {
        action();
      }
    };

    const continueItems: PaletteActionEntry[] = [];
    if (recentBoard) {
      continueItems.push({
        id: 'continue:recent-board',
        group: '继续工作',
        title: `继续画板：${recentBoard.title}`,
        subtitle: recentBoard.project,
        badge: recentBoard.running ? '运行中' : '最近打开',
        badgeTone: recentBoard.running ? 'running' : undefined,
        iconKey: 'continue-board',
        keywords: [recentBoard.title, recentBoard.project, '继续', '最近', 'resume', 'recent'],
        select: () => void visit(recentBoard.route),
      });
    }
    if (needsYouCount > 0) {
      continueItems.push({
        id: 'continue:needs-you',
        group: '继续工作',
        title: '查看待处理事项',
        subtitle: '审批、回答或处理中断的画板任务',
        badge: `${needsYouCount} 项`,
        badgeTone: 'needs_you',
        iconKey: 'inbox',
        keywords: ['待处理', '收件箱', '审批', '阻塞', 'inbox', 'attention', 'needs'],
        select: toggleNeedsYou,
      });
    }

    const contextActions: PaletteActionEntry[] = [];
    if (location.level === 'board') {
      const currentTab = location.tab || 'board';
      const boardTabEntries: Array<{ tab: 'board' | 'chat' | 'diff' | 'terminal'; label: string; iconKey: string; keywords: string[] }> = [
        { tab: 'board', label: '切换到画板视图', iconKey: 'view-board', keywords: ['画板', '视图', 'board', 'canvas'] },
        { tab: 'chat', label: '切换到对话视图', iconKey: 'view-chat', keywords: ['对话', '消息', 'chat', 'conversation'] },
        { tab: 'diff', label: '切换到代码变更', iconKey: 'view-diff', keywords: ['变更', '差异', 'diff', 'git', 'code'] },
        { tab: 'terminal', label: '切换到画板终端', iconKey: 'view-terminal', keywords: ['终端', '命令行', 'terminal', 'shell'] },
      ];
      for (const entry of boardTabEntries) {
        contextActions.push({
          id: `context:board-tab:${entry.tab}`,
          group: '当前画板',
          title: entry.label,
          subtitle: activeBoard?.title || projectName,
          current: currentTab === entry.tab,
          featured: currentTab !== entry.tab,
          iconKey: entry.iconKey,
          keywords: entry.keywords,
          select: () => void visit({ ...location, tab: entry.tab }),
        });
      }
      contextActions.push({
        id: 'context:files',
        group: '当前画板',
        title: filesOpen ? '收起项目文件面板' : '打开项目文件面板',
        subtitle: projectName || shortPath(location.cwd),
        shortcut: formatShortcut(shortcuts.togglePanel),
        iconKey: 'files',
        keywords: ['文件', '目录', '代码', '侧栏', 'files', 'explorer', 'tree'],
        select: toggleFiles,
      });
      contextActions.push({
        id: 'context:parent-project',
        group: '当前画板',
        title: `返回项目「${projectName || shortPath(location.cwd)}」`,
        subtitle: '查看该项目下的全部画板',
        featured: false,
        iconKey: 'project',
        keywords: ['返回', '项目', '画板列表', 'back', 'project'],
        select: () => void visit({ level: 'project', cwd: location.cwd }),
      });
    } else if (location.level === 'project') {
      contextActions.push({
        id: 'context:new-board',
        group: '当前项目',
        title: '在当前项目新建画板',
        subtitle: projectName || shortPath(location.cwd),
        shortcut: formatShortcut(shortcuts.newChat),
        iconKey: 'add-project',
        keywords: ['新建', '画板', '任务', 'new', 'board', 'create'],
        select: () => {
          document.querySelector<HTMLElement>('.spatial-quick-launch .composer-editor, .spatial-quick-launch textarea')?.focus();
        },
      });
      contextActions.push({
        id: 'context:files',
        group: '当前项目',
        title: filesOpen ? '收起项目文件面板' : '打开项目文件面板',
        subtitle: projectName || shortPath(location.cwd),
        shortcut: formatShortcut(shortcuts.togglePanel),
        iconKey: 'files',
        keywords: ['文件', '目录', 'files', 'tree'],
        select: toggleFiles,
      });
    }

    const globalActions: PaletteActionEntry[] = [
      {
        id: 'action:add-project',
        group: '快捷操作',
        title: '添加项目',
        subtitle: '选择本地文件夹或远程工作区',
        iconKey: 'add-project',
        featured: true,
        keywords: ['添加', '新增', '打开', '文件夹', '项目', '工作区', 'add', 'open', 'project', 'folder', 'workspace'],
        select: onAddProject,
      },
      {
        id: 'action:new-scratchpad',
        group: '快捷操作',
        title: '新建临时对话',
        subtitle: '快速开启一段轻量化草稿对话',
        shortcut: formatShortcut(shortcuts.scratchpad),
        iconKey: 'new-scratchpad',
        featured: true,
        keywords: ['新建', '临时对话', '草稿', '快速对话', 'scratchpad', 'temporary', 'chat'],
        select: () => openScratchpadAction(onNewScratchpad),
      },
    ];

    if (needsYouCount === 0) {
      globalActions.push({
        id: 'action:needs-you',
        group: '快捷操作',
        title: '打开待处理事项',
        subtitle: '查看等待审批或回复的画板任务',
        iconKey: 'inbox',
        keywords: ['待处理', '收件箱', '审批', 'inbox', 'attention'],
        select: toggleNeedsYou,
      });
    }

    if (onOpenTerminal) {
      globalActions.push({
        id: 'action:open-terminal',
        group: '快捷操作',
        title: '打开终端',
        subtitle: '优先复用当前项目工作目录',
        shortcut: formatShortcut(shortcuts.openTerminal),
        iconKey: 'terminal',
        featured: true,
        keywords: ['终端', '命令行', 'shell', 'zsh', 'terminal', 'cli'],
        select: onOpenTerminal,
      });
    }

    if (onOpenBrowser) {
      globalActions.push({
        id: 'action:open-browser',
        group: '快捷操作',
        title: '新建浏览器标签页',
        subtitle: '在内置工具面板中打开浏览器',
        shortcut: formatShortcut(shortcuts.openBrowser),
        iconKey: 'browser',
        featured: true,
        keywords: ['浏览器', '网页', 'browser', 'web', 'tab'],
        select: onOpenBrowser,
      });
    }

    if (onToggleToolWindow) {
      globalActions.push({
        id: 'action:toggle-tool-window',
        group: '快捷操作',
        title: '打开 / 收起工具面板',
        subtitle: '终端与内嵌浏览器浮动工作区',
        shortcut: formatShortcut(shortcuts.toggleToolWindow),
        iconKey: 'tool-window',
        keywords: ['工具面板', '浮窗', '浮动工作区', 'tool', 'panel', 'window'],
        select: onToggleToolWindow,
      });
    }

    if (sidebar) {
      globalActions.push({
        id: 'action:toggle-sidebar',
        group: '快捷操作',
        title: sidebarCollapsed ? '展开侧边栏' : '收起侧边栏',
        subtitle: '调整主画布阅读视野',
        iconKey: 'sidebar',
        keywords: ['侧边栏', '折叠', '展开', '收起', 'sidebar', 'rail'],
        select: () => { void changeStudioPage('rail', () => setSidebarCollapsed(closed => !closed)); },
      });
    }

    if (onThemeChange) {
      const resolvedDark = theme === 'dark'
        || (theme === 'system' && typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark');
      const quickTarget: ThemePreference = resolvedDark ? 'light' : 'dark';
      globalActions.push({
        id: 'action:theme-toggle',
        group: '快捷操作',
        title: resolvedDark ? '切换到浅色外观' : '切换到深色外观',
        subtitle: `当前：${theme === 'system' ? '跟随系统' : theme === 'dark' ? '深色' : '浅色'}`,
        iconKey: resolvedDark ? 'theme-light' : 'theme-dark',
        featured: true,
        keywords: ['外观', '主题', '切换主题', '暗色', '深色', '浅色', '亮色', 'theme', 'dark', 'light', 'appearance'],
        select: () => onThemeChange(quickTarget),
      });
      const themeOptions: Array<{ value: ThemePreference; title: string; iconKey: string; keywords: string[] }> = [
        { value: 'light', title: '外观：浅色模式', iconKey: 'theme-light', keywords: ['浅色', '亮色', '日间', 'light', 'theme', '外观'] },
        { value: 'dark', title: '外观：深色模式', iconKey: 'theme-dark', keywords: ['深色', '暗色', '夜间', 'dark', 'theme', '外观'] },
        { value: 'system', title: '外观：跟随系统', iconKey: 'theme-system', keywords: ['系统', '自动', '跟随系统', 'system', 'auto', 'theme', '外观'] },
      ];
      for (const opt of themeOptions) {
        globalActions.push({
          id: `action:theme:${opt.value}`,
          group: '外观切换',
          title: opt.title,
          current: theme === opt.value,
          iconKey: opt.iconKey,
          keywords: opt.keywords,
          select: () => onThemeChange(opt.value),
        });
      }
    }

    if (historyNav.canBack) {
      globalActions.push({
        id: 'action:history-back',
        group: '导航控制',
        title: '返回上一页',
        shortcut: '⌘[',
        iconKey: 'history-back',
        keywords: ['后退', '上一页', '返回', 'back', 'history'],
        select: () => { stepHistory(-1); },
      });
    }
    if (historyNav.canForward) {
      globalActions.push({
        id: 'action:history-forward',
        group: '导航控制',
        title: '前进到下一页',
        shortcut: '⌘]',
        iconKey: 'history-forward',
        keywords: ['前进', '下一页', 'forward', 'history'],
        select: () => { stepHistory(1); },
      });
    }
    if (onOpenUpdateDialog) {
      globalActions.push({
        id: 'action:check-update',
        group: '快捷操作',
        title: '检查软件更新',
        subtitle: '查看版本状态与更新日志',
        iconKey: 'update',
        keywords: ['更新', '版本', '升级', 'update', 'version', 'release'],
        select: onOpenUpdateDialog,
      });
    }

    const spaceEntries: PaletteActionEntry[] = [
      {
        id: 'space:desktop:all',
        group: '工作台空间',
        title: '项目空间',
        subtitle: workspaces.length ? `${workspaces.length} 个项目` : '管理本地与远程项目',
        current: location.level === 'desktop' && projectFilter === 'all',
        featured: true,
        iconKey: 'projects-all',
        keywords: ['项目空间', '全部项目', '桌面', '首页', 'desktop', 'projects', 'home'],
        select: () => openProjectFilter('all'),
      },
      {
        id: 'space:desktop:needs_you',
        group: '工作台空间',
        title: '待处理项目',
        subtitle: '聚焦需要你介入的项目与画板',
        badge: projectGroups.needs_you.length > 0 ? `${projectGroups.needs_you.length}` : undefined,
        badgeTone: projectGroups.needs_you.length > 0 ? 'needs_you' : undefined,
        current: location.level === 'desktop' && projectFilter === 'needs_you',
        iconKey: 'projects-needs-you',
        keywords: ['待处理', '待处理项目', '审批', 'needs', 'pending', 'inbox'],
        select: () => openProjectFilter('needs_you'),
      },
      {
        id: 'space:desktop:running',
        group: '工作台空间',
        title: '运行中的项目',
        subtitle: '查看正在执行智能体任务的项目',
        badge: projectGroups.running.length > 0 ? `${projectGroups.running.length}` : undefined,
        badgeTone: projectGroups.running.length > 0 ? 'running' : undefined,
        current: location.level === 'desktop' && projectFilter === 'running',
        iconKey: 'projects-running',
        keywords: ['运行中', '进行中', '运行中的项目', 'running', 'active'],
        select: () => openProjectFilter('running'),
      },
      {
        id: 'space:scratchpad',
        group: '工作台空间',
        title: '临时对话',
        subtitle: scratchHistory.items.length ? `${scratchHistory.items.length} 条草稿记录` : '不绑定项目的轻量对话空间',
        current: location.level === 'scratchpad',
        featured: true,
        iconKey: 'scratchpad',
        keywords: ['临时对话', '草稿纸', 'scratchpad', 'temporary'],
        select: () => void visit({ level: 'scratchpad' }),
      },
      {
        id: 'space:capabilities',
        group: '工作台空间',
        title: '能力中心',
        subtitle: '插件、MCP、技能、计划任务、远程主机与移动端',
        current: location.level === 'capabilities',
        featured: true,
        iconKey: 'capabilities',
        keywords: ['能力中心', '插件', '技能', '计划', '主机', 'capabilities', 'plugins', 'mcp'],
        select: () => void visit({ level: 'capabilities', tab: 'plugins' }),
      },
      {
        id: 'space:settings',
        group: '工作台空间',
        title: '系统设置',
        subtitle: '外观、模型、权限、终端、网络与数据',
        shortcut: formatShortcut(shortcuts.settings),
        current: location.level === 'settings',
        featured: true,
        iconKey: 'settings',
        keywords: ['设置', '系统设置', '偏好', 'settings', 'preferences'],
        select: visitSettings,
      },
    ];

    const capabilityKeywords: Record<string, string[]> = {
      plugins: ['插件', '插件市场', '安装', 'plugins', 'marketplace'],
      mcp: ['MCP', '工具服务', '模型上下文协议', 'server', 'tools'],
      skills: ['技能', '技能仓库', 'skills'],
      extensions: ['扩展', '扩展管理', 'extensions'],
      schedule: ['日程', '定时', '日历', '计划任务', 'schedule', 'cron'],
      plans: ['计划', '自动化', '全部计划', 'plans', 'automation'],
      runs: ['运行记录', '执行历史', '计划日志', 'runs', 'history'],
      list: ['远程主机', 'SSH', '服务器', '主机管理', 'hosts', 'remote'],
      workspaces: ['远程文件', '远程工作区', 'remote files', 'workspaces'],
      tunnels: ['端口映射', '隧道', '转发', 'tunnels', 'port', 'forward'],
      placements: ['后台任务', '远程任务', 'placements', 'jobs'],
      pairing: ['扫码配对', '二维码', '手机配对', '远程控制', 'pairing', 'qr', 'mobile'],
      devices: ['设备管理', '已配对设备', '手机端', 'devices', 'mobile'],
    };

    const capabilityDefs: Array<{
      tab: 'plugins' | 'plans' | 'hosts' | 'mobile';
      groupLabel: string;
      items: readonly { id: string; label: string }[];
      iconMap: Record<string, string>;
    }> = [
      {
        tab: 'plugins',
        groupLabel: '能力扩展',
        items: pluginMenu,
        iconMap: { plugins: 'studio:plugins', mcp: 'studio:mcp', skills: 'studio:skills', extensions: 'studio:extensions' },
      },
      {
        tab: 'plans',
        groupLabel: '计划任务',
        items: [
          { id: 'schedule', label: '执行日程' },
          { id: 'plans', label: '全部计划' },
          { id: 'runs', label: '运行记录' },
        ],
        iconMap: { schedule: 'studio:schedule', plans: 'studio:plans', runs: 'studio:runs' },
      },
      {
        tab: 'hosts',
        groupLabel: '远程主机',
        items: hostsMenu,
        iconMap: { list: 'studio:hosts', workspaces: 'studio:files', tunnels: 'studio:ports', placements: 'studio:jobs' },
      },
      {
        tab: 'mobile',
        groupLabel: '移动端',
        items: mobileMenu,
        iconMap: { pairing: 'studio:pairing', devices: 'studio:devices' },
      },
    ];

    const capabilities: PaletteCapabilityEntry[] = capabilityDefs.flatMap(group => {
      const controller = capabilityPages[group.tab];
      return group.items.map(item => ({
        tab: group.tab,
        pageId: item.id,
        groupLabel: group.groupLabel,
        label: item.label,
        iconKey: group.iconMap[item.id] || 'capabilities',
        active: location.level === 'capabilities' && location.tab === group.tab && controller.value === item.id,
        keywords: capabilityKeywords[item.id] || [],
        select: () => {
          (controller.select as (value: string) => void)(item.id);
          void visit({ level: 'capabilities', tab: group.tab });
        },
      }));
    });

    const scratchDrafts = scratchHistory.items.map(item => ({
      id: item.id,
      title: item.title,
      active: location.level === 'scratchpad' && item.id === scratchHistory.active,
      select: () => openScratchpadAction(() => {
        scratchHistory.open(item.id);
        if (location.level !== 'scratchpad') void visit({ level: 'scratchpad' });
      }),
    }));

    const activeSettingsId = location.level === 'settings'
      ? settingsLinks.find(link => link.active)?.id
      : undefined;
    const settingsEntries = settingsPages.map(page => ({
      id: page.id,
      group: page.group,
      label: page.label,
      keywords: page.keywords,
      active: activeSettingsId === page.id,
      select: () => onOpenSettings(page.id),
    }));

    return buildCommandPaletteItems({
      route: location,
      workspaces,
      threads,
      substateLabels: SUBSTATE_LABEL,
      continueItems,
      contextActions,
      globalActions,
      spaceEntries,
      capabilities,
      scratchDrafts,
      settings: settingsEntries,
      onOpenBoard: (cwd, threadId) => void visit({ level: 'board', cwd, threadId, tab: 'board' }),
      onOpenProject: cwd => {
        setFocusComposer(false);
        void visit({ level: 'project', cwd });
      },
    });
  }, [
    switcher,
    location,
    workspaces,
    threads,
    recentBoard,
    needsYouCount,
    activeBoard,
    projectName,
    filesOpen,
    shortcuts,
    sidebar,
    sidebarCollapsed,
    theme,
    onThemeChange,
    onToggleToolWindow,
    onOpenTerminal,
    onOpenBrowser,
    onOpenUpdateDialog,
    historyNav,
    stepHistory,
    projectFilter,
    projectGroups,
    scratchHistory,
    capabilityPages,
    settingsLinks,
    settingsOpen,
    onCloseSettings,
    onAddProject,
    onNewScratchpad,
    onOpenSettings,
    toggleFiles,
    toggleNeedsYou,
    visit,
    visitSettings,
  ]);

  return (
    <div className="spatial-shell" data-has-sidebar={sidebar ? 'true' : undefined}>
      {sidebar && <StudioSidebar {...sidebar} collapsed={sidebarCollapsed} onCollapsedChange={closed => { void changeStudioPage('rail', () => setSidebarCollapsed(closed)); }}
        history={historyControls} searchShortcut={shortcuts.palette} onOpenSearch={openGlobalSearch}
        onSelectSpace={target => {
          if (sameSpatialLocation(target, location)) cancelStudioPageTransition();
          else applyLocation(target);
        }} />}
      <div className="spatial-stage">
        <SpatialHeader sourceTitle={sourceTitle} route={location} projectName={projectName} needsYouCount={needsYouCount}
          switcher={switcher} shortcuts={shortcuts}
          onSwitch={setSwitcher}
          onBackToProjects={() => void visit({ level: 'desktop' })}
          needsYouActive={needsYouActive} onToggleNeedsYou={toggleNeedsYou}
          board={activeBoard}
          showBrand={!sidebar}
          collapsedSidebar={Boolean(sidebar) && sidebarCollapsed}
          history={historyControls}
          actions={<>{location.level === 'project' && fileTrigger}{updateEntry}</>} />
        <div className="spatial-workspace" data-page={location.level}>
          <ToolPanelAnchor />
          {/* Preserve terminal, board and editor state while the content area shows another page. */}
          <div className="spatial-base" hidden={!!closePage}>
            <div className="spatial-body" data-page={route.level}>
              <PageRegion>
                {error && <div role="alert" className="spatial-error">{error}<button onClick={() => void refresh()}>重试</button></div>}
                {route.level === 'desktop' && (
                  <DesktopFoldersView groups={projectGroups} art={covers} filter={projectFilter}
                    loading={loadingProjects} loadingBoards={loadingBoards}
                    onOpenProject={openProject}
                    onOpenBoard={(cwd, threadId) => void visit({ level: 'board', cwd, threadId, tab: 'board' })}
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
                  <ProjectGalleryView key={route.cwd} cover={covers.get(route.cwd)} cwd={route.cwd} projectName={projectName || shortPath(route.cwd)}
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
        </div>
        <PanelOutlet source={sourceTitle} railOpen={Boolean(sidebar) && !sidebarCollapsed} />
      </div>
      {switcher && <SpatialQuickDrawer key={switcher} mode={switcher} route={location} workspaces={workspaces} threads={threads}
        locationLinks={switcher === 'location' ? locationLinks() : []}
        recentBoard={recentBoard}
        paletteItems={paletteItems}
        backLabel={location.level === 'capabilities' && lastBoardRoute ? '返回最近会话' : undefined}
        onBack={closePage || returnFromCapabilities}
        onClose={() => setSwitcher(null)} onNavigate={visit} onOpenSettings={visitSettings} />}
      {needsYouOpen && <NeedsYouModal onClose={() => setNeedsYouOpen(false)}
        onOpenBoard={(cwd, threadId, tab) => void visit({ level: 'board', cwd, threadId, tab: tab || 'board' })}
        onChanged={refresh} />}
    </div>
  );
}

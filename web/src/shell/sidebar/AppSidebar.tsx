import {
  CalendarCheck, CalendarDays, ChevronsDown, ChevronsRight, FolderPlus,
  History, Search, MessageCirclePlus,
} from 'lucide-react';
import { memo, useEffect, useState, type ReactNode } from 'react';
import {
  hostsMenu,
  mobileMenu,
  pluginMenu,
  sidebarSections,
  teamMenu,
  type HostsView,
  type MobileView,
  type PluginWorkspaceSection,
  type SettingsTab,
  type SidebarSection,
  type TeamView,
} from '../layout/app-shell-config';
import { ShellSidebar } from '../layout/ShellLayout';
import { HintButton } from '../../shared/ui/HintButton';
import { SurfaceActiveContext } from '../../shared/lib/surface-visibility';
import { SidebarRail } from './SidebarRail';
import type { PiWorkspace } from '../layout/app-types';
import type { TeamRoute } from '../../types/team';
import { TeamSidebarThreads } from '../../features/team/TeamSidebarThreads';
import type { ExtensionUiItem } from '../../types/extension-types';
import type { TemporaryChatSummary } from '../../types/chat-types';
import { ExtensionStatusIcon } from '../../features/extensions/ExtensionStatusIcon';
import { TemporaryHistoryList } from '../../features/temporary-chat/TemporaryHistoryList';
import { ConversationListNotice } from '../session/ConversationListNotice';
import type { SidebarWorkspaceActions } from './SidebarWorkspaceList';
import { SidebarWorkspaceList } from './SidebarWorkspaceList';
import { SidebarSearch } from './SidebarSearch';
import type { SidebarSessionFilter } from './sidebar-filter';
import type { SidebarProject } from './sidebar-projects';

import '../styles/sidebar-navigation.css';

export { sidebarSections };
export type { HostsView, MobileView, SidebarSection, TeamView };
export type PlansView = 'schedule' | 'plans' | 'runs';

type AppSidebarProps = {
  section: SidebarSection;
  onSectionChange: (section: SidebarSection) => void;
  plansView: PlansView;
  onPlansViewChange: (view: PlansView) => void;
  hostsView: HostsView;
  onHostsViewChange: (view: HostsView) => void;
  teamRoute: TeamRoute;
  onTeamNavigate: (route: TeamRoute) => void;
  mobileView: MobileView;
  onMobileViewChange: (view: MobileView) => void;
  temporaryHistory: readonly TemporaryChatSummary[];
  archivedTemporaryHistory: readonly TemporaryChatSummary[];
  activeTemporaryId: string | null;
  temporaryHistoryLoading?: boolean;
  temporaryHistoryError?: string;
  onRetryTemporaryHistory?: () => void;
  onOpenTemporaryHistory: (id: string) => void;
  onRenameTemporaryHistory: (id: string, title: string) => Promise<void>;
  onArchiveTemporaryHistory: (id: string, archived: boolean) => Promise<void>;
  onDeleteTemporaryHistory: (id: string) => Promise<void>;
  onStartSession: () => void;
  onOpenTemporaryChat: () => void;
  onOpenSettings: (page?: SettingsTab) => void;
  unreadErrorCount?: number;
  onOpenLogs?: () => void;
  launchableApps?: ExtensionUiItem[];
  pluginSection?: PluginWorkspaceSection;
  onSelectPluginSection: (section: PluginWorkspaceSection) => void;
  onOpenApp: (panelId: string) => void;
  workspace: string;
  sessionId?: string;
  isNewConversation?: boolean;
  workspaces: PiWorkspace[];
  allExpanded: boolean;
  onToggleAllExpanded: () => void;
  workspaceSearchOpen: boolean;
  workspaceSearchTrigger: React.RefObject<HTMLButtonElement>;
  onOpenWorkspaceSearch: () => void;
  onCloseWorkspaceSearch: () => void;
  onChooseFile: () => void;
  workspaceQuery: string;
  sidebarSessionFilter: SidebarSessionFilter;
  onWorkspaceQueryChange: (value: string) => void;
  onSidebarFilterChange: (value: SidebarSessionFilter) => void;
  conversationListRefreshError: boolean;
  stateLoading: boolean;
  settingsOpen: boolean;
  settingsNavigation: ReactNode;
  onRefreshConversationList: () => void;
  sidebarMutating: boolean;
  visibleProjects: SidebarProject<PiWorkspace>[];
  expanded: Set<string>;
  sidebarFiltering: boolean;
  searchCollapsed: Set<string>;
  filterKey: string;
  sidebarCollapsed: boolean;
  sidebarActions: SidebarWorkspaceActions;
  onCollapse: () => void;
};

function useTeamAttentionCount(): {
  total: number;
  needsYou: number;
  ready: number;
  running: number;
  runningThreadIds: ReadonlySet<string>;
} {
  const [counts, setCounts] = useState<{
    total: number;
    needsYou: number;
    ready: number;
    running: number;
    runningThreadIds: ReadonlySet<string>;
  }>({
    total: 0,
    needsYou: 0,
    ready: 0,
    running: 0,
    runningThreadIds: new Set<string>(),
  });
  useEffect(() => {
    let active = true;
    const read = async () => {
      if (!window.piApi?.teamAttention) return;
      try {
        const snap = await window.piApi.teamAttention();
        if (!active || !snap?.counts) return;
        setCounts({
          total: snap.counts.total || (snap.counts.needsYou + snap.counts.ready),
          needsYou: snap.counts.needsYou || 0,
          ready: snap.counts.ready || 0,
          running: snap.counts.running || 0,
          runningThreadIds: new Set(snap.runningThreadIds ?? []),
        });
      } catch {
        // Ignore before DB init.
      }
    };
    void read();
    const offBadge = window.piApi?.onAttentionBadgeChanged?.((next) => {
      if (!active || !next) return;
      setCounts((prev) => ({
        ...prev,
        total: next.total ?? ((next.needsYou || 0) + (next.ready || 0)),
        needsYou: next.needsYou || 0,
        ready: next.ready || 0,
        running: next.running || 0,
      }));
    });
    const offState = window.piApi?.onTeamStateChanged?.(() => {
      void read();
    });
    return () => {
      active = false;
      offBadge?.();
      offState?.();
    };
  }, []);
  return counts;
}

function NavigationRow({ icon, label, badge, badgeTone = 'neutral', active = false, onClick, className = '', title = label }: {
  icon?: ReactNode;
  label: string;
  badge?: number;
  badgeTone?: 'neutral' | 'warning';
  active?: boolean;
  onClick: () => void;
  className?: string;
  title?: string;
}) {
  return <button type="button" className={`nav-row ${className}${active ? ' is-active' : ''}`}
    title={title} aria-current={active ? 'page' : undefined} onClick={onClick}>
    {icon}<span>{label}</span>
    {typeof badge === 'number' && badge > 0 && (
      <em className={`nav-row-badge${badgeTone === 'warning' ? ' is-warning' : ''}`}>
        {badge > 99 ? '99+' : badge}
      </em>
    )}
  </button>;
}

function PluginNavigation({ panels, onOpen }: {
  panels: ExtensionUiItem[];
  onOpen: (id: string) => void;
}) {
  if (!panels.length) return null;
  const groups = new Map<string, ExtensionUiItem[]>();
  for (const panel of panels) {
    const group = groups.get(panel.extensionId);
    if (group) group.push(panel);
    else groups.set(panel.extensionId, [panel]);
  }
  return <div className="sidebar-context-scroll">
    <h3 className="sidebar-group-title">快捷打开</h3>
    {Array.from(groups, ([extensionId, items]) => <div key={extensionId} className="sidebar-plugin-group">
      {items.length > 1 && <h4>{items[0].extensionName}</h4>}
      {items.map(panel => <NavigationRow key={panel.id}
        icon={<span aria-hidden="true" className="sidebar-plugin-icon"><ExtensionStatusIcon item={panel} /></span>}
        label={items.length > 1 ? panel.title : panel.extensionName}
        onClick={() => onOpen(panel.id)}
      />)}
    </div>)}
  </div>;
}

function AppSidebarView({
  section, onSectionChange, plansView, onPlansViewChange,
  hostsView, onHostsViewChange,
  teamRoute, onTeamNavigate, mobileView, onMobileViewChange,
  temporaryHistory, archivedTemporaryHistory, activeTemporaryId, temporaryHistoryLoading,
  temporaryHistoryError, onRetryTemporaryHistory, onOpenTemporaryHistory,
  onRenameTemporaryHistory, onArchiveTemporaryHistory, onDeleteTemporaryHistory,
  onStartSession,
  onOpenTemporaryChat,
  onOpenSettings,
  unreadErrorCount = 0,
  onOpenLogs,
  launchableApps = [],
  pluginSection = 'plugins',
  onSelectPluginSection,
  onOpenApp,
  workspace,
  sessionId,
  isNewConversation = false,
  workspaces,
  allExpanded,
  onToggleAllExpanded,
  workspaceSearchOpen,
  workspaceSearchTrigger,
  onOpenWorkspaceSearch,
  onCloseWorkspaceSearch,
  onChooseFile,
  workspaceQuery,
  sidebarSessionFilter,
  onWorkspaceQueryChange,
  onSidebarFilterChange,
  conversationListRefreshError,
  stateLoading,
  settingsOpen,
  settingsNavigation,
  onRefreshConversationList,
  sidebarMutating,
  visibleProjects,
  expanded,
  sidebarFiltering,
  searchCollapsed,
  filterKey,
  sidebarCollapsed,
  sidebarActions,
  onCollapse,
}: AppSidebarProps) {
  const teamAttention = useTeamAttentionCount();
  return (
    <ShellSidebar className="sidebar" label="导航侧边栏" onCollapse={onCollapse}>
      <div className="sidebar-columns">
        <SidebarRail section={settingsOpen ? 'settings' : section} hidden={sidebarCollapsed}
          onSelect={onSectionChange} onSettings={() => onOpenSettings()}
          teamAttentionCount={teamAttention.total}
          unreadErrorCount={unreadErrorCount} onOpenLogs={onOpenLogs} />
        {settingsNavigation}
        <SurfaceActiveContext.Provider value={!settingsOpen && !sidebarCollapsed}>
        <div className="sidebar-secondary" hidden={settingsOpen}>
          <section className="sidebar-context" hidden={section !== 'conversations'} aria-label="对话菜单">
            <NavigationRow icon={<MessageCirclePlus />} label="新聊天" className="new-chat"
              active={isNewConversation} onClick={onStartSession} />
            <div className="workspace-head">
              <span>项目</span>
              <div>
                {workspaces.length > 0 && <>
                  <HintButton className="icon-button" aria-expanded={allExpanded}
                    aria-label={allExpanded ? '收起所有工作区' : '展开所有工作区'} onClick={onToggleAllExpanded}>
                    {allExpanded ? <ChevronsDown aria-hidden="true" /> : <ChevronsRight aria-hidden="true" />}
                  </HintButton>
                  <HintButton ref={workspaceSearchTrigger} className={`icon-button ${workspaceSearchOpen ? 'is-active' : ''}`} aria-label="搜索工作区" aria-expanded={workspaceSearchOpen} hint="搜索工作区或会话" onClick={() => {
                    if (workspaceSearchOpen) onCloseWorkspaceSearch();
                    else onOpenWorkspaceSearch();
                  }}><Search /></HintButton>
                </>}
                <HintButton className="icon-button" onClick={onChooseFile} aria-label="添加项目" hint="添加项目（本机或远程）">
                  <FolderPlus aria-hidden="true" />
                </HintButton>
              </div>
            </div>
            {workspaceSearchOpen && workspaces.length > 0 && <SidebarSearch
              query={workspaceQuery}
              filter={sidebarSessionFilter}
              onQueryChange={onWorkspaceQueryChange}
              onFilterChange={onSidebarFilterChange}
              onClose={onCloseWorkspaceSearch}
            />}
            {conversationListRefreshError && !settingsOpen && <ConversationListNotice busy={stateLoading} onRefresh={onRefreshConversationList} />}
            <SidebarWorkspaceList
              actionsDisabled={sidebarMutating || conversationListRefreshError}
              projects={visibleProjects}
              loading={stateLoading}
              hasWorkspaces={workspaces.length > 0}
              activeWorkspace={workspace}
              activeSessionId={sessionId}
              expanded={expanded}
              filtering={sidebarFiltering}
              searchCollapsed={searchCollapsed}
              filterKey={filterKey}
              visible={section === 'conversations' && !sidebarCollapsed && !settingsOpen}
              actions={sidebarActions}
            />
          </section>
          {section === 'temporary' && <section className="sidebar-context" aria-label="临时对话菜单">
            <NavigationRow icon={<MessageCirclePlus />} label="新建临时对话"
              active={!temporaryHistory.some(chat => chat.id === activeTemporaryId) && !archivedTemporaryHistory.some(chat => chat.id === activeTemporaryId)}
              onClick={onOpenTemporaryChat} />
            <TemporaryHistoryList
              history={temporaryHistory}
              archivedHistory={archivedTemporaryHistory}
              activeId={activeTemporaryId}
              loading={temporaryHistoryLoading}
              error={temporaryHistoryError}
              onRetry={onRetryTemporaryHistory}
              onOpen={onOpenTemporaryHistory}
              onRename={onRenameTemporaryHistory}
              onArchive={onArchiveTemporaryHistory}
              onDelete={onDeleteTemporaryHistory}
            />
          </section>}
          {section === 'plugins' && <nav className="sidebar-context workspace-section-menu" aria-label="插件菜单">
            {pluginMenu.map(({ id, label, icon: Icon }) => (
              <NavigationRow
                key={id}
                icon={<Icon aria-hidden="true" />}
                label={label}
                active={pluginSection === id}
                onClick={() => onSelectPluginSection(id)}
              />
            ))}
            <PluginNavigation panels={launchableApps} onOpen={onOpenApp} />
          </nav>}
          {section === 'plans' && <nav className="sidebar-context workspace-section-menu" aria-label="计划菜单">
            <NavigationRow icon={<CalendarDays />} label="执行日程" active={plansView === 'schedule'}
              onClick={() => onPlansViewChange('schedule')} />
            <NavigationRow icon={<CalendarCheck />} label="全部计划" active={plansView === 'plans'}
              onClick={() => onPlansViewChange('plans')} />
            <NavigationRow icon={<History />} label="运行记录" active={plansView === 'runs'}
              onClick={() => onPlansViewChange('runs')} />
          </nav>}
          {section === 'hosts' && <nav className="sidebar-context workspace-section-menu" aria-label="主机菜单">
            {hostsMenu.map(({ id, label, icon: Icon }) =>
              <NavigationRow key={id} icon={<Icon aria-hidden="true" />} label={label}
                active={hostsView === id} onClick={() => onHostsViewChange(id)} />)}
          </nav>}
          {section === 'team' && <nav className="sidebar-context" aria-label="团队菜单">
            {teamMenu.map(({ id, label, icon: Icon }) =>
              <NavigationRow key={id} icon={<Icon />} label={label}
                badge={id === 'inbox' ? teamAttention.total : undefined}
                badgeTone={teamAttention.needsYou > 0 ? 'warning' : 'neutral'}
                active={teamRoute.view === id}
                onClick={() => onTeamNavigate({ view: id })} />)}
            <TeamSidebarThreads
              workspaces={workspaces}
              expanded={expanded}
              runningThreadIds={teamAttention.runningThreadIds}
              route={teamRoute}
              navigate={onTeamNavigate}
              onAddProject={onChooseFile}
              toggle={(key, open) => sidebarActions.onToggleWorkspace(key, open, false)}
            />
          </nav>}
          {section === 'mobile' && <nav className="sidebar-context workspace-section-menu" aria-label="手机端菜单">
            {mobileMenu.map(({ id, label, icon: Icon }) =>
              <NavigationRow key={id} icon={<Icon />} label={label}
                active={mobileView === id} onClick={() => onMobileViewChange(id)} />)}
          </nav>}
        </div>
        </SurfaceActiveContext.Provider>
      </div>
    </ShellSidebar>
  );
}

/** Isolate sidebar from conversation stream/composer re-renders when its props are stable. */
export const AppSidebar = memo(AppSidebarView);

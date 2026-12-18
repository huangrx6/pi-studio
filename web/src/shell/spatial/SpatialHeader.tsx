import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { usePanelNavigation } from '../../shared/ui/PanelDock';
import { ChevronLeft, ChevronRight, FileCode2, Inbox, LayoutDashboard, MessageSquare, Terminal } from 'lucide-react';
import type { SwitchMode } from './SpatialQuickDrawer';
import type { SidebarHistoryControls } from './StudioSidebar';
import { WindowBrand } from '../../shared/ui/WindowBrand';
import type { TeamThread } from '../../types/team';
import type { BoardRoute, SpatialLocation, SpatialRoute } from './spatial-types';

type SpatialHeaderProps = {
  route: SpatialLocation;
  sourceTitle?: string;
  projectName?: string;
  needsYouCount: number;
  switcher: SwitchMode | null;
  shortcuts: Record<string, string>;
  onSwitch: (mode: SwitchMode) => void;
  onBackToProjects: () => void;
  needsYouActive: boolean;
  onToggleNeedsYou: () => void;
  board?: TeamThread;
  showBrand?: boolean;
  collapsedSidebar?: boolean;
  history?: SidebarHistoryControls;
  actions?: ReactNode;
};

const views = [
  ['board', '画板', LayoutDashboard],
  ['chat', '对话', MessageSquare],
  ['diff', '代码变更', FileCode2],
  ['terminal', '终端', Terminal],
] as const;

export function SpatialHeader({ route, sourceTitle, projectName, needsYouCount, switcher,
  onSwitch, onBackToProjects, needsYouActive, onToggleNeedsYou, board, showBrand = true, collapsedSidebar = false, history, actions }: SpatialHeaderProps) {
  const { sourceActions } = usePanelNavigation();
  const tools = (
    <div className="spatial-header-right">
      {actions}
      <button
        type="button"
        className={'window-nav-btn spatial-inbox-btn' + (needsYouCount ? ' is-attention' : '')}
        aria-expanded={needsYouActive}
        onClick={onToggleNeedsYou}
        title={needsYouCount ? `待处理事项（${needsYouCount}）` : '待处理事项'}
        aria-label={needsYouCount ? `待处理事项 ${needsYouCount}` : '待处理事项'}
      >
        <Inbox size={16} aria-hidden="true" />
        {needsYouCount > 0 && <b aria-hidden="true">{needsYouCount}</b>}
      </button>
    </div>
  );
  const inBoard = route.level === 'board';
  const inProject = route.level === 'project' || inBoard;
  const project = 'cwd' in route ? projectName || route.cwd.split(/[/\\]/).filter(Boolean).pop() || route.cwd : '';
  return (
    <header className="spatial-header">
      <nav className="spatial-header-left" aria-label="空间导航">
        {showBrand && history && (
          <div className="spatial-header-history">
            <button
              type="button"
              className="window-nav-btn spatial-header-nav-btn"
              aria-label="后退"
              title="后退"
              disabled={!history.canBack}
              onClick={history.onBack}
            >
              <ChevronLeft aria-hidden="true" />
            </button>
            <button
              type="button"
              className="window-nav-btn spatial-header-nav-btn"
              aria-label="前进"
              title="前进"
              disabled={!history.canForward}
              onClick={history.onForward}
            >
              <ChevronRight aria-hidden="true" />
            </button>
          </div>
        )}
        {showBrand && <WindowBrand compact={inProject} />}

        {!inProject && <strong className="studio-panel-source-title">{sourceTitle}</strong>}
        {inProject && (
          <>
            {(showBrand || collapsedSidebar) && <span className="spatial-header-divider" aria-hidden="true" />}
            {route.level === 'project' && (
              <>
                <button type="button" className="spatial-crumb spatial-projects-home is-secondary"
                  aria-label="返回项目空间" onClick={onBackToProjects}>
                  项目空间
                </button>
                <span className="spatial-header-slash" aria-hidden="true">/</span>
              </>
            )}
            <button
              type="button"
              className={`spatial-crumb spatial-projects-switch${inBoard ? ' is-secondary' : ' is-current'}`}
              aria-current={inBoard ? undefined : 'page'}
              title={'切换项目 · ' + project}
              aria-expanded={switcher === 'projects'}
              aria-haspopup="dialog"
              onClick={() => onSwitch('projects')}
            >
              <span>{project}</span>
            </button>

            {inBoard && (
              <>
                <span className="spatial-header-slash" aria-hidden="true">/</span>
                <button
                  type="button"
                  title={board?.title ? '切换画板 · ' + board.title : '切换画板'}
                  className="spatial-crumb spatial-boards-switch is-current"
                  aria-current="page"
                  aria-expanded={switcher === 'boards'}
                  aria-haspopup="dialog"
                  onClick={() => onSwitch('boards')}
                >
                  <span>{board ? board.title : '画板'}</span>
                </button>
              </>
            )}
          </>
        )}
      </nav>
      {sourceActions ? createPortal(tools, sourceActions) : tools}
    </header>
  );
}

export function BoardViews({ route, board, onNavigate }: {
  route: BoardRoute;
  board?: TeamThread;
  onNavigate: (route: SpatialRoute) => void;
}) {
  const hasChanges = board && board.changedFiles > 0;
  return <div className="t2-thread-tabs" role="tablist" aria-orientation="vertical" aria-label="画板视图"
    data-view={route.tab || 'board'} onKeyDown={event => {
      const tabs = Array.from(event.currentTarget.querySelectorAll('button'));
      const index = tabs.indexOf(event.target as HTMLButtonElement);
      const next = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? (index + 1) % tabs.length
        : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? (index + tabs.length - 1) % tabs.length
        : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1;
      if (next < 0 || index < 0) return;
      event.preventDefault();
      tabs[next].focus();
      tabs[next].click();
    }}>
    {views.map(([tab, label, Icon]) => {
      const selected = tab === (route.tab || 'board');
      const changed = tab === 'diff' && hasChanges;
      return <button type="button" key={tab} role="tab" aria-selected={selected} aria-label={label}
        data-tip={changed ? label + '  +' + board.addedLines + ' −' + board.removedLines : label}
        tabIndex={selected ? 0 : -1} data-changed={changed || undefined}
        onClick={() => { if (!selected) onNavigate({ ...route, tab }); }}>
        <Icon size={15} /><span>{label}</span>
      </button>;
    })}
  </div>;
}

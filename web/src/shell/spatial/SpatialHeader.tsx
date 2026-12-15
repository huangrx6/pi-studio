import type { ReactNode } from 'react';
import { FileCode2, Inbox, LayoutDashboard, MessageSquare, Terminal } from 'lucide-react';
import type { SwitchMode } from './SpatialQuickDrawer';
import { StudioSidebar } from './StudioSidebar';
import type { TeamThread } from '../../types/team';
import type { SpatialLocation, SpatialRoute } from './spatial-types';
import { formatShortcut } from '../../shared/lib/shortcuts';

type SpatialHeaderProps = {
  route: SpatialLocation;
  projectName?: string;
  needsYouCount: number;
  switcher: SwitchMode | null;
  shortcuts: Record<string, string>;
  onSwitch: (mode: SwitchMode) => void;
  onOpenNeedsYou: () => void;
  board?: TeamThread;
  actions?: ReactNode;
};

const views = [
  ['board', '画板', LayoutDashboard],
  ['chat', '对话', MessageSquare],
  ['diff', '代码变更', FileCode2],
  ['terminal', '终端', Terminal],
] as const;

export function SpatialHeader({ route, projectName, needsYouCount, switcher, shortcuts,
  onSwitch, onOpenNeedsYou, board, actions }: SpatialHeaderProps) {
  const inBoard = route.level === 'board';
  const location = route.level === 'capabilities' ? '能力中心'
    : route.level === 'scratchpad' ? '临时对话' : route.level === 'settings' ? '系统设置' : '';
  const project = 'cwd' in route ? projectName || route.cwd.split(/[/\\]/).filter(Boolean).pop() || route.cwd : '';
  return (
    <header className="spatial-header">
      <nav className="spatial-header-left" aria-label="空间导航">
        <button type="button" className="spatial-brand-btn" title={'工作台导航 ' + formatShortcut(shortcuts.toggleSidebar)}
          aria-haspopup="dialog" aria-expanded={switcher === 'drawer'} onClick={() => onSwitch('drawer')}>
          <span aria-hidden="true" className="studio-weave" />Weave
        </button>
        {location && <><span className="spatial-slash" aria-hidden="true">/</span>
          <button type="button" className="spatial-crumb spatial-location" aria-current="page"
            aria-haspopup="dialog" aria-expanded={switcher === 'location'} onClick={() => onSwitch('location')}>
            <span>{location}</span>
          </button></>}
        {(route.level === 'project' || inBoard) && <>
          <span className="spatial-slash" aria-hidden="true">/</span>
          <button type="button" className="spatial-crumb spatial-projects-switch" title={'切换项目 · ' + project}
            aria-expanded={switcher === 'projects'} aria-haspopup="dialog" onClick={() => onSwitch('projects')}>
            <span>{project}</span>
          </button>
          {inBoard && <><span className="spatial-slash" aria-hidden="true">/</span><button type="button" title={board?.title || '切换画板'}
            className="spatial-crumb spatial-boards-switch" aria-expanded={switcher === 'boards'} aria-haspopup="dialog" onClick={() => onSwitch('boards')}>
            {board ? <span>{board.title}</span> : <span>画板</span>}
          </button></>}
        </>}
      </nav>
      <div className="spatial-header-right">
        {actions}
        <button
          type="button"
          className={'spatial-inbox-btn' + (needsYouCount ? ' is-attention' : '')}
          onClick={onOpenNeedsYou}
          title={needsYouCount ? `待处理事项（${needsYouCount}）` : '待处理事项'}
          aria-label={needsYouCount ? `待处理事项 ${needsYouCount}` : '待处理事项'}
        >
          <Inbox size={16} aria-hidden="true" />
          {needsYouCount > 0 && <b aria-hidden="true">{needsYouCount}</b>}
        </button>
      </div>
    </header>
  );
}

export function BoardViews({ route, board, onNavigate }: {
  route: SpatialRoute;
  board?: TeamThread;
  onNavigate: (route: SpatialRoute) => void;
}) {
  if (route.level !== 'board' || board?.kind === 'race_group') return null;
  const hasChanges = board && board.changedFiles > 0;
  return <StudioSidebar name="thread" label="画板" compact>
    <div className="t2-thread-tabs" role="tablist" aria-orientation="vertical" aria-label="画板视图"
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
        </div>
  </StudioSidebar>;
}

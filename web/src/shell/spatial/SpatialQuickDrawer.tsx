import { useEffect, useRef, useState } from 'react';
import { type LucideIcon, ArrowDown, ArrowLeft, ArrowUp, Check, CornerDownLeft, Folder, Grid2x2, LayoutDashboard, Search, Settings2, X, Zap } from 'lucide-react';
import { menuFocusIndex } from '../../shared/lib/keyboard-navigation';
import { compactWorkspaceParent } from '../../shared/lib/workspace-path';
import { useModalDialog } from '../../shared/ui/useModalDialog';
import { LiveIndicatorGlyph } from '../../shared/ui/LiveIndicatorGlyph';
import type { PiWorkspace } from '../layout/app-types';
import type { TeamThread } from '../../types/team';
import { SUBSTATE_LABEL } from '../../features/team/team-display';
import type { BoardRoute, SpatialLocation, SpatialRoute } from './spatial-types';
import { boardLabels, compareBoards, searchMatches, shortPath } from './boards';
import { CommandPalette } from './CommandPalette';
import type { PaletteItem } from './command-palette';

export type SwitchMode = 'drawer' | 'search' | 'projects' | 'boards' | 'location';
export type LocationLink = {
  id: string; label: string; icon: LucideIcon; group?: string; active?: boolean; select: () => void;
};
export type RecentBoardShortcut = {
  route: BoardRoute;
  title: string;
  project: string;
  running?: boolean;
};
type DrawerProps = {
  mode: SwitchMode;
  route: SpatialLocation;
  workspaces: PiWorkspace[];
  threads: TeamThread[];
  onClose: () => void;
  onNavigate: (route: SpatialRoute) => void;
  onOpenSettings: () => void;
  locationLinks: LocationLink[];
  recentBoard?: RecentBoardShortcut;
  backLabel?: string;
  onBack: () => void;
  paletteItems?: readonly PaletteItem[];
};

const prompts = { drawer: '快速切换', location: '当前页面', search: '搜索项目或画板', projects: '切换项目', boards: '搜索当前项目的画板' };

export function SpatialQuickDrawer(props: DrawerProps) {
  if (props.mode === 'search' && props.paletteItems) {
    return <CommandPalette items={props.paletteItems} onClose={props.onClose} />;
  }
  return props.mode === 'drawer' || props.mode === 'location' ? <NavigationDrawer {...props} /> : <SearchResults {...props} />;
}

function NavigationDrawer({ mode, route, onClose, onNavigate, onOpenSettings, locationLinks, recentBoard, backLabel, onBack }: DrawerProps) {
  const { dialogRef, onKeyDown, dismiss } = useModalDialog();
  const local = mode === 'location';
  const links: LocationLink[] = local ? locationLinks : [
    { id: 'desktop', icon: LayoutDashboard, label: '项目空间', select: () => onNavigate({ level: 'desktop' }) },
    { id: 'scratchpad', icon: Zap, label: '临时对话', select: () => onNavigate({ level: 'scratchpad' }) },
    { id: 'capabilities', icon: Grid2x2, label: '能力中心', select: () => onNavigate({ level: 'capabilities', tab: 'plugins' }) },
    { id: 'settings', icon: Settings2, label: '系统设置', select: onOpenSettings },
  ];
  const close = () => void dismiss(onClose);
  const choose = (link: LocationLink) => {
    if (local ? link.active : route.level === link.id) return close();
    onClose();
    link.select();
  };
  return <dialog ref={dialogRef} className="spatial-drawer is-side" data-context={local || undefined}
    aria-label={local ? '页面导航' : '工作台导航'} onKeyDown={event => {
      onKeyDown(event);
      if (event.defaultPrevented) return;
      const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
      const next = menuFocusIndex(event.key, buttons.indexOf(event.target as HTMLButtonElement), buttons.length, true);
      if (next !== null) { event.preventDefault(); buttons[next].focus(); }
    }}
    onCancel={event => { event.preventDefault(); close(); }}
    onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <nav className="spatial-drawer-links" aria-label={local ? '当前页面' : '工作台'}>
      {local && <button type="button" className="spatial-context-back" onClick={() => { onClose(); onBack(); }}>
        <ArrowLeft />{backLabel || (route.level === 'capabilities' ? '返回项目空间' : '返回上一页')}
      </button>}
      {!local && recentBoard && <button type="button" className="spatial-recent-board"
        title={`继续会话：${recentBoard.project} / ${recentBoard.title}`}
        onClick={() => { onClose(); onNavigate(recentBoard.route); }}>
        <CornerDownLeft aria-hidden="true" />
        <span className="spatial-recent-board-copy">
          <strong>{recentBoard.title}</strong>
          <small>{recentBoard.project}</small>
        </span>
        {recentBoard.running && <LiveIndicatorGlyph />}
      </button>}
      <div className="spatial-drawer-main">
        {links.map((link, index) => {
          const active = local ? link.active : route.level === link.id;
          const Icon = link.icon;
          return <div key={link.id}>
            {link.group && link.group !== links[index - 1]?.group && <h3>{link.group}</h3>}
            <button type="button" aria-current={active ? 'page' : undefined} title={link.label} onClick={() => choose(link)}>
              <Icon aria-hidden="true" /><span>{link.label}</span>{active && <Check aria-hidden="true" />}
            </button>
          </div>;
        })}
      </div>
    </nav>
  </dialog>;
}

function SearchResults({ mode, route, workspaces, threads, onClose, onNavigate }: DrawerProps) {
  const { dialogRef, onKeyDown } = useModalDialog();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const searching = !!query.trim();
  const contextual = mode === 'projects' || mode === 'boards';
  const parent: SpatialRoute = mode === 'boards' && route.level === 'board'
    ? { level: 'project', cwd: route.cwd } : { level: 'desktop' };
  const projects = mode === 'boards' ? [] : workspaces.filter(ws => searchMatches(query, ws.cwd, ws.name));
  const boards = mode === 'projects' ? [] : threads.filter(t => {
    if (mode === 'boards' && route.level === 'board' && t.workspace !== route.cwd) return false;
    return (searching || mode === 'boards' || (!t.parentThreadId && t.displayState !== 'settled'))
      && searchMatches(query, t.title, t.workspace, '#' + t.seqNo, t.branchName, t.description);
  }).sort(compareBoards);
  const visible = searching || mode === 'boards' ? boards : boards.slice(0, 8);
  const total = visible.length + projects.length;
  const initialIndex = (() => {
    if (route.level === 'board') {
      const bi = visible.findIndex(t => t.id === route.threadId);
      if (bi >= 0) return bi;
    }
    if ('cwd' in route) {
      const pi = projects.findIndex(ws => ws.cwd === route.cwd);
      if (pi >= 0) return visible.length + pi;
    }
    return 0;
  })();
  const [index, setIndex] = useState(initialIndex);
  const current = Math.min(index, total - 1);
  const go = (next: SpatialRoute) => { onClose(); onNavigate(next); };
  const open = (position: number) => {
    const board = visible[position];
    const project = projects[position - visible.length];
    if (board && route.level === 'board' && route.threadId === board.id) onClose();
    else if (board) go({ level: 'board', cwd: board.workspace, threadId: board.id, tab: 'board' });
    else if (project) go({ level: 'project', cwd: project.cwd });
  };
  useEffect(() => {
    dialogRef.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }, [current, query, dialogRef]);

  const row = (i: number, active: boolean) => ({
    id: 'spatial-choice-' + i,
    role: 'option' as const,
    'aria-selected': i === current,
    'data-current': active || undefined,
    onClick: () => open(i),
    onMouseMove: () => setIndex(i),
    tabIndex: -1,
  });

  return <dialog ref={dialogRef} aria-label={prompts[mode]} className="spatial-drawer" data-switch={contextual ? mode : undefined}
    onKeyDown={onKeyDown} onCancel={onClose} onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="spatial-drawer-inner">
      <div className="spatial-drawer-search">
        <Search size={15} />
        <input ref={inputRef} autoFocus role="combobox" aria-controls="spatial-results" aria-expanded="true" aria-label={prompts[mode]}
          aria-activedescendant={current >= 0 ? 'spatial-choice-' + current : undefined}
          placeholder={prompts[mode]} value={query} onChange={e => { setQuery(e.target.value); setIndex(0); }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || e.keyCode === 229 || !total) return;
            if (e.key === 'Enter') { e.preventDefault(); open(current); }
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setIndex((current + (e.key === 'ArrowDown' ? 1 : -1) + total) % total);
            }
          }} />
        {query && (
          <button type="button" className="spatial-icon-btn spatial-drawer-clear" aria-label="清空搜索"
            onClick={() => { setQuery(''); setIndex(0); inputRef.current?.focus(); }}>
            <X size={14} />
          </button>
        )}
      </div>
      <div id="spatial-results" role="listbox" aria-label="切换目标" className="spatial-drawer-list">
        {!!visible.length && <div role="group" aria-label="画板">
          <h3>{searching || mode === 'boards' ? '画板' : '活跃画板'} · {visible.length}</h3>
          {visible.map((t, i) => {
            const isCurrent = route.level === 'board' && t.id === route.threadId;
            const state = t.internalSubstate === 'answered' ? 'settled' : t.displayState;
            const statusLabel = SUBSTATE_LABEL[t.internalSubstate] || boardLabels[state];
            const wsName = workspaces.find(w => w.cwd === t.workspace)?.name || shortPath(t.workspace);
            return (
              <button key={t.id} type="button" title={`${t.title} · ${wsName} #${t.seqNo}`} {...row(i, isCurrent)}>
                {state === 'running'
                  ? <LiveIndicatorGlyph />
                  : <i className="spatial-state-dot" data-state={state} aria-hidden="true" />}
                <span className="spatial-drawer-row-inline">
                  <strong>{t.title}</strong>
                  {mode !== 'boards' && <small className="spatial-drawer-path-inline">{wsName}</small>}
                  <span className="spatial-drawer-seq">#{t.seqNo}</span>
                </span>
                <span className="spatial-drawer-status" data-state={state}>{statusLabel}</span>
                {isCurrent && <Check size={14} className="spatial-current" aria-label="当前画板" />}
              </button>
            );
          })}
        </div>}
        {!!projects.length && <div role="group" aria-label="项目">
          <h3>项目 · {projects.length}</h3>
          {projects.map((ws, i) => {
            const isCurrent = 'cwd' in route && ws.cwd === route.cwd;
            const parentHint = compactWorkspaceParent(ws.cwd, ws.name, workspaces);
            return (
              <button key={ws.cwd} type="button" title={ws.cwd} {...row(i + visible.length, isCurrent)}>
                <Folder size={14} aria-hidden="true" />
                <span className="spatial-drawer-row-inline">
                  <strong>{ws.name}</strong>
                  {parentHint && <small className="spatial-drawer-path-inline">{parentHint}</small>}
                </span>
                {isCurrent && <Check size={14} className="spatial-current" aria-label="当前项目" />}
              </button>
            );
          })}
        </div>}
        {!total && <p role="status">{searching ? '没有匹配的项目或画板' : '还没有可切换的项目或画板'}</p>}
      </div>
      {contextual && (
        <div className="spatial-drawer-footer">
          <button type="button" className="spatial-drawer-up" onClick={() => go(parent)}>
            <ArrowLeft size={14} />{parent.level === 'project' ? '返回项目' : '返回项目空间'}
          </button>
        </div>
      )}
      <div className="spatial-drawer-help"><ArrowUp size={13} /><ArrowDown size={13} />选择 <CornerDownLeft size={13} />打开 <kbd>Esc</kbd>关闭</div>
    </div>
  </dialog>;
}

import { PageLoading } from '../../shared/ui/PageLoading';
import { useMemo, useState, type CSSProperties } from 'react';
import { ChevronRight, Ellipsis, Folder, FolderPlus, Image, Layers, Plus, Search } from 'lucide-react';
import type { PiWorkspace } from '../layout/app-types';
import type { TeamThread } from '../../types/team';
import type { RecentBoardShortcut } from './SpatialQuickDrawer';
import { formatRelativeTime, SUBSTATE_LABEL } from '../../features/team/team-display';
import { FeatureEmptyState } from '../../shared/ui/StudioArtwork';
import { LiveIndicatorGlyph } from '../../shared/ui/LiveIndicatorGlyph';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { useToast } from '../../shared/ui/Toast';
import { errorText } from '../../shared/lib/error-text';
import { boardLabels, indexBoards, shortPath } from './boards';
import { ActionMenu, type MenuAction } from '../../shared/ui/ActionMenu';
import { CoverPicker, ProjectCover } from './ProjectCover';
import { coverId, type CoverAssignments } from './project-covers';

type DesktopFoldersViewProps = {
  workspaces: PiWorkspace[];
  covers: CoverAssignments;
  onChooseCover: (cwd: string, value: number) => void;
  threads: TeamThread[];
  loading?: boolean;
  loadingBoards: boolean;
  recentBoard?: RecentBoardShortcut;
  onOpenScratchpad: () => void;
  onOpenCapabilities: () => void;
  onOpenSettings: () => void;
  onOpenRecentBoard?: () => void;
  onOpenProject: (cwd: string, compose?: boolean) => void;
  onOpenBoard: (board: TeamThread) => void;
  onAddProject: () => void;
  onDeleteProject?: (ws: PiWorkspace) => Promise<void>;
};

function SpaceBlueprintArt({ kind, running }: { kind: 'recent' | 'scratchpad' | 'capabilities' | 'settings'; running?: boolean }) {
  if (kind === 'recent') {
    return (
      <svg className="spatial-space-svg" viewBox="0 0 56 40" fill="none" aria-hidden="true">
        <path className="art-guide" d="M6 10 H50 M6 30 H50 M12 5 V35" />
        <rect className="art-frame" x="10" y="9" width="24" height="22" rx="3" />
        <path className="art-frame" d="M15 16 H27 M15 21 H23" />
        <path className="art-accent" d="M44 13 V20 C44 22.8 41.8 25 39 25 H30" />
        <path className="art-accent" d="M33.5 21.8 L29.5 25 L33.5 28.2" />
        <circle className={running ? 'art-node is-live' : 'art-node'} cx="44" cy="13" r="2.2" />
        <circle className="art-guide" cx="44" cy="13" r="5" />
      </svg>
    );
  }
  if (kind === 'scratchpad') {
    return (
      <svg className="spatial-space-svg" viewBox="0 0 56 40" fill="none" aria-hidden="true">
        <path className="art-guide" d="M7 20 H49 M28 5 V35" />
        <rect className="art-frame" x="23" y="8" width="23" height="12" rx="3" />
        <path className="art-frame" d="M28 14 H41" />
        <rect className="art-accent" x="10" y="18" width="26" height="14" rx="3" />
        <path className="art-frame" d="M15 23.5 H29 M15 27.5 H24" />
        <path className="art-accent" d="M44 24.5 L41 29.5 H44.5 L42.5 34" />
        <circle className="art-node" cx="10" cy="18" r="1.4" />
        <circle className="art-node" cx="46" cy="8" r="1.4" />
      </svg>
    );
  }
  if (kind === 'capabilities') {
    return (
      <svg className="spatial-space-svg" viewBox="0 0 56 40" fill="none" aria-hidden="true">
        <path className="art-guide" d="M28 6 V34 M8 20 H48" />
        <rect className="art-accent" x="12" y="8" width="13" height="10" rx="2" />
        <rect className="art-frame" x="31" y="8" width="13" height="10" rx="2" />
        <rect className="art-frame" x="12" y="22" width="13" height="10" rx="2" />
        <rect className="art-frame" x="31" y="22" width="13" height="10" rx="2" />
        <path className="art-accent" d="M25 13 H31 M18.5 18 V22" />
        <circle className="art-node" cx="18.5" cy="13" r="1.6" />
        <circle className="art-node" cx="37.5" cy="27" r="1.3" />
      </svg>
    );
  }
  return (
    <svg className="spatial-space-svg" viewBox="0 0 56 40" fill="none" aria-hidden="true">
      <path className="art-guide" d="M19 6 V34 M6 20 H32" />
      <circle className="art-frame" cx="19" cy="20" r="8.5" />
      <circle className="art-accent" cx="19" cy="20" r="3" />
      <path className="art-frame" d="M33 12 H48 M33 20 H48 M33 28 H48" />
      <circle className="art-node" cx="42" cy="12" r="2.1" />
      <circle className="art-node" cx="37" cy="20" r="2.1" />
      <circle className="art-node" cx="44" cy="28" r="2.1" />
    </svg>
  );
}

export function DesktopFoldersView({
  workspaces, covers, onChooseCover, threads, loading, loadingBoards,
  recentBoard, onOpenScratchpad, onOpenCapabilities, onOpenSettings, onOpenRecentBoard,
  onOpenProject, onOpenBoard, onAddProject, onDeleteProject,
}: DesktopFoldersViewProps) {
  const { projects } = useMemo(() => indexBoards(threads), [threads]);
  const [query, setQuery] = useState('');
  const [menu, setMenu] = useState<{ cwd: string; anchor: HTMLButtonElement }>();
  const [picking, setPicking] = useState<string>();
  const search = query.trim().toLocaleLowerCase();
  const visible = search
    ? workspaces.filter(ws => [ws.name, ws.cwd].some(value => value.toLocaleLowerCase().includes(search)))
    : workspaces;
  const activeSummary = useMemo(() => {
    let running = 0;
    let needsYou = 0;
    for (const boards of projects.values()) {
      for (const board of boards) {
        if (board.displayState === 'running') running += 1;
        else if (board.displayState === 'needs_you') needsYou += 1;
      }
    }
    return { running, needsYou };
  }, [projects]);
  const confirmation = useActionConfirmation();
  const toast = useToast();
  const [deletingCwd, setDeletingCwd] = useState<string | null>(null);

  async function handleDeleteProject(ws: PiWorkspace, boardCount: number) {
    if (!onDeleteProject || deletingCwd) return;
    const sessionCount = ws.sessionCount ?? ws.sessions?.length ?? 0;
    const scopeParts = [
      boardCount > 0 ? `${boardCount} 张画板` : '',
      sessionCount > 0 ? `${sessionCount} 个会话` : '',
    ].filter(Boolean);
    const description = scopeParts.length > 0
      ? `将从 Weave 移除此项目，并永久删除其下 ${scopeParts.join('和 ')}、关联子任务、临时代码副本及项目设置。本地磁盘中的项目文件夹会保留。`
      : '将从 Weave 移除此项目及其关联设置与工作区记录。本地磁盘中的项目文件夹会保留。';
    const ok = await confirmation.confirm({
      title: `删除项目「${ws.name}」？`,
      description,
      confirmLabel: '确认删除',
      tone: 'danger',
      kind: 'delete',
    });
    if (!ok) return;
    setDeletingCwd(ws.cwd);
    try {
      await onDeleteProject(ws);
      toast.success(`已删除项目「${ws.name}」`);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setDeletingCwd(null);
    }
  }

  function actions(ws: PiWorkspace, boards: TeamThread[]): MenuAction[] {
    const items: MenuAction[] = [
      { label: '新建画板', icon: Plus, run: () => onOpenProject(ws.cwd, true) },
      { label: '更换封面', icon: Image, run: () => setPicking(ws.cwd) },
    ];
    boards.slice(0, 2).forEach((board, index) => {
      items.push({
        id: board.id, label: board.title, icon: Layers, dividerBefore: index === 0,
        sectionLabel: index === 0 ? '最近画板' : undefined,
        run: () => onOpenBoard(board),
      });
    });
    if (onDeleteProject) items.push({
      label: '删除项目', destructive: true, dividerBefore: true, disabled: !!deletingCwd,
      run: () => void handleDeleteProject(ws, boards.length),
    });
    return items;
  }

  return (
    <main className="spatial-canvas-scroll spatial-desk-canvas" aria-label="项目空间">
      <div className="spatial-desk-stage">
        <nav className="spatial-space-strip" aria-label="空间入口" data-count={recentBoard && onOpenRecentBoard ? 4 : 3}>
          {recentBoard && onOpenRecentBoard && (
            <button
              type="button"
              className="spatial-space-card is-recent"
              data-space="recent"
              onClick={onOpenRecentBoard}
              title={`继续会话：${recentBoard.project} / ${recentBoard.title}`}
            >
              <span className="spatial-space-art" aria-hidden="true">
                <SpaceBlueprintArt kind="recent" running={recentBoard.running} />
              </span>
              <span className="spatial-space-card-copy">
                <span className="spatial-space-card-title-row">
                  <strong>{recentBoard.title}</strong>
                  <em className={`spatial-space-tag${recentBoard.running ? ' is-running' : ''}`}>
                    {recentBoard.running ? '运行中' : '继续'}
                  </em>
                </span>
                <span>{recentBoard.project}</span>
              </span>
              <ChevronRight size={14} className="spatial-space-card-arrow" aria-hidden="true" />
            </button>
          )}
          <button type="button" className="spatial-space-card" data-space="scratchpad" onClick={onOpenScratchpad}>
            <span className="spatial-space-art" aria-hidden="true">
              <SpaceBlueprintArt kind="scratchpad" />
            </span>
            <span className="spatial-space-card-copy">
              <strong>临时对话</strong>
              <span>随手提问，不绑定项目</span>
            </span>
            <ChevronRight size={14} className="spatial-space-card-arrow" aria-hidden="true" />
          </button>
          <button type="button" className="spatial-space-card" data-space="capabilities" onClick={onOpenCapabilities}>
            <span className="spatial-space-art" aria-hidden="true">
              <SpaceBlueprintArt kind="capabilities" />
            </span>
            <span className="spatial-space-card-copy">
              <strong>能力中心</strong>
              <span>插件、MCP、计划与主机</span>
            </span>
            <ChevronRight size={14} className="spatial-space-card-arrow" aria-hidden="true" />
          </button>
          <button type="button" className="spatial-space-card" data-space="settings" onClick={onOpenSettings}>
            <span className="spatial-space-art" aria-hidden="true">
              <SpaceBlueprintArt kind="settings" />
            </span>
            <span className="spatial-space-card-copy">
              <strong>系统设置</strong>
              <span>模型、外观与工作台偏好</span>
            </span>
            <ChevronRight size={14} className="spatial-space-card-arrow" aria-hidden="true" />
          </button>
        </nav>
        {!workspaces.length && loading ? (
          <PageLoading>正在读取项目…</PageLoading>
        ) : workspaces.length > 0 ? (
          <section className="spatial-desk-section" aria-label="项目文件夹">
            <header className="spatial-desk-tools">
              <div className="spatial-desk-heading">
                <h1>项目空间</h1>
                <span className="spatial-count-badge">{search ? `${visible.length} / ${workspaces.length}` : workspaces.length}</span>
                {activeSummary.needsYou > 0 && (
                  <span className="spatial-folder-pill" data-state="needs_you">
                    <i className="spatial-state-dot" data-state="needs_you" />待处理 · {activeSummary.needsYou}
                  </span>
                )}
                {activeSummary.running > 0 && (
                  <span className="spatial-folder-pill" data-state="running">
                    <LiveIndicatorGlyph />运行中 · {activeSummary.running}
                  </span>
                )}
              </div>
              <div className="spatial-desk-actions">
                <label className="spatial-desk-search">
                  <Search size={14} aria-hidden="true" />
                  <input type="search" aria-label="搜索项目或路径" placeholder="搜索项目" value={query}
                    onChange={event => { setMenu(undefined); setQuery(event.target.value); }} />
                </label>
                <button type="button" className="spatial-primary-btn spatial-folder-add" onClick={onAddProject}>
                  <Plus size={18} aria-hidden="true" />添加项目
                </button>
              </div>
            </header>
            <div className="spatial-folder-grid">
              {visible.map((ws, index) => {
                const boards = projects.get(ws.cwd) || [];
                const running = boards.filter(b => b.displayState === 'running').length;
                const pending = boards.filter(b => b.displayState === 'needs_you').length;
                const updatedAt = boards.reduce((latest, t) => Math.max(latest, t.updatedAt), 0);
                const isDeleting = deletingCwd === ws.cwd;
                const expanded = menu?.cwd === ws.cwd;
                return (
                  <article className="spatial-folder-card" key={ws.cwd} aria-busy={isDeleting}
                    style={{ '--card-i': index } as CSSProperties}>
                    <button type="button" className="spatial-folder-open" onClick={() => onOpenProject(ws.cwd)}
                      title={ws.cwd} disabled={isDeleting}>
                      <ProjectCover value={covers[coverId(ws.cwd)]} />
                      <span className="spatial-folder-title-row">
                        <Folder size={18} strokeWidth={1.7} aria-hidden="true" />
                        <strong>{ws.name}</strong>
                      </span>
                      <span className="spatial-folder-footer">
                        <span>{loadingBoards ? '同步中…' : `${boards.length} 张画板`}</span>
                        {pending > 0 && <span data-state="needs_you">待处理 · {pending}</span>}
                        {running > 0 && <span data-state="running"><LiveIndicatorGlyph />运行中 · {running}</span>}
                        {!loadingBoards && updatedAt > 0 && <time dateTime={new Date(updatedAt).toISOString()}>
                          {formatRelativeTime(updatedAt)}
                        </time>}
                      </span>
                    </button>
                    <button type="button" className="spatial-icon-btn spatial-folder-more"
                      aria-label={`${ws.name} 的更多操作`} aria-expanded={expanded} aria-haspopup="menu" disabled={isDeleting}
                      onClick={event => setMenu(expanded ? undefined : { cwd: ws.cwd, anchor: event.currentTarget })}>
                      <Ellipsis size={19} />
                    </button>
                    {expanded && <ActionMenu anchor={menu.anchor} placement="below" align="end"
                      hint={shortPath(ws.cwd)} items={actions(ws, boards)} onClose={() => setMenu(undefined)} />}
                  </article>
                );
              })}
              {!visible.length && <p className="spatial-desk-no-match" role="status">没有匹配的项目</p>}
            </div>
          </section>
        ) : (
          <FeatureEmptyState scene="files" title="案头尚空，先放进第一个项目">
            <button type="button" className="spatial-primary-btn" onClick={onAddProject}>
              <FolderPlus aria-hidden="true" />添加项目
            </button>
          </FeatureEmptyState>
        )}
      </div>
      {picking && covers[coverId(picking)] !== undefined && (
        <CoverPicker value={covers[coverId(picking)]} onClose={() => setPicking(undefined)}
          onChoose={value => onChooseCover(picking, value)} />
      )}
      {confirmation.dialog}
    </main>
  );
}

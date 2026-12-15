import { PageLoading } from '../../shared/ui/PageLoading';
import { useMemo, useState, type CSSProperties } from 'react';
import { ArrowUpRight, Folder, FolderPlus, Plus, Search, Trash2 } from 'lucide-react';
import type { PiWorkspace } from '../layout/app-types';
import type { TeamThread } from '../../types/team';
import { formatRelativeTime } from '../../features/team/team-display';
import { FeatureEmptyState } from '../../shared/ui/StudioArtwork';
import { LiveIndicatorGlyph } from '../../shared/ui/LiveIndicatorGlyph';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { useToast } from '../../shared/ui/Toast';
import { errorText } from '../../shared/lib/error-text';
import { SUBSTATE_LABEL } from '../../features/team/team-display';
import { boardLabels, indexBoards, shortPath } from './boards';

type DesktopFoldersViewProps = {
  workspaces: PiWorkspace[];
  threads: TeamThread[];
  loading?: boolean;
  loadingBoards: boolean;
  onOpenProject: (cwd: string, compose?: boolean) => void;
  onOpenBoard: (board: TeamThread) => void;
  onAddProject: () => void;
  onDeleteProject?: (ws: PiWorkspace) => Promise<void>;
};

export function DesktopFoldersView({ workspaces, threads, loading, loadingBoards, onOpenProject, onOpenBoard, onAddProject, onDeleteProject }: DesktopFoldersViewProps) {
  const { projects } = useMemo(() => indexBoards(threads), [threads]);
  const [query, setQuery] = useState('');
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
    const sessionCount = ws.sessions?.length || 0;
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

  return (
    <main className="spatial-canvas-scroll spatial-desk-canvas" aria-label="项目桌面">
      <div className="spatial-desk-stage">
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
                  <input type="search" aria-label="搜索项目或路径" placeholder="搜索项目或路径" value={query}
                    onChange={event => setQuery(event.target.value)} />
                </label>
                <button type="button" className="spatial-primary-btn spatial-folder-add" onClick={onAddProject}>
                  <FolderPlus size={15} aria-hidden="true" />添加项目
                </button>
              </div>
            </header>
            <div className="spatial-folder-grid">
              {visible.map((ws, index) => {
                const boards = projects.get(ws.cwd) || [];
                const latest = boards.slice(0, 2);
                const runningCount = boards.filter(b => b.displayState === 'running').length;
                const needsYouCount = boards.filter(b => b.displayState === 'needs_you').length;
                const updatedAt = boards.length > 0 ? Math.max(...boards.map(t => t.updatedAt)) : null;
                const isDeleting = deletingCwd === ws.cwd;
                const countText = loadingBoards
                  ? '同步中…'
                  : boards.length > 0 && updatedAt
                    ? `${boards.length} 张画板 · ${formatRelativeTime(updatedAt)}`
                    : `${boards.length} 张画板`;
                return (
                  <article
                    className="spatial-folder-card"
                    key={ws.cwd}
                    data-busy={isDeleting ? 'true' : undefined}
                    style={{ '--card-i': index } as CSSProperties}
                  >
                    <button type="button" className="spatial-folder-open" onClick={() => onOpenProject(ws.cwd)} title={ws.cwd}>
                      <span className="spatial-folder-title-row">
                        <Folder className="spatial-folder-icon" size={16} strokeWidth={1.75} aria-hidden="true" />
                        <strong>{ws.name}</strong>
                        <ArrowUpRight className="spatial-folder-arrow" size={15} strokeWidth={1.75} aria-hidden="true" />
                      </span>
                      <span className="spatial-folder-path" dir="rtl"><bdi dir="ltr">{shortPath(ws.cwd)}</bdi></span>
                    </button>

                    {latest.length > 0 && <div className="spatial-folder-boards">
                      {latest.map(board => {
                        const state = board.internalSubstate === 'answered' ? 'settled' : board.displayState;
                        const statusLabel = SUBSTATE_LABEL[board.internalSubstate] || boardLabels[state];
                        return (
                          <button type="button" key={board.id} className="spatial-folder-board-row" onClick={() => onOpenBoard(board)}>
                            {state === 'running'
                              ? <LiveIndicatorGlyph />
                              : <i className="spatial-folder-board-dot" data-state={state} aria-hidden="true" />}
                            <span className="spatial-folder-board-title" title={board.title}>{board.title}</span>
                            <span className="spatial-folder-board-state" data-state={state}>{statusLabel}</span>
                            <ArrowUpRight className="spatial-folder-board-go" size={12} aria-hidden="true" />
                          </button>
                        );
                      })}
                    </div>}

                    <div className="spatial-folder-footer">
                      {runningCount || needsYouCount ? (
                        <span className="spatial-folder-pill" data-state={needsYouCount ? 'needs_you' : 'running'}>
                          {needsYouCount ? <><i className="spatial-state-dot" data-state="needs_you" />待处理 · {needsYouCount}</>
                            : <><LiveIndicatorGlyph />运行中 · {runningCount}</>}
                        </span>
                      ) : (
                        <span className="spatial-folder-updated" title={updatedAt ? formatRelativeTime(updatedAt) + '更新' : undefined}>
                          {countText}
                        </span>
                      )}
                      <div className="spatial-folder-footer-actions">
                        <button type="button" aria-label={'在 ' + ws.name + ' 新建画板'} onClick={() => onOpenProject(ws.cwd, true)}>
                          <Plus size={14} />新建画板
                        </button>
                        {onDeleteProject && (
                          <button
                            type="button"
                            className="spatial-card-delete"
                            aria-label={`删除项目 ${ws.name}`}
                            title="删除项目"
                            disabled={isDeleting}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDeleteProject(ws, boards.length);
                            }}
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>
                    </div>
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
      {confirmation.dialog}
    </main>
  );
}

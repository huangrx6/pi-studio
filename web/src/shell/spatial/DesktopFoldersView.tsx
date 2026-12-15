import { PageLoading } from '../../shared/ui/PageLoading';
import { useMemo, useState, type CSSProperties } from 'react';
import { ArrowUpRight, ChevronRight, FolderPlus, Plus, Trash2 } from 'lucide-react';
import type { PiWorkspace } from '../layout/app-types';
import type { TeamThread } from '../../types/team';
import { formatRelativeTime } from '../../features/team/team-display';
import { BoardThumbnailSvg } from '../../shared/sketch/BoardThumbnailSvg';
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

const FOLDER_TINTS = [
  'var(--scheme-ocean)',
  'var(--scheme-teal)',
  'var(--scheme-berry)',
  'var(--scheme-jade)',
  'var(--scheme-gold)',
  'var(--scheme-rose)',
] as const;

function hashCwd(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function assignFolderTints(workspaces: readonly PiWorkspace[]): Map<string, string> {
  const tints = new Map<string, string>();
  let previous = -1;
  for (const ws of workspaces) {
    let idx = hashCwd(ws.cwd) % FOLDER_TINTS.length;
    if (idx === previous) idx = (idx + 1) % FOLDER_TINTS.length;
    tints.set(ws.cwd, FOLDER_TINTS[idx]);
    previous = idx;
  }
  return tints;
}

function FolderFolio({ boards, childMap }: { boards: TeamThread[]; childMap: Map<string, TeamThread[]> }) {
  const primary = boards[0];
  const secondary = boards[1];
  const primaryChildren = primary ? childMap.get(primary.id) ?? [] : [];
  return (
    <div className={`spatial-folder-folio${boards.length ? ' is-populated' : ''}`} aria-hidden="true">
      <div className="spatial-folder-tab" />
      <div className="spatial-folder-back" />
      <div className="spatial-folder-sheets">
        {secondary && (
          <div className="spatial-folder-sheet is-back">
            <span className="spatial-sheet-line is-short" />
            <span className="spatial-sheet-line" />
            <span className="spatial-sheet-line is-mid" />
          </div>
        )}
        {primary ? (
          <div className="spatial-folder-sheet is-front">
            <BoardThumbnailSvg
              data={{
                state: primary.displayState,
                childCount: primaryChildren.length,
                completedChildren: primaryChildren.filter(c => c.displayState === 'ready' || c.displayState === 'settled').length,
              }}
            />
          </div>
        ) : (
          <div className="spatial-folder-sheet is-ghost">
            <span className="spatial-sheet-line is-short" />
            <span className="spatial-sheet-line is-mid" />
          </div>
        )}
      </div>
      <div className="spatial-folder-pocket">
        <span className="spatial-folder-crease" />
      </div>
    </div>
  );
}

export function DesktopFoldersView({ workspaces, threads, loading, loadingBoards, onOpenProject, onOpenBoard, onAddProject, onDeleteProject }: DesktopFoldersViewProps) {
  const { projects, children } = useMemo(() => indexBoards(threads), [threads]);
  const folderTints = useMemo(() => assignFolderTints(workspaces), [workspaces]);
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
      ? `将从 Weave 移除此项目，并永久删除其下 ${scopeParts.join('和 ')}、关联子线程、隔离 Worktree 及项目设置。本地磁盘中的项目文件夹会保留。`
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
            <div className="spatial-folder-grid">
              {workspaces.map((ws, index) => {
                const boards = projects.get(ws.cwd) || [];
                const latest = boards.slice(0, 2);
                const runningCount = boards.filter(b => b.displayState === 'running').length;
                const needsYouCount = boards.filter(b => b.displayState === 'needs_you').length;
                const tint = folderTints.get(ws.cwd) ?? 'var(--spatial-accent)';
                const updatedAt = boards.length > 0 ? Math.max(...boards.map(t => t.updatedAt)) : null;
                return (
                  <article
                    className="spatial-folder-card"
                    key={ws.cwd}
                    style={{ '--card-i': index, '--folder-tint': tint } as CSSProperties}
                  >
                    <div className="spatial-folder-stage">
                      <FolderFolio boards={boards} childMap={children} />
                      <span
                        className="spatial-folder-pill"
                        data-state={runningCount ? 'running' : needsYouCount ? 'needs_you' : undefined}
                      >
                        {runningCount ? (
                          <><LiveIndicatorGlyph />运行中 · {runningCount}</>
                        ) : needsYouCount ? (
                          <><i className="spatial-state-dot" data-state="needs_you" aria-hidden="true" />待处理 · {needsYouCount}</>
                        ) : loadingBoards ? (
                          '同步中…'
                        ) : boards.length > 0 ? (
                          `${boards.length} 张画板`
                        ) : (
                          '空白工作区'
                        )}
                      </span>
                    </div>

                    <button type="button" className="spatial-folder-open" onClick={() => onOpenProject(ws.cwd)} title={ws.cwd}>
                      <span className="spatial-folder-title-row">
                        <strong>{ws.name}</strong>
                        <ChevronRight className="spatial-folder-arrow" size={16} />
                      </span>
                      <span className="spatial-folder-path" dir="rtl"><bdi dir="ltr">{shortPath(ws.cwd)}</bdi></span>
                    </button>

                    <div className="spatial-folder-boards">
                      {latest.length > 0 ? (
                        latest.map(board => {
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
                        })
                      ) : (
                        <div className="spatial-folder-empty-hint">
                          <span>暂无画板</span>
                        </div>
                      )}
                    </div>

                    <div className="spatial-folder-footer">
                      <span className="spatial-folder-updated">
                        {updatedAt ? `${formatRelativeTime(updatedAt)}更新` : '本地项目'}
                      </span>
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
                            disabled={deletingCwd === ws.cwd}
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

              <button
                type="button"
                className="spatial-folder-add"
                style={{ '--card-i': workspaces.length } as CSSProperties}
                onClick={onAddProject}
              >
                <span className="spatial-folder-add-emblem" aria-hidden="true">
                  <FolderPlus size={22} strokeWidth={1.7} />
                </span>
                <strong>添加项目</strong>
                <span>选择本地目录作为工作区文件夹</span>
              </button>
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

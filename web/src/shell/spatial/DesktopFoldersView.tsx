import { LoadingState } from '../../shared/ui/LoadingState';
import { PageLoading } from '../../shared/ui/PageLoading';
import { useMemo, useState } from 'react';
import { ChevronRight, Plus, Trash2 } from 'lucide-react';
import type { PiWorkspace } from '../layout/app-types';
import { formatRelativeTime } from '../../features/team/team-display';
import { LiveIndicatorGlyph } from '../../shared/ui/LiveIndicatorGlyph';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { useToast } from '../../shared/ui/Toast';
import { errorText } from '../../shared/lib/error-text';
import { BoardStatus } from './BoardStatus';
import { recentProjectBoards, type ProjectFilter, type ProjectGroups } from './boards';
import openProjectArt from './assets/empty/open-project.webp';
import idleArt from './assets/empty/idle.webp';
import inboxClearArt from './assets/empty/inbox-clear.webp';

const covers = Object.values(import.meta.glob<string>('./assets/covers/*.webp', {
  eager: true, import: 'default',
}));

// Assign from the full collection so filters and activity updates never reshuffle the artwork.
export function projectCovers(projects: ProjectGroups['all']) {
  const result = new Map<string, string>();
  const recent: number[] = [];
  for (const { ws } of projects) {
    let hash = 0;
    for (const letter of ws.name) hash = (hash * 31 + letter.charCodeAt(0)) >>> 0;
    let index = hash % covers.length;
    while (recent.includes(index)) index = (index + 1) % covers.length;
    recent.push(index);
    if (recent.length === covers.length) recent.shift();
    result.set(ws.cwd, covers[index]);
  }
  return result;
}

type DesktopFoldersViewProps = {
  groups: ProjectGroups;
  art: ReadonlyMap<string, string>;
  filter: ProjectFilter;
  loading?: boolean;
  loadingBoards: boolean;
  onOpenProject: (cwd: string) => void;
  onOpenBoard: (cwd: string, threadId: string) => void;
  onAddProject: () => void;
  onDeleteProject?: (ws: PiWorkspace) => Promise<void>;
};

export function DesktopFoldersView({
  groups, art, filter, loading, loadingBoards,
  onOpenProject, onOpenBoard, onAddProject, onDeleteProject,
}: DesktopFoldersViewProps) {
  const rows = groups[filter];
  const recent = useMemo(() => recentProjectBoards(groups, filter), [groups, filter]);
  const heading = filter === 'needs_you' ? '待处理项目' : filter === 'running' ? '运行中的项目' : '项目空间';
  const showAddProject = filter === 'all';
  const showNoProjectsEmpty = showAddProject && !groups.all.length;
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

  return (
    <main className="spatial-canvas-scroll spatial-desk-canvas" aria-label={heading} key={filter}>
      {!groups.all.length && loading ? <PageLoading>正在读取项目…</PageLoading> :
        <div className="project-desk">
          <header className="spatial-page-hero">
            <div className="spatial-page-title-row"><h1>{heading}</h1></div>
            {showAddProject && !!groups.all.length && <button type="button" className="spatial-primary-btn" onClick={onAddProject}>
              <Plus aria-hidden="true" />添加项目
            </button>}
          </header>

          {rows.length ? <div className="spatial-folder-list">
            {rows.map(({ ws, parent, boards, running, needsYou, updatedAt }) => (
              <article className="spatial-folder-card" key={ws.cwd} aria-busy={deletingCwd === ws.cwd}>
                <button type="button" className="spatial-folder-open" onClick={() => onOpenProject(ws.cwd)}
                  title={ws.cwd} disabled={deletingCwd === ws.cwd}>
                  <span className="project-cover">
                    <img src={art.get(ws.cwd)} alt="" draggable={false} />
                  </span>
                  <strong className="spatial-folder-title"><span>{ws.name}</span>{parent && <small>{parent}</small>}</strong>
                  <span className="spatial-folder-footer">
                    <span>{loadingBoards ? '同步中…' : boards.length ? `${boards.length} 张画板` : '暂无画板'}</span>
                    {needsYou > 0 && <span data-state="needs_you">待处理 {needsYou}</span>}
                    {running > 0 && <span data-state="running"><LiveIndicatorGlyph />运行中 {running}</span>}
                    {!loadingBoards && updatedAt > 0 && <time dateTime={new Date(updatedAt).toISOString()}>
                      {formatRelativeTime(updatedAt)}
                    </time>}
                  </span>
                </button>
                {onDeleteProject && <button type="button" className="spatial-card-delete spatial-folder-delete"
                  aria-label={`删除项目 ${ws.name}`} title="删除项目" disabled={!!deletingCwd}
                  onClick={() => void handleDeleteProject(ws, boards.length)}>
                  <Trash2 size={15} aria-hidden="true" />
                </button>}
              </article>
            ))}
          </div> : loadingBoards && groups.all.length ? <LoadingState variant="section">正在读取画板…</LoadingState> :
            <div className="spatial-empty-card project-empty">
              <img src={showNoProjectsEmpty ? openProjectArt : filter === 'running' ? idleArt : inboxClearArt} alt="" />
              <strong role="status">{showNoProjectsEmpty ? '还没有项目' : `暂无${heading}`}</strong>
              {showNoProjectsEmpty && <>
                <span>选择本地文件夹，在项目中创建画板。</span>
                <button type="button" className="spatial-primary-btn" onClick={onAddProject}>
                  <Plus aria-hidden="true" />添加项目
                </button>
              </>}
            </div>}

          {!!recent.length && <section className="project-recent" aria-label="最近更新的画板">
            <h2>{filter === 'all' ? '最近画板' : filter === 'needs_you' ? '待处理画板' : '运行中的画板'}</h2>
            <div className="project-recent-list">
              {recent.map(({ ws, parent, board }) => (
                <button type="button" key={board.id} disabled={deletingCwd === ws.cwd}
                  onClick={() => onOpenBoard(ws.cwd, board.id)} title={`${ws.name} / ${board.title}`}>
                  <img src={art.get(ws.cwd)} draggable={false} alt="" />
                  <span className="project-recent-copy">
                    <span className="project-recent-title">{board.title}</span>
                    <span className="project-recent-source">{ws.name}{parent && ` · ${parent}`}</span>
                  </span>
                  <BoardStatus board={board} />
                  <time dateTime={new Date(board.updatedAt).toISOString()}>{formatRelativeTime(board.updatedAt)}</time>
                  <ChevronRight aria-hidden="true" />
                </button>
              ))}
            </div>
          </section>}
        </div>}
      {confirmation.dialog}
    </main>
  );
}

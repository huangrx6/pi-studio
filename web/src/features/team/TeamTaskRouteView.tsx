import { lazy, Suspense, useMemo } from 'react';
import { ArrowLeft } from 'lucide-react';
import { LoadingState } from '../../shared/ui/LoadingState';
import { useTeamWorkspace } from './useTeamWorkspace';

const TeamTaskWorkbench = lazy(() =>
  import('./TeamTaskWorkbench').then(({ TeamTaskWorkbench }) => ({ default: TeamTaskWorkbench })),
);

export function TeamTaskRouteView({
  cwd,
  taskId,
  backLabel,
  openedFromRoom,
  onBack,
  onOpenTask,
  onOpenRoom,
}: {
  cwd: string;
  taskId: string;
  backLabel: string;
  openedFromRoom: boolean;
  onBack: () => void;
  onOpenTask: (taskId: string) => void;
  onOpenRoom?: (cwd: string, roomId: string) => void;
}) {
  const { overview, loading, error, reload } = useTeamWorkspace(cwd);

  const task = useMemo(
    () => overview?.tasks.find((item) => item.id === taskId) || null,
    [overview?.tasks, taskId],
  );

  const blockers = useMemo(() => {
    if (!task || !overview) return [];
    return overview.tasks.filter((item) => task.blockedByOpenIds.includes(item.id));
  }, [overview, task]);

  if (loading && !overview) {
    return (
      <div className="team-task-route-shell">
        <LoadingState variant="section">正在读取任务详情…</LoadingState>
      </div>
    );
  }

  if (error) {
    return (
      <div className="team-task-route-shell">
        <div role="alert" className="team-notice">
          <span>{error}</span>
          <button type="button" className="secondary-button" onClick={() => void reload(false)}>
            重试
          </button>
          <button type="button" className="secondary-button" onClick={onBack}>
            <ArrowLeft size={13} aria-hidden="true" />
            {backLabel}
          </button>
        </div>
      </div>
    );
  }

  if (!task || !overview) {
    return (
      <div className="team-task-route-shell">
        <div className="team-empty-card">
          <strong>未找到该协作任务</strong>
          <p>该任务可能已被删除或清理。</p>
          <button type="button" className="secondary-button" onClick={onBack}>
            <ArrowLeft size={13} aria-hidden="true" />
            {backLabel}
          </button>
        </div>
      </div>
    );
  }

  const defaultDelivery = overview.settings?.defaultDeliveryByWorkspace?.[cwd] || 'merge';

  return (
    <Suspense fallback={<LoadingState variant="section">正在打开任务详情…</LoadingState>}>
      <TeamTaskWorkbench
        key={task.id}
        task={task}
        bots={overview.bots}
        blockers={blockers}
        defaultDelivery={defaultDelivery}
        backLabel={backLabel}
        onBack={onBack}
        onOpenBlocker={(blockerId) => onOpenTask(blockerId)}
        onOpenRoom={
          !openedFromRoom && task.roomId && onOpenRoom
            ? () => onOpenRoom(task.workspace, task.roomId)
            : undefined
        }
        onRefresh={() => reload(true)}
      />
    </Suspense>
  );
}

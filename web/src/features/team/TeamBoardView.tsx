import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Columns3,
  FolderOpen,
  GitBranch,
  Lock,
  Maximize2,
  Network,
  Play,
  Plus,
  Search,
  Square,
  Swords,
  XCircle,
} from 'lucide-react';
import { errorText } from '../../shared/lib/error-text';
import { LoadingState } from '../../shared/ui/LoadingState';
import { Select } from '../../shared/ui/Select';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import { useToast } from '../../shared/ui/Toast';
import { TeamBotAvatar } from './TeamBotAvatar';
import type { PiWorkspace } from '../../shell/layout/app-types';
import type {
  TeamBot,
  TeamRoom,
  TeamTask,
  TeamTaskInput,
  TeamTaskPriority,
} from '../../types/team';
import {
  PRIORITY_LABEL,
  STATUS_LABEL,
  formatCostUsd,
  groupBoardTasks,
} from './team-display';
import { TeamEngineBadge } from './TeamEngineBadge';
import { CreateFanoutDialog, TeamFanoutCompare } from './TeamFanoutCompare';
import { TeamHeroSculpture, TeamWorkspaceShell } from './TeamStage';
import { TeamTaskDrawer } from './TeamTaskDrawer';
import { TeamTaskWorkbench } from './TeamTaskWorkbench';
import { TeamDagView } from './TeamDagView';
import { useTeamWorkspace } from './useTeamWorkspace';

function CreateTaskDialog({
  bots,
  rooms,
  existingTasks,
  onCreate,
  onClose,
}: {
  bots: TeamBot[];
  rooms: TeamRoom[];
  existingTasks: TeamTask[];
  onCreate: (input: TeamTaskInput, autoDispatch: boolean) => Promise<void>;
  onClose: () => void;
}) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [acceptanceCriteria, setAcceptanceCriteria] = useState('');
  const [priority, setPriority] = useState<TeamTaskPriority>('medium');
  const [assigneeBotId, setAssigneeBotId] = useState(bots[0]?.id || '');
  const [reviewerBotId, setReviewerBotId] = useState('');
  const [roomId, setRoomId] = useState(rooms[0]?.id || '');
  const [dependsOnIds, setDependsOnIds] = useState<string[]>([]);
  const [autoDispatch, setAutoDispatch] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const openTasks = existingTasks.filter((t) => t.status !== 'cancelled');

  return (
    <SettingsDialog
      title="新建协作任务"
      description="创建后可指派 AI 成员在隔离 Git Worktree 中并行开发，完成后进入审阅与交付。"
      action={autoDispatch ? '创建并立即派发' : '创建任务'}
      busy={busy}
      loading={false}
      error={error}
      unavailable={!title.trim() || (autoDispatch && !assigneeBotId)}
      onClose={onClose}
      onSubmit={async (dismiss) => {
        setBusy(true);
        setError(null);
        try {
          await onCreate(
            {
              title: title.trim(),
              description: description.trim(),
              acceptanceCriteria: acceptanceCriteria.trim(),
              priority,
              assigneeBotId: assigneeBotId || undefined,
              reviewerBotId: reviewerBotId || undefined,
              roomId: roomId || undefined,
              dependsOnIds: dependsOnIds.length ? dependsOnIds : undefined,
            },
            autoDispatch,
          );
          await dismiss(onClose);
        } catch (cause) {
          setBusy(false);
          setError(errorText(cause));
        }
      }}
    >
      <div className="team-bot-form">
        <label className="settings-field">
          <span>任务标题 *</span>
          <input
            autoFocus
            value={title}
            maxLength={180}
            placeholder="例如：重构结算页优惠券校验逻辑并补全单测"
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>

        <div className="team-form-grid team-form-grid-3">
          <div className="settings-field">
            <span>指派 AI 成员</span>
            <Select
              label="指派 AI 成员"
              value={assigneeBotId}
              options={[
                { value: '', label: '暂不指派' },
                ...bots.map((bot) => ({ value: bot.id, label: bot.name })),
              ]}
              onChange={setAssigneeBotId}
            />
          </div>
          <div className="settings-field">
            <span>优先级</span>
            <Select
              label="优先级"
              value={priority}
              options={(['urgent', 'high', 'medium', 'low'] as TeamTaskPriority[]).map((p) => ({
                value: p,
                label: PRIORITY_LABEL[p],
              }))}
              onChange={(value) => setPriority(value as TeamTaskPriority)}
            />
          </div>
          <div className="settings-field">
            <span>关联频道（可选）</span>
            <Select
              label="关联频道"
              value={roomId}
              options={[
                { value: '', label: '不关联频道' },
                ...rooms.map((room) => ({ value: room.id, label: room.name })),
              ]}
              onChange={setRoomId}
            />
          </div>
        </div>

        <label className="settings-field">
          <span>需求说明</span>
          <textarea
            rows={4}
            value={description}
            placeholder="写清楚背景、涉及文件或接口约定…"
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>

        <label className="settings-field">
          <span>验收标准</span>
          <textarea
            rows={2}
            value={acceptanceCriteria}
            placeholder="例如：pnpm test 全通过、无 TypeScript 类型报错…"
            onChange={(e) => setAcceptanceCriteria(e.target.value)}
          />
        </label>

        {bots.length > 1 && (
          <div className="settings-field">
            <span>独立审阅官（可选）</span>
            <Select
              label="独立审阅官"
              value={reviewerBotId}
              options={[
                { value: '', label: '不指定' },
                ...bots.map((bot) => ({ value: bot.id, label: bot.name })),
              ]}
              onChange={setReviewerBotId}
            />
          </div>
        )}

        {openTasks.length > 0 && (
          <div className="settings-field">
            <span>前置依赖任务（可选）</span>
            <div className="team-dep-list">
              {openTasks.slice(0, 12).map((t) => (
                <label key={t.id} className="team-dep-item">
                  <input
                    type="checkbox"
                    checked={dependsOnIds.includes(t.id)}
                    onChange={(e) => setDependsOnIds((prev) => (
                      e.target.checked ? [...prev, t.id] : prev.filter((id) => id !== t.id)
                    ))}
                  />
                  <span>#{t.seqNo} {t.title}</span>
                </label>
              ))}
            </div>
          </div>
        )}

        <label className="team-checkbox-row">
          <input
            type="checkbox"
            checked={autoDispatch}
            disabled={!assigneeBotId}
            onChange={(e) => setAutoDispatch(e.target.checked)}
          />
          <span>创建后立即在隔离 Worktree 中派发执行</span>
        </label>
      </div>
    </SettingsDialog>
  );
}

export function TeamBoardView({
  workspaces,
  selectedCwd,
  initialTaskId,
  initialOpenWorkbench,
  sourceRoomId,
  onSelectProject,
  onOpenRoom,
  onOpenProjectPicker,
}: {
  workspaces: PiWorkspace[];
  selectedCwd?: string;
  initialTaskId?: string;
  initialOpenWorkbench?: boolean;
  sourceRoomId?: string;
  onSelectProject: (cwd: string) => void;
  onOpenRoom: (cwd: string, roomId: string) => void;
  onOpenMembers?: () => void;
  onOpenProjectPicker: () => Promise<void>;
}) {
  const toast = useToast();
  const activeCwd = useMemo(() => {
    if (selectedCwd && workspaces.some((ws) => ws.cwd === selectedCwd)) return selectedCwd;
    return workspaces[0]?.cwd || '';
  }, [selectedCwd, workspaces]);

  const { overview, loading, error, reload } = useTeamWorkspace(activeCwd || undefined);
  const [viewMode, setViewMode] = useState<'kanban' | 'dag' | 'fanout'>('kanban');
  const [query, setQuery] = useState('');
  const [filterBotId, setFilterBotId] = useState('');
  const [filterPriority, setFilterPriority] = useState<TeamTaskPriority | ''>('');
  const [creating, setCreating] = useState(false);
  const [creatingFanout, setCreatingFanout] = useState(false);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(initialOpenWorkbench ? null : (initialTaskId || null));
  const [workbenchTaskId, setWorkbenchTaskId] = useState<string | null>(initialOpenWorkbench ? (initialTaskId || null) : null);
  const [dragTaskId, setDragTaskId] = useState<string | null>(null);
  const [dragOverColumn, setDragOverColumn] = useState<string | null>(null);

  useEffect(() => {
    if (!initialTaskId) return;
    if (initialOpenWorkbench) {
      setWorkbenchTaskId(initialTaskId);
      setSelectedTaskId(null);
    } else {
      setWorkbenchTaskId(null);
      setSelectedTaskId(initialTaskId);
    }
  }, [initialTaskId, initialOpenWorkbench]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) {
        return;
      }
      if (event.key.toLowerCase() === 'c' && activeCwd && !creating && !creatingFanout && !selectedTaskId) {
        event.preventDefault();
        setCreating(true);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeCwd, creating, creatingFanout, selectedTaskId]);

  const botById = useMemo(
    () => new Map((overview?.bots || []).map((bot) => [bot.id, bot])),
    [overview?.bots],
  );
  const taskById = useMemo(
    () => new Map((overview?.tasks || []).map((task) => [task.id, task])),
    [overview?.tasks],
  );
  const columns = useMemo(
    () => groupBoardTasks(overview?.tasks || [], { query, botId: filterBotId, priority: filterPriority }),
    [overview?.tasks, query, filterBotId, filterPriority],
  );
  const selectedTask = selectedTaskId ? taskById.get(selectedTaskId) || null : null;
  const workbenchTask = workbenchTaskId ? taskById.get(workbenchTaskId) || null : null;

  const statusSummary = useMemo(() => {
    if (!overview) return null;
    const { fleet } = overview;
    const parts = [`运行 ${fleet.active}/${fleet.maxConcurrent}`];
    if (fleet.blocked > 0) parts.push(`受阻 ${fleet.blocked}`);
    if (fleet.inReview > 0) parts.push(`待验收 ${fleet.inReview}`);
    if (fleet.totalCostUsd > 0) parts.push(formatCostUsd(fleet.totalCostUsd));
    const tone: 'warning' | 'success' | 'accent' | undefined =
      fleet.blocked > 0
        ? 'warning'
        : fleet.active > 0
          ? 'success'
          : fleet.inReview > 0
            ? 'accent'
            : undefined;
    return { text: parts.join(' · '), tone };
  }, [overview]);

  const taskDrawer = selectedTask && overview ? (
    <TeamTaskDrawer
      task={selectedTask}
      allTasks={overview.tasks}
      bots={overview.bots}
      defaultDelivery={overview.defaultDelivery}
      onClose={() => setSelectedTaskId(null)}
      onOpenWorkbench={() => {
        setSelectedTaskId(null);
        setWorkbenchTaskId(selectedTask.id);
      }}
      onRefresh={() => reload(true)}
      onDeleted={() => {
        setSelectedTaskId(null);
        if (workbenchTaskId === selectedTask.id) setWorkbenchTaskId(null);
        void reload(true);
      }}
    />
  ) : null;

  if (workbenchTask && overview) {
    return (
      <>
        <TeamTaskWorkbench
          key={workbenchTask.id}
          task={workbenchTask}
          bots={overview.bots}
          blockers={workbenchTask.blockedByOpenIds.flatMap((id) => {
            const blocker = taskById.get(id);
            return blocker ? [blocker] : [];
          })}
          defaultDelivery={overview.defaultDelivery}
          backLabel={sourceRoomId ? '返回群聊' : '返回看板'}
          onBack={() => sourceRoomId ? onOpenRoom(workbenchTask.workspace, sourceRoomId) : setWorkbenchTaskId(null)}
          onOpenDetails={() => setSelectedTaskId(workbenchTask.id)}
          onOpenBlocker={setWorkbenchTaskId}
          onOpenRoom={workbenchTask.roomId ? () => onOpenRoom(workbenchTask.workspace, workbenchTask.roomId) : undefined}
          onRefresh={() => reload(true)}
        />
        {taskDrawer}
      </>
    );
  }

  if (!workspaces.length) {
    return (
      <TeamWorkspaceShell art="board" wide>
        <div className="tm-empty-stage">
          <TeamHeroSculpture art="board" />
          <h3>打开一个项目，启动多智能体协作看板</h3>
          <p>
            选择任意本机 Git 项目后，即可在同一看板内同时派发多个异构官方 CLI 成员在独立 Worktree 中并行开发、
            可视化审阅 Diff 与发起 Best-of-N 方案竞速。
          </p>
          <div className="tm-empty-actions">
            <button type="button" className="primary-button" onClick={() => void onOpenProjectPicker()}>
              <FolderOpen size={14} aria-hidden="true" />
              打开项目文件夹
            </button>
          </div>
        </div>
      </TeamWorkspaceShell>
    );
  }

  async function handleDropOnColumn(columnId: string, targetStatus: TeamTask['status']) {
    const id = dragTaskId;
    setDragTaskId(null);
    setDragOverColumn(null);
    if (!id) return;
    const task = taskById.get(id);
    if (!task) return;
    try {
      if (columnId === 'active') {
        if (task.status === 'in_progress' || task.status === 'queued') return;
        if (!task.assigneeBotId) {
          setSelectedTaskId(task.id);
          toast.info('请先在任务详情中指派一名 AI 成员再派发');
          return;
        }
        await window.piApi.teamDispatchTask(task.id);
        toast.success(`已将 #${task.seqNo} 派发至隔离 Worktree`);
      } else {
        if (task.status === 'in_progress' || task.status === 'auto_reviewing') {
          await window.piApi.teamStopTask(task.id);
        }
        if (task.status !== targetStatus) {
          await window.piApi.teamUpdateTask(task.id, { status: targetStatus });
        }
      }
      await reload(true);
    } catch (cause) {
      toast.error(cause);
    }
  }

  async function handleQuickDispatch(task: TeamTask) {
    if (!task.assigneeBotId) {
      setSelectedTaskId(task.id);
      toast.info('请先指派一名 AI 成员');
      return;
    }
    try {
      await window.piApi.teamDispatchTask(task.id);
      await reload(true);
      toast.success(`已派发任务 #${task.seqNo}`);
    } catch (cause) {
      toast.error(cause);
    }
  }

  async function handleQuickStop(task: TeamTask) {
    try {
      await window.piApi.teamStopTask(task.id);
      await reload(true);
      toast.info(`已停止任务 #${task.seqNo}`);
    } catch (cause) {
      toast.error(cause);
    }
  }

  return (
    <TeamWorkspaceShell
      art="board"
      wide
      count={overview?.tasks.length}
      statusPill={
        statusSummary ? (
          <span className="tm-status-pill" data-tone={statusSummary.tone}>
            <span className="tm-status-dot" aria-hidden="true" />
            {statusSummary.text}
          </span>
        ) : undefined
      }
      headerExtra={
        <Select
          className="team-project-select"
          label="选择看板所属项目"
          value={activeCwd}
          options={workspaces.map((ws) => ({ value: ws.cwd, label: ws.name }))}
          onChange={(value) => {
            setSelectedTaskId(null);
            onSelectProject(value);
          }}
        />
      }
      actions={
        <>
          <button
            type="button"
            className="secondary-button"
            disabled={(overview?.bots.length ?? 0) < 2}
            title={(overview?.bots.length ?? 0) < 2 ? '至少需要 2 名 AI 成员才能发起竞速' : '并行派发多路方案竞速对比'}
            onClick={() => setCreatingFanout(true)}
          >
            <Swords size={14} aria-hidden="true" />
            发起竞速
          </button>
          <button
            type="button"
            className="primary-button"
            title="新建任务（快捷键 C）"
            onClick={() => setCreating(true)}
          >
            <Plus size={14} aria-hidden="true" />
            新建任务
          </button>
        </>
      }
    >
      <div className="team-board-toolbar">
        {viewMode !== 'fanout' && (
          <>
            <label className="team-search-box">
              <Search size={14} aria-hidden="true" />
              <input
                type="search"
                placeholder="搜索任务标题、#编号或分支…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <Select
              label="按负责成员筛选"
              value={filterBotId}
              options={[
                { value: '', label: '全部成员' },
                ...(overview?.bots || []).map((bot) => ({ value: bot.id, label: bot.name })),
              ]}
              onChange={setFilterBotId}
            />
            <Select
              label="按优先级筛选"
              value={filterPriority}
              options={[
                { value: '', label: '全部优先级' },
                ...(['urgent', 'high', 'medium', 'low'] as TeamTaskPriority[]).map((p) => ({
                  value: p,
                  label: PRIORITY_LABEL[p],
                })),
              ]}
              onChange={(value) => setFilterPriority(value as TeamTaskPriority | '')}
            />
          </>
        )}
        <div className="tm-segmented" role="tablist" aria-label="切换任务视图">
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'kanban'}
            className={viewMode === 'kanban' ? 'is-active' : undefined}
            onClick={() => setViewMode('kanban')}
          >
            <Columns3 size={13} aria-hidden="true" />
            看板
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'dag'}
            className={viewMode === 'dag' ? 'is-active' : undefined}
            onClick={() => setViewMode('dag')}
          >
            <Network size={13} aria-hidden="true" />
            DAG 拓扑
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'fanout'}
            className={viewMode === 'fanout' ? 'is-active' : undefined}
            onClick={() => setViewMode('fanout')}
          >
            <Swords size={13} aria-hidden="true" />
            方案竞速
          </button>
        </div>
      </div>

      {error && (
        <div className="team-error-banner" role="alert">
          <AlertCircle size={15} aria-hidden="true" />
          <span>{error}</span>
          <button type="button" className="secondary-button" onClick={() => void reload()}>重试</button>
        </div>
      )}

      {loading && !overview ? (
        <LoadingState variant="section">正在加载项目任务看板…</LoadingState>
      ) : viewMode === 'fanout' && overview ? (
        <TeamFanoutCompare
          cwd={activeCwd}
          defaultDelivery={overview.defaultDelivery}
          bots={overview.bots}
          onOpenCreate={() => setCreatingFanout(true)}
          onOpenWorkbench={(taskId) => setWorkbenchTaskId(taskId)}
          onChanged={() => reload(true)}
        />
      ) : viewMode === 'dag' && overview ? (
        <TeamDagView
          tasks={columns.flatMap((c) => c.tasks)}
          bots={overview.bots}
          onSelectTask={(task) => setSelectedTaskId(task.id)}
        />
      ) : (
        <div className="team-kanban-grid" role="region" aria-label="任务看板列">
          {columns.map((column) => (
            <section
              key={column.id}
              className={'team-kanban-col' + (dragOverColumn === column.id ? ' is-drag-over' : '')}
              onDragOver={(e) => {
                e.preventDefault();
                if (dragOverColumn !== column.id) setDragOverColumn(column.id);
              }}
              onDragLeave={() => {
                if (dragOverColumn === column.id) setDragOverColumn(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                void handleDropOnColumn(column.id, column.targetStatus);
              }}
            >
              <header className="team-kanban-col-head">
                <div className="team-kanban-col-title">
                  <span className={`team-col-dot is-${column.id}`} aria-hidden="true" />
                  <h2>{column.label}</h2>
                  <span className="team-col-count">{column.tasks.length}</span>
                </div>
                {column.id === 'backlog' && (
                  <button
                    type="button"
                    className="icon-button team-col-add-btn"
                    title="新建任务（快捷键 C）"
                    aria-label="在待分派新建任务"
                    onClick={() => setCreating(true)}
                  >
                    <Plus size={13} aria-hidden="true" />
                  </button>
                )}
              </header>
              <div className="team-kanban-cards">
                {column.tasks.map((task) => {
                  const bot = botById.get(task.assigneeBotId);
                  const isRunning = task.status === 'in_progress' || task.status === 'auto_reviewing';
                  const isQueued = task.status === 'queued';
                  const blockedDeps = task.blockedByOpenIds
                    .map((depId) => taskById.get(depId))
                    .filter((t): t is TeamTask => Boolean(t));
                  return (
                    <article
                      key={task.id}
                      draggable
                      className={`team-task-card is-${task.status}`}
                      onDragStart={() => setDragTaskId(task.id)}
                      onDragEnd={() => {
                        setDragTaskId(null);
                        setDragOverColumn(null);
                      }}
                      onClick={() => setWorkbenchTaskId(task.id)}
                    >
                      <div className="team-card-top">
                        <span className={`team-priority-dot is-${task.priority}`} title={`优先级：${PRIORITY_LABEL[task.priority]}`} />
                        <span className="team-task-seq">#{task.seqNo}</span>
                        {task.fanoutGroupId && (
                          <span className="team-pill" title="Best-of-N 方案竞速成员">竞速</span>
                        )}
                        {column.id === 'active' && (
                          <span className={`team-status-pill is-${task.status}`}>
                            {STATUS_LABEL[task.status]}
                          </span>
                        )}
                        <div className="team-card-quick" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            className="icon-button"
                            title="打开任务工作台"
                            aria-label={`打开任务 #${task.seqNo} 工作台`}
                            onClick={() => setWorkbenchTaskId(task.id)}
                          >
                            <Maximize2 size={12} />
                          </button>
                          {isRunning || isQueued ? (
                            <button
                              type="button"
                              className="icon-button"
                              title="停止任务"
                              aria-label={`停止 #${task.seqNo}`}
                              onClick={() => void handleQuickStop(task)}
                            >
                              <Square size={12} />
                            </button>
                          ) : task.status !== 'done' ? (
                            <button
                              type="button"
                              className="icon-button"
                              title="派发执行"
                              aria-label={`派发 #${task.seqNo}`}
                              onClick={() => void handleQuickDispatch(task)}
                            >
                              <Play size={12} />
                            </button>
                          ) : null}
                        </div>
                      </div>

                      <h3 className="team-card-title">{task.title}</h3>

                      {blockedDeps.length > 0 && (
                        <div className="team-card-chip is-lock">
                          <Lock size={11} aria-hidden="true" />
                          等待 {blockedDeps.map((d) => `#${d.seqNo}`).join(', ')}
                        </div>
                      )}

                      {task.lastError && task.status === 'blocked' && (
                        <p className="team-card-error" title={task.lastError}>{task.lastError}</p>
                      )}

                      <div className="team-card-foot">
                        <div className="team-card-assignee">
                          {bot ? (
                            <>
                              <TeamBotAvatar id={bot.avatarId} />
                              <span>{bot.name}</span>
                              {bot.engineId && bot.engineId !== 'pi-studio' && (
                                <TeamEngineBadge engineId={bot.engineId} />
                              )}
                            </>
                          ) : (
                            <span className="team-unassigned">未指派</span>
                          )}
                        </div>
                        <div className="team-card-metrics">
                          {task.verifyStatus === 'passed' && (
                            <span className="team-verify-dot is-passed" title="自动验证通过">
                              <CheckCircle2 size={12} aria-hidden="true" />
                            </span>
                          )}
                          {task.verifyStatus === 'failed' && (
                            <span className="team-verify-dot is-failed" title="自动验证失败">
                              <XCircle size={12} aria-hidden="true" />
                            </span>
                          )}
                          {task.branchName && (
                            <span className="team-branch-mini" title={task.branchName}>
                              <GitBranch size={11} aria-hidden="true" />
                            </span>
                          )}
                          {task.latestRun && (task.latestRun.addedLines > 0 || task.latestRun.removedLines > 0) && (
                            <span className="team-diff-mini">
                              <ins>+{task.latestRun.addedLines}</ins>
                              <del>-{task.latestRun.removedLines}</del>
                            </span>
                          )}
                        </div>
                      </div>
                    </article>
                  );
                })}
                {column.tasks.length === 0 && (
                  <div className="team-kanban-empty">
                    {column.id === 'backlog' ? '暂无任务，按 C 新建' : '拖拽任务到此列'}
                  </div>
                )}
              </div>
            </section>
          ))}
        </div>
      )}

      {creating && overview && (
        <CreateTaskDialog
          bots={overview.bots}
          rooms={overview.rooms}
          existingTasks={overview.tasks}
          onCreate={async (input, autoDispatch) => {
            const task = await window.piApi.teamCreateTask(activeCwd, input);
            if (autoDispatch) {
              await window.piApi.teamDispatchTask(task.id);
              toast.success(`已创建并派发任务 #${task.seqNo}`);
            } else {
              toast.success(`已创建任务 #${task.seqNo}`);
            }
            await reload(true);
          }}
          onClose={() => setCreating(false)}
        />
      )}

      {creatingFanout && overview && (
        <CreateFanoutDialog
          bots={overview.bots}
          rooms={overview.rooms}
          onCreate={async (input) => {
            const res = await window.piApi.teamCreateFanout(activeCwd, input);
            toast.success(`已发起 Best-of-${res.tasks.length} 方案竞速「${res.title}」`);
            setViewMode('fanout');
            await reload(true);
          }}
          onClose={() => setCreatingFanout(false)}
        />
      )}

      {taskDrawer}
    </TeamWorkspaceShell>
  );
}

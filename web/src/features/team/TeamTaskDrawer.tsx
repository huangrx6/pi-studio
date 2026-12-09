import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Clock3,
  FileDiff,
  GitBranch,
  History,
  Info,
  Maximize2,
  Play,
  RefreshCw,
  Save,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { errorText } from '../../shared/lib/error-text';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { LoadingState } from '../../shared/ui/LoadingState';
import { Select } from '../../shared/ui/Select';
import { useToast } from '../../shared/ui/Toast';
import { DiffView } from '../conversation/diff-and-trace/DiffView';
import { TeamBotAvatar } from './TeamBotAvatar';
import type { TurnDiffFile } from '../../types/chat-types';
import type {
  TeamBot,
  TeamDeliveryMode,
  TeamMergeConflictReport,
  TeamTask,
  TeamTaskDiff,
  TeamTaskPriority,
  TeamTaskRun,
} from '../../types/team';
import { TeamMergeConflictModal } from './TeamMergeConflictModal';
import {
  DELIVERY_LABEL,
  PRIORITY_LABEL,
  STATUS_LABEL,
  formatCostUsd,
  formatDurationMs,
  splitUnifiedPatchByFile,
} from './team-display';
import { TeamEngineBadge } from './TeamEngineBadge';

type DrawerTab = 'overview' | 'diff' | 'runs';

export function TeamTaskDrawer({
  task,
  allTasks,
  bots,
  defaultDelivery,
  onClose,
  onOpenWorkbench,
  onRefresh,
  onDeleted,
}: {
  task: TeamTask;
  allTasks: TeamTask[];
  bots: TeamBot[];
  defaultDelivery: TeamDeliveryMode;
  onClose: () => void;
  onOpenWorkbench?: () => void;
  onRefresh: () => Promise<void>;
  onDeleted: () => void;
}) {
  const toast = useToast();
  const confirmation = useActionConfirmation();
  const [tab, setTab] = useState<DrawerTab>(task.status === 'in_review' ? 'diff' : 'overview');
  const [title, setTitle] = useState(task.title);
  const [description, setDescription] = useState(task.description);
  const [acceptanceCriteria, setAcceptanceCriteria] = useState(task.acceptanceCriteria);
  const [priority, setPriority] = useState<TeamTaskPriority>(task.priority);
  const [assigneeBotId, setAssigneeBotId] = useState(task.assigneeBotId);
  const [reviewerBotId, setReviewerBotId] = useState(task.reviewerBotId);
  const [extraNote, setExtraNote] = useState('');
  const [advancedOpen, setAdvancedOpen] = useState(task.dependsOnIds.length > 0);
  const [deliveryMode, setDeliveryMode] = useState<TeamDeliveryMode>(defaultDelivery);
  const deliveryToggleRef = useRef<HTMLButtonElement>(null);
  const [deliveryMenuOpen, setDeliveryMenuOpen] = useState(false);
  const [mergeConflictMsg, setMergeConflictMsg] = useState('');
  const [conflictReport, setConflictReport] = useState<TeamMergeConflictReport | null>(null);
  const [busyAction, setBusyAction] = useState('');

  const [diff, setDiff] = useState<TeamTaskDiff | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState('');
  const [runs, setRuns] = useState<TeamTaskRun[]>([]);
  const [runsLoading, setRunsLoading] = useState(false);

  useEffect(() => {
    setTitle(task.title);
    setDescription(task.description);
    setAcceptanceCriteria(task.acceptanceCriteria);
    setPriority(task.priority);
    setAssigneeBotId(task.assigneeBotId);
    setReviewerBotId(task.reviewerBotId);
  }, [task.id, task.updatedAt]);

  useEffect(() => {
    setTab(task.status === 'in_review' ? 'diff' : 'overview');
    setExtraNote('');
    setAdvancedOpen(task.dependsOnIds.length > 0);
    setDeliveryMenuOpen(false);
  }, [task.id]);

  useEffect(() => {
    setDeliveryMode(defaultDelivery);
  }, [defaultDelivery]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (deliveryMenuOpen) {
          setDeliveryMenuOpen(false);
          return;
        }
        onClose();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, deliveryMenuOpen]);

  async function loadDiff() {
    setDiffLoading(true);
    setDiffError('');
    try {
      const next = await window.piApi.teamInspectTaskDiff(task.id);
      setDiff(next);
    } catch (cause) {
      setDiffError(errorText(cause));
    } finally {
      setDiffLoading(false);
    }
  }

  async function loadRuns() {
    setRunsLoading(true);
    try {
      const next = await window.piApi.teamListTaskRuns(task.id);
      setRuns(next);
    } catch (cause) {
      toast.error(cause);
    } finally {
      setRunsLoading(false);
    }
  }

  useEffect(() => {
    if (tab === 'diff') void loadDiff();
    if (tab === 'runs') void loadRuns();
  }, [tab, task.id, task.updatedAt]);

  const diffFiles = useMemo<TurnDiffFile[]>(() => {
    if (!diff?.files.length) return [];
    const byFile = splitUnifiedPatchByFile(diff.patch || '');
    return diff.files.map((file) => ({
      path: file.path,
      label: file.path,
      status: file.status,
      added: file.added,
      removed: file.removed,
      binary: file.binary,
      patch: byFile[file.path] || '',
    }));
  }, [diff]);

  const botById = useMemo(() => new Map(bots.map((bot) => [bot.id, bot])), [bots]);
  const assignedBot = assigneeBotId ? botById.get(assigneeBotId) : undefined;
  const isRunning = task.status === 'in_progress' || task.status === 'auto_reviewing' || task.status === 'queued';
  const canDeliver = !isRunning
    && task.status !== 'done'
    && (Boolean(task.worktreeId) || task.status === 'in_review' || Boolean(task.latestRun));
  const isReviewPrimary = task.status === 'in_review' && canDeliver;

  const hasUnsaved = title.trim() !== task.title
    || description.trim() !== task.description
    || acceptanceCriteria.trim() !== task.acceptanceCriteria
    || priority !== task.priority
    || assigneeBotId !== task.assigneeBotId
    || reviewerBotId !== task.reviewerBotId;

  const candidateDeps = allTasks.filter((other) => other.id !== task.id && other.status !== 'cancelled');
  const showAdvancedSection = !isRunning || candidateDeps.length > 0;
  const advancedSummaryHint = [
    extraNote.trim() ? '已填补充指示' : '',
    task.dependsOnIds.length > 0 ? `已选 ${task.dependsOnIds.length} 项依赖` : '',
  ].filter(Boolean).join(' · ') || '补充指示 / 前置依赖';

  async function handleSaveEdits() {
    if (!title.trim()) return;
    setBusyAction('save');
    try {
      await window.piApi.teamUpdateTask(task.id, {
        title: title.trim(),
        description: description.trim(),
        acceptanceCriteria: acceptanceCriteria.trim(),
        priority,
        assigneeBotId,
        reviewerBotId,
      });
      await onRefresh();
      toast.success('任务已更新');
    } catch (cause) {
      toast.error(cause);
    } finally {
      setBusyAction('');
    }
  }

  async function handleToggleDep(depId: string, checked: boolean) {
    const next = checked
      ? [...task.dependsOnIds, depId]
      : task.dependsOnIds.filter((id) => id !== depId);
    try {
      await window.piApi.teamSetTaskDeps(task.id, next);
      await onRefresh();
    } catch (cause) {
      toast.error(cause);
    }
  }

  async function handleDispatch() {
    if (!assigneeBotId) {
      toast.error('请先指派一名 AI 成员再派发任务');
      return;
    }
    setBusyAction('dispatch');
    try {
      if (hasUnsaved) {
        await window.piApi.teamUpdateTask(task.id, {
          title: title.trim() || task.title,
          description: description.trim(),
          acceptanceCriteria: acceptanceCriteria.trim(),
          priority,
          assigneeBotId,
          reviewerBotId,
        });
      }
      await window.piApi.teamDispatchTask(task.id, {
        botId: assigneeBotId,
        extraNote: extraNote.trim() || undefined,
      });
      setExtraNote('');
      await onRefresh();
      toast.success(`已派发任务 #${task.seqNo}`);
    } catch (cause) {
      toast.error(cause);
    } finally {
      setBusyAction('');
    }
  }

  async function handleStop() {
    setBusyAction('stop');
    try {
      await window.piApi.teamStopTask(task.id);
      await onRefresh();
      toast.info(`已停止任务 #${task.seqNo}`);
    } catch (cause) {
      toast.error(cause);
    } finally {
      setBusyAction('');
    }
  }

  async function handleAutoReview() {
    setBusyAction('review');
    try {
      const result = await window.piApi.teamReviewTask(task.id, { autoFix: true });
      await onRefresh();
      if (!result.ok) {
        toast.info(result.summary);
      } else if (result.autoFixTriggered) {
        toast.info(`${result.reviewerBotName} 要求修改，已发回执行成员修复`);
      } else if (result.verdict === 'approved') {
        toast.success(`${result.reviewerBotName} 自动审查通过：${result.summary.slice(0, 80)}`);
      } else {
        toast.info(`${result.reviewerBotName} 建议修改：${result.summary.slice(0, 80)}`);
      }
    } catch (cause) {
      toast.error(cause);
    } finally {
      setBusyAction('');
    }
  }

  async function openConflictResolver() {
    setBusyAction('inspect_conflict');
    try {
      const report = await window.piApi.teamInspectMergeConflicts(task.id);
      if (report.conflicts.length > 0) {
        setConflictReport(report);
      } else {
        toast.info('当前未检测到冲突，请重试合并');
      }
    } catch (cause) {
      toast.error(cause);
    } finally {
      setBusyAction('');
    }
  }

  async function handleDeliver(
    mode: TeamDeliveryMode,
    options: { conflictStrategy?: 'abort' | 'theirs'; resolvedFiles?: Record<string, string> } = {},
  ) {
    setDeliveryMenuOpen(false);
    setDeliveryMode(mode);
    setMergeConflictMsg('');
    setBusyAction('deliver');
    try {
      const result = await window.piApi.teamDeliverTask(task.id, { mode, ...options });
      setConflictReport(null);
      await onRefresh();
      if (mode === 'pr' && result.prBody) {
        void navigator.clipboard?.writeText(`${result.prTitle}\n\n${result.prBody}`).catch(() => {});
        toast.success(`已推送分支 ${result.branchName}，PR 文案已复制到剪贴板`);
      } else if (result.autoStashed && result.stashPopConflict) {
        toast.info(`已合并 ${result.changedFiles} 个文件；原本地未提交改动恢复时存在冲突，已安全保留在 git stash 中`);
      } else if (result.autoStashed) {
        toast.success(`已完成「${DELIVERY_LABEL[mode]}」（共 ${result.changedFiles} 个文件），并自动恢复了本地未提交改动`);
      } else {
        toast.success(`已完成「${DELIVERY_LABEL[mode]}」（共 ${result.changedFiles} 个文件）`);
      }
    } catch (cause) {
      const msg = errorText(cause);
      if (mode === 'merge' && msg.includes('合并存在冲突')) {
        setMergeConflictMsg(msg);
        try {
          const report = await window.piApi.teamInspectMergeConflicts(task.id);
          if (report.conflicts.length > 0) {
            setConflictReport(report);
          }
        } catch {
          // Keep inline conflict bar as fallback.
        }
      } else {
        toast.error(cause);
      }
    } finally {
      setBusyAction('');
    }
  }

  async function handleDiscardWorktree() {
    const accepted = await confirmation.confirm({
      title: `丢弃任务 #${task.seqNo} 的隔离工作树？`,
      description: '丢弃后将移除该任务工作树中的未合并代码改动与临时分支，无法恢复。',
      confirmLabel: '丢弃工作树',
      tone: 'danger',
      kind: 'discard',
    });
    if (!accepted) return;
    setBusyAction('discard');
    try {
      await window.piApi.teamDiscardTaskWorktree(task.id, { force: false });
      setDiff(null);
      await onRefresh();
      toast.info('已丢弃该任务的隔离工作树');
    } catch (cause) {
      toast.error(cause);
    } finally {
      setBusyAction('');
    }
  }

  async function handleDelete() {
    const accepted = await confirmation.confirm({
      title: `删除任务 #${task.seqNo}「${task.title}」？`,
      description: '删除后将永久移除任务记录、执行日志与相关隔离工作树，无法恢复。',
      confirmLabel: '删除任务',
      tone: 'danger',
    });
    if (!accepted) return;
    setBusyAction('delete');
    try {
      await window.piApi.teamDeleteTask(task.id);
      toast.success(`已删除任务 #${task.seqNo}`);
      onDeleted();
    } catch (cause) {
      toast.error(cause);
    } finally {
      setBusyAction('');
    }
  }

  return (
    <div className="team-drawer-backdrop" role="presentation" onClick={onClose}>
      <aside
        className="team-drawer"
        role="dialog"
        aria-label={`任务 #${task.seqNo} 详情`}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="team-drawer-header">
          <div className="team-drawer-meta">
            <span className="td-seq-badge">#{task.seqNo}</span>
            <span className={`team-status-pill is-${task.status}`}>{STATUS_LABEL[task.status]}</span>
            {task.branchName && (
              <span className="team-branch-pill" title={task.branchName}>
                <GitBranch size={12} aria-hidden="true" />
                {task.branchName}
              </span>
            )}
          </div>
          <div className="team-header-actions">
            {onOpenWorkbench && (
              <button type="button" className="secondary-button td-workbench-btn" onClick={onOpenWorkbench}>
                <Maximize2 size={13} aria-hidden="true" />
                沉浸式审阅台
              </button>
            )}
            <button type="button" className="td-close-btn" aria-label="关闭任务详情" onClick={onClose}>
              <X size={15} />
            </button>
          </div>
        </header>

        <nav className="team-drawer-tabs" role="tablist" aria-label="任务详情分区">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'overview'}
            onClick={() => setTab('overview')}
          >
            <Info size={14} aria-hidden="true" />
            概览与配置
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'diff'}
            onClick={() => setTab('diff')}
          >
            <FileDiff size={14} aria-hidden="true" />
            代码变更
            {task.latestRun && task.latestRun.changedFiles > 0 && (
              <span className="team-tab-count">{task.latestRun.changedFiles}</span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'runs'}
            onClick={() => setTab('runs')}
          >
            <History size={14} aria-hidden="true" />
            执行记录
            {task.latestRun && (
              <span className="team-tab-count">{task.latestRun.runNo}</span>
            )}
          </button>
        </nav>

        <div className="team-drawer-body">
          {task.lastError && (
            <div className="team-error-banner" role="alert">
              <AlertTriangle size={15} aria-hidden="true" />
              <span>{task.lastError}</span>
            </div>
          )}

          {tab === 'overview' && (
            <div className="team-drawer-overview">
              <label className="td-field">
                <span className="td-field-head">
                  <span className="td-field-label">任务标题</span>
                </span>
                <input
                  className="td-title-input"
                  value={title}
                  maxLength={180}
                  placeholder="输入清晰简短的任务标题…"
                  onChange={(e) => setTitle(e.target.value)}
                />
              </label>

              <section className="td-props-card" aria-label="任务属性">
                <div className="td-props-grid">
                  <div className="td-prop-cell">
                    <span className="td-prop-label">负责成员</span>
                    <Select
                      label="负责成员"
                      value={assigneeBotId}
                      options={[
                        { value: '', label: '未指派' },
                        ...bots.map((bot) => ({ value: bot.id, label: bot.name })),
                      ]}
                      onChange={setAssigneeBotId}
                    />
                  </div>
                  <div className="td-prop-cell">
                    <span className="td-prop-label">审阅官（可选）</span>
                    <Select
                      label="审阅官"
                      value={reviewerBotId}
                      options={[
                        { value: '', label: '不指定' },
                        ...bots.map((bot) => ({ value: bot.id, label: bot.name })),
                      ]}
                      onChange={setReviewerBotId}
                    />
                  </div>
                  <div className="td-prop-cell">
                    <span className="td-prop-label">优先级</span>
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
                </div>

                {assignedBot && (
                  <div className="td-assignee-strip">
                    <div className="td-assignee-who">
                      <TeamBotAvatar id={assignedBot.avatarId} />
                      <span className="td-assignee-name">{assignedBot.name}</span>
                    </div>
                    <TeamEngineBadge
                      engineId={assignedBot.engineId}
                      engineModel={
                        assignedBot.engineId && assignedBot.engineId !== 'pi-studio'
                          ? assignedBot.engineModel
                          : assignedBot.model
                      }
                    />
                  </div>
                )}
              </section>

              <label className="td-field">
                <span className="td-field-head">
                  <span className="td-field-label">需求说明</span>
                  <span className="td-field-hint">说明目标模块、改动预期与边界条件</span>
                </span>
                <textarea
                  className="td-textarea"
                  rows={5}
                  value={description}
                  placeholder="描述任务背景、需要修改的文件或行为、以及需要注意的约束…"
                  onChange={(e) => setDescription(e.target.value)}
                />
              </label>

              <label className="td-field">
                <span className="td-field-head">
                  <span className="td-field-label">验收标准</span>
                  <span className="td-field-hint">AI 成员交付前需满足的检查项</span>
                </span>
                <textarea
                  className="td-textarea"
                  rows={3}
                  value={acceptanceCriteria}
                  placeholder="例如：新增单元测试全部通过、构建无告警、明暗主题样式正常…"
                  onChange={(e) => setAcceptanceCriteria(e.target.value)}
                />
              </label>

              {showAdvancedSection && (
                <section className={`td-advanced ${advancedOpen ? 'is-open' : ''}`}>
                  <button
                    type="button"
                    className="td-advanced-toggle"
                    aria-expanded={advancedOpen}
                    onClick={() => setAdvancedOpen((open) => !open)}
                  >
                    <span className="td-advanced-title">
                      {advancedOpen ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                      <SlidersHorizontal size={13} aria-hidden="true" />
                      高级派发选项
                    </span>
                    <span className="td-advanced-hint">{advancedSummaryHint}</span>
                  </button>

                  {advancedOpen && (
                    <div className="td-advanced-body">
                      {!isRunning && (
                        <label className="td-field">
                          <span className="td-field-head">
                            <span className="td-field-label">派发补充指示</span>
                            <span className="td-field-hint">仅本轮生效，随「派发执行」发送</span>
                          </span>
                          <textarea
                            className="td-textarea"
                            rows={2}
                            value={extraNote}
                            placeholder="例如：先排查已有测试再改动，或重点检查边界情况…"
                            onChange={(e) => setExtraNote(e.target.value)}
                          />
                        </label>
                      )}

                      {candidateDeps.length > 0 && (
                        <div className="td-field">
                          <span className="td-field-head">
                            <span className="td-field-label">前置依赖任务</span>
                            <span className="td-field-hint">上游全部完成后自动解锁</span>
                          </span>
                          <div className="team-dep-list">
                            {candidateDeps.map((other) => {
                              const checked = task.dependsOnIds.includes(other.id);
                              return (
                                <label key={other.id} className="team-dep-item">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={(e) => void handleToggleDep(other.id, e.target.checked)}
                                  />
                                  <span className="team-dep-title">#{other.seqNo} {other.title}</span>
                                  <small>{STATUS_LABEL[other.status]}</small>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </section>
              )}

              {task.latestRun?.summary && (
                <section className="team-summary-box">
                  <h3>最近一次交付摘要 · 第 {task.latestRun.runNo} 轮</h3>
                  <pre>{task.latestRun.summary}</pre>
                </section>
              )}
            </div>
          )}

          {tab === 'diff' && (
            <div className="team-drawer-diff">
              <div className="team-diff-toolbar">
                <span>
                  {diff
                    ? diff.changed
                      ? `共 ${diff.changedFiles} 个文件（+${diff.totalAdded} / -${diff.totalRemoved}）`
                      : '当前工作树暂无代码差异'
                    : '工作树差异'}
                </span>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={diffLoading}
                  onClick={() => void loadDiff()}
                >
                  <RefreshCw size={13} aria-hidden="true" />
                  刷新差异
                </button>
              </div>
              {diffLoading && <LoadingState variant="section">正在计算隔离工作树差异…</LoadingState>}
              {diffError && <div className="team-error-banner" role="alert">{diffError}</div>}
              {!diffLoading && !diffError && diffFiles.length > 0 && (
                <div className="team-diff-files">
                  {diffFiles.map((file) => (
                    <DiffView key={file.path} file={file} responsive />
                  ))}
                </div>
              )}
              {!diffLoading && !diffError && diff && !diff.changed && (
                <div className="team-empty-card">
                  <FileDiff size={22} aria-hidden="true" />
                  <strong>暂无文件改动</strong>
                  <p>任务执行并修改隔离工作树中的文件后，将在此实时展示逐行 Diff。</p>
                </div>
              )}
            </div>
          )}

          {tab === 'runs' && (
            <div className="team-drawer-runs">
              {runsLoading && <LoadingState variant="section">正在读取执行记录…</LoadingState>}
              {!runsLoading && runs.length === 0 && (
                <div className="team-empty-card">
                  <Clock3 size={22} aria-hidden="true" />
                  <strong>还没有执行记录</strong>
                  <p>点击底部「派发执行」后，每轮执行耗时、Token 消耗、成本与摘要都会持久化记录在此。</p>
                </div>
              )}
              {!runsLoading && runs.map((run) => {
                const bot = botById.get(run.botId);
                return (
                  <article key={run.id} className={`team-run-card is-${run.status}`}>
                    <header className="team-run-head">
                      <div className="team-run-who">
                        {bot && <TeamBotAvatar id={bot.avatarId} />}
                        <strong>第 {run.runNo} 轮 · {bot?.name || 'AI 成员'}</strong>
                        <TeamEngineBadge engineId={run.engineId || bot?.engineId} />
                      </div>
                      <span className="team-pill">{run.status}</span>
                    </header>
                    <div className="team-run-stats">
                      <span>耗时 {formatDurationMs(run.durationMs)}</span>
                      <span>变更 {run.changedFiles} 文件 (+{run.addedLines} / -{run.removedLines})</span>
                      {run.tokens > 0 && <span>{run.tokens.toLocaleString()} tok</span>}
                      {run.costUsd > 0 && <span>{formatCostUsd(run.costUsd)}</span>}
                    </div>
                    {run.error && <p className="team-run-error">{run.error}</p>}
                    {run.summary && <pre className="team-run-summary">{run.summary}</pre>}
                  </article>
                );
              })}
            </div>
          )}
        </div>

        {mergeConflictMsg && (
          <div className="td-conflict-bar" role="alert">
            <div className="td-conflict-text">
              <AlertTriangle size={14} aria-hidden="true" />
              <span>{mergeConflictMsg}</span>
            </div>
            <div className="td-conflict-actions">
              <button
                type="button"
                className="primary-button"
                disabled={Boolean(busyAction)}
                onClick={() => void openConflictResolver()}
              >
                打开三栏可视化合并器
              </button>
              <button
                type="button"
                className="secondary-button"
                disabled={Boolean(busyAction)}
                onClick={() => {
                  setMergeConflictMsg('');
                  void handleDiscardWorktree();
                }}
              >
                丢弃工作树
              </button>
            </div>
          </div>
        )}

        {conflictReport && (
          <TeamMergeConflictModal
            taskSeqNo={task.seqNo}
            taskTitle={task.title}
            report={conflictReport}
            busy={busyAction === 'deliver'}
            onClose={() => setConflictReport(null)}
            onDiscardWorktree={() => {
              setConflictReport(null);
              setMergeConflictMsg('');
              void handleDiscardWorktree();
            }}
            onApplyResolved={(resolvedFiles) => handleDeliver('merge', { resolvedFiles })}
          />
        )}

        <footer className="td-footer">
          <div className="td-footer-left">
            <button
              type="button"
              className="td-danger-btn"
              aria-label="删除任务"
              disabled={Boolean(busyAction)}
              onClick={() => void handleDelete()}
            >
              <Trash2 size={14} aria-hidden="true" />
              {busyAction === 'delete' ? '删除中…' : '删除任务'}
            </button>
            {task.worktreeId && !isRunning && (
              <button
                type="button"
                className="td-ghost-btn"
                disabled={Boolean(busyAction)}
                onClick={() => void handleDiscardWorktree()}
              >
                丢弃工作树
              </button>
            )}
          </div>

          <div className="td-footer-right">
            {hasUnsaved && (
              <button
                type="button"
                className="secondary-button"
                disabled={busyAction === 'save' || !title.trim()}
                onClick={() => void handleSaveEdits()}
              >
                <Save size={13} aria-hidden="true" />
                {busyAction === 'save' ? '保存中…' : '保存修改'}
              </button>
            )}

            {isRunning ? (
              <button
                type="button"
                className="secondary-button"
                disabled={busyAction === 'stop'}
                onClick={() => void handleStop()}
              >
                <Square size={13} aria-hidden="true" />
                {busyAction === 'stop'
                  ? '正在停止…'
                  : task.status === 'queued'
                    ? '取消排队'
                    : '停止任务'}
              </button>
            ) : (
              <button
                type="button"
                className={isReviewPrimary ? 'secondary-button' : 'primary-button'}
                disabled={Boolean(busyAction) || !assigneeBotId}
                title={!assigneeBotId ? '请先在上方指派一名负责成员' : undefined}
                onClick={() => void handleDispatch()}
              >
                <Play size={13} aria-hidden="true" />
                {busyAction === 'dispatch' ? '正在派发…' : task.latestRun ? '重新派发' : '派发执行'}
              </button>
            )}

            {canDeliver && (
              <button
                type="button"
                className="secondary-button"
                disabled={Boolean(busyAction)}
                title="由主 Agent / 审阅官自动审查当前代码差异，若发现必改缺陷将自动打回修复"
                onClick={() => void handleAutoReview()}
              >
                <ShieldCheck size={13} aria-hidden="true" />
                {busyAction === 'review' ? '审查中…' : 'AI 自动审查'}
              </button>
            )}

            {canDeliver && (
              <div className="team-split-button">
                <button
                  type="button"
                  className={`${isReviewPrimary ? 'primary-button' : 'secondary-button'} team-split-main`}
                  disabled={Boolean(busyAction)}
                  onClick={() => void handleDeliver(deliveryMode)}
                >
                  <Check size={14} aria-hidden="true" />
                  {busyAction === 'deliver' ? '交付中…' : DELIVERY_LABEL[deliveryMode]}
                </button>
                <button
                  type="button"
                  className={`${isReviewPrimary ? 'primary-button' : 'secondary-button'} team-split-caret`}
                  ref={deliveryToggleRef}
                  aria-label="切换交付方式"
                  aria-expanded={deliveryMenuOpen}
                  disabled={Boolean(busyAction)}
                  onClick={() => setDeliveryMenuOpen((open) => !open)}
                >
                  <ChevronDown size={14} />
                </button>
                {deliveryMenuOpen && (
                  <div className="team-split-menu is-up" role="menu">
                    {(['merge', 'apply', 'pr'] as TeamDeliveryMode[]).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        role="menuitemradio"
                        aria-checked={deliveryMode === mode}
                        onClick={() => {
                          setDeliveryMode(mode);
                          setDeliveryMenuOpen(false);
                          deliveryToggleRef.current?.focus();
                        }}
                      >
                        <span>{DELIVERY_LABEL[mode]}</span>
                        {deliveryMode === mode && <Check size={13} />}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </footer>
      </aside>
      {confirmation.dialog}
    </div>
  );
}

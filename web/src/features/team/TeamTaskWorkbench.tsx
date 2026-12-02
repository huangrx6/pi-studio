import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronDown,
  FileDiff,
  GitBranch,
  MessageSquareCode,
  Play,
  RefreshCw,
  Send,
  ShieldCheck,
  Square,
  Terminal,
  Trash2,
  XCircle,
} from 'lucide-react';
import { errorText } from '../../shared/lib/error-text';
import { LoadingState } from '../../shared/ui/LoadingState';
import { useToast } from '../../shared/ui/Toast';
import { FileKindIcon } from '../../shared/files/FileKindIcon';
import { DiffView, type NewDiffAnnotationPayload } from '../conversation/diff-and-trace/DiffView';
import { AnnotationDraftBar } from '../conversation/diff-and-trace/AnnotationDraftBar';
import { SEVERITY_LABEL, formatLineRange } from '../conversation/diff-and-trace/DiffAnnotationThread';
import { TeamBotAvatar } from './TeamBotAvatar';
import type { TurnDiffFile } from '../../types/chat-types';
import type {
  ReviewAnnotation,
  TeamBot,
  TeamDeliveryMode,
  TeamMergeConflictReport,
  TeamTask,
  TeamTaskDiff,
  TeamTaskTranscript,
  WorktreeCommandResult,
  WorktreeSetupStatus,
} from '../../types/team';
import { TeamMergeConflictModal } from './TeamMergeConflictModal';
import {
  DELIVERY_LABEL,
  STATUS_LABEL,
  formatCostUsd,
  formatDurationMs,
  splitUnifiedPatchByFile,
} from './team-display';
import { TeamEngineBadge } from './TeamEngineBadge';

type WorkbenchTab = 'diff' | 'live' | 'terminal';

function renderMessageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((block: Record<string, unknown>) => {
      if (block?.type === 'text' && typeof block.text === 'string') return block.text;
      if (block?.type === 'toolCall' && typeof block.name === 'string') return `[工具调用] ${block.name}`;
      return '';
    })
    .filter(Boolean)
    .join('\n');
}

export function TeamTaskWorkbench({
  task,
  bots,
  defaultDelivery,
  onBack,
  onRefresh,
}: {
  task: TeamTask;
  bots: TeamBot[];
  defaultDelivery: TeamDeliveryMode;
  onBack: () => void;
  onRefresh: () => Promise<void>;
}) {
  const toast = useToast();
  const [tab, setTab] = useState<WorkbenchTab>('diff');
  const [diff, setDiff] = useState<TeamTaskDiff | null>(null);
  const [diffLoading, setDiffLoading] = useState(true);
  const [diffError, setDiffError] = useState('');
  const [selectedFilePath, setSelectedFilePath] = useState<string>('');
  const [onlyAnnotatedFiles, setOnlyAnnotatedFiles] = useState(false);

  const [annotations, setAnnotations] = useState<ReviewAnnotation[]>([]);
  const [submittingBatch, setSubmittingBatch] = useState(false);

  const [setupStatus, setSetupStatus] = useState<WorktreeSetupStatus | null>(null);
  const [verifying, setVerifying] = useState(false);

  const [transcript, setTranscript] = useState<TeamTaskTranscript | null>(null);
  const [transcriptLoading, setTranscriptLoading] = useState(false);
  const [steerText, setSteerText] = useState('');
  const [steering, setSteering] = useState(false);

  const [cmdInput, setCmdInput] = useState('');
  const [cmdRunning, setCmdRunning] = useState(false);
  const [cmdHistory, setCmdHistory] = useState<WorktreeCommandResult[]>([]);

  const [deliveryMode, setDeliveryMode] = useState<TeamDeliveryMode>(defaultDelivery);
  const [deliveryMenuOpen, setDeliveryMenuOpen] = useState(false);
  const [mergeConflictMsg, setMergeConflictMsg] = useState('');
  const [conflictReport, setConflictReport] = useState<TeamMergeConflictReport | null>(null);
  const [busyAction, setBusyAction] = useState('');

  const assignee = useMemo(
    () => bots.find((bot) => bot.id === task.assigneeBotId) || null,
    [bots, task.assigneeBotId],
  );
  const isRunning = task.status === 'in_progress' || task.status === 'auto_reviewing' || task.status === 'queued';

  useEffect(() => {
    setDeliveryMode(defaultDelivery);
  }, [defaultDelivery]);

  const loadDiff = useCallback(async () => {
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
  }, [task.id]);

  const loadAnnotations = useCallback(async () => {
    try {
      const list = await window.piApi.reviewListAnnotations('team_task', task.id);
      setAnnotations(list);
    } catch {
      // Best-effort refresh.
    }
  }, [task.id]);

  const loadSetupStatus = useCallback(async () => {
    try {
      const status = await window.piApi.teamWorktreeSetupStatus(task.workspace);
      setSetupStatus(status);
    } catch {
      setSetupStatus(null);
    }
  }, [task.workspace]);

  const loadTranscript = useCallback(async (silent = false) => {
    if (!silent) setTranscriptLoading(true);
    try {
      const data = await window.piApi.teamTaskTranscript(task.id, { limit: 80 });
      setTranscript(data);
    } catch (cause) {
      if (!silent) toast.error(cause);
    } finally {
      if (!silent) setTranscriptLoading(false);
    }
  }, [task.id, toast]);

  useEffect(() => {
    void loadDiff();
    void loadAnnotations();
    void loadSetupStatus();
  }, [loadDiff, loadAnnotations, loadSetupStatus, task.updatedAt]);

  useEffect(() => {
    if (tab !== 'live') return undefined;
    void loadTranscript(false);
    if (!isRunning) return undefined;
    const timer = setInterval(() => {
      void loadTranscript(true);
    }, 2500);
    return () => clearInterval(timer);
  }, [tab, isRunning, loadTranscript]);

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

  const annotationCountByFile = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of annotations) {
      if (item.status === 'resolved' || item.status === 'outdated') continue;
      counts.set(item.filePath, (counts.get(item.filePath) || 0) + 1);
    }
    return counts;
  }, [annotations]);

  const visibleFileList = useMemo(
    () => (onlyAnnotatedFiles ? diffFiles.filter((f) => (annotationCountByFile.get(f.path) || 0) > 0) : diffFiles),
    [diffFiles, onlyAnnotatedFiles, annotationCountByFile],
  );

  const displayedDiffFiles = useMemo(() => {
    if (!selectedFilePath) return visibleFileList;
    const target = visibleFileList.find((f) => f.path === selectedFilePath);
    return target ? [target] : visibleFileList;
  }, [visibleFileList, selectedFilePath]);

  const draftAnnotations = useMemo(
    () => annotations.filter((item) => item.status === 'draft'),
    [annotations],
  );

  async function handleAddAnnotation(payload: NewDiffAnnotationPayload) {
    try {
      await window.piApi.reviewSaveAnnotation({
        scopeKind: 'team_task',
        scopeId: task.id,
        targetKind: 'diff_line',
        roundNo: (task.latestRun?.runNo || 0) + 1,
        ...payload,
      });
      await loadAnnotations();
    } catch (cause) {
      toast.error(cause);
    }
  }

  async function handleUpdateAnnotation(id: string, patch: { body: string; severity: ReviewAnnotation['severity'] }) {
    try {
      await window.piApi.reviewSaveAnnotation({ id, ...patch });
      await loadAnnotations();
    } catch (cause) {
      toast.error(cause);
    }
  }

  async function handleDeleteAnnotation(id: string) {
    try {
      await window.piApi.reviewDeleteAnnotation(id);
      await loadAnnotations();
    } catch (cause) {
      toast.error(cause);
    }
  }

  async function handleResolveAnnotation(id: string, status: ReviewAnnotation['status']) {
    try {
      await window.piApi.reviewResolveAnnotation(id, status);
      await loadAnnotations();
    } catch (cause) {
      toast.error(cause);
    }
  }

  async function handleSubmitBatch(summaryNote: string) {
    if (!draftAnnotations.length) return;
    setSubmittingBatch(true);
    try {
      const res = await window.piApi.reviewSubmitBatch('team_task', task.id, { summaryNote });
      await Promise.all([loadAnnotations(), onRefresh()]);
      toast.success(`已打包发送 ${res.count} 条批注，Bot 正在原 Worktree 精修`);
    } catch (cause) {
      toast.error(cause);
    } finally {
      setSubmittingBatch(false);
    }
  }

  async function handleTrustSetup() {
    try {
      const status = await window.piApi.teamTrustWorktreeSetup(task.workspace, true);
      setSetupStatus(status);
      toast.success('已信任当前项目的 .pi-studio/worktree-setup.json');
    } catch (cause) {
      toast.error(cause);
    }
  }

  async function handleVerify() {
    setVerifying(true);
    try {
      const res = await window.piApi.teamVerifyTask(task.id);
      await onRefresh();
      if (res.ok) toast.success(`自动验证通过（${formatDurationMs(res.summary.durationMs)}）`);
      else toast.error(`验证失败（退出码 ${res.summary.exitCode}）`);
    } catch (cause) {
      toast.error(cause);
    } finally {
      setVerifying(false);
    }
  }

  async function handleSteer() {
    const text = steerText.trim();
    if (!text || steering) return;
    setSteering(true);
    try {
      const res = await window.piApi.teamSteerTask(task.id, text);
      setSteerText('');
      await Promise.all([onRefresh(), loadTranscript(true)]);
      toast.success(res.mode === 'steered' ? '已向运行中的成员发送实时纠偏指令' : '已派发新一轮精修执行');
    } catch (cause) {
      toast.error(cause);
    } finally {
      setSteering(false);
    }
  }

  async function handleRunCommand(rawCommand?: string) {
    const command = (rawCommand ?? cmdInput).trim();
    if (!command || cmdRunning) return;
    setCmdRunning(true);
    try {
      const res = await window.piApi.teamRunWorktreeCommand(task.id, command);
      setCmdHistory((prev) => [res, ...prev].slice(0, 20));
      if (rawCommand === undefined) setCmdInput('');
      if (command.startsWith('git ') || command.includes('test')) {
        void loadDiff();
      }
    } catch (cause) {
      toast.error(cause);
    } finally {
      setCmdRunning(false);
    }
  }

  async function handleAutoReview() {
    setBusyAction('review');
    try {
      const result = await window.piApi.teamReviewTask(task.id, { autoFix: true });
      await Promise.all([loadAnnotations(), loadDiff(), onRefresh()]);
      if (result.autoFixTriggered) {
        toast.info(`${result.reviewerBotName} 发现 ${result.mustFixCount || result.notesCount} 项问题，已自动打回执行成员修复`);
      } else if (result.verdict === 'approved') {
        toast.success(`${result.reviewerBotName} 自动审查通过：${result.summary.slice(0, 80)}`);
      } else {
        toast.info(`${result.reviewerBotName} 自动审查完成（${result.notesCount} 条意见）`);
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
        toast.success(`已推送分支 ${result.branchName}，PR 文案已复制`);
      } else if (result.autoStashed && result.stashPopConflict) {
        toast.info(`已合并 ${result.changedFiles} 个文件；原本地未提交改动恢复时存在冲突，已安全保留在 git stash 中`);
      } else if (result.autoStashed) {
        toast.success(`已完成「${DELIVERY_LABEL[mode]}」（共 ${result.changedFiles} 个文件），并自动恢复了本地未提交改动`);
      } else {
        toast.success(`已完成「${DELIVERY_LABEL[mode]}」（共 ${result.changedFiles} 个文件）`);
      }
      onBack();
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
          // Keep inline conflict banner as fallback.
        }
      } else {
        toast.error(cause);
      }
    } finally {
      setBusyAction('');
    }
  }

  async function handleStopOrDispatch() {
    setBusyAction('run');
    try {
      if (isRunning) {
        await window.piApi.teamStopTask(task.id);
        toast.info(`已停止任务 #${task.seqNo}`);
      } else {
        await window.piApi.teamDispatchTask(task.id);
        toast.success(`已派发任务 #${task.seqNo}`);
      }
      await onRefresh();
    } catch (cause) {
      toast.error(cause);
    } finally {
      setBusyAction('');
    }
  }

  async function handleDiscard() {
    setBusyAction('discard');
    try {
      await window.piApi.teamDiscardTaskWorktree(task.id, { force: false });
      await onRefresh();
      toast.info('已丢弃该任务工作树');
      onBack();
    } catch (cause) {
      toast.error(cause);
    } finally {
      setBusyAction('');
    }
  }

  return (
    <section className="team-workbench" aria-label={`任务 #${task.seqNo} 沉浸式审阅台`}>
      <header className="team-wb-header">
        <div className="team-wb-title-row">
          <button type="button" className="secondary-button" onClick={onBack}>
            <ArrowLeft size={14} aria-hidden="true" />
            返回看板
          </button>
          <span className="team-task-seq">#{task.seqNo}</span>
          <h1 className="team-wb-title" title={task.title}>{task.title}</h1>
          <span className={`team-status-pill is-${task.status}`}>{STATUS_LABEL[task.status]}</span>
          {task.branchName && (
            <span className="team-branch-pill" title={task.branchName}>
              <GitBranch size={12} aria-hidden="true" />
              {task.branchName}
            </span>
          )}
          {assignee && (
            <>
              <span className="team-wb-bot">
                <TeamBotAvatar id={assignee.avatarId} />
                <span>{assignee.name}</span>
              </span>
              <TeamEngineBadge
                engineId={assignee.engineId}
                engineModel={assignee.engineId && assignee.engineId !== 'pi-studio' ? assignee.engineModel : assignee.model}
              />
            </>
          )}
          <span className="team-wb-cost">{formatCostUsd(task.totalCostUsd)}</span>
        </div>

        <div className="team-wb-actions">
          {task.reviewVerdict === 'approved' && (
            <span className="team-verify-badge is-passed">
              <ShieldCheck size={13} aria-hidden="true" />
              AI 审查通过
            </span>
          )}
          {task.reviewVerdict === 'changes_requested' && (
            <span className="team-verify-badge is-failed">
              <AlertTriangle size={13} aria-hidden="true" />
              AI 建议修改
            </span>
          )}
          {task.verifyStatus === 'passed' && (
            <span className="team-verify-badge is-passed">
              <CheckCircle2 size={13} aria-hidden="true" />
              验证通过
            </span>
          )}
          {task.verifyStatus === 'failed' && (
            <span className="team-verify-badge is-failed">
              <XCircle size={13} aria-hidden="true" />
              验证失败
            </span>
          )}
          {setupStatus?.exists && setupStatus.config.verifyCommand && setupStatus.trusted && (
            <button
              type="button"
              className="secondary-button"
              disabled={verifying || isRunning}
              onClick={() => void handleVerify()}
            >
              <RefreshCw size={13} className={verifying ? 'spin' : ''} aria-hidden="true" />
              {verifying ? '验证中…' : '运行验证'}
            </button>
          )}

          {!isRunning && task.status !== 'done' && (Boolean(diff?.changed) || Boolean(task.worktreeId)) && (
            <button
              type="button"
              className="secondary-button"
              disabled={Boolean(busyAction)}
              title="由主 Agent / 审阅官自动审查当前代码差异，若发现必改缺陷将自动打回修复"
              onClick={() => void handleAutoReview()}
            >
              <ShieldCheck size={13} aria-hidden="true" />
              {busyAction === 'review' ? 'AI 审查中…' : 'AI 自动审查'}
            </button>
          )}

          <button
            type="button"
            className="secondary-button"
            disabled={Boolean(busyAction)}
            onClick={() => void handleStopOrDispatch()}
          >
            {isRunning ? <Square size={13} aria-hidden="true" /> : <Play size={13} aria-hidden="true" />}
            {isRunning ? '停止任务' : '重新派发'}
          </button>

          {!isRunning && task.status !== 'done' && (
            <div className="team-split-button">
              <button
                type="button"
                className="primary-button team-split-main"
                disabled={Boolean(busyAction)}
                onClick={() => void handleDeliver(deliveryMode)}
              >
                <Check size={14} aria-hidden="true" />
                {busyAction === 'deliver' ? '交付中…' : DELIVERY_LABEL[deliveryMode]}
              </button>
              <button
                type="button"
                className="primary-button team-split-caret"
                aria-label="切换交付方式"
                aria-expanded={deliveryMenuOpen}
                disabled={Boolean(busyAction)}
                onClick={() => setDeliveryMenuOpen((open) => !open)}
              >
                <ChevronDown size={14} />
              </button>
              {deliveryMenuOpen && (
                <div className="team-split-menu" role="menu">
                  {(['merge', 'apply', 'pr'] as TeamDeliveryMode[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      role="menuitemradio"
                      aria-checked={deliveryMode === mode}
                      onClick={() => void handleDeliver(mode)}
                    >
                      <span>{DELIVERY_LABEL[mode]}</span>
                      {deliveryMode === mode && <Check size={13} />}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {task.worktreeId && !isRunning && (
            <button
              type="button"
              className="icon-button"
              title="丢弃工作树"
              aria-label="丢弃工作树"
              disabled={Boolean(busyAction)}
              onClick={() => void handleDiscard()}
            >
              <Trash2 size={14} />
            </button>
          )}
        </div>
      </header>

      {setupStatus?.exists && setupStatus.hasCommands && !setupStatus.trusted && (
        <div className="team-trust-banner" role="region" aria-label="Worktree 钩子信任提示">
          <ShieldCheck size={16} aria-hidden="true" />
          <span>
            检测到项目包含 <code>.pi-studio/worktree-setup.json</code> 钩子命令（尚未信任，已跳过自动执行）。
          </span>
          <button type="button" className="secondary-button" onClick={() => void handleTrustSetup()}>
            信任并启用钩子
          </button>
        </div>
      )}

      {mergeConflictMsg && (
        <div className="td-conflict-bar is-banner" role="alert">
          <div className="td-conflict-text">
            <AlertTriangle size={15} aria-hidden="true" />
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
                void handleDiscard();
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
            void handleDiscard();
          }}
          onApplyResolved={(resolvedFiles) => handleDeliver('merge', { resolvedFiles })}
        />
      )}

      {task.lastError && (
        <div className="team-error-banner" role="alert">
          <AlertTriangle size={15} aria-hidden="true" />
          <span>{task.lastError}</span>
        </div>
      )}

      <div className="team-wb-body">
        <aside className="team-wb-sidebar" aria-label="变更文件与待发批注">
          <div className="team-wb-side-section">
            <div className="team-wb-side-head">
              <strong>变更文件 ({diffFiles.length})</strong>
              <button
                type="button"
                className="text-button"
                onClick={() => setOnlyAnnotatedFiles((v) => !v)}
              >
                {onlyAnnotatedFiles ? '显示全部' : '仅看含批注'}
              </button>
            </div>
            <div className="team-wb-file-list">
              <button
                type="button"
                className={'team-wb-file-item' + (!selectedFilePath ? ' is-active' : '')}
                onClick={() => setSelectedFilePath('')}
              >
                <FileDiff size={13} aria-hidden="true" />
                <span>全部变更文件</span>
                {diff && (
                  <small className="team-diff-mini">
                    <ins>+{diff.totalAdded}</ins>
                    <del>-{diff.totalRemoved}</del>
                  </small>
                )}
              </button>
              {visibleFileList.map((file) => {
                const count = annotationCountByFile.get(file.path) || 0;
                return (
                  <button
                    key={file.path}
                    type="button"
                    className={'team-wb-file-item' + (selectedFilePath === file.path ? ' is-active' : '')}
                    title={file.path}
                    onClick={() => {
                      setTab('diff');
                      setSelectedFilePath(file.path);
                    }}
                  >
                    <FileKindIcon path={file.path} />
                    <span className="team-wb-file-name">{file.path}</span>
                    {count > 0 && <span className="team-pill">{count}</span>}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="team-wb-side-section">
            <div className="team-wb-side-head">
              <strong>待发批注草稿 ({draftAnnotations.length})</strong>
            </div>
            {draftAnnotations.length ? (
              <ul className="team-wb-draft-list">
                {draftAnnotations.map((item, index) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setTab('diff');
                        if (item.filePath) setSelectedFilePath(item.filePath);
                      }}
                    >
                      <span className="team-wb-draft-loc">
                        {index + 1}. [{SEVERITY_LABEL[item.severity]}] {item.filePath.split('/').pop()} {formatLineRange(item.startLine, item.endLine)}
                      </span>
                      <small>{item.body}</small>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="team-wb-side-empty">悬停代码行号点击「+」添加行级批注（按住 Shift 可圈选多行）。</p>
            )}
          </div>
        </aside>

        <div className="team-wb-main">
          <nav className="team-drawer-tabs" role="tablist" aria-label="审阅工作台分区">
            <button type="button" role="tab" aria-selected={tab === 'diff'} onClick={() => setTab('diff')}>
              <FileDiff size={14} aria-hidden="true" />
              代码变更 ({diffFiles.length})
            </button>
            <button type="button" role="tab" aria-selected={tab === 'live'} onClick={() => setTab('live')}>
              <Activity size={14} aria-hidden="true" />
              执行实况 &amp; 纠偏
            </button>
            <button type="button" role="tab" aria-selected={tab === 'terminal'} onClick={() => setTab('terminal')}>
              <Terminal size={14} aria-hidden="true" />
              隔离工作树终端
            </button>
          </nav>

          {tab === 'diff' && (
            <div className="team-wb-pane">
              <div className="team-wb-pane-scroll">
                {diffLoading && <LoadingState variant="section">正在加载工作树代码差异…</LoadingState>}
                {diffError && <div className="team-error-banner" role="alert">{diffError}</div>}
                {!diffLoading && !diffError && displayedDiffFiles.length > 0 && (
                  <div className="team-diff-files">
                    {displayedDiffFiles.map((file) => (
                      <DiffView
                        key={file.path}
                        file={file}
                        responsive
                        annotations={annotations}
                        onAddAnnotation={handleAddAnnotation}
                        onUpdateAnnotation={handleUpdateAnnotation}
                        onDeleteAnnotation={handleDeleteAnnotation}
                        onResolveAnnotation={handleResolveAnnotation}
                      />
                    ))}
                  </div>
                )}
                {!diffLoading && !diffError && displayedDiffFiles.length === 0 && (
                  <div className="team-empty-card">
                    <MessageSquareCode size={24} aria-hidden="true" />
                    <strong>暂无代码差异</strong>
                    <p>任务执行修改文件后，可在此逐行审阅、划行批注并一键退回精修。</p>
                  </div>
                )}
              </div>
              <AnnotationDraftBar
                drafts={draftAnnotations}
                submitLabel="打包退回精修"
                busy={submittingBatch}
                onSubmit={handleSubmitBatch}
              />
            </div>
          )}

          {tab === 'live' && (
            <div className="team-wb-pane">
              <div className="team-wb-pane-scroll team-wb-transcript">
                {transcriptLoading && !transcript && <LoadingState variant="section">正在读取执行实况…</LoadingState>}
                {transcript && transcript.messages.length === 0 && (
                  <div className="team-empty-card">
                    <Activity size={24} aria-hidden="true" />
                    <strong>暂无会话实况记录</strong>
                    <p>派发任务执行后，AI 成员的思考、工具调用与交付汇报将实时展示于此。</p>
                  </div>
                )}
                {transcript && transcript.messages.map((msg, idx) => {
                  const text = renderMessageText(msg.content);
                  if (!text) return null;
                  return (
                    <article key={idx} className={`team-live-msg is-${msg.role}`}>
                      <header>
                        <strong>{msg.role === 'user' ? '任务指令 / 纠偏' : msg.role === 'assistant' ? (assignee?.name || 'AI 成员') : msg.role}</strong>
                      </header>
                      <pre>{text}</pre>
                    </article>
                  );
                })}
              </div>
              <div className="team-steer-bar">
                <input
                  type="text"
                  value={steerText}
                  disabled={steering}
                  placeholder={isRunning ? '运行中实时插话纠偏（直接转向，不中断工作树）…' : '向该任务追加一轮精修指令…'}
                  onChange={(e) => setSteerText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void handleSteer();
                    }
                  }}
                />
                <button
                  type="button"
                  className="primary-button"
                  disabled={!steerText.trim() || steering}
                  onClick={() => void handleSteer()}
                >
                  <Send size={13} aria-hidden="true" />
                  {steering ? '发送中…' : isRunning ? '实时纠偏' : '发送精修'}
                </button>
              </div>
            </div>
          )}

          {tab === 'terminal' && (
            <div className="team-wb-pane">
              <div className="team-cmd-presets">
                <button type="button" className="secondary-button" disabled={cmdRunning} onClick={() => void handleRunCommand('git status -sb')}>
                  git status
                </button>
                <button type="button" className="secondary-button" disabled={cmdRunning} onClick={() => void handleRunCommand('git log -n 5 --oneline')}>
                  git log -n 5
                </button>
                {setupStatus?.exists && setupStatus.config.verifyCommand && (
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={cmdRunning}
                    onClick={() => void handleRunCommand(setupStatus.config.verifyCommand)}
                  >
                    运行 verifyCommand
                  </button>
                )}
              </div>
              <div className="team-wb-pane-scroll team-cmd-output-list">
                {cmdHistory.length === 0 && (
                  <div className="team-empty-card">
                    <Terminal size={24} aria-hidden="true" />
                    <strong>隔离 Worktree 命令台</strong>
                    <p>命令将在当前任务的隔离工作树目录执行，并自动注入不冲突的 <code>PI_WORKTREE_PORT</code> 环境变量。</p>
                  </div>
                )}
                {cmdHistory.map((item, idx) => (
                  <article key={idx} className={'team-cmd-card' + (item.ok ? ' is-ok' : ' is-fail')}>
                    <header className="team-cmd-card-head">
                      <code>$ {item.command}</code>
                      <span>
                        {item.cwdLabel} · PORT {item.port} · {formatDurationMs(item.durationMs)} · exit {item.exitCode}
                      </span>
                    </header>
                    {item.stdout && <pre className="team-cmd-stdout">{item.stdout}</pre>}
                    {item.stderr && <pre className="team-cmd-stderr">{item.stderr}</pre>}
                  </article>
                ))}
              </div>
              <div className="team-steer-bar">
                <input
                  type="text"
                  value={cmdInput}
                  disabled={cmdRunning}
                  placeholder="在隔离工作树中执行命令（例如 pnpm test / git diff --stat）…"
                  onChange={(e) => setCmdInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleRunCommand();
                    }
                  }}
                />
                <button
                  type="button"
                  className="primary-button"
                  disabled={!cmdInput.trim() || cmdRunning}
                  onClick={() => void handleRunCommand()}
                >
                  <Play size={13} aria-hidden="true" />
                  {cmdRunning ? '执行中…' : '运行'}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

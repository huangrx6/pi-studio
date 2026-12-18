import { LoadingIndicator } from '../../shared/ui/LoadingState';
import { Brush } from './BoardReading';
import { activitySummary, formatDisambiguatedFilePills } from './board-reading';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowUpRight, Check, CircleAlert, CircleCheck, CircleDashed, FileCode2, FileDiff, GitFork, Play,
  RefreshCw, ShieldAlert, StickyNote, Strikethrough, X,
} from 'lucide-react';
import { summarizeBoardError } from './thread-error';
import type { TeamPlanNode, TeamThreadDetail, TeamThreadDiff, TeamPermissionDecision, TeamThreadEvent, TeamThreadMessage } from '../../types/team';
import { readableComposerReferences } from '../conversation/composer/references';
import { canDrawRound, canReferenceRound, collectBoardSubtreeIds, projectBoard, preparePlanApproval, roundAncestorIds, stepDependencyLabel, type BoardRound } from './board';
import { changeContextSelection, MAX_CUSTOM_CONTEXT_TURNS } from './board-context';
import { BoardContextPicker } from './BoardContextPicker';
import { BoardDock } from './BoardDock';
import { BoardDrawMenu, BoardDrawToggle } from './BoardDrawToggle';
import { BoardGraph, type GraphItem } from './BoardGraph';
import { BoardTurn } from './BoardTurn';
import type { ProgressTodo } from './board-progress';
import type { BoardCardActionEvent } from './board-v2';
import type { TeamComposerSubmitPayload, TeamRichComposerHandle } from './TeamRichComposer';
import { HintButton } from '../../shared/ui/HintButton';
import { Select } from '../../shared/ui/Select';
import { useToast } from '../../shared/ui/Toast';

type Pick = { id: string; elementId?: string; label?: string; revision?: string };
type Target = { roundId: string; answerEventId: string; quote: boolean; focus?: string; revision?: string };
const RUNNING_ROUND_STATUSES = new Set<BoardRound['status']>(['preparing', 'submitted', 'thinking', 'working', 'writing', 'running']);

function selectionRevision(round?: BoardRound) {
  const drawing = round?.drawing;
  const assetId = drawing?.scene?.kind === 'canvas' && drawing.scene.imageSlot?.assetId;
  return assetId ? drawing.revisionId + '/' + assetId : drawing?.revisionId;
}

const INITIAL_VISIBLE_DIFF_FILES = 8;

function TurnChangesCard({
  changed,
  added,
  removed,
  files,
  checkSummary,
  ready,
  onOpenDiff,
}: {
  changed: number;
  added: number;
  removed: number;
  files: NonNullable<TeamThreadDiff['files']>;
  checkSummary?: string;
  ready: boolean;
  onOpenDiff: (path?: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const overflowCount = Math.max(0, files.length - INITIAL_VISIBLE_DIFF_FILES);
  const visibleFiles = expanded ? files : files.slice(0, INITIAL_VISIBLE_DIFF_FILES);
  const labelByPath = useMemo(
    () => new Map(formatDisambiguatedFilePills(files.map(f => f.path)).map(item => [item.path, item.label])),
    [files],
  );

  return (
    <section className="turn-changes" aria-label="本轮变更文件">
      <div className="turn-changes-head">
        <div className="turn-changes-summary">
          <FileDiff size={14} aria-hidden="true" />
          <span>修改的文件</span>
          <span className="turn-changes-count">{changed}</span>
          <span className="turn-changes-stats">
            <span className="turn-changes-add">+{added}</span>
            <span className="turn-changes-del">−{removed}</span>
          </span>
        </div>
        <button type="button" className="turn-changes-action" onClick={() => onOpenDiff()}>
          <span>{ready ? '审阅变更' : '查看变更'}</span>
          <ArrowUpRight size={13} aria-hidden="true" />
        </button>
      </div>
      {visibleFiles.length > 0 && (
        <div className="board-files" data-scroll>
          {visibleFiles.map(file => (
            <HintButton
              hint={file.path}
              placement="above"
              className="board-file-pill"
              key={file.path}
              onClick={() => onOpenDiff(file.path)}
            >
              <FileCode2 size={13} aria-hidden="true" />
              <span>{labelByPath.get(file.path) || file.path.split('/').pop()}</span>
            </HintButton>
          ))}
          {overflowCount > 0 && (
            <button
              type="button"
              className="board-file-pill is-toggle"
              onClick={() => setExpanded(v => !v)}
            >
              <span>{expanded ? '收起' : `展开其余 ${overflowCount} 个`}</span>
            </button>
          )}
        </div>
      )}
      {checkSummary && <p className="board-copy" data-scroll>{checkSummary}</p>}
    </section>
  );
}

type BoardViewProps = {
  detail: TeamThreadDetail;
  diff: TeamThreadDiff | null;
  onOpenDiff: (path?: string) => void;
  onOpenFile?: (path: string) => void;
  onOpenChat: (turnId?: string) => void;
  onInspectRequests?: (event: TeamThreadEvent) => void;
  onDecide: (eventId: string, reply: string) => Promise<void>;
  modelPicker: ReactNode;
  onOpenChildThread: (childId: string) => void;
  busy: boolean;
  liveTodos?: ProgressTodo[];
  onRetry: (target?: { userEventId?: string; answerEventId?: string }) => Promise<void>;
  retryLabel?: string;
  focusRequest?: { id: string; seq: number } | null;
  onStop?: (answerEventId?: string) => Promise<void>;
  onDeleteRound?: (input: {
    roundId?: string;
    answerEventId?: string;
    descendantCount?: number;
    descendantTitles?: string[];
  }) => Promise<string[] | null>;
  onResolvePermission: (id: string, decision: TeamPermissionDecision) => Promise<void>;
  onApprovePlan: (eventId: string, nodesOverride: TeamPlanNode[]) => Promise<void>;
  onSendFeedback: (message: TeamThreadMessage) => Promise<string | null>;
};

export function BoardView({
  detail,
  busy,
  liveTodos,
  diff,
  onOpenFile,
  onOpenDiff,
  onOpenChat,
  onInspectRequests,
  onDecide,
  modelPicker,
  onOpenChildThread,
  onApprovePlan,
  onRetry,
  retryLabel,
  focusRequest,
  onStop,
  onDeleteRound,
  onResolvePermission,
  onSendFeedback,
}: BoardViewProps) {
  const [struckIds, setStruckIds] = useState<Set<string>>(() => new Set());
  const [stickyNotes, setStickyNotes] = useState<Record<string, string>>({});
  const [editingStickyId, setEditingStickyId] = useState<string | null>(null);
  const [stickyDraft, setStickyDraft] = useState('');
  const [followUpDraft, setFollowUpDraft] = useState('');
  const [drawingSettings, setDrawingSettings] = useState<{ x: number; y: number }>();

  const board = useMemo(
    () => projectBoard(detail, { struckIds, stickyNotes }),
    [detail, struckIds, stickyNotes],
  );

  const input = useRef<TeamRichComposerHandle>(null);
  const [selection, setSelection] = useState({ id: '', reply: '' });

  const [choice, setChoice] = useState<Pick>();
  const [focus, setFocus] = useState<{ id: string }>();
  useEffect(() => {
    if (!focusRequest?.id) return;
    setChoice({ id: focusRequest.id });
    setFocus({ id: focusRequest.id });
  }, [focusRequest]);
  const [target, setTarget] = useState<Target>();
  const [customContextIds, setCustomContextIds] = useState<string[] | null>(null);
  const toast = useToast();
  const request = useRef<{ key: string; id: string }>();
  const sending = useRef(false);
  const { gate } = board;
  const rounds: BoardRound[] = board.rounds.length ? board.rounds : [
    { id: 'initial', prompt: board.intent.prompt, source: '', status: 'preparing' },
  ];
  const round = rounds.at(-1)!;
  const selected = rounds.find(r => r.id === choice?.id) || round;
  const origin = target ? rounds.find(r => r.id === target.roundId && r.turnId === target.answerEventId) : round;
  const live = detail.thread.displayState === 'running' && !gate.active;
  const isRoundLive = (r?: BoardRound) => Boolean(live && r && RUNNING_ROUND_STATUSES.has(r.status));
  const runningRounds = useMemo(
    () => (live ? rounds.filter(r => RUNNING_ROUND_STATUSES.has(r.status)) : []),
    [live, rounds],
  );
  const activeRunningRound = isRoundLive(selected) ? selected : runningRounds.at(-1);
  const changed = diff?.changedFiles ?? board.checks.changedFiles;
  const pending = board.decisions.find(d => d.id === gate.eventId);
  const source = () => onOpenChat(round.turnId || round.id);
  const steps = board.steps;
  const taskOwner = rounds.find(r => r.id === board.taskRoundId) ?? round;
  const completedRounds = useMemo(() => rounds.filter(r => canReferenceRound(r)), [rounds]);
  const pathRoundIds = useMemo(() => roundAncestorIds(rounds, origin?.id), [rounds, origin?.id]);
  const effectiveCustomIds = useMemo(() => {
    if (customContextIds === null) return null;
    const valid = new Set(completedRounds.map(r => r.id));
    return customContextIds.filter(id => valid.has(id));
  }, [customContextIds, completedRounds]);
  const includedRoundIds = useMemo(() => {
    if (!completedRounds.length) return undefined;
    const ids = effectiveCustomIds !== null ? effectiveCustomIds : pathRoundIds;
    return new Set(ids);
  }, [completedRounds.length, effectiveCustomIds, pathRoundIds]);
  const showContextHighlight = Boolean(
    includedRoundIds && completedRounds.length > 0 && (effectiveCustomIds !== null || includedRoundIds.size < completedRounds.length),
  );
  const overContextLimit = (effectiveCustomIds?.length ?? 0) > MAX_CUSTOM_CONTEXT_TURNS;
  const blocked = Boolean((target || effectiveCustomIds !== null) && (
    detail.thread.displayState === 'pending'
    || (gate.active && gate.kind !== 'error')
    || (target && (!origin || !canReferenceRound(origin)))
  ));
  const staleFocus = Boolean(target?.focus && target.revision !== selectionRevision(origin));
  const cancel = () => { setTarget(undefined); setCustomContextIds(null); };
  const chooseSource = (r: BoardRound) => {
    if (!r.turnId || !canReferenceRound(r)) return;
    const revision = selectionRevision(r);
    const selectedLabel = choice?.id === r.id && choice.revision === revision ? choice.label : undefined;
    setTarget({
      roundId: r.id,
      answerEventId: r.turnId,
      quote: false,
      focus: selectedLabel?.slice(0, 240),
      revision,
    });
    // Switching branch anchor resets manual selection back to the clean branch path (root -> r).
    setCustomContextIds(null);
    input.current?.focus();
  };
  const toggleContextRound = (roundId: string) => {
    const item = completedRounds.find(r => r.id === roundId);
    if (!item) return;
    const include = !includedRoundIds?.has(roundId);
    if (include && (includedRoundIds?.size ?? 0) >= MAX_CUSTOM_CONTEXT_TURNS) {
      toast.warning(`自选最多 ${MAX_CUSTOM_CONTEXT_TURNS} 轮，请先移除其他问答`);
      return;
    }
    setCustomContextIds(changeContextSelection(completedRounds, pathRoundIds, effectiveCustomIds, [roundId], include));
  };
  const send = async (payload: TeamComposerSubmitPayload) => {
    if (sending.current || blocked || staleFocus || overContextLimit) return false;
    const message: TeamThreadMessage = {
      content: payload.text,
      ...(payload.referencedFiles.length > 0 ? { referencedFiles: payload.referencedFiles } : {}),
      ...(payload.images.length > 0 ? { images: payload.images } : {}),
    };
    if (effectiveCustomIds !== null) {
      const answerIds = effectiveCustomIds
        .map(id => rounds.find(r => r.id === id)?.turnId)
        .filter((id): id is string => Boolean(id));
      message.contextAnswerIds = answerIds;
      if (target && effectiveCustomIds.includes(target.roundId)) {
        message.from = { roundId: target.roundId, answerEventId: target.answerEventId };
      }
      if (target?.focus && effectiveCustomIds.includes(target.roundId)) {
        message.focus = target.focus;
      }
    } else if (target) {
      const { roundId, answerEventId } = target;
      message.from = { roundId, answerEventId };
      if (target.focus) message.focus = target.focus;
    }
    const key = JSON.stringify(message);
    if (request.current?.key !== key) request.current = { key, id: crypto.randomUUID() };
    sending.current = true;
    try {
      const id = await onSendFeedback({ ...message, requestId: request.current.id });
      if (!id) return false;
      request.current = undefined;
      setFocus({ id });
      setChoice(undefined);
      cancel();
      return true;
    } finally { sending.current = false; }
  };

  const approval = preparePlanApproval(board.steps);
  const approvalBlocked = busy || !gate.eventId || !!approval.error || !!editingStickyId;

  const toggleStrike = (id: string) => {
    setStruckIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const commitSticky = (id: string) => {
    const cleaned = stickyDraft.trim();
    setStickyNotes((prev) => {
      const next = { ...prev };
      if (cleaned) next[id] = cleaned;
      else delete next[id];
      return next;
    });
    setEditingStickyId(null);
    setStickyDraft('');
  };

  const buildAnnotationFeedback = () => {
    const lines: string[] = [];
    for (const step of steps) {
      if (step.struckOut) lines.push(`- 跳过步骤「${step.title}」`);
      if (step.stickyNote) lines.push(`- 批注「${step.title}」：${step.stickyNote}`);
    }
    return lines.join('\n');
  };

  const hasAnnotations = steps.some(step => step.struckOut || step.stickyNote);
  const permission = board.gate.kind === 'permission'
    ? detail.events.find(event => event.id === board.gate.eventId && !event.resolved)
    : undefined;
  const permissionContext = [permission?.payload?.toolName, permission?.payload?.command, permission?.payload?.path]
    .filter(value => typeof value === 'string' && value.trim()).join('  ');


  const status = { done: '已完成', pending: '待执行', running: '执行中', failed: '失败', needs_you: '待处理' };
  const statusIcons = { done: CircleCheck, pending: CircleDashed, running: LoadingIndicator, failed: CircleAlert, needs_you: ShieldAlert };
  const previous = pending && board.decisions.filter(d => !!d.reply).at(-1);
  const reply = pending && selection.id === pending.id ? selection.reply : '';
  const error = gate.kind === 'error';
  const taskPanel = <>
    {steps.length > 0 && <div className="turn-plan" data-scroll>
      {steps.map((step, i) => {
        const { title, description } = step;
        const editing = editingStickyId === step.id;
        const dependency = stepDependencyLabel(step, steps);
        const StatusIcon = step.struckOut ? Strikethrough : statusIcons[step.status];
        return <section key={step.id} className="decision-step-row" data-status={step.status} data-struck={step.struckOut}>
          <div className="board-kicker"><span><StatusIcon />{i + 1} · {step.struckOut ? '已划掉' : status[step.status]}</span>
            {dependency && <small>{dependency}</small>}
          <div className="board-tools">
            <button title="划掉或恢复步骤" aria-pressed={!!step.struckOut} disabled={busy} onClick={() => toggleStrike(step.id)}><Strikethrough /></button>
            <button title="添加或修改便签" disabled={busy} onClick={() => { setEditingStickyId(step.id); setStickyDraft(step.stickyNote || ''); }}><StickyNote /></button>
          </div>
        </div>
        <button className="board-headline" onClick={() => step.childThreadId ? onOpenChildThread(step.childThreadId) : onOpenChat(taskOwner.turnId || taskOwner.id)}>
          {step.struckOut ? <s>{title}</s> : title}
        </button>
        {description && <p className="board-copy" data-scroll>{description}</p>}
        {step.diffAdd !== undefined && <small>+{step.diffAdd} −{step.diffDel}</small>}
        {editing ? <div className="board-tools">
          <input autoFocus aria-label="步骤便签" className="decision-sticky-input" placeholder="补充说明" value={stickyDraft}
            onChange={e => setStickyDraft(e.target.value)} onKeyDown={e => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Enter') commitSticky(step.id);
              if (e.key === 'Escape') setEditingStickyId(null);
            }} />
          <button aria-label="保存便签" onClick={() => commitSticky(step.id)}><Check /></button>
          <button aria-label="取消编辑" onClick={() => setEditingStickyId(null)}><X /></button>
        </div> : step.stickyNote && <p className="decision-sticky-note" data-scroll>{step.stickyNote}</p>}
        </section>;
      })}
    </div>}
    {hasAnnotations && gate.kind !== 'plan' && <button className="spatial-secondary-btn" disabled={busy || !!editingStickyId}
      onClick={() => void onSendFeedback({ content: '请根据我的画板批注调整执行：\n' + buildAnnotationFeedback() })}>发送批注</button>}
  </>;
  const decisionPanel = <>
    {previous && <section className="board-decision turn-previous">
      <div className="board-kicker"><Check />已回复</div>
      <span className="board-copy" data-scroll>{previous.question}</span>
      <p className="board-copy" data-scroll>{previous.reply}</p>
    </section>}
    {pending ? <section className="board-decision decision-gate-card" data-kind="escalation">
      <strong>{pending.question}</strong>
      <div className="turn-options">{pending.options.map(option => <div key={option} className="board-option">
        <button aria-pressed={option === reply} onClick={() => setSelection({ id: pending.id, reply: option })}>
          <GitFork />{option}</button>
      </div>)}</div>
          <input aria-label="你的决定" placeholder="点选方案或输入你的决定" value={reply}
            onChange={e => setSelection({ id: pending.id, reply: e.target.value })} />
          <button className="spatial-primary-btn" disabled={busy || !reply.trim()} onClick={() => void onDecide(pending.id, reply.trim())}>确认并继续</button>
    </section> : gate.active && <section className="decision-gate-card" data-kind={gate.kind}>
          <div className="decision-gate-copy">
            <div className="board-kicker"><ShieldAlert size={16} />{gate.title}</div>
            <p className="board-copy" data-scroll>{error ? summarizeBoardError(gate.detail) : gate.detail}</p>
            {permissionContext && <code data-scroll>{permissionContext}</code>}
            {permission?.payload?.canAllowOnce === false && <p>此引擎不支持单次授权，请在引擎中确认。</p>}
            {gate.kind === 'plan' && approval.error && <p className="spatial-error" role="alert">{approval.error}</p>}
          </div>
          <div className="board-tools">
            <button className="spatial-secondary-btn" onClick={gate.kind === 'plan' ? () => onOpenChat(taskOwner.turnId || taskOwner.id) : source}>查看详情<ArrowUpRight size={14} /></button>
            {gate.kind === 'plan' && <button className="spatial-primary-btn" disabled={approvalBlocked}
              onClick={() => void onApprovePlan(gate.eventId!, approval.nodes)}><Play size={14} />批准执行 {approval.nodes.length} 步</button>}
            {error && <button className="spatial-primary-btn" disabled={busy} onClick={() => void onRetry()}><RefreshCw size={14} />{retryLabel || '重试'}</button>}
            {permission && <>
              <button className="spatial-secondary-btn" disabled={busy} onClick={() => void onResolvePermission(permission.id, 'deny')}>拒绝</button>
              {permission.payload?.canAllowOnce !== false && permissionContext && <button className="spatial-primary-btn" disabled={busy}
                onClick={() => void onResolvePermission(permission.id, 'allow_once')}>仅本次允许</button>}
            </>}
          </div>
    </section>}
  </>;

  const handleCardAction = (r: BoardRound, ev: BoardCardActionEvent) => {
    const answerEventId = r.turnId;
    const revisionId = r.drawing?.revisionId;
    const persistState = (patch: Record<string, unknown>) => {
      if (!answerEventId || !window.piApi?.teamBoardUpdateCardState) return;
      void window.piApi.teamBoardUpdateCardState(detail.thread.id, {
        answerEventId,
        revisionId,
        patch,
      }).catch(() => {});
    };

    if (ev.action === 'check') {
      persistState({ checks: { [ev.checkId]: ev.checked } });
      return;
    }

    if (ev.action === 'quote') {
      if (!answerEventId || r.continuation === 'blocked') return;
      const rev = selectionRevision(r);
      setChoice({ id: r.id, elementId: ev.actionId || ev.label, label: ev.label, revision: rev });
      setTarget({ roundId: r.id, answerEventId, quote: false, focus: ev.label.slice(0, 240), revision: rev });
      setCustomContextIds(null);
      input.current?.focus();
      return;
    }

    if (ev.action === 'branch') {
      if (!answerEventId || r.continuation === 'blocked') return;
      const rev = selectionRevision(r);
      setChoice({ id: r.id, elementId: ev.actionId || ev.label, label: ev.label, revision: rev });
      setTarget({ roundId: r.id, answerEventId, quote: false, focus: ev.label.slice(0, 240), revision: rev });
      setCustomContextIds(null);
      const prompt = ev.prompt || `请围绕「${ev.label}」进一步展开说明`;
      setFollowUpDraft(draft => !draft.trim() ? prompt : draft.endsWith(prompt) ? draft : draft + '\n' + prompt);
      input.current?.focus();
      return;
    }

    if (ev.action === 'choose') {
      persistState({
        chosen: {
          ...(ev.actionId ? { actionId: ev.actionId } : {}),
          value: ev.value,
          label: ev.label,
          at: Date.now(),
        },
      });
      if (pending && r.id === round.id) {
        setSelection({ id: pending.id, reply: ev.value });
        toast.info(`已选中「${ev.label}」，请确认并继续`);
        return;
      }
      if (answerEventId && r.continuation !== 'blocked') {
        const rev = selectionRevision(r);
        setTarget({ roundId: r.id, answerEventId, quote: false, focus: ev.label.slice(0, 240), revision: rev });
        setCustomContextIds(null);
        setFollowUpDraft(`采用「${ev.value}」，请继续细化并推进`);
        input.current?.focus();
        toast.info(`已选「${ev.label}」，按 Enter 即可沿此方案继续`);
      }
      return;
    }

    if (ev.action === 'approve' || ev.action === 'reject') {
      const approvingPlan = ev.action === 'approve' && gate.active && gate.kind === 'plan' && r === taskOwner;
      if (approvingPlan && approvalBlocked) return;
      persistState({
        decision: {
          status: ev.action === 'approve' ? 'approved' : 'rejected',
          at: Date.now(),
        },
      });
      if (approvingPlan && gate.eventId) {
        void onApprovePlan(gate.eventId, approval.nodes);
        return;
      }
      if (gate.active && permission && r.id === round.id) {
        void onResolvePermission(permission.id, ev.action === 'approve' ? 'allow_once' : 'deny');
        return;
      }
      if (answerEventId && r.continuation !== 'blocked') {
        const rev = selectionRevision(r);
        setTarget({ roundId: r.id, answerEventId, quote: false, revision: rev });
        setCustomContextIds(null);
        setFollowUpDraft(ev.action === 'approve' ? '确认通过该方案，请直接开始执行。' : '暂不采用该方案，请按以下意见调整：');
        input.current?.focus();
        toast.info(ev.action === 'approve' ? '已标记为批准，按 Enter 发送推进' : '已标记为驳回，请补充修改意见');
      }
    }
  };

  // Planning returns a DAG, often with no drawable prose. Project live children
  // in plan order, without another model call or a second source of task state.
  const plan = detail.events.find(e => e.id === taskOwner.planEventId)?.payload;
  const ids = Array.isArray(plan?.createdThreadIds) ? plan.createdThreadIds : [];
  const assignments: TeamPlanNode[] = Array.isArray(plan?.nodes) ? plan.nodes : [];
  const integration = detail.children.find(t => t.id === ids.at(-1));
  const merged = integration?.internalSubstate === 'merged';
  const progress = merged ? '已合入本地分支' : detail.thread.displayState === 'needs_you' ? '等待处理'
    : integration?.verifyStatus === 'passed' ? '独立审查中'
    : integration?.verifyStatus === 'running' ? '运行验收测试'
    : integration?.displayState === 'running' ? '集成分支' : '执行计划';
  const planPreview = plan?.automation && ids.length ? (
    <div className="turn-delivery" data-merged={merged}>
      <div className="turn-delivery-summary">
        <strong>{progress}</strong>
        <span>{steps.filter(s => s.status === 'done').length} / {ids.length} 项任务</span>
      </div>
      {ids.map((id, i) => {
        const step = steps.find(s => s.id === id);
        if (!step) return null;
        const Icon = statusIcons[step.status];
        const activity = detail.children.find(c => c.id === id)?.readingActivity;
        return <div className="turn-delivery-step" key={id} data-state={step.status}>
          <Icon size={18} /><b>{assignments[i]?.assigneeName || step.key}</b>
          <span>{step.title}</span>
          {activity && step.status === 'running' ? <small className="reading-child">
            {activity.chars ? `已输出 ${activity.chars} 字` : activitySummary(activity.name)}
            {activity.tools > 0 && ` · ${activity.tools} 次工具`}
            <Brush revision={`${id}/${activity.tools}/${activity.chars}`} />
          </small> : <small>{status[step.status]}</small>}
        </div>;
      })}
      <div className="turn-delivery-result">
        {detail.thread.lastError || (merged
          ? [integration.verifyStatus === 'passed' && '验收通过', integration.reviewVerdict === 'approved' && '独立审查通过'].filter(Boolean).join('  ·  ')
          : '验收测试与独立审查均通过后，合入当前本地分支')}
      </div>
    </div>
  ) : undefined;

  const items: GraphItem[] = rounds.map(r => {
    const current = r.id === round.id;
    const title = readableComposerReferences(r.prompt || board.intent.prompt || board.intent.title);
    const revision = selectionRevision(r);
    const ownsTasks = r === taskOwner && steps.length > 0;
    const historicalPlan = !ownsTasks && r.planEventId && detail.events.find(e => e.id === r.planEventId);
    const historicalSteps = historicalPlan && Array.isArray(historicalPlan.payload.nodes)
      ? historicalPlan.payload.nodes as TeamPlanNode[] : [];
    const roundLive = isRoundLive(r);
    const turnEvent = r.turnId
      ? detail.events.find(e => e.id === r.turnId)
      : undefined;
    const isRoundAbnormal = r.status === 'failed' || r.status === 'interrupted' || r.status === 'stopped';
    const roundAttentionLabel = !roundLive && gate.active && gate.kind !== 'error' && (gate.kind === 'plan' ? r === taskOwner : current)
      ? (gate.kind === 'permission' ? '待授权' : gate.kind === 'plan' ? '计划待审' : '待回复')
      : undefined;
    const roundRetryTarget = r.id !== 'initial' && r.id !== r.attempts?.[0]?.id
      ? { userEventId: r.id, answerEventId: r.turnId }
      : { answerEventId: r.turnId };
    return { id: r.id, parents: r.parentId ? [r.parentId] : [], title,
      body: <BoardTurn key={r.id} threadId={detail.thread.id} cwd={detail.thread.workspace} round={r} live={roundLive}
        liveTodos={roundLive ? liveTodos : undefined}
        changes={current && diff?.threadId === detail.thread.id && diff.files.length ? { files: diff.files, open: onOpenDiff } : undefined}
        turnEvent={turnEvent}
        title={title} onOpenFile={onOpenFile} onSource={() => onOpenChat(r.turnId || r.id)}
        onInspectRequests={turnEvent && onInspectRequests ? () => onInspectRequests(turnEvent) : undefined}
        onSettings={setDrawingSettings}
        onStop={roundLive && onStop ? () => onStop(r.turnId) : undefined}
        onRetry={!roundLive && (isRoundAbnormal || (current && error)) ? () => void onRetry(roundRetryTarget) : undefined}
        retryLabel={retryLabel}
        attentionLabel={roundAttentionLabel}
        onDelete={(() => {
          if (!onDeleteRound || r.id === 'initial') return undefined;
          const subtreeIds = collectBoardSubtreeIds(rounds, r.id);
          const subtreeLive = subtreeIds.some(id => isRoundLive(rounds.find(item => item.id === id)));
          if (subtreeLive) return undefined;
          const descendantIds = subtreeIds.slice(1);
          const descendantTitles = descendantIds
            .map(id => readableComposerReferences(rounds.find(item => item.id === id)?.prompt || ''))
            .filter(Boolean);
          return async () => {
            const deleted = await onDeleteRound({
              roundId: r.id,
              answerEventId: r.turnId,
              descendantCount: descendantIds.length,
              descendantTitles,
            });
            if (!deleted || deleted.length === 0) return;
            const deletedSet = new Set(deleted);
            if (target && deletedSet.has(target.roundId)) setTarget(undefined);
            if (choice && deletedSet.has(choice.id)) setChoice(undefined);
            setCustomContextIds(prev => (prev ? prev.filter(id => !deletedSet.has(id)) : prev));
          };
        })()}
        needsAttention={gate.active && (gate.kind === 'plan' ? r === taskOwner : current)}
        review={roundAttentionLabel ? { gate, steps: gate.kind === 'plan' ? steps : [] } : undefined}
        planPreview={ownsTasks ? planPreview : undefined}
        blueprint={ownsTasks || historicalSteps.length > 0}
        selectedId={choice?.id === r.id && choice.revision === revision ? choice.elementId : undefined}
        inContext={includedRoundIds?.has(r.id)}
        onToggleContext={canReferenceRound(r) ? () => toggleContextRound(r.id) : undefined}
        onSelect={(id, label) => {
          const deselect = !id || (choice?.id === r.id && choice.elementId === id && choice.revision === revision);
          if (deselect) {
            setChoice({ id: r.id });
            return;
          }
          // Left-clicking only selects the element visually; never hijack the composer or focus input.
          setChoice({ id: r.id, elementId: id, label, revision });
        }}
        onQuoteElement={(id, label) => {
          if (!r.turnId || !canReferenceRound(r) || !label.trim()) return;
          setChoice({ id: r.id, elementId: id, label, revision });
          setTarget({
            roundId: r.id,
            answerEventId: r.turnId,
            quote: false,
            focus: label.slice(0, 240),
            revision,
          });
          setCustomContextIds(null);
          input.current?.focus();
        }}
        onCardAction={ev => handleCardAction(r, ev)}
        onContinue={() => chooseSource(r)}
        footer={close => current && changed > 0 ? (
          <TurnChangesCard
            changed={changed}
            added={diff?.totalAdded ?? board.checks.addedLines}
            removed={diff?.totalRemoved ?? board.checks.removedLines}
            files={diff?.files || []}
            checkSummary={board.checks.status !== 'none' ? board.checks.summary : undefined}
            ready={detail.thread.displayState === 'ready'}
            onOpenDiff={path => { close(); onOpenDiff(path); }}
          />
        ) : !current && r.diff ? <p className="turn-history"><FileDiff size={13} />{r.diff} · 历史记录</p> : undefined}>
        {ownsTasks && taskPanel}
        {historicalSteps.length > 0 && <ol className="turn-history-plan" data-scroll>{historicalSteps.map(s =>
          <li key={s.key}>{s.title}</li>)}</ol>}
        {(gate.kind === 'plan' ? r === taskOwner : current) && decisionPanel}
      </BoardTurn> };
  });

  return <div className="board-canvas" onKeyDown={e => {
    if ((e.target as Element).closest('.board-context-drawer')) return;
    if (e.key === 'Escape' && !e.nativeEvent.isComposing && !e.defaultPrevented && !editingStickyId && !document.querySelector('dialog[open]')) {
      setChoice(undefined);
      cancel();
    }
  }}>
    <BoardGraph items={items} label="对话脉络" live={live}
      turns={{
        current: round.id,
        selected: choice?.id || '',
        focus,
        includedIds: showContextHighlight ? includedRoundIds : undefined,
        onSelect: id => setChoice({ id }),
        onClearSelection: () => setChoice(undefined),
        onClearElement: () => setChoice(prev => (prev?.elementId ? { id: prev.id } : prev)),
        onToggleContext: toggleContextRound,
        controls: <BoardDrawToggle iconOnly />,
      }}
      navigation={rounds.length === 1 ? <span className="turn-count">1 轮</span> :
        <Select label="定位画板" title="按问题定位画板" value="" placeholder={rounds.length + ' 轮'}
          onChange={id => { setChoice({ id }); setFocus({ id }); }}
          options={items.map(({ id, title }, index) => ({
            value: id, label: (index + 1) + ' · ' + title, title,
            description: id === round.id ? '当前轮' : undefined,
          }))} />} />
    {drawingSettings && <BoardDrawMenu position={drawingSettings} onClose={() => setDrawingSettings(undefined)} />}
    <BoardDock
      scope={`board:${detail.thread.id}`}
      cwd={detail.thread.workspace}
      input={input}
      draft={followUpDraft}
      onDraft={setFollowUpDraft}
      busy={busy}
      ready={!blocked && !staleFocus && !overContextLimit} onSend={send}
      running={Boolean(activeRunningRound)}
      runningCount={runningRounds.length}
      runningLabel={activeRunningRound ? readableComposerReferences(activeRunningRound.prompt || board.intent.title) : board.intent.title}
      onStop={activeRunningRound && onStop ? () => onStop(activeRunningRound.turnId) : undefined}
      rightTools={modelPicker}
      context={<div className="turn-origin">
        {effectiveCustomIds?.length === 0 ? (
          <span className="turn-origin-zero">纯净新提问（不包含任何历史问答）</span>
        ) : (
          <button type="button" disabled={!origin} onClick={() => origin && setFocus({ id: origin.id })}
            title={readableComposerReferences(origin?.prompt || board.intent.title)}><GitFork />{target ? '从此继续' : isRoundLive(origin) ? '插话当前分支' : '接着问'}
            <span>{origin ? readableComposerReferences(origin.prompt || board.intent.title).replace(/\s+/g, ' ').trim() : '来源已失效'}</span></button>
        )}
        <BoardContextPicker
          rounds={rounds}
          completedRounds={completedRounds}
          pathRoundIds={pathRoundIds}
          customIds={effectiveCustomIds}
          disabled={busy || detail.thread.displayState === 'pending'}
          onChange={setCustomContextIds}
          onLocate={id => { setChoice({ id }); setFocus({ id }); }}
        />
        {target?.focus && <button type="button" title="移除图元" onClick={() => setTarget({ ...target, focus: undefined })}>
          <span>{staleFocus ? '图解已更新，请移除旧选择' : target.focus}</span><X /></button>}
        {overContextLimit && <span role="alert">自选最多 {MAX_CUSTOM_CONTEXT_TURNS} 轮，请调整上下文</span>}
        {blocked && <span>请等待队列或确认结束</span>}
        {(target || effectiveCustomIds !== null) && <button aria-label="重置上下文与分支" title="恢复默认跟随最新轮" type="button" onClick={cancel}><X /></button>}
      </div>}>
      <BoardDrawToggle disabled={busy} />
    </BoardDock>
  </div>;
}

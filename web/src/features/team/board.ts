import { publicAttempt } from './board-reading.ts';
import type { BoardAsset, BoardDrawing, BoardFileRef, TeamPlanNode, TeamThreadDetail, TeamThreadDisplayState } from '../../types/team';

const drawingIssues: Record<NonNullable<BoardDrawing['issue']>, string> = {
  incomplete: '图解输出中断',
  limit: '图解内容过多',
  references: '连线无法匹配节点',
  values: '图表数据不完整',
  canvas: '图元格式或位置有误',
  widget: '演示内容无法渲染',
  html: '智能卡片内容未通过安全校验',
  policy: '图解未通过安全检查',
  mode: '返回的图解类型不匹配',
  format: '图解格式有误',
};

export function drawingNotice(drawing?: BoardDrawing) {
  if (drawing?.reason === 'timeout') return '绘图超时';
  if (drawing?.reason === 'no_model') return '绘图模型不可用';
  if (drawing?.issue) return drawingIssues[drawing.issue];
  if (drawing?.reason === 'model_error') return '绘图模型未完成请求';
  if (drawing?.reason === 'invalid_scene') return drawingIssues.format;
  return '';
}

export type BoardStepItem = {
  id: string;
  key: string;
  title: string;
  description?: string;
  status: 'pending' | 'running' | 'done' | 'needs_you' | 'failed';
  childThreadId?: string;
  parents?: string[];
  planNode?: TeamPlanNode;
  diffAdd?: number;
  diffDel?: number;
  struckOut?: boolean;
  stickyNote?: string;
};

export function stepDependencyLabel(step: BoardStepItem, steps: BoardStepItem[]) {
  const keys = step.planNode?.dependsOnKeys ?? (step.parents || [])
    .map(id => steps.find(parent => parent.id === id)?.key).filter(Boolean);
  if (!keys.length) return '';
  const labels = keys.map(key => {
    const index = steps.findIndex(item => item.key === key);
    return index < 0 ? key : index + 1;
  });
  return '依赖步骤 ' + labels.join('、');
}

export function raceBranch(id: string, winnerId: string | undefined) {
  if (!winnerId) return 'default';
  return id === winnerId ? 'adopted' : 'rejected';
}

export type BoardModel = {
  intent: {
    title: string;
    prompt: string;
  };
  rounds: BoardRound[];
  decisions: { id: string; question: string; options: string[]; reply: string }[];
  steps: BoardStepItem[];
  taskRoundId?: string;
  checks: {
    status: 'none' | 'running' | 'passed' | 'failed';
    addedLines: number;
    removedLines: number;
    changedFiles: number;
    summary: string;
  };
  gate: {
    active: boolean;
    kind: 'plan' | 'permission' | 'escalation' | 'error' | 'none';
    title: string;
    detail: string;
    eventId?: string;
  };
};

export type BoardRound = {
  attempts?: TeamThreadDetail['events'];
  evidence?: TeamThreadDetail['events'];
  id: string;
  prompt: string;
  turnId?: string;
  parentId?: string;
  continuation?: 'exact' | 'branch' | 'quoteOnly' | 'blocked';
  drawing?: BoardDrawing;
  planEventId?: string;
  quoted?: boolean;
  focus?: string;
  contextMode?: 'path' | 'branch' | 'custom' | 'none';
  contextCount?: number;
  status: 'preparing' | 'submitted' | 'thinking' | 'working' | 'writing' | 'running'
    | 'answered' | 'failed' | 'stopped' | 'interrupted' | 'cancelled' | 'empty';
  source: string;
  diff?: string;
  referencedFiles?: BoardFileRef[];
  attachedFiles?: BoardFileRef[];
  userImages?: BoardAsset[];
};

function readBoardImageAssets(raw: unknown, ownerEventId: string): BoardAsset[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: BoardAsset[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const assetId = typeof rec.assetId === 'string' ? rec.assetId.trim() : '';
    if (!assetId) continue;
    const alt = typeof rec.alt === 'string' && rec.alt.trim() ? rec.alt.trim() : '图片';
    out.push({ assetId, alt, removable: false, ownerEventId: typeof rec.ownerEventId === 'string' ? rec.ownerEventId : ownerEventId });
  }
  return out.length > 0 ? out : undefined;
}

function readBoardFileRefs(raw: unknown): BoardFileRef[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: BoardFileRef[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const path = typeof rec.path === 'string' ? rec.path.trim() : '';
    if (!path || seen.has(path)) continue;
    seen.add(path);
    const kind = rec.kind === 'attachment' ? 'attachment' : 'workspace';
    const name = typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : (path.split('/').pop() || path);
    out.push({
      path,
      name,
      kind,
      ...(rec.isDirectory === true ? { isDirectory: true } : {}),
      ...(kind === 'attachment' && typeof rec.marker === 'string' ? { marker: rec.marker } : {}),
    });
  }
  return out.length ? out : undefined;
}

export function canDrawRound(round: BoardRound) {
  return round.status === 'answered' && Boolean(round.turnId && round.source.trim());
}

/** Any round that has started an agent turn (including stopped/interrupted/failed/running) can be cited in context. */
export function canReferenceRound(round: BoardRound) {
  return Boolean(round.turnId);
}

/** Walk `parentId` pointers from `targetRoundId` to the root, returning referenceable round IDs in root -> target order. */
export function roundAncestorIds(rounds: readonly BoardRound[], targetRoundId?: string): string[] {
  if (!targetRoundId) return [];
  const byId = new Map(rounds.map(r => [r.id, r]));
  const chain: string[] = [];
  const visited = new Set<string>();
  let cursor: string | undefined = targetRoundId;
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    const round = byId.get(cursor);
    if (!round) break;
    if (canReferenceRound(round)) chain.push(round.id);
    cursor = round.parentId;
  }
  return chain.reverse();
}

export type BranchLineage = {
  targetRound: BoardRound;
  lineageRounds: BoardRound[];
  totalRounds: number;
  eventIds: Set<string>;
};

/**
 * Resolve the exact root -> target branch lineage for a clicked board round/event
 * so opening Chat from a branch card shows only that branch's turns (excluding siblings).
 */
export function branchLineageForEvent(
  events: TeamThreadDetail['events'],
  targetEventId?: string,
): BranchLineage | null {
  if (!targetEventId) return null;
  const rounds = projectRounds(events);
  const targetRound = rounds.find(r => r.turnId === targetEventId || r.id === targetEventId);
  if (!targetRound) return null;
  const byId = new Map(rounds.map(r => [r.id, r]));
  const lineageRounds: BoardRound[] = [];
  const visited = new Set<string>();
  let cursor: string | undefined = targetRound.id;
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    const round = byId.get(cursor);
    if (!round) break;
    lineageRounds.push(round);
    cursor = round.parentId;
  }
  lineageRounds.reverse();

  const eventIds = new Set<string>();
  const answerIds = new Set<string>();
  const planIds = new Set<string>();
  for (const round of lineageRounds) {
    eventIds.add(round.id);
    for (const attempt of round.attempts || []) {
      eventIds.add(attempt.id);
      answerIds.add(attempt.id);
    }
    if (round.turnId) {
      eventIds.add(round.turnId);
      answerIds.add(round.turnId);
    }
    if (round.planEventId) {
      eventIds.add(round.planEventId);
      planIds.add(round.planEventId);
    }
  }

  const turnNos = new Set<number>();
  for (const ev of events) {
    const p = ev.payload || {};
    if (ev.kind === 'agent_turn' && answerIds.has(ev.id)) {
      turnNos.add(ev.turnNo);
      if (typeof p.userEventId === 'string') eventIds.add(p.userEventId);
      if (Array.isArray(p.userEventIds)) {
        for (const uid of p.userEventIds) if (typeof uid === 'string') eventIds.add(uid);
      }
    } else if (ev.kind === 'user_message') {
      if (eventIds.has(ev.id)) turnNos.add(ev.turnNo);
      if (typeof p.steeredIntoAnswerEventId === 'string' && answerIds.has(p.steeredIntoAnswerEventId)) {
        eventIds.add(ev.id);
        turnNos.add(ev.turnNo);
      }
    }
  }

  for (const ev of events) {
    if (ev.kind === 'user_message' || ev.kind === 'agent_turn') continue;
    const p = ev.payload || {};
    const linkedAnswer = typeof p.answerEventId === 'string' ? p.answerEventId : '';
    if (
      planIds.has(ev.id)
      || (linkedAnswer && answerIds.has(linkedAnswer))
      || (!ev.resolved && ['plan_proposal', 'escalation', 'permission_request'].includes(ev.kind))
      || (!linkedAnswer && turnNos.has(ev.turnNo))
    ) {
      eventIds.add(ev.id);
    }
  }

  return { targetRound, lineageRounds, totalRounds: rounds.length, eventIds };
}

// New events carry explicit provenance. Adjacency is only a visual hint for old
// transcripts. It never grants the right to fork a Durable conversation.
export function projectRounds(events: TeamThreadDetail['events']) {
  const rounds: BoardRound[] = [];
  const byQuestion = new Map<string, BoardRound>();
  const byAnswer = new Map<string, BoardRound>();
  const grouped = new Map<string, string>();
  const inputs = new Map<string, string[]>();
  for (const ev of events) {
    const p = ev.payload;
    if (ev.kind !== 'agent_turn' || typeof p?.userEventId !== 'string' || !Array.isArray(p.userEventIds)) continue;
    for (const id of p.userEventIds) if (typeof id === 'string') grouped.set(id, p.userEventId);
  }
  let previous: BoardRound | undefined;
  const seen = new Set<string>();
  const plans = new Map<string, BoardRound>();
  for (const event of events) {
    if (event.id && seen.has(event.id)) continue;
    if (event.id) seen.add(event.id);
    const data = event.payload || {};
    if (event.kind === 'user_message') {
      if (typeof data.steeredIntoAnswerEventId === 'string') {
        const target = byAnswer.get(data.steeredIntoAnswerEventId);
        if (target) { target.prompt += '\n' + event.content; continue; }
      }
      const key = grouped.get(event.id) || event.id;
      const prompts = inputs.get(key) || [];
      prompts.push(event.content);
      inputs.set(key, prompts);
      if (key !== event.id) continue;
      const round: BoardRound = {
        id: event.id, prompt: prompts.join('\n'), source: '', status: 'submitted', continuation: 'blocked',
        parentId: typeof data.parentAnswerEventId === 'string' ? byAnswer.get(data.parentAnswerEventId)?.id
          : data.parentAnswerEventId === null ? undefined : previous?.id,
        quoted: Boolean(data.quoted), focus: typeof data.focus === 'string' ? data.focus : undefined,
        referencedFiles: readBoardFileRefs(data.referencedFiles),
        userImages: readBoardImageAssets(data.imageAssets, event.id),
      };
      rounds.push(round);
      byQuestion.set(event.id, round);
      continue;
    }
    if (event.kind === 'plan_proposal') {
      const owner = typeof data.answerEventId === 'string' ? byAnswer.get(data.answerEventId) : rounds.at(-1);
      if (owner) {
        owner.planEventId = event.id;
        (owner.evidence ??= []).push(event);
        for (const child of Array.isArray(data.createdThreadIds) ? data.createdThreadIds : []) plans.set(child, owner);
      }
      continue;
    }
    if (event.kind === 'child_receipt' || event.kind === 'system_notice') {
      const owner = typeof data.answerEventId === 'string' ? byAnswer.get(data.answerEventId)
        : typeof data.childThreadId === 'string' ? plans.get(data.childThreadId) : undefined;
      if (owner) (owner.evidence ??= []).push(event);
      continue;
    }
    if (event.kind !== 'agent_turn') continue;
    const last = rounds.at(-1);
    let round = typeof data.userEventId === 'string' ? byQuestion.get(data.userEventId)
      : last && ((!last.turnId && last.prompt) || (data.readingVersion && !last.prompt &&
          ['interrupted', 'failed', 'stopped'].includes(last.status))) ? last : undefined;
    if (!round) {
      round = { id: event.id, prompt: '', source: '', status: 'submitted', parentId: previous?.id };
      rounds.push(round);
    }
    if (typeof data.parentAnswerEventId === 'string') {
      const parent = byAnswer.get(data.parentAnswerEventId);
      if (parent !== round) round.parentId = parent?.id;
    }
    (round.attempts ??= []).push(publicAttempt(event));
    round.turnId = event.id;
    byAnswer.set(event.id, round);
    const steps = Array.isArray(data.steps) ? data.steps : [];
    const tail = steps.at(-1);
    const snapshot = data.diffStats as { changedFiles?: number; totalAdded?: number; totalRemoved?: number } | undefined;
    round.diff = snapshot?.changedFiles ? snapshot.changedFiles + ' 个文件 · +' + snapshot.totalAdded + ' −' + snapshot.totalRemoved : undefined;
    const pending = data.streaming || event.resolved === false;
    round.status = data.interrupted ? 'interrupted' : data.cancelled ? 'cancelled' : data.stopped ? 'stopped'
      : data.error ? 'failed' : !pending ? (data.hasAnswer === false || !event.content.trim() ? 'empty' : 'answered')
      : tail?.kind === 'thinking' && !event.content.trim() ? 'thinking'
      : tail?.kind === 'tool' && tail.status === 'running' ? 'working' : event.content ? 'writing' : 'running';
    round.source = (data.error && !data.hasAnswer) || data.hasAnswer === false ? '' : event.content;
    round.drawing = data.boardDrawing as BoardDrawing | undefined;
    round.attachedFiles = readBoardFileRefs(data.attachedFiles);
    if (typeof data.contextMode === 'string' && ['path', 'branch', 'custom', 'none'].includes(data.contextMode)) {
      round.contextMode = data.contextMode as BoardRound['contextMode'];
    }
    if (Array.isArray(data.contextAnswerIds)) {
      round.contextCount = data.contextAnswerIds.length;
    }
    round.continuation = !canDrawRound(round) || data.continuation === 'blocked'
      ? 'blocked'
      : data.continuation === 'exact'
        ? 'exact'
        : 'branch';
    if (canReferenceRound(round)) previous = round;
  }
  return rounds;
}

export function projectBoard(
  detail: TeamThreadDetail,
  annotations: { struckIds?: Set<string>; stickyNotes?: Record<string, string> } = {},
): BoardModel {
  const { thread, events, children } = detail;
  const struckIds = annotations.struckIds ?? new Set<string>();
  const stickyNotes = annotations.stickyNotes ?? {};

  const userMessages = events.filter((e) => e.kind === 'user_message');
  const firstPrompt = userMessages[0]?.content?.trim() || thread.description?.trim() || thread.title;
  const rounds = projectRounds(events);
  const decisions = events.filter(e => e.kind === 'escalation').map(event => ({
    id: event.id, question: event.content,
    options: Array.isArray(event.payload?.options)
      ? [...new Set(event.payload.options.filter((v): v is string => typeof v === 'string' && Boolean(v.trim())))] : [],
    reply: typeof event.payload?.reply === 'string' ? event.payload.reply : '',
  }));

  // Build steps from child threads first; fall back to latest plan_proposal nodes.
  const steps: BoardStepItem[] = [];
  const openPlan = [...events].reverse().find(e => e.kind === 'plan_proposal' && !e.resolved);
  const latestPlan = openPlan || [...events].reverse().find(e => e.kind === 'plan_proposal');
  const spawned = latestPlan?.payload?.createdThreadIds;
  const taskIds = Array.isArray(spawned) ? new Set(spawned) : undefined;
  const taskChildren = taskIds ? children.filter(child => taskIds.has(child.id)) : children;
  // Older threads may have child tasks without a proposal event.
  const taskRoundId = latestPlan ? rounds.find(r => r.planEventId === latestPlan.id)?.id : rounds[0]?.id;
  if (taskChildren.length > 0 && !openPlan) {
    for (const child of taskChildren) {
      const status: BoardStepItem['status'] = child.displayState === 'settled' || child.displayState === 'ready'
        ? 'done'
        : child.displayState === 'running'
          ? 'running'
          : child.displayState === 'needs_you'
            ? 'needs_you'
            : child.lastError
              ? 'failed'
              : 'pending';
      steps.push({
        id: child.id,
        key: `#${child.seqNo}`,
        title: child.title,
        description: child.resultEnvelope?.summary || child.description,
        status,
        childThreadId: child.id,
        parents: child.dependsOnIds,
        diffAdd: child.changedFiles ? child.addedLines : undefined,
        diffDel: child.changedFiles ? child.removedLines : undefined,
        struckOut: struckIds.has(child.id),
        stickyNote: stickyNotes[child.id],
      });
    }
  } else {
    const nodes = Array.isArray(latestPlan?.payload?.nodes)
      ? (latestPlan!.payload.nodes as TeamPlanNode[])
      : [];
    for (const node of nodes) {
      const id = `plan:${latestPlan?.id}:${node.key}`;
      steps.push({
        id,
        key: node.key,
        planNode: node,
        title: node.title,
        description: node.description,
        status: latestPlan?.resolved ? 'done' : 'pending',
        struckOut: struckIds.has(id),
        stickyNote: stickyNotes[id],
      });
    }
  }

  const interrupted = thread.internalSubstate === 'interrupted';
  const currentRound = rounds.at(-1);
  const stopped = thread.internalSubstate === 'stopped' || currentRound?.status === 'stopped';
  const failed = thread.internalSubstate === 'failed' || interrupted || stopped || currentRound?.status === 'failed';
  const diagnostic = currentRound?.status === 'failed' || currentRound?.status === 'stopped' || currentRound?.status === 'interrupted'
    ? events.find(e => e.id === currentRound.turnId)?.content.trim() : '';

  // Determine active Approval Gate.
  const unresolvedPermission = [...events].reverse().find((e) => e.kind === 'permission_request' && !e.resolved);
  const unresolvedEscalation = [...events].reverse().find((e) => e.kind === 'escalation' && !e.resolved);
  const unresolvedPlan = openPlan;
  const errorDetail = thread.lastError || diagnostic
    || (failed ? (stopped ? '上次执行已手动停止，可以继续执行。' : interrupted ? '上次运行意外停止，可以继续执行。' : '请查看执行记录或继续执行。') : '');

  let gate: BoardModel['gate'] = {
    active: false,
    kind: 'none',
    title: '',
    detail: '',
  };
  if (errorDetail && !unresolvedPermission && !unresolvedEscalation && !unresolvedPlan
      && thread.displayState === 'needs_you') {
    gate = {
      active: true,
      kind: 'error',
      title: stopped ? '执行已停止' : interrupted ? '上次执行已中断' : '执行失败',
      detail: errorDetail,
    };
  } else if (unresolvedPermission) {
    gate = {
      active: true,
      kind: 'permission',
      title: '需要权限确认',
      detail: unresolvedPermission.content || '智能体请求执行受保护操作',
      eventId: unresolvedPermission.id,
    };
  } else if (unresolvedEscalation) {
    gate = {
      active: true,
      kind: 'escalation',
      title: '等待你的回复',
      detail: unresolvedEscalation.content || '智能体需要你的意见',
      eventId: unresolvedEscalation.id,
    };
  } else if (unresolvedPlan) {
    gate = {
      active: true,
      kind: 'plan',
      title: '执行计划待审批',
      detail: '划掉的步骤将跳过，便签内容会随任务发给执行者。',
      eventId: unresolvedPlan.id,
    };
  }

  const verifySummaryText = typeof thread.verifySummary?.summary === 'string' && thread.verifySummary.summary
    ? thread.verifySummary.summary
    : thread.verifyStatus === 'passed'
      ? '全部检查已通过'
      : thread.verifyStatus === 'failed'
        ? '存在未通过的检查项'
        : thread.verifyStatus === 'running'
          ? '正在运行验证检查…'
          : '尚未运行验证';

  return {
    intent: {
      title: thread.title,
      prompt: firstPrompt,
    },
    rounds,
    decisions,
    steps,
    taskRoundId,
    checks: {
      status: thread.verifyStatus,
      addedLines: thread.addedLines,
      removedLines: thread.removedLines,
      changedFiles: thread.changedFiles,
      summary: verifySummaryText,
    },
    gate,
  };
}

/** Keep engine, isolation and dependency metadata when editing a proposed plan. */
export function preparePlanApproval(steps: BoardStepItem[]): { nodes: TeamPlanNode[]; error: string } {
  const nodes = steps.flatMap(step => {
    if (!step.planNode || step.struckOut) return [];
    const node = { ...step.planNode };
    if (step.stickyNote) node.description = (node.description || node.title) + '\n用户批注：' + step.stickyNote;
    return [node];
  });
  if (!nodes.length) return { nodes, error: '至少保留一个步骤才能执行。' };
  const keys = new Set(nodes.map(node => node.key));
  for (const node of nodes) {
    const missing = node.dependsOnKeys?.find(key => !keys.has(key));
    if (missing) return { nodes, error: '“' + node.title + '”依赖步骤 ' + missing + '，请恢复该步骤或一并划掉。' };
  }
  return { nodes, error: '' };
}

/**
 * Collect the target round ID plus every downstream descendant round ID in BFS order.
 * Mirrors the backend `collectRoundSubtree` traversal so confirmation dialogs show
 * the exact cascade scope before deletion.
 */
export function collectBoardSubtreeIds(rounds: readonly BoardRound[], targetId?: string): string[] {
  if (!targetId) return [];
  const byId = new Map(rounds.map(r => [r.id, r]));
  if (!byId.has(targetId)) return [];
  const childrenMap = new Map<string, string[]>();
  for (const r of rounds) {
    if (r.parentId && byId.has(r.parentId) && r.parentId !== r.id) {
      const list = childrenMap.get(r.parentId) || [];
      list.push(r.id);
      childrenMap.set(r.parentId, list);
    }
  }
  const visited = new Set<string>([targetId]);
  const queue = [targetId];
  const out: string[] = [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    out.push(id);
    for (const childId of childrenMap.get(id) || []) {
      if (!visited.has(childId)) {
        visited.add(childId);
        queue.push(childId);
      }
    }
  }
  return out;
}

const ACTIVE_ROUND_STATUSES = new Set<BoardRound['status']>(['preparing', 'submitted', 'thinking', 'working', 'writing', 'running']);
const ABNORMAL_ROUND_STATUSES = new Set<BoardRound['status']>(['failed', 'stopped', 'interrupted']);

export type ThreadHeaderSummary = {
  label: string;
  tone: 'running' | 'warning' | 'error' | 'ready' | 'pending' | 'settled';
  dotState: TeamThreadDisplayState;
  focusRoundId?: string;
  focusEventId?: string;
  clickable: boolean;
  hint?: string;
};

/**
 * Aggregate multi-branch round states into a single thread-level header summary.
 * - While any branch is actively running, surface the running count ("运行中" / "N 路运行中").
 * - Otherwise, if any branch needs attention or ended abnormally, surface an actionable
 *   summary without letting one stopped branch mislabel an entire multi-node board.
 * - When all branches are healthy, fall back to the thread/worktree delivery state.
 */
export function summarizeThreadHeaderState(
  detail: Pick<TeamThreadDetail, 'thread' | 'events' | 'children'>,
  options: { hasDiffChanges?: boolean; fallbackLabel?: string } = {},
): ThreadHeaderSummary {
  const { thread } = detail;
  const board = projectBoard(detail as TeamThreadDetail);
  const { rounds, gate } = board;
  const multiNode = rounds.length > 1;
  const runningRounds = thread.displayState === 'running'
    ? rounds.filter((r) => ACTIVE_ROUND_STATUSES.has(r.status))
    : [];

  if (runningRounds.length > 0 || thread.displayState === 'running') {
    const target = runningRounds.at(-1);
    const label = runningRounds.length > 1
      ? `${runningRounds.length} 路运行中`
      : thread.internalSubstate === 'orchestrating'
        ? '协作中'
        : '运行中';
    return {
      label,
      tone: 'running',
      dotState: 'running',
      focusRoundId: target?.id,
      focusEventId: target?.turnId || target?.id,
      clickable: Boolean(multiNode && target),
      hint: multiNode && target ? '点击定位到运行中的节点' : undefined,
    };
  }

  const abnormalRounds = rounds.filter((r) => ABNORMAL_ROUND_STATUSES.has(r.status));
  const taskRound = rounds.find((r) => r.id === board.taskRoundId) ?? rounds.at(-1);

  if (gate.active && gate.kind !== 'error') {
    const focusRound = gate.kind === 'plan' ? taskRound : rounds.at(-1);
    const singleLabel = gate.kind === 'permission'
      ? '待授权'
      : gate.kind === 'plan'
        ? '计划待审'
        : '待回复';
    const label = multiNode ? `1 处${singleLabel}` : singleLabel;
    return {
      label,
      tone: 'warning',
      dotState: 'needs_you',
      focusRoundId: focusRound?.id,
      focusEventId: focusRound?.turnId || focusRound?.id,
      clickable: Boolean(multiNode && focusRound),
      hint: multiNode && focusRound ? '点击定位到待处理节点' : undefined,
    };
  }

  if (thread.internalSubstate === 'relay_cap') {
    return {
      label: '接力暂停',
      tone: 'warning',
      dotState: 'needs_you',
      clickable: false,
    };
  }

  if (abnormalRounds.length > 0) {
    const target = abnormalRounds.at(-1)!;
    const allSame = abnormalRounds.every((r) => r.status === target.status);
    const hasFailed = abnormalRounds.some((r) => r.status === 'failed');
    const singleWord = target.status === 'stopped'
      ? '已停止'
      : target.status === 'interrupted'
        ? '已中断'
        : '执行失败';
    const label = !multiNode
      ? singleWord
      : allSame
        ? `${abnormalRounds.length} 路${singleWord}`
        : `${abnormalRounds.length} 路需处理`;
    return {
      label,
      tone: hasFailed ? 'error' : 'warning',
      dotState: 'needs_you',
      focusRoundId: target.id,
      focusEventId: target.turnId || target.id,
      clickable: Boolean(multiNode),
      hint: multiNode ? '点击定位到异常节点' : undefined,
    };
  }

  if (thread.displayState === 'needs_you') {
    const label = thread.internalSubstate === 'stopped'
      ? '已停止'
      : thread.internalSubstate === 'interrupted'
        ? '已中断'
        : thread.internalSubstate === 'failed'
          ? '执行失败'
          : (options.fallbackLabel || '需你决策');
    return {
      label,
      tone: thread.internalSubstate === 'failed' ? 'error' : 'warning',
      dotState: 'needs_you',
      clickable: false,
    };
  }

  if (thread.displayState === 'ready' && thread.kind !== 'race_group') {
    return {
      label: options.hasDiffChanges ? '待审阅' : '已回复',
      tone: 'ready',
      dotState: 'ready',
      clickable: false,
    };
  }

  if (thread.displayState === 'settled') {
    return {
      label: options.fallbackLabel || '已归档',
      tone: 'settled',
      dotState: 'settled',
      clickable: false,
    };
  }

  return {
    label: options.fallbackLabel || '待启动',
    tone: 'pending',
    dotState: thread.displayState,
    clickable: false,
  };
}

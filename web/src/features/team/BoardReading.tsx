import { useEffect, useState, type ReactNode } from 'react';
import { ArrowRight, FileCode2, RotateCcw, ShieldAlert, StickyNote } from 'lucide-react';
import { BoardProgressDiagram } from './BoardProgressDiagram';
import type { ProgressTodo } from './board-progress';
import { resolveRoundProgressTodos } from './thread-todo';
import { MarkdownAnswer } from './BoardAnswerPanels';
import { BoardAnswerFiles, type BoardChanges } from './BoardAnswerFiles';
import { Markdown } from '../../shared/markdown/Markdown';
import type { TeamThreadEvent } from '../../types/team';
import { BoardHtmlCardFrame } from './BoardHtmlCardFrame';
import { OpenUIReading } from './OpenUIReading';
import { WhiteboardBlock } from './WhiteboardBlock';
import type { BoardCardActionEvent, BoardCardState } from './board-v2';
import { stepDependencyLabel, type BoardModel, type BoardRound } from './board';
import {
  extractPublicFinalText,
  isReadingDiagramPending,
  latestReadingDiagram,
  readingEdits,
  readingToolLabel,
  readingTools,
  splitOpenUIAnswer,
  type Delivery,
  type ReadingEdit,
} from './board-reading';
import './styles/board-reading.css';

type Jump = (id: string) => void;
const label = (e: TeamThreadEvent) => e.kind === 'plan_proposal' ? '任务计划'
  : e.kind === 'child_receipt' ? '任务回执' : e.payload.delivery ? '合并记录'
    : e.kind === 'agent_turn' ? '回答' : '执行记录';
const time = (at: number) => new Date(at).toLocaleTimeString('zh-CN', { hour12: false });
const phases: Record<string, string> = { stopped: '已停止', interrupted: '执行中断', failed: '执行失败', cancelled: '已取消',
  preparing: '准备执行', submitted: '等待执行', thinking: '正在分析', working: '正在执行', writing: '正在整理回答', running: '正在处理' };

function attemptState(e: TeamThreadEvent) {
  return e.payload.stopped ? '已停止' : e.payload.interrupted ? '已中断' : e.payload.error ? '失败'
    : e.resolved ? '已结束' : '执行中';
}

// Restart only on a public change. No simulated progress when a model is idle.
export function Brush({ revision }: { revision: string }) {
  const [moving, setMoving] = useState(true);
  useEffect(() => {
    setMoving(true);
    const timer = setTimeout(() => setMoving(false), 1400);
    return () => clearTimeout(timer);
  }, [revision]);
  return (
    <span className="reading-brush" data-moving={moving} aria-hidden="true">
      <svg width="20" height="20" viewBox="0 0 24 24">
        <path d="M3 21l2.2-7.2L16.4 2.6a2.1 2.1 0 0 1 3 0l2 2a2.1 2.1 0 0 1 0 3L10.2 18.8 3 21Z" stroke="var(--surface)" strokeWidth="1.8" fill="var(--accent)" strokeLinejoin="round" />
        <path d="M5.2 13.8 10.2 18.8 3 21Z" fill="var(--surface)" stroke="var(--accent)" strokeWidth="1.2" strokeLinejoin="round" />
        <path d="M4.2 18.2 5.8 19.8 3 21Z" fill="var(--accent)" />
        <path d="M14.5 4.8 19.2 9.5M8.2 14.2 15.2 7.2" stroke="var(--surface)" strokeWidth="1.2" strokeLinecap="round" />
      </svg>
    </span>
  );
}

function Formatted({ edit, children }: { edit?: ReadingEdit; children: ReactNode }) {
  const [oversized, setOversized] = useState(false);
  if (!edit?.scene || oversized) return <>{children}</>;
  if (edit.scene.kind === 'openui') {
    return <OpenUIReading scene={edit.scene} fallback={children} />;
  }
  return <BoardHtmlCardFrame card={edit.scene} fallback={children} inlineReading
    onMeasureHeight={height => { if (height >= 12000) setOversized(true); }} />;
}

function Result({ delivery, showFiles }: { delivery: Delivery; showFiles?: boolean }) {
  const files = delivery.files;
  return <section className="reading-result">
    <div><strong>{delivery.branch}</strong> <code>{delivery.sha}</code>
      {delivery.verified && <span>测试通过</span>}{delivery.review === 'approved' && <span>审查通过</span>}
    </div>
    {files && <><div>合入 {files.length} 个文件
      <b>+{files.reduce((n, f) => n + f.added, 0)}</b>
      <em>−{files.reduce((n, f) => n + f.removed, 0)}</em></div>
      {showFiles && files.map(file => <div key={file.name}><FileCode2 size={14} />
        <code>{file.name}</code><b>+{file.added}</b><em>−{file.removed}</em></div>)}</>}
  </section>;
}

type BoardEvolutionState = {
  snapshot: {
    revision?: number;
    blocks?: Record<string, {
      id: string;
      kind: string;
      placement?: string;
      status?: string;
      archiveReason?: string;
      props?: { title?: string; body?: string; code?: string; latex?: string };
      correction?: { summary?: string };
    }>;
  } | null;
  canUndo: boolean;
  commitSummary: Record<string, number> | null;
  pendingProposal: { summary: Record<string, number>; at: number } | null;
};

function EvolutionBar({ threadId, answerId, refreshKey }: { threadId: string; answerId: string; refreshKey: string }) {
  const [state, setState] = useState<BoardEvolutionState | null>(null);
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);

  const load = () => {
    if (!window.piApi?.teamBoardSnapshot) return;
    void window.piApi.teamBoardSnapshot(threadId, answerId)
      .then(res => setState({
        snapshot: res.snapshot as BoardEvolutionState['snapshot'],
        canUndo: res.canUndo,
        commitSummary: res.commitSummary,
        pendingProposal: res.pendingProposal,
      }))
      .catch(() => {});
  };

  useEffect(() => {
    load();
  }, [threadId, answerId, refreshKey]);

  const blocks = Object.values(state?.snapshot?.blocks || {});
  const archived = blocks.filter(b => b.placement === 'detail' || b.placement === 'history');
  const corrected = blocks.filter(b => b.status === 'corrected');
  const summary = state?.commitSummary;
  const summaryLabel = !summary ? '' : summary.replaced
    ? '已重新生成图解（可撤回上一版）'
    : [
      summary.highlighted ? `强调 ${summary.highlighted} 项` : '',
      summary.added ? `新增 ${summary.added} 项` : '',
      summary.updated ? `更新 ${summary.updated} 项` : '',
      summary.archived ? `收纳 ${summary.archived} 项` : '',
      summary.merged ? `合并 ${summary.merged} 项` : '',
    ].filter(Boolean).join(' · ');

  if (!failure && !state?.pendingProposal && !(state?.canUndo && summaryLabel) && !archived.length && !corrected.length) return null;

  const runAction = async (fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    try {
      setFailure('');
      const result = await fn() as { ok?: boolean };
      if (!result?.ok) setFailure('画板内容已变化，本次操作未应用');
      load();
    } catch {
      setFailure('未能更新画板，请重试');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="reading-evolution-stack">
      {failure && <div role="alert" className="reading-evolution-bar is-warn">{failure}</div>}
      {state?.pendingProposal && (
        <div className="reading-evolution-bar is-pending" role="status">
          <span>定稿已就绪（{state.pendingProposal.summary?.count || 0} 项建议）</span>
          <div className="reading-evolution-actions">
            <button type="button" className="reading-action-btn is-accent" disabled={busy}
              onClick={() => void runAction(() => window.piApi.teamBoardApplyProposal(threadId, answerId, 'apply'))}>
              应用定稿
            </button>
            <button type="button" className="reading-action-btn" disabled={busy}
              onClick={() => void runAction(() => window.piApi.teamBoardApplyProposal(threadId, answerId, 'dismiss'))}>
              保持当前布局
            </button>
          </div>
        </div>
      )}
      {state?.canUndo && summaryLabel && (
        <div className="reading-evolution-bar">
          <span>{summaryLabel}</span>
          <div className="reading-evolution-actions">
            <button type="button" className="reading-action-btn" disabled={busy}
              onClick={() => void runAction(() => window.piApi.teamBoardUndo(threadId, answerId))}>
              <RotateCcw size={12} />
              <span>撤销</span>
            </button>
          </div>
        </div>
      )}
      {corrected.map(blk => (
        <div key={blk.id} className="reading-evolution-bar is-warn">
          <span>已修正：{blk.props?.title || blk.kind}{blk.correction?.summary ? ` · 当前确认：${blk.correction.summary.slice(0, 60)}` : ''}</span>
          <div className="reading-evolution-actions">
            <button type="button" className="reading-action-btn is-accent" disabled={busy}
              onClick={() => void runAction(() => window.piApi.teamBoardAdoptCorrection(threadId, answerId, blk.id))}>
              采用更正
            </button>
          </div>
        </div>
      ))}
      {archived.length > 0 && (
        <details className="reading-archived-drawer">
          <summary>推导与已收纳依据（{archived.length}）</summary>
          <ul className="reading-archived-list">
            {archived.map(blk => (
              <li key={blk.id}>
                <details>
                  <summary>{blk.props?.title || blk.kind}</summary>
                  <pre>{blk.props?.body || blk.props?.code || blk.props?.latex ||
                    Object.values(blk.props || {}).filter(Array.isArray).flat()
                      .map(row => Array.isArray(row) ? row.join(' · ') : row).join('\n')}</pre>
                </details>
                <button type="button" className="reading-action-btn" disabled={busy}
                  onClick={() => void runAction(() => window.piApi.teamBoardRestoreBlock(threadId, answerId, blk.id))}>
                  恢复到主板
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

export type BoardReview = Pick<BoardModel, 'gate' | 'steps'>;

function ReviewPreview({ review: { gate, steps }, onReview }: { review: BoardReview; onReview: () => void }) {
  const plan = gate.kind === 'plan';
  const skipped = steps.filter(step => step.struckOut).length;
  return <section className="reading-review" aria-label={gate.title}>
    <header>
      <ShieldAlert size={19} aria-hidden="true" />
      <strong>{gate.title}</strong>
      {plan && <span>{steps.length} 步{skipped > 0 && ` · 跳过 ${skipped} 步`}</span>}
      <button type="button" onClick={onReview}>
        {plan ? '审阅计划' : gate.kind === 'permission' ? '查看权限' : '查看并回复'}<ArrowRight size={14} />
      </button>
    </header>
    {steps.length ? <ol>{steps.map((step, index) => {
      const meta = [step.planNode?.assigneeName, stepDependencyLabel(step, steps)].filter(Boolean).join(' · ');
      return <li key={step.id} data-skipped={step.struckOut}>
        <span className="reading-review-number">{index + 1}</span>
        <div>
          <strong>{step.struckOut ? <s>{step.title}</s> : step.title}</strong>
          {step.description && step.description !== step.title && <p>{step.description}</p>}
          {step.stickyNote && <small><StickyNote size={13} />{step.stickyNote}</small>}
        </div>
        <span>{step.struckOut ? '已划掉' : meta}</span>
      </li>;
    })}</ol> : <p>{plan ? '暂无可执行的步骤，请查看计划详情。' : gate.detail}</p>}
  </section>;
}

export function BoardReading({
  threadId,
  round,
  live,
  liveTodos,
  preview = false,
  changes,
  images,
  plan,
  review,
  onReview,
  cardState,
  onSource,
  onOpenFile,
  onCardAction,
  onRegenerate: _onRegenerate,
  regenerating = false,
}: {
  threadId?: string;
  round: BoardRound;
  live: boolean;
  liveTodos?: ProgressTodo[];
  preview?: boolean;
  changes?: BoardChanges;
  images?: Record<string, string>;
  plan?: ReactNode;
  review?: BoardReview;
  onReview?: () => void;
  cardState?: BoardCardState;
  onSource?: Jump;
  onOpenFile?: (path: string) => void;
  onCardAction?: (event: BoardCardActionEvent) => void;
  onRegenerate?: () => void;
  regenerating?: boolean;
}) {
  const picture = [...(round.userImages || []), ...(round.drawing?.assets || [])].find(asset => images?.[asset.assetId]);
  const image = picture && images?.[picture.assetId];
  const events = round.attempts || [];
  const event = events.at(-1);
  const evidence = (round.evidence || []).filter(e => !review || e.id !== review.gate.eventId);
  const delivered = evidence.slice().reverse().find(e => e.payload.delivery);
  const edits = events.flatMap(readingEdits);
  const latestTools = event ? readingTools([event]) : [];
  const tools = events.length > 1 ? [...readingTools(events.slice(0, -1)), ...latestTools] : latestTools;
  const activeTool = live ? latestTools.slice().reverse().find(tool => tool.status === 'running') : undefined;
  const todos = resolveRoundProgressTodos({
    live,
    status: round.status,
    attempts: events,
    liveTodos,
  });
  const activity = activeTool ? readingToolLabel(activeTool) : phases[round.status];
  const work = live || Boolean(phases[round.status]);
  const recent = evidence.at(-1);
  const current = round.source || (live ? events.slice(0, -1).slice().reverse().find(e => e.content && e.payload.hasAnswer !== false)?.content : '');
  const answer = events.slice().reverse().find(e => e.content === current) || event;
  const displayText = !live && answer ? extractPublicFinalText(answer, current) : current;
  const latestDiagram = latestReadingDiagram(answer);
  const observing = regenerating || isReadingDiagramPending(answer);
  const revision = [
    round.turnId,
    displayText?.length,
    latestDiagram?.revision, latestDiagram?.pendingAt, observing,
    latestDiagram?.scene?.kind === 'openui' ? latestDiagram.scene.response.length : 0,
    tools.length,
    activeTool?.name,
    activeTool?.file,
    recent?.id,
    JSON.stringify(todos),
  ].join(':');
  const diagramStreaming = Boolean(live || observing || latestDiagram?.outcome === 'pending');

  const lastEdit = readingEdits(answer).slice().reverse().find(edit => edit.kind === 'diagram');
  const drawingStatus = lastEdit?.stage === 'thinking' ? '绘图模型正在分析'
    : lastEdit?.stage === 'drawing' ? '正在绘制图块' : '正在生成图解';
  const pending = live || observing;
  const prose = latestDiagram?.scene?.kind === 'openui' ? splitOpenUIAnswer(displayText || '', { streaming: live }).prose : displayText;
  const answerBlock = prose ? (
    <WhiteboardBlock id={'answer-' + (answer?.id || round.id)} className="reading-answer">
      <div className="reading-answer-body">
        <MarkdownAnswer text={prose} preview={preview} executed={Boolean(latestTools.length || todos?.length)} />
      </div>
    </WhiteboardBlock>
  ) : null;
  const fallback = answerBlock || (
    <div className="reading-visual-state">
      <strong>图解暂时无法显示</strong>
    </div>
  );
  const blockCount = latestDiagram?.scene?.kind === 'openui'
    ? Object.keys(latestDiagram.scene.revisions || {}).length : 0;

  const diagramBrush = diagramStreaming && !activeTool ? <>
    <Brush revision={revision} />
    <span>{observing ? drawingStatus : '正在绘制图解'}{blockCount ? ' · ' + blockCount + ' 个图块' : ''}</span>
  </> : undefined;
  return <article className="board-reading" data-preview={preview} data-round={round.id} data-live={live || undefined}>
    {review && onReview && <ReviewPreview review={review} onReview={onReview} />}
    {delivered && <Result delivery={delivered.payload.delivery as Delivery} showFiles={Boolean(onSource)} />}
    {plan}
    {!plan && !delivered && <BoardProgressDiagram key={event?.id}
      todos={latestDiagram?.scene?.kind === 'openui' && latestDiagram.scene.hasTodos ? undefined : todos}
      tools={latestTools} live={live}
      activityFile={observing && !latestDiagram ? undefined : activeTool?.file}
      activity={review ? undefined : observing && !latestDiagram ? drawingStatus : latestDiagram && diagramBrush && !activeTool
        ? undefined : activity || (live ? '正在处理' : undefined)} />}
    {latestDiagram?.scene ? (
      preview ? (
        latestDiagram.scene.kind === 'openui' ? (
          <div className="reading-openui-preview">
            <OpenUIReading
              turnId={round.turnId}
              question={round.prompt}
              image={image}
              scene={latestDiagram.scene}
              fallback={fallback}
              preview
              streaming={diagramStreaming}
              tailBrush={diagramBrush}
              cardState={cardState}
              onOpenFile={onOpenFile}
              onCardAction={onCardAction}
            />
          </div>
        ) : (
          <div className="reading-diagram-preview">
            <BoardHtmlCardFrame
              card={latestDiagram.scene}
              fitWidth={840}
              live={live}
              fallback={fallback}
            />
          </div>
        )
      ) : (
        <section className="reading-diagram-stage" aria-label={latestDiagram.alt || '内容图解'}>
          {latestDiagram.scene.kind === 'openui' ? (
            <OpenUIReading
              turnId={round.turnId}
              question={round.prompt}
              image={image}
              scene={latestDiagram.scene}
              fallback={fallback}
              streaming={diagramStreaming}
              tailBrush={diagramBrush}
              cardState={cardState}
              onOpenFile={onOpenFile}
              onCardAction={onCardAction}
            />
          ) : (
            <BoardHtmlCardFrame
              card={latestDiagram.scene}
              inlineReading
              live={live}
              fallback={fallback}
            />
          )}
        </section>
      )
    ) : !live && !plan && !delivered ? (
      answerBlock || (round.status === 'failed' && typeof event?.payload?.error === 'string' && event.payload.error.trim()
        ? <div className="reading-terminal-error" role="alert">{event.payload.error.trim()}</div>
        : null)
    ) : null}
    {!plan && !delivered && <BoardAnswerFiles changes={changes} tools={latestTools} preview={preview} snapshot={round.diff} />}

    {!preview && threadId && answer?.id && !live && (
      <EvolutionBar threadId={threadId} answerId={answer.id} refreshKey={revision} />
    )}
    {!review && !displayText && !latestDiagram && !work && !plan && !evidence.length && !pending && <p>本轮没有公开回答。</p>}
    {events.length > 1 && !preview && <details className="reading-previous">
      <summary>此前 {events.length - 1} 次执行</summary>
      {events.slice(0, -1).map((a, i) => <section key={a.id}>
        <h4>第 {i + 1} 次 · {attemptState(a)}</h4>
      </section>)}
    </details>}
    {(preview ? delivered || latestDiagram ? [] : evidence.slice(-1) : evidence).map(e => <section className="reading-evidence" key={e.id} data-source={e.id}>
      <header><strong>{label(e)}</strong><time>{time(e.createdAt)}</time></header>
      <Formatted edit={edits.find(r => r.ids[0] === e.id && r.texts?.[0] === e.content)}>{null}</Formatted>
      {!preview && e.kind === 'plan_proposal' && Array.isArray(e.payload.nodes) &&
        e.payload.nodes.map((n, i) => <details key={i}><summary>{n.title}</summary><p>{n.description}</p></details>)}
    </section>)}
  </article>;
}

export function ReadingOriginals({ events }: { events?: TeamThreadEvent[] }) {
  return <>{events?.map(e => <section key={e.id} data-original={e.id} tabIndex={-1} className="reading-original">
    <strong>{label(e)} · {time(e.createdAt)} {e.kind === 'agent_turn' && attemptState(e)}</strong>
    <Markdown codeChrome>{e.content}</Markdown>
    {Boolean(e.payload.delivery) && <Result delivery={e.payload.delivery as Delivery} />}
  </section>)}</>;
}


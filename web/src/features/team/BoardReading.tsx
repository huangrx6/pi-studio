import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { FileCode2, RotateCcw } from 'lucide-react';
import { Markdown } from '../../shared/markdown/Markdown';
import type { TeamThreadEvent } from '../../types/team';
import { BoardHtmlCardFrame } from './BoardHtmlCardFrame';
import { EmptyDrawing } from './BoardDrawingPen';
import { useBoardStyle } from './BoardStyle';
import { OpenUIReading } from './OpenUIReading';
import { WhiteboardBlock } from './WhiteboardBlock';
import type { BoardCardActionEvent, BoardCardState } from './board-v2';
import type { BoardRound } from './board';
import {
  extractPublicFinalText,
  isReadingDiagramPending,
  latestReadingDiagram,
  readingEdits,
  readingToolLabel,
  readingTools,
  summarizeLiveBoardProgress,
  type Delivery,
  type LiveBoardProgressSummary,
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

function ToolDetails({ tools }: { tools: ReturnType<typeof readingTools> }) {
  const counts = new Map<string, number>();
  for (const tool of tools) {
    const action = readingToolLabel(tool);
    counts.set(action, (counts.get(action) || 0) + 1);
  }
  const files = [...new Set(tools.flatMap(t => t.file ? [t.file] : []))];
  return <>
    <div className="reading-activities">
      {[...counts].map(([name, count]) => <span key={name}>{name} <b>{count}</b></span>)}
    </div>
    {files.length > 0 && <div className="reading-paths">{files.map(f => <code key={f}>{f}</code>)}</div>}
  </>;
}

const LIVE_FILE_LIMIT = 6;

function LiveBoardProgress({
  summary,
  revision,
  writing,
}: {
  summary: LiveBoardProgressSummary;
  revision: string;
  writing: boolean;
}) {
  const visibleModified = summary.modifiedFiles.slice(0, LIVE_FILE_LIMIT);
  const extraModified = Math.max(0, summary.modifiedFiles.length - visibleModified.length);
  const visibleRead = summary.readFiles.slice(0, LIVE_FILE_LIMIT);
  const extraRead = Math.max(0, summary.readFiles.length - visibleRead.length);

  return (
    <section className="reading-live-workboard" aria-live="polite" aria-label="实时执行进度">
      {summary.categories.length > 0 && (
        <div className="reading-live-chips">
          {summary.categories.slice(0, 6).map(cat => (
            <span key={cat.label} className="reading-live-chip" data-tone={cat.tone}>
              <span>{cat.label}</span>
              <b>{cat.count}</b>
            </span>
          ))}
        </div>
      )}

      {(visibleModified.length > 0 || visibleRead.length > 0) && (
        <div className="reading-live-files">
          {visibleModified.length > 0 && (
            <div className="reading-live-file-row">
              <span className="reading-live-section-label">已修改</span>
              <div className="reading-live-file-pills">
                {visibleModified.map(file => (
                  <code key={file} className="reading-live-file is-modified">{file}</code>
                ))}
                {extraModified > 0 && <span className="reading-live-more">+{extraModified}</span>}
              </div>
            </div>
          )}
          {visibleRead.length > 0 && (
            <div className="reading-live-file-row">
              <span className="reading-live-section-label">已查看</span>
              <div className="reading-live-file-pills">
                {visibleRead.map(file => (
                  <code key={file} className="reading-live-file">{file}</code>
                ))}
                {extraRead > 0 && <span className="reading-live-more">+{extraRead}</span>}
              </div>
            </div>
          )}
        </div>
      )}

      {summary.recentSteps.length > 0 && (
        <div className="reading-live-steps">
          <span className="reading-live-section-label">最近执行</span>
          <ol className="reading-live-step-list">
            {summary.recentSteps.map(step => (
              <li key={step.key} className="reading-live-step" data-status={step.status}>
                <span className="reading-live-step-dot" aria-hidden="true" />
                <span className="reading-live-step-label">{step.label}</span>
                {step.file && <code className="reading-live-step-file">{step.file}</code>}
                {step.count > 1 && <span className="reading-live-step-count">×{step.count}</span>}
              </li>
            ))}
          </ol>
        </div>
      )}

      <footer className="reading-live-footer">
        <Brush revision={revision} />
        <span>{writing ? '正在整理回答与交互图解…' : '执行完成后将自动生成交互图解'}</span>
      </footer>
    </section>
  );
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

export function BoardReading({
  threadId,
  round,
  live,
  preview = false,
  images,
  plan,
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
  preview?: boolean;
  images?: Record<string, string>;
  plan?: ReactNode;
  cardState?: BoardCardState;
  onSource?: Jump;
  onOpenFile?: (path: string) => void;
  onCardAction?: (event: BoardCardActionEvent) => void;
  onRegenerate?: () => void;
  regenerating?: boolean;
}) {
  const style = useBoardStyle()?.style || 'sketch';
  const picture = [...(round.userImages || []), ...(round.drawing?.assets || [])].find(asset => images?.[asset.assetId]);
  const image = picture && images?.[picture.assetId];
  const events = round.attempts || [];
  const event = events.at(-1);
  const evidence = round.evidence || [];
  const delivered = evidence.slice().reverse().find(e => e.payload.delivery);
  const edits = events.flatMap(readingEdits);
  const latestTools = event ? readingTools([event]) : [];
  const tools = events.length > 1 ? [...readingTools(events.slice(0, -1)), ...latestTools] : latestTools;
  const activeTool = live ? latestTools.slice().reverse().find(tool => tool.status === 'running') : undefined;
  const todos = events.slice().reverse().find(e => Array.isArray(e.payload.todos))?.payload.todos as {title: string; status: string}[] | undefined;
  const activity = activeTool ? readingToolLabel(activeTool) : phases[round.status];
  const stats = [
    events.length > 1 && `第 ${events.length} 次执行`,
    tools.length > 0 && `${events.length > 1 ? '累计 ' : ''}${tools.length} 次工具调用`,
  ].filter(Boolean);
  const work = live || Boolean(phases[round.status]);
  const recent = evidence.at(-1);
  const writing = live || Boolean(plan && !delivered && !recent?.payload.failed);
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
  const partial = lastEdit?.outcome === 'incomplete' && lastEdit.scene;
  const pending = live || observing;
  const liveSummary = useMemo(
    () => (pending && !observing && !latestDiagram?.scene && !plan && !delivered
      ? summarizeLiveBoardProgress(tools)
      : null),
    [pending, observing, latestDiagram?.scene, plan, delivered, tools],
  );
  const showLiveWorkboard = Boolean(
    liveSummary && (liveSummary.total > 0 || todos?.length || round.diff),
  );
  const answerBlock = displayText ? (
    <WhiteboardBlock id={'answer-' + (answer?.id || round.id)} className="reading-answer">
      <div className="reading-answer-body">
        <div className="reading-paragraph">
          <Markdown codeChrome={!preview} streaming={false}>{displayText}</Markdown>
        </div>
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

  const diagramBrush = diagramStreaming ? <>
    <Brush revision={revision} />
    <span>{observing ? drawingStatus : '实时图解'}{blockCount ? ' · ' + blockCount + ' 个图块' : ''}</span>
  </> : undefined;
  return <article className="board-reading" data-style={style} data-preview={preview} data-round={round.id}>
    {delivered && <Result delivery={delivered.payload.delivery as Delivery} showFiles={Boolean(onSource)} />}
    {plan}
    {work && !plan && !(preview && !tools.length && (latestDiagram || pending)) && <section className="reading-progress" data-live={live} aria-label="任务进展">
      <header>
        <div className="reading-current">
          {writing && <span className="turn-status-dot is-pulse" aria-hidden="true" />}
          <strong>{activity || '任务进展'}</strong>
          {activeTool?.file && <code>{activeTool.file}</code>}
        </div>
        {stats.length > 0 && <span className="reading-stats">{stats.join(' · ')}</span>}
      </header>
      {!preview && !showLiveWorkboard && tools.length > 0 && <ToolDetails tools={tools} />}
    </section>}
    {todos?.length && !(latestDiagram?.scene?.kind === 'openui' && latestDiagram.scene.hasTodos) ? <ul className="reading-todos">{todos.map((t, i) =>
      <li key={i} data-state={t.status}>{t.title}</li>)}</ul> : null}
    {round.diff && !delivered && <strong className="reading-diff">本次工作树 · {round.diff}</strong>}

    {partial && !pending && <div className="reading-partial-notice">
      上次生成中断，已完成的图块可在「绘图轨迹」中查看
    </div>}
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
    ) : pending && !plan && !delivered ? (
      showLiveWorkboard && liveSummary ? (
        <LiveBoardProgress summary={liveSummary} revision={revision} writing={round.status === 'writing'} />
      ) : (
        <section className="reading-visual-loading" aria-live="polite">
          <EmptyDrawing busy label={observing ? drawingStatus : activity || '正在生成图解'} />
        </section>
      )
    ) : !plan && !delivered ? (
      answerBlock
    ) : null}

    {!preview && threadId && answer?.id && !live && (
      <EvolutionBar threadId={threadId} answerId={answer.id} refreshKey={revision} />
    )}
    {!displayText && !latestDiagram && !work && !plan && !evidence.length && !pending && <p>本轮没有公开回答。</p>}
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

function outcomeLabel(edit: ReadingEdit) {
  if (edit.archived) return '旧版图解已归档，可从原文重新生成';
  const isDiagram = edit.kind === 'diagram';
  const map: Record<string, string> = {
    provider_error: isDiagram ? '图解服务暂不可用，保留原文' : '排版服务暂不可用，保留原文',
    incomplete: edit.scene ? '生成中断，已保留完整图块' : '生成中断，未收到完整图块',
    rejected: '建议与当前画板冲突，已保留原内容',
    deferred: '定稿已就绪，等待确认',
    noop: '当前图解已完整',
    invalid_openui: '图解不完整或数据不匹配，保留原内容',
    invalid_json: isDiagram ? '图解格式不符，保留原文' : '格式不符，保留原文',
    timeout: '图解生成超时，保留原内容',
    pending: isDiagram ? '正在生成图解' : '排版中',
    applied: isDiagram ? '已生成图解' : '已按原文排版',
    stale: '来源变化，保留新版',
    cancelled: isDiagram ? '图解生成已停止' : '排版已停止',
    failed: isDiagram ? '图解未完成，保留原文' : '排版未完成，保留原文',
  };
  return map[edit.outcome] || edit.outcome;
}

function phaseLabel(edit: ReadingEdit) {
  if (edit.phase === 'manual') return '手动生成图解';
  if (edit.phase === 'final') return edit.kind === 'diagram' ? '最终图解' : '最终排版';
  return edit.kind === 'diagram' ? '阶段图解' : '阶段整理';
}

function Revision({ edit }: { edit: ReadingEdit }) {
  const [open, setOpen] = useState(false);
  return <details onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>{edit.outcome === 'incomplete' ? '查看已完成部分' : edit.kind === 'diagram' ? '回看本次图解' : '回看本次排版'}</summary>
    {open && <Formatted edit={edit}>{edit.texts?.join('\n\n') || edit.alt || ''}</Formatted>}
  </details>;
}

export function ReadingHistory({ round, onSource: _onSource }: { round: BoardRound; onSource?: Jump }) {
  const timeline = [...(round.attempts || []), ...(round.evidence || [])].flatMap(event => [
    { event, at: event.createdAt, edit: undefined as ReadingEdit | undefined },
    ...readingEdits(event).map(edit => ({ event, at: edit.at, edit })),
  ]).sort((a, b) => a.at - b.at);
  return <div className="board-detail-reading reading-history">
    {timeline.map(({ event: e, at, edit }) => {
      const turn = e.kind === 'agent_turn';
      const count = turn ? readingTools([e]).length : 0;
      return <section key={e.id + '/' + (edit ? edit.at : 'initial')}>
        <header><time>{time(at)}</time><strong>{edit ? outcomeLabel(edit) : turn
          ? '第 ' + ((round.attempts?.indexOf(e) ?? 0) + 1) + ' 次执行 · ' + attemptState(e) : label(e)}</strong></header>
        {edit ? <>
          <small>{phaseLabel(edit)} · {edit.model}{edit.alt ? ` · ${edit.alt}` : ''}{edit.detail ? ` · ${edit.detail}` : ''}</small>
          {edit.metrics && <small>{[
            edit.metrics.outputTokens != null && '输出 ' + edit.metrics.outputTokens + ' tokens',
            edit.metrics.maxTokens && '模型上限 ' + edit.metrics.maxTokens + ' tokens',
            edit.metrics.completedBlocks && '保留 ' + edit.metrics.completedBlocks + ' 个图块',
          ].filter(Boolean).join(' · ')}</small>}
          {edit.scene && <Revision edit={edit} />}
        </> : turn ? <>
          <p>{count} 次工具调用 · {e.payload.hasAnswer === false ? 0 : e.content.length} 字公开回答</p>
          {Array.isArray(e.payload.readingSnapshots) && <ol className="reading-snapshots">
            {e.payload.readingSnapshots.map((r, i) => {
              const summary = [time(r.at), r.tools + ' 次工具', r.chars + ' 字',
                r.tasks !== undefined && `完成 ${r.done} / ${r.tasks} 项`].filter(Boolean).join(' · ');
              return <li key={i}>{r.available && r.chars ? <details>
                <summary>{summary} · 回看</summary><Markdown codeChrome>{e.content.slice(0, r.chars)}</Markdown>
              </details> : <span>{summary} · 仅保留进度</span>}</li>;
            })}
          </ol>}
          {e.content && <details><summary>查看当次记录</summary><pre>{e.content}</pre></details>}
        </> : <p>{e.content}</p>}
      </section>;
    })}
    {!timeline.length && <p>等待第一条执行记录</p>}
  </div>;
}

export function ReadingOriginals({ events }: { events?: TeamThreadEvent[] }) {
  return <>{events?.map(e => <section key={e.id} data-original={e.id} tabIndex={-1} className="reading-original">
    <strong>{label(e)} · {time(e.createdAt)} {e.kind === 'agent_turn' && attemptState(e)}</strong>
    <Markdown codeChrome>{e.content}</Markdown>
    {Boolean(e.payload.delivery) && <Result delivery={e.payload.delivery as Delivery} />}
  </section>)}</>;
}


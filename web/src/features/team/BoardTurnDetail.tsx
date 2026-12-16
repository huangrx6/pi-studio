import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight, FileCode2, History, Maximize2, Minimize2, X } from 'lucide-react';
import { Markdown } from '../../shared/markdown/Markdown';
import { Select } from '../../shared/ui/Select';
import { HintButton } from '../../shared/ui/HintButton';
import { useModalDialog } from '../../shared/ui/useModalDialog';
import { TurnWhiteboard } from './TurnWhiteboard';
import { BoardReading, ReadingHistory, ReadingOriginals } from './BoardReading';
import { formatDisambiguatedFilePills, isReadingDiagramPending, latestReadingDiagram } from './board-reading';
import { BoardImages } from './BoardTools';
import { BoardDiagramViewport } from './BoardDiagramViewport';
import { partitionRoomTraceSteps, TeamWorkstreamBlock, type RoomToolCallItem, type RoomTraceStep } from './TeamTraceBlocks';
import { BOARD_DETAIL_VIEW_ORDER, type BoardDetailView } from './board-detail-view';
import { drawingNotice, type BoardRound } from './board';
import { layoutCardScene } from './board-card-layout';
import type { BoardCanvasScene, BoardCardActionEvent, BoardHtmlCard, BoardWidget } from './board-v2';
import type { BoardDrawingRecord, BoardFileRef, TeamThreadEvent } from '../../types/team';

function formatTurnDuration(ms?: unknown): string {
  const n = typeof ms === 'number' && Number.isFinite(ms) ? ms : 0;
  if (n <= 0) return '';
  if (n < 1000) return `${Math.round(n)}ms`;
  if (n < 60_000) return `${(n / 1000).toFixed(1)}s`;
  const m = Math.floor(n / 60_000);
  const s = Math.round((n % 60_000) / 1000);
  return `${m}m ${s}s`;
}

type CardFileItem = BoardFileRef & { removable?: boolean };

const statusLabels: Record<BoardRound['status'], string> = {
  preparing: '正在准备', submitted: '已提交', thinking: '正在思考', working: '正在执行',
  writing: '正在整理回复', running: '正在处理', answered: '已回复', failed: '执行失败',
  stopped: '已停止', interrupted: '已中断', cancelled: '已取消', empty: '本轮没有可绘制的回复',
};

const views: Record<BoardDetailView, string> = { diagram: '图解', trace: '绘图轨迹', full: '对话原文' };
type View = BoardDetailView;
type Scene = BoardCanvasScene | BoardWidget | BoardHtmlCard;
function modeName(scene?: Scene | null) {
  if (scene?.kind === 'html') return 'HTML 图解';
  return scene?.kind === 'widget' ? '交互演示' : scene?.imageSlot ? '插画' : '手绘图解';
}

function timeLabel(ms?: number) {
  return ms ? new Date(ms).toLocaleString('zh-CN', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }) : '';
}

function summarizeHtmlScene(html: string): { headings: string[]; hasSvg: boolean; bytes: number } {
  const headings: string[] = [];
  for (const match of html.matchAll(/<h[1-4]\b[^>]*>([\s\S]*?)<\/h[1-4]>/gi)) {
    const clean = match[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (clean && !headings.includes(clean)) headings.push(clean);
  }
  return {
    headings: headings.slice(0, 8),
    hasSvg: /<svg\b/i.test(html),
    bytes: html.length,
  };
}

function DrawingTranscript({ round, record, active, live }: {
  round: BoardRound; record?: BoardDrawingRecord; active: boolean; live: boolean;
}) {
  const drawing = round.drawing;
  const progress = active ? drawing?.drawingProgress : undefined;
  const trace = record?.trace || (active ? drawing?.trace : undefined);
  const scene = progress?.preview || record?.scene || drawing?.scene;
  const notice = active ? drawingNotice(drawing) : '';
  const busy = active && (live || drawing?.drawingStatus === 'generating');
  const thinking = progress?.thinkingTail || (!busy && trace?.thinking) || '';
  const output = progress?.textTail || (!busy && record?.output) || '';
  const elements = scene?.kind === 'canvas' ? scene.elements : [];
  const boxes = elements.filter(el => el.kind === 'box');
  const arrows = elements.filter(el => el.kind === 'arrow');
  const labels = new Map(boxes.map(el => [el.id, el.label]));
  const htmlInfo = scene?.kind === 'html' ? summarizeHtmlScene(scene.html) : null;
  const meta = [
    scene && modeName(scene),
    progress?.model || trace?.model,
    !busy && formatTurnDuration(trace?.durationMs),
    !busy && timeLabel(trace?.completedAt),
  ].filter(Boolean);

  return <div className="board-detail-reading drawing-transcript">
    <div className="drawing-record-head">
      <strong>{busy ? '正在生成图解' : notice || scene?.alt || '本轮没有保存绘图记录'}</strong>
      {meta.length > 0 && (
        <div className="drawing-record-meta">
          {meta.map((item, i) => <span key={i}>{item}</span>)}
        </div>
      )}
    </div>

    {round.prompt && (
      <section className="drawing-record-step">
        <h3>主题</h3>
        <p className="drawing-record-prompt">{round.prompt}</p>
      </section>
    )}

    {scene?.kind === 'canvas' && scene.imageSlot && (
      <section className="drawing-record-step">
        <h3>插画提示词</h3>
        <p>{scene.imageSlot.prompt}</p>
      </section>
    )}

    {scene && (
      <section className="drawing-record-step">
        <h3>生成结果</h3>
        {boxes.length > 0 ? (
          <details open={boxes.length <= 6}>
            <summary>
              <ChevronRight aria-hidden size={14} />
              <span>图解结构</span>
              <small>{boxes.length} 个节点 · {arrows.length} 条连线</small>
            </summary>
            <ol>
              {boxes.map(box => <li key={box.id}>
                <strong>{box.label}</strong>{box.detail && <span>{box.detail}</span>}
                {arrows.filter(a => a.fromId === box.id && a.toId && labels.has(a.toId)).map(a =>
                  <small key={a.id}>{a.label} → {labels.get(a.toId!)}</small>)}
              </li>)}
            </ol>
          </details>
        ) : htmlInfo ? (
          <div className="drawing-record-summary">
            <div className="drawing-record-badges">
              <span>{htmlInfo.hasSvg ? 'HTML + SVG 图解' : 'HTML 视觉图解'}</span>
              <span>约 {(htmlInfo.bytes / 1024).toFixed(1)} KB</span>
              {htmlInfo.headings.length > 0 && <span>{htmlInfo.headings.length} 个分区</span>}
            </div>
            {htmlInfo.headings.length > 0 && (
              <ul className="drawing-record-sections">
                {htmlInfo.headings.map((h, i) => <li key={i}>{h}</li>)}
              </ul>
            )}
          </div>
        ) : (
          <p>{scene.alt}</p>
        )}
      </section>
    )}

    {thinking && (
      <section className="drawing-record-step">
        <details open={busy}>
          <summary>
            <ChevronRight aria-hidden size={14} />
            <span>构图推理记录</span>
            <small>{(progress?.thinkingChars || trace?.thinkingChars || thinking.length).toLocaleString()} 字</small>
          </summary>
          {(progress?.thinkingChars || trace?.thinkingChars || 0) > thinking.length && (
            <small className="drawing-record-note">仅保留保存的末段推理内容</small>
          )}
          <pre className="drawing-record-log">{thinking}</pre>
        </details>
      </section>
    )}

    {output ? (
      <section className="drawing-record-step">
        <details open={busy}>
          <summary>
            <ChevronRight aria-hidden size={14} />
            <span>{busy ? '最新生成片段' : '原始输出'}</span>
            <small>{output.length.toLocaleString()} 字</small>
          </summary>
          <pre className="drawing-record-log">{output}</pre>
        </details>
      </section>
    ) : !busy && !thinking && !scene && (
      <p className="board-detail-empty">此版本未保存绘图过程记录。</p>
    )}
  </div>;
}

export function BoardTurnDetail({
  title, plan, round, turnEvent, threadId, cwd, live, explicitFiles, extractedPaths, images, scene, fallback,
  selectedId, onSelect, onCardAction, onQuoteElement, onOpenFile, onRemoveFile, onRegenerate, regenerating = false, close, children, footer, initialView,
}: {
  title: string;
  plan?: ReactNode;
  round: BoardRound;
  turnEvent?: TeamThreadEvent;
  threadId: string;
  cwd?: string;
  live: boolean;
  explicitFiles: CardFileItem[];
  extractedPaths: string[];
  images: Record<string, string>;
  scene?: Scene;
  fallback?: BoardCanvasScene;
  selectedId?: string;
  onSelect: (id: string, label: string) => void;
  onCardAction?: (event: BoardCardActionEvent) => void;
  onQuoteElement?: (id: string, label: string) => void;
  onOpenFile?: (path: string) => void;
  onRemoveFile: (path: string) => Promise<void>;
  onRegenerate?: () => void;
  regenerating?: boolean;
  close: () => void;
  children?: ReactNode;
  footer?: ReactNode | ((close: () => void) => ReactNode);
  initialView: View;
}) {
  const { dialogRef, onKeyDown } = useModalDialog();
  const [view, setView] = useState<View>(initialView);
  const [fullscreen, setFullscreen] = useState(false);
  const id = useId();
  const jump = (eventId: string) => {
    setView('full');
    requestAnimationFrame(() => {
      const dest = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('[data-original]') || [])
        .find(el => el.dataset.original === eventId);
      dest?.scrollIntoView({ block: 'start' });
      dest?.focus({ preventScroll: true });
    });
  };
  const [records, setRecords] = useState<BoardDrawingRecord[]>([]);
  const [selected, setSelected] = useState('');
  const revision = round.drawing?.revisionId;
  useEffect(() => {
    if (!round.turnId || !revision || live || !window.piApi?.teamBoardHistory) return;
    let disposed = false;
    void window.piApi.teamBoardHistory(threadId, round.turnId)
      .then(list => { if (!disposed) setRecords(list); })
      .catch(() => { if (!disposed) setRecords([]); });
    return () => { disposed = true; };
  }, [threadId, round.turnId, revision, live, round.drawing?.imageStatus]);
  const record = records.find(r => r.revisionId === (selected || revision));
  const active = !record || record.revisionId === revision;
  const visible = useMemo(() => active || !record ? scene
    : record.scene.kind === 'canvas' ? layoutCardScene(record.scene) : record.scene, [scene, active, record]);
  const latestReading = latestReadingDiagram(round.attempts?.at(-1));
  const preferOpenUI = active && latestReading?.scene?.kind === 'openui';
  const drawingActive = regenerating
    || isReadingDiagramPending(round.attempts?.at(-1))
    || round.drawing?.drawingStatus === 'generating'
    || round.drawing?.imageStatus === 'generating';
  const busy = live || drawingActive;
  const fullPrompt = round.prompt?.trim() || title;
  const payload = turnEvent?.payload;
  const modelRaw = typeof payload?.model === 'string' ? payload.model.trim() : '';
  const modelLabel = modelRaw ? (modelRaw.split('/').pop() || modelRaw) : '';
  const durationLabel = formatTurnDuration(payload?.durationMs);
  const thinking = typeof payload?.thinking === 'string' ? payload.thinking : '';
  const rawToolCalls = Array.isArray(payload?.toolCalls) ? (payload.toolCalls as Array<{
    id: string;
    name: string;
    summary: string;
    arguments?: Record<string, unknown>;
    patch?: string;
    status: string;
    output?: string;
  }>) : [];
  const toolCalls: RoomToolCallItem[] = rawToolCalls.map((item) => ({
    id: item.id,
    name: item.name,
    summary: item.summary,
    arguments: item.arguments,
    patch: item.patch,
    output: item.output,
    status: item.status === 'done' || item.status === 'completed'
      ? 'completed'
      : item.status === 'error' || item.status === 'failed'
        ? 'failed'
        : 'running',
  }));
  const rawSteps = Array.isArray(payload?.steps) ? (payload.steps as RoomTraceStep[]) : undefined;
  const { processSteps, trailingText } = partitionRoomTraceSteps(rawSteps, round.source, { settled: !live });
  const hasTrace = Boolean(
    thinking.trim()
    || toolCalls.length > 0
    || processSteps.length > 0,
  );
  const answerText = (
    Boolean(payload?.error) || (rawSteps?.some(s => s.kind === 'text' && !s.id) && !live)
      ? round.source
      : trailingText
  ).trim();
  const mentionedFiles = useMemo(() => formatDisambiguatedFilePills(extractedPaths), [extractedPaths]);

  return createPortal(
    <dialog ref={dialogRef} className="board-modal board-detail-modal" aria-label={title}
      data-fullscreen={fullscreen || undefined}
      onKeyDown={onKeyDown} onContextMenu={e => e.stopPropagation()}
      onDoubleClick={e => e.stopPropagation()}
      onClick={e => { e.stopPropagation(); if (e.target === e.currentTarget) close(); }}
      onCancel={e => { e.preventDefault(); if (fullscreen) setFullscreen(false); else close(); }}>
      <div className="board-detail-shell">
        <header className="board-detail-header">
          <strong className="board-detail-title" title={fullPrompt}>{title}</strong>
          {drawingActive && (
            <span className="turn-status-badge" data-tone="running" role="status" aria-live="polite">
              <span className="turn-status-dot is-pulse" aria-hidden="true" />
              <span>{round.drawing?.imageStatus === 'generating' ? '生成配图中' : '生成图解中'}</span>
            </span>
          )}
          {view !== 'full' && records.length > 1 && (
            <Select className="board-revisions" label="绘图历史" leadingIcon={<History size={14} />}
              value={active ? '' : selected} onChange={setSelected}
              options={[
                { value: '', label: '当前版本', description: modeName(scene) },
                ...records.filter(r => r.revisionId !== revision).map(r => ({
                  value: r.revisionId, label: modeName(r.scene) + ' · ' + (timeLabel(r.trace?.completedAt) || '历史版本'),
                  description: r.trace?.model,
                })),
              ]} />
          )}
          <div className="board-detail-view-tabs" role="tablist" aria-label="本轮内容">
            {BOARD_DETAIL_VIEW_ORDER.map(key => <button key={key} type="button" role="tab"
              aria-selected={view === key} tabIndex={view === key ? 0 : -1}
              id={id + key} aria-controls={id + key + '-panel'} onClick={() => setView(key)}
              onKeyDown={e => {
                if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
                e.preventDefault();
                const tabs = Array.from(e.currentTarget.parentElement!.querySelectorAll('button'));
                const tab = tabs[(tabs.indexOf(e.currentTarget) + (e.key === 'ArrowLeft' ? -1 : 1) + tabs.length) % tabs.length];
                tab.focus();
                tab.click();
              }}>{views[key]}</button>)}
          </div>
          <div className="board-detail-actions">
            <button
              type="button"
              className="board-detail-icon-btn board-detail-fullscreen"
              aria-label={fullscreen ? '退出全屏' : '全屏'}
              title={fullscreen ? '退出全屏' : '全屏'}
              aria-pressed={fullscreen}
              onClick={() => setFullscreen(v => !v)}
            >
              {fullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            </button>
            <button type="button" className="board-detail-icon-btn board-detail-close" aria-label="关闭" title="关闭" onClick={close}>
              <X size={17} />
            </button>
          </div>
        </header>
        <div hidden={view !== 'diagram'} role="tabpanel" id={id + 'diagram-panel'} aria-labelledby={id + 'diagram'}
          className="board-detail-body" data-view="diagram">
          {(!visible || preferOpenUI) ? <TurnWhiteboard
            key={round.turnId || round.id}
            threadId={threadId}
            answerId={round.turnId}
            hasDiagram={Boolean(latestReading)}
            generating={drawingActive}
            onRegenerate={!live && !drawingActive ? onRegenerate : undefined}
          >
            <BoardReading
              threadId={threadId}
              images={images}
              round={round}
              live={live}
              plan={plan}
              cardState={active ? round.drawing?.cardState : undefined}
              onSource={jump}
              onOpenFile={onOpenFile ? (path) => { close(); onOpenFile(path); } : undefined}
              onCardAction={active && onCardAction ? (ev) => {
                if (ev.action === 'branch' || ev.action === 'quote') close();
                onCardAction(ev);
              } : undefined}
              onRegenerate={onRegenerate}
              regenerating={regenerating}
            />
          </TurnWhiteboard>
            : <div className="board-detail-diagram-stage">
            <BoardDiagramViewport
              key={selected || revision || visible.kind}
              scene={visible.kind === 'canvas' ? visible : undefined}
              widget={visible.kind === 'widget' ? visible : undefined}
              htmlCard={visible.kind === 'html' ? visible : undefined}
              cardState={active ? round.drawing?.cardState : undefined}
              fallback={active ? fallback : undefined}
              images={images}
              live={active && busy}
              selectedId={active ? selectedId : undefined}
              onSelect={active ? onSelect : () => {}}
              onCardAction={active && onCardAction ? (ev) => {
                if (ev.action === 'branch' || ev.action === 'quote') close();
                onCardAction(ev);
              } : undefined}
              onQuoteElement={active && onQuoteElement ? (elementId, label) => { close(); onQuoteElement(elementId, label); } : undefined}
            />
          </div>}
        </div>
        <div hidden={view !== 'trace'} role="tabpanel" id={id + 'trace-panel'} aria-labelledby={id + 'trace'}
          className="board-detail-body" data-view="trace" key={selected}>
          {view === 'trace' && ((!round.drawing?.scene || preferOpenUI) ? <ReadingHistory round={round} onSource={jump} />
            : <DrawingTranscript round={round} record={record} active={active} live={live} />)}
        </div>
        <div hidden={view !== 'full'} role="tabpanel" id={id + 'full-panel'} aria-labelledby={id + 'full'}
          className="board-detail-body" data-view="full">
          <div className="board-detail-reading">
            <section className="board-detail-prompt" aria-label="提问内容">
              <span className="board-detail-section-label">提问</span>
              <p>{fullPrompt}</p>
            </section>
            <ReadingOriginals events={round.attempts?.slice(0, -1)} />
            {children}
            <div className="board-detail-meta" data-original={round.turnId} tabIndex={-1}>
              {[modelLabel, durationLabel, live || round.status !== 'answered' ? statusLabels[round.status] : ''].filter(Boolean).join(' · ')}
            </div>
            {hasTrace && (
              <section className="board-detail-trace" aria-label="思考与工具执行过程">
                <TeamWorkstreamBlock
                  steps={processSteps}
                  thinking={thinking}
                  toolCalls={toolCalls}
                  isStreaming={live}
                  hasText={Boolean(answerText)}
                  cwd={cwd}
                />
              </section>
            )}

            {answerText ? (
              <section className="board-detail-answer" aria-label="完整回答">
                <Markdown codeChrome streaming={live}>{answerText}</Markdown>
              </section>
            ) : !live && !hasTrace && (
              <div className="board-detail-empty">{statusLabels[round.status]}</div>
            )}

            <ReadingOriginals events={round.evidence} />
            <BoardImages
              threadId={threadId}
              cwd={cwd}
              round={round}
              images={images}
              files={explicitFiles}
              onOpenFile={path => { close(); onOpenFile?.(path); }}
              onRemoveFile={onRemoveFile}
              portalRoot={dialogRef.current}
            />

            {typeof footer === 'function' ? footer(close) : footer}

            {mentionedFiles.length > 0 && onOpenFile && (
              <section className="board-detail-files" aria-label="回答提及的文件">
                <span className="board-detail-section-label">回答中提及的文件</span>
                <div className="board-files">
                  {mentionedFiles.map(({ path, label }) => (
                    <HintButton
                      key={path}
                      hint={path}
                      placement="above"
                      className="board-file-pill"
                      onClick={() => { close(); onOpenFile(path); }}
                    >
                      <FileCode2 size={13} aria-hidden="true" />
                      <span>{label}</span>
                    </HintButton>
                  ))}
                </div>
              </section>
            )}
          </div>
        </div>
      </div>
    </dialog>,
    document.body,
  );
}

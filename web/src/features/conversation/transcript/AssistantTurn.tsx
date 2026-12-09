import { memo, useContext, useMemo, useRef } from 'react';
import { Activity, ChevronRight, CirclePause, History, RotateCw } from 'lucide-react';
import { Markdown } from '../../../shared/markdown/Markdown';
import { MarkdownActions, MarkdownImageRenderer } from '../../../shared/markdown/markdown-actions';
import type { StepCollapse, StepDisplay } from '../../../shared/lib/preferences';
import type { ChatMessage, RequestTrace, TodoDetails, TurnDiff, TurnDiffFile } from '../../../types/chat-types';
import type { ContinueReason } from '../../../types/durable-types';
import { ConversationError } from './ConversationError';
import { ConversationMarkdownImage } from './ConversationMarkdownImage';
import { ConversationImageGallery } from './ConversationImageGallery';
import { FileChangeSummary } from '../diff-and-trace/FileChangeSummary';
import { buildChangeReview, collectFileChanges, sameChangePath } from '../diff-and-trace/file-changes';
import { formatTime } from './message-content';
import { MessageActions } from './MessageActions';
import { NarrativeLiveStatus, NarrativeProcessJournal, NarrativeWorkstream } from './NarrativeWorkstream';
import { TurnTaskChecklist } from '../tasks/TurnTaskChecklist';
import { extractTurnTodo, resolveLiveActivityLabel } from '../tasks/turn-todo';
import {
  buildNarrativeBlocks,
  collectTurnFilePaths,
  computeTurnTiming,
  formatTurnDuration,
  partitionTurnNarrativeBlocks,
  resolveTurnFilePath,
} from './narrative-stream-model.ts';
import { buildTurnContent, partitionAssistantAttempts, type BuiltTurnContent } from './turn-content';
import { WebSources } from './WebSources';
import '../styles/execution-trace.css';

type AssistantTurnViewProps = {
  messages: ChatMessage[];
  toolResults: Map<string, ChatMessage>;
  requestTraces?: RequestTrace[];
  startedAt?: number;
  runStartedAt?: number;
  busy: boolean;
  id?: string;
  turnError?: string;
  retry?: { attempt: number; maxAttempts: number; errorMessage?: string };
  canContinue?: boolean;
  continueReason?: ContinueReason;
  continuing?: boolean;
  continueLabel?: string;
  onContinue?: () => void;
  stepDisplay?: StepDisplay;
  stepCollapse?: StepCollapse;
  showCodeView?: boolean;
  cwd?: string;
  /** 本轮 Git 快照；比工具参数更完整，包含 bash/脚本产生的改动。 */
  gitDiff?: TurnDiff;
  /** 当前活跃会话的任务快照（仅流式尾部轮次传入，用于零延迟回退与目标联动）。 */
  liveTodo?: TodoDetails;
  onUndo?: (at: number) => Promise<void>;
  onOpenDiff?: (file: TurnDiffFile | undefined, turn: TurnDiff) => void;
  onOpenGit?: () => void;
  onOpenFile?: (path: string) => void;
  onOpenTurnRequests?: (info: { taskIds: string[]; fromAt?: number; toAt?: number; fallbackTraces?: RequestTrace[] }) => void;
};

function AssistantTurnViewComponent({
  messages,
  toolResults,
  requestTraces = [],
  startedAt,
  runStartedAt,
  busy,
  id,
  turnError,
  retry,
  canContinue = false,
  continueReason,
  continuing = false,
  continueLabel,
  onContinue,
  stepDisplay = 'standard',
  stepCollapse = 'after-answer',
  showCodeView = false,
  cwd,
  gitDiff,
  liveTodo,
  onUndo,
  onOpenDiff,
  onOpenGit,
  onOpenFile,
  onOpenTurnRequests,
}: AssistantTurnViewProps) {
  const live = Boolean(retry) || busy;
  const { activeMessages, supersededAttempts } = useMemo(
    () => partitionAssistantAttempts(messages),
    [messages],
  );
  // 只看本轮最后一条助手消息：压缩/重试产生的中间失败不应盖住后面的成功输出。
  const latest = activeMessages.at(-1);
  const error = !live ? turnError || latest?.errorMessage : undefined;
  const interrupted = !live && (
    latest?.stopReason === 'aborted'
    || continueReason === 'aborted'
    || Boolean(error && /aborted/i.test(error))
  );
  const failed = Boolean(error) && !interrupted;
  const canResumeTurn = !live && canContinue && Boolean(onContinue);
  const hasCompletedTools = activeMessages.some((message) => message.stopReason === 'toolUse');
  const primaryContinueText = continueLabel || (failed ? '重试本步' : hasCompletedTools ? '从断点继续' : '重新生成本步');
  const continueTooltip = failed
    ? '基于当前上下文重新请求本步回答'
    : hasCompletedTools
      ? '保留已完成的工具步骤，从当前断点继续生成'
      : '基于当前上下文重新生成本步回答（不重复发送消息）';
  const continuingLabel = hasCompletedTools ? '正在继续…' : '正在生成…';

  const builtRef = useRef<BuiltTurnContent | null>(null);
  const built = buildTurnContent(activeMessages, toolResults, live, builtRef.current);
  builtRef.current = built;
  const { segments, answerText, sources } = built;

  const blocks = useMemo(() => buildNarrativeBlocks(segments), [segments]);
  const partitioned = useMemo(() => partitionTurnNarrativeBlocks(blocks), [blocks]);
  const turnTodo = useMemo(
    () => extractTurnTodo(activeMessages, toolResults, live, live ? liveTodo : undefined),
    [activeMessages, toolResults, live, liveTodo],
  );
  const liveActivityLabel = useMemo(
    () => (live ? resolveLiveActivityLabel({ retry, blocks, toolResults, todo: turnTodo }) : undefined),
    [live, retry, blocks, toolResults, turnTodo],
  );
  const parentMarkdownActions = useContext(MarkdownActions);
  const turnFilePaths = useMemo(() => collectTurnFilePaths(activeMessages, gitDiff), [activeMessages, gitDiff]);
  const turnMarkdownActions = useMemo(() => ({
    ...parentMarkdownActions,
    cwd: cwd || parentMarkdownActions.cwd,
    openFile: onOpenFile || parentMarkdownActions.openFile,
    resolvePath: (token: string) => (
      resolveTurnFilePath(token, turnFilePaths, cwd || parentMarkdownActions.cwd)
      ?? parentMarkdownActions.resolvePath?.(token)
    ),
  }), [cwd, onOpenFile, parentMarkdownActions, turnFilePaths]);
  const codeFiles = showCodeView && !live ? collectFileChanges(activeMessages, toolResults, cwd) : [];
  const turnDiff = showCodeView && !live ? gitDiff : undefined;

  function handleOpenChangeDiff(filePath?: string) {
    if (onOpenDiff) {
      const turnAt = gitDiff?.at || activeMessages.at(-1)?.timestamp || 0;
      const toolChanges = collectFileChanges(activeMessages, toolResults, cwd);
      const { review } = buildChangeReview(gitDiff, toolChanges, turnAt, activeMessages[0]?.sourceIndex);
      if (review.files.length) {
        const matched = filePath ? review.files.find(file => sameChangePath(file, { path: filePath })) : undefined;
        onOpenDiff(matched, review);
        return;
      }
    }
    onOpenGit?.();
  }

  const { startMs, endMs, durationMs, priorActiveMs, liveStartMs } = useMemo(
    () => computeTurnTiming(activeMessages, toolResults, requestTraces, startedAt, { live, runStartedAt }),
    [activeMessages, live, requestTraces, runStartedAt, startedAt, toolResults],
  );
  const durationLabel = durationMs !== undefined ? formatTurnDuration(durationMs) : '';
  const headerTimeLabel = !live ? durationLabel || (latest?.timestamp ? formatTime(latest.timestamp) : '') : '';
  const headerTimeTitle = endMs
    ? new Date(endMs).toLocaleString('zh-CN')
    : latest?.timestamp
      ? new Date(latest.timestamp).toLocaleString('zh-CN')
      : undefined;

  return <div id={id} className={`assistant-turn ${live ? 'is-live' : ''} ${retry ? 'is-retrying' : ''} ${failed ? 'has-error' : ''} is-steps-${stepDisplay}`}>
    <div className="assistant-turn-rail" aria-hidden="true"><span className="assistant-orb"><span className="pi-mark" /></span></div>
    <div className="assistant-turn-main">
      <div className="assistant-turn-head">
        <span className="assistant-turn-name">Pi</span>
        {headerTimeLabel && <time title={headerTimeTitle}>{headerTimeLabel}</time>}
      </div>

      <MarkdownActions.Provider value={turnMarkdownActions}>
      <MarkdownImageRenderer.Provider value={ConversationMarkdownImage}>
        {supersededAttempts.length > 0 && (
          <details className="assistant-superseded-attempt">
            <summary className="assistant-superseded-summary">
              <span className="assistant-superseded-icon" aria-hidden="true">
                <History />
              </span>
              <span className="assistant-superseded-title">
                {supersededAttempts.every(item => item.stopReason === 'error')
                  ? '已失败的尝试'
                  : '已中断的尝试'}
                {supersededAttempts.length > 1 ? ` · ${supersededAttempts.length} 次` : ''}
              </span>
              <ChevronRight className="assistant-superseded-chevron" aria-hidden="true" />
            </summary>
            <div className="assistant-superseded-list">
              {supersededAttempts.map((attempt, index) => (
                <div className="assistant-superseded-item" key={attempt.key}>
                  {supersededAttempts.length > 1 && (
                    <div className="assistant-superseded-meta">
                      第 {index + 1} 次尝试{attempt.stopReason === 'error' ? ' · 失败' : ' · 已中断'}
                    </div>
                  )}
                  {attempt.text && (
                    <div className="assistant-superseded-text">
                      <Markdown>{attempt.text}</Markdown>
                    </div>
                  )}
                  {attempt.thinking.length > 0 && (
                    <details className="assistant-superseded-thinking">
                      <summary className="assistant-superseded-thinking-summary">
                        <span>思考过程</span>
                        <ChevronRight className="assistant-superseded-chevron" aria-hidden="true" />
                      </summary>
                      <div className="assistant-superseded-thinking-body">
                        <Markdown>{attempt.thinking.join('\n\n')}</Markdown>
                      </div>
                    </details>
                  )}
                </div>
              ))}
            </div>
          </details>
        )}
        {partitioned.useProcessJournal ? (
          <>
            <NarrativeProcessJournal
              blocks={partitioned.processBlocks}
              results={toolResults}
              cwd={cwd}
              live={live}
              hasFinalAnswer={partitioned.hasFinalAnswer}
              density={stepDisplay}
              policy={stepCollapse}
              onOpenFile={onOpenFile}
              onOpenChangeDiff={onOpenDiff || onOpenGit ? handleOpenChangeDiff : undefined}
            />
            {partitioned.processImages.map((imageBlock) => (
              <ConversationImageGallery key={imageBlock.key} images={imageBlock.images} />
            ))}
            {partitioned.trailingBlocks.map((block, index) => {
              const isTail = index === partitioned.trailingBlocks.length - 1;
              if (block.kind === 'images') {
                return <ConversationImageGallery key={block.key} images={block.images} />;
              }
              if (block.kind !== 'text') return null;
              return (
                <div
                  className="assistant-response has-preceding-activity is-final-answer"
                  key={block.key}
                >
                  <Markdown streaming={live && isTail}>{block.text}</Markdown>
                </div>
              );
            })}
          </>
        ) : (
          blocks.map((block, index) => {
            const isTail = index === blocks.length - 1;
            const prevWasWork = index > 0 && blocks[index - 1].kind === 'work';
            const hasFollowingWork = blocks.slice(index + 1).some((item) => item.kind === 'work');
            if (block.kind === 'work') {
              return (
                <NarrativeWorkstream
                  key={block.key}
                  entries={block.entries}
                  results={toolResults}
                  toolImages={block.toolImages}
                  cwd={cwd}
                  live={live && (isTail || block.entries.some((entry) => entry.live))}
                  density={stepDisplay}
                  policy={stepCollapse}
                  onOpenFile={onOpenFile}
                  onOpenChangeDiff={onOpenDiff || onOpenGit ? handleOpenChangeDiff : undefined}
                />
              );
            }
            if (block.kind === 'images') {
              return <ConversationImageGallery key={block.key} images={block.images} />;
            }
            const isNarration = hasFollowingWork;
            const isWorkThread = isNarration && prevWasWork;
            const isFinalAnswer = prevWasWork && !hasFollowingWork;
            return (
              <div
                className={`assistant-response${prevWasWork ? ' has-preceding-activity' : ''}${isNarration ? ' is-narration' : ''}${isWorkThread ? ' is-work-thread' : ''}${isFinalAnswer ? ' is-final-answer' : ''}`}
                key={block.key}
              >
                <Markdown streaming={live && isTail}>{block.text}</Markdown>
              </div>
            );
          })
        )}
      </MarkdownImageRenderer.Provider>
      </MarkdownActions.Provider>

      {/* 失败卡片只在非 live 时出现，避免自动重试过程中闪错误。 */}
      {!live && (interrupted || (!failed && canResumeTurn)) && (
        <div className="assistant-interrupted" role="status">
          <span className="assistant-interrupted-label">
            <CirclePause className="assistant-interrupted-icon" aria-hidden="true" />
            <span>
              {interrupted
                ? (activeMessages.length > 0 ? '本轮已中断' : '本轮已中断，尚未生成回答')
                : '本轮尚未完成'}
            </span>
          </span>
          {canResumeTurn && (
            <>
              <span className="assistant-interrupted-sep" aria-hidden="true">·</span>
              <button
                type="button"
                className="assistant-continue-button"
                disabled={continuing}
                aria-busy={continuing || undefined}
                title={continueTooltip}
                onClick={onContinue}
              >
                <RotateCw className={continuing ? 'spin' : undefined} aria-hidden="true" />
                <span>{continuing ? continuingLabel : primaryContinueText}</span>
              </button>
            </>
          )}
        </div>
      )}
      {!live && failed && error && (
        <ConversationError
          className="assistant-error"
          message={error}
          actionLabel={canResumeTurn ? primaryContinueText : undefined}
          actionBusy={continuing}
          actionBusyLabel={continuingLabel}
          onAction={canResumeTurn ? onContinue : undefined}
          announce={false}
        />
      )}
      {(codeFiles.length > 0 || (turnDiff?.files.length ?? 0) > 0) && (
        <FileChangeSummary
          key={turnDiff?.at}
          onUndo={onUndo}
          files={codeFiles}
          gitDiff={turnDiff}
          onOpenDiff={onOpenDiff && ((file, turn) => onOpenDiff(file, { ...turn, at: turn.at || activeMessages.at(-1)?.timestamp || 0, sourceEntry: activeMessages[0]?.sourceIndex }))}
          onOpenFile={onOpenFile}
        />
      )}
      {live && turnTodo && <TurnTaskChecklist details={turnTodo} live />}
      {/* 流式输出期间底部仅显示运行状态条；本轮定稿后才一次性呈现操作栏、网页来源与请求详情入口，避免流式过程中底部跳动。 */}
      {!live && (() => {
        const turnTaskIds = [...new Set([
          ...activeMessages.map((m) => m.taskId).filter((v): v is string => Boolean(v)),
          ...(requestTraces || []).map((t) => t.taskId).filter((v): v is string => Boolean(v)),
        ])];
        const canInspectRequests = Boolean(
          onOpenTurnRequests && (turnTaskIds.length > 0 || (requestTraces?.length ?? 0) > 0 || activeMessages.length > 0 || failed),
        );
        const requestCountHint = requestTraces?.length
          ? `查看本轮请求详情（${requestTraces.length} 次调用${durationLabel ? ` · ${durationLabel}` : ''}）`
          : `查看本轮请求详情${durationLabel ? `（${durationLabel}）` : ''}`;
        return (
          <MessageActions text={answerText} time={latest?.timestamp} label="复制回答">
            {sources.length > 0 && <WebSources sources={sources} />}
            {canInspectRequests && (
              <button
                type="button"
                className="message-action"
                aria-label="查看本轮请求详情"
                title={requestCountHint}
                onClick={() => onOpenTurnRequests?.({
                  taskIds: turnTaskIds,
                  fromAt: startMs ?? startedAt ?? activeMessages[0]?.timestamp,
                  toAt: endMs ?? latest?.timestamp ?? Date.now(),
                  fallbackTraces: requestTraces,
                })}
              >
                <Activity aria-hidden="true" />
              </button>
            )}
          </MessageActions>
        );
      })()}
      {live && <NarrativeLiveStatus startedAt={liveStartMs} priorActiveMs={priorActiveMs} retry={retry} label={liveActivityLabel} />}
    </div>
  </div>;
}

function sameMessageSequence(previous: ChatMessage[], next: ChatMessage[]): boolean {
  return previous.length === next.length && previous.every((message, index) => message === next[index]);
}

function sameRelevantToolResults(previous: Map<string, ChatMessage>, next: Map<string, ChatMessage>, messages: ChatMessage[]): boolean {
  for (const message of messages) {
    for (const block of message.content) {
      if (block.type === 'toolCall' && previous.get(block.id) !== next.get(block.id)) return false;
    }
  }
  return true;
}

function sameAssistantTurnViewProps(previous: AssistantTurnViewProps, next: AssistantTurnViewProps): boolean {
  return previous.busy === next.busy
    && previous.id === next.id
    && previous.startedAt === next.startedAt
    && previous.runStartedAt === next.runStartedAt
    && previous.turnError === next.turnError
    && previous.canContinue === next.canContinue
    && previous.continueReason === next.continueReason
    && previous.continuing === next.continuing
    && previous.continueLabel === next.continueLabel
    && previous.onContinue === next.onContinue
    && previous.stepDisplay === next.stepDisplay
    && previous.stepCollapse === next.stepCollapse
    && previous.showCodeView === next.showCodeView
    && previous.cwd === next.cwd
    && previous.onUndo === next.onUndo
    && previous.gitDiff === next.gitDiff
    && previous.liveTodo === next.liveTodo
    && previous.onOpenDiff === next.onOpenDiff
    && previous.onOpenGit === next.onOpenGit
    && previous.onOpenFile === next.onOpenFile
    && previous.onOpenTurnRequests === next.onOpenTurnRequests
    && (previous.requestTraces === next.requestTraces
      || (previous.requestTraces?.length === next.requestTraces?.length
        && (previous.requestTraces || []).every((trace, index) => trace === next.requestTraces?.[index])))
    && (previous.retry === next.retry
      || (previous.retry?.attempt === next.retry?.attempt
        && previous.retry?.maxAttempts === next.retry?.maxAttempts
        && previous.retry?.errorMessage === next.retry?.errorMessage))
    && sameMessageSequence(previous.messages, next.messages)
    && sameRelevantToolResults(previous.toolResults, next.toolResults, previous.messages);
}

/** Completed turns stay mounted but skip work while only the streaming tail changes. */
export const AssistantTurnView = memo(AssistantTurnViewComponent, sameAssistantTurnViewProps);

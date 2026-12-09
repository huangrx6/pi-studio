import { Fragment, memo, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { JumpToLatestButton } from '../../shared/ui/JumpToLatestButton';
import { ChatMessageView } from '../../features/conversation/transcript/ChatMessage';
import { AssistantTurnView } from '../../features/conversation/transcript/AssistantTurn';
import { ConversationError } from '../../features/conversation/transcript/ConversationError';
import { ConversationOutline } from '../../features/conversation/outline/ConversationOutline';
import { indexTurnDiffs } from '../../features/conversation/diff-and-trace/file-changes';
import { NO_ANSWER_TEXT, type OutlineItem } from '../../features/conversation/outline/outline-model';
import type { useTranscriptNavigation } from '../../features/conversation/hooks/useTranscriptNavigation';
import type { Preferences } from '../../shared/lib/preferences';
import type { TurnDiff, TurnDiffFile } from '../../types/chat-types';
import type { ContinueReason } from '../../types/durable-types';
import {
  isNearBottom,
  isScrollbarPointerDown,
  nestedScrollableConsumesWheel,
  shouldReleaseFollowOnWheel,
} from '../../features/conversation/transcript/chat-scroll.ts';

type TranscriptState = ReturnType<typeof useTranscriptNavigation> & {
  resetToLatest: () => Promise<void>;
  transcriptTruncated: boolean;
};

type Actions = {
  openAttachment: (path: string, title?: string) => void;
  openFile: (path: string) => void;
  undoTurnDiff: (at: number) => Promise<void>;
  openChanges: (file: TurnDiffFile | undefined, turn: TurnDiff) => void;
  openGit?: () => void;
  editMessage: (entryId: number, text: string) => Promise<void>;
  openTurnRequests?: (info: { taskIds: string[]; fromAt?: number; toAt?: number; fallbackTraces?: import('../../types/chat-types').RequestTrace[] }) => void;
};

type MessageListProps = {
  sessionId?: string;
  sessionCwd?: string;
  messageCount: number;
  turnActive: boolean;
  runStartedAt?: number;
  busy: boolean;
  stopping: boolean;
  compactionActive: boolean;
  canContinue?: boolean;
  continueReason?: ContinueReason;
  continuing?: boolean;
  longTaskCanResume?: boolean;
  onContinue?: () => void;
  error: string | null;
  setError: (error: string | null) => void;
  retryInfo: { attempt: number; maxAttempts: number; errorMessage?: string } | null;
  liveDiff: TurnDiff | null;
  turnDiffs?: TurnDiff[];
  preferences: Preferences;
  conversationSubscriptionError: {
    sessionId: string;
    message: string;
    retrying: boolean;
  } | null;
  retryConversationSubscription: () => void;
  showSessionError: boolean;
  transcript: TranscriptState;
  actions: Actions;
  onNearBottomChange: (near: boolean) => void;
};

type TranscriptPaneProps = Omit<MessageListProps, 'onNearBottomChange'> & {
  inspector?: ReactNode;
  settingsOpen: boolean;
  outline: {
    items: OutlineItem[];
    samples: TranscriptState['outlineSamples'];
    active: number;
    jump: (index: number) => void;
  };
};

function TranscriptMessageListComponent({
  sessionId,
  sessionCwd,
  messageCount,
  turnActive,
  runStartedAt,
  busy,
  stopping,
  compactionActive,
  canContinue = false,
  continueReason,
  continuing = false,
  longTaskCanResume = false,
  onContinue,
  error,
  setError,
  retryInfo,
  liveDiff,
  turnDiffs,
  preferences,
  conversationSubscriptionError,
  retryConversationSubscription,
  showSessionError,
  transcript,
  actions,
  onNearBottomChange,
}: MessageListProps) {
  const {
    scrollRef,
    topSentinelRef,
    bottomSentinelRef,
    chatContentRef,
    turnWindowFrom,
    visibleTurns,
    toolResultMap,
    todoDetails,
    transcriptTurns,
    lastAssistantTurnIndex,
    nextUserTimestamps,
    requestPlacement,
    pendingAssistantVisible,
    pendingTurnError,
    markUserScrollIntent,
    pauseTranscriptFollow,
    resumeTranscriptFollow,
    handleTranscriptScroll,
  } = transcript;

  const turnDiffByIndex = useMemo(
    () => indexTurnDiffs(transcriptTurns, turnDiffs, nextUserTimestamps),
    [transcriptTurns, turnDiffs, nextUserTimestamps],
  );
  const lastTurnIndex = transcriptTurns.length - 1;
  const continueEligible = !turnActive && !stopping && !compactionActive && Boolean(canContinue) && Boolean(onContinue);
  const continueLabel = longTaskCanResume ? '继续目标' : undefined;
  const tailHasUnansweredUserTurn = transcriptTurns.at(-1)?.kind === 'user'
    && requestPlacement.unansweredByUserTurn.has(lastTurnIndex);

  return (
    <div
      className="chat-scroll"
      ref={scrollRef}
      onWheel={(event) => {
        if (!event.deltaY) return;
        if (nestedScrollableConsumesWheel(event.target, event.currentTarget, event.deltaY)) return;
        markUserScrollIntent(event.deltaY);
        if (shouldReleaseFollowOnWheel({ deltaX: event.deltaX, deltaY: event.deltaY, nestedScrollable: false })) {
          pauseTranscriptFollow();
        } else if (event.deltaY > 0 && isNearBottom(event.currentTarget)) {
          resumeTranscriptFollow();
        }
      }}
      onTouchMove={() => {
        markUserScrollIntent();
        pauseTranscriptFollow();
      }}
      onPointerDown={(event) => {
        const container = event.currentTarget;
        const rect = container.getBoundingClientRect();
        if (!isScrollbarPointerDown({
          targetIsContainer: event.target === container,
          clientX: event.clientX,
          containerLeft: rect.left,
          clientWidth: container.clientWidth,
          offsetWidth: container.offsetWidth,
        })) return;
        markUserScrollIntent();
        pauseTranscriptFollow();
      }}
      onPointerMove={(event) => {
        if (event.buttons !== 0 && event.target === event.currentTarget) markUserScrollIntent();
      }}
      onKeyDown={(event) => {
        if (event.key === 'PageUp' || event.key === 'ArrowUp' || event.key === 'Home') {
          markUserScrollIntent(-1);
          pauseTranscriptFollow();
        } else if (event.key === 'PageDown' || event.key === 'ArrowDown' || event.key === 'End') {
          markUserScrollIntent(1);
        }
      }}
      onScroll={(event) => {
        onNearBottomChange(isNearBottom(event.currentTarget));
        handleTranscriptScroll(event);
      }}
    >
      <div className="chat-column" ref={chatContentRef}>
        {messageCount > 0 && (
          <div className="messages" key={sessionId || 'draft'}>
            <div ref={topSentinelRef} className="transcript-window-sentinel" aria-hidden="true" />
            {visibleTurns.map((turn, offset) => {
              const index = offset + turnWindowFrom;
              if (turn.kind === 'user') {
                return <Fragment key={`user-${turn.message.sourceIndex ?? turn.message.timestamp ?? index}`}>
                  <ChatMessageView
                    id={`chat-turn-${turn.message.sourceIndex ?? `pending-${turn.message.timestamp ?? index}`}`}
                    message={turn.message}
                    cwd={sessionCwd}
                    onOpenFile={actions.openAttachment}
                    onEdit={actions.editMessage}
                    editDisabled={turnActive || busy || compactionActive}
                  />
                  {requestPlacement.unansweredByUserTurn.has(index) && <AssistantTurnView
                    messages={[]}
                    toolResults={toolResultMap}
                    requestTraces={requestPlacement.unansweredByUserTurn.get(index)}
                    cwd={sessionCwd}
                    busy={false}
                    turnError={continueEligible && !pendingAssistantVisible && index === lastTurnIndex && continueReason === 'aborted' ? undefined : NO_ANSWER_TEXT}
                    canContinue={continueEligible && !pendingAssistantVisible && index === lastTurnIndex}
                    continueReason={continueEligible && !pendingAssistantVisible && index === lastTurnIndex ? continueReason : undefined}
                    continuing={continuing}
                    continueLabel={continueLabel}
                    onContinue={continueEligible && !pendingAssistantVisible && index === lastTurnIndex ? onContinue : undefined}
                    stepDisplay={preferences.stepDisplay}
                    stepCollapse={preferences.stepCollapse}
                    showCodeView={false}
                    onOpenTurnRequests={actions.openTurnRequests}
                  />}
                </Fragment>;
              }
              const previousTurn = index > 0 ? transcriptTurns[index - 1] : undefined;
              const isTailAssistant = continueEligible && !pendingAssistantVisible && index === lastTurnIndex;
              const isLiveTailAssistant = turnActive && index === transcriptTurns.length - 1;
              return <AssistantTurnView
                key={`assistant-${turn.messages[0]?.sourceIndex ?? turn.messages[0]?.timestamp ?? index}`}
                id={turn.messages[0]?.sourceIndex !== undefined ? `chat-assistant-turn-${turn.messages[0].sourceIndex}` : undefined}
                messages={turn.messages}
                toolResults={toolResultMap}
                requestTraces={requestPlacement.byAssistantTurn.get(index)}
                startedAt={previousTurn?.kind === 'user' ? previousTurn.message.timestamp : undefined}
                runStartedAt={isLiveTailAssistant ? runStartedAt : undefined}
                cwd={sessionCwd}
                busy={isLiveTailAssistant}
                retry={index === lastAssistantTurnIndex && retryInfo ? retryInfo : undefined}
                canContinue={isTailAssistant}
                continueReason={isTailAssistant ? continueReason : undefined}
                continuing={isTailAssistant ? continuing : false}
                continueLabel={isTailAssistant ? continueLabel : undefined}
                onContinue={isTailAssistant ? onContinue : undefined}
                stepDisplay={preferences.stepDisplay}
                stepCollapse={preferences.stepCollapse}
                showCodeView={preferences.showCodeView}
                gitDiff={index === lastAssistantTurnIndex && liveDiff ? liveDiff : turnDiffByIndex.get(index)}
                liveTodo={isLiveTailAssistant ? todoDetails : undefined}
                onUndo={turnActive || busy ? undefined : actions.undoTurnDiff}
                onOpenDiff={actions.openChanges}
                onOpenGit={actions.openGit}
                onOpenFile={actions.openFile}
                onOpenTurnRequests={actions.openTurnRequests}
              />;
            })}
            {pendingAssistantVisible && (() => {
              const tailTurn = transcriptTurns.at(-1);
              return (
              <AssistantTurnView
                key={`assistant-pending-${requestPlacement.pending[0]?.id || messageCount}`}
                messages={[]}
                toolResults={toolResultMap}
                requestTraces={requestPlacement.pending}
                startedAt={tailTurn?.kind === 'user' ? tailTurn.message.timestamp : undefined}
                runStartedAt={turnActive ? runStartedAt : undefined}
                cwd={sessionCwd}
                busy={turnActive}
                turnError={pendingTurnError}
                retry={turnActive ? retryInfo ?? undefined : undefined}
                canContinue={continueEligible}
                continueReason={continueEligible ? continueReason : undefined}
                continuing={continuing}
                continueLabel={continueLabel}
                onContinue={continueEligible ? onContinue : undefined}
                stepDisplay={preferences.stepDisplay}
                stepCollapse={preferences.stepCollapse}
                showCodeView={false}
                liveTodo={turnActive ? todoDetails : undefined}
              />
              );
            })()}
            {continueEligible && !pendingAssistantVisible && transcriptTurns.at(-1)?.kind === 'user' && !tailHasUnansweredUserTurn && (() => {
              const tailTurn = transcriptTurns.at(-1);
              if (tailTurn?.kind !== 'user') return null;
              return (
              <AssistantTurnView
                key={`assistant-continue-${tailTurn.message.sourceIndex ?? lastTurnIndex}`}
                messages={[]}
                toolResults={toolResultMap}
                startedAt={tailTurn.message.timestamp}
                cwd={sessionCwd}
                busy={false}
                canContinue
                continueReason={continueReason}
                continuing={continuing}
                continueLabel={continueLabel}
                onContinue={onContinue}
                stepDisplay={preferences.stepDisplay}
                stepCollapse={preferences.stepCollapse}
                showCodeView={false}
              />
              );
            })()}
            <div ref={bottomSentinelRef} className="transcript-window-sentinel" aria-hidden="true" />
          </div>
        )}
        {conversationSubscriptionError && conversationSubscriptionError.sessionId === sessionId && <ConversationError
          message={conversationSubscriptionError.message}
          actionLabel="重新连接"
          actionBusy={conversationSubscriptionError.retrying}
          onAction={retryConversationSubscription}
        />}
        {showSessionError && (!pendingAssistantVisible || turnActive) && <ConversationError message={error!} onDismiss={() => setError(null)} />}
      </div>
    </div>
  );
}

const TranscriptMessageList = memo(TranscriptMessageListComponent);

/**
 * Message list + outline. Isolated so typing in the composer does not rebuild
 * the whole transcript tree when parent bags stay referentially stable.
 * Outline hover stays local to ConversationOutline so it never rebuilds turns.
 */
function ConversationTranscriptPaneComponent({
  inspector,
  sessionId,
  sessionCwd,
  messageCount,
  turnActive,
  runStartedAt,
  busy,
  stopping,
  compactionActive,
  canContinue = false,
  continueReason,
  continuing = false,
  longTaskCanResume = false,
  onContinue,
  error,
  setError,
  retryInfo,
  liveDiff,
  turnDiffs,
  preferences,
  settingsOpen,
  conversationSubscriptionError,
  retryConversationSubscription,
  showSessionError,
  transcript,
  outline,
  actions,
}: TranscriptPaneProps) {
  const [atBottom, setAtBottom] = useState(true);
  const [returningToLatest, setReturningToLatest] = useState(false);
  const {
    scrollRef,
    resumeTranscriptFollow,
    resetToLatest,
    transcriptTruncated,
    setNearBottomListener,
  } = transcript;

  useEffect(() => {
    const viewport = scrollRef.current;
    if (!viewport) return;
    setAtBottom(isNearBottom(viewport));
  }, [sessionId, scrollRef]);

  const onNearBottomChange = useCallback((near: boolean) => {
    setAtBottom(near);
  }, []);

  useEffect(() => {
    setNearBottomListener(onNearBottomChange);
    return () => setNearBottomListener(null);
  }, [onNearBottomChange, setNearBottomListener]);

  async function returnToLatest() {
    if (returningToLatest) return;
    if (!transcriptTruncated) {
      resumeTranscriptFollow(true);
      return;
    }
    setReturningToLatest(true);
    try { await resetToLatest(); }
    finally { setReturningToLatest(false); }
  }

  return (
    <div className="transcript-viewport">
      {inspector}
      <TranscriptMessageList
        sessionId={sessionId}
        sessionCwd={sessionCwd}
        messageCount={messageCount}
        turnActive={turnActive}
        runStartedAt={runStartedAt}
        busy={busy}
        stopping={stopping}
        compactionActive={compactionActive}
        canContinue={canContinue}
        continueReason={continueReason}
        continuing={continuing}
        longTaskCanResume={longTaskCanResume}
        onContinue={onContinue}
        error={error}
        setError={setError}
        retryInfo={retryInfo}
        liveDiff={liveDiff}
        turnDiffs={turnDiffs}
        preferences={preferences}
        conversationSubscriptionError={conversationSubscriptionError}
        retryConversationSubscription={retryConversationSubscription}
        showSessionError={showSessionError}
        transcript={transcript}
        actions={actions}
        onNearBottomChange={onNearBottomChange}
      />
      {(transcriptTruncated || !atBottom) && (
        <JumpToLatestButton busy={returningToLatest} onClick={() => void returnToLatest()} />
      )}
      {!settingsOpen && outline.items.length > 1 && (
        <ConversationOutline
          items={outline.items}
          samples={outline.samples}
          activeIndex={outline.active}
          onJump={outline.jump}
        />
      )}
    </div>
  );
}

export const ConversationTranscriptPane = memo(ConversationTranscriptPaneComponent);

import type { ComposerEditorHandle } from '../composer/ComposerEditor';
import { useEffect } from 'react';
import type { Dispatch, MutableRefObject, RefObject, SetStateAction } from 'react';
import type { ChatMessage, RequestTrace, TurnDiff } from '../../../types/chat-types';
import type { ContinueReason, ConversationEvent, ConversationSnapshot, LongTaskState } from '../../../types/durable-types';
import type { ModelSelection } from '../../../types/model-types';
import { errorText } from '../../../shared/lib/error-text';
import { eventSaysConversationRunning, resolveSubscriptionSnapshotBusy } from '../tasks/conversation-activity';
import type { OutlineData, OutlineItem } from '../outline/outline-model';
import { submissionFailureText } from '../transcript/submission-failure';
import { mergeRequestTrace, mergeStreamMessage, type StreamMessageType } from '../transcript/transcript-events';

type SessionState = {
  id: string;
  cwd: string;
  title: string;
  longTask?: LongTaskState;
  canContinue?: boolean;
  continueReason?: ContinueReason;
  runStartedAt?: number;
  turnDiffs?: TurnDiff[];
  totalMessages?: number;
};

type SubscriptionError = {
  sessionId: string;
  message: string;
  retrying: boolean;
};

type SubscriptionRecovery = {
  sessionId: string;
  retry: (restoreFocus?: boolean) => void;
};

type ConversationSubscriptionOptions = {
  sessionId?: string;
  turnActive: boolean;
  sessionRef: MutableRefObject<SessionState | null>;
  modelRevisionRef: MutableRefObject<Map<string, number>>;
  modelWritesRef: MutableRefObject<Set<string>>;
  requestRef: MutableRefObject<string | null>;
  pendingLocalSubmissionRef: MutableRefObject<Map<string, string>>;
  composerEditorRef: RefObject<ComposerEditorHandle | null>;
  subscriptionRetryRef: MutableRefObject<SubscriptionRecovery | null>;
  loadState: () => Promise<void>;
  refreshSubagentChildren: (showSpinner?: boolean) => Promise<void>;
  refreshOutline: (sessionId: string, generation?: number) => Promise<OutlineData | undefined>;
  setBusy: Dispatch<SetStateAction<boolean>>;
  setStoppingSessionIds: Dispatch<SetStateAction<string[]>>;
  setRequestTraces: Dispatch<SetStateAction<RequestTrace[]>>;
  setCompaction: Dispatch<SetStateAction<{ active: boolean; reason?: string }>>;
  setRetryInfo: Dispatch<SetStateAction<{ attempt: number; maxAttempts: number; errorMessage?: string } | null>>;
  setModelSelection: Dispatch<SetStateAction<ModelSelection>>;
  setSession: Dispatch<SetStateAction<SessionState | null>>;
  setMessages: Dispatch<SetStateAction<ChatMessage[]>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setLiveDiff: Dispatch<SetStateAction<TurnDiff | null>>;
  setOutlineItems: Dispatch<SetStateAction<OutlineItem[]>>;
  setOutlineTotalMessages: Dispatch<SetStateAction<number>>;
  setOutlineActive: Dispatch<SetStateAction<number>>;
  setConversationSubscriptionError: Dispatch<SetStateAction<SubscriptionError | null>>;
};

/**
 * Owns the Durable conversation event lifecycle, reconnect recovery and the
 * low-frequency run-state verification that backs up the event stream.
 */
export function useConversationSubscription({
  sessionId,
  turnActive,
  sessionRef,
  modelRevisionRef,
  modelWritesRef,
  requestRef,
  pendingLocalSubmissionRef,
  composerEditorRef,
  subscriptionRetryRef,
  loadState,
  refreshSubagentChildren,
  refreshOutline,
  setBusy,
  setStoppingSessionIds,
  setRequestTraces,
  setCompaction,
  setRetryInfo,
  setModelSelection,
  setSession,
  setMessages,
  setError,
  setLiveDiff,
  setOutlineItems,
  setOutlineTotalMessages,
  setOutlineActive,
  setConversationSubscriptionError,
}: ConversationSubscriptionOptions) {
  useEffect(() => {
    setConversationSubscriptionError((current) => (
      current?.sessionId === sessionId ? current : null
    ));
  }, [sessionId, setConversationSubscriptionError]);

  // 会话通过一个明确的 subscription 生命周期接收事件。首次快照与后续增量
  // 来自同一 Durable 事件流；重连只依赖快照，不重放旧消息。
  useEffect(() => {
    const conversationId = sessionId;
    if (!conversationId) return;
    let disposed = false;
    let ready = false;
    let connecting = false;
    let bufferEvents = true;
    let connectionGeneration = 0;
    let batch: Array<{ message: ChatMessage; type: StreamMessageType }> = [];
    let frame = 0;
    const buffered: ConversationEvent[] = [];
    let recoveringClosedStream = false;
    let streamRunActive = false;
    const modelScope = `session:${conversationId}`;
    const subscriptionModelRevision = modelRevisionRef.current.get(modelScope) ?? 0;
    const isCurrentConversation = () => !disposed && sessionRef.current?.id === conversationId;
    const clearStopping = () => {
      setStoppingSessionIds((ids) => ids.filter((id) => id !== conversationId));
    };
    const modelReadCurrent = (revision: number) => isCurrentConversation()
      && revision === (modelRevisionRef.current.get(modelScope) ?? 0)
      && !modelWritesRef.current.has(modelScope);

    const flush = () => {
      frame = 0;
      if (batch.length === 0) return;
      const pending = batch;
      batch = [];
      if (!isCurrentConversation()) return;
      setMessages((current) => {
        if (!isCurrentConversation()) return current;
        return pending.reduce(
          (list, item) => mergeStreamMessage(list, item.message, item.type),
          current,
        );
      });
    };
    const flushNow = () => {
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      flush();
    };
    const schedule = (message: ChatMessage, type: StreamMessageType) => {
      if (!isCurrentConversation()) return;
      batch.push({ message, type });
      if (!frame) frame = requestAnimationFrame(flush);
    };

    const applySnapshot = (
      snapshot: ConversationSnapshot | undefined,
      recoveredClosedStream = false,
    ) => {
      if (!isCurrentConversation() || !snapshot) return;
      const pendingLocalSubmission = pendingLocalSubmissionRef.current.has(conversationId);
      const effectiveRunning = resolveSubscriptionSnapshotBusy({
        snapshotRunning: Boolean(snapshot.running),
        recoveredClosedStream,
        pendingLocalSubmission,
      });
      if (snapshot.running || recoveredClosedStream) {
        pendingLocalSubmissionRef.current.delete(conversationId);
      }
      streamRunActive = effectiveRunning;
      setBusy(effectiveRunning);
      const nextTraces = Array.isArray(snapshot.requestTraces) ? snapshot.requestTraces : [];
      setRequestTraces((current) => (
        !snapshot.running && pendingLocalSubmission && !recoveredClosedStream && nextTraces.length === 0 && current.length > 0
          ? current
          : nextTraces
      ));
      setCompaction({ active: Boolean(snapshot.compacting) });
      setRetryInfo(snapshot.retry ? {
        attempt: 1,
        maxAttempts: 1,
        errorMessage: snapshot.retry.error,
      } : null);
      if (modelReadCurrent(subscriptionModelRevision)) {
        setModelSelection(current => ({
          ...snapshot.model,
          pending: effectiveRunning && current.modelRef !== snapshot.model.modelRef,
        }));
      }
      setSession((current) => current?.id === conversationId
        ? {
            ...current,
            ...(snapshot.longTask ? { longTask: snapshot.longTask } : {}),
            canContinue: Boolean(snapshot.canContinue),
            continueReason: snapshot.continueReason,
          }
        : current);
      if (snapshot.requestId) requestRef.current = snapshot.requestId;
      if (effectiveRunning && snapshot.generation && snapshot.generation.role === 'assistant') {
        schedule({ ...snapshot.generation, streaming: true }, 'message_update');
      }
    };

    const refreshCompletion = () => {
      if (!isCurrentConversation()) return;
      flushNow();
      pendingLocalSubmissionRef.current.delete(conversationId);
      setRetryInfo(null);
      setMessages((current) => (
        isCurrentConversation()
          ? current.map((message) => ({ ...message, streaming: false }))
          : current
      ));
      setBusy(false);
      setError(null);
      setCompaction({ active: false });
      requestRef.current = '';
      clearStopping();
      void loadState().catch(() => { /* 刷新失败不覆盖当前对话 */ });
      const revision = modelRevisionRef.current.get(modelScope) ?? 0;
      void window.piApi.conversationSnapshot(conversationId).then((snapshot) => {
        if (!isCurrentConversation()) return;
        if (modelReadCurrent(revision) && snapshot?.model) setModelSelection(snapshot.model);
        if (Array.isArray(snapshot?.requestTraces)) {
          setRequestTraces(snapshot.requestTraces);
        }
        // The turn diff can land after its event or be missed entirely; re-read
        // the stored rows so the file summary shows git counts, not a fallback.
        if (snapshot) {
          setSession((current) => current?.id === conversationId
            ? {
                ...current,
                ...(Array.isArray(snapshot.turnDiffs) ? { turnDiffs: snapshot.turnDiffs as TurnDiff[] } : {}),
                ...(snapshot.longTask ? { longTask: snapshot.longTask } : {}),
                canContinue: Boolean(snapshot.canContinue),
                continueReason: snapshot.continueReason,
              }
            : current);
        }
      }).catch(() => {});
      void refreshOutline(conversationId).then((outline) => {
        if (!outline || !isCurrentConversation()) return;
        setOutlineItems(outline.items);
        setOutlineTotalMessages(outline.totalMessages);
        setOutlineActive((current) => Math.min(current, Math.max(0, outline.items.length - 1)));
      });
    };

    const handle = (event: ConversationEvent) => {
      if (event.conversationId !== conversationId || !isCurrentConversation()) return;
      if (!ready) {
        if (bufferEvents) buffered.push(event);
        return;
      }
      switch (event.type) {
        case 'snapshot': {
          const snapshotRunning = eventSaysConversationRunning(
            event.payload,
            Boolean(event.payload.run),
          );
          if (snapshotRunning) pendingLocalSubmissionRef.current.delete(conversationId);
          streamRunActive = resolveSubscriptionSnapshotBusy({
            snapshotRunning,
            recoveredClosedStream: false,
            pendingLocalSubmission: pendingLocalSubmissionRef.current.has(conversationId),
          });
          setBusy(streamRunActive);
          setSession((current) => current?.id === conversationId
            ? {
                ...current,
                runStartedAt: streamRunActive
                  ? (event.payload.runStartedAt ?? current.runStartedAt)
                  : undefined,
              }
            : current);
          setCompaction({ active: event.payload.compactions.length > 0 });
          if (streamRunActive && event.payload.generation?.role === 'assistant') {
            schedule({ ...event.payload.generation, streaming: true }, 'message_update');
          }
          return;
        }
        case 'assistant.updated':
          if (event.payload.message.role === 'assistant') {
            schedule(event.payload.message, 'message_update');
          }
          return;
        case 'assistant.completed':
          if (event.payload.message.role === 'assistant') {
            schedule(event.payload.message, 'message_end');
            flushNow();
          }
          return;
        case 'transcript.appended':
          for (const message of event.payload.messages) {
            if (message.role === 'toolResult') schedule(message, 'message_end');
          }
          return;
        case 'request.trace':
          setRequestTraces((current) => mergeRequestTrace(current, event.payload.trace));
          return;
        case 'run.started':
          pendingLocalSubmissionRef.current.delete(conversationId);
          streamRunActive = true;
          setBusy(true);
          setError(null);
          setSession((current) => current?.id === conversationId
            ? {
                ...current,
                canContinue: false,
                continueReason: undefined,
                runStartedAt: event.payload.runStartedAt ?? Date.now(),
              }
            : current);
          return;
        case 'todo.changed':
          if (typeof event.payload.runStartedAt === 'number' && Number.isFinite(event.payload.runStartedAt)) {
            setSession((current) => current?.id === conversationId
              ? { ...current, runStartedAt: event.payload.runStartedAt }
              : current);
          }
          return;
        case 'run.completed':
        case 'run.failed': {
          pendingLocalSubmissionRef.current.delete(conversationId);
          streamRunActive = eventSaysConversationRunning(event.payload, false);
          if (streamRunActive) {
            flushNow();
            setBusy(true);
            setError(null);
            void loadState().catch(() => {});
            if (event.type === 'run.failed') {
              setRetryInfo(null);
              setMessages((current) => (
                isCurrentConversation()
                  ? current.map((message) => ({ ...message, streaming: false }))
                  : current
              ));
              setCompaction({ active: false });
              if (event.payload.reason === 'aborted') requestRef.current = '';
            }
          } else {
            setSession((current) => current?.id === conversationId
              ? { ...current, runStartedAt: undefined }
              : current);
            refreshCompletion();
          }
          if (event.type === 'run.failed' && event.payload.reason !== 'aborted') {
            setError(submissionFailureText(event.payload.reason, event.payload.detail)
              || event.payload.message || '执行失败，请检查原因后继续');
          }
          void refreshSubagentChildren(false);
          return;
        }
        case 'retry.updated':
          setRetryInfo(event.payload.active ? {
            attempt: event.payload.attempt,
            maxAttempts: 1,
            errorMessage: event.payload.errorMessage,
          } : null);
          return;
        case 'compaction.started':
          setCompaction({ active: true, reason: String(event.payload.reason || '') });
          return;
        case 'compaction.completed':
          setCompaction({ active: false });
          if (typeof event.payload.error === 'string' && event.payload.error) {
            setError(event.payload.error);
          }
          return;
        case 'turn.diff':
          setLiveDiff(event.payload.diff);
          setSession((current) => current?.id === conversationId
            ? {
                ...current,
                turnDiffs: [
                  ...(current.turnDiffs ?? []).filter((diff) => diff.at !== event.payload.diff.at),
                  event.payload.diff,
                ],
              }
            : current);
          return;
        case 'stream.closed':
          // Durable ended the watch without replaying its task state. Keep the
          // last visible content intact and make reconnection the only action.
          ready = false;
          bufferEvents = true;
          recoveringClosedStream = true;
          setConversationSubscriptionError({
            sessionId: conversationId,
            message: '实时连接已中断，当前状态可能不是最新。重新连接后会同步已保存的进度。',
            retrying: false,
          });
          return;
        default:
          return;
      }
    };

    const connect = (restoreFocus = false) => {
      if (!isCurrentConversation() || connecting) return;
      connecting = true;
      bufferEvents = true;
      const generation = ++connectionGeneration;
      void window.piApi.subscribeConversation(conversationId).then((snapshot) => {
        if (!isCurrentConversation() || generation !== connectionGeneration) return;
        const recoveredClosedStream = recoveringClosedStream;
        recoveringClosedStream = false;
        connecting = false;
        applySnapshot(snapshot, recoveredClosedStream);
        ready = true;
        setConversationSubscriptionError(null);
        for (const event of buffered.splice(0)) handle(event);
        if (recoveredClosedStream && !streamRunActive) refreshCompletion();
        if (restoreFocus) {
          requestAnimationFrame(() => composerEditorRef.current?.focus({ preventScroll: true }));
        }
      }).catch((cause) => {
        if (!isCurrentConversation() || generation !== connectionGeneration) return;
        connecting = false;
        bufferEvents = false;
        buffered.length = 0;
        const message = errorText(cause);
        setConversationSubscriptionError({
          sessionId: conversationId,
          message,
          retrying: false,
        });
        if (message.includes('会话不存在')) {
          void loadState();
        }
      });
    };

    const unsubscribe = window.piApi.onConversationEvent(handle);
    const recovery: SubscriptionRecovery = { sessionId: conversationId, retry: connect };
    subscriptionRetryRef.current = recovery;
    connect();
    return () => {
      disposed = true;
      batch = [];
      buffered.length = 0;
      connectionGeneration += 1;
      if (subscriptionRetryRef.current === recovery) {
        subscriptionRetryRef.current = null;
      }
      unsubscribe();
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      void window.piApi.unsubscribeConversation(conversationId).catch(() => {});
    };
  }, [loadState, sessionId]);

  function retryConversationSubscription() {
    const recovery = subscriptionRetryRef.current;
    const currentSessionId = sessionRef.current?.id;
    if (!recovery || !currentSessionId || recovery.sessionId !== currentSessionId) return;
    setConversationSubscriptionError((current) => (
      current?.sessionId === currentSessionId ? { ...current, retrying: true } : current
    ));
    recovery.retry(true);
  }

  useEffect(() => {
    if (!sessionId || !turnActive) return;
    let disposed = false;
    const verifyRunState = async () => {
      try {
        const snapshot = await window.piApi.conversationSnapshot(sessionId);
        if (disposed || sessionRef.current?.id !== sessionId || snapshot?.running) return;
        pendingLocalSubmissionRef.current.delete(sessionId);
        setMessages((current) => (
          !disposed && sessionRef.current?.id === sessionId
            ? current.map((message) => ({ ...message, streaming: false }))
            : current
        ));
        setBusy(false);
        setCompaction({ active: false });
        setRetryInfo(null);
        setError(null);
        requestRef.current = '';
        await loadState();
        await refreshSubagentChildren(false);
      } catch {
        // The event subscription remains the primary real-time channel.
      }
    };
    const timer = window.setInterval(() => void verifyRunState(), 8_000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [loadState, sessionId, turnActive]);

  return { retryConversationSubscription };
}

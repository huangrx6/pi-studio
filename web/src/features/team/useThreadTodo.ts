import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TodoDetails, TodoHistoryPlan } from '../../types/chat-types';
import type { TeamThreadEvent } from '../../types/team';
import { errorText } from '../../shared/lib/error-text';
import {
  dedupeSupersededHistoryPlans,
  extractStreamingTurnTodo,
  summarizeThreadTodoBadge,
  synthesizeHistoryFromEvents,
  todoDetailsFromPayload,
  type ThreadTodoBadgeSummary,
} from './thread-todo';

const HISTORY_PAGE_SIZE = 25;

export type ThreadTodoState = {
  current: TodoDetails | null;
  history: TodoHistoryPlan[];
  nextCursor: number | null;
  loading: boolean;
  loadingMore: boolean;
  deleting: boolean;
  canDeleteHistory: boolean;
  error: string;
  badge: ThreadTodoBadgeSummary;
  refresh: () => Promise<void>;
  loadMore: () => Promise<void>;
  deleteHistoryPlan: (planId: number) => Promise<void>;
  clearHistory: () => Promise<void>;
};

function todoDetailsKey(details: TodoDetails | null | undefined): string {
  if (!details || !details.tasks.length) return '';
  return `${details.planId ?? ''}:${details.tasks.map((t) => `${t.id}|${t.status}|${t.subject}|${t.activeForm ?? ''}|${t.closedAt ?? ''}|${(t.blockedBy || []).join(',')}`).join(';')}`;
}

export function useThreadTodo({
  conversationId,
  events,
  isRunning,
  drawerOpen,
}: {
  conversationId?: string;
  events: TeamThreadEvent[];
  isRunning: boolean;
  drawerOpen: boolean;
}): ThreadTodoState {
  const effectiveId = (conversationId || '').trim();
  const [liveCurrent, setLiveCurrent] = useState<TodoDetails | null>(null);
  const [durableHistory, setDurableHistory] = useState<TodoHistoryPlan[]>([]);
  const [nextCursor, setNextCursor] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');
  const reqSeqRef = useRef(0);

  const streamingTurnId = useMemo(() => {
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const ev = events[i];
      if (ev.kind !== 'agent_turn') continue;
      return ev.payload?.streaming ? ev.id : '';
    }
    return '';
  }, [events]);

  const fallbackRef = useRef<{ key: string; value: TodoDetails | null }>({ key: '', value: null });
  const fallbackCurrent = useMemo<TodoDetails | null>(() => {
    const parsed = extractStreamingTurnTodo(events);
    const key = todoDetailsKey(parsed);
    if (key === fallbackRef.current.key) return fallbackRef.current.value;
    fallbackRef.current = { key, value: parsed };
    return parsed;
  }, [events]);

  const fallbackHistory = useMemo(() => synthesizeHistoryFromEvents(events), [events]);

  const todoEventSig = useMemo(() => {
    let count = 0;
    let lastHash = '';
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const ev = events[i];
      if (ev.kind !== 'agent_turn') continue;
      const rawTodos = ev.payload?.todos;
      if (Array.isArray(rawTodos) && rawTodos.length > 0) {
        count += 1;
        if (!lastHash) lastHash = `${ev.id}:${JSON.stringify(rawTodos)}`;
      }
      const toolCalls = Array.isArray(ev.payload?.toolCalls) ? ev.payload.toolCalls : [];
      for (const call of toolCalls) {
        if (call && typeof call === 'object' && (call as Record<string, unknown>).name === 'todo') {
          count += 1;
        }
      }
    }
    return `${count}:${lastHash}`;
  }, [events]);

  const refresh = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    if (!effectiveId || !window.piApi?.conversationTodo || !window.piApi?.conversationTodoHistory) {
      setLiveCurrent(null);
      setDurableHistory([]);
      setNextCursor(null);
      setError('');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const [todoResult, historyResult] = await Promise.all([
        window.piApi.conversationTodo(effectiveId).catch(() => undefined),
        window.piApi.conversationTodoHistory({ id: effectiveId, limit: HISTORY_PAGE_SIZE }).catch(() => null),
      ]);
      if (seq !== reqSeqRef.current) return;
      const nextTodo = todoResult && todoResult.tasks.length > 0 ? todoResult : null;
      setLiveCurrent((prev) => (todoDetailsKey(prev) === todoDetailsKey(nextTodo) ? prev : nextTodo));
      if (historyResult) {
        setDurableHistory(historyResult.items || []);
        setNextCursor(historyResult.nextCursor ?? null);
      } else {
        setDurableHistory([]);
        setNextCursor(null);
      }
    } catch (cause) {
      if (seq !== reqSeqRef.current) return;
      setError(errorText(cause));
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  }, [effectiveId]);

  const loadMore = useCallback(async () => {
    if (!effectiveId || nextCursor === null || loadingMore || !window.piApi?.conversationTodoHistory) return;
    setLoadingMore(true);
    try {
      const page = await window.piApi.conversationTodoHistory({
        id: effectiveId,
        cursor: nextCursor,
        limit: HISTORY_PAGE_SIZE,
      });
      setDurableHistory((prev) => {
        const seen = new Set(prev.map((item) => item.planId));
        const extra = (page.items || []).filter((item) => !seen.has(item.planId));
        return [...prev, ...extra];
      });
      setNextCursor(page.nextCursor ?? null);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setLoadingMore(false);
    }
  }, [effectiveId, nextCursor, loadingMore]);

  const deleteHistoryPlan = useCallback(async (planId: number) => {
    if (!effectiveId || deleting || !window.piApi?.conversationTodoHistoryDelete) return;
    setDeleting(true);
    setError('');
    try {
      await window.piApi.conversationTodoHistoryDelete({ id: effectiveId, planId });
      await refresh();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setDeleting(false);
    }
  }, [effectiveId, deleting, refresh]);

  const clearHistory = useCallback(async () => {
    if (!effectiveId || deleting || !window.piApi?.conversationTodoHistoryDelete) return;
    setDeleting(true);
    setError('');
    try {
      await window.piApi.conversationTodoHistoryDelete({ id: effectiveId });
      await refresh();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setDeleting(false);
    }
  }, [effectiveId, deleting, refresh]);

  useEffect(() => {
    setLiveCurrent(null);
    setDurableHistory([]);
    setNextCursor(null);
    setError('');
    void refresh();
  }, [effectiveId, refresh]);

  useEffect(() => {
    if (streamingTurnId) {
      setLiveCurrent((prev) => (prev?.scope === 'goal' ? prev : null));
    }
  }, [streamingTurnId]);

  useEffect(() => {
    if (!effectiveId) return;
    void refresh();
  }, [effectiveId, todoEventSig, isRunning, streamingTurnId, drawerOpen, refresh]);

  useEffect(() => {
    if (!effectiveId || !window.piApi?.onConversationEvent) return undefined;
    let timer: number | null = null;
    const scheduleRefresh = () => {
      if (timer !== null) return;
      timer = window.setTimeout(() => {
        timer = null;
        void refresh();
      }, 180);
    };
    const unsubscribe = window.piApi.onConversationEvent((event) => {
      if (event.conversationId !== effectiveId) return;
      if (event.type === 'todo.changed' || event.type === 'run.completed' || event.type === 'run.failed') {
        scheduleRefresh();
        return;
      }
      if (event.type === 'transcript.appended') {
        const hasTodoTool = (event.payload?.messages || []).some(
          (msg) => msg.role === 'toolResult' && msg.toolName === 'todo',
        );
        if (hasTodoTool) scheduleRefresh();
      }
    });
    return () => {
      unsubscribe();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [effectiveId, refresh]);

  const current = liveCurrent || (isRunning ? fallbackCurrent : null);
  const rawHistory = effectiveId ? durableHistory : fallbackHistory;
  const history = useMemo(
    () => dedupeSupersededHistoryPlans(rawHistory, current),
    [rawHistory, current],
  );
  const badge = useMemo(() => summarizeThreadTodoBadge(current, history), [current, history]);
  const canDeleteHistory = Boolean(effectiveId && window.piApi?.conversationTodoHistoryDelete);

  return {
    current,
    history,
    nextCursor: effectiveId ? nextCursor : null,
    loading,
    loadingMore,
    deleting,
    canDeleteHistory,
    error,
    badge,
    refresh,
    loadMore,
    deleteHistoryPlan,
    clearHistory,
  };
}

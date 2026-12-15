/**
 * 会话级用量指标共享数据源。
 *
 * 上下文窗口（读取压缩次数）与状态栏「会话统计」（读取轮次、吞吐、费用、缓存命中等）
 * 共用同一份按 `sessionId` 缓存的会话指标快照，避免多处重复请求主进程与口径漂移。
 */
import type { ConversationMetricsSummary } from '../../types/usage-types';

export type SessionMetricsSnapshot = {
  summary: ConversationMetricsSummary | null;
  loading: boolean;
};

type RequestEventNotice = {
  conversationPublicId?: string;
};

export type SessionMetricsDeps = {
  fetchMetrics: (conversationId: string) => Promise<ConversationMetricsSummary>;
  subscribeRequestEvents?: (listener: (notice: RequestEventNotice) => void) => () => void;
  maxCachedSessions?: number;
};

type Entry = {
  snapshot: SessionMetricsSnapshot;
  listeners: Set<() => void>;
  inFlight: Promise<void> | null;
  rev: number;
  lastTouched: number;
};

const EMPTY_SNAPSHOT: SessionMetricsSnapshot = Object.freeze({
  summary: null,
  loading: false,
});

export function createSessionMetricsStore(deps: SessionMetricsDeps) {
  const maxCached = Math.max(4, deps.maxCachedSessions ?? 16);
  const entries = new Map<string, Entry>();
  let totalSubscribers = 0;
  let unsubscribeEvents: (() => void) | null = null;
  let touchClock = 0;

  function ensureEntry(sessionId: string): Entry {
    let entry = entries.get(sessionId);
    if (!entry) {
      entry = {
        snapshot: { summary: null, loading: false },
        listeners: new Set(),
        inFlight: null,
        rev: 0,
        lastTouched: ++touchClock,
      };
      entries.set(sessionId, entry);
      evictInactive();
    } else {
      entry.lastTouched = ++touchClock;
    }
    return entry;
  }

  function evictInactive() {
    if (entries.size <= maxCached) return;
    const inactive = [...entries.entries()]
      .filter(([, entry]) => entry.listeners.size === 0 && !entry.inFlight)
      .sort((a, b) => a[1].lastTouched - b[1].lastTouched);
    for (const [id] of inactive) {
      if (entries.size <= maxCached) break;
      entries.delete(id);
    }
  }

  function emit(entry: Entry, next: SessionMetricsSnapshot) {
    entry.snapshot = next;
    for (const listener of entry.listeners) {
      listener();
    }
  }

  function attachGlobalEvents() {
    if (unsubscribeEvents || !deps.subscribeRequestEvents) return;
    unsubscribeEvents = deps.subscribeRequestEvents((notice) => {
      const targetId = notice?.conversationPublicId;
      for (const [id, entry] of entries) {
        if (entry.listeners.size === 0) continue;
        const threadPrefix = id.startsWith('thread:') ? `team-task-${id.slice('thread:'.length)}` : '';
        const matchesThread = Boolean(
          threadPrefix
          && targetId
          && (targetId === threadPrefix || targetId.startsWith(`${threadPrefix}-`) || targetId === entry.snapshot.summary?.primaryConversationId),
        );
        if (!targetId || targetId === id || matchesThread) {
          void refresh(id, { silent: true });
        }
      }
    });
  }

  function detachGlobalEventsIfIdle() {
    if (totalSubscribers > 0 || !unsubscribeEvents) return;
    const unsub = unsubscribeEvents;
    unsubscribeEvents = null;
    unsub();
  }

  function getSnapshot(sessionId?: string): SessionMetricsSnapshot {
    if (!sessionId) return EMPTY_SNAPSHOT;
    return entries.get(sessionId)?.snapshot ?? EMPTY_SNAPSHOT;
  }

  function subscribe(sessionId: string | undefined, listener: () => void): () => void {
    if (!sessionId) return () => {};
    const entry = ensureEntry(sessionId);
    entry.listeners.add(listener);
    totalSubscribers += 1;
    attachGlobalEvents();
    return () => {
      if (!entry.listeners.delete(listener)) return;
      totalSubscribers = Math.max(0, totalSubscribers - 1);
      detachGlobalEventsIfIdle();
      evictInactive();
    };
  }

  function refresh(sessionId: string | undefined, options: { silent?: boolean; force?: boolean } = {}): Promise<void> {
    if (!sessionId) return Promise.resolve();
    const entry = ensureEntry(sessionId);
    const silent = Boolean(options.silent || entry.snapshot.summary !== null);
    if (entry.inFlight && !options.force) {
      return entry.inFlight;
    }
    const rev = ++entry.rev;
    if (!silent && !entry.snapshot.loading) {
      emit(entry, { summary: entry.snapshot.summary, loading: true });
    }
    const task = deps.fetchMetrics(sessionId)
      .then((data) => {
        if (entry.rev !== rev) return;
        emit(entry, { summary: data, loading: false });
      })
      .catch(() => {
        if (entry.rev !== rev) return;
        emit(entry, {
          summary: silent ? entry.snapshot.summary : null,
          loading: false,
        });
      })
      .finally(() => {
        if (entry.inFlight === task) {
          entry.inFlight = null;
        }
        evictInactive();
      });
    entry.inFlight = task;
    return task;
  }

  return {
    getSnapshot,
    subscribe,
    refresh,
  };
}

let defaultStore: ReturnType<typeof createSessionMetricsStore> | null = null;

export function getSessionMetricsStore() {
  if (!defaultStore) {
    defaultStore = createSessionMetricsStore({
      fetchMetrics: (conversationId) => window.piApi.usageSessionMetrics({ conversationId }),
      subscribeRequestEvents: (listener) => window.piApi.onRequestEventRecorded(listener),
    });
  }
  return defaultStore;
}

import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { getSessionMetricsStore, type SessionMetricsSnapshot } from './session-metrics-store';

const INACTIVE_SNAPSHOT: SessionMetricsSnapshot = Object.freeze({
  summary: null,
  loading: false,
});

export function useSessionMetrics(
  sessionId?: string,
  options: {
    active?: boolean;
    pollLive?: boolean;
    turnActive?: boolean;
  } = {},
) {
  const active = options.active !== false;
  const pollLive = Boolean(options.pollLive);
  const turnActive = Boolean(options.turnActive);
  const effectiveId = active ? sessionId : undefined;
  const store = getSessionMetricsStore();

  const subscribe = useCallback(
    (listener: () => void) => store.subscribe(effectiveId, listener),
    [store, effectiveId],
  );
  const getSnapshot = useCallback(
    () => (effectiveId ? store.getSnapshot(effectiveId) : INACTIVE_SNAPSHOT),
    [store, effectiveId],
  );

  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  useEffect(() => {
    if (!effectiveId) return;
    void store.refresh(effectiveId);
  }, [store, effectiveId]);

  const isLive = Boolean(turnActive || snapshot.summary?.running);

  useEffect(() => {
    if (!effectiveId || !pollLive || !isLive) return;
    const timer = window.setInterval(() => {
      void store.refresh(effectiveId, { silent: true });
    }, 1_200);
    return () => window.clearInterval(timer);
  }, [store, effectiveId, pollLive, isLive]);

  const refresh = useCallback(
    (silent = true) => store.refresh(effectiveId, { silent, force: true }),
    [store, effectiveId],
  );

  return {
    summary: snapshot.summary,
    loading: snapshot.loading,
    isLive,
    refresh,
  };
}

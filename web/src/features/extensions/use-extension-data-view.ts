import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSurfaceActive } from '../../shared/lib/surface-visibility';
import type { ExtensionDataViewOpenRequest, ExtensionDataViewSnapshot } from '../../types/extension-types';
import {
  acceptsExtensionDataViewSnapshot,
  extensionDataViewRequestKey,
  nextExtensionDataViewRetryDelay,
  type OwnedExtensionDataViewSnapshot,
} from './extension-data-view-state';

const MAX_CACHED_DATA_VIEW_SNAPSHOTS = 24;
const cachedSnapshots = new Map<string, ExtensionDataViewSnapshot>();

function readCachedSnapshot(key: string): ExtensionDataViewSnapshot | null {
  const hit = cachedSnapshots.get(key);
  if (!hit) return null;
  // Refresh LRU recency.
  cachedSnapshots.delete(key);
  cachedSnapshots.set(key, hit);
  return hit;
}

function writeCachedSnapshot(key: string, snapshot: ExtensionDataViewSnapshot) {
  if (snapshot.error) return;
  cachedSnapshots.delete(key);
  cachedSnapshots.set(key, snapshot);
  if (cachedSnapshots.size > MAX_CACHED_DATA_VIEW_SNAPSHOTS) {
    const oldest = cachedSnapshots.keys().next().value;
    if (oldest !== undefined) cachedSnapshots.delete(oldest);
  }
}

export function clearExtensionDataViewCache() {
  cachedSnapshots.clear();
}

type SubscriptionWaiter = {
  excludeId?: string;
  resolve: (value: OwnedExtensionDataViewSnapshot) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

export type UseExtensionDataViewOptions = {
  beforeClose?: (subscriptionId: string) => Promise<unknown> | undefined;
  /**
   * Keep the live subscription connected while the surrounding surface is hidden
   * (e.g. a mounted interactive extension iframe inside an inactive tool tab),
   * so blur/debounced saves and background updates never stall or disconnect.
   */
  keepAliveWhileHidden?: boolean;
  /**
   * Optional debounce (ms) before opening a new backend subscription. Useful for
   * session-scoped summary chips so rapid sidebar switching doesn't thrash IPC.
   */
  openDelayMs?: number;
};

export function useExtensionDataView(
  { sourceId, cwd, sessionId, modelRef, viewParams }: ExtensionDataViewOpenRequest,
  beforeCloseOrOptions?:
    | ((subscriptionId: string) => Promise<unknown> | undefined)
    | UseExtensionDataViewOptions,
) {
  const options: UseExtensionDataViewOptions = typeof beforeCloseOrOptions === 'function'
    ? { beforeClose: beforeCloseOrOptions }
    : (beforeCloseOrOptions ?? {});
  const surfaceActive = useSurfaceActive();
  const active = Boolean(options.keepAliveWhileHidden) || surfaceActive;
  const activeRef = useRef(active);
  activeRef.current = active;
  const openDelayMs = Math.max(0, options.openDelayMs ?? 0);
  const serializedParams = useMemo(() => (viewParams ? JSON.stringify(viewParams) : ''), [viewParams]);
  const cacheKey = useMemo(
    () => (serializedParams ? '' : extensionDataViewRequestKey(sourceId, cwd, sessionId, modelRef)),
    [cwd, modelRef, serializedParams, sessionId, sourceId],
  );
  const initialCached = useMemo<OwnedExtensionDataViewSnapshot | null>(() => {
    if (!cacheKey) return null;
    const hit = readCachedSnapshot(cacheKey);
    return hit ? { subscriptionId: '', snapshot: hit } : null;
  }, [cacheKey]);
  const [owned, setOwned] = useState<OwnedExtensionDataViewSnapshot | null>(initialCached);
  const current = useRef<OwnedExtensionDataViewSnapshot | null>(initialCached);
  const lastCacheKeyRef = useRef(cacheKey);
  const liveRef = useRef<OwnedExtensionDataViewSnapshot | null>(null);
  const waitersRef = useRef<Set<SubscriptionWaiter>>(new Set());
  const reconnectedIdsRef = useRef<Set<string>>(new Set());
  const [loading, setLoading] = useState(!initialCached);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const autoRetriesRef = useRef(0);
  const beforeCloseRef = useRef(options.beforeClose);
  beforeCloseRef.current = options.beforeClose;

  const settleWaitersWith = useCallback((value: OwnedExtensionDataViewSnapshot) => {
    for (const waiter of [...waitersRef.current]) {
      if (waiter.excludeId && waiter.excludeId === value.subscriptionId) continue;
      clearTimeout(waiter.timer);
      waitersRef.current.delete(waiter);
      waiter.resolve(value);
    }
  }, []);

  const rejectAllWaiters = useCallback((reason: Error) => {
    for (const waiter of [...waitersRef.current]) {
      clearTimeout(waiter.timer);
      waitersRef.current.delete(waiter);
      waiter.reject(reason);
    }
  }, []);

  const waitForSubscription = useCallback((options?: { excludeId?: string; timeoutMs?: number }) => {
    const excludeId = options?.excludeId;
    const live = liveRef.current;
    if (live && (!excludeId || live.subscriptionId !== excludeId)) {
      return Promise.resolve(live);
    }
    if (!activeRef.current) {
      return Promise.reject(new Error('插件视图当前未激活'));
    }
    const timeoutMs = options?.timeoutMs ?? 8_000;
    return new Promise<OwnedExtensionDataViewSnapshot>((resolve, reject) => {
      const waiter: SubscriptionWaiter = {
        excludeId,
        resolve,
        reject,
        timer: setTimeout(() => {
          waitersRef.current.delete(waiter);
          reject(new Error('插件视图重新连接超时，请重试'));
        }, timeoutMs),
      };
      waitersRef.current.add(waiter);
    });
  }, []);

  const reconnect = useCallback((staleSubscriptionId?: string) => {
    if (staleSubscriptionId) {
      if (liveRef.current?.subscriptionId === staleSubscriptionId) {
        liveRef.current = null;
      }
      if (reconnectedIdsRef.current.has(staleSubscriptionId)) return;
      reconnectedIdsRef.current.add(staleSubscriptionId);
      if (reconnectedIdsRef.current.size > 32) {
        const oldest = reconnectedIdsRef.current.values().next().value;
        if (oldest) reconnectedIdsRef.current.delete(oldest);
      }
    } else {
      liveRef.current = null;
    }
    autoRetriesRef.current = 0;
    setAttempt(previous => previous + 1);
  }, []);

  useEffect(() => () => {
    rejectAllWaiters(new Error('插件视图已关闭'));
  }, [rejectAllWaiters]);

  useEffect(() => {
    autoRetriesRef.current = 0;
  }, [cwd, modelRef, serializedParams, sessionId, sourceId]);

  useEffect(() => {
    if (!active || typeof window.piApi.onExtensionsChanged !== 'function') return;
    return window.piApi.onExtensionsChanged(() => {
      clearExtensionDataViewCache();
      liveRef.current = null;
      autoRetriesRef.current = 0;
      setAttempt(previous => previous + 1);
    });
  }, [active]);

  useEffect(() => {
    if (!active) {
      liveRef.current = null;
      rejectAllWaiters(new Error('插件视图当前未激活'));
      return;
    }
    let disposed = false;
    let subscriptionId = '';
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let openTimer: ReturnType<typeof setTimeout> | null = null;
    const early = new Map<string, ExtensionDataViewSnapshot>();
    const parsedParams = serializedParams ? JSON.parse(serializedParams) as Record<string, unknown> : undefined;
    if (lastCacheKeyRef.current !== cacheKey) {
      lastCacheKeyRef.current = cacheKey;
      const cached = cacheKey ? readCachedSnapshot(cacheKey) : null;
      const nextInitial = cached ? { subscriptionId: '', snapshot: cached } : null;
      current.current = nextInitial;
      setOwned(nextInitial);
    }
    setLoading(!current.current);
    setError('');

    const accept = (snapshot: ExtensionDataViewSnapshot, id: string) => {
      if (snapshot.sourceId !== sourceId || !acceptsExtensionDataViewSnapshot(current.current, id, snapshot)) return;
      const next: OwnedExtensionDataViewSnapshot = { subscriptionId: id, snapshot };
      if (!snapshot.error && cacheKey) {
        writeCachedSnapshot(cacheKey, snapshot);
      }
      if (!snapshot.error || !current.current) {
        current.current = next;
        setOwned(next);
      }
      if (!disposed) {
        liveRef.current = next;
        settleWaitersWith(next);
      }
      if (!snapshot.error) autoRetriesRef.current = 0;
      setError(snapshot.error || '');
      setLoading(false);
    };
    const off = window.piApi.onExtensionDataView(event => {
      if (event.snapshot.sourceId !== sourceId) return;
      if (event.subscriptionId === subscriptionId) accept(event.snapshot, subscriptionId);
      else if (!subscriptionId && early.size < 24) early.set(event.subscriptionId, event.snapshot);
    });
    const close = async (id: string) => {
      await beforeCloseRef.current?.(id)?.catch(() => {});
      await window.piApi.closeExtensionDataView(id).catch(() => {});
    };
    const startOpen = () => {
      if (disposed) return;
      void window.piApi.openExtensionDataView({ sourceId, cwd, sessionId, modelRef, viewParams: parsedParams }).then(opened => {
        subscriptionId = opened.subscriptionId;
        if (disposed) {
          void close(subscriptionId);
          return;
        }
        accept(opened.snapshot, subscriptionId);
        const queued = early.get(subscriptionId);
        if (queued) accept(queued, subscriptionId);
        early.clear();
      }).catch(reason => {
        if (disposed) return;
        const delay = nextExtensionDataViewRetryDelay(reason, autoRetriesRef.current);
        if (delay !== null) {
          const retryIndex = autoRetriesRef.current;
          autoRetriesRef.current = retryIndex + 1;
          // Keep the first brief retry silent so transient reload races do not
          // flash "实时数据暂不可用" in the status bar before recovering.
          if (retryIndex > 0) {
            setError(reason instanceof Error ? reason.message : String(reason));
            setLoading(false);
          }
          retryTimer = setTimeout(() => {
            if (!disposed) setAttempt(previous => previous + 1);
          }, delay);
          return;
        }
        const errMessage = reason instanceof Error ? reason.message : String(reason);
        setError(errMessage);
        setLoading(false);
        rejectAllWaiters(new Error(errMessage));
      });
    };
    if (openDelayMs > 0) {
      openTimer = setTimeout(startOpen, openDelayMs);
    } else {
      startOpen();
    }
    return () => {
      disposed = true;
      if (openTimer) clearTimeout(openTimer);
      if (subscriptionId && liveRef.current?.subscriptionId === subscriptionId) {
        liveRef.current = null;
      }
      if (retryTimer) clearTimeout(retryTimer);
      off();
      if (subscriptionId) void close(subscriptionId);
    };
  }, [active, attempt, cacheKey, cwd, modelRef, openDelayMs, rejectAllWaiters, serializedParams, sessionId, settleWaitersWith, sourceId]);

  return {
    owned,
    loading,
    error,
    retry: () => reconnect(),
    reconnect,
    waitForSubscription,
  };
}

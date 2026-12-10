/**
 * 模型来源额度共享缓存层。
 *
 * 按 `providerId` 共享最近一次额度快照与 60s TTL：切换会话或模型时不销毁组件、不清空读数，
 * 命中缓存时零 IPC 请求；监听主进程 `onProviderQuotaInvalidated` 以在来源配置改动后失效刷新。
 */
import type { ProviderQuotaSnapshot } from '../../types/provider-quota';

export type ProviderQuotaEntryState = {
  snapshot: ProviderQuotaSnapshot | null;
  busy: boolean;
};

export type ProviderQuotaStoreDeps = {
  fetchQuota: (providerId: string, refresh: boolean) => Promise<ProviderQuotaSnapshot>;
  subscribeInvalidated?: (listener: (providerId: string) => void) => () => void;
  errorText?: (error: unknown) => string;
  freshMs?: number;
  clock?: () => number;
};

type Entry = {
  state: ProviderQuotaEntryState;
  fetchedAt: number;
  inFlight: Promise<void> | null;
  rev: number;
  listeners: Set<() => void>;
};

const EMPTY_STATE: ProviderQuotaEntryState = Object.freeze({
  snapshot: null,
  busy: false,
});

export function createProviderQuotaStore(deps: ProviderQuotaStoreDeps) {
  const freshMs = deps.freshMs ?? 60_000;
  const clock = deps.clock ?? Date.now;
  const formatError = deps.errorText ?? ((error: unknown) => (error instanceof Error ? error.message : String(error)));
  const entries = new Map<string, Entry>();
  let totalSubscribers = 0;
  let unsubscribeInvalidated: (() => void) | null = null;

  function ensureEntry(providerId: string): Entry {
    let entry = entries.get(providerId);
    if (!entry) {
      entry = {
        state: { snapshot: null, busy: false },
        fetchedAt: 0,
        inFlight: null,
        rev: 0,
        listeners: new Set(),
      };
      entries.set(providerId, entry);
    }
    return entry;
  }

  function emit(entry: Entry, next: ProviderQuotaEntryState) {
    entry.state = next;
    for (const listener of entry.listeners) {
      listener();
    }
  }

  function attachInvalidation() {
    if (unsubscribeInvalidated || !deps.subscribeInvalidated) return;
    unsubscribeInvalidated = deps.subscribeInvalidated((changedId) => {
      const entry = entries.get(changedId);
      if (!entry) return;
      entry.rev += 1;
      entry.fetchedAt = 0;
      entry.inFlight = null;
      emit(entry, { snapshot: null, busy: entry.listeners.size > 0 });
      if (entry.listeners.size > 0) {
        void read(changedId, { refresh: false });
      }
    });
  }

  function detachInvalidationIfIdle() {
    if (totalSubscribers > 0 || !unsubscribeInvalidated) return;
    const unsub = unsubscribeInvalidated;
    unsubscribeInvalidated = null;
    unsub();
  }

  function getSnapshot(providerId?: string): ProviderQuotaEntryState {
    if (!providerId) return EMPTY_STATE;
    return entries.get(providerId)?.state ?? EMPTY_STATE;
  }

  function subscribe(providerId: string | undefined, listener: () => void): () => void {
    if (!providerId) return () => {};
    const entry = ensureEntry(providerId);
    entry.listeners.add(listener);
    totalSubscribers += 1;
    attachInvalidation();
    return () => {
      if (!entry.listeners.delete(listener)) return;
      totalSubscribers = Math.max(0, totalSubscribers - 1);
      detachInvalidationIfIdle();
    };
  }

  function read(providerId: string | undefined, options: { refresh?: boolean } = {}): Promise<void> {
    if (!providerId) return Promise.resolve();
    const entry = ensureEntry(providerId);
    const force = options.refresh === true;
    const isFresh = entry.state.snapshot !== null
      && entry.fetchedAt > 0
      && clock() - entry.fetchedAt < freshMs;
    if (!force && isFresh) {
      return Promise.resolve();
    }
    if (entry.inFlight && !force) {
      return entry.inFlight;
    }
    const rev = ++entry.rev;
    if (!entry.state.busy) {
      emit(entry, { snapshot: entry.state.snapshot, busy: true });
    }
    const task = deps.fetchQuota(providerId, force)
      .then((value) => {
        if (entry.rev !== rev) return;
        entry.fetchedAt = clock();
        emit(entry, { snapshot: value, busy: false });
      })
      .catch((error) => {
        if (entry.rev !== rev) return;
        entry.fetchedAt = clock();
        emit(entry, {
          snapshot: { status: 'error', metrics: [], message: formatError(error) },
          busy: false,
        });
      })
      .finally(() => {
        if (entry.inFlight === task) {
          entry.inFlight = null;
        }
      });
    entry.inFlight = task;
    return task;
  }

  return {
    getSnapshot,
    subscribe,
    read,
  };
}

let defaultStore: ReturnType<typeof createProviderQuotaStore> | null = null;

export function getProviderQuotaStore() {
  if (!defaultStore) {
    defaultStore = createProviderQuotaStore({
      fetchQuota: (providerId, refresh) => window.piApi.providerQuota(providerId, refresh),
      subscribeInvalidated: (listener) => window.piApi.onProviderQuotaInvalidated(listener),
    });
  }
  return defaultStore;
}

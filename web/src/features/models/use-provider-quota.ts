import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { getProviderQuotaStore, type ProviderQuotaEntryState } from './provider-quota-store';

const INACTIVE_STATE: ProviderQuotaEntryState = Object.freeze({
  snapshot: null,
  busy: false,
});

export function useProviderQuota(
  providerId?: string,
  options: { active?: boolean } = {},
) {
  const active = options.active !== false;
  const effectiveId = active ? providerId : undefined;
  const store = getProviderQuotaStore();

  const subscribe = useCallback(
    (listener: () => void) => store.subscribe(effectiveId, listener),
    [store, effectiveId],
  );
  const getSnapshot = useCallback(
    () => (effectiveId ? store.getSnapshot(effectiveId) : INACTIVE_STATE),
    [store, effectiveId],
  );

  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  useEffect(() => {
    if (!effectiveId) return;
    void store.read(effectiveId, { refresh: false });
  }, [store, effectiveId]);

  const read = useCallback(
    (refresh = false) => store.read(effectiveId, { refresh }),
    [store, effectiveId],
  );

  return {
    snapshot: state.snapshot,
    busy: state.busy,
    read,
  };
}

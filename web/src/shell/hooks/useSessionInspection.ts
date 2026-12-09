import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { useLayoutStores } from '../layout/layout-store';
import { emptyInspection, inspectionActivityListener, noticeInspection, restoreInspection, type Inspection } from '../session/session-inspection';

export function useSessionInspection(id: string | undefined, defaultMode: Inspection['mode'], onError: (message: string) => void) {
  const defaultModeRef = useRef<Inspection['mode']>(defaultMode);
  defaultModeRef.current = defaultMode;

  const initial = useCallback(() => emptyInspection(defaultModeRef.current), []);
  const restore = useCallback((raw: unknown) => restoreInspection(raw, defaultModeRef.current), []);
  const { getStore } = useLayoutStores('inspector', initial, restore, onError);
  const store = getStore(id ? 'conversation:' + id : '');
  const view = useSyncExternalStore(store.subscribe, store.snapshot);

  useEffect(() => { void store.read(); }, [store]);

  const previousDefaultMode = useRef(defaultMode);
  useEffect(() => {
    if (previousDefaultMode.current === defaultMode) return;
    previousDefaultMode.current = defaultMode;
    if (!id) return;
    getStore('conversation:' + id).update((current) => ({
      ...current,
      mode: defaultMode,
    }));
  }, [defaultMode, getStore, id]);

  useEffect(() => window.piApi.onConversationEvent(inspectionActivityListener((owner, turn) => {
    getStore('conversation:' + owner).update(current => noticeInspection(current, turn), false);
  })), [getStore]);

  const patch = useCallback((next: Partial<Inspection>, owner = id) => {
    if (owner) getStore('conversation:' + owner).update(current => ({ ...current, ...next }));
  }, [getStore, id]);
  const hydrate = useCallback((turn: string) => {
    if (id) store.update(current => noticeInspection(current, turn, true), false);
  }, [id, store]);
  return { view, patch, hydrate };
}

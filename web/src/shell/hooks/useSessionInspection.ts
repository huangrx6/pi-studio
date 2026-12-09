import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { useLayoutStores } from '../layout/layout-store';
import { emptyInspection, inspectionActivityListener, noticeInspection, restoreInspection, type Inspection } from '../session/session-inspection';

export function useSessionInspection(id: string | undefined, defaultOpen: boolean, onError: (message: string) => void) {
  const defaultModeRef = useRef<Inspection['mode']>(defaultOpen ? 'expanded' : 'hidden');
  defaultModeRef.current = defaultOpen ? 'expanded' : 'hidden';

  const initial = useCallback(() => emptyInspection(defaultModeRef.current), []);
  const restore = useCallback((raw: unknown) => restoreInspection(raw, defaultModeRef.current), []);
  const { getStore } = useLayoutStores('inspector', initial, restore, onError);
  const store = getStore(id ? 'conversation:' + id : '');
  const view = useSyncExternalStore(store.subscribe, store.snapshot);

  useEffect(() => { void store.read(); }, [store]);

  const previousDefaultOpen = useRef(defaultOpen);
  useEffect(() => {
    if (previousDefaultOpen.current === defaultOpen) return;
    previousDefaultOpen.current = defaultOpen;
    if (!id) return;
    getStore('conversation:' + id).update((current) => ({
      ...current,
      mode: defaultOpen ? (current.mode === 'hidden' ? 'expanded' : current.mode) : 'hidden',
    }));
  }, [defaultOpen, getStore, id]);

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

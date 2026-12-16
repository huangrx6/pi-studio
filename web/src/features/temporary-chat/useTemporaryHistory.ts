import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { TemporaryChatSummary } from '../../types/chat-types';
import { errorText } from '../../shared/lib/error-text';
import {
  evictTemporaryChat,
  peekTemporary,
  prepareTemporaryHistory,
  retainTemporaryCanvas,
  seedTemporaryChat,
  subscribeTemporary,
  subscribeTemporaryHistory,
} from './temporary-chat-store';

export function useTemporaryHistory(active: boolean) {
  const [activeId, setActiveId] = useState<string>(() => crypto.randomUUID());
  const selection = useSyncExternalStore(
    useCallback(listener => active ? subscribeTemporary(activeId, listener) : () => {}, [active, activeId]),
    () => {
      const chat = active ? peekTemporary(activeId) : undefined;
      return chat?.modelSettled && chat.historyStatus !== 'loading' ? chat.selection : undefined;
    },
  );
  const draftId = useRef(activeId);
  const [allHistory, setAllHistory] = useState<TemporaryChatSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const generation = useRef(0);

  const history = useMemo(() => allHistory.filter(item => !item.archived), [allHistory]);
  const archivedHistory = useMemo(() => allHistory.filter(item => Boolean(item.archived)), [allHistory]);

  const refresh = useCallback(() => {
    const request = ++generation.current;
    setLoading(true);
    setError('');
    void window.piApi.temporaryHistory({ includeArchived: true }).then(rows => {
      if (request === generation.current) setAllHistory(rows);
    }).catch(cause => {
      if (request === generation.current) setError(errorText(cause));
    }).finally(() => {
      if (request === generation.current) setLoading(false);
    });
  }, []);

  useEffect(() => {
    if (!active) return;
    refresh();
    const unsubscribe = subscribeTemporaryHistory(refresh);
    return () => { unsubscribe(); generation.current++; };
  }, [active, refresh]);

  useEffect(() => retainTemporaryCanvas(activeId), [activeId]);

  const startNew = useCallback((
    options?: { prompt?: string; autoSubmit?: boolean; mountedPlugins?: Array<{ id: string; name: string }> },
    onReuseDraft?: (id: string) => void,
  ) => {
    const previous = peekTemporary(draftId.current);
    const hasSeed = Boolean(options?.prompt || options?.mountedPlugins?.length);
    if (hasSeed || !previous || previous.busy || previous.messages.length) draftId.current = crypto.randomUUID();
    else onReuseDraft?.(draftId.current);
    if (hasSeed) seedTemporaryChat(draftId.current, options?.prompt ?? '', options?.autoSubmit, options?.mountedPlugins);
    setActiveId(draftId.current);
  }, []);

  const open = useCallback((id: string) => {
    prepareTemporaryHistory(id);
    setActiveId(id);
  }, []);

  const resumeDraft = useCallback((id: string) => {
    draftId.current = id;
    setActiveId(id);
  }, []);

  const rename = useCallback(async (id: string, title: string) => {
    const updated = await window.piApi.temporaryRename(id, title);
    setAllHistory(prev => prev.map(item => (item.id === id ? { ...item, ...updated } : item)));
  }, []);

  const archive = useCallback(async (id: string, archived: boolean) => {
    const updated = await window.piApi.temporaryArchive(id, archived);
    setAllHistory(prev => prev.map(item => (item.id === id ? { ...item, ...updated } : item)));
    if (archived && activeId === id) {
      draftId.current = crypto.randomUUID();
      setActiveId(draftId.current);
    }
  }, [activeId]);

  const remove = useCallback(async (id: string) => {
    await window.piApi.temporaryDelete(id);
    evictTemporaryChat(id);
    setAllHistory(prev => prev.filter(item => item.id !== id));
    if (activeId === id) {
      draftId.current = crypto.randomUUID();
      setActiveId(draftId.current);
    }
  }, [activeId]);

  return {
    activeId,
    resumeDraft,
    selection,
    history,
    archivedHistory,
    allHistory,
    loading,
    error,
    refresh,
    startNew,
    open,
    rename,
    archive,
    remove,
  };
}

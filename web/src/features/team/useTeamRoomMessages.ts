import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText } from '../../shared/lib/error-text';
import type { TeamRoomMessage } from '../../types/team';

export function useTeamRoomMessages(roomId: string, workspace: string) {
  const [messages, setMessages] = useState<TeamRoomMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const readRef = useRef<Promise<void> | null>(null);
  const messagesRef = useRef<TeamRoomMessage[]>([]);
  const deletedRef = useRef(false);
  const mountedRef = useRef(false);

  const reload = useCallback(async (silent = true, messageIds?: string[]) => {
    if (deletedRef.current || !mountedRef.current) return;
    if (readRef.current) {
      await readRef.current;
      return reload(silent, messageIds);
    }
    if (!silent) setLoading(true);
    const read = (async () => {
      try {
        let rows = await window.piApi.teamRoomMessages(roomId, messageIds ? { messageIds } : { limit: 150 });
        if (messageIds) {
          const existing = messagesRef.current;
          const existingIds = new Set(existing.map((row) => row.id));
          if (rows.length !== messageIds.length || rows.some((row) => !existingIds.has(row.id))) {
            rows = await window.piApi.teamRoomMessages(roomId, { limit: 150 });
          } else {
            const changed = new Map(rows.map((row) => [row.id, row]));
            rows = existing.map((row) => changed.get(row.id) ?? row);
          }
        }
        if (mountedRef.current && !deletedRef.current) {
          messagesRef.current = rows;
          setMessages(rows);
          setError('');
        }
      } catch (cause) {
        if (!mountedRef.current || deletedRef.current) return;
        const message = errorText(cause);
        if (message.includes('群聊频道不存在')) deletedRef.current = true;
        else setError(message);
      }
    })();
    readRef.current = read;
    try {
      await read;
    } finally {
      readRef.current = null;
      if (mountedRef.current) setLoading(false);
    }
  }, [roomId]);

  useEffect(() => {
    let active = true;
    mountedRef.current = true;
    deletedRef.current = false;
    void reload(false);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let refreshing = false;
    let fullRefresh = false;
    const dirtyMessages = new Set<string>();
    const schedule = () => {
      if (timer || refreshing) return;
      timer = setTimeout(async () => {
        timer = undefined;
        refreshing = true;
        const ids = fullRefresh || dirtyMessages.size > 32 ? undefined : [...dirtyMessages];
        fullRefresh = false;
        dirtyMessages.clear();
        await reload(true, ids);
        refreshing = false;
        if (active && (fullRefresh || dirtyMessages.size)) schedule();
      }, 80);
    };
    const refresh = (messageId?: string) => {
      if (messageId) dirtyMessages.add(messageId);
      else fullRefresh = true;
      schedule();
    };
    const off = window.piApi?.onTeamStateChanged?.((event) => {
      if (event?.workspace && event.workspace !== workspace) return;
      if (event?.kind === 'room' && (!event.id || event.id === roomId)) {
        if (event.deleted && event.id === roomId) deletedRef.current = true;
        else if (!event.deleted) refresh(event.streaming ? event.messageId : undefined);
      } else if (!event?.kind || (event.kind === 'task' && !event.streaming)) {
        // Task completion can add an acceptance card to the timeline.
        refresh();
      }
    });
    return () => {
      active = false;
      mountedRef.current = false;
      if (timer) clearTimeout(timer);
      off?.();
    };
  }, [reload, roomId, workspace]);

  return { messages, loading, error, reload };
}

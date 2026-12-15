import { useEffect, useRef, useState } from 'react';
import { restoreBlockKeys, type WhiteboardDocument } from './whiteboard';

type History = { past: WhiteboardDocument[]; current: WhiteboardDocument | null; future: WhiteboardDocument[] };
const empty: History = { past: [], current: null, future: [] };
const pending = new Map<string, Promise<void>>();

// The parent keys this hook by answer. Serialize commits, including the last edit
// before closing, so reopening a turn never races that write.
export function useWhiteboard(threadId: string, answerId: string | undefined) {
  const [history, setHistory] = useState(empty);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const revision = useRef(0);
  const state = useRef(empty);
  const key = JSON.stringify([threadId, answerId]);
  const doc = history.current;

  useEffect(() => {
    if (!answerId) return;
    let disposed = false;
    async function restore(id: string) {
      try {
        await pending.get(key);
        const snapshot = await window.piApi.teamBoardWhiteboard(threadId, id);
        if (disposed) return;
        revision.current = snapshot.revision;
        state.current = { ...empty, current: restoreBlockKeys(snapshot.doc) };
        setHistory(state.current);
        setReady(true);
      } catch { if (!disposed) setError('无法读取批注，白板暂时只读'); }
    }
    void restore(answerId);
    return () => { disposed = true; };
  }, [threadId, answerId, key]);

  function save(next: History) {
    if (!ready || !answerId || !next.current) return;
    const value = next.current;
    const id = answerId;
    state.current = next;
    setHistory(next);
    setSaving(true);
    const write = (pending.get(key) || Promise.resolve()).then(async () => {
      try {
        revision.current = await window.piApi.teamBoardSaveWhiteboard(threadId, id, revision.current, value);
        setError('');
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : '未能保存白板');
      } finally {
        if (pending.get(key) === write) {
          pending.delete(key);
          setSaving(false);
        }
      }
    });
    pending.set(key, write);
  }

  function commit(value: WhiteboardDocument) {
    const { past, current } = state.current;
    save({ past: [...past.slice(-49), current || { version: 1, width: value.width, offsets: {}, marks: [] }], current: value, future: [] });
  }

  function undo() {
    const { past, current, future } = state.current;
    if (past.length && current) save({ past: past.slice(0, -1), current: past.at(-1)!, future: [current, ...future] });
  }

  function redo() {
    const { past, current, future } = state.current;
    if (current && future.length) save({ past: [...past, current], current: future[0], future: future.slice(1) });
  }

  return { doc, ready, saving, error, commit, undo, redo, canUndo: !!history.past.length, canRedo: !!history.future.length };
}

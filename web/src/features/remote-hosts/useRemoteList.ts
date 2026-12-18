import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText } from '../../shared/lib/error-text';

/** Ignore a late reply from an earlier host or a superseded retry. */
export function useRemoteList<T>(read: (hostId?: string) => Promise<T[]>, hostId?: string, refreshKey = 0) {
  const [items, setItems] = useState<T[] | null>(null);
  const [error, setError] = useState('');
  const request = useRef(0);
  const reload = useCallback(async () => {
    const id = ++request.current;
    setError('');
    try {
      const list = await read(hostId);
      if (request.current === id) setItems(list);
    } catch (cause) {
      if (request.current === id) setError(errorText(cause));
    }
  }, [read, hostId]);
  // Keep the list and any open inspector mounted when a creation dialog saves.
  useEffect(() => setItems(null), [reload]);
  useEffect(() => {
    void reload();
    return () => { request.current++; };
  }, [reload, refreshKey]);
  return { items, setItems, error, reload };
}

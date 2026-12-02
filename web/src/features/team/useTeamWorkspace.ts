import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText } from '../../shared/lib/error-text';
import type { TeamOverview } from '../../types/team';

export function useTeamWorkspace(cwd?: string) {
  const [overview, setOverview] = useState<TeamOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const latestCwd = useRef(cwd);
  const requestSeq = useRef(0);
  latestCwd.current = cwd;

  const reload = useCallback(async (silent = false) => {
    const targetCwd = latestCwd.current;
    const seq = ++requestSeq.current;
    if (!silent) setLoading(true);
    setError('');
    try {
      const data = await window.piApi.teamOverview(targetCwd);
      if (latestCwd.current === targetCwd && requestSeq.current === seq) {
        setOverview(data);
      }
    } catch (cause) {
      if (latestCwd.current === targetCwd && requestSeq.current === seq) {
        setError(errorText(cause));
      }
    } finally {
      if (latestCwd.current === targetCwd && requestSeq.current === seq) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void reload(false);
  }, [cwd, reload]);

  useEffect(() => {
    if (typeof window.piApi.onTeamStateChanged !== 'function') return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = window.piApi.onTeamStateChanged((event) => {
      if (event.streaming) return;
      if (
        event.workspace
        && latestCwd.current
        && event.workspace !== latestCwd.current
        && event.kind === 'task'
      ) {
        return;
      }
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void reload(true);
      }, 80);
    });
    return () => {
      if (timer) clearTimeout(timer);
      unsubscribe();
    };
  }, [reload]);

  return { overview, loading, error, reload };
}

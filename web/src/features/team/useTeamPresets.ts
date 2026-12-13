import { useCallback, useEffect, useState } from 'react';
import { errorText } from '../../shared/lib/error-text';
import type { TeamBot, TeamSettings, TeamThread } from '../../types/team';

export type TeamPresetsSnapshot = {
  bots: TeamBot[];
  threads: TeamThread[];
  settings: TeamSettings;
};

export function useTeamPresets() {
  const [data, setData] = useState<TeamPresetsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const reload = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError('');
    try {
      const [bots, threads, settings] = await Promise.all([
        window.piApi.teamBotsList(),
        window.piApi.teamThreadsList(undefined, { includeSettled: false }),
        window.piApi.teamSettings(),
      ]);
      setData({
        bots: bots || [],
        threads: threads || [],
        settings,
      });
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload(false);
    const off = window.piApi?.onTeamStateChanged?.(() => {
      void reload(true);
    });
    return () => { off?.(); };
  }, [reload]);

  return { data, loading, error, reload };
}

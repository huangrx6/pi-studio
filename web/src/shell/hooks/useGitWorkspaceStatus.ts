import { useCallback, useEffect, useRef, useState } from 'react';
import type { GitWorkspaceStatus } from '../../types/git-types';

const EMPTY_STATUS: GitWorkspaceStatus = {
  available: false,
  reason: 'no-workspace',
  dirty: { total: 0, staged: 0, unstaged: 0, untracked: 0 },
  worktree: { isWorktree: false },
  worktrees: [],
};

/**
 * Reads Git state for the active directory and refreshes it while the
 * workbench is visible. The directory and repository identify the requested
 * status, even when multiple conversations share them.
 */
export function useGitWorkspaceStatus(cwd?: string, repository?: string) {
  const [result, setResult] = useState<{ cwd?: string; repository?: string; status: GitWorkspaceStatus }>();
  const requestRef = useRef(0);
  const reading = useRef(0);
  const lastSignatureRef = useRef('');
  const commitResult = useCallback((next: GitWorkspaceStatus) => {
    const signature = `${cwd || ''}\0${repository || ''}\0${JSON.stringify(next)}`;
    if (signature === lastSignatureRef.current) return;
    lastSignatureRef.current = signature;
    setResult({ cwd, repository, status: next });
  }, [cwd, repository]);

  const refresh = useCallback(async () => {
    const request = ++requestRef.current;
    if (!cwd?.trim() || !repository) {
      commitResult(EMPTY_STATUS);
      return EMPTY_STATUS;
    }
    reading.current = request;
    try {
      const next = await window.piApi.gitWorkspaceStatus(cwd, repository, 'summary');
      if (request === requestRef.current) commitResult(next);
      return next;
    } catch (error) {
      const next = { ...EMPTY_STATUS, reason: error instanceof Error ? error.message : 'git-status-error' };
      if (request === requestRef.current) commitResult(next);
      return next;
    } finally {
      if (reading.current === request) reading.current = 0;
    }
  }, [cwd, repository, commitResult]);

  useEffect(() => {
    requestRef.current += 1;
    void refresh();
    if (!cwd?.trim() || !repository) return undefined;
    const onVisibilityChange = () => {
      if (!reading.current && document.visibilityState === 'visible') void refresh();
    };
    const timer = window.setInterval(onVisibilityChange, 20_000);
    document.addEventListener('visibilitychange', onVisibilityChange);
    const onChanged = () => { if (!document.hidden) void refresh(); };
    window.addEventListener('pi-studio:git-changed', onChanged);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pi-studio:git-changed', onChanged);
      requestRef.current += 1;
    };
  }, [cwd, repository, refresh]);

  return { status: result && result.cwd === cwd && result.repository === repository ? result.status : null, refresh };
}

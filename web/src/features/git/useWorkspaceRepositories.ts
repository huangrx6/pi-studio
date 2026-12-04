import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { errorText } from '../../shared/lib/error-text';
import type { GitRepository } from '../../types/git-types';

const EMPTY_REPOSITORIES: GitRepository[] = [];

export function useWorkspaceRepositories(cwd = '') {
  const [revision, setRevision] = useState(0);
  const [read, setRead] = useState<{ cwd: string; revision: number; items: GitRepository[]; error?: string }>();
  const [choice, setChoice] = useState<{ cwd: string; id: string }>();
  const known = useRef(new Map<string, GitRepository[]>());
  const refresh = useCallback(() => setRevision(n => n + 1), []);
  useEffect(() => {
    if (!cwd) return;
    let active = true;
    async function discover() {
      try {
        const items = await window.piApi.gitRepositories(cwd);
        if (active) {
          known.current.set(cwd, items);
          setRead({ cwd, revision, items });
        }
      } catch (error) {
        if (active) setRead({ cwd, revision, items: [], error: errorText(error) });
      }
    }
    void discover();
    return () => { active = false; };
  }, [cwd, revision]);
  useEffect(() => (
    window.piApi.onWorkbenchRefresh?.(event => {
      if (event.scope !== 'all' && event.scope !== 'git') return;
      refresh();
      window.dispatchEvent(new Event('pi-studio:git-changed'));
    })
  ), [refresh]);
  const storageKey = 'pi-studio:git-repository:' + cwd;
  const select = useCallback((id: string) => {
    sessionStorage.setItem(storageKey, id);
    setChoice({ cwd, id });
  }, [cwd, storageKey]);
  const current = read?.cwd === cwd ? read : undefined;
  const repositories = current?.items || known.current.get(cwd) || EMPTY_REPOSITORIES;
  const preferred = choice?.cwd === cwd ? choice.id : sessionStorage.getItem(storageKey);
  const selected = useMemo(
    () => repositories.find(repo => repo.id === preferred) || repositories[0],
    [repositories, preferred],
  );
  const ready = !cwd || current !== undefined;
  const loading = !!cwd && current?.revision !== revision;
  const error = current?.error;
  return useMemo(
    () => ({ cwd, repositories, selected, select, refresh, ready, loading, error }),
    [cwd, repositories, selected, select, refresh, ready, loading, error],
  );
}

export const GitRepositoryContext = createContext<ReturnType<typeof useWorkspaceRepositories> | null>(null);
export function useGitRepositories() {
  const repositories = useContext(GitRepositoryContext);
  if (!repositories) throw new Error('缺少工作区仓库信息。');
  return repositories;
}

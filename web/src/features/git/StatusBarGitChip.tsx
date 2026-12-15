import { Suspense, lazy, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  FolderGit2,
  GitBranch,
  Plus,
  RefreshCw,
  Settings2,
} from 'lucide-react';
import type { GitBranchRef, GitBranches, GitWorkspaceStatus } from '../../types/git-types';
import { computeAnchoredPopoverPlacement, PopoverSurface } from '../../shared/ui/PopoverSurface';
import { LoadingIndicator } from '../../shared/ui/LoadingState';
import { errorText } from '../../shared/lib/error-text';
import { useToast } from '../../shared/ui/Toast';
import { gitChangedEvent } from './useGitTools';
import { GitRepositoryPicker } from './GitRepositoryPicker';
import type { useWorkspaceRepositories } from './useWorkspaceRepositories';
import './styles/statusbar-git-chip.css';

const WorktreesDialog = lazy(() => import('./WorktreesDialog'));

type StatusBarGitChipProps = {
  cwd: string;
  status: GitWorkspaceStatus;
  repositories: ReturnType<typeof useWorkspaceRepositories>;
  onRefresh: () => void | Promise<unknown>;
  onOpenWorktree: (cwd: string) => void | Promise<void>;
  onOpenGitSettings: () => void;
};

export function StatusBarGitChip({
  cwd,
  status,
  repositories,
  onRefresh,
  onOpenWorktree,
  onOpenGitSettings,
}: StatusBarGitChipProps) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [worktreesOpen, setWorktreesOpen] = useState(false);
  const [branchesData, setBranchesData] = useState<GitBranches | null>(null);
  const [loadingBranches, setLoadingBranches] = useState(false);
  const [busyBranch, setBusyBranch] = useState('');
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const [newBranchName, setNewBranchName] = useState('');
  const [placement, setPlacement] = useState({ below: false, maxHeight: 440 });

  const hostRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const panelId = useId();
  const headingId = useId();

  const repoId = repositories.selected?.id || '.';
  const branchLabel = status.branch || (status.commit ? status.commit.slice(0, 7) : 'HEAD');
  const dirtyCount = status.dirty?.total ?? 0;
  const ahead = status.upstream?.ahead ?? 0;
  const behind = status.upstream?.behind ?? 0;
  const worktreeCount = status.worktrees?.length ?? 0;

  const loadBranches = useCallback(async () => {
    if (!cwd || !window.piApi?.gitBranches) return;
    setLoadingBranches(true);
    try {
      const next = await window.piApi.gitBranches(cwd, repoId);
      setBranchesData(next);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setLoadingBranches(false);
    }
  }, [cwd, repoId, toast]);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setCreating(false);
    setNewBranchName('');
    void loadBranches();
  }, [open, loadBranches]);

  useLayoutEffect(() => {
    if (!open) return;
    const update = () => {
      if (!triggerRef.current) return;
      setPlacement(computeAnchoredPopoverPlacement(triggerRef.current, {
        prefer: 'above',
        gap: 8,
        edgePadding: 12,
        maxHeight: 460,
        minPreferredHeight: 260,
      }));
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const raf = window.requestAnimationFrame(() => searchRef.current?.focus({ preventScroll: true }));
    const onOutside = (event: Event) => {
      if (!hostRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus({ preventScroll: true });
      }
    };
    document.addEventListener('pointerdown', onOutside);
    document.addEventListener('keydown', onKey);
    return () => {
      window.cancelAnimationFrame(raf);
      document.removeEventListener('pointerdown', onOutside);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const localBranches = useMemo(() => {
    const raw = branchesData?.branches ?? [];
    const needle = query.trim().toLowerCase();
    const filtered = raw.filter((item) => {
      if (item.remote && !needle) return false;
      return !needle || item.name.toLowerCase().includes(needle);
    });
    return filtered.sort((a, b) => {
      if (a.name === status.branch) return -1;
      if (b.name === status.branch) return 1;
      if (a.remote !== b.remote) return a.remote ? 1 : -1;
      return a.name.localeCompare(b.name);
    });
  }, [branchesData, query, status.branch]);

  const handleCheckout = async (branch: GitBranchRef) => {
    if (!branchesData || busyBranch || branch.name === status.branch) return;
    setBusyBranch(branch.name);
    try {
      await window.piApi.gitCheckout(cwd, {
        repository: repoId,
        branch: branchesData.branch,
        head: branchesData.head,
        kind: 'switch',
        name: branch.name,
        remoteBranch: branch.remote || undefined,
      });
      window.dispatchEvent(new CustomEvent(gitChangedEvent, { detail: { cwd, repository: repoId } }));
      await onRefresh();
      toast.success(`已切换到分支 ${branch.name}`);
      setOpen(false);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusyBranch('');
    }
  };

  const handleCreateBranch = async () => {
    const clean = newBranchName.trim();
    if (!clean || !branchesData || busyBranch) return;
    setBusyBranch('__create__');
    try {
      await window.piApi.gitCheckout(cwd, {
        repository: repoId,
        branch: branchesData.branch,
        head: branchesData.head,
        kind: 'create',
        name: clean,
      });
      window.dispatchEvent(new CustomEvent(gitChangedEvent, { detail: { cwd, repository: repoId } }));
      await onRefresh();
      toast.success(`已新建并切换到分支 ${clean}`);
      setNewBranchName('');
      setCreating(false);
      setOpen(false);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusyBranch('');
    }
  };

  const tooltipParts = [
    `当前分支：${branchLabel}`,
    dirtyCount > 0 ? `${dirtyCount} 项未提交改动` : '工作区干净',
    ahead > 0 ? `领先 ${ahead}` : '',
    behind > 0 ? `落后 ${behind}` : '',
    worktreeCount > 1 ? `${worktreeCount} 个工作树` : '',
  ].filter(Boolean);

  return (
    <div className="statusbar-git" ref={hostRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`statusbar-git-trigger${dirtyCount > 0 ? ' is-dirty' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        title={tooltipParts.join(' · ')}
        onClick={() => setOpen((prev) => !prev)}
      >
        {status.worktree?.isWorktree ? (
          <FolderGit2 aria-hidden="true" />
        ) : (
          <GitBranch aria-hidden="true" />
        )}
        <span className="statusbar-git-branch">{branchLabel}</span>
        {dirtyCount > 0 && (
          <span className="statusbar-git-dirty" aria-label={`${dirtyCount} 项未提交改动`}>
            <i className="statusbar-git-dot" aria-hidden="true" />
            {dirtyCount}
          </span>
        )}
        {(ahead > 0 || behind > 0) && (
          <span className="statusbar-git-sync" aria-hidden="true">
            {ahead > 0 && <>{ahead}<ArrowUp size={10} /></>}
            {behind > 0 && <>{behind}<ArrowDown size={10} /></>}
          </span>
        )}
      </button>

      {open && (
        <PopoverSurface
          ref={panelRef}
          id={panelId}
          className={`statusbar-git-panel${placement.below ? ' is-below' : ''}`}
          style={{ maxHeight: placement.maxHeight }}
          role="dialog"
          aria-labelledby={headingId}
          heading={
            <>
              <span id={headingId} className="statusbar-git-heading">
                <GitBranch size={13} aria-hidden="true" />
                <span>Git 分支与工作树</span>
              </span>
              <button
                type="button"
                className="popover-close statusbar-git-refresh"
                aria-label="刷新分支"
                title="刷新分支"
                disabled={loadingBranches}
                onClick={() => { void onRefresh(); void loadBranches(); }}
              >
                <RefreshCw size={12} />
              </button>
            </>
          }
          closeLabel="关闭 Git 面板"
          onClose={() => {
            setOpen(false);
            triggerRef.current?.focus({ preventScroll: true });
          }}
        >
          {repositories.repositories.length > 1 && (
            <div className="statusbar-git-repo-row">
              <GitRepositoryPicker label="切换 Git 仓库" />
            </div>
          )}

          <div className="statusbar-git-search-row">
            <input
              ref={searchRef}
              type="search"
              className="statusbar-git-search"
              value={query}
              placeholder="筛选分支或搜索远程分支…"
              aria-label="筛选分支"
              onChange={(event) => setQuery(event.target.value)}
            />
            <button
              type="button"
              className={`statusbar-git-new-btn${creating ? ' is-active' : ''}`}
              title="从当前 HEAD 新建分支"
              aria-label="新建分支"
              onClick={() => setCreating((prev) => !prev)}
            >
              <Plus size={13} />
            </button>
          </div>

          {creating && (
            <form
              className="statusbar-git-create-row"
              onSubmit={(event) => {
                event.preventDefault();
                void handleCreateBranch();
              }}
            >
              <input
                type="text"
                className="statusbar-git-create-input"
                value={newBranchName}
                placeholder="输入新分支名（如 feat/xxx）"
                aria-label="新分支名称"
                autoFocus
                disabled={busyBranch === '__create__'}
                onChange={(event) => setNewBranchName(event.target.value)}
              />
              <button
                type="submit"
                className="settings-outline statusbar-git-create-submit"
                disabled={!newBranchName.trim() || Boolean(busyBranch)}
              >
                {busyBranch === '__create__' ? <LoadingIndicator /> : '创建'}
              </button>
            </form>
          )}

          <div className="statusbar-git-list" role="listbox" aria-label="分支列表">
            {loadingBranches && !branchesData ? (
              <div className="statusbar-git-empty">
                <LoadingIndicator />
                <span>正在读取分支…</span>
              </div>
            ) : localBranches.length === 0 ? (
              <div className="statusbar-git-empty">没有匹配的分支</div>
            ) : (
              localBranches.map((branch) => {
                const isCurrent = !branch.remote && branch.name === status.branch;
                const isSwitching = busyBranch === branch.name;
                return (
                  <button
                    key={`${branch.remote ? 'remote:' : 'local:'}${branch.name}`}
                    type="button"
                    role="option"
                    aria-selected={isCurrent}
                    aria-current={isCurrent ? 'true' : undefined}
                    className={`statusbar-git-row${isCurrent ? ' is-current' : ''}`}
                    disabled={Boolean(busyBranch)}
                    title={branch.worktree ? `${branch.name}（工作树：${branch.worktree}）` : branch.name}
                    onClick={() => { if (!isCurrent) void handleCheckout(branch); }}
                  >
                    <span className="statusbar-git-row-icon" aria-hidden="true">
                      {isSwitching ? <LoadingIndicator /> : isCurrent ? <Check size={13} /> : <GitBranch size={12} />}
                    </span>
                    <span className="statusbar-git-row-name">{branch.name}</span>
                    {branch.remote && <span className="statusbar-git-tag">远程</span>}
                    {!isCurrent && branch.worktree && <span className="statusbar-git-tag">工作树</span>}
                  </button>
                );
              })
            )}
          </div>

          <footer className="statusbar-git-footer">
            <button
              type="button"
              className="statusbar-git-footer-btn"
              onClick={() => {
                setOpen(false);
                setWorktreesOpen(true);
              }}
            >
              <FolderGit2 size={13} aria-hidden="true" />
              <span>管理工作树{worktreeCount > 1 ? ` (${worktreeCount})` : ''}</span>
            </button>
            <button
              type="button"
              className="statusbar-git-footer-btn"
              onClick={() => {
                setOpen(false);
                onOpenGitSettings();
              }}
            >
              <Settings2 size={13} aria-hidden="true" />
              <span>Git 设置</span>
            </button>
          </footer>
        </PopoverSurface>
      )}

      {worktreesOpen && (
        <Suspense fallback={null}>
          <WorktreesDialog
            cwd={cwd}
            repository={repoId}
            activeCwd={cwd}
            title={repositories.selected?.name || '工作树管理'}
            onOpen={async (targetPath) => {
              setWorktreesOpen(false);
              await onOpenWorktree(targetPath);
            }}
            onClose={() => {
              setWorktreesOpen(false);
              void onRefresh();
            }}
          />
        </Suspense>
      )}
    </div>
  );
}

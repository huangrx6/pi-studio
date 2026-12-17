import { Suspense, lazy, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpFromLine,
  Check,
  ChevronRight,
  Cloud,
  Copy,
  FilePenLine,
  FolderGit2,
  GitBranch,
  GitBranchPlus,
  GitMerge,
  GitPullRequestArrow,
  History,
  Pencil,
  Plus,
  RefreshCw,
  Settings2,
  Trash2,
} from 'lucide-react';
import type {
  GitBranchRef,
  GitBranches,
  GitCheckout,
  GitCheckoutAction,
  GitCommit,
  GitWorkspaceStatus,
} from '../../types/git-types';
import { ActionMenu, type ActionMenuBounds, type MenuAction } from '../../shared/ui/ActionMenu';
import {
  computeAnchoredPopoverPlacement,
  PopoverSurface,
  resolveContentCanvasBounds,
} from '../../shared/ui/PopoverSurface';
import { LoadingIndicator } from '../../shared/ui/LoadingState';
import { errorText } from '../../shared/lib/error-text';
import { useToast } from '../../shared/ui/Toast';
import { gitChangedEvent } from './useGitTools';
import { GitRepositoryPicker } from './GitRepositoryPicker';
import { BranchIcon } from './git-icons';
import { worktreeAvailability, worktreeName } from './worktree-label';
import { StatusBarGitHistory } from './StatusBarGitHistory';
import type { useWorkspaceRepositories } from './useWorkspaceRepositories';
import './styles/statusbar-git-chip.css';

const WorktreesDialog = lazy(() => import('./WorktreesDialog'));
const GitCommitDiffDialog = lazy(() => import('./GitCommitDiffDialog'));

type StatusBarGitChipProps = {
  cwd: string;
  status: GitWorkspaceStatus;
  repositories: ReturnType<typeof useWorkspaceRepositories>;
  onRefresh: () => void | Promise<unknown>;
  onOpenWorktree: (cwd: string) => void | Promise<void>;
  onOpenGitSettings: () => void;
};

type InlinePrompt =
  | { kind: 'create'; startPoint?: string; label: string; value: string }
  | { kind: 'rename'; oldName: string; value: string }
  | { kind: 'delete'; name: string; force: boolean }
  | { kind: 'stash'; value: string };

type BranchMenuState = {
  branch: GitBranchRef;
  x: number;
  y: number;
  align: 'start' | 'end';
  bounds: ActionMenuBounds;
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
  const [activeTab, setActiveTab] = useState<'branches' | 'history'>('branches');
  const [historyBranchFilter, setHistoryBranchFilter] = useState<string>('__current__');
  const [selectedCommitHash, setSelectedCommitHash] = useState('');
  const [historyRefreshSeq, setHistoryRefreshSeq] = useState(0);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [commitDiff, setCommitDiff] = useState<{ commit: GitCommit; filePath?: string } | null>(null);
  const [worktreesOpen, setWorktreesOpen] = useState(false);
  const [branchesData, setBranchesData] = useState<GitBranches | null>(null);
  const [loadingBranches, setLoadingBranches] = useState(false);
  const [busyAction, setBusyAction] = useState('');
  const [query, setQuery] = useState('');
  const [prompt, setPrompt] = useState<InlinePrompt | null>(null);
  const [branchMenu, setBranchMenu] = useState<BranchMenuState | null>(null);
  const [placement, setPlacement] = useState({ below: false, maxHeight: 500 });

  const hostRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const branchMenuRef = useRef<BranchMenuState | null>(null);
  branchMenuRef.current = branchMenu;
  const promptRef = useRef<InlinePrompt | null>(null);
  promptRef.current = prompt;
  const selectedCommitHashRef = useRef('');
  selectedCommitHashRef.current = selectedCommitHash;
  const commitDiffOpenRef = useRef(false);
  commitDiffOpenRef.current = Boolean(commitDiff);

  const panelId = useId();
  const headingId = useId();

  const repoId = repositories.selected?.id || '.';
  const currentBranch = status.branch || (open ? branchesData?.branch : '') || '';
  const branchLabel = currentBranch || (status.commit ? status.commit.slice(0, 7) : 'HEAD');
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
    setBranchesData(null);
    setSelectedCommitHash('');
    setHistoryBranchFilter('__current__');
    setCommitDiff(null);
  }, [cwd, repoId]);

  useEffect(() => {
    if (!open) {
      setBranchMenu(null);
      setPrompt(null);
      setSelectedCommitHash('');
      return;
    }
    setQuery('');
    setPrompt(null);
    setBranchMenu(null);
    void loadBranches();
    if (activeTab === 'history') {
      setHistoryRefreshSeq((n) => n + 1);
    }
  }, [open, loadBranches]);

  useLayoutEffect(() => {
    if (!open) return;
    const update = () => {
      if (!triggerRef.current) return;
      setPlacement(computeAnchoredPopoverPlacement(triggerRef.current, {
        prefer: 'above',
        gap: 8,
        edgePadding: 12,
        maxHeight: 520,
        minPreferredHeight: 280,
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
      if (commitDiffOpenRef.current) return;
      const target = event.target as HTMLElement | null;
      if (hostRef.current?.contains(target)) return;
      if (target?.closest?.('.git-action-menu, .action-menu, .detail-overlay')) return;
      setBranchMenu(null);
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing) {
        if (commitDiffOpenRef.current || branchMenuRef.current) return;
        event.preventDefault();
        event.stopPropagation();
        if (promptRef.current) {
          setPrompt(null);
          return;
        }
        if (selectedCommitHashRef.current) {
          setSelectedCommitHash('');
          return;
        }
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

  const { localBranches, remoteBranches } = useMemo(() => {
    const raw = branchesData?.branches ?? [];
    const needle = query.trim().toLowerCase();
    const matches = needle
      ? raw.filter((item) => item.name.toLowerCase().includes(needle))
      : raw;
    const local = matches
      .filter((item) => !item.remote)
      .sort((a, b) => {
        if (a.name === currentBranch) return -1;
        if (b.name === currentBranch) return 1;
        return a.name.localeCompare(b.name);
      });
    const remote = matches
      .filter((item) => item.remote)
      .sort((a, b) => a.name.localeCompare(b.name));
    return { localBranches: local, remoteBranches: remote };
  }, [branchesData, query, currentBranch]);

  const runCheckoutAction = useCallback(async (
    payload: GitCheckoutAction,
    options: { closeOnSuccess?: boolean; successText?: string; labelKey?: string } = {},
  ) => {
    if (!branchesData || busyAction) return false;
    setBusyAction(options.labelKey || payload.kind);
    setBranchMenu(null);
    try {
      await window.piApi.gitCheckout(cwd, {
        ...payload,
        repository: repoId,
        head: branchesData.head,
        branch: branchesData.branch,
      } as GitCheckout);
      window.dispatchEvent(new CustomEvent(gitChangedEvent, { detail: { cwd, repository: repoId } }));
      await onRefresh();
      if (options.closeOnSuccess) {
        setBranchesData(null);
        setOpen(false);
      } else {
        await loadBranches();
      }
      if (options.successText) {
        toast.success(options.successText);
      }
      return true;
    } catch (cause) {
      toast.error(errorText(cause));
      return false;
    } finally {
      setBusyAction('');
    }
  }, [branchesData, busyAction, cwd, repoId, onRefresh, loadBranches, toast]);

  const handleOpenWorktreePath = useCallback(async (targetPath: string) => {
    if (!targetPath || busyAction) return;
    setBusyAction(targetPath);
    setBranchMenu(null);
    try {
      const opened = await window.piApi.gitWorktree(cwd, {
        repository: repoId,
        kind: 'open',
        path: targetPath,
      });
      setOpen(false);
      await onOpenWorktree(opened);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusyAction('');
    }
  }, [busyAction, cwd, repoId, onOpenWorktree, toast]);

  const openBranchSubmenu = (branch: GitBranchRef, event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const target = event.currentTarget;
    const rect = target.getBoundingClientRect();
    const bounds = resolveContentCanvasBounds(target, 10);
    const panelRect = panelRef.current?.getBoundingClientRect() ?? rect;
    const menuWidth = 228;
    if (event.type === 'contextmenu') {
      const openLeft = event.clientX + menuWidth > bounds.right && event.clientX - menuWidth >= bounds.left;
      setBranchMenu({ branch, x: event.clientX, y: event.clientY, align: openLeft ? 'end' : 'start', bounds });
      return;
    }
    const gap = 6;
    if (panelRect.right + gap + menuWidth <= bounds.right) {
      setBranchMenu({ branch, x: panelRect.right + gap, y: rect.top, align: 'start', bounds });
    } else if (panelRect.left - gap - menuWidth >= bounds.left) {
      setBranchMenu({ branch, x: panelRect.left - gap, y: rect.top, align: 'end', bounds });
    } else {
      setBranchMenu({ branch, x: rect.right, y: rect.top, align: 'end', bounds });
    }
  };

  const buildBranchMenuItems = (branch: GitBranchRef): MenuAction[] => {
    const isCurrent = !branch.remote && branch.name === currentBranch;
    const occupied = Boolean(branch.worktree) && !isCurrent;
    const startPoint = branch.remote ? `refs/remotes/${branch.name}` : branch.name;
    const busy = Boolean(busyAction);
    const items: MenuAction[] = [];

    if (!isCurrent) {
      if (occupied && branch.worktree) {
        items.push({
          label: '打开所在工作树',
          description: worktreeName(branch.worktree, status.worktree.mainPath),
          icon: FolderGit2,
          disabled: busy,
          run: () => {
            void handleOpenWorktreePath(branch.worktree);
          },
        });
      }
      items.push({
        label: branch.remote ? '检出为本地分支' : '切换到此分支',
        ...(occupied ? { description: '该分支已在其他工作树检出' } : {}),
        icon: BranchIcon,
        disabled: busy || occupied,
        run: () => {
          void runCheckoutAction(
            { kind: 'switch', name: branch.name, remoteBranch: branch.remote },
            { closeOnSuccess: true, successText: `已切换到分支 ${branch.name}`, labelKey: branch.name },
          );
        },
      });
      if (dirtyCount > 0 && !occupied) {
        items.push({
          label: '暂存并切换 (Smart)',
          icon: Archive,
          disabled: busy,
          run: () => {
            void runCheckoutAction(
              { kind: 'smartSwitch', name: branch.name, remoteBranch: branch.remote },
              { closeOnSuccess: true, successText: `已暂存修改并切换到 ${branch.name}`, labelKey: branch.name },
            );
          },
        });
      }
    } else {
      items.push(
        {
          label: '拉取当前分支',
          icon: ArrowDownToLine,
          disabled: busy,
          run: () => { void runCheckoutAction({ kind: 'quickPull' }, { successText: '已拉取最新更新' }); },
        },
        {
          label: '推送当前分支',
          icon: ArrowUpFromLine,
          disabled: busy,
          run: () => { void runCheckoutAction({ kind: 'quickPush' }, { successText: '推送完成' }); },
        },
      );
    }

    items.push({
      label: '查看提交历史',
      icon: History,
      dividerBefore: true,
      run: () => {
        setBranchMenu(null);
        setPrompt(null);
        setSelectedCommitHash('');
        setHistoryBranchFilter(branch.name);
        setActiveTab('history');
      },
    });

    items.push({
      label: '从此分支新建分支…',
      icon: GitBranchPlus,
      disabled: busy,
      run: () => {
        setBranchMenu(null);
        setPrompt({ kind: 'create', startPoint, label: `基于 ${branch.name} 新建分支`, value: '' });
      },
    });

    if (!isCurrent && currentBranch) {
      items.push(
        {
          label: `合并到 ${currentBranch}`,
          icon: GitMerge,
          disabled: busy,
          run: () => {
            void runCheckoutAction(
              { kind: 'merge', name: branch.name, remoteBranch: branch.remote },
              { successText: `已将 ${branch.name} 合并到 ${currentBranch}` },
            );
          },
        },
        {
          label: '变基到此分支 (Rebase)',
          icon: GitPullRequestArrow,
          disabled: busy,
          run: () => {
            void runCheckoutAction(
              { kind: 'rebase', name: branch.name, remoteBranch: branch.remote },
              { successText: `已将 ${currentBranch} 变基到 ${branch.name}` },
            );
          },
        },
      );
    }

    if (!branch.remote) {
      items.push({
        label: '重命名分支…',
        icon: Pencil,
        dividerBefore: true,
        disabled: busy || occupied,
        run: () => {
          setBranchMenu(null);
          setPrompt({ kind: 'rename', oldName: branch.name, value: branch.name });
        },
      });
      if (!isCurrent) {
        items.push({
          label: '删除分支…',
          icon: Trash2,
          destructive: true,
          disabled: busy || occupied,
          run: () => {
            setBranchMenu(null);
            setPrompt({ kind: 'delete', name: branch.name, force: false });
          },
        });
      }
    }

    items.push({
      label: '复制分支名',
      icon: Copy,
      dividerBefore: true,
      run: () => {
        setBranchMenu(null);
        void navigator.clipboard.writeText(branch.name).catch(() => {});
        toast.success(`已复制 ${branch.name}`);
      },
    });

    return items;
  };

  const submitPrompt = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!prompt) return;
    if (prompt.kind === 'create') {
      const name = prompt.value.trim();
      if (!name) return;
      const ok = await runCheckoutAction(
        { kind: 'create', name, startPoint: prompt.startPoint },
        { closeOnSuccess: true, successText: `已新建并切换到分支 ${name}` },
      );
      if (ok) setPrompt(null);
      return;
    }
    if (prompt.kind === 'rename') {
      const newName = prompt.value.trim();
      if (!newName || newName === prompt.oldName) { setPrompt(null); return; }
      const ok = await runCheckoutAction(
        { kind: 'branchRename', oldName: prompt.oldName, newName },
        { successText: `已重命名为 ${newName}` },
      );
      if (ok) setPrompt(null);
      return;
    }
    if (prompt.kind === 'delete') {
      const ok = await runCheckoutAction(
        { kind: 'branchDelete', name: prompt.name, force: prompt.force },
        { successText: `已删除分支 ${prompt.name}` },
      );
      if (ok) setPrompt(null);
      return;
    }
    if (prompt.kind === 'stash') {
      const ok = await runCheckoutAction(
        { kind: 'stashPush', message: prompt.value.trim() || undefined },
        { successText: '修改已暂存到 Stash' },
      );
      if (ok) setPrompt(null);
    }
  };

  const trimmedQuery = query.trim();
  const canQuickCreateFromQuery = Boolean(
    trimmedQuery
    && branchesData
    && !branchesData.branches.some((b) => !b.remote && b.name === trimmedQuery),
  );

  const scopeLabel = status.worktree?.isWorktree ? '工作树' : '项目主目录';
  const tooltipParts = [
    `${scopeLabel} · 当前分支：${branchLabel}`,
    status.worktree?.path || cwd,
    dirtyCount > 0 ? `${dirtyCount} 项未提交改动` : '工作区干净',
    ahead > 0 ? `领先 ${ahead}` : '',
    behind > 0 ? `落后 ${behind}` : '',
    worktreeCount > 1 ? `${worktreeCount} 个工作树` : '',
  ].filter(Boolean);

  const renderBranchSection = (label: string, items: GitBranchRef[], remote: boolean) => {
    if (!items.length) return null;
    const RowIcon = remote ? Cloud : GitBranch;
    return (
      <section className="statusbar-git-group" key={label}>
        <h3 className="statusbar-git-group-title">{label}</h3>
        {items.map((branch) => {
          const isCurrent = !branch.remote && branch.name === currentBranch;
          const occupied = Boolean(branch.worktree) && !isCurrent;
          const isSwitching = busyAction === branch.name;
          const tree = occupied ? status.worktrees.find((item) => item.path === branch.worktree) : undefined;
          const owner = occupied ? worktreeName(branch.worktree, status.worktree.mainPath) : '';
          const occupancy = tree && tree.unavailable ? worktreeAvailability(tree) : '工作树';
          const isMenuTarget = branchMenu?.branch.name === branch.name && branchMenu.branch.remote === branch.remote;
          return (
            <button
              key={`${branch.remote ? 'remote:' : 'local:'}${branch.name}`}
              type="button"
              role="option"
              aria-selected={isCurrent}
              aria-current={isCurrent ? 'true' : undefined}
              aria-haspopup="menu"
              aria-expanded={isMenuTarget || undefined}
              className={`statusbar-git-row${isCurrent ? ' is-current' : ''}${isMenuTarget ? ' is-menu-open' : ''}`}
              disabled={Boolean(busyAction)}
              title={occupied
                ? `${branch.name}（工作树：${branch.worktree}）· 点击或右键打开分支操作`
                : `点击或右键查看「${branch.name}」操作`}
              onClick={(event) => openBranchSubmenu(branch, event)}
              onContextMenu={(event) => openBranchSubmenu(branch, event)}
            >
              <span className="statusbar-git-row-icon" aria-hidden="true">
                {isSwitching ? <LoadingIndicator /> : isCurrent ? <Check size={13} /> : <RowIcon size={12} />}
              </span>
              <span className="statusbar-git-row-name">{branch.name}</span>
              {occupied && <span className="statusbar-git-tag" title={owner}>{occupancy}</span>}
              <ChevronRight className="statusbar-git-row-arrow" size={12} aria-hidden="true" />
            </button>
          );
        })}
      </section>
    );
  };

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
        <span className="statusbar-git-scope">{scopeLabel}</span>
        <span className="statusbar-git-sep" aria-hidden="true">·</span>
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
          className={`statusbar-git-panel${placement.below ? ' is-below' : ''}${activeTab === 'history' ? ' is-history' : ''}`}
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
                aria-label={activeTab === 'history' ? '刷新提交历史' : '刷新分支'}
                title={activeTab === 'history' ? '刷新提交历史' : '刷新分支'}
                disabled={activeTab === 'history' ? loadingHistory : loadingBranches}
                onClick={() => {
                  void onRefresh();
                  if (activeTab === 'history') {
                    setHistoryRefreshSeq((n) => n + 1);
                  } else {
                    void loadBranches();
                  }
                }}
              >
                <RefreshCw size={12} />
              </button>
            </>
          }
          closeLabel="关闭 Git 面板"
          onClose={() => {
            setBranchMenu(null);
            setOpen(false);
            triggerRef.current?.focus({ preventScroll: true });
          }}
        >
          {repositories.repositories.length > 1 && (
            <div className="statusbar-git-repo-row">
              <GitRepositoryPicker label="切换 Git 仓库" />
            </div>
          )}

          <div className="statusbar-git-tabs" role="tablist" aria-label="Git 面板视图">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'branches'}
              className={activeTab === 'branches' ? 'is-active' : undefined}
              onClick={() => {
                setBranchMenu(null);
                setActiveTab('branches');
              }}
            >
              <GitBranch size={12} aria-hidden="true" />
              <span>分支</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'history'}
              className={activeTab === 'history' ? 'is-active' : undefined}
              onClick={() => {
                setBranchMenu(null);
                setPrompt(null);
                setActiveTab('history');
              }}
            >
              <History size={12} aria-hidden="true" />
              <span>提交历史</span>
            </button>
          </div>

          {activeTab === 'history' ? (
            <StatusBarGitHistory
              cwd={cwd}
              repository={repoId}
              branchFilter={historyBranchFilter}
              refreshSeq={historyRefreshSeq}
              selectedHash={selectedCommitHash}
              onBranchFilterChange={(next) => {
                setSelectedCommitHash('');
                setHistoryBranchFilter(next);
              }}
              onSelectHash={setSelectedCommitHash}
              onOpenCommitDiff={(commit, filePath) => setCommitDiff({ commit, filePath })}
              onLoadingChange={setLoadingHistory}
            />
          ) : (
            <>
              <div className="statusbar-git-quick-actions" role="toolbar" aria-label="快捷 Git 操作">
            <button
              type="button"
              title="获取远程更新 (Fetch All)"
              disabled={!branchesData || Boolean(busyAction) || loadingBranches}
              onClick={() => void runCheckoutAction({ kind: 'fetch' }, { successText: '已获取远程更新' })}
            >
              <RefreshCw size={12} className={busyAction === 'fetch' ? 'spin' : undefined} aria-hidden="true" />
              <span>获取</span>
            </button>
            <button
              type="button"
              title={behind > 0 ? `拉取更新（落后 ${behind} 个提交）` : '拉取更新 (Pull)'}
              disabled={!branchesData || Boolean(busyAction) || loadingBranches || !currentBranch}
              onClick={() => void runCheckoutAction({ kind: 'quickPull' }, { successText: '拉取完成' })}
            >
              <ArrowDownToLine size={12} aria-hidden="true" />
              <span>拉取</span>
              {behind > 0 && <em className="statusbar-git-quick-badge">{behind}</em>}
            </button>
            <button
              type="button"
              title={ahead > 0 ? `推送更新（领先 ${ahead} 个提交）` : '推送更新 (Push)'}
              disabled={!branchesData || Boolean(busyAction) || loadingBranches || !currentBranch}
              onClick={() => void runCheckoutAction({ kind: 'quickPush' }, { successText: '推送完成' })}
            >
              <ArrowUpFromLine size={12} aria-hidden="true" />
              <span>推送</span>
              {ahead > 0 && <em className="statusbar-git-quick-badge">{ahead}</em>}
            </button>
            <button
              type="button"
              title="从当前 HEAD 新建分支"
              className={prompt?.kind === 'create' && !prompt.startPoint ? 'is-active' : undefined}
              disabled={!branchesData || Boolean(busyAction) || loadingBranches}
              onClick={() => setPrompt((prev) => (prev?.kind === 'create' && !prev.startPoint
                ? null
                : { kind: 'create', label: '新建分支', value: trimmedQuery }))}
            >
              <Plus size={12} aria-hidden="true" />
              <span>新建</span>
            </button>
          </div>

          <div className="statusbar-git-search-row">
            <input
              ref={searchRef}
              type="search"
              className="statusbar-git-search"
              value={query}
              placeholder="筛选本地或远程分支…"
              aria-label="筛选分支"
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>

          {prompt && (
            <form className="statusbar-git-inline-prompt" onSubmit={(event) => void submitPrompt(event)}>
              {prompt.kind === 'delete' ? (
                <>
                  <p>确认删除本地分支 <code>{prompt.name}</code>？</p>
                  <label className="statusbar-git-inline-check">
                    <input
                      type="checkbox"
                      checked={prompt.force}
                      onChange={(event) => setPrompt({ ...prompt, force: event.target.checked })}
                    />
                    <span>强制删除（即使尚未合并）</span>
                  </label>
                  <div className="statusbar-git-inline-actions">
                    <button type="button" onClick={() => setPrompt(null)}>取消</button>
                    <button type="submit" className="is-danger" disabled={Boolean(busyAction)}>删除</button>
                  </div>
                </>
              ) : (
                <>
                  <label className="statusbar-git-inline-field">
                    <span>
                      {prompt.kind === 'create'
                        ? prompt.label
                        : prompt.kind === 'rename'
                          ? `重命名 ${prompt.oldName}`
                          : '暂存说明（可选）'}
                    </span>
                    <input
                      type="text"
                      className="statusbar-git-create-input"
                      autoFocus
                      placeholder={prompt.kind === 'stash' ? '如：切分支前临时保存' : '输入分支名，如 feat/xxx'}
                      value={prompt.value}
                      disabled={Boolean(busyAction)}
                      onChange={(event) => setPrompt({ ...prompt, value: event.target.value })}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape') {
                          event.preventDefault();
                          event.stopPropagation();
                          setPrompt(null);
                        }
                      }}
                    />
                  </label>
                  <div className="statusbar-git-inline-actions">
                    <button type="button" onClick={() => setPrompt(null)}>取消</button>
                    <button
                      type="submit"
                      className="is-primary"
                      disabled={Boolean(busyAction) || (prompt.kind !== 'stash' && !prompt.value.trim())}
                    >
                      {prompt.kind === 'create' ? '创建并切换' : prompt.kind === 'rename' ? '保存' : '暂存'}
                    </button>
                  </div>
                </>
              )}
            </form>
          )}

          <div className="statusbar-git-list" role="listbox" aria-label="分支列表">
            {loadingBranches && !branchesData ? (
              <div className="statusbar-git-empty">
                <LoadingIndicator />
                <span>正在读取分支…</span>
              </div>
            ) : localBranches.length === 0 && remoteBranches.length === 0 ? (
              <div className="statusbar-git-empty">没有匹配的分支</div>
            ) : (
              <>
                {renderBranchSection('本地分支', localBranches, false)}
                {renderBranchSection('远程分支', remoteBranches, true)}
              </>
            )}
            {canQuickCreateFromQuery && (
              <button
                type="button"
                className="statusbar-git-quick-create"
                disabled={Boolean(busyAction)}
                onClick={() => void runCheckoutAction(
                  { kind: 'create', name: trimmedQuery },
                  { closeOnSuccess: true, successText: `已新建并切换到分支 ${trimmedQuery}` },
                )}
              >
                <Plus size={12} aria-hidden="true" />
                <span>创建并切换到 <b>{trimmedQuery}</b></span>
              </button>
            )}
          </div>

              {dirtyCount > 0 && (
                <div className="statusbar-git-dirty-bar">
                  <FilePenLine size={12} aria-hidden="true" />
                  <span>{status.groupedUntracked ? `至少 ${dirtyCount}` : dirtyCount} 项未提交修改</span>
                  <button
                    type="button"
                    className="statusbar-git-dirty-stash"
                    disabled={!branchesData || Boolean(busyAction) || loadingBranches}
                    onClick={() => setPrompt({ kind: 'stash', value: '' })}
                  >
                    <Archive size={12} aria-hidden="true" />
                    <span>Stash</span>
                  </button>
                </div>
              )}
            </>
          )}

          <footer className="statusbar-git-footer">
            <button
              type="button"
              className="statusbar-git-footer-btn"
              onClick={() => {
                setBranchMenu(null);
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
                setBranchMenu(null);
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

      {open && branchMenu && (
        <ActionMenu
          x={branchMenu.x}
          y={branchMenu.y}
          align={branchMenu.align}
          bounds={branchMenu.bounds}
          topLayer
          className="git-action-menu"
          label={`${branchMenu.branch.name} 分支操作`}
          items={buildBranchMenuItems(branchMenu.branch)}
          onClose={() => setBranchMenu(null)}
        />
      )}

      {commitDiff && (
        <Suspense fallback={null}>
          <GitCommitDiffDialog
            cwd={cwd}
            repository={repoId}
            commit={commitDiff.commit}
            initialFilePath={commitDiff.filePath}
            onClose={() => setCommitDiff(null)}
          />
        </Suspense>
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

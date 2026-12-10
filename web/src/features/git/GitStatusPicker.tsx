import { lazy, Suspense, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import {
  Check,
  ChevronDown,
  FolderGit2,
  Folders,
  GitCommitHorizontal,
  PanelRightOpen,
  Search,
  Settings2,
} from 'lucide-react';
import { HintButton } from '../../shared/ui/HintButton';
import { PopoverSurface, resolveContentCanvasBounds } from '../../shared/ui/PopoverSurface';
import { isComposingKey, menuFocusIndex } from '../../shared/lib/keyboard-navigation';
import type { GitWorkspaceStatus } from '../../types/git-types';
import { BranchIcon } from './git-icons';
import { BranchOptions } from './GitBranchPicker';
import { GitDirectory } from './GitSettingsList';
import { WorktreeOptions } from './GitWorktreePicker';
import { resolveGitStatusSummary, type GitStatusTab } from './git-status-panel-model';
import { useGitRepositories } from './useWorkspaceRepositories';
import { worktreeHint } from './worktree-label';
import './styles/git-branch.css';

const WorktreesDialog = lazy(() => import('./WorktreesDialog'));

type GitStatusPickerProps = {
  cwd: string;
  status?: GitWorkspaceStatus | null;
  onOpenGit?: () => void;
  onOpenWorktree: (path: string) => Promise<void>;
};

const TAB_PLACEHOLDERS: Record<GitStatusTab, string> = {
  branches: '搜索或创建分支',
  worktrees: '搜索工作树名称、分支或路径',
  repositories: '搜索项目仓库',
};

const TAB_LABELS: Record<GitStatusTab, string> = {
  branches: '分支',
  worktrees: '工作树',
  repositories: '仓库',
};

/** 状态栏统一的 Git 入口：在一个浮层中切换分支、工作树与项目仓库。 */
export function GitStatusPicker({ cwd, status, onOpenGit, onOpenWorktree }: GitStatusPickerProps) {
  const { repositories, selected, select } = useGitRepositories();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<GitStatusTab>('branches');
  const [slideDir, setSlideDir] = useState<'none' | 'left' | 'right'>('none');
  const [query, setQuery] = useState('');
  const [managing, setManaging] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const menuId = useId();

  const summary = resolveGitStatusSummary({ repositories, selected, status });

  const activeTab: GitStatusTab = summary
    ? (summary.tabs.includes(tab) ? tab : summary.defaultTab)
    : 'branches';
  const activeTabIndex = summary ? Math.max(0, summary.tabs.indexOf(activeTab)) : 0;

  function close() {
    setOpen(false);
    setSlideDir('none');
    trigger.current?.focus({ preventScroll: true });
  }

  function openManage() {
    setOpen(false);
    setSlideDir('none');
    setManaging(true);
  }

  function selectTab(next: GitStatusTab) {
    if (next === activeTab) return;
    const nextIndex = summary ? summary.tabs.indexOf(next) : -1;
    setSlideDir(nextIndex >= 0 && nextIndex < activeTabIndex ? 'left' : 'right');
    setTab(next);
    setQuery('');
    requestAnimationFrame(() => searchInput.current?.focus({ preventScroll: true }));
  }

  useEffect(() => {
    setOpen(false);
    setSlideDir('none');
    setQuery('');
  }, [cwd]);

  useLayoutEffect(() => {
    if (!open) return;
    const align = () => {
      if (!anchor.current || !menu.current) return;
      const bounds = anchor.current.getBoundingClientRect();
      const canvasBounds = resolveContentCanvasBounds(anchor.current, 10);
      const maxWidth = Math.max(240, Math.floor(canvasBounds.right - canvasBounds.left));
      menu.current.style.maxWidth = maxWidth + 'px';
      const menuWidth = menu.current.offsetWidth;
      const openBelow = bounds.top < innerHeight / 2;
      const preferredLeft = bounds.left > (canvasBounds.left + canvasBounds.right) / 2
        ? bounds.right - menuWidth
        : bounds.left;
      menu.current.style.left = Math.max(canvasBounds.left, Math.min(preferredLeft, canvasBounds.right - menuWidth)) + 'px';
      if (openBelow) {
        const top = Math.max(bounds.bottom + 8, canvasBounds.top);
        menu.current.style.top = top + 'px';
        menu.current.style.bottom = 'auto';
        menu.current.style.maxHeight = Math.max(160, Math.floor(canvasBounds.bottom - top)) + 'px';
        menu.current.style.transformOrigin = bounds.left > (canvasBounds.left + canvasBounds.right) / 2 ? 'top right' : 'top left';
      } else {
        const bottomEdge = Math.min(bounds.top - 8, canvasBounds.bottom);
        menu.current.style.top = 'auto';
        menu.current.style.bottom = (innerHeight - bottomEdge) + 'px';
        menu.current.style.maxHeight = Math.max(160, Math.floor(bottomEdge - canvasBounds.top)) + 'px';
        menu.current.style.transformOrigin = bounds.left > (canvasBounds.left + canvasBounds.right) / 2 ? 'bottom right' : 'bottom left';
      }
    };
    align();
    const region = anchor.current?.closest<HTMLElement>('.content-region');
    const canvas = region?.querySelector<HTMLElement>(':scope > .shell-canvas') ?? region;
    const ro = canvas && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(align) : null;
    if (canvas) ro?.observe(canvas);
    window.addEventListener('resize', align);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', align);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest?.('.action-menu, [role="menu"]')) return;
      if (!anchor.current?.contains(target)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [open]);

  if (!selected || !summary) return null;

  const TriggerIcon = summary.branchLabel
    ? (summary.isDetached ? GitCommitHorizontal : BranchIcon)
    : FolderGit2;
  const worktreePath = status?.available ? status.worktree.path || '' : '';
  const hasWorktree = Boolean(worktreePath);
  const trimmedQuery = query.trim();
  const dirtyLabel = status?.groupedUntracked ? `至少 ${summary.dirtyCount}` : String(summary.dirtyCount);

  const hintLines = [
    summary.showRepo ? `仓库：${summary.repoLabel}` : undefined,
    summary.branchLabel ? `分支：${summary.branchLabel}` : undefined,
    worktreePath && status
      ? `工作树：${worktreeHint(worktreePath, worktreePath === status.worktree.mainPath)}`
      : undefined,
    summary.dirtyCount > 0 ? `${dirtyLabel} 项未提交修改` : undefined,
  ].filter(Boolean).join('\n');

  const ariaLabel = [
    'Git 面板',
    summary.showRepo ? `仓库 ${summary.repoLabel}` : undefined,
    summary.branchLabel ? `分支 ${summary.branchLabel}` : undefined,
    summary.isLinkedWorktree && summary.worktreeLabel ? `工作树 ${summary.worktreeLabel}` : undefined,
  ].filter(Boolean).join('，');

  const matchedRepos = repositories.filter(repo => {
    if (!trimmedQuery) return true;
    const needle = trimmedQuery.toLowerCase();
    return repo.name.toLowerCase().includes(needle) || repo.id.toLowerCase().includes(needle);
  });

  function tabBadge(item: GitStatusTab): number | undefined {
    if (item === 'repositories' && repositories.length > 1) return repositories.length;
    if (item === 'worktrees' && status?.available && status.worktrees.length > 1) return status.worktrees.length;
    return undefined;
  }

  return (
    <div className="git-status-context" role="group" aria-label="Git 工作目录">
      <div
        className="git-context-picker"
        ref={anchor}
        onKeyDown={event => {
          if (isComposingKey(event.nativeEvent)) return;
          if (open && event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            close();
            return;
          }
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          event.preventDefault();
          if (!open) {
            setQuery('');
            setSlideDir('none');
            setTab(summary.defaultTab);
            setOpen(true);
            return;
          }
          const buttons = Array.from(
            menu.current?.querySelectorAll<HTMLButtonElement>('.git-branch-options button:not(:disabled), .git-branch-create:not(:disabled), .git-panel-footer-action:not(:disabled)') || [],
          );
          const next = menuFocusIndex(event.key, buttons.indexOf(document.activeElement as HTMLButtonElement), buttons.length, true);
          if (next !== null) buttons[next].focus();
        }}
      >
        <HintButton
          ref={trigger}
          className="git-context-trigger git-status-trigger"
          aria-label={ariaLabel}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? menuId : undefined}
          hint={hintLines}
          placement="above"
          onClick={() => {
            if (!open) {
              setQuery('');
              setSlideDir('none');
              setTab(summary.defaultTab);
            }
            setOpen(!open);
          }}
        >
          <TriggerIcon aria-hidden="true" />
          {summary.showRepo && (
            <span className="git-status-repo">{summary.repoLabel}</span>
          )}
          {summary.showRepo && summary.branchLabel && (
            <span className="git-status-sep" aria-hidden="true">/</span>
          )}
          {summary.branchLabel && (
            <span className="git-status-branch">{summary.branchLabel}</span>
          )}
          {summary.isLinkedWorktree && (
            <Folders className="git-status-worktree-mark" aria-hidden="true" />
          )}
          {summary.dirtyCount > 0 && (
            <span className="git-status-dirty-badge" aria-label={`${dirtyLabel} 项未提交修改`}>
              {status?.groupedUntracked ? `≥${summary.dirtyCount}` : summary.dirtyCount}
            </span>
          )}
          <ChevronDown className="git-status-chevron" aria-hidden="true" />
        </HintButton>

        {open && (
          <PopoverSurface topLayer ref={menu} id={menuId} className="git-branch-menu git-status-panel" role="dialog" aria-label="Git 面板">
            <div className="git-panel-header">
              <div className="git-panel-header-top">
                <span className="git-panel-repo-name">
                  <FolderGit2 aria-hidden="true" />
                  <span>{summary.repoLabel}</span>
                </span>
                {summary.dirtyCount > 0 && (
                  <span className="git-panel-dirty-pill">{dirtyLabel} 项变更</span>
                )}
              </div>
              {status?.available && (
                <div className="git-panel-directory">
                  <span>{status.worktree.isWorktree ? '链接工作树' : '主工作树'}</span>
                  <GitDirectory path={status.worktree.path || cwd} />
                </div>
              )}
            </div>

            {summary.tabs.length > 1 && (
              <div
                className="git-panel-tabs"
                role="tablist"
                aria-label="Git 视图"
                style={{
                  '--git-tab-count': summary.tabs.length,
                  '--git-tab-index': activeTabIndex,
                } as CSSProperties}
              >
                <span className="git-panel-tab-indicator" aria-hidden="true" />
                {summary.tabs.map(item => {
                  const badge = tabBadge(item);
                  return (
                    <button
                      key={item}
                      type="button"
                      role="tab"
                      className="git-panel-tab"
                      aria-selected={activeTab === item}
                      onClick={() => selectTab(item)}
                    >
                      <span>{TAB_LABELS[item]}</span>
                      {badge !== undefined && <span className="git-panel-tab-count">{badge}</span>}
                    </button>
                  );
                })}
              </div>
            )}

            <label className="git-branch-search">
              <Search aria-hidden="true" />
              <input
                ref={searchInput}
                autoFocus
                placeholder={TAB_PLACEHOLDERS[activeTab]}
                aria-label={TAB_PLACEHOLDERS[activeTab]}
                value={query}
                onChange={event => setQuery(event.target.value)}
              />
            </label>

            <div className="git-panel-body">
              <div
                key={`${activeTab}:${selected.id}`}
                className={`git-panel-pane${slideDir === 'right' ? ' is-slide-right' : slideDir === 'left' ? ' is-slide-left' : ''}`}
              >
                {activeTab === 'branches' && status?.available && (
                  <BranchOptions
                    key={selected.id}
                    cwd={cwd}
                    repository={selected.id}
                    status={status}
                    onOpenGit={onOpenGit}
                    query={trimmedQuery}
                    close={close}
                    showDirectory={false}
                    showOpenGit={false}
                  />
                )}

                {activeTab === 'worktrees' && status?.available && (
                  <WorktreeOptions
                    key={selected.id}
                    cwd={cwd}
                    repository={selected.id}
                    status={status}
                    onOpen={onOpenWorktree}
                    query={trimmedQuery}
                    close={close}
                    onManage={openManage}
                    showManage={false}
                  />
                )}

                {activeTab === 'repositories' && (
                  <div className="git-branch-options git-repo-options">
                    {matchedRepos.map(repo => {
                      const current = repo.id === selected.id;
                      const title = repo.id === '.' ? repo.name : repo.id;
                      return (
                        <button
                          key={repo.id}
                          type="button"
                          aria-current={current || undefined}
                          title={repo.id === '.' ? '工作区所在仓库' : repo.id}
                          onClick={() => {
                            select(repo.id);
                            setQuery('');
                            if (summary.tabs.includes('branches')) {
                              setSlideDir('left');
                              setTab('branches');
                            }
                          }}
                        >
                          <FolderGit2 aria-hidden="true" />
                          <span className="git-worktree-option">
                            <span><strong>{title}</strong></span>
                            {repo.id === '.' && <span className="git-path">工作区所在仓库</span>}
                          </span>
                          {current && <Check aria-label="当前仓库" />}
                        </button>
                      );
                    })}
                    {!matchedRepos.length && (
                      <p className="git-branch-empty" role="status">没有匹配的仓库</p>
                    )}
                  </div>
                )}
              </div>
            </div>

            {(onOpenGit || hasWorktree) && (
              <div className="git-panel-footer">
                {onOpenGit && (
                  <button
                    type="button"
                    className="git-panel-footer-action"
                    onClick={() => { close(); onOpenGit(); }}
                  >
                    <PanelRightOpen aria-hidden="true" />
                    <span>打开 Git</span>
                  </button>
                )}
                {hasWorktree && (
                  <button
                    type="button"
                    className="git-panel-footer-action"
                    onClick={openManage}
                  >
                    <Settings2 aria-hidden="true" />
                    <span>管理工作树</span>
                  </button>
                )}
              </div>
            )}
          </PopoverSurface>
        )}
      </div>

      {managing && hasWorktree && (
        <Suspense fallback={null}>
          <WorktreesDialog
            cwd={cwd}
            repository={selected.id}
            activeCwd={cwd}
            title="管理工作树"
            onClose={() => setManaging(false)}
            onOpen={async target => {
              await onOpenWorktree(target);
              setManaging(false);
            }}
          />
        </Suspense>
      )}
    </div>
  );
}

import { useState } from 'react';
import {
  Archive,
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  ChevronRight,
  Cloud,
  Copy,
  FilePenLine,
  GitBranchPlus,
  GitCommitHorizontal,
  GitMerge,
  GitPullRequestArrow,
  PanelRightOpen,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { BranchIcon } from './git-icons';
import { ActionMenu, type ActionMenuBounds, type MenuAction } from '../../shared/ui/ActionMenu';
import { resolveContentCanvasBounds } from '../../shared/ui/PopoverSurface';
import type { GitBranchRef, GitCheckout, GitCheckoutAction, GitWorkspaceStatus } from '../../types/git-types';
import { useToast } from '../../shared/ui/Toast';
import { gitChangedEvent } from './useGitTools';
import { GitContextPicker, useGitPickerData } from './GitContextPicker';
import { GitDirectory } from './GitSettingsList';
import { worktreeAvailability, worktreeName } from './worktree-label';

type BranchPickerProps = { cwd: string; repository: string; status: GitWorkspaceStatus; onOpenGit?: () => void };
const readBranches = (cwd: string, repository: string) => window.piApi.gitBranches(cwd, repository);

type InlinePrompt =
  | { kind: 'create'; startPoint?: string; label: string; value: string }
  | { kind: 'rename'; oldName: string; value: string }
  | { kind: 'delete'; name: string; force: boolean }
  | { kind: 'stash'; value: string };

export function GitBranchPicker(props: BranchPickerProps) {
  const { status, cwd } = props;
  const branch = status.branch || (status.commit && '游离 ' + status.commit);
  if (!branch) return null;
  return <GitContextPicker label="切换分支" value={branch} icon={status.branch ? BranchIcon : GitCommitHorizontal}
    title={'切换分支 · ' + branch + '\n' + (status.worktree.path || cwd)} placeholder="搜索或创建分支">
    {(query, close) => <BranchOptions {...props} query={query} close={close} />}
  </GitContextPicker>;
}

export function BranchOptions({ status, cwd, repository, onOpenGit, query, close, showDirectory = true, showOpenGit = true }: BranchPickerProps & {
  query: string; close: () => void; showDirectory?: boolean; showOpenGit?: boolean;
}) {
  const toast = useToast();
  const { data, loading, error } = useGitPickerData(cwd, repository, readBranches);
  const [busy, setBusy] = useState(false);
  const [branchMenu, setBranchMenu] = useState<{
    branch: GitBranchRef;
    x: number;
    y: number;
    align: 'start' | 'end';
    bounds: ActionMenuBounds;
  } | null>(null);
  const [prompt, setPrompt] = useState<InlinePrompt | null>(null);

  const matches = data?.branches.filter(b => b.name.toLowerCase().includes(query.toLowerCase())) || [];
  const currentBranch = data?.branch || status.branch || '';
  const dirtyCount = status.dirty.total;
  const ahead = status.upstream?.ahead || 0;
  const behind = status.upstream?.behind || 0;

  async function runCheckoutAction(
    payload: GitCheckoutAction,
    options: { closeOnSuccess?: boolean; successText?: string } = {},
  ) {
    if (!data || loading || busy) return false;
    setBusy(true);
    setBranchMenu(null);
    try {
      await window.piApi.gitCheckout(cwd, {
        ...payload,
        repository,
        head: data.head,
        branch: data.branch,
      } as GitCheckout);
      if (options.closeOnSuccess) {
        close();
      } else if (options.successText) {
        toast.success(options.successText);
      }
      return true;
    } catch (cause) {
      toast.error(cause);
      return false;
    } finally {
      setBusy(false);
      window.dispatchEvent(new Event(gitChangedEvent));
    }
  }

  function openBranchSubmenu(branch: GitBranchRef, event: React.MouseEvent<HTMLButtonElement>) {
    event.preventDefault();
    event.stopPropagation();
    const target = event.currentTarget;
    const rect = target.getBoundingClientRect();
    const bounds = resolveContentCanvasBounds(target, 10);
    const panelRect = target.closest<HTMLElement>('.git-status-panel, .git-branch-menu')?.getBoundingClientRect() ?? rect;
    const menuWidth = 224;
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
  }

  function buildBranchMenuItems(branch: GitBranchRef): MenuAction[] {
    const isCurrent = !branch.remote && branch.name === currentBranch;
    const occupied = Boolean(branch.worktree) && !isCurrent;
    const startPoint = branch.remote ? `refs/remotes/${branch.name}` : branch.name;
    const items: MenuAction[] = [];

    if (!isCurrent) {
      items.push({
        label: branch.remote ? '检出为本地分支' : '切换到此分支',
        icon: BranchIcon,
        disabled: busy || occupied,
        run: () => { void runCheckoutAction({ kind: 'switch', name: branch.name, remoteBranch: branch.remote }, { closeOnSuccess: true }); },
      });
      if (dirtyCount > 0 && !occupied) {
        items.push({
          label: '暂存并切换 (Smart)',
          icon: Archive,
          disabled: busy,
          run: () => { void runCheckoutAction({ kind: 'smartSwitch', name: branch.name, remoteBranch: branch.remote }, { closeOnSuccess: true }); },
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
      label: '从此分支新建分支…',
      icon: GitBranchPlus,
      dividerBefore: true,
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
          run: () => { void runCheckoutAction({ kind: 'merge', name: branch.name, remoteBranch: branch.remote }, { successText: `已将 ${branch.name} 合并到 ${currentBranch}` }); },
        },
        {
          label: '变基到此分支 (Rebase)',
          icon: GitPullRequestArrow,
          disabled: busy,
          run: () => { void runCheckoutAction({ kind: 'rebase', name: branch.name, remoteBranch: branch.remote }, { successText: `已将 ${currentBranch} 变基到 ${branch.name}` }); },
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
  }

  async function submitPrompt(event: React.FormEvent) {
    event.preventDefault();
    if (!prompt) return;
    if (prompt.kind === 'create') {
      const name = prompt.value.trim();
      if (!name) return;
      const ok = await runCheckoutAction({ kind: 'create', name, startPoint: prompt.startPoint }, { closeOnSuccess: true });
      if (ok) setPrompt(null);
      return;
    }
    if (prompt.kind === 'rename') {
      const newName = prompt.value.trim();
      if (!newName || newName === prompt.oldName) { setPrompt(null); return; }
      const ok = await runCheckoutAction({ kind: 'branchRename', oldName: prompt.oldName, newName }, { successText: `已重命名为 ${newName}` });
      if (ok) setPrompt(null);
      return;
    }
    if (prompt.kind === 'delete') {
      const ok = await runCheckoutAction({ kind: 'branchDelete', name: prompt.name, force: prompt.force }, { successText: `已删除分支 ${prompt.name}` });
      if (ok) setPrompt(null);
      return;
    }
    if (prompt.kind === 'stash') {
      const ok = await runCheckoutAction({ kind: 'stashPush', message: prompt.value.trim() || undefined }, { successText: '修改已暂存到 Stash' });
      if (ok) setPrompt(null);
    }
  }

  return <>
    {showDirectory && <div className="git-branch-directory"><span>{status.worktree.isWorktree ? '链接工作树' : '主工作树'}</span><GitDirectory path={status.worktree.path || cwd} /></div>}

    <div className="git-branch-quick-actions" role="toolbar" aria-label="快捷 Git 操作">
      <button
        type="button"
        title="获取远程更新 (Fetch All)"
        disabled={!data || busy || loading}
        onClick={() => void runCheckoutAction({ kind: 'fetch' }, { successText: '已获取远程更新' })}
      >
        <RefreshCw className={busy ? 'spin' : undefined} aria-hidden="true" />
        <span>获取</span>
      </button>
      <button
        type="button"
        title={behind > 0 ? `拉取更新（落后 ${behind} 个提交）` : '拉取更新 (Pull)'}
        disabled={!data || busy || loading || !currentBranch}
        onClick={() => void runCheckoutAction({ kind: 'quickPull' }, { successText: '拉取完成' })}
      >
        <ArrowDownToLine aria-hidden="true" />
        <span>拉取</span>
        {behind > 0 && <em className="git-quick-badge">{behind}</em>}
      </button>
      <button
        type="button"
        title={ahead > 0 ? `推送更新（领先 ${ahead} 个提交）` : '推送更新 (Push)'}
        disabled={!data || busy || loading || !currentBranch}
        onClick={() => void runCheckoutAction({ kind: 'quickPush' }, { successText: '推送完成' })}
      >
        <ArrowUpFromLine aria-hidden="true" />
        <span>推送</span>
        {ahead > 0 && <em className="git-quick-badge">{ahead}</em>}
      </button>
      <button
        type="button"
        title="新建分支"
        disabled={!data || busy || loading}
        onClick={() => setPrompt({ kind: 'create', label: '新建分支', value: query || '' })}
      >
        <Plus aria-hidden="true" />
        <span>新建</span>
      </button>
    </div>

    {prompt && (
      <form className="git-branch-inline-prompt" onSubmit={submitPrompt}>
        {prompt.kind === 'delete' ? (
          <>
            <p>确认删除本地分支 <code>{prompt.name}</code>？</p>
            <label className="git-inline-check">
              <input
                type="checkbox"
                checked={prompt.force}
                onChange={(e) => setPrompt({ ...prompt, force: e.target.checked })}
              />
              <span>强制删除（即使尚未合并）</span>
            </label>
            <div className="git-inline-actions">
              <button type="button" onClick={() => setPrompt(null)}>取消</button>
              <button type="submit" className="is-danger" disabled={busy}>删除</button>
            </div>
          </>
        ) : (
          <>
            <label>
              <span>
                {prompt.kind === 'create'
                  ? prompt.label
                  : prompt.kind === 'rename'
                    ? `重命名 ${prompt.oldName}`
                    : '暂存说明（可选）'}
              </span>
              <input
                type="text"
                autoFocus
                placeholder={prompt.kind === 'stash' ? '如：切分支前临时保存' : '输入分支名，如 feat/xxx'}
                value={prompt.value}
                onChange={(e) => setPrompt({ ...prompt, value: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setPrompt(null); }
                }}
              />
            </label>
            <div className="git-inline-actions">
              <button type="button" onClick={() => setPrompt(null)}>取消</button>
              <button type="submit" className="is-primary" disabled={busy || (prompt.kind !== 'stash' && !prompt.value.trim())}>
                {prompt.kind === 'create' ? '创建并切换' : prompt.kind === 'rename' ? '保存' : '暂存'}
              </button>
            </div>
          </>
        )}
      </form>
    )}

    <div className="git-branch-options">
      {(['本地分支', '远程分支'] as const).map((label, group) => {
        const items = matches.filter(b => b.remote === Boolean(group));
        if (!items.length) return null;
        if (group === 0) items.sort((a, b) => Number(b.name === data?.branch) - Number(a.name === data?.branch));
        const Icon = group === 0 ? BranchIcon : Cloud;
        return <section key={label}><h3>{label}</h3>{items.map(b => {
          const current = !b.remote && b.name === data?.branch;
          const occupied = Boolean(b.worktree) && !current;
          const tree = occupied && status.worktrees.find(tree => tree.path === b.worktree);
          const owner = worktreeName(b.worktree, status.worktree.mainPath);
          const occupancy = tree && tree.unavailable ? worktreeAvailability(tree) : '已占用';
          return <button
            type="button"
            key={`${b.remote ? 'r' : 'l'}:${b.name}`}
            aria-current={current || undefined}
            aria-haspopup="menu"
            disabled={busy || loading}
            title={occupied ? `占用此分支的工作树 · ${b.worktree}` : `点击或右键查看「${b.name}」操作`}
            onClick={(event) => openBranchSubmenu(b, event)}
            onContextMenu={(event) => openBranchSubmenu(b, event)}
          >
            <Icon aria-hidden="true" />
            <span>{b.name}</span>
            {current
              ? <Check aria-label="当前分支" />
              : occupied && <small>{occupancy} · {owner}</small>}
            <ChevronRight className="git-branch-submenu-arrow" aria-hidden="true" />
          </button>;
        })}</section>;
      })}
      {!matches.length && <p className="git-branch-empty" role={error ? 'alert' : 'status'}>{error || (loading ? '正在读取分支…' : '没有匹配的分支')}</p>}
    </div>

    {query && !data?.branches.some(b => !b.remote && b.name === query) && (
      <button
        type="button"
        className="git-branch-create"
        disabled={!data || busy || loading}
        onClick={() => void runCheckoutAction({ kind: 'create', name: query }, { closeOnSuccess: true })}
      >
        <Plus aria-hidden="true" />
        <span>创建并切换到 <b>{query}</b></span>
      </button>
    )}

    {dirtyCount > 0 && (
      <div className="git-branch-dirty">
        <FilePenLine aria-hidden="true" />
        <span>{status.groupedUntracked ? `至少 ${dirtyCount}` : dirtyCount} 项未提交修改</span>
        <button
          type="button"
          className="git-branch-dirty-action"
          disabled={!data || busy || loading}
          onClick={() => setPrompt({ kind: 'stash', value: '' })}
        >
          <Archive aria-hidden="true" />
          Stash
        </button>
      </div>
    )}

    {showOpenGit && onOpenGit && <button type="button" className="git-branch-open-workbench" onClick={() => { close(); onOpenGit(); }}>
      <PanelRightOpen aria-hidden="true" />打开 Git
    </button>}

    {branchMenu && (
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
  </>;
}

import type { GitRepository, GitWorkspaceStatus } from '../../types/git-types';
import { worktreeName } from './worktree-label.ts';

export type GitStatusTab = 'branches' | 'worktrees' | 'repositories';

export type GitStatusSummary = {
  repoLabel: string;
  showRepo: boolean;
  branchLabel: string;
  isDetached: boolean;
  worktreeLabel: string;
  isLinkedWorktree: boolean;
  dirtyCount: number;
  tabs: GitStatusTab[];
  defaultTab: GitStatusTab;
};

/** 派生状态栏单入口与融合面板的可见标签页和摘要信息。 */
export function resolveGitStatusSummary(input: {
  repositories: GitRepository[];
  selected?: GitRepository;
  status?: GitWorkspaceStatus | null;
}): GitStatusSummary | null {
  const { repositories, selected, status } = input;
  if (!selected) return null;

  const showRepo = repositories.length > 1 || selected.id !== '.';
  const repoLabel = selected.id === '.' ? selected.name : selected.id;
  const available = Boolean(status?.available);
  const branchLabel = available
    ? (status?.branch || (status?.commit ? '游离 ' + status.commit : ''))
    : '';
  const isDetached = Boolean(available && !status?.branch && status?.commit);
  const worktreePath = available ? status?.worktree?.path || '' : '';
  const isLinkedWorktree = Boolean(available && status?.worktree?.isWorktree);
  const worktreeLabel = worktreePath
    ? worktreeName(worktreePath, status?.worktree?.mainPath)
    : '';
  const dirtyCount = available ? Number(status?.dirty?.total || 0) : 0;

  const tabs: GitStatusTab[] = [];
  if (available && branchLabel) tabs.push('branches');
  if (available && worktreePath) tabs.push('worktrees');
  if (showRepo) tabs.push('repositories');

  if (tabs.length === 0) return null;

  return {
    repoLabel,
    showRepo,
    branchLabel,
    isDetached,
    worktreeLabel,
    isLinkedWorktree,
    dirtyCount,
    tabs,
    defaultTab: tabs[0],
  };
}

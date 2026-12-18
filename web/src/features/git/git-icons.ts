import { createLucideIcon, Folders } from 'lucide-react';
import './styles/git-icons.css';

export { BranchIcon } from '../../shared/ui/studio-icons';

const PrimaryWorktreeIcon = createLucideIcon('PrimaryWorktree', [
  ['circle', { cx: '12', cy: '12', r: '10', className: 'worktree-dot-halo', key: 'halo' }],
  ['circle', { cx: '12', cy: '12', r: '5.5', key: 'dot' }],
]);

export function worktreeIcon(primary: boolean) {
  return primary ? PrimaryWorktreeIcon : Folders;
}

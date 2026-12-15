import { X } from 'lucide-react';
import { WorktreeSettings } from './WorktreeSettings';
import './styles/git-settings.css';
import { DetailDialog } from '../../shared/ui/DetailDialog';
import { LoadingState } from '../../shared/ui/LoadingState';
import { useGitWorkspaceStatus } from '../../shell/hooks/useGitWorkspaceStatus';

export default function WorktreesDialog({ cwd, repository = '.', activeCwd, title, onOpen, onClose }: {
  cwd: string; repository?: string; activeCwd: string; title: string; onOpen: (cwd: string) => void | Promise<void>; onClose: () => void;
}) {
  const { status, refresh } = useGitWorkspaceStatus(cwd, repository);
  return <DetailDialog side label="管理工作树" onClose={onClose} className="git-worktrees-dialog">
    {(close, tools) => <>
      <header className="detail-header">
        <div className="detail-heading">
          <div>
            <h2>{title}</h2>
            <p>在独立目录中检出其他分支，随时切换而不影响当前工作区。</p>
          </div>
        </div>
        {tools}<button type="button" className="icon-button" aria-label="关闭" onClick={close}><X /></button>
      </header>
      {!status ? (
        <div className="detail-body git-settings git-worktrees-body">
          <LoadingState variant="section">正在读取工作树…</LoadingState>
        </div>
      ) : status.available ? (
        <WorktreeSettings embedded cwd={cwd} repository={repository} activeCwd={activeCwd} status={status} onOpen={async path => onOpen(path)} />
      ) : (
        <div className="detail-body git-settings git-worktrees-body">
          <div className="git-worktrees-error" role="alert">
            <span>无法读取工作树。</span>
            <button type="button" className="settings-outline" onClick={() => void refresh()}>重试</button>
          </div>
        </div>
      )}
    </>}
  </DetailDialog>;
}

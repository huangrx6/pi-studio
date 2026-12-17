import { useCallback, useEffect, useMemo, useState } from 'react';
import { Copy, FileCode2, GitCommitHorizontal, X } from 'lucide-react';
import type { GitCommit, GitReadResult } from '../../types/git-types';
import { DetailDialog } from '../../shared/ui/DetailDialog';
import { DiffView } from '../../shared/ui/DiffView';
import { LoadingState } from '../../shared/ui/LoadingState';
import { errorText } from '../../shared/lib/error-text';
import { useToast } from '../../shared/ui/Toast';

type CommitFile = GitCommit['files'][number];

function commitStatusCode(code: string): { label: string; tone: 'add' | 'del' | 'mod' | 'rename' } {
  const ch = (code || 'M')[0]?.toUpperCase() || 'M';
  if (ch === 'A') return { label: 'A', tone: 'add' };
  if (ch === 'D') return { label: 'D', tone: 'del' };
  if (ch === 'R' || ch === 'C') return { label: ch, tone: 'rename' };
  return { label: 'M', tone: 'mod' };
}

function splitFilePath(filePath: string): { name: string; dir: string } {
  const idx = filePath.lastIndexOf('/');
  if (idx < 0) return { name: filePath, dir: '' };
  return { name: filePath.slice(idx + 1), dir: filePath.slice(0, idx) };
}

function formatCommitDateTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export default function GitCommitDiffDialog({
  cwd,
  repository = '.',
  commit,
  initialFilePath,
  onClose,
}: {
  cwd: string;
  repository?: string;
  commit: GitCommit;
  initialFilePath?: string;
  onClose: () => void;
}) {
  const toast = useToast();
  const [selectedPath, setSelectedPath] = useState(
    () => initialFilePath || commit.files[0]?.path || '',
  );
  const [diffFile, setDiffFile] = useState<GitReadResult['diff'] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const selectedFile = useMemo<CommitFile | undefined>(
    () => commit.files.find((item) => item.path === selectedPath) || commit.files[0],
    [commit.files, selectedPath],
  );

  const loadDiff = useCallback(async (file: CommitFile) => {
    if (!window.piApi?.gitWorkspaceRead) return;
    setLoading(true);
    setError('');
    try {
      const next = await window.piApi.gitWorkspaceRead(cwd, {
        kind: 'diff',
        repository,
        layer: 'commit',
        hash: commit.hash,
        path: file.path,
        ...(file.previousPath ? { previousPath: file.previousPath } : {}),
      });
      setDiffFile(next);
    } catch (cause) {
      setDiffFile(null);
      setError(errorText(cause));
    } finally {
      setLoading(false);
    }
  }, [cwd, repository, commit.hash]);

  useEffect(() => {
    if (!selectedFile) {
      setDiffFile(null);
      return;
    }
    void loadDiff(selectedFile);
  }, [selectedFile, loadDiff]);

  const subject = commit.message.split(/\r?\n/, 1)[0] || '(无提交说明)';
  const shortHash = commit.hash.slice(0, 7);

  return (
    <DetailDialog label={`提交差异 ${shortHash}`} onClose={onClose} className="git-commit-diff-dialog">
      {(close) => (
        <>
          <header className="detail-header git-commit-diff-header">
            <div className="detail-heading">
              <div>
                <h2 title={subject}>{subject}</h2>
                <p className="git-commit-diff-meta">
                  <button
                    type="button"
                    className="git-commit-hash-copy"
                    title={`复制完整 Hash：${commit.hash}`}
                    onClick={() => {
                      void navigator.clipboard.writeText(commit.hash).catch(() => {});
                      toast.success(`已复制 ${shortHash}`);
                    }}
                  >
                    <GitCommitHorizontal size={12} aria-hidden="true" />
                    <code>{shortHash}</code>
                    <Copy size={11} aria-hidden="true" />
                  </button>
                  <span>{commit.author}</span>
                  <span>{formatCommitDateTime(commit.date)}</span>
                  <span>{commit.files.length} 个文件</span>
                </p>
              </div>
            </div>
            <button type="button" className="icon-button" aria-label="关闭" onClick={close}>
              <X />
            </button>
          </header>

          <div className="git-commit-diff-body">
            {commit.files.length > 1 && (
              <aside className="git-commit-diff-sidebar" aria-label="提交改动文件">
                {commit.files.map((file) => {
                  const badge = commitStatusCode(file.code);
                  const { name, dir } = splitFilePath(file.path);
                  const active = selectedFile?.path === file.path;
                  return (
                    <button
                      key={file.path}
                      type="button"
                      className={`git-commit-diff-file${active ? ' is-active' : ''}`}
                      title={file.previousPath ? `${file.previousPath} → ${file.path}` : file.path}
                      onClick={() => setSelectedPath(file.path)}
                    >
                      <span className={`git-commit-code is-${badge.tone}`} aria-hidden="true">{badge.label}</span>
                      <span className="git-commit-diff-file-copy">
                        <span className="git-commit-diff-file-name">{name}</span>
                        {dir && <span className="git-commit-diff-file-dir">{dir}</span>}
                      </span>
                    </button>
                  );
                })}
              </aside>
            )}

            <div className="git-commit-diff-stage">
              {selectedFile && (
                <div className="git-commit-diff-pathbar">
                  <FileCode2 size={13} aria-hidden="true" />
                  <code title={selectedFile.path}>
                    {selectedFile.previousPath ? `${selectedFile.previousPath} → ${selectedFile.path}` : selectedFile.path}
                  </code>
                  {diffFile && (diffFile.added > 0 || diffFile.removed > 0) && (
                    <span className="git-commit-diff-stats">
                      {diffFile.added > 0 && <span className="is-add">+{diffFile.added}</span>}
                      {diffFile.removed > 0 && <span className="is-del">−{diffFile.removed}</span>}
                    </span>
                  )}
                </div>
              )}

              <div className="git-commit-diff-viewer">
                {loading ? (
                  <LoadingState variant="section">正在读取文件差异…</LoadingState>
                ) : error ? (
                  <div className="git-commit-diff-empty" role="alert">
                    <span>{error}</span>
                  </div>
                ) : diffFile ? (
                  <DiffView file={diffFile} embedded responsive />
                ) : (
                  <div className="git-commit-diff-empty">该提交没有可展示的文件差异</div>
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </DetailDialog>
  );
}

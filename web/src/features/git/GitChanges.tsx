import { useMemo, useState } from 'react';
import { formatShortcut } from '../../shared/lib/shortcuts';
import {
  Archive,
  ArrowUpFromLine,
  Ban,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  CircleCheck,
  Copy,
  Eye,
  FileCheck2,
  FileCode2,
  FilePenLine,
  Files,
  Folder,
  FolderOpen,
  FolderTree,
  GitCommitHorizontal,
  History,
  List,
  Minus,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  TriangleAlert,
} from 'lucide-react';
import { BranchIcon } from './git-icons';
import { ActionMenu, type MenuAction } from '../../shared/ui/ActionMenu';
import { FileKindIcon } from '../../shared/files/FileKindIcon';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import { revealFileLabel } from '../../shared/lib/desktop-platform';
import type { GitAction, GitDiffSource, GitFile, GitState } from '../../types/git-types';
import { GitFileList } from './GitFileList';
import { buildGitFileTree, collectTreeFolderIds, flattenVisibleTree, type GitTreeFolderNode } from './git-tree-model';
import { useGitRead } from './useGitTools';
import { useGitRepositories } from './useWorkspaceRepositories';

type Execute = (action: GitAction, detail?: string) => Promise<boolean>;
const changeNames: Record<string, string> = { A: '新增', D: '删除', M: '修改', R: '重命名', C: '复制', T: '类型变更', '?': '未跟踪' };
const VIEW_MODE_KEY = 'pi-studio:git-changes-view';

function loadViewMode(): 'tree' | 'flat' {
  try {
    return localStorage.getItem(VIEW_MODE_KEY) === 'flat' ? 'flat' : 'tree';
  } catch {
    return 'tree';
  }
}

function joinRepoPath(root: string, relative: string): string {
  const cleanRoot = root.replace(/[\\/]+$/, '');
  return cleanRoot ? `${cleanRoot}/${relative}` : relative;
}

function CommitForm({ sessionId, state, disabled, busy, staged, conflicts, execute }: {
  sessionId: string; state: GitState; disabled: boolean; busy: boolean; staged: number; conflicts: boolean; execute: Execute;
}) {
  const repository = useGitRepositories().selected!.id;
  const key = repository === '.' ? 'pi-studio:git-message:' + sessionId + '/' + state.branch
    : 'pi-studio:git-message:' + JSON.stringify([sessionId, repository, state.branch]);
  const [message, setMessage] = useState(() => sessionStorage.getItem(key) || '');
  const [amend, setAmend] = useState(false);

  function update(value: string) {
    setMessage(value);
    if (value) sessionStorage.setItem(key, value);
    else sessionStorage.removeItem(key);
  }

  function toggleAmend(checked: boolean) {
    setAmend(checked);
    if (checked && !message.trim() && state.lastCommitMessage) {
      update(state.lastCommitMessage);
    }
  }

  const canCommit = !disabled && Boolean(message.trim()) && !conflicts && (staged > 0 || state.merging || amend);

  async function doCommit(push: boolean) {
    if (!canCommit) return;
    const ok = await execute({
      kind: 'commit',
      message,
      indexVersion: state.indexVersion,
      amend: amend || undefined,
      push: push || undefined,
    });
    if (ok) {
      update('');
      setAmend(false);
    }
  }

  return <form className="git-commit-form" onSubmit={(e) => { e.preventDefault(); void doCommit(false); }}>
    <div className="git-commit-caption">
      <label htmlFor="git-commit-message">提交说明</label>
      <span className="git-commit-target" title={state.branch || state.head}>
        <BranchIcon aria-hidden="true" />{state.branch || '游离 HEAD'}
      </span>
    </div>
    <textarea
      id="git-commit-message"
      value={message}
      maxLength={32000}
      rows={2}
      placeholder={`简述本次修改…（${formatShortcut('Mod+Enter')} 提交）`}
      readOnly={busy}
      onChange={e => update(e.target.value)}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && canCommit) {
          e.preventDefault();
          void doCommit(false);
        }
      }}
    />
    <div className="git-commit-options">
      <label className="git-amend-toggle" title="修改上一次提交的说明或合并当前暂存更改">
        <input
          type="checkbox"
          checked={amend}
          disabled={busy || !state.head || state.merging}
          onChange={(e) => toggleAmend(e.target.checked)}
        />
        <span>修改上次提交 (Amend)</span>
      </label>
      <small>{staged ? `已暂存 ${staged} 项` : amend ? '仅修改上次提交' : '暂无暂存修改'}</small>
    </div>
    <div className="git-commit-footer">
      <button
        type="submit"
        className="git-primary"
        aria-label={state.merging ? '提交合并' : amend ? '修改上次提交' : '提交暂存的修改'}
        disabled={!canCommit}
      >
        <GitCommitHorizontal />{state.merging ? '提交合并' : amend ? '修改提交' : '提交'}
      </button>
      {!state.merging && state.branch && (
        <button
          type="button"
          className="git-secondary-commit"
          title="提交后立即推送到远程分支"
          disabled={!canCommit}
          onClick={() => void doCommit(true)}
        >
          <ArrowUpFromLine aria-hidden="true" />提交并推送
        </button>
      )}
    </div>
  </form>;
}

function StashPanel({ sessionId, revision, disabled, hasDirty, execute }: {
  sessionId: string; revision: number; disabled: boolean; hasDirty: boolean; execute: Execute;
}) {
  const { data, error, loading } = useGitRead(sessionId, 'stashList', {}, revision);
  const [message, setMessage] = useState('');
  const entries = data?.entries || [];

  async function saveStash(e: React.FormEvent) {
    e.preventDefault();
    if (disabled || !hasDirty) return;
    if (await execute({ kind: 'stashPush', message: message.trim() || undefined })) {
      setMessage('');
    }
  }

  return (
    <section className="git-stash-panel" aria-label="Stash 暂存栈">
      {hasDirty && (
        <form className="git-stash-form" onSubmit={saveStash}>
          <input
            type="text"
            placeholder="Stash 说明（可选，回车暂存所有修改）"
            aria-label="Stash 说明"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
          />
          <button type="submit" disabled={disabled}>暂存全部</button>
        </form>
      )}
      {error && <p className="git-stash-empty" role="alert">{error}</p>}
      {!error && loading && !entries.length && <p className="git-stash-empty">正在读取 Stash…</p>}
      {!error && !loading && !entries.length && <p className="git-stash-empty">当前没有已保存的 Stash。</p>}
      {entries.length > 0 && (
        <ul className="git-stash-list">
          {entries.map((entry) => (
            <li key={entry.ref} className="git-stash-row">
              <div className="git-stash-copy">
                <strong title={entry.message}>{entry.message || entry.ref}</strong>
                <small>{entry.ref} · {entry.hash.slice(0, 7)}</small>
              </div>
              <div className="git-stash-actions">
                <button type="button" title="弹出并应用（恢复后从栈中移除）" disabled={disabled}
                  onClick={() => void execute({ kind: 'stashPop', ref: entry.ref }, entry.ref)}>Pop</button>
                <button type="button" title="应用但保留在栈中" disabled={disabled}
                  onClick={() => void execute({ kind: 'stashApply', ref: entry.ref }, entry.ref)}>Apply</button>
                <button type="button" className="is-danger" aria-label={`删除 ${entry.ref}`} title="删除此 Stash" disabled={disabled}
                  onClick={() => void execute({ kind: 'stashDrop', ref: entry.ref }, entry.ref)}><Trash2 aria-hidden="true" /></button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function GitChanges({ state, sessionId, revision = 0, onOpenDiff, disabled, busy, execute, openHistory, openFile, actionError }: {
  state: GitState; sessionId: string; revision?: number; onOpenDiff: (source: GitDiffSource) => void; disabled: boolean; busy: boolean; execute: Execute; openHistory: () => void;
  openFile: (root: string, path: string) => void; actionError: string;
}) {
  const [aborting, setAborting] = useState('');
  const [attemptedAbort, setAttemptedAbort] = useState(false);
  const [filterQuery, setFilterQuery] = useState('');
  const [viewMode, setViewMode] = useState<'tree' | 'flat'>(loadViewMode);
  const [collapsed, setCollapsed] = useState<Record<string, Set<string>>>({});
  const [stashOpen, setStashOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; items: MenuAction[]; label: string } | null>(null);
  const [rollbackTarget, setRollbackTarget] = useState<{ title: string; paths: string[] } | null>(null);

  function toggleViewMode(next: 'tree' | 'flat') {
    setViewMode(next);
    try { localStorage.setItem(VIEW_MODE_KEY, next); } catch { /* ignore */ }
  }

  const needle = filterQuery.trim().toLowerCase();
  const filteredFiles = useMemo(() => {
    if (!needle) return state.files;
    return state.files.filter((file) => (
      file.path.toLowerCase().includes(needle)
      || (file.previousPath && file.previousPath.toLowerCase().includes(needle))
    ));
  }, [needle, state.files]);

  const groups = useMemo(() => [
    { key: 'conflict', title: '合并冲突', icon: TriangleAlert, files: filteredFiles.filter(file => file.conflict), layer: 'worktree' as const, conflict: true },
    { key: 'worktree', title: '工作区', icon: Files, files: filteredFiles.filter(file => !file.conflict && file.worktree !== ' '), layer: 'worktree' as const },
    { key: 'index', title: '暂存区', icon: FileCheck2, files: filteredFiles.filter(file => !file.conflict && ![' ', '?'].includes(file.index)), layer: 'index' as const },
  ], [filteredFiles]);

  const totalStaged = useMemo(
    () => state.files.filter(file => !file.conflict && ![' ', '?'].includes(file.index)).length,
    [state.files],
  );
  const totalConflicts = useMemo(
    () => state.files.filter(file => file.conflict).length,
    [state.files],
  );

  function isFolderCollapsed(groupKey: string, folderId: string): boolean {
    return Boolean(collapsed[groupKey]?.has(folderId));
  }

  function toggleFolder(groupKey: string, folderId: string) {
    setCollapsed((prev) => {
      const next = new Set(prev[groupKey] || []);
      if (next.has(folderId)) next.delete(folderId);
      else next.add(folderId);
      return { ...prev, [groupKey]: next };
    });
  }

  function collapseAllFolders() {
    const next: Record<string, Set<string>> = {};
    for (const group of groups) {
      next[group.key] = new Set(collectTreeFolderIds(buildGitFileTree(group.files)));
    }
    setCollapsed(next);
  }

  function expandAllFolders() {
    setCollapsed({});
  }

  function openFileMenu(
    event: React.MouseEvent,
    file: GitFile,
    layer: 'worktree' | 'index',
    conflict?: boolean,
  ) {
    event.preventDefault();
    event.stopPropagation();
    const unstaging = layer === 'index';
    const isUntracked = file.index === '?' && file.worktree === '?';
    const absPath = joinRepoPath(state.root, file.path);
    const items: MenuAction[] = [
      {
        label: '查看差异 (Diff)',
        icon: Eye,
        run: () => onOpenDiff({ layer, path: file.path, previousPath: file.previousPath }),
      },
      {
        label: conflict ? '标记为已解决' : unstaging ? '取消暂存' : '暂存此文件',
        icon: conflict ? Check : unstaging ? Minus : Plus,
        disabled,
        run: () => { void execute({ kind: unstaging ? 'unstage' : 'stage', paths: [file.path] }); },
      },
      {
        label: isUntracked ? '删除未跟踪文件（移至废纸篓）…' : '回滚修改 (Rollback)…',
        icon: RotateCcw,
        destructive: true,
        disabled,
        dividerBefore: true,
        run: () => setRollbackTarget({ title: file.path, paths: [file.path] }),
      },
      {
        label: '暂存此文件到 Stash',
        icon: Archive,
        disabled,
        run: () => { void execute({ kind: 'stashPush', paths: [file.path], message: `Stash ${file.path}` }); },
      },
      {
        label: '打开源文件',
        icon: FileCode2,
        dividerBefore: true,
        run: () => openFile(state.root, file.path),
      },
      {
        label: revealFileLabel(),
        icon: FolderOpen,
        run: () => { void window.piApi.revealFile?.({ path: absPath }); },
      },
      {
        label: '复制相对路径',
        icon: Copy,
        run: () => { void navigator.clipboard.writeText(file.path).catch(() => {}); },
      },
      {
        label: '复制绝对路径',
        icon: Copy,
        run: () => { void navigator.clipboard.writeText(absPath).catch(() => {}); },
      },
      ...(isUntracked ? [{
        label: '加入 .gitignore',
        icon: Ban,
        dividerBefore: true,
        disabled,
        run: () => { void execute({ kind: 'addToGitignore', paths: [file.path] }); },
      }] : []),
    ];
    setContextMenu({ x: event.clientX, y: event.clientY, items, label: `${file.path} 操作` });
  }

  function openFolderMenu(
    event: React.MouseEvent,
    groupKey: string,
    folder: GitTreeFolderNode,
    layer: 'worktree' | 'index',
    conflict?: boolean,
  ) {
    event.preventDefault();
    event.stopPropagation();
    const unstaging = layer === 'index';
    const paths = folder.files.map((f) => f.path);
    const items: MenuAction[] = [
      {
        label: conflict
          ? `将目录下 ${paths.length} 项标记为已解决`
          : unstaging
            ? `取消暂存此目录 (${paths.length})`
            : `暂存整个目录 (${paths.length})`,
        icon: conflict ? Check : unstaging ? Minus : Plus,
        disabled,
        run: () => { void execute({ kind: unstaging ? 'unstage' : 'stage', paths }); },
      },
      {
        label: `回滚此目录修改 (${paths.length})…`,
        icon: RotateCcw,
        destructive: true,
        disabled,
        run: () => setRollbackTarget({ title: `${folder.id}/ (${paths.length} 个文件)`, paths }),
      },
      {
        label: `暂存此目录到 Stash (${paths.length})`,
        icon: Archive,
        disabled,
        run: () => { void execute({ kind: 'stashPush', paths, message: `Stash ${folder.id}/` }); },
      },
      {
        label: isFolderCollapsed(groupKey, folder.id) ? '展开目录' : '折叠目录',
        icon: Folder,
        dividerBefore: true,
        run: () => toggleFolder(groupKey, folder.id),
      },
      {
        label: '复制目录路径',
        icon: Copy,
        run: () => { void navigator.clipboard.writeText(folder.id).catch(() => {}); },
      },
    ];
    setContextMenu({ x: event.clientX, y: event.clientY, items, label: `${folder.id} 目录操作` });
  }

  const clean = !state.files.length && !state.merging && !state.rebasing;
  if (clean) return <div className="git-clean-wrap">
    <div className="git-clean">
      <CircleCheck aria-hidden="true" /><h3>工作区干净</h3>
      <p>{state.head ? '所有修改均已提交。' : '仓库中还没有可提交的文件。'}</p>
      <div className="git-clean-actions">
        {state.head && <button type="button" onClick={openHistory}><History />查看提交历史</button>}
        {(state.stashCount || 0) > 0 && (
          <button type="button" onClick={() => setStashOpen((v) => !v)}>
            <Archive />查看 Stash ({state.stashCount})
          </button>
        )}
      </div>
    </div>
    {stashOpen && <StashPanel sessionId={sessionId} revision={revision} disabled={disabled} hasDirty={false} execute={execute} />}
  </div>;

  return <>
    {state.merging && <div className="git-merge-notice"><TriangleAlert /><span role="status">{totalConflicts
      ? '打开冲突文件，编辑并保存要保留的内容，再标记为已解决。全部处理后可提交合并。' : '所有冲突已解决，可以提交合并。'}</span>
      <button type="button" disabled={disabled} onClick={() => { setAttemptedAbort(false); setAborting(state.mergeHead); }}>中止合并</button></div>}
    {state.rebasing && <div className="git-merge-notice"><TriangleAlert /><span role="status">正在执行变基（Rebase）。解决冲突后请继续，或随时中止返回变基前状态。</span>
      <button type="button" disabled={disabled} onClick={() => void execute({ kind: 'abortRebase' })}>中止变基</button></div>}
    {aborting && <SettingsDialog title="中止本次合并？" description="将放弃本次合并中已做的冲突处理，返回合并前的分支状态。"
      action="确认中止" busy={busy} loading={false} unavailable={disabled} error={attemptedAbort ? actionError : null} onClose={() => setAborting('')}
      onSubmit={async () => { setAttemptedAbort(true); if (await execute({ kind: 'abortMerge', mergeHead: aborting })) setAborting(''); }}>{null}</SettingsDialog>}
    {rollbackTarget && <SettingsDialog
      title="确认回滚修改？"
      description={`将丢弃 ${rollbackTarget.title} 中的本地修改；未跟踪的新文件会安全移至系统废纸篓。`}
      action="确认回滚"
      busy={busy}
      loading={false}
      unavailable={disabled}
      error={actionError || null}
      onClose={() => setRollbackTarget(null)}
      onSubmit={async () => {
        if (await execute({ kind: 'rollback', paths: rollbackTarget.paths })) {
          setRollbackTarget(null);
        }
      }}
    >{null}</SettingsDialog>}

    <div className="git-index">
      <div className="git-changes-bar">
        <label className="git-changes-filter">
          <Search aria-hidden="true" />
          <input
            type="search"
            value={filterQuery}
            placeholder={`过滤变更文件（共 ${state.files.length} 项）`}
            aria-label="过滤变更文件"
            onChange={(e) => setFilterQuery(e.target.value)}
          />
        </label>
        <div className="git-changes-bar-actions">
          <button
            type="button"
            className="icon-button"
            aria-pressed={viewMode === 'tree'}
            title={viewMode === 'tree' ? '切换为平铺列表' : '切换为目录树视图'}
            aria-label={viewMode === 'tree' ? '切换为平铺列表' : '切换为目录树视图'}
            onClick={() => toggleViewMode(viewMode === 'tree' ? 'flat' : 'tree')}
          >
            {viewMode === 'tree' ? <FolderTree aria-hidden="true" /> : <List aria-hidden="true" />}
          </button>
          {viewMode === 'tree' && (
            <>
              <button type="button" className="icon-button" title="全部展开" aria-label="全部展开目录" onClick={expandAllFolders}>
                <ChevronsUpDown aria-hidden="true" />
              </button>
              <button type="button" className="icon-button" title="全部折叠" aria-label="全部折叠目录" onClick={collapseAllFolders}>
                <ChevronsDownUp aria-hidden="true" />
              </button>
            </>
          )}
          <button
            type="button"
            className={`git-stash-toggle ${stashOpen ? 'is-active' : ''}`}
            aria-pressed={stashOpen}
            title="展开或收起 Stash 暂存栈"
            onClick={() => setStashOpen((v) => !v)}
          >
            <Archive aria-hidden="true" />
            <span>Stash</span>
            {(state.stashCount || 0) > 0 && <em>{state.stashCount}</em>}
          </button>
        </div>
      </div>

      {stashOpen && (
        <StashPanel
          sessionId={sessionId}
          revision={revision}
          disabled={disabled}
          hasDirty={state.files.length > 0}
          execute={execute}
        />
      )}

      <div className="git-groups">{groups.map(({ key: groupKey, title, icon: GroupIcon, files, layer, conflict }) => {
        if (conflict && !files.length) return null;
        const unstaging = layer === 'index';
        function change(list: GitFile[]) {
          return execute({ kind: unstaging ? 'unstage' : 'stage', paths: list.map(file => file.path) });
        }
        const verb = conflict ? '标记为已解决' : unstaging ? '取消暂存' : '暂存';
        const Icon = conflict ? Check : unstaging ? Minus : Plus;
        const treeNodes = viewMode === 'tree' ? buildGitFileTree(files) : [];
        const flatTreeRows = viewMode === 'tree'
          ? flattenVisibleTree(treeNodes, collapsed[groupKey] || new Set())
          : [];

        return <section key={groupKey} aria-label={title} className="git-file-group">
          <header>
            <h3><GroupIcon />{title}<small>{files.length}</small></h3>
            <div className="git-group-head-actions">
              {!!files.length && !conflict && !unstaging && (
                <button
                  type="button"
                  title="回滚工作区全部修改"
                  disabled={disabled}
                  onClick={() => setRollbackTarget({ title: `${title}中的 ${files.length} 个文件`, paths: files.map(f => f.path) })}
                >
                  全部回滚
                </button>
              )}
              {!!files.length && !conflict && (
                <button type="button" disabled={disabled} onClick={() => void change(files)}>
                  {unstaging ? '全部取消暂存' : '全部暂存'}
                </button>
              )}
            </div>
          </header>
          {!files.length && <p>{needle ? '没有匹配的变更文件' : unstaging ? '暂无暂存修改' : '没有待暂存的文件'}</p>}
          {files.length > 0 && viewMode === 'flat' && (
            <GitFileList files={files} className="git-file-list">{file => {
              const slash = file.path.lastIndexOf('/');
              const code = conflict ? 'U' : unstaging ? file.index : file.worktree;
              const label = conflict ? '冲突' : changeNames[code] || code;
              return <div
                className="git-file-row"
                key={file.path}
                onContextMenu={(event) => openFileMenu(event, file, layer, conflict)}
              >
                <button className="git-file-name" type="button" aria-label={file.path + ' ' + label}
                  title={file.previousPath ? file.previousPath + ' → ' + file.path : file.path}
                  onClick={() => onOpenDiff({ layer, path: file.path, previousPath: file.previousPath })}>
                  <FileKindIcon path={file.path} />
                  <span className="git-path"><span>{file.path.slice(slash + 1)}</span>{slash >= 0 && <small>{file.path.slice(0, slash)}</small>}</span>
                  <span className="git-file-status" data-code={code}>{label}</span>
                </button>
                {conflict && <button type="button" className="git-file-action" title="打开冲突文件" aria-label={'打开冲突文件 ' + file.path}
                  onClick={() => openFile(state.root, file.path)}><FilePenLine /></button>}
                <button type="button" className="git-file-action" disabled={disabled} title={verb} aria-label={verb + ' ' + file.path} onClick={() => void change([file])}><Icon /></button>
              </div>;
            }}</GitFileList>
          )}
          {files.length > 0 && viewMode === 'tree' && (
            <div className="git-file-list git-tree-list" role="tree" aria-label={`${title}目录树`}>
              {flatTreeRows.map((row) => {
                if (row.kind === 'folder') {
                  const { node, collapsed: isClosed } = row;
                  const FolderIcon = isClosed ? Folder : FolderOpen;
                  const Chevron = isClosed ? ChevronRight : ChevronDown;
                  return (
                    <div
                      key={`dir:${node.id}`}
                      className="git-tree-folder-row"
                      style={{ '--git-depth': row.depth } as React.CSSProperties}
                      onContextMenu={(event) => openFolderMenu(event, groupKey, node, layer, conflict)}
                    >
                      <button
                        type="button"
                        className="git-tree-folder-toggle"
                        aria-expanded={!isClosed}
                        title={node.id}
                        onClick={() => toggleFolder(groupKey, node.id)}
                      >
                        <Chevron className="git-tree-chevron" aria-hidden="true" />
                        <FolderIcon className="git-tree-folder-icon" aria-hidden="true" />
                        <span className="git-tree-folder-name">{node.name}</span>
                        <small className="git-tree-folder-count">{node.files.length}</small>
                      </button>
                      <button
                        type="button"
                        className="git-file-action"
                        disabled={disabled}
                        title={`${verb}整个目录 (${node.files.length})`}
                        aria-label={`${verb}目录 ${node.id}`}
                        onClick={() => void change(node.files)}
                      >
                        <Icon />
                      </button>
                    </div>
                  );
                }
                const file = row.node.file;
                const code = conflict ? 'U' : unstaging ? file.index : file.worktree;
                const label = conflict ? '冲突' : changeNames[code] || code;
                return (
                  <div
                    key={file.path}
                    className="git-file-row git-tree-file-row"
                    style={{ '--git-depth': row.depth } as React.CSSProperties}
                    onContextMenu={(event) => openFileMenu(event, file, layer, conflict)}
                  >
                    <button
                      className="git-file-name"
                      type="button"
                      aria-label={file.path + ' ' + label}
                      title={file.previousPath ? file.previousPath + ' → ' + file.path : file.path}
                      onClick={() => onOpenDiff({ layer, path: file.path, previousPath: file.previousPath })}
                    >
                      <FileKindIcon path={file.path} />
                      <span className="git-tree-file-label">{row.node.name}</span>
                      <span className="git-file-status" data-code={code}>{label}</span>
                    </button>
                    {conflict && <button type="button" className="git-file-action" title="打开冲突文件" aria-label={'打开冲突文件 ' + file.path}
                      onClick={() => openFile(state.root, file.path)}><FilePenLine /></button>}
                    <button type="button" className="git-file-action" disabled={disabled} title={verb} aria-label={verb + ' ' + file.path} onClick={() => void change([file])}><Icon /></button>
                  </div>
                );
              })}
            </div>
          )}
        </section>;
      })}</div>
      <CommitForm sessionId={sessionId} state={state} staged={totalStaged} conflicts={totalConflicts > 0} disabled={disabled} busy={busy} execute={execute} />
    </div>

    {contextMenu && (
      <ActionMenu
        x={contextMenu.x}
        y={contextMenu.y}
        className="git-action-menu"
        label={contextMenu.label}
        items={contextMenu.items}
        onClose={() => setContextMenu(null)}
      />
    )}
  </>;
}

import { FileKindIcon } from '../../shared/files/FileKindIcon';
import { PathLabel } from '../../shared/files/PathLabel';
import { Fragment, lazy, Suspense, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type RefObject } from 'react';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  FileCode2,
  FilePlus2,
  Folder,
  FolderOpen,
  Link2,
  RefreshCw,
  Save,
  Search,
} from 'lucide-react';
import { SideDrawer } from '../../shared/ui/SideDrawer';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { LoadingState } from '../../shared/ui/LoadingState';
import folderArt from '../../shared/assets/files.webp';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { errorText } from '../../shared/lib/error-text';
import { formatShortcut } from '../../shared/lib/shortcuts';
import type {
  RemoteHost,
  RemoteHostFingerprintChallenge,
  RemoteSftpEntry,
  RemoteWorkspace,
} from '../../types/remote-hosts';
import { FingerprintConfirmDialog } from './FingerprintConfirmDialog';

const SourceEditor = lazy(() =>
  import('../../shared/files/SourceEditor').then((m) => ({ default: m.SourceEditor })),
);

type OpenFileState = {
  path: string;
  content: string;
  originalContent: string;
  sha256: string;
  size: number;
  isBinary: boolean;
  isNew: boolean;
};

function formatCompactSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function RemoteWorkspaceBrowserDrawer({
  workspace,
  onHostUpdated,
  onClose,
  beforeSwitch,
}: {
  beforeSwitch?: RefObject<(() => Promise<boolean>) | null>;
  workspace: RemoteWorkspace;
  onHostUpdated?: (host: RemoteHost) => void;
  onClose: () => void;
}) {
  const guard = useRef<(() => Promise<boolean>) | null>(null);
  const beforeLeave = () => guard.current?.() ?? Promise.resolve(true);
  useImperativeHandle(beforeSwitch ?? null, () => beforeLeave);
  return (
    <SideDrawer title={workspace.name} icon={FolderOpen} closeLabel="关闭文件浏览器"
      itemKey={workspace.id} label={`${workspace.name} 远程文件`}
      layout="workspace" onClose={onClose} beforeClose={beforeLeave}
    >
      <WorkspaceBrowser key={workspace.id} workspace={workspace} guard={guard} onHostUpdated={onHostUpdated} />
    </SideDrawer>
  );
}

function WorkspaceBrowser({ workspace, guard, onHostUpdated }: {
  workspace: RemoteWorkspace;
  guard: RefObject<(() => Promise<boolean>) | null>;
  onHostUpdated?: (host: RemoteHost) => void;
}) {
  const [currentDir, setCurrentDir] = useState('');
  const confirmation = useActionConfirmation();
  const [entries, setEntries] = useState<RemoteSftpEntry[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [dirError, setDirError] = useState('');
  const [loadingDir, setLoadingDir] = useState(true);
  const [filterText, setFilterText] = useState('');

  const [browsing, setBrowsing] = useState(true);
  const [openFile, setOpenFile] = useState<OpenFileState | null>(null);
  const directoryRead = useRef(0);
  const fileRead = useRef(0);
  const [loadingFile, setLoadingFile] = useState(false);
  const [savingFile, setSavingFile] = useState(false);
  const [casConflict, setCasConflict] = useState<string | null>(null);
  const [newFileName, setNewFileName] = useState('');
  const [creatingFile, setCreatingFile] = useState(false);

  const [challengeState, setChallengeState] = useState<{
    challenge: RemoteHostFingerprintChallenge;
    retry: () => void;
  } | null>(null);

  const toast = useSettingsToast();

  const loadDirectory = useCallback(async (dirPath: string) => {
    const revision = ++directoryRead.current;
    setLoadingDir(true);
    setDirError('');
    setFilterText('');
    try {
      const res = await window.piApi.remoteWorkspaceListDir({
        workspaceId: workspace.id,
        path: dirPath,
      });
      if (revision !== directoryRead.current) return;
      if (res.ok) {
        setCurrentDir(res.path);
        setEntries(res.entries);
        setTruncated(res.truncated);
      } else if (res.challenge) {
        setChallengeState({
          challenge: res.challenge,
          retry: () => { void loadDirectory(dirPath); },
        });
      } else {
        setDirError(res.message || '读取服务器目录失败');
      }
    } catch (cause) {
      if (revision === directoryRead.current) setDirError(errorText(cause));
    } finally {
      if (revision === directoryRead.current) setLoadingDir(false);
    }
  }, [workspace.id]);

  useEffect(() => {
    setBrowsing(true); void loadDirectory('');
    return () => { directoryRead.current++; fileRead.current++; };
  }, [loadDirectory]);

  const loadFile = useCallback(async (filePath: string) => {
    if (openFile && (openFile.isNew || openFile.content !== openFile.originalContent) && openFile.path !== filePath) {
      const ok = await confirmation.confirm({
        title: `放弃对「${openFile.path}」的修改？`,
        description: '切换文件前尚未保存的更改将会丢失。',
        cancelLabel: '继续编辑',
        confirmLabel: '放弃修改',
        tone: 'danger',
        kind: 'discard',
      });
      if (!ok) return;
    }
    const revision = ++fileRead.current;
    setLoadingFile(true);
    try {
      const res = await window.piApi.remoteWorkspaceReadFile({
        workspaceId: workspace.id,
        path: filePath,
      });
      if (revision !== fileRead.current) return;
      if (res.ok) {
        setCasConflict(null);
        setBrowsing(false);
        setOpenFile({
          path: res.path,
          content: res.content,
          originalContent: res.content,
          sha256: res.sha256,
          size: res.size,
          isBinary: res.isBinary,
          isNew: false,
        });
      } else if (res.challenge) {
        setChallengeState({
          challenge: res.challenge,
          retry: () => { void loadFile(filePath); },
        });
      } else {
        toast(res.message || '打开文件失败', 'error');
      }
    } catch (cause) {
      if (revision === fileRead.current) toast(errorText(cause), 'error');
    } finally {
      if (revision === fileRead.current) setLoadingFile(false);
    }
  }, [confirmation, openFile, toast, workspace.id]);

  const saveCurrentFile = useCallback(async (skipConfirm = false) => {
    if (loadingFile || !openFile || openFile.isBinary || savingFile) return;
    if (!skipConfirm) {
      const ok = await confirmation.confirm({
        title: `确认保存远程文件「${openFile.path}」？`,
        description: '确认后将通过安全原子写入更新远程服务器上的文件内容。',
        cancelLabel: '返回编辑',
        confirmLabel: '确认保存',
        kind: 'save',
      });
      if (!ok) return;
    }
    setSavingFile(true);
    setCasConflict(null);
    try {
      const res = await window.piApi.remoteWorkspaceWriteFile({
        workspaceId: workspace.id,
        path: openFile.path,
        content: openFile.content,
        expectedSha256: openFile.isNew ? undefined : openFile.sha256,
        createIfMissing: openFile.isNew,
      });
      if (res.ok) {
        setOpenFile((prev) => (prev ? {
          ...prev,
          originalContent: prev.content,
          sha256: res.sha256,
          size: res.size,
          isNew: false,
        } : null));
        toast(`已保存 ${res.path}`, 'success');
        void loadDirectory(currentDir);
      } else if (res.challenge) {
        setChallengeState({
          challenge: res.challenge,
          retry: () => { void saveCurrentFile(true); },
        });
      } else if (res.code === 'CAS_CONFLICT') {
        setCasConflict(res.message);
      } else {
        toast(res.message || '保存文件失败', 'error');
      }
    } catch (cause) {
      toast(errorText(cause), 'error');
    } finally {
      setSavingFile(false);
    }
  }, [confirmation, currentDir, loadDirectory, loadingFile, openFile, savingFile, toast, workspace.id]);

  const handleStartNewFile = async () => {
    const trimmed = newFileName.trim().replace(/^\/+/, '');
    if (!trimmed || trimmed.includes('..') || trimmed.includes('/')) {
      toast('请输入当前目录下的文件名（不含 / 或 ..）', 'error');
      return;
    }
    if (!await confirmDiscard()) return;
    fileRead.current++;
    setLoadingFile(false);
    const targetPath = currentDir ? `${currentDir}/${trimmed}` : trimmed;
    setBrowsing(false);
    setOpenFile({
      path: targetPath,
      content: '',
      originalContent: '',
      sha256: '',
      size: 0,
      isBinary: false,
      isNew: true,
    });
    setCreatingFile(false);
    setNewFileName('');
    setCasConflict(null);
  };

  const parentDir = currentDir.includes('/')
    ? currentDir.slice(0, currentDir.lastIndexOf('/'))
    : '';
  const isDirty = Boolean(openFile && (openFile.isNew || openFile.content !== openFile.originalContent));

  const breadcrumbs = useMemo(() => {
    if (!currentDir) return [];
    const segments = currentDir.split('/').filter(Boolean);
    return segments.map((label, idx) => ({
      label,
      path: segments.slice(0, idx + 1).join('/'),
    }));
  }, [currentDir]);

  const visibleEntries = useMemo(() => {
    if (!entries) return [];
    const q = filterText.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((entry) => entry.name.toLowerCase().includes(q));
  }, [entries, filterText]);

  const confirmDiscard = async () => {
    if (!isDirty) return true;
    return confirmation.confirm({
      title: `放弃对「${openFile?.path || '当前文件'}」的修改？`,
      description: '离开当前文件后，尚未保存的编辑内容将会丢失。',
      cancelLabel: '继续编辑',
      confirmLabel: '放弃修改',
      tone: 'danger',
      kind: 'discard',
    });
  };
  useImperativeHandle(guard, () => confirmDiscard);

  return (
    <>
      <div className="remote-ide-shell">
        {/* Unified Top Bar */}
        <header className="remote-ide-header panel-toolbar">
          <div className="remote-ide-title-wrap">
            {openFile && <button type="button" className="remote-file-switch" onClick={() => setBrowsing(!browsing)}>
              {browsing ? '返回编辑' : '文件目录'}
            </button>}
            {workspace.hostName && (
              <span className="remote-host-badge is-muted">{workspace.hostName}</span>
            )}
            <nav className="remote-ide-breadcrumbs" aria-label="目录路径">
              <button
                type="button"
                className={`remote-ide-crumb${!currentDir ? ' is-current' : ''}`}
                onClick={() => { setBrowsing(true); void loadDirectory(''); }}
                title={workspace.remotePath}
              >
                {workspace.remotePath}
              </button>
              {breadcrumbs.map((crumb, idx) => (
                <Fragment key={crumb.path}>
                  <ChevronRight className="remote-ide-crumb-sep" aria-hidden="true" />
                  <button
                    type="button"
                    className={`remote-ide-crumb${idx === breadcrumbs.length - 1 ? ' is-current' : ''}`}
                    onClick={() => { setBrowsing(true); void loadDirectory(crumb.path); }}
                  >
                    {crumb.label}
                  </button>
                </Fragment>
              ))}
            </nav>
          </div>
          <div className="remote-drawer-nav">
            <button
              type="button"
              className="icon-button"
              title="新建文件"
              aria-label="新建文件"
              onClick={() => { setBrowsing(true); setCreatingFile((prev) => !prev); }}
            >
              <FilePlus2 aria-hidden="true" />
            </button>
            <button
              type="button"
              className="icon-button"
              title="刷新目录"
              aria-label="刷新目录"
              disabled={loadingDir}
              onClick={() => { void loadDirectory(currentDir); }}
            >
              <RefreshCw className={loadingDir ? 'spin' : undefined} aria-hidden="true" />
            </button>
          </div>
        </header>

        {/* Split IDE Workspace */}
        <div data-panel-workspace data-browsing={browsing || !openFile} className="remote-ide-split">
          {/* Left File Explorer */}
          <aside className="remote-ide-explorer" aria-label="服务器目录树">
            <div className="remote-ide-filter">
              <Search aria-hidden="true" />
              <input
                type="search"
                placeholder="筛选当前目录"
                aria-label="筛选当前目录"
                value={filterText}
                onChange={(event) => setFilterText(event.target.value)}
              />
            </div>

            {creatingFile && (
              <div className="remote-ide-newfile">
                <input
                  type="text"
                  autoFocus
                  placeholder="新文件名，如 config.yaml"
                  value={newFileName}
                  onChange={(event) => setNewFileName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') handleStartNewFile();
                    else if (event.key === 'Escape') setCreatingFile(false);
                  }}
                />
                <button type="button" className="remote-ide-newfile-ok" onClick={handleStartNewFile}>
                  创建
                </button>
              </div>
            )}

            <div className="remote-ide-tree">
              {currentDir && (
                <button
                  type="button"
                  className="file-row is-parent"
                  onClick={() => { void loadDirectory(parentDir); }}
                >
                  <ChevronLeft aria-hidden="true" />
                  <span>返回上一级</span>
                </button>
              )}

              {dirError && (
                <div className="remote-ide-tree-err" role="alert">
                  <span>{dirError}</span>
                  <button type="button" onClick={() => { void loadDirectory(currentDir); }}>重试</button>
                </div>
              )}

              {loadingDir && !entries && (
                <LoadingState variant="section">读取目录中…</LoadingState>
              )}

              {entries && visibleEntries.length === 0 && !dirError && (
                <p className="remote-ide-tree-empty">
                  {filterText ? '没有匹配的文件' : '当前目录为空'}
                </p>
              )}

              {visibleEntries.map((entry) => {
                const isActive = openFile?.path === entry.path;
                return (
                  <button
                    key={entry.path}
                    type="button"
                    className={`file-row${entry.kind === 'directory' ? ' is-directory' : ''}${isActive ? ' is-active' : ''}`}
                    aria-current={isActive || undefined}
                    onClick={() => {
                      if (entry.kind === 'directory') void loadDirectory(entry.path);
                      else void loadFile(entry.path);
                    }}
                  >
                    {entry.kind === 'directory'
                      ? <Folder aria-hidden="true" />
                      : entry.kind === 'symlink'
                        ? <Link2 aria-hidden="true" />
                        : <FileKindIcon path={entry.path} className="file-kind-icon" />}
                    <span title={entry.name}>{entry.name}</span>
                    {entry.kind === 'directory'
                      ? <ChevronRight className="remote-ide-entry-chev" aria-hidden="true" />
                      : <small>{formatCompactSize(entry.size)}</small>}
                  </button>
                );
              })}

              {truncated && (
                <p className="remote-ide-tree-empty">仅展示前 500 项，请进入子目录查看</p>
              )}
            </div>
          </aside>

          {/* Right Monaco Code Stage */}
          <section className="remote-ide-editor-pane" aria-label="文件编辑区" aria-busy={loadingFile}>
            {loadingFile && <LoadingState className="remote-ide-reading" variant="section">正在打开文件…</LoadingState>}
            {openFile ? (
              <>
                <div className="remote-ide-tabbar">
                  <div className="remote-ide-tab-file">
                    <FileCode2 aria-hidden="true" />
                    <PathLabel path={openFile.path} />
                    {isDirty && <span className="remote-ide-dirty-dot" title="有未保存的更改" />}
                  </div>
                  <div className="remote-ide-tab-actions">
                    <span className="remote-ide-meta-pill">
                      {openFile.isNew ? '新文件' : formatCompactSize(openFile.size)}
                    </span>
                    {!openFile.isNew && (
                      <button
                        type="button"
                        className="icon-button"
                        title="重新读取服务器最新版本"
                        aria-label="重新读取"
                        onClick={() => { void loadFile(openFile.path); }}
                      >
                        <RefreshCw aria-hidden="true" />
                      </button>
                    )}
                    {!openFile.isBinary && (
                      <button
                        type="button"
                        className="remote-ide-save-btn"
                        disabled={savingFile || !isDirty}
                        onClick={() => { void saveCurrentFile(); }}
                      >
                        <Save aria-hidden="true" />
                        <span>{savingFile ? '保存中…' : '保存'}</span>
                        <kbd>{formatShortcut('Mod+S')}</kbd>
                      </button>
                    )}
                  </div>
                </div>

                {casConflict && (
                  <div className="remote-ide-conflict" role="alert">
                    <AlertTriangle aria-hidden="true" />
                    <span>{casConflict}</span>
                    <button type="button" onClick={() => { void loadFile(openFile.path); }}>
                      重新读取最新内容
                    </button>
                  </div>
                )}

                {openFile.isBinary ? (
                  <div className="remote-ide-empty-stage">
                    <FileCode2 className="remote-ide-empty-icon" aria-hidden="true" />
                    <strong>非文本文件</strong>
                    <p>图片、压缩包或二进制程序暂不支持直接在线编辑。</p>
                  </div>
                ) : (
                  <div className="remote-ide-monaco-wrap">
                    <Suspense fallback={<LoadingState variant="section">正在加载代码编辑器…</LoadingState>}>
                      <SourceEditor
                        key={`${workspace.id}:${openFile.path}`}
                        path={openFile.path}
                        label={openFile.path}
                        text={openFile.content}
                        editing={!loadingFile}
                        lineNumbers
                        onChange={(nextText) => {
                          setOpenFile((prev) => (prev ? { ...prev, content: nextText } : null));
                        }}
                        onSave={() => { void saveCurrentFile(); }}
                      />
                    </Suspense>
                  </div>
                )}
              </>
            ) : (
              <div className="remote-ide-empty-stage">
                <img src={folderArt} width="120" height="80" alt="" />
                <strong>选择左侧文件查看或编辑</strong>
                <p>按 {formatShortcut('Mod+S')} 保存，支持 1 MB 以内文本文件。</p>
              </div>
            )}
          </section>
        </div>

        {challengeState && (
          <FingerprintConfirmDialog
            challenge={challengeState.challenge}
            onClose={() => setChallengeState(null)}
            onConfirmed={(updatedHost) => {
              onHostUpdated?.(updatedHost);
              const retry = challengeState.retry;
              setChallengeState(null);
              retry();
            }}
          />
        )}
      </div>
      {confirmation.dialog}
    </>
  );
}

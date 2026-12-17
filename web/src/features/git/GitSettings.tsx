import { useContext, useEffect, useRef, useState } from 'react';
import { ChevronDown, Copy, FileCode2, FileDiff, Folder, FolderGit2, GitCommitHorizontal, PanelRightOpen, RotateCw } from 'lucide-react';
import { BranchIcon } from './git-icons';
import { HintButton } from '../../shared/ui/HintButton';
import { LoadingState } from '../../shared/ui/LoadingState';
import { PreferenceGroup, PreferenceRow } from '../../shared/settings/PreferenceGroup';
import { Select } from '../../shared/ui/Select';
import { compactWorkspaceParent, shortenHomePath } from '../../shared/lib/workspace-path';
import { DiffView } from '../../shared/ui/DiffView';
import type { TurnDiffFile } from '../../types/chat-types';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { errorText } from '../../shared/lib/error-text';
import type { GitDiffPreferences, Preferences } from '../../shared/lib/preferences';
import type { PiWorkspace } from '../../shell/layout/app-types';
import type { GitFile, GitWorkspaceStatus } from '../../types/git-types';
import { GitRepositoryPicker } from './GitRepositoryPicker';
import { GitDirectory, GitSettingsList } from './GitSettingsList';
import { WorktreeSettings } from './WorktreeSettings';
import { gitChangedEvent, useGitRevision } from './useGitTools';
import { GitRepositoryContext, useWorkspaceRepositories } from './useWorkspaceRepositories';
import './styles/git-settings.css';

const layouts = [
  { value: 'auto', label: '自适应', description: '宽面板左右对照，窄面板合并为单列。' },
  { value: 'unified', label: '单列', description: '在同一列中依次显示删除和新增的代码。' },
  { value: 'split', label: '左右对照', description: '左侧显示修改前的代码，右侧显示修改后的代码。' },
] as const;

const previewFile: TurnDiffFile = {
  path: 'editor.ts', label: 'editor.ts', status: 'modified', added: 1, removed: 1,
  patch: `@@ -1,5 +1,5 @@
 export const editor = {
   fontSize: 14,
-  theme: "light",
+  theme: "dark",
   fontFamily: "JetBrains Mono, SFMono-Regular, Menlo, monospace",
 };`,
};

const unavailable: Record<string, string> = {
  'no-workspace': '打开工作区后可查看分支、变更和工作树。',
  'invalid-workspace': '找不到工作区目录，请检查目录位置。',
  'git-unavailable': '无法运行 Git，请检查本机的 Git 安装。',
  'not-a-repository': '未检测到 Git 仓库',
};

type DiffSettingsProps = {
  preferences: GitDiffPreferences;
  onChange: <K extends keyof GitDiffPreferences>(key: K, value: Preferences[K]) => void;
};

function DiffSettings({ preferences, onChange }: DiffSettingsProps) {
  const { gitDiffLayout: layout, gitDiffWrap: wrap } = preferences;
  return <PreferenceGroup
    title="差异显示"
    className="git-diff-settings"
    description={layouts.find(item => item.value === layout)?.description}
    actions={
      <div className="settings-segments" role="group" aria-label="默认差异布局">
        {layouts.map(({ value, label }) => (
          <button type="button" key={value} aria-pressed={layout === value}
            onClick={() => onChange('gitDiffLayout', value)}>{label}</button>
        ))}
      </div>
    }
  >
    <figure className="git-diff-preview">
      <figcaption>
        <FileCode2 aria-hidden="true" />
        <span>{previewFile.label}</span>
        <span className="diff-view-counts"><span>+{previewFile.added}</span><span>−{previewFile.removed}</span></span>
        <span>预览</span>
      </figcaption>
      <DiffView file={previewFile} embedded responsive options={{ layout, wrap, wordDiff: true, hideImports: false }} />
    </figure>
    <PreferenceRow title="长行自动换行" control={
      <button type="button" role="switch" aria-label="长行自动换行" aria-checked={wrap}
        className={'switch' + (wrap ? ' is-on' : '')} onClick={() => onChange('gitDiffWrap', !wrap)}><span /></button>
    } />
  </PreferenceGroup>;
}

function upstreamStatus(status: GitWorkspaceStatus) {
  if (status.statusReadFailed) return { label: '未能读取', detail: '请刷新仓库状态', tone: 'muted' as const };
  if (!status.upstream) return { label: status.branch ? '未设置上游' : '无上游', detail: status.branch ? '本地分支尚未关联远程' : '当前处于游离提交', tone: 'muted' as const };
  const { ahead, behind, name } = status.upstream;
  if (ahead === undefined || behind === undefined) return { label: name, detail: '无比较数据', tone: 'muted' as const };
  const changes = [ahead && `领先 ${ahead}`, behind && `落后 ${behind}`].filter(Boolean);
  return {
    label: `${name} · ${changes.join(' / ') || '已对齐'}`,
    detail: changes.length ? '与最近获取的上游引用对比' : '与上游引用保持一致',
    tone: changes.length ? 'accent' as const : 'clean' as const,
  };
}

function fileStatus(file: GitFile) {
  if (file.conflict) return { label: '合并冲突', tone: 'conflict' as const };
  if (file.index === '?') return { label: '未跟踪', tone: 'untracked' as const };
  const parts = [file.index !== ' ' && '已暂存', file.worktree !== ' ' && '未暂存'].filter(Boolean);
  return { label: parts.join(' · '), tone: file.index !== ' ' ? 'staged' as const : 'modified' as const };
}
const fileSearch = (file: GitFile) => [file.path, file.previousPath, fileStatus(file).label].join(' ');

function ChangedFiles({ cwd, repository, revision }: { cwd: string; repository: string; revision: number }) {
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{ files?: GitFile[]; error?: string }>();
  useEffect(() => {
    let active = true;
    window.piApi.gitWorkspaceChanges(cwd, repository).then(
      files => { if (active) setResult({ files }); },
      error => { if (active) setResult({ error: errorText(error) }); },
    );
    return () => { active = false; };
  }, [cwd, repository, revision, retry]);
  if (!result) return <LoadingState variant="section">正在读取变更文件…</LoadingState>;
  if (!result.files) return <div className="git-settings-message"><span role="alert">{result.error}</span>
    <button className="settings-outline" type="button" onClick={() => { setResult(undefined); setRetry(n => n + 1); }}>重新读取</button></div>;
  return <GitSettingsList items={result.files} label="变更文件" placeholder="搜索文件路径或状态" searchText={fileSearch} pageSize={6}>
    {file => {
      const state = fileStatus(file);
      return <li className="git-change-file" key={file.path}>
        <FileDiff aria-hidden="true" />
        <span className="git-change-path" title={file.previousPath ? file.previousPath + ' → ' + file.path : file.path}>
          {file.previousPath && <span>{file.previousPath} → </span>}{file.path}
        </span>
        <span className="git-change-badge" data-tone={state.tone}>{state.label}</span>
      </li>;
    }}
  </GitSettingsList>;
}

function RepositoryPath({ path }: { path: string }) {
  const showToast = useSettingsToast();
  const copyRequest = useRef(0);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  async function copyRootPath() {
    const request = ++copyRequest.current;
    try {
      await navigator.clipboard.writeText(path);
      if (mounted.current && request === copyRequest.current) showToast('已复制仓库路径');
    } catch {
      if (mounted.current && request === copyRequest.current) showToast('无法复制仓库路径。', 'error');
    }
  }

  return <div className="git-repo-path-bar">
    <GitDirectory path={path} />
    <HintButton className="icon-button" aria-label="复制仓库路径" hint="复制路径" onClick={copyRootPath}>
      <Copy aria-hidden="true" />
    </HintButton>
  </div>;
}

function RepositoryOverview({ cwd, repository, revision, status }: {
  cwd: string; repository: string; revision: number; status: GitWorkspaceStatus;
}) {
  const [filesOpen, setFilesOpen] = useState(false);
  const { dirty } = status;
  const upstream = upstreamStatus(status);
  const dirtySummary = status.statusReadFailed
    ? '变更读取失败'
    : dirty.total
      ? `${dirty.total} 个文件有变更`
      : '工作区干净';
  const dirtyDetail = status.statusReadFailed
    ? '未能读取文件变更，请刷新'
    : dirty.total > 0
      ? `已暂存 ${dirty.staged} · 未暂存 ${dirty.unstaged} · 未跟踪 ${dirty.untracked}`
      : '没有未提交的本地修改';

  return (
    <div className="git-repo-overview" role="region" aria-label="仓库状态">
      <div className="git-repo-metrics">
        <div className="git-metric-tile">
          <span className="git-metric-label">当前分支</span>
          <div className="git-metric-value">
            {status.branch ? <BranchIcon aria-hidden="true" /> : <GitCommitHorizontal aria-hidden="true" />}
            <strong title={status.branch || status.commit || '尚无提交'}>
              {status.branch || (status.commit ? '游离 HEAD' : '尚无提交')}
            </strong>
          </div>
          <span className="git-metric-meta">
            {status.commit ? <code title="当前提交">{status.commit}</code> : '尚无提交记录'}
          </span>
        </div>

        <div className="git-metric-tile">
          <span className="git-metric-label">上游分支</span>
          <div className="git-metric-value">
            <strong title={upstream.label}>{upstream.label}</strong>
          </div>
          <span className="git-metric-meta">{upstream.detail}</span>
        </div>

        <div className="git-metric-tile">
          <span className="git-metric-label">工作区变更</span>
          <div className="git-metric-value">
            <span
              className="git-metric-dot"
              data-state={status.statusReadFailed ? 'error' : dirty.total > 0 ? 'dirty' : 'clean'}
              aria-hidden="true"
            />
            <strong>{dirtySummary}</strong>
          </div>
          <span className="git-metric-meta">{dirtyDetail}</span>
        </div>
      </div>

      {!status.statusReadFailed && dirty.total > 0 && (
        <details
          className="git-changes-disclosure"
          open={filesOpen}
          onToggle={(event) => setFilesOpen(event.currentTarget.open)}
        >
          <summary>
            <span>查看变更文件</span>
            <span className="git-changes-disclosure-meta">
              <span>{dirty.total} 项</span>
              <ChevronDown aria-hidden="true" />
            </span>
          </summary>
          {filesOpen && (
            <div className="git-changes-disclosure-body">
              <ChangedFiles cwd={cwd} repository={repository} revision={revision} />
            </div>
          )}
        </details>
      )}
    </div>
  );
}

type StatusRead = { key: string; revision: number; status?: GitWorkspaceStatus; error?: string };
const cachedGitReads = new Map<string, StatusRead>();

export function GitSettings({ cwd, workspaces, preferences, onChange, onOpenWorktree, onChooseWorkspace, onOpenChanges }: {
  cwd: string; workspaces: PiWorkspace[];
  onOpenWorktree: (path: string) => Promise<void>; onChooseWorkspace: () => void; onOpenChanges?: () => void;
} & DiffSettingsProps) {
  const [picked, setPicked] = useState('');
  const allWorkspaces = cwd && !workspaces.some(w => w.cwd === cwd)
    ? [...workspaces, { cwd, name: cwd.split(/[\\/]/).filter(Boolean).at(-1) || cwd }]
    : workspaces;
  const options = allWorkspaces.map(workspace => ({
    value: workspace.cwd,
    label: workspace.name,
    description: compactWorkspaceParent(workspace.cwd, workspace.name, allWorkspaces) || undefined,
    title: shortenHomePath(workspace.cwd),
  }));
  const selected = options.find(option => option.value === picked) || options.find(option => option.value === cwd) || options[0];
  const target = selected?.value || '';
  const conversation = useContext(GitRepositoryContext);
  const other = useWorkspaceRepositories(conversation?.cwd === target ? '' : target);
  const repositories = conversation?.cwd === target ? conversation : other;
  const repository = repositories.selected;
  const key = JSON.stringify([target, repository?.id]);
  const revision = useGitRevision();
  const [read, setRead] = useState<StatusRead | undefined>(() => cachedGitReads.get(key));
  const canRead = !!target && (!!repository || (!repositories.loading && !repositories.error));
  useEffect(() => {
    if (!canRead) return;
    let active = true;
    window.piApi.gitWorkspaceStatus(target, repository?.id).then(
      status => {
        if (!active) return;
        const next = { key, revision, status };
        cachedGitReads.set(key, next);
        setRead(next);
      },
      error => {
        if (active) setRead({ key, revision, error: errorText(error) });
      },
    );
    return () => { active = false; };
  }, [target, revision, key, repository?.id, canRead]);
  const current = (read?.key === key ? read : undefined) ?? cachedGitReads.get(key);
  const loading = repositories.loading || (canRead && current?.revision !== revision);
  const error = repositories.error || current?.error;
  const status = current?.status;
  function refresh() {
    repositories.refresh();
    window.dispatchEvent(new Event(gitChangedEvent));
  }

  const hasRepo = !error && status?.available && !!repository;
  const reading = loading && !current && !error;
  const message = !target ? unavailable['no-workspace']
    : reading ? '正在读取仓库状态…'
    : unavailable[status?.reason || 'not-a-repository'] || '无法读取仓库，请检查目录权限。';

  return <div className="settings-preference-page git-settings">
    <SettingsPageHeader
      iconPosition="end"
      iconName="git"
      title="Git"
      meta="设置所有工作区的差异显示方式，管理当前仓库与工作树。"
    />
    <div className="settings-preference-groups">
      <DiffSettings preferences={preferences} onChange={onChange} />
      <GitRepositoryContext.Provider value={repositories}>
        <section className="settings-preference-card git-workspace-card" aria-label="当前工作区与仓库">
          <header className="git-workspace-toolbar">
            <div className="git-workspace-info">
              {options.length <= 1 && (hasRepo ? <FolderGit2 aria-hidden="true" /> : <Folder aria-hidden="true" />)}
              <div className="git-workspace-summary">
                <div className="git-workspace-pickers">
                  {options.length > 1 ? (
                    <Select label="工作区" leadingIcon={<Folder />} value={target} options={options} onChange={setPicked} />
                  ) : (
                    <h2 title={target}>{selected?.label || '尚未打开工作区'}</h2>
                  )}
                  <GitRepositoryPicker label="设置中的项目仓库" />
                </div>
                {hasRepo && status.repositoryRoot && <RepositoryPath key={key} path={status.repositoryRoot} />}
                {error ? <p className="settings-error" role="alert">{error}</p>
                  : !hasRepo && <p role="status">{message}</p>}
              </div>
            </div>
            <div className="git-workspace-actions">
              {hasRepo && conversation?.cwd === target && onOpenChanges && (
                <button type="button" className="settings-outline git-open-panel-btn" onClick={onOpenChanges}>
                  <PanelRightOpen aria-hidden="true" />打开 Git 面板
                </button>
              )}
              {!hasRepo && !reading && (
                <button type="button" className="settings-outline" onClick={onChooseWorkspace}>
                  {target ? '打开其他工作区' : '打开工作区'}
                </button>
              )}
              {target && <HintButton
                className="icon-button"
                aria-label="刷新 Git 状态"
                hint={error ? '重试' : '刷新状态'}
                disabled={loading}
                onClick={refresh}
              >
                <RotateCw className={loading ? 'spin' : ''} aria-hidden="true" />
              </HintButton>}
            </div>
          </header>
          {hasRepo && (
            <RepositoryOverview key={'status:' + key} cwd={target} repository={repository.id} revision={revision} status={status} />
          )}
        </section>
        {hasRepo && (
          <WorktreeSettings key={key} cwd={target} repository={repository.id} activeCwd={cwd} status={status} onOpen={onOpenWorktree} />
        )}
      </GitRepositoryContext.Provider>
    </div>
  </div>;
}

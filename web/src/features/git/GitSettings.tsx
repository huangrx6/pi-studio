import { useContext, useEffect, useRef, useState } from 'react';
import { ChevronDown, Copy, FileDiff, Folder, FolderOpen, GitCommitHorizontal, PanelRightOpen, RotateCw } from 'lucide-react';
import { BranchIcon } from './git-icons';
import { HintButton } from '../../shared/ui/HintButton';
import { LoadingState } from '../../shared/ui/LoadingState';
import { PreferenceGroup, PreferenceRow } from '../../shared/settings/PreferenceGroup';
import { Select } from '../../shared/ui/Select';
import { compactWorkspaceParent, shortenHomePath } from '../../shared/lib/workspace-path';
import { SettingsEmptyState } from '../../shared/settings/SettingsEmptyState';
import { GitEmptyVisual } from '../../shared/settings/SettingsEmptyVisuals';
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
  { value: 'auto', label: '自适应' }, { value: 'unified', label: '单列' }, { value: 'split', label: '左右对照' },
] as const;

const unavailable: Record<string, { title: string; description: string }> = {
  'no-workspace': { title: '尚未打开工作区', description: '打开包含 Git 仓库的工作区后，即可管理工作树与查看分支状态。' },
  'invalid-workspace': { title: '工作区目录不可用', description: '找不到工作区目录，请检查目录位置。' },
  'git-unavailable': { title: '未检测到 Git', description: '无法运行 Git，请检查本机的 Git 安装。' },
  'not-a-repository': { title: '当前目录不是 Git 仓库', description: '这个工作区没有 Git 仓库。' },
};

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

function RepositoryOverview({ cwd, repository, revision, status }: {
  cwd: string; repository: string; revision: number; status: GitWorkspaceStatus;
}) {
  const showToast = useSettingsToast();
  const [filesOpen, setFilesOpen] = useState(false);
  const copyRequest = useRef(0);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  async function copyRootPath(target: string) {
    const request = ++copyRequest.current;
    try {
      await navigator.clipboard.writeText(target);
      if (mounted.current && request === copyRequest.current) showToast('已复制仓库路径');
    } catch {
      if (mounted.current && request === copyRequest.current) showToast('无法复制仓库路径。', 'error');
    }
  }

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

      {status.repositoryRoot && (
        <div className="git-repo-path-bar">
          <span className="git-repo-path-label">仓库目录</span>
          <GitDirectory path={status.repositoryRoot} />
          <HintButton
            className="icon-button"
            aria-label="复制仓库路径"
            hint="复制路径"
            onClick={() => void copyRootPath(status.repositoryRoot!)}
          >
            <Copy aria-hidden="true" />
          </HintButton>
        </div>
      )}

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
  cwd: string; workspaces: PiWorkspace[]; preferences: GitDiffPreferences;
  onOpenWorktree: (path: string) => Promise<void>; onChooseWorkspace: () => void; onOpenChanges?: () => void;
  onChange: <K extends keyof GitDiffPreferences>(key: K, value: Preferences[K]) => void;
}) {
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

  return <div className="settings-preference-page git-settings">
    <SettingsPageHeader
      iconPosition="end"
      title="Git"
      meta="管理仓库状态、工作树与代码差异。"
      icon={<BranchIcon aria-hidden="true" />}
    />
    <div className="settings-preference-groups">
      <GitRepositoryContext.Provider value={repositories}>
        {!target ? (
          <SettingsEmptyState
            className="git-empty-state settings-preference-card"
            heading="h2"
            title={unavailable['no-workspace'].title}
            description={unavailable['no-workspace'].description}
            visual={<GitEmptyVisual />}
            actions={
              <button type="button" className="settings-save" onClick={onChooseWorkspace}>
                <FolderOpen aria-hidden="true" />打开工作区
              </button>
            }
          />
        ) : (
          <>
            <section className="settings-preference-card git-workspace-card" aria-label="当前工作区与仓库">
              <header className="git-workspace-toolbar" role="group" aria-label="工作区和仓库">
                <div className="git-workspace-pickers">
                  {options.length > 1 ? (
                    <Select label="工作区" leadingIcon={<Folder />} value={target} options={options} onChange={setPicked} />
                  ) : (
                    <span className="git-workspace-chip" title={target}>
                      <Folder aria-hidden="true" />
                      <strong>{selected?.label}</strong>
                    </span>
                  )}
                  <GitRepositoryPicker label="设置中的项目仓库" />
                </div>
                <div className="git-workspace-actions">
                  {status?.available && conversation?.cwd === target && onOpenChanges && (
                    <button type="button" className="settings-outline git-open-panel-btn" onClick={onOpenChanges}>
                      <PanelRightOpen aria-hidden="true" />打开 Git 面板
                    </button>
                  )}
                  <HintButton
                    className="icon-button"
                    aria-label="刷新 Git 状态"
                    hint="刷新状态"
                    disabled={loading}
                    onClick={refresh}
                  >
                    <RotateCw className={loading ? 'spin' : ''} aria-hidden="true" />
                  </HintButton>
                </div>
              </header>

              {error ? (
                <div className="git-workspace-feedback">
                  <p role="alert" className="settings-error">{error}</p>
                  <button type="button" className="settings-outline" onClick={refresh}>重试</button>
                </div>
              ) : loading && !current ? (
                <div className="git-workspace-loading">
                  <LoadingState variant="section">正在读取仓库状态…</LoadingState>
                </div>
              ) : status?.available && repository ? (
                <RepositoryOverview key={'status:' + key} cwd={target} repository={repository.id} revision={revision} status={status} />
              ) : (() => {
                const info = unavailable[status?.reason || 'not-a-repository']
                  || { title: '无法读取当前仓库', description: '请检查工作区目录权限或切换其他工作区。' };
                return (
                  <div className="git-workspace-unavailable">
                    <SettingsEmptyState
                      className="git-embedded-empty"
                      heading="h2"
                      title={info.title}
                      description={info.description}
                      visual={<GitEmptyVisual />}
                      actions={
                        <button type="button" className="settings-outline" onClick={onChooseWorkspace}>
                          <FolderOpen aria-hidden="true" />打开其他工作区
                        </button>
                      }
                    />
                  </div>
                );
              })()}
            </section>

            {!error && status?.available && repository && (
              <WorktreeSettings key={key} cwd={target} repository={repository.id} activeCwd={cwd} status={status} onOpen={onOpenWorktree} />
            )}
          </>
        )}
      </GitRepositoryContext.Provider>

      <PreferenceGroup title="差异显示" description="适用于所有工作区。">
        <PreferenceRow title="默认布局" description="自适应会随面板宽度切换布局。" control={<div className="settings-segments" role="group" aria-label="默认差异布局">
          {layouts.map(({ value, label }) => <button type="button" key={value} aria-pressed={preferences.gitDiffLayout === value}
            onClick={() => onChange('gitDiffLayout', value)}>{label}</button>)}
        </div>} />
        <PreferenceRow title="长行自动换行" description="超出面板宽度的长代码行自动折行显示。" control={<button type="button" role="switch" aria-label="长行自动换行" aria-checked={preferences.gitDiffWrap}
          className={'switch' + (preferences.gitDiffWrap ? ' is-on' : '')} onClick={() => onChange('gitDiffWrap', !preferences.gitDiffWrap)}><span /></button>} />
      </PreferenceGroup>
    </div>
  </div>;
}

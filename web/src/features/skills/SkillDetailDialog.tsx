import { changePanelSelection } from '../../shared/lib/studio-transition';
import { PathLabel } from '../../shared/files/PathLabel';
import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronLeft, ChevronRight, Copy, FileText, Folder, FolderOpen, PanelLeftClose, PanelLeftOpen, RotateCw } from 'lucide-react';
import { LoadingState } from '../../shared/ui/LoadingState';
import { DetailDialog } from '../../shared/ui/DetailDialog';
import { SettingsToast } from '../../shared/settings/SettingsToast';
import { DeferredFilePreview } from '../../shared/files/DeferredFilePreview';
import { FileKindIcon } from '../../shared/files/FileKindIcon';
import { formatFileSize } from '../../shared/files/filesize';
import { StatusGlyph } from '../../shared/ui/StatusGlyph';
import { installedSkillStatus } from './installed-skill-status';
import { createSkillDetailResource, emptySkillDetailState, skillInstructions } from './skill-detail-resource';
import './styles/skill-detail.css';

type Skill = Awaited<ReturnType<Window['piApi']['settings']>>['skills'][number];

type Props = {
  skill: Skill;
  busy: boolean;
  error: string | null;
  refreshing?: boolean;
  onRefresh?: () => void;
  onClose: () => void;
  onTrust: (skill: Skill, trusted: boolean) => void;
};

export function SkillDetailDialog(props: Props) {
  const { skill, onClose } = props;
  const identity = JSON.stringify([skill.path, skill.baseDir]);
  return <DetailDialog side layout="list" icon={FileText} title={skill.name} closeLabel="关闭技能详情"
    itemKey={identity} label="技能详情" className="skill-detail-dialog" onClose={onClose}>
    <SkillDetailContent key={identity} {...props} />
  </DetailDialog>;
}

function SkillDetailContent({ skill, busy, error, refreshing = false, onRefresh, onTrust }: Props) {
  const baseDir = skill.baseDir || skill.path.slice(0, skill.path.lastIndexOf('/')) || '/';
  const [state, setState] = useState(emptySkillDetailState);
  const [filesExpanded, setFilesExpanded] = useState(false);
  const [hideTree, setHideTree] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<number | null>(null);
  const resource = useRef<ReturnType<typeof createSkillDetailResource> | null>(null);
  useEffect(() => {
    const next = createSkillDetailResource({ baseDir, api: window.piApi, onChange: setState });
    resource.current = next;
    void next.loadDirectory('');
    return () => { next.dispose(); if (resource.current === next) resource.current = null; };
  }, [baseDir]);
  useEffect(() => () => { if (copyTimer.current !== null) window.clearTimeout(copyTimer.current); }, []);
  async function copyPath() {
    try {
      await navigator.clipboard.writeText(skill.path);
      setCopied(true);
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  }
  const status = installedSkillStatus(skill);
  const scopeLabel = skill.scope === 'project' ? '项目级' : '全局';
  const showFiles = filesExpanded || !state.filePath || Boolean(state.treeError);
  const showFileTree = Boolean(
    state.treePath
    || state.treeError
    || state.treeBusy
    || state.entries.length > 1
    || state.entries.some(entry => entry.type === 'directory' || entry.path !== 'SKILL.md'),
  );
  const canHideTree = showFileTree && Boolean(state.filePath) && !state.treeError;
  const treeAction = hideTree ? '显示技能目录' : '隐藏技能目录';
  const treeToggle = canHideTree && <button type="button" className="icon-button skill-tree-visibility"
    title={treeAction} aria-label={treeAction} aria-expanded={!hideTree} onClick={() => changePanelSelection(hideTree, !hideTree, setHideTree)}>
    {hideTree ? <PanelLeftOpen /> : <PanelLeftClose />}
  </button>;
  return <>
    <div className="skill-detail-hero">
      <div className="skill-summary-row">
        <span className={`skill-detail-status-pill ${skill.available ? 'is-on' : 'is-warn'}`}>
          <StatusGlyph state={skill.available ? 'on' : 'attention'} />{status.label}
        </span>
        <span>{scopeLabel}</span>
      </div>
      {skill.description && <p className="skill-detail-desc" title={skill.description}>{skill.description}</p>}
      <div className="skill-detail-path-line" aria-label="文件位置">
        <FolderOpen aria-hidden="true" />
        <PathLabel path={skill.path} />
        <button
          type="button"
          className={`skill-detail-copy ${copied ? 'is-copied' : ''}`}
          aria-label={copied ? '已复制技能路径' : '复制技能路径'}
          title={copied ? '已复制' : '复制路径'}
          onClick={() => void copyPath()}
        >
          {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}

        </button>
      </div>
    </div>
    {error && <SettingsToast tone="error" message={error}>{onRefresh && <button type="button" className="settings-outline" disabled={refreshing} onClick={onRefresh}>{refreshing ? '正在刷新…' : '刷新技能状态'}</button>}</SettingsToast>}
    <div data-hide-tree={canHideTree && hideTree && !state.fileError || undefined} data-panel-content="" className={`skill-detail-body panel-block is-flush${showFileTree ? '' : ' is-single-file'}`}>
      {showFileTree && <aside className="skill-file-tree" aria-label="技能目录">
        {state.filePath && !state.treeError && <button type="button" className="skill-files-toggle"
          aria-expanded={showFiles} onClick={() => changePanelSelection(filesExpanded, !filesExpanded, setFilesExpanded)}>
          <Folder aria-hidden="true" />技能文件
          {showFiles ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
        </button>}
        <div className="skill-tree-toolbar">
          <button type="button" className="icon-button" aria-label="返回上级目录" disabled={!state.treePath || state.treeBusy}
            onClick={() => void resource.current?.loadDirectory(state.treePath.split('/').slice(0, -1).join('/'))}><ChevronLeft /></button>
          <span title={state.treePath || '/'}>{state.treePath ? `/${state.treePath}` : '根目录'}</span>
          <button type="button" className="icon-button" aria-label="刷新技能文件" disabled={state.treeBusy}
            onClick={() => void resource.current?.retryDirectory()}><RotateCw /></button>
        </div>
        <div className="skill-tree-list">
          {state.treeBusy ? <LoadingState variant="section">正在读取目录</LoadingState>
            : state.treeError ? <div className="skill-detail-read-error" role="alert"><p>{state.treeError}</p><button type="button" className="text-button" onClick={() => void resource.current?.retryDirectory()}>重试读取技能目录</button></div>
            : state.entries.length ? state.entries.map(entry => <button type="button" key={entry.path}
              className={`file-row ${entry.type === 'directory' ? 'is-directory' : ''} ${state.filePath === entry.path ? 'is-active' : ''}`}
              aria-current={state.filePath === entry.path ? 'page' : undefined} title={entry.name}
              onClick={() => entry.type === 'directory' ? void resource.current?.loadDirectory(entry.path) : void resource.current?.openFile(entry.path)}>
              {entry.type === 'directory' ? <Folder /> : <FileKindIcon path={entry.path} className="file-kind-icon" />}
              <span>{entry.name}</span>{entry.type === 'file' && <small>{formatFileSize(entry.size)}</small>}{entry.type === 'directory' && <ChevronRight />}
            </button>) : <div className="skill-tree-empty">目录为空</div>}
        </div>
      </aside>}
      <section className="skill-file-preview" aria-label="技能文件预览">
        {state.externalError && <div className="skill-detail-read-error" role="alert">{state.externalError}</div>}
        {state.fileError ? <div className="skill-detail-read-error" role="alert"><p>{state.fileError}</p><button type="button" className="text-button" onClick={() => void resource.current?.retryFile()}>重试读取技能文件</button></div>
          : <DeferredFilePreview toolbarStart={treeToggle} file={state.file} loading={state.fileBusy} emptyTitle="选择一个文件"
            markdownPreview={state.filePath === 'SKILL.md' ? skillInstructions : undefined}
            onOpenExternal={file => void resource.current?.openExternal(file)} />}
      </section>
    </div>
    {skill.scope === 'project' && <footer className="detail-footer"><span />
      <button type="button" className="settings-outline" disabled={busy} onClick={() => onTrust(skill, !skill.trusted)}>
        {skill.trusted ? '撤销信任' : skill.trustChanged ? '重新信任' : '信任技能'}
      </button>
    </footer>}
  </>;
}

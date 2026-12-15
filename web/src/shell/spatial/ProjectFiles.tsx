import { usePanelMotion } from '../../shared/ui/usePanelMotion';
import { usePanelEntry } from '../../shared/ui/PanelDock';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { ArrowLeft, Files, Maximize2, Minimize2, PanelLeftClose, PanelLeftOpen, X } from 'lucide-react';
import { DeferredFilePreview } from '../../shared/files/DeferredFilePreview';
import { WorkspaceFiles } from '../right-panel/WorkspaceFiles';
import { RightPanelGrip } from '../../shared/ui/RightPanelGrip';
import { usePanelWidth } from '../../shared/ui/usePanelWidth';
import { useDocumentFile } from '../hooks/useDocumentFile';
import { workspaceFileTab, type FileTreeState, type FileTab } from '../session/session-layout';

function Preview({ tab, toolbar }: { tab: FileTab; toolbar: HTMLElement }) {
  const { file, error, refresh } = useDocumentFile('project:' + tab.cwd, tab);
  return <DeferredFilePreview toolbarHost={toolbar} emptyTitle={tab.title} file={file ?? null} loading={!file && !error}
    initialLine={tab.line} sourceOnOpen={!!tab.line}
    refreshError={error ? { message: error, onRetry: refresh } : undefined} />;
}

export default function ProjectFiles({ cwd, closing, onClose, onExited, request, consume, visible }: {
  visible: boolean; closing: boolean; onExited: () => void; cwd: string; onClose: () => void; request?: { cwd: string; path: string }; consume: (value: undefined) => void;
}) {
  const [state, setState] = useState<FileTreeState>({ mode: 'name', query: '', expanded: [] });
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  const [maximized, setMaximized] = useState(false);
  const [showTree, setShowTree] = useState(true);
  const sizeLabel = maximized ? '还原文件栏' : '放大项目文件';
  const treeToggleLabel = showTree ? '收起目录树' : '展开目录树';
  const [selected, setSelected] = useState<FileTab>();
  useEffect(() => {
    if (!request) return;
    entry.activate();
    if (request.cwd === cwd) setSelected(workspaceFileTab(cwd, request.path));
    consume(undefined);
  }, [cwd, request, consume]);
  const panel = usePanelWidth(true);
  const entry = usePanelEntry('项目文件', visible, undefined, onExited);
  const pane = useRef<HTMLElement>(null);
  const focus = () => document.querySelector<HTMLButtonElement>('[aria-controls="spatial-files"]')?.focus({ preventScroll: true });
  const rememberBounds = usePanelMotion(pane, maximized, closing, onExited);
  const toggleSize = () => {
    if (closing) return;
    rememberBounds();
    setMaximized(value => !value);
  };
  const close = () => { onClose(); focus(); };
  const panelStyle = { '--panel-width': panel.panelWidth + 'px' } as CSSProperties;
  useEffect(() => {
    if (!entry.active) return;
    if (!selected) pane.current?.querySelector<HTMLInputElement>('input[type=search]')?.focus({ preventScroll: true });
    else if (!maximized) pane.current?.querySelector<HTMLButtonElement>('header button')?.focus({ preventScroll: true });
  }, [selected, maximized, entry.active]);

  const fileTree = (
    <WorkspaceFiles
      cwd={cwd}
      state={state}
      update={patch => setState(prev => ({ ...prev, ...patch }))}
      open={(path, _preview, line) => setSelected({ ...workspaceFileTab(cwd, path), line })}
      actions={path => [
        { label: '预览文件', run: () => setSelected(workspaceFileTab(cwd, path)) },
        { label: '复制相对路径', run: () => void navigator.clipboard.writeText(workspaceFileTab(cwd, path).path) },
      ]}
    />
  );

  return <>
    <aside ref={pane} data-closing={closing || undefined} data-active={entry.active} data-maximized={maximized && entry.active} className="spatial-files" id="spatial-files" aria-label="项目文件"
      style={{ ...panelStyle, display: entry.active ? undefined : 'none' }} onKeyDown={e => {
        if (e.key !== 'Escape' || e.defaultPrevented || e.nativeEvent.isComposing) return;
        e.preventDefault();
        if (maximized) toggleSize();
        else if (selected) setSelected(undefined);
        else if (state.query) setState({ ...state, query: '' });
        else close();
      }}>
      {!maximized && <RightPanelGrip label="调整文件栏宽度" {...panel} />}
      <header>
        {maximized ? (
          <button
            type="button"
            className="spatial-icon-btn"
            title={treeToggleLabel}
            aria-label={treeToggleLabel}
            aria-pressed={showTree}
            onClick={() => setShowTree(v => !v)}
          >
            {showTree ? <PanelLeftClose /> : <PanelLeftOpen />}
          </button>
        ) : selected ? (
          <button type="button" className="spatial-icon-btn" aria-label="返回文件树" onClick={() => setSelected(undefined)}>
            <ArrowLeft />
          </button>
        ) : (
          <Files />
        )}
        {selected ? <div className="project-preview-tools" ref={setToolbar} data-title={selected.title} />
          : <strong title={cwd}>项目文件</strong>}
        <button type="button" className="spatial-icon-btn" title={sizeLabel} aria-label={sizeLabel}
          aria-pressed={maximized} onClick={toggleSize}>
          {maximized ? <Minimize2 /> : <Maximize2 />}
        </button>
        <button type="button" className="spatial-icon-btn" aria-label="关闭文件栏" onClick={close}><X /></button>
      </header>
      <div className={maximized ? 'panel-body is-split' : 'panel-body'}>
        {(maximized ? showTree : !selected) && (
          <div className={maximized ? 'spatial-files-tree' : undefined} style={maximized ? undefined : { display: 'contents' }}>
            {fileTree}
          </div>
        )}
        {(selected || maximized) && (
          <div className="spatial-files-preview">
            {selected ? (
              toolbar && <Preview tab={selected} toolbar={toolbar} />
            ) : (
              <div className="spatial-files-preview-empty">
                <Files size={22} />
                <span>从左侧目录选择文件进行预览</span>
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
    {entry.active && <div className="studio-panel-slot" style={panelStyle} data-files="" data-closing={closing || undefined} aria-hidden="true" />}
  </>;
}

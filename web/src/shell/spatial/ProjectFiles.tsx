import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Files, X } from 'lucide-react';
import { DeferredFilePreview } from '../../shared/files/DeferredFilePreview';
import { DrawerTools, SideDrawer } from '../../shared/ui/SideDrawer';
import { WorkspaceFiles } from '../right-panel/WorkspaceFiles';
import { useDocumentFile } from '../hooks/useDocumentFile';
import type { DocumentPreview } from '../session/session-file';
import { workspaceFileTab, type FileTreeState, type FileTab } from '../session/session-layout';

function Preview({ tab, toolbar }: { tab: FileTab; toolbar: HTMLElement }) {
  const { file, error, refresh } = useDocumentFile('project:' + tab.cwd, tab);
  const lastFileRef = useRef<DocumentPreview | null>(null);
  if (file) lastFileRef.current = file;
  const [slowLoading, setSlowLoading] = useState(false);

  useEffect(() => {
    if (file || error) {
      setSlowLoading(false);
      return;
    }
    const timer = window.setTimeout(() => setSlowLoading(true), 180);
    return () => window.clearTimeout(timer);
  }, [tab.id, file, error]);

  const activeFile = file ?? (error || slowLoading ? null : lastFileRef.current);
  return (
    <DeferredFilePreview
      toolbarHost={toolbar}
      emptyTitle={tab.title}
      file={activeFile}
      loading={!activeFile && !error}
      initialLine={tab.line}
      sourceOnOpen={!!tab.line}
      refreshError={error ? { message: error, onRetry: refresh } : undefined}
    />
  );
}

export default function ProjectFiles({
  cwd,
  onClose,
  request,
  consume,
}: {
  cwd: string;
  onClose: () => void;
  request?: { cwd: string; path: string };
  consume: (value: undefined) => void;
}) {
  const [state, setState] = useState<FileTreeState>({ mode: 'name', query: '', expanded: [] });
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  const [selected, setSelected] = useState<FileTab>();

  useEffect(() => {
    if (!request) return;
    if (request.cwd === cwd) setSelected(workspaceFileTab(cwd, request.path));
    consume(undefined);
  }, [cwd, request, consume]);

  const fileTree = (
    <WorkspaceFiles
      cwd={cwd}
      state={state}
      update={(patch) => setState((prev) => ({ ...prev, ...patch }))}
      open={(path, _preview, line) => setSelected({ ...workspaceFileTab(cwd, path), line })}
      actions={(path) => [
        { label: '预览文件', run: () => setSelected(workspaceFileTab(cwd, path)) },
        { label: '复制相对路径', run: () => void navigator.clipboard.writeText(workspaceFileTab(cwd, path).path) },
      ]}
    />
  );

  return (
    <SideDrawer
      id="spatial-files"
      label="项目文件"
      icon={Files}
      itemKey={cwd}
      expandWidth="wide"
      className="spatial-files"
      customHeader
      onClose={onClose}
      beforeEscape={({ expanded, toggleSize }) => {
        if (expanded) {
          toggleSize();
          return true;
        }
        if (selected) {
          setSelected(undefined);
          return true;
        }
        if (state.query) {
          setState((prev) => ({ ...prev, query: '' }));
          return true;
        }
        return false;
      }}
    >
      {({ requestClose, expanded }) => (
        <>
          <header className="studio-panel-heading">
            {!expanded && selected ? (
              <button
                type="button"
                className="icon-button"
                aria-label="返回文件树"
                onClick={() => setSelected(undefined)}
              >
                <ArrowLeft />
              </button>
            ) : !selected ? (
              <Files className="studio-panel-mark" aria-hidden="true" />
            ) : null}
            {selected ? (
              <div className="project-preview-tools" ref={setToolbar} data-title={selected.title} />
            ) : (
              <strong title={cwd}>项目文件</strong>
            )}
            <DrawerTools />
            <button
              type="button"
              className="icon-button"
              aria-label="关闭文件栏"
              onClick={() => requestClose()}
            >
              <X />
            </button>
          </header>
          <div className={expanded ? 'panel-body is-split' : 'panel-body'}>
            {(expanded || !selected) && (
              <div
                className={expanded ? 'spatial-files-tree' : undefined}
                style={expanded ? undefined : { display: 'contents' }}
              >
                {fileTree}
              </div>
            )}
            {(selected || expanded) && (
              <div className="spatial-files-preview">
                {selected ? (
                  toolbar && <Preview tab={selected} toolbar={toolbar} />
                ) : (
                  <div className="spatial-files-preview-empty">
                    <span className="spatial-files-preview-empty-icon" aria-hidden="true">
                      <Files size={17} />
                    </span>
                    <span>从左侧目录选择文件进行预览</span>
                  </div>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </SideDrawer>
  );
}

import { useRemoteList } from './useRemoteList';
import { PageLoading } from '../../shared/ui/PageLoading';
import { useCallback, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Box,
  ChevronRight,
  Database,
  FileCode2,
  FolderOpen,
  Globe,
  Pencil,
  Plus,
  ScrollText,
  Server,
  ShieldCheck,
  Terminal as TerminalIcon,
  Trash2,
} from 'lucide-react';
import { SettingsEmptyState } from '../../shared/settings/SettingsEmptyState';
import { LoadingState } from '../../shared/ui/LoadingState';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { errorText } from '../../shared/lib/error-text';
import type { RemoteHost, RemoteWorkspace } from '../../types/remote-hosts';
import { RemoteWorkspaceEditor } from './RemoteWorkspaceEditor';
import { RemoteWorkspaceBrowserDrawer } from './RemoteWorkspaceBrowserDrawer';
import { RemoteStageFrame, RemoteWorkspaceShell } from './RemoteHostsStage';

const FOLDER_TONES = ['accent', 'green', 'amber', 'blue', 'rose'] as const;
type FolderTone = (typeof FOLDER_TONES)[number];

function pickFolderTone(seed: string): FolderTone {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = ((hash << 5) - hash + seed.charCodeAt(i)) | 0;
  }
  return FOLDER_TONES[Math.abs(hash) % FOLDER_TONES.length];
}

function pickFolderGlyph(name: string, remotePath: string) {
  const text = `${name} ${remotePath}`.toLowerCase();
  if (/db|sql|pg|mongo|redis|data/.test(text)) return Database;
  if (/docker|k8s|deploy|infra|compose/.test(text)) return Box;
  if (/log|audit|trace|var\/log/.test(text)) return ScrollText;
  if (/web|site|html|nginx|www|front/.test(text)) return Globe;
  if (/src|code|api|app|repo|workspace|project/.test(text)) return FileCode2;
  return FolderOpen;
}

export function RemoteWorkspacesView({
  hosts,
  fixedHostId,
  compact = false,
  onHostUpdated,
  onAddHost,
  onImportSsh,
  onRequestCreate,
  onOpenHostTerminal,
}: {
  hosts: RemoteHost[];
  fixedHostId?: string;
  compact?: boolean;
  onHostUpdated?: (host: RemoteHost) => void;
  onAddHost?: () => void;
  onImportSsh?: () => void;
  onRequestCreate?: () => void;
  onOpenHostTerminal?: (hostId: string) => void;
}) {
  const { items: workspaces, setItems: setWorkspaces, error: loadError, reload: loadWorkspaces } = useRemoteList(window.piApi.remoteWorkspacesList, fixedHostId);
  const [editorState, setEditorState] = useState<{ open: boolean; workspace?: RemoteWorkspace }>({ open: false });
  const [browsingWorkspace, setBrowsingWorkspace] = useState<RemoteWorkspace | null>(null);
  const confirm = useActionConfirmation();
  const toast = useSettingsToast();

  const upsertWorkspace = useCallback((next: RemoteWorkspace) => {
    setWorkspaces((prev) => {
      if (!prev) return [next];
      const idx = prev.findIndex((item) => item.id === next.id);
      if (idx === -1) return [...prev, next];
      const copy = [...prev];
      copy[idx] = next;
      return copy;
    });
  }, []);

  const handleDelete = useCallback(async (ws: RemoteWorkspace) => {
    const ok = await confirm.confirm({
      title: `移除远程文件夹「${ws.name}」？`,
      description: `只会移除这里的快捷入口，不会删除服务器上的文件（${ws.remotePath}）。`,
      confirmLabel: '移除',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await window.piApi.remoteWorkspaceDelete(ws.id);
      setWorkspaces((prev) => (prev ? prev.filter((item) => item.id !== ws.id) : prev));
      setBrowsingWorkspace((prev) => (prev?.id === ws.id ? null : prev));
      toast(`已移除远程文件夹 ${ws.name}`, 'success');
    } catch (cause) {
      toast(errorText(cause), 'error');
    }
  }, [confirm, toast]);

  const handleCreate = () => {
    if (onRequestCreate) {
      onRequestCreate();
    } else {
      setEditorState({ open: true });
    }
  };

  const groupedByHost = useMemo(() => {
    const groups = new Map<string, { hostId: string; hostName: string; hostEndpoint?: string; items: RemoteWorkspace[] }>();
    for (const ws of workspaces || []) {
      const key = ws.hostId || ws.hostName || 'unknown';
      const existing = groups.get(key);
      if (existing) {
        existing.items.push(ws);
      } else {
        groups.set(key, {
          hostId: ws.hostId,
          hostName: ws.hostName || '未命名主机',
          hostEndpoint: ws.hostEndpoint,
          items: [ws],
        });
      }
    }
    return [...groups.values()];
  }, [workspaces]);

  if (workspaces === null) {
    if (loadError) return <div role="alert" className="remote-load-error">
      <span>{loadError}</span>
      <button type="button" className="rh-cta-glass rh-cta-sm" onClick={() => void loadWorkspaces()}>重试</button>
    </div>;
    return compact ? <LoadingState variant="section">正在读取远程文件夹…</LoadingState>
      : <PageLoading onRetry={() => void loadWorkspaces()}>正在读取远程文件夹…</PageLoading>;
  }

  const dialogs = (
    <>
      {editorState.open && (
        <RemoteWorkspaceEditor
          workspace={editorState.workspace}
          hosts={hosts}
          fixedHostId={fixedHostId}
          onClose={() => setEditorState({ open: false })}
          onSaved={(saved) => {
            upsertWorkspace(saved);
            setEditorState({ open: false });
            toast(`已保存工作区 ${saved.name}`, 'success');
          }}
        />
      )}

      {browsingWorkspace && (
        <RemoteWorkspaceBrowserDrawer
          workspace={browsingWorkspace}
          onHostUpdated={onHostUpdated}
          onClose={() => setBrowsingWorkspace(null)}
        />
      )}

      {confirm.dialog}
    </>
  );

  if (!compact && workspaces.length === 0) {
    return (
      <>
        <RemoteStageFrame
          sectionLabel="远程文件 · SFTP 直连"
          footLeft={
            <span className="rh-foot-note">
              <ShieldCheck aria-hidden="true" />
              <span>保存前自动执行哈希防覆盖校验</span>
            </span>
          }
          footRight={
            <span className="rh-foot-note">
              {hosts.length > 0 ? `当前可用 ${hosts.length} 台远程主机` : '添加主机后即可挂载任意远端目录'}
            </span>
          }
          scene="files" title="远端目录，如在案头翻阅"
          create={hosts.length ? { label: '添加文件夹', run: handleCreate } : undefined}
          onAddHost={onAddHost} onImportSsh={onImportSsh}
        />
        {dialogs}
      </>
    );
  }

  const renderBreadcrumbPath = (remotePath: string) => {
    const raw = remotePath.trim();
    const isAbs = raw.startsWith('/');
    const parts = raw.split('/').filter(Boolean);
    if (parts.length === 0) return <code className="rh-mount-crumb">/</code>;
    return (
      <div className="rh-mount-breadcrumbs" title={remotePath}>
        {isAbs && <span className="rh-mount-slash">/</span>}
        {parts.map((seg, idx) => (
          <span key={`${seg}-${idx}`} className="rh-mount-crumb-seg">
            {idx > 0 && <ChevronRight aria-hidden="true" />}
            <code>{seg}</code>
          </span>
        ))}
      </div>
    );
  };

  const mountedVolumesNode = (
    <section className="rh-folio-grid" aria-label="远程文件夹">
      {workspaces.map((ws) => {
        const tone = pickFolderTone(`${ws.id}:${ws.remotePath}`);
        const Glyph = pickFolderGlyph(ws.name, ws.remotePath);
        const segs = ws.remotePath.trim().split('/').filter(Boolean);
        const rootSeg = segs[0] || '/';
        const leafSeg = segs[segs.length - 1] || ws.name;
        return (
          <article key={ws.id} className={`rh-folder-showcase-card is-tone-${tone}`}>
            {/* Continuous Single-Path Curved-Shoulder Folder Top with true rounded top-right corner */}
            <div className="rh-folder-top-wrap">
              <svg
                className="rh-folder-top-svg"
                viewBox="0 0 360 44"
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                <path
                  className="rh-folder-top-fill"
                  d="M 1 44 L 1 16 Q 1 1 16 1 L 128 1 C 148 1 154 28 178 28 L 344 28 Q 359 28 359 44 Z"
                />
                <path
                  className="rh-folder-top-stroke"
                  d="M 1 44 L 1 16 Q 1 1 16 1 L 128 1 C 148 1 154 28 178 28 L 344 28 Q 359 28 359 44"
                  fill="none"
                  vectorEffect="non-scaling-stroke"
                />
              </svg>

              <div className="rh-folder-ear-label">
                <Server aria-hidden="true" />
                <span>{ws.hostName || '远程主机'}</span>
              </div>

              <div className="rh-folder-top-tools">
                {onOpenHostTerminal && ws.hostId && (
                  <button
                    type="button"
                    className="rh-icon-btn"
                    title="打开所属主机终端"
                    aria-label={`打开 ${ws.name} 所属主机终端`}
                    onClick={() => onOpenHostTerminal(ws.hostId)}
                  >
                    <TerminalIcon aria-hidden="true" />
                  </button>
                )}
                <button
                  type="button"
                  className="rh-icon-btn"
                  title="编辑文件夹"
                  aria-label={`编辑 ${ws.name}`}
                  onClick={() => setEditorState({ open: true, workspace: ws })}
                >
                  <Pencil aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="rh-icon-btn is-danger"
                  title="移除文件夹"
                  aria-label={`移除 ${ws.name}`}
                  onClick={() => { void handleDelete(ws); }}
                >
                  <Trash2 aria-hidden="true" />
                </button>
              </div>
            </div>

            <div className="rh-folder-pocket">
              <div className="rh-folder-aura" aria-hidden="true" />
              <button
                type="button"
                className="rh-folder-hit"
                onClick={() => setBrowsingWorkspace(ws)}
              >
                {/* Compact Per-Folder Identity Fan (Unique tone + real path segments + type glyph) */}
                <div className="rh-folder-fan" aria-hidden="true">
                  <div className="rh-fan-sheet is-left">
                    <span className="rh-fan-tag">/{rootSeg}</span>
                    <div className="rh-fan-skeleton">
                      <i className="is-w70" />
                      <i className="is-w50" />
                    </div>
                  </div>

                  <div className="rh-fan-sheet is-mid">
                    <span className={`rh-fan-sheet-head is-${tone}`}>
                      <Glyph />
                    </span>
                    <span className="rh-fan-leaf">{leafSeg}</span>
                  </div>

                  <div className="rh-fan-sheet is-right">
                    <span className="rh-fan-tag">SFTP</span>
                    <div className="rh-fan-skeleton">
                      <i className="is-w85" />
                      <i className="is-w45" />
                    </div>
                  </div>
                </div>

                <div className="rh-folder-meta">
                  <div className="rh-folder-title-line">
                    <strong>{ws.name}</strong>
                    <span className="rh-folder-open-arrow" aria-hidden="true">
                      <ArrowUpRight />
                    </span>
                  </div>
                  {renderBreadcrumbPath(ws.remotePath)}
                  {ws.description && <p className="rh-folio-desc">{ws.description}</p>}
                </div>
              </button>
            </div>
          </article>
        );
      })}
    </section>
  );

  const compactListNode = (
    <section className="remote-card-list" aria-label="远程文件夹列表">
      <ul>
        {workspaces.map((ws) => (
          <li key={ws.id} className="remote-host-row">
            <button
              type="button"
              className="remote-host-main"
              onClick={() => setBrowsingWorkspace(ws)}
            >
              <div className="remote-host-head">
                <strong>{ws.name}</strong>
                {!fixedHostId && ws.hostName && (
                  <span className="remote-host-badge is-muted">{ws.hostName}</span>
                )}
              </div>
              <div className="remote-host-sub">
                <code>{ws.remotePath}</code>
                {!fixedHostId && ws.hostEndpoint && <span>· {ws.hostEndpoint}</span>}
                {ws.description && <span>· {ws.description}</span>}
              </div>
            </button>

            <div className="remote-host-actions">
              <button
                type="button"
                className="icon-button"
                title="打开并查看文件"
                aria-label={`打开 ${ws.name}`}
                onClick={() => setBrowsingWorkspace(ws)}
              >
                <FolderOpen aria-hidden="true" />
              </button>
              {onOpenHostTerminal && (
                <button
                  type="button"
                  className="icon-button"
                  title="打开这台服务器的终端"
                  aria-label={`打开 ${ws.name} 所属服务器终端`}
                  onClick={() => onOpenHostTerminal(ws.hostId)}
                >
                  <TerminalIcon aria-hidden="true" />
                </button>
              )}
              <button
                type="button"
                className="icon-button"
                title="编辑文件夹"
                aria-label={`编辑 ${ws.name}`}
                onClick={() => setEditorState({ open: true, workspace: ws })}
              >
                <Pencil aria-hidden="true" />
              </button>
              <button
                type="button"
                className="icon-button"
                title="移除文件夹"
                aria-label={`移除 ${ws.name}`}
                onClick={() => { void handleDelete(ws); }}
              >
                <Trash2 aria-hidden="true" />
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );

  if (!compact) {
    return (
      <>
        <RemoteWorkspaceShell
          title="远程文件"
          count={workspaces.length}
          subtitle="直接浏览与编辑远程服务器上的常用目录，保存前自动校验防覆盖"
          actions={
            <button
              type="button"
              className="rh-cta-primary rh-cta-sm"
              disabled={hosts.length === 0}
              onClick={handleCreate}
            >
              <Plus aria-hidden="true" />
              <span>添加文件夹</span>
            </button>
          }
          footer={
            <>
              <span>已挂载 {workspaces.length} 个远程目录 · 分布于 {groupedByHost.length} 台主机</span>
              <span>点击任意目录打开双栏远程文件浏览器</span>
            </>
          }
        >
          {mountedVolumesNode}
        </RemoteWorkspaceShell>
        {dialogs}
      </>
    );
  }

  return (
    <div className="remote-tunnels-view is-compact">
      <div className="remote-tunnels-inline-header">
        <span>远程文件夹（直接浏览和编辑服务器文件）</span>
        <button
          type="button"
          className="settings-outline"
          disabled={hosts.length === 0}
          onClick={handleCreate}
        >
          <Plus aria-hidden="true" /> 添加文件夹
        </button>
      </div>

      {workspaces.length === 0 ? (
        <SettingsEmptyState
          variant="inline" scene="files"
          title="远端目录，如在案头翻阅"
          actions={hosts.length > 0 ? (
            <button
              type="button"
              className="settings-save"
              onClick={handleCreate}
            >
              <Plus aria-hidden="true" /> 添加文件夹
            </button>
          ) : undefined}
        />
      ) : compactListNode}

      {dialogs}
    </div>
  );
}

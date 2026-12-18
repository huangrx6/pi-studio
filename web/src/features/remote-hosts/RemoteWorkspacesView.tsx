import { ActionMenu } from '../../shared/ui/ActionMenu';
import { PathLabel } from '../../shared/files/PathLabel';
import { useRemoteList } from './useRemoteList';
import { PageLoading } from '../../shared/ui/PageLoading';
import { useCallback, useMemo, useRef, useState } from 'react';
import {
  Ellipsis,
  Folder,
  FolderOpen,
  Pencil,
  Plus,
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

export function RemoteWorkspacesView({
  hosts,
  fixedHostId,
  compact = false,
  onHostUpdated,
  onAddHost,
  onImportSsh,
  refreshKey,
  onRequestCreate,
  onOpenHostTerminal,
}: {
  hosts: RemoteHost[];
  fixedHostId?: string;
  compact?: boolean;
  onHostUpdated?: (host: RemoteHost) => void;
  onAddHost?: () => void;
  onImportSsh?: () => void;
  refreshKey?: number;
  onRequestCreate?: () => void;
  onOpenHostTerminal?: (hostId: string) => void;
}) {
  const { items: workspaces, setItems: setWorkspaces, error: loadError, reload: loadWorkspaces } = useRemoteList(window.piApi.remoteWorkspacesList, fixedHostId, refreshKey);
  const [editorState, setEditorState] = useState<{ open: boolean; workspace?: RemoteWorkspace }>({ open: false });
  const [browsingWorkspace, setBrowsingWorkspace] = useState<RemoteWorkspace | null>(null);
  const [menu, setMenu] = useState<{ anchor: HTMLButtonElement; folder: RemoteWorkspace } | null>(null);
  const beforeSwitch = useRef<(() => Promise<boolean>) | null>(null);
  const browse = async (ws: RemoteWorkspace) => {
    if (ws.id === browsingWorkspace?.id) return;
    if (beforeSwitch.current && !await beforeSwitch.current()) return;
    setBrowsingWorkspace(ws);
  };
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
      <button type="button" className="secondary-button" onClick={() => void loadWorkspaces()}>重试</button>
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
          beforeSwitch={beforeSwitch}
          onHostUpdated={onHostUpdated}
          onClose={() => setBrowsingWorkspace(null)}
        />
      )}

      {menu && (
        <ActionMenu
          label={menu.folder.name}
          anchor={menu.anchor}
          placement="below"
          align="end"
          items={[
            { label: '编辑文件夹', icon: Pencil, run: () => setEditorState({ open: true, workspace: menu.folder }) },
            { label: '移除文件夹', icon: Trash2, destructive: true, run: () => void handleDelete(menu.folder) },
          ]}
          onClose={() => setMenu(null)}
        />
      )}
      {confirm.dialog}
    </>
  );

  if (!compact && workspaces.length === 0) {
    return (
      <>
        <RemoteStageFrame
          sectionLabel="远程文件"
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
          scene="files" title="添加常用的远程目录"
          create={hosts.length ? { label: '添加文件夹', run: handleCreate } : undefined}
          onAddHost={onAddHost} onImportSsh={onImportSsh}
        />
        {dialogs}
      </>
    );
  }

  const mountedVolumesNode = groupedByHost.map(group => (
    <section className="rh-volume" key={group.hostId || group.hostName}>
      <header className="rh-volume-head">
        <Server aria-hidden="true" />
        <h2 title={group.hostName}>{group.hostName}</h2>
        {group.hostEndpoint && <PathLabel path={group.hostEndpoint} />}
        <span>{group.items.length} 个目录</span>
        {onOpenHostTerminal && group.hostId && (
          <button type="button" className="rh-volume-terminal" aria-label={`打开 ${group.hostName} 的终端`}
            onClick={() => onOpenHostTerminal(group.hostId)}>
            <TerminalIcon aria-hidden="true" />终端
          </button>
        )}
      </header>
      <div className="rh-folders">
        {group.items.map(ws => {
          const selected = browsingWorkspace?.id === ws.id;
          return (
            <article key={ws.id} className="rh-folder" data-selected={selected || undefined}>
              <button type="button" className="rh-folder-hit" aria-current={selected || undefined}
                onClick={() => void browse(ws)}>
                {selected ? <FolderOpen aria-hidden="true" /> : <Folder aria-hidden="true" />}
                <strong title={ws.name}>{ws.name}</strong>
                <PathLabel path={ws.remotePath} />
                {ws.description && <span title={ws.description}>{ws.description}</span>}
              </button>
              <button type="button" className="rh-icon-btn" aria-haspopup="menu"
                aria-expanded={menu?.folder.id === ws.id} aria-label={`${ws.name} 更多操作`}
                onClick={event => setMenu({ anchor: event.currentTarget, folder: ws })}>
                <Ellipsis aria-hidden="true" />
              </button>
            </article>
          );
        })}
      </div>
    </section>
  ));

  const compactListNode = (
    <section className="remote-card-list" aria-label="远程文件夹列表">
      <ul>
        {workspaces.map((ws) => (
          <li key={ws.id} className="remote-host-row">
            <button
              type="button"
              className="remote-host-main"
              onClick={() => void browse(ws)}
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
                onClick={() => void browse(ws)}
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
          subtitle={`${groupedByHost.length} 台主机 · 保存前自动检查文件变更`}
          actions={
            <button
              type="button"
              className="primary-button"
              disabled={hosts.length === 0}
              onClick={handleCreate}
            >
              <Plus aria-hidden="true" />
              <span>添加文件夹</span>
            </button>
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
          <Plus aria-hidden="true" />添加文件夹
        </button>
      </div>

      {workspaces.length === 0 ? (
        <SettingsEmptyState
          variant="inline" scene="files"
          title="暂无远程文件夹"
        />
      ) : compactListNode}

      {dialogs}
    </div>
  );
}

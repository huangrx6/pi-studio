/**
 * 「添加项目」双栏计算环境舞台（Raycast / Linear 风格）：
 *
 * - 左侧环境轨：将「本机电脑」与所有已配置远程主机作为平等的计算位置直出，支持 ↑↓ 切换，
 *   无需在 Tab 间来回切换或弹多层页面。
 * - 右侧纯净舞台：无多层套娃边框。选中本机时一键浏览文件夹或快速切换已有项目（自动简化 ~/ 路径）；
 *   选中远程主机时直接展示主机实时状态、硬件摘要、一体式路径直达栏、已保存目录与一键远程终端。
 */
import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  CornerDownLeft,
  FileDown,
  Folder,
  FolderOpen,
  FolderPlus,
  Laptop,
  Plus,
  Server,
  Terminal as TerminalIcon,
  X,
} from 'lucide-react';
import { useModalDialog } from '../../shared/ui/useModalDialog';
import { LoadingState } from '../../shared/ui/LoadingState';
import { RemoteHostsEmptyVisual } from '../../shared/settings/SettingsEmptyVisuals';
import { useToast } from '../../shared/ui/Toast';
import type { PiWorkspace } from '../layout/app-types';
import type { RemoteHost, RemoteWorkspace } from '../../types/remote-hosts';
import {
  cliDisplayMeta,
  formatHardwareSummary,
  formatHostEndpoint,
  hostStatusLabel,
  riskTierLabel,
  visibleCliBadges,
} from '../../features/remote-hosts/remote-hosts-model';
import '../../features/remote-hosts/styles/remote-hosts.css';
import '../styles/project-launcher.css';

const RemoteHostEditor = lazy(() =>
  import('../../features/remote-hosts/RemoteHostEditor').then((m) => ({ default: m.RemoteHostEditor })),
);
const SshConfigImportDialog = lazy(() =>
  import('../../features/remote-hosts/SshConfigImportDialog').then((m) => ({ default: m.SshConfigImportDialog })),
);

function basenameFromRemotePath(remotePath: string): string {
  const cleaned = remotePath.trim().replace(/\/+$/, '');
  if (!cleaned || cleaned === '/') return '根目录';
  const idx = cleaned.lastIndexOf('/');
  return idx >= 0 ? cleaned.slice(idx + 1) : cleaned;
}

function parentFolderSummary(fullPath: string): string {
  const normalized = String(fullPath || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const parts = normalized.split('/').filter(Boolean);
  if (parts.length <= 1) return '';
  return parts[parts.length - 2] || '';
}

function localMachineLabel(platform: string): string {
  if (platform === 'darwin') return '本机 Mac';
  if (platform === 'win32') return '本机 Windows';
  return '本机电脑';
}

export function ProjectLauncherModal({
  workspaces,
  activeWorkspace,
  initialTab = 'local',
  onClose,
  onChooseLocalFolder,
  onSelectLocalWorkspace,
  onOpenRemoteWorkspace,
  onOpenRemoteTerminal,
  onManageRemoteHosts,
}: {
  workspaces: PiWorkspace[];
  activeWorkspace: string;
  initialTab?: 'local' | 'remote';
  onClose: () => void;
  onChooseLocalFolder: () => void;
  onSelectLocalWorkspace: (cwd: string) => void;
  onOpenRemoteWorkspace: (workspace: RemoteWorkspace) => void;
  onOpenRemoteTerminal: (host: RemoteHost) => void;
  onManageRemoteHosts: () => void;
}) {
  const { dialogRef, onKeyDown, dismiss } = useModalDialog();
  const titleId = useId();
  const pathInputRef = useRef<HTMLInputElement>(null);
  const toast = useToast();

  const [hosts, setHosts] = useState<RemoteHost[] | null>(null);
  const [platform, setPlatform] = useState<string>(() => window.piApi.platform || 'darwin');
  /** `'local'` or a remote `host.id` */
  const [selectedTarget, setSelectedTarget] = useState<string>(initialTab === 'remote' ? '__remote_empty__' : 'local');

  const [hostWorkspaces, setHostWorkspaces] = useState<RemoteWorkspace[] | null>(null);
  const [remotePath, setRemotePath] = useState('');
  const [bindBusy, setBindBusy] = useState(false);

  const [addHostOpen, setAddHostOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  const closeModal = useCallback(() => {
    void dismiss(onClose);
  }, [dismiss, onClose]);

  const loadHosts = useCallback(async () => {
    try {
      const res = await window.piApi.remoteHostsList();
      setHosts(res.hosts);
      if (res.platform) setPlatform(res.platform);
      setSelectedTarget((prev) => {
        if (prev === '__remote_empty__' && res.hosts.length > 0) return res.hosts[0].id;
        return prev;
      });
    } catch (cause) {
      toast.error(cause);
      setHosts([]);
    }
  }, [toast]);

  useEffect(() => {
    void loadHosts();
  }, [loadHosts]);

  const selectedHost = useMemo(
    () => (selectedTarget !== 'local' && selectedTarget !== '__remote_empty__'
      ? (hosts || []).find((item) => item.id === selectedTarget) || null
      : null),
    [hosts, selectedTarget],
  );

  useEffect(() => {
    if (!selectedHost) {
      setHostWorkspaces(null);
      return;
    }
    let active = true;
    setRemotePath(selectedHost.defaultWorkdir || '/root');
    setHostWorkspaces(null);
    void window.piApi.remoteWorkspacesList(selectedHost.id)
      .then((list) => {
        if (active) setHostWorkspaces(list);
      })
      .catch((cause) => {
        if (active) {
          toast.error(cause);
          setHostWorkspaces([]);
        }
      });
    return () => { active = false; };
  }, [selectedHost, toast]);

  const railTargets = useMemo(() => {
    const ids = ['local'];
    for (const item of hosts || []) ids.push(item.id);
    return ids;
  }, [hosts]);

  const handleDialogKeyDown = (event: ReactKeyboardEvent<HTMLDialogElement>) => {
    onKeyDown(event);
    if (event.defaultPrevented) return;
    if ((event.target as Element).closest('dialog') !== dialogRef.current) return;
    const inInput = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement;
    if (!inInput && (event.key === 'ArrowDown' || event.key === 'ArrowUp') && railTargets.length > 1) {
      event.preventDefault();
      const idx = Math.max(0, railTargets.indexOf(selectedTarget));
      const nextIdx = event.key === 'ArrowDown'
        ? (idx + 1) % railTargets.length
        : (idx - 1 + railTargets.length) % railTargets.length;
      setSelectedTarget(railTargets[nextIdx]);
    }
  };

  const handleOpenRemotePath = async () => {
    if (!selectedHost) return;
    const trimmedPath = remotePath.trim();
    if (!trimmedPath.startsWith('/')) {
      toast.error('请输入以 / 开头的完整服务器目录路径，例如 /data/project');
      return;
    }
    const existing = (hostWorkspaces || []).find((item) => item.remotePath === trimmedPath);
    if (existing) {
      void dismiss(() => {
        onClose();
        onOpenRemoteWorkspace(existing);
      });
      return;
    }

    setBindBusy(true);
    try {
      const saved = await window.piApi.remoteWorkspaceSave({
        hostId: selectedHost.id,
        name: basenameFromRemotePath(trimmedPath),
        remotePath: trimmedPath,
        description: '',
      });
      void dismiss(() => {
        onClose();
        onOpenRemoteWorkspace(saved);
      });
    } catch (cause) {
      toast.error(cause);
      setBindBusy(false);
    }
  };

  const recentLocalWorkspaces = useMemo(() => workspaces.slice(0, 6), [workspaces]);
  const machineTitle = localMachineLabel(platform);
  const selectedHostHardware = selectedHost ? formatHardwareSummary(selectedHost) : '';
  const selectedHostClis = selectedHost ? visibleCliBadges(selectedHost).slice(0, 5) : [];

  return (
    <>
      <dialog
        ref={dialogRef}
        className="native-dialog-motion settings-dialog project-launcher-dialog"
        aria-labelledby={titleId}
        onCancel={(event) => {
          event.preventDefault();
          closeModal();
        }}
        onClick={(event) => {
          if (event.target === dialogRef.current) closeModal();
        }}
        onKeyDown={handleDialogKeyDown}
      >
        <div className="project-launcher-shell">
          <div className="project-launcher-split">
            {/* Left Compute Environment Rail */}
            <aside className="project-launcher-rail" aria-label="计算位置">
              <div className="project-launcher-rail-head">
                <h2 id={titleId}>打开项目</h2>
              </div>

              <div className="project-launcher-rail-scroll">
                <span className="project-launcher-rail-label">本机</span>
                <button
                  type="button"
                  className={`project-launcher-env-row${selectedTarget === 'local' ? ' is-selected' : ''}`}
                  aria-current={selectedTarget === 'local' ? 'true' : undefined}
                  onClick={() => setSelectedTarget('local')}
                >
                  <span className="project-launcher-env-icon" aria-hidden="true">
                    <Laptop />
                  </span>
                  <span className="project-launcher-env-text">
                    <strong>{machineTitle}</strong>
                  </span>
                </button>

                <div className="project-launcher-rail-section-head">
                  <span className="project-launcher-rail-label">远程主机</span>
                  <button
                    type="button"
                    className="project-launcher-rail-add"
                    title="添加远程主机"
                    aria-label="添加远程主机"
                    onClick={() => setAddHostOpen(true)}
                  >
                    <Plus aria-hidden="true" />
                  </button>
                </div>

                {hosts === null ? (
                  <div className="project-launcher-rail-muted">读取中…</div>
                ) : hosts.length === 0 ? (
                  <button
                    type="button"
                    className={`project-launcher-env-row is-placeholder${selectedTarget === '__remote_empty__' ? ' is-selected' : ''}`}
                    onClick={() => setSelectedTarget('__remote_empty__')}
                  >
                    <span className="project-launcher-env-icon" aria-hidden="true">
                      <Server />
                    </span>
                    <span className="project-launcher-env-text">
                      <strong>尚未添加主机</strong>
                      <span>点击配置 SSH 服务器</span>
                    </span>
                  </button>
                ) : (
                  <div className="project-launcher-rail-hosts">
                    {hosts.map((host) => {
                      const active = selectedTarget === host.id;
                      return (
                        <button
                          key={host.id}
                          type="button"
                          className={`project-launcher-env-row${active ? ' is-selected' : ''}`}
                          aria-current={active ? 'true' : undefined}
                          onClick={() => setSelectedTarget(host.id)}
                        >
                          <span className={`remote-status-dot is-${host.lastStatus}`} aria-hidden="true" />
                          <span className="project-launcher-env-text">
                            <strong>{host.name}</strong>
                            <span>
                              {host.lastStatus === 'reachable' && host.lastLatencyMs !== null
                                ? `${host.host} · ${host.lastLatencyMs}ms`
                                : `${host.host} · ${hostStatusLabel(host.lastStatus)}`}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="project-launcher-rail-foot">
                <button
                  type="button"
                  className="project-launcher-rail-action"
                  onClick={() => setAddHostOpen(true)}
                >
                  <Plus aria-hidden="true" />
                  <span>添加远程主机</span>
                </button>
                <button
                  type="button"
                  className="project-launcher-rail-action"
                  onClick={() => setImportOpen(true)}
                >
                  <FileDown aria-hidden="true" />
                  <span>导入 SSH 配置</span>
                </button>
                <button
                  type="button"
                  className="project-launcher-rail-action"
                  onClick={() => {
                    void dismiss(() => {
                      onClose();
                      onManageRemoteHosts();
                    });
                  }}
                >
                  <ArrowUpRight aria-hidden="true" />
                  <span>主机管理中心</span>
                </button>
              </div>
            </aside>

            {/* Right Pure Canvas Stage */}
            <section className="project-launcher-stage" aria-label="项目操作区">
              <div className="project-launcher-stage-top">
                <div className="project-launcher-stage-identity">
                  {selectedTarget === 'local' ? (
                    <div className="project-launcher-stage-title-row">
                      <h3>{machineTitle}</h3>
                    </div>
                  ) : selectedHost ? (
                    <>
                      <div className="project-launcher-stage-title-row">
                        <span className={`remote-status-dot is-${selectedHost.lastStatus}`} aria-hidden="true" />
                        <h3>{selectedHost.name}</h3>
                        <span className={`remote-risk-badge is-${selectedHost.riskTier}`}>
                          {riskTierLabel(selectedHost.riskTier)}
                        </span>
                        {selectedHost.lastStatus === 'reachable' && selectedHost.lastLatencyMs !== null && (
                          <span className="remote-host-latency">延迟 {selectedHost.lastLatencyMs} ms</span>
                        )}
                      </div>
                      <p className="project-launcher-stage-sub is-mono">
                        <code>{formatHostEndpoint(selectedHost)}</code>
                        {selectedHostHardware && <span>{selectedHostHardware}</span>}
                      </p>
                    </>
                  ) : (
                    <div className="project-launcher-stage-title-row">
                      <h3>远程服务器</h3>
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  className="icon-button project-launcher-close"
                  aria-label="关闭窗口"
                  title="关闭"
                  onClick={closeModal}
                >
                  <X aria-hidden="true" />
                </button>
              </div>

              <div className="project-launcher-stage-body">
                {selectedTarget === 'local' ? (
                  <>
                    {/* Spotlight-style Primary Local Action */}
                    <button
                      type="button"
                      className="project-launcher-primary-strip"
                      onClick={() => {
                        void dismiss(() => {
                          onClose();
                          onChooseLocalFolder();
                        });
                      }}
                    >
                      <span className="project-launcher-strip-glyph" aria-hidden="true">
                        <FolderPlus />
                      </span>
                      <span className="project-launcher-strip-text">
                        <strong>浏览本机文件夹…</strong>
                      </span>
                      <span className="project-launcher-strip-cta">
                        <span>选择</span>
                        <ArrowRight aria-hidden="true" />
                      </span>
                    </button>

                    {recentLocalWorkspaces.length > 0 && (
                      <div className="project-launcher-group">
                        <div className="project-launcher-group-head">
                          <span>已有项目</span>
                          <span>{workspaces.length}</span>
                        </div>
                        <div className="project-launcher-rows">
                          {recentLocalWorkspaces.map((item) => {
                            const isCurrent = item.cwd === activeWorkspace;
                            return (
                              <button
                                key={item.cwd}
                                type="button"
                                className={`project-launcher-row${isCurrent ? ' is-current' : ''}`}
                                onClick={() => {
                                  void dismiss(() => {
                                    onClose();
                                    onSelectLocalWorkspace(item.cwd);
                                  });
                                }}
                              >
                                <Folder className="project-launcher-row-icon" aria-hidden="true" />
                                <span className="project-launcher-row-main">
                                  <span className="project-launcher-row-name" title={item.cwd}>{item.name}</span>
                                  {isCurrent && <span className="project-launcher-row-badge">当前</span>}
                                </span>
                                {parentFolderSummary(item.cwd) && (
                                  <span className="project-launcher-row-path" title={item.cwd}>
                                    {parentFolderSummary(item.cwd)}
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </>
                ) : selectedHost ? (
                  <>
                    {/* Unified Spotlight Path Bar */}
                    <div className="project-launcher-path-bar">
                      <FolderOpen className="project-launcher-path-icon" aria-hidden="true" />
                      <input
                        ref={pathInputRef}
                        type="text"
                        placeholder="输入服务器目录路径，例如 /data/project"
                        value={remotePath}
                        onChange={(event) => {
                          setRemotePath(event.target.value);
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') {
                            event.preventDefault();
                            void handleOpenRemotePath();
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="project-launcher-path-submit"
                        disabled={bindBusy || !remotePath.trim()}
                        onClick={() => { void handleOpenRemotePath(); }}
                      >
                        <span>{bindBusy ? '打开中…' : '打开目录'}</span>
                        <CornerDownLeft aria-hidden="true" />
                      </button>
                    </div>

                    {/* Quick Remote Actions Row */}
                    <div className="project-launcher-remote-bar">
                      <button
                        type="button"
                        className="project-launcher-quick-btn"
                        onClick={() => {
                          void dismiss(() => {
                            onClose();
                            onOpenRemoteTerminal(selectedHost);
                          });
                        }}
                      >
                        <TerminalIcon aria-hidden="true" />
                        <span>打开远程终端</span>
                      </button>

                      {selectedHostClis.length > 0 && (
                        <div className="project-launcher-cli-strip" aria-label="已检测到工具">
                          {selectedHostClis.map((cli) => (
                            <span key={cli.name} className="project-launcher-cli-dot-tag">
                              {cliDisplayMeta(cli.name).label}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Saved Remote Folders */}
                    <div className="project-launcher-group">
                      <div className="project-launcher-group-head">
                        <span>已保存的远程文件夹</span>
                        {hostWorkspaces && <span>{hostWorkspaces.length}</span>}
                      </div>

                      {hostWorkspaces === null ? (
                        <LoadingState variant="section">正在读取远程目录…</LoadingState>
                      ) : hostWorkspaces.length === 0 ? (
                        <p className="project-launcher-quiet-note">
                          在上方输入目录回车即可打开。
                        </p>
                      ) : (
                        <div className="project-launcher-rows">
                          {hostWorkspaces.map((ws) => (
                            <button
                              key={ws.id}
                              type="button"
                              className="project-launcher-row"
                              onClick={() => {
                                void dismiss(() => {
                                  onClose();
                                  onOpenRemoteWorkspace(ws);
                                });
                              }}
                            >
                              <FolderOpen className="project-launcher-row-icon" aria-hidden="true" />
                              <span className="project-launcher-row-main">
                                <span className="project-launcher-row-name">{ws.name}</span>
                              </span>
                              <span className="project-launcher-row-path">{ws.remotePath}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </>
                ) : (
                  <div className="project-launcher-empty-stage">
                    <div className="project-launcher-empty-art" aria-hidden="true">
                      <RemoteHostsEmptyVisual />
                    </div>
                    <h4>暂无远程主机</h4>
                    <p>添加服务器或导入本机 SSH 配置即可直接连接。</p>
                    <div className="project-launcher-empty-cta">
                      <button
                        type="button"
                        className="project-launcher-path-submit"
                        onClick={() => setAddHostOpen(true)}
                      >
                        <Plus aria-hidden="true" />
                        <span>添加远程主机</span>
                      </button>
                      <button
                        type="button"
                        className="project-launcher-quick-btn"
                        onClick={() => setImportOpen(true)}
                      >
                        <FileDown aria-hidden="true" />
                        <span>导入本机 SSH 配置</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </section>
          </div>
        </div>
      </dialog>

      {addHostOpen && (
        <Suspense fallback={null}>
          <RemoteHostEditor
            hosts={hosts || []}
            platform={platform}
            onClose={() => setAddHostOpen(false)}
            onSaved={(saved, shouldProbe) => {
              setAddHostOpen(false);
              setHosts((prev) => (prev ? [...prev, saved] : [saved]));
              setSelectedTarget(saved.id);
              toast(`已添加主机 ${saved.name}`, 'success');
              if (shouldProbe) {
                void window.piApi.remoteHostProbe({ id: saved.id }).then((res) => {
                  if (res.host) {
                    setHosts((prev) => (prev ? prev.map((item) => (item.id === res.host!.id ? res.host! : item)) : prev));
                  }
                }).catch(() => { /* ignore background probe errors */ });
              }
            }}
          />
        </Suspense>
      )}

      {importOpen && (
        <Suspense fallback={null}>
          <SshConfigImportDialog
            onClose={() => setImportOpen(false)}
            onImported={({ imported, skipped }) => {
              setImportOpen(false);
              void loadHosts();
              if (imported[0]) setSelectedTarget(imported[0].id);
              toast(
                skipped > 0
                  ? `已导入 ${imported.length} 台主机，跳过 ${skipped} 项重复条目`
                  : `已导入 ${imported.length} 台主机`,
                'success',
              );
            }}
          />
        </Suspense>
      )}
    </>
  );
}

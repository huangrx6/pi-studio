import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  ArrowRight,
  Copy,
  FileDown,
  Globe,
  Laptop,
  Pencil,
  Play,
  Plus,
  Server,
  ShieldCheck,
  Square,
  Trash2,
} from 'lucide-react';
import { SettingsEmptyState } from '../../shared/settings/SettingsEmptyState';
import { LoadingState } from '../../shared/ui/LoadingState';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { errorText } from '../../shared/lib/error-text';
import type {
  RemoteHost,
  RemoteHostFingerprintChallenge,
  RemoteTunnel,
} from '../../types/remote-hosts';
import { RemoteTunnelEditor } from './RemoteTunnelEditor';
import { FingerprintConfirmDialog } from './FingerprintConfirmDialog';
import { RemoteHeroSculpture, RemoteStageFrame, RemoteWorkspaceShell } from './RemoteHostsStage';

export function RemoteTunnelsView({
  hosts,
  fixedHostId,
  compact = false,
  onHostUpdated,
  onAddHost,
  onImportSsh,
  onRequestCreate,
}: {
  hosts: RemoteHost[];
  fixedHostId?: string;
  compact?: boolean;
  onHostUpdated?: (host: RemoteHost) => void;
  onAddHost?: () => void;
  onImportSsh?: () => void;
  onRequestCreate?: () => void;
}) {
  const [tunnels, setTunnels] = useState<RemoteTunnel[] | null>(null);
  const [busyIds, setBusyIds] = useState<Set<string>>(() => new Set());
  const [hoveredTunnelId, setHoveredTunnelId] = useState<string | null>(null);
  const [hoveredHostKey, setHoveredHostKey] = useState<string | null>(null);
  const [editorState, setEditorState] = useState<{ open: boolean; tunnel?: RemoteTunnel }>({ open: false });
  const [challengeState, setChallengeState] = useState<{
    challenge: RemoteHostFingerprintChallenge;
    tunnelId: string;
  } | null>(null);
  const confirm = useActionConfirmation();
  const toast = useSettingsToast();

  const loadTunnels = useCallback(async () => {
    try {
      const list = await window.piApi.remoteTunnelsList(fixedHostId);
      setTunnels(list);
    } catch (cause) {
      toast(errorText(cause), 'error');
    }
  }, [fixedHostId, toast]);

  useEffect(() => {
    void loadTunnels();
  }, [loadTunnels]);

  const upsertTunnel = useCallback((next: RemoteTunnel) => {
    setTunnels((prev) => {
      if (!prev) return [next];
      const idx = prev.findIndex((item) => item.id === next.id);
      if (idx === -1) return [...prev, next];
      const copy = [...prev];
      copy[idx] = next;
      return copy;
    });
  }, []);

  const startTunnel = useCallback(async (tunnelId: string) => {
    setBusyIds((prev) => new Set(prev).add(tunnelId));
    try {
      const res = await window.piApi.remoteTunnelStart(tunnelId);
      if (res.tunnel) upsertTunnel(res.tunnel);
      if (res.ok) {
        const port = res.tunnel.boundPort ?? res.tunnel.localPort;
        toast(`端口映射已开启：${res.tunnel.localHost}:${port}`, 'success');
      } else if (res.challenge) {
        setChallengeState({ challenge: res.challenge, tunnelId });
      } else {
        toast(res.message || '开启端口映射失败', 'error');
      }
    } catch (cause) {
      toast(errorText(cause), 'error');
    } finally {
      setBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(tunnelId);
        return next;
      });
    }
  }, [toast, upsertTunnel]);

  const stopTunnel = useCallback(async (tunnelId: string) => {
    setBusyIds((prev) => new Set(prev).add(tunnelId));
    try {
      const updated = await window.piApi.remoteTunnelStop(tunnelId);
      if (updated) upsertTunnel(updated);
      toast('端口映射已关闭', 'info');
    } catch (cause) {
      toast(errorText(cause), 'error');
    } finally {
      setBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(tunnelId);
        return next;
      });
    }
  }, [toast, upsertTunnel]);

  const handleDelete = useCallback(async (tunnel: RemoteTunnel) => {
    const ok = await confirm.confirm({
      title: `删除端口映射「${tunnel.name}」？`,
      description: `删除后会立即关闭本机访问入口（${tunnel.localHost}:${tunnel.boundPort ?? tunnel.localPort}）。`,
      confirmLabel: '删除映射',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await window.piApi.remoteTunnelDelete(tunnel.id);
      setTunnels((prev) => (prev ? prev.filter((item) => item.id !== tunnel.id) : prev));
      toast(`已删除端口映射 ${tunnel.name}`, 'success');
    } catch (cause) {
      toast(errorText(cause), 'error');
    }
  }, [confirm, toast]);

  const openInBrowser = useCallback(async (tunnel: RemoteTunnel) => {
    const port = tunnel.boundPort ?? tunnel.localPort;
    const hostPart = tunnel.localHost.includes(':') ? `[${tunnel.localHost}]` : tunnel.localHost;
    try {
      await window.piApi.openToolWindow({
        kind: 'browser',
        url: `http://${hostPart}:${port}`,
      });
    } catch (cause) {
      toast(errorText(cause), 'error');
    }
  }, [toast]);

  const copyLocalAddress = useCallback((tunnel: RemoteTunnel) => {
    const port = tunnel.boundPort ?? tunnel.localPort;
    const hostPart = tunnel.localHost.includes(':') ? `[${tunnel.localHost}]` : tunnel.localHost;
    const addr = `${hostPart}:${port}`;
    void navigator.clipboard?.writeText(addr).then(() => {
      toast(`已复制本机地址 ${addr}`, 'success');
    }).catch(() => {});
  }, [toast]);

  const handleCreate = () => {
    if (onRequestCreate) {
      onRequestCreate();
    } else {
      setEditorState({ open: true });
    }
  };

  const targetHostGroups = useMemo(() => {
    const map = new Map<string, { key: string; hostName: string; items: RemoteTunnel[] }>();
    for (const tunnel of tunnels || []) {
      const key = tunnel.hostId || tunnel.hostName || tunnel.id;
      const existing = map.get(key);
      if (existing) {
        existing.items.push(tunnel);
      } else {
        map.set(key, {
          key,
          hostName: tunnel.hostName || '远程主机',
          items: [tunnel],
        });
      }
    }
    return [...map.values()];
  }, [tunnels]);

  if (tunnels === null) {
    return (
      <div className={compact ? undefined : 'rh-loading-center'}>
        <LoadingState variant="section">正在读取端口映射列表…</LoadingState>
      </div>
    );
  }

  const runningCount = tunnels.filter((t) => t.status === 'running').length;

  const dialogs = (
    <>
      {editorState.open && (
        <RemoteTunnelEditor
          tunnel={editorState.tunnel}
          hosts={hosts}
          fixedHostId={fixedHostId}
          onClose={() => setEditorState({ open: false })}
          onSaved={(saved, shouldStart) => {
            upsertTunnel(saved);
            setEditorState({ open: false });
            toast(`已保存端口映射 ${saved.name}`, 'success');
            if (shouldStart) void startTunnel(saved.id);
          }}
        />
      )}

      {challengeState && (
        <FingerprintConfirmDialog
          challenge={challengeState.challenge}
          onClose={() => setChallengeState(null)}
          onConfirmed={(updatedHost) => {
            onHostUpdated?.(updatedHost);
            const targetTunnelId = challengeState.tunnelId;
            setChallengeState(null);
            void startTunnel(targetTunnelId);
          }}
        />
      )}

      {confirm.dialog}
    </>
  );

  if (!compact && tunnels.length === 0) {
    return (
      <>
        <RemoteStageFrame
          sectionLabel="端口映射 · SSH 本地隧道"
          footLeft={
            <span className="rh-foot-note">
              <ShieldCheck aria-hidden="true" />
              <span>仅监听本机回环，不向公网暴露任何端口</span>
            </span>
          }
          footRight={
            <span className="rh-foot-note">
              {hosts.length > 0 ? `当前可用 ${hosts.length} 台远程主机` : '支持网页后台、数据库与内部 API 转发'}
            </span>
          }
        >
          {/* Distinct Top-Copy + Full-Width Optical Bridge Showcase */}
          <section className="rh-tunnel-showcase">
            <div className="rh-hero-copy">
              <h1 className="rh-stage-title">把服务器内部端口安全映射至本机</h1>
              <p className="rh-stage-sub">仅监听本机回环访问，内部网页后台与数据库即开即用</p>
            </div>

            <div className="rh-stage-actions">
              {hosts.length > 0 ? (
                <button type="button" className="rh-cta-primary" onClick={handleCreate}>
                  <Plus aria-hidden="true" />
                  <span>新建端口映射</span>
                  <ArrowRight aria-hidden="true" />
                </button>
              ) : onAddHost ? (
                <>
                  <button type="button" className="rh-cta-primary" onClick={onAddHost}>
                    <Plus aria-hidden="true" />
                    <span>先添加远程主机</span>
                    <ArrowRight aria-hidden="true" />
                  </button>
                  {onImportSsh && (
                    <button type="button" className="rh-cta-glass" onClick={onImportSsh}>
                      <FileDown aria-hidden="true" />
                      <span>导入 SSH 配置</span>
                    </button>
                  )}
                </>
              ) : null}
            </div>

            <div className="rh-bridge-visual" aria-hidden="true">
              <RemoteHeroSculpture art="tunnels" className="rh-sculpture-bridge" />
              <div className="rh-bridge-caption">
                <Laptop />
                <code>127.0.0.1:5432</code>
                <ArrowLeftRight className="rh-bridge-caption-arrow" />
                <Server />
                <code>10.0.0.8:5432</code>
              </div>
            </div>
          </section>
        </RemoteStageFrame>
        {dialogs}
      </>
    );
  }

  const erroredTunnels = tunnels.filter((t) => t.lastError && t.status !== 'running');
  const topoViewHeight = Math.max(92, Math.max(tunnels.length, targetHostGroups.length) * 86);
  const topoCurves = tunnels.map((tunnel, leftIdx) => {
    const hostKey = tunnel.hostId || tunnel.hostName || tunnel.id;
    const rightIdx = Math.max(0, targetHostGroups.findIndex((g) => g.key === hostKey));
    const y1 = ((leftIdx + 0.5) / Math.max(1, tunnels.length)) * topoViewHeight;
    const y2 = ((rightIdx + 0.5) / Math.max(1, targetHostGroups.length)) * topoViewHeight;
    const statusClass = tunnel.status === 'running' ? 'reachable' : tunnel.status === 'error' ? 'unreachable' : 'unknown';
    const highlighted = hoveredTunnelId === tunnel.id || hoveredHostKey === hostKey;
    return {
      id: tunnel.id,
      hostKey,
      y1,
      y2,
      statusClass,
      running: tunnel.status === 'running',
      highlighted,
      path: `M 0 ${y1} C 82 ${y1}, 98 ${y2}, 180 ${y2}`,
    };
  });

  const pipelineListNode = (
    <section className="rh-topo-frame" aria-label="端口映射节点拓扑流">
      <div className="rh-topo-head" aria-hidden="true">
        <span>本机入口 · LOCALHOST ({tunnels.length})</span>
        <span>SSH 加密隧道流{runningCount > 0 ? ` · ${runningCount} 条活跃` : ''}</span>
        <span>远端目标 · REMOTE ({targetHostGroups.length})</span>
      </div>

      <div className="rh-topo-stage">
        {/* Left Column: Compact Symmetric Local Entrypoint Nodes */}
        <div className="rh-topo-col rh-topo-left">
          {tunnels.map((tunnel) => {
            const busy = busyIds.has(tunnel.id);
            const running = tunnel.status === 'running';
            const statusClass = running ? 'reachable' : tunnel.status === 'error' ? 'unreachable' : 'unknown';
            const displayLocalPort = tunnel.boundPort ?? (tunnel.localPort === 0 ? '自动' : tunnel.localPort);
            const hostKey = tunnel.hostId || tunnel.hostName || tunnel.id;
            const active = hoveredTunnelId === tunnel.id || hoveredHostKey === hostKey;
            return (
              <article
                key={tunnel.id}
                className={`rh-topo-node is-${statusClass}${active ? ' is-highlight' : ''}`}
                title={tunnel.lastError && !running ? tunnel.lastError : undefined}
                onMouseEnter={() => setHoveredTunnelId(tunnel.id)}
                onMouseLeave={() => setHoveredTunnelId(null)}
              >
                <div className="rh-topo-node-top">
                  <div className="rh-topo-node-title">
                    <span className={`rh-fleet-dot is-${statusClass}`} aria-hidden="true" />
                    <strong>{tunnel.name}</strong>
                    {tunnel.status === 'error' && (
                      <span className="rh-status-pill is-unreachable">异常</span>
                    )}
                  </div>
                  <div className="rh-row-actions">
                    {running && (
                      <button
                        type="button"
                        className="rh-icon-btn"
                        title="在工具面板浏览器中打开"
                        aria-label={`在浏览器打开 ${tunnel.name}`}
                        onClick={() => { void openInBrowser(tunnel); }}
                      >
                        <Globe aria-hidden="true" />
                      </button>
                    )}
                    <button
                      type="button"
                      className="rh-icon-btn"
                      title="编辑映射"
                      aria-label={`编辑 ${tunnel.name}`}
                      disabled={busy}
                      onClick={() => setEditorState({ open: true, tunnel })}
                    >
                      <Pencil aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="rh-icon-btn is-danger"
                      title="删除映射"
                      aria-label={`删除 ${tunnel.name}`}
                      disabled={busy}
                      onClick={() => { void handleDelete(tunnel); }}
                    >
                      <Trash2 aria-hidden="true" />
                    </button>
                  </div>
                </div>

                <div className="rh-topo-node-mid">
                  <button
                    type="button"
                    className="rh-topo-copy-addr"
                    title="点击复制本机访问地址"
                    onClick={() => copyLocalAddress(tunnel)}
                  >
                    <Laptop aria-hidden="true" />
                    <code>{tunnel.localHost}:{displayLocalPort}</code>
                    <Copy className="rh-rail-copy" aria-hidden="true" />
                  </button>

                  <button
                    type="button"
                    className={`rh-pill-btn${running ? ' is-live' : ''}`}
                    disabled={busy}
                    onClick={() => { void (running ? stopTunnel(tunnel.id) : startTunnel(tunnel.id)); }}
                  >
                    {running ? <Square aria-hidden="true" /> : <Play aria-hidden="true" />}
                    <span>{running ? '停止' : '开启'}</span>
                  </button>
                </div>

                <span className={`rh-topo-pin is-right is-${statusClass}`} aria-hidden="true" />
              </article>
            );
          })}
        </div>

        {/* Center Column: Dynamic Bezier Flow Curves */}
        <div className="rh-topo-wires" aria-hidden="true">
          <svg
            className="rh-topo-svg"
            viewBox={`0 0 180 ${topoViewHeight}`}
            preserveAspectRatio="none"
          >
            {topoCurves.map((curve) => (
              <g key={curve.id}>
                <path
                  d={curve.path}
                  className={`rh-topo-curve is-${curve.statusClass}${curve.highlighted ? ' is-highlight' : ''}`}
                  vectorEffect="non-scaling-stroke"
                />
                {curve.running && (
                  <path
                    d={curve.path}
                    className="rh-topo-curve-flow"
                    vectorEffect="non-scaling-stroke"
                  />
                )}
              </g>
            ))}
          </svg>
        </div>

        {/* Right Column: Symmetric Grouped Remote Host Target Nodes */}
        <div className="rh-topo-col rh-topo-right">
          {targetHostGroups.map((group) => {
            const anyLive = group.items.some((t) => t.status === 'running');
            const anyErr = !anyLive && group.items.some((t) => t.status === 'error');
            const groupStatus = anyLive ? 'reachable' : anyErr ? 'unreachable' : 'unknown';
            const totalConns = group.items.reduce((acc, t) => acc + (t.activeConnections || 0), 0);
            const active = hoveredHostKey === group.key
              || group.items.some((t) => t.id === hoveredTunnelId);
            return (
              <article
                key={group.key}
                className={`rh-topo-node rh-topo-target is-${groupStatus}${active ? ' is-highlight' : ''}`}
                onMouseEnter={() => setHoveredHostKey(group.key)}
                onMouseLeave={() => setHoveredHostKey(null)}
              >
                <span className={`rh-topo-pin is-left is-${groupStatus}`} aria-hidden="true" />

                <div className="rh-topo-node-top">
                  <div className="rh-topo-node-title">
                    <Server aria-hidden="true" />
                    <strong>{group.hostName}</strong>
                  </div>
                  <span className={`rh-status-pill is-${groupStatus}`}>
                    {anyLive
                      ? (totalConns > 0 ? `${totalConns} 连接` : '转发中')
                      : anyErr
                        ? '异常'
                        : '待命'}
                  </span>
                </div>

                <ul className="rh-topo-target-ports">
                  {group.items.map((t) => {
                    const live = t.status === 'running';
                    const st = live ? 'reachable' : t.status === 'error' ? 'unreachable' : 'unknown';
                    return (
                      <li
                        key={t.id}
                        className={hoveredTunnelId === t.id ? 'is-highlight' : undefined}
                        onMouseEnter={() => setHoveredTunnelId(t.id)}
                        onMouseLeave={() => setHoveredTunnelId(null)}
                      >
                        <span className={`rh-fleet-dot is-${st}`} aria-hidden="true" />
                        <code>{t.remoteHost}:{t.remotePort}</code>
                        <span className="rh-topo-port-name">{t.name}</span>
                      </li>
                    );
                  })}
                </ul>
              </article>
            );
          })}
        </div>
      </div>

      {erroredTunnels.length > 0 && (
        <div className="rh-topo-alerts" role="alert">
          {erroredTunnels.map((t) => (
            <div key={t.id} className="rh-topo-alert-line">
              <strong>{t.name}</strong>
              <span>{t.lastError}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );

  const compactListNode = (
    <section className="remote-card-list" aria-label="端口映射列表">
      <ul>
        {tunnels.map((tunnel) => {
          const busy = busyIds.has(tunnel.id);
          const running = tunnel.status === 'running';
          const statusClass = running ? 'reachable' : tunnel.status === 'error' ? 'unreachable' : 'unknown';
          const displayLocalPort = tunnel.boundPort ?? (tunnel.localPort === 0 ? '自动' : tunnel.localPort);
          return (
            <li key={tunnel.id} className="remote-host-row">
              <div className="remote-tunnel-main">
                <div className="remote-host-head">
                  <span className={`remote-status-dot is-${statusClass}`} aria-hidden="true" />
                  <strong>{tunnel.name}</strong>
                  {!fixedHostId && tunnel.hostName && (
                    <span className="remote-host-badge is-muted">{tunnel.hostName}</span>
                  )}
                  <span className={`rh-status-pill is-${statusClass}`}>
                    {running
                      ? `运行中${tunnel.activeConnections > 0 ? ` · ${tunnel.activeConnections} 连接` : ''}`
                      : tunnel.status === 'error'
                        ? '已停止（异常）'
                        : '已停止'}
                  </span>
                </div>

                <div className="remote-tunnel-capsule">
                  <button
                    type="button"
                    className="remote-tunnel-endpoint is-local"
                    title="点击复制本机访问地址"
                    onClick={() => copyLocalAddress(tunnel)}
                  >
                    <Laptop aria-hidden="true" />
                    <code>{tunnel.localHost}:{displayLocalPort}</code>
                    <Copy className="remote-tunnel-copy-icon" aria-hidden="true" />
                  </button>
                  <span className={`remote-tunnel-bridge${running ? ' is-live' : ''}`} aria-hidden="true">
                    <ArrowLeftRight />
                  </span>
                  <span className="remote-tunnel-endpoint">
                    <Server aria-hidden="true" />
                    <code>{tunnel.remoteHost}:{tunnel.remotePort}</code>
                  </span>
                </div>

                {tunnel.lastError && !running && (
                  <span className="remote-field-error">{tunnel.lastError}</span>
                )}
              </div>

              <div className="remote-host-actions">
                {running && (
                  <button
                    type="button"
                    className="icon-button"
                    title="在工具面板浏览器中打开"
                    aria-label={`在浏览器打开 ${tunnel.name}`}
                    onClick={() => { void openInBrowser(tunnel); }}
                  >
                    <Globe aria-hidden="true" />
                  </button>
                )}
                <button
                  type="button"
                  className="icon-button"
                  title={running ? '关闭映射' : '开启映射'}
                  aria-label={running ? `关闭 ${tunnel.name}` : `开启 ${tunnel.name}`}
                  disabled={busy}
                  onClick={() => { void (running ? stopTunnel(tunnel.id) : startTunnel(tunnel.id)); }}
                >
                  {running ? <Square aria-hidden="true" /> : <Play aria-hidden="true" />}
                </button>
                <button
                  type="button"
                  className="icon-button"
                  title="编辑映射"
                  aria-label={`编辑 ${tunnel.name}`}
                  disabled={busy}
                  onClick={() => setEditorState({ open: true, tunnel })}
                >
                  <Pencil aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="icon-button"
                  title="删除映射"
                  aria-label={`删除 ${tunnel.name}`}
                  disabled={busy}
                  onClick={() => { void handleDelete(tunnel); }}
                >
                  <Trash2 aria-hidden="true" />
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );

  if (!compact) {
    return (
      <>
        <RemoteWorkspaceShell
          art="tunnels"
          showAmbient={false}
          title="端口映射"
          count={tunnels.length}
          subtitle="将远程服务器内部网页、面板或数据库通过 SSH 安全映射至本机访问"
          actions={
            <button
              type="button"
              className="rh-cta-primary rh-cta-sm"
              disabled={hosts.length === 0}
              onClick={handleCreate}
            >
              <Plus aria-hidden="true" />
              <span>新建映射</span>
            </button>
          }
          footer={
            <>
              <span>共 {tunnels.length} 条映射 · {runningCount} 条运行中</span>
              <span>点击左侧本机地址即可一键复制</span>
            </>
          }
        >
          {pipelineListNode}
        </RemoteWorkspaceShell>
        {dialogs}
      </>
    );
  }

  return (
    <div className="remote-tunnels-view is-compact">
      <div className="remote-tunnels-inline-header">
        <span>端口映射（仅限本机安全访问服务器内部服务）</span>
        <button
          type="button"
          className="settings-outline"
          disabled={hosts.length === 0}
          onClick={handleCreate}
        >
          <Plus aria-hidden="true" /> 新建映射
        </button>
      </div>

      {tunnels.length === 0 ? (
        <SettingsEmptyState
          variant="inline"
          title="还没有配置端口映射"
          description="将服务器内部运行的网页、管理后台或数据库映射到本机，打开浏览器就能安全访问。"
          actions={hosts.length > 0 ? (
            <button
              type="button"
              className="settings-save"
              onClick={handleCreate}
            >
              <Plus aria-hidden="true" /> 新建映射
            </button>
          ) : undefined}
        />
      ) : compactListNode}

      {dialogs}
    </div>
  );
}

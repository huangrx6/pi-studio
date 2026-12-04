import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  Ellipsis,
  FileDown,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Terminal as TerminalIcon,
  Trash2,
  X,
} from 'lucide-react';
import { ShellHeader } from '../../shell/layout/ShellLayout';
import { SettingsEmptyState } from '../../shared/settings/SettingsEmptyState';
import { SearchEmptyArt } from '../../shell/session/SessionEmptyArt';
import { ActionMenu, type MenuAction } from '../../shared/ui/ActionMenu';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { LoadingState } from '../../shared/ui/LoadingState';
import { Select } from '../../shared/ui/Select';
import { errorText } from '../../shared/lib/error-text';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import type {
  RemoteHost,
  RemoteHostFingerprintChallenge,
} from '../../types/remote-hosts';
import {
  cliDisplayMeta,
  cliDisplayTitle,
  countHostStatuses,
  filterRemoteHosts,
  formatHardwareSummary,
  formatHostEndpoint,
  hostStatusLabel,
  REMOTE_HOST_RISK_OPTIONS,
  REMOTE_HOST_STATUS_FILTERS,
  riskTierLabel,
  visibleCliBadges,
  type RemoteHostRiskFilter,
  type RemoteHostStatusFilter,
} from './remote-hosts-model';
import { RemoteHostEditor } from './RemoteHostEditor';
import { RemoteHostDrawer } from './RemoteHostDrawer';
import { SshConfigImportDialog } from './SshConfigImportDialog';
import { FingerprintConfirmDialog } from './FingerprintConfirmDialog';
import { RemoteTunnelsView } from './RemoteTunnelsView';
import { RemoteTunnelEditor } from './RemoteTunnelEditor';
import { RemoteWorkspacesView } from './RemoteWorkspacesView';
import { RemoteWorkspaceEditor } from './RemoteWorkspaceEditor';
import { RemotePlacementsView } from './RemotePlacementsView';
import { RemotePlacementLaunchDialog } from './RemotePlacementLaunchDialog';
import { RemoteHeroSculpture, RemoteStageFrame, RemoteWorkspaceShell } from './RemoteHostsStage';
import { useVisualStyle } from '../../shared/lib/visual-style';
import { deleteHostCover, resolveHostCoverUrls, useHostCoverMap } from './host-covers';
import type { HostsView } from '../../shell/layout/app-shell-config';
import './styles/remote-hosts.css';

export function RemoteHostsCanvas({
  view = 'list',
  onExpandSidebar,
}: {
  view?: HostsView;
  onExpandSidebar?: () => void;
}) {
  const [hosts, setHosts] = useState<RemoteHost[] | null>(null);
  const [platform, setPlatform] = useState<string>(() => window.piApi.platform || 'darwin');
  const [loadError, setLoadError] = useState('');
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<RemoteHostStatusFilter>('all');
  const [riskFilter, setRiskFilter] = useState<RemoteHostRiskFilter>('all');
  const [editorState, setEditorState] = useState<{ open: boolean; host?: RemoteHost }>({ open: false });
  const [tunnelCreateOpen, setTunnelCreateOpen] = useState(false);
  const [tunnelsRefreshKey, setTunnelsRefreshKey] = useState(0);
  const [workspaceCreateOpen, setWorkspaceCreateOpen] = useState(false);
  const [workspacesRefreshKey, setWorkspacesRefreshKey] = useState(0);
  const [placementLaunchOpen, setPlacementLaunchOpen] = useState(false);
  const [placementsRefreshKey, setPlacementsRefreshKey] = useState(0);
  const [importOpen, setImportOpen] = useState(false);
  const [drawerHostId, setDrawerHostId] = useState<string | null>(null);
  const [probingIds, setProbingIds] = useState<Set<string>>(() => new Set());
  const [challengeState, setChallengeState] = useState<{
    challenge: RemoteHostFingerprintChallenge;
    targetHostId: string;
    tunnelId?: string;
    retryAction: 'probe' | 'terminal' | 'tunnel';
  } | null>(null);
  const [menu, setMenu] = useState<{ host: RemoteHost; anchor: HTMLElement } | null>(null);
  const coverMap = useHostCoverMap();
  const visualStyle = useVisualStyle();
  const confirm = useActionConfirmation();
  const toast = useSettingsToast();

  const loadHosts = useCallback(async () => {
    try {
      const res = await window.piApi.remoteHostsList();
      setHosts(res.hosts);
      if (res.platform) setPlatform(res.platform);
      setLoadError('');
    } catch (cause) {
      setLoadError(errorText(cause));
    }
  }, []);

  useEffect(() => {
    void loadHosts();
  }, [loadHosts]);

  const upsertHost = useCallback((next: RemoteHost) => {
    setHosts((prev) => {
      if (!prev) return [next];
      const idx = prev.findIndex((item) => item.id === next.id);
      if (idx === -1) return [...prev, next];
      const copy = [...prev];
      copy[idx] = next;
      return copy;
    });
  }, []);

  const openSshTerminal = useCallback(async (host: RemoteHost) => {
    try {
      await window.piApi.openToolWindow({
        kind: 'terminal',
        remoteHostId: host.id,
        title: host.name,
      });
    } catch (cause) {
      toast(errorText(cause), 'error');
    }
  }, [toast]);

  const probeHost = useCallback(async (host: RemoteHost) => {
    setProbingIds((prev) => new Set(prev).add(host.id));
    try {
      const res = await window.piApi.remoteHostProbe({ id: host.id });
      if (res.host) upsertHost(res.host);
      if (res.ok) {
        toast(`已连上 ${host.name}（延迟 ${res.latencyMs} ms）`, 'success');
      } else if (res.challenge) {
        setChallengeState({ challenge: res.challenge, targetHostId: host.id, retryAction: 'probe' });
      } else {
        toast(res.message || '连接测试失败', 'error');
      }
    } catch (cause) {
      toast(errorText(cause), 'error');
    } finally {
      setProbingIds((prev) => {
        const next = new Set(prev);
        next.delete(host.id);
        return next;
      });
    }
  }, [toast, upsertHost]);

  const handleDelete = useCallback(async (host: RemoteHost) => {
    const ok = await confirm.confirm({
      title: `删除远程主机「${host.name}」？`,
      description: `会同时清除这台主机保存的密码和密钥，并关闭已打开的远程终端（${formatHostEndpoint(host)}）。不会影响服务器本身。`,
      confirmLabel: '删除主机',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await window.piApi.remoteHostDelete(host.id);
      void deleteHostCover(host.id);
      setHosts((prev) => (prev ? prev.filter((item) => item.id !== host.id) : prev));
      setDrawerHostId((prev) => (prev === host.id ? null : prev));
      toast(`已删除主机 ${host.name}`, 'success');
    } catch (cause) {
      toast(errorText(cause), 'error');
    }
  }, [confirm, toast]);

  const counts = useMemo(() => countHostStatuses(hosts || []), [hosts]);
  const filtered = useMemo(
    () => filterRemoteHosts(hosts || [], { query, status: statusFilter, risk: riskFilter }),
    [hosts, query, statusFilter, riskFilter],
  );

  const drawerIndex = drawerHostId ? filtered.findIndex((item) => item.id === drawerHostId) : -1;
  const drawerHost = drawerIndex >= 0
    ? filtered[drawerIndex]
    : drawerHostId
      ? (hosts || []).find((item) => item.id === drawerHostId) || null
      : null;

  const menuItems: MenuAction[] = menu ? [
    {
      id: 'terminal',
      label: '打开命令行终端',
      icon: TerminalIcon,
      run: () => { void openSshTerminal(menu.host); },
    },
    {
      id: 'probe',
      label: '测试连接与环境',
      icon: RefreshCw,
      disabled: probingIds.has(menu.host.id),
      run: () => { void probeHost(menu.host); },
    },
    {
      id: 'edit',
      label: '编辑主机',
      icon: Pencil,
      run: () => setEditorState({ open: true, host: menu.host }),
    },
    {
      id: 'delete',
      label: '删除主机',
      icon: Trash2,
      destructive: true,
      dividerBefore: true,
      run: () => { void handleDelete(menu.host); },
    },
  ] : [];

  const riskOptions = useMemo(() => [
    { value: 'all', label: '全部环境类型' },
    ...REMOTE_HOST_RISK_OPTIONS.map((item) => ({ value: item.value, label: item.label })),
  ], []);

  const hostNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of hosts || []) map.set(item.id, item.name);
    return map;
  }, [hosts]);

  const hasFilters = Boolean(query.trim()) || statusFilter !== 'all' || riskFilter !== 'all';
  const isTunnelsView = view === 'tunnels';
  const isWorkspacesView = view === 'workspaces';
  const isPlacementsView = view === 'placements';
  const headerTitle = isTunnelsView
    ? '端口映射'
    : isWorkspacesView
      ? '远程文件'
      : isPlacementsView
        ? '后台任务'
        : '远程主机';

  return (
    <>
      <ShellHeader className="chat-header main-app-header" onExpandSidebar={onExpandSidebar}>
        <span className="main-app-title">{headerTitle}</span>
      </ShellHeader>
      <main className="main shell-canvas remote-hosts-canvas rh-canvas" aria-label={headerTitle}>
        <div className="remote-hosts-scroll rh-canvas-scroll">
          {isPlacementsView ? (
            hosts === null ? (
              <div className="rh-loading-center">
                <LoadingState variant="section">正在读取远程主机…</LoadingState>
              </div>
            ) : (
              <RemotePlacementsView
                key={placementsRefreshKey}
                hosts={hosts}
                onHostUpdated={upsertHost}
                onAddHost={() => setEditorState({ open: true })}
                onImportSsh={() => setImportOpen(true)}
                onRequestCreate={() => setPlacementLaunchOpen(true)}
              />
            )
          ) : isWorkspacesView ? (
            hosts === null ? (
              <div className="rh-loading-center">
                <LoadingState variant="section">正在读取远程主机…</LoadingState>
              </div>
            ) : (
              <RemoteWorkspacesView
                key={workspacesRefreshKey}
                hosts={hosts}
                onHostUpdated={upsertHost}
                onAddHost={() => setEditorState({ open: true })}
                onImportSsh={() => setImportOpen(true)}
                onRequestCreate={() => setWorkspaceCreateOpen(true)}
                onOpenHostTerminal={(targetHostId) => {
                  const matched = hosts.find((item) => item.id === targetHostId);
                  if (matched) void openSshTerminal(matched);
                }}
              />
            )
          ) : isTunnelsView ? (
            hosts === null ? (
              <div className="rh-loading-center">
                <LoadingState variant="section">正在读取远程主机…</LoadingState>
              </div>
            ) : (
              <RemoteTunnelsView
                key={tunnelsRefreshKey}
                hosts={hosts}
                onHostUpdated={upsertHost}
                onAddHost={() => setEditorState({ open: true })}
                onImportSsh={() => setImportOpen(true)}
                onRequestCreate={() => setTunnelCreateOpen(true)}
              />
            )
          ) : hosts === null && !loadError ? (
            <div className="rh-loading-center">
              <LoadingState variant="section">正在读取远程主机列表…</LoadingState>
            </div>
          ) : hosts !== null && hosts.length === 0 && !loadError ? (
            <RemoteStageFrame
              sectionLabel="远程主机 · SSH 集群"
              footLeft={
                <span className="rh-foot-note">
                  <ShieldCheck aria-hidden="true" />
                  <span>支持密钥托管、跳板机与指纹校验</span>
                </span>
              }
              footRight={
                <span className="rh-foot-note">标准 SSH 协议 · 无需安装常驻程序</span>
              }
            >
              <section className="rh-hosts-empty-poster">
                <RemoteHeroSculpture art="hosts" className="rh-sculpture-hosts" />
                <div className="rh-hero-copy">
                  <h1 className="rh-stage-title">还没有远程主机</h1>
                  <p className="rh-stage-sub">添加 SSH 主机或导入已有配置，即可打开远程终端、浏览文件和设置端口映射。</p>
                </div>
                <div className="rh-stage-actions">
                  <button
                    type="button"
                    className="rh-cta-primary"
                    onClick={() => setEditorState({ open: true })}
                  >
                    <Plus aria-hidden="true" />
                    <span>添加主机</span>
                    <ArrowRight aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="rh-cta-glass"
                    onClick={() => setImportOpen(true)}
                  >
                    <FileDown aria-hidden="true" />
                    <span>导入 SSH 配置</span>
                  </button>
                </div>
              </section>
            </RemoteStageFrame>
          ) : (
            <RemoteWorkspaceShell
              art="hosts"
              title="远程主机"
              count={hosts?.length ?? 0}
              subtitle="统一管理服务器 SSH 连接、环境检测、跳板机与快捷终端"
              actions={
                <>
                  <button
                    type="button"
                    className="rh-cta-glass rh-cta-sm"
                    onClick={() => setImportOpen(true)}
                  >
                    <FileDown aria-hidden="true" />
                    <span>导入配置</span>
                  </button>
                  <button
                    type="button"
                    className="rh-cta-primary rh-cta-sm"
                    onClick={() => setEditorState({ open: true })}
                  >
                    <Plus aria-hidden="true" />
                    <span>添加主机</span>
                  </button>
                </>
              }
              footer={
                <>
                  <span>
                    共 {hosts?.length ?? 0} 台主机 · {counts.reachable} 台可达
                    {counts.unreachable > 0 ? ` · ${counts.unreachable} 台异常` : ''}
                  </span>
                  <span>点击任意主机卡片查看硬件详情、快捷文件、端口映射与后台任务</span>
                </>
              }
            >
              {loadError && (
                <div className="remote-load-error" role="alert">
                  <span>{loadError}</span>
                  <button type="button" className="rh-cta-glass rh-cta-sm" onClick={() => { void loadHosts(); }}>
                    重试
                  </button>
                </div>
              )}

              {hosts !== null && hosts.length > 0 && (
                <>
                  <div className="rh-toolbar-bar">
                    <label className="rh-search-field">
                      <Search aria-hidden="true" />
                      <input
                        type="search"
                        placeholder="搜索主机名、地址、分组、标签或工具…"
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                      />
                      {query && (
                        <button
                          type="button"
                          className="icon-button compact"
                          aria-label="清空搜索"
                          onClick={() => setQuery('')}
                        >
                          <X aria-hidden="true" />
                        </button>
                      )}
                    </label>

                    <div className="rh-toolbar-right">
                      <div className="rh-seg-pills" role="group" aria-label="按连接状态筛选">
                        {REMOTE_HOST_STATUS_FILTERS.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            className={`rh-seg-pill${statusFilter === item.id ? ' is-active' : ''}`}
                            onClick={() => setStatusFilter(item.id)}
                          >
                            <span>{item.label}</span>
                            <span className="rh-seg-count">{counts[item.id]}</span>
                          </button>
                        ))}
                      </div>
                      <div className="remote-risk-select">
                        <Select
                          value={riskFilter}
                          options={riskOptions}
                          onChange={(value) => setRiskFilter(value as RemoteHostRiskFilter)}
                          label="按环境类型筛选"
                        />
                      </div>
                    </div>
                  </div>

                  {filtered.length === 0 ? (
                    <div className="rh-surface rh-filter-empty">
                      <SettingsEmptyState
                        variant="inline"
                        visual={<SearchEmptyArt />}
                        title="暂无匹配主机"
                        description="可调整上方搜索词或状态筛选。"
                        actions={hasFilters ? (
                          <button
                            type="button"
                            className="rh-cta-glass rh-cta-sm"
                            onClick={() => {
                              setQuery('');
                              setStatusFilter('all');
                              setRiskFilter('all');
                            }}
                          >
                            重置筛选
                          </button>
                        ) : undefined}
                      />
                    </div>
                  ) : (
                    <section className="rh-notch-grid" aria-label="远程主机机架节点">
                      {filtered.map((host, idx) => {
                        const probing = probingIds.has(host.id);
                        const hardware = formatHardwareSummary(host);
                        const clis = visibleCliBadges(host);
                        const reachable = host.lastStatus === 'reachable';
                        const nodeIndex = String(idx + 1).padStart(2, '0');
                        const cover = resolveHostCoverUrls(host.id, coverMap, idx, visualStyle);
                        const jumpName = host.jumpHostId ? hostNameById.get(host.jumpHostId) : undefined;
                        const footMeta = [
                          host.groupName,
                          jumpName ? `经由 ${jumpName}` : undefined,
                          !host.groupName && !jumpName ? host.defaultWorkdir : undefined,
                        ].filter(Boolean).join(' · ');
                        const maxVisibleClis = 4;
                        const maxVisibleTags = 2;
                        return (
                          <article key={host.id} className={`rh-notch-card is-${host.lastStatus}`}>
                            <button
                              type="button"
                              className="rh-notch-hit"
                              onClick={() => setDrawerHostId(host.id)}
                            >
                              {/* Top Atmospheric Light Window (Per-host preset or custom uploaded cover) */}
                              <div className={`rh-notch-banner is-${host.lastStatus}${cover.isCustom ? ' is-custom' : ''}`}>
                                {cover.isCustom ? (
                                  <img
                                    src={cover.dark}
                                    alt=""
                                    aria-hidden="true"
                                    className="rh-notch-banner-art is-custom-art"
                                  />
                                ) : (
                                  <>
                                    <img
                                      src={cover.dark}
                                      alt=""
                                      aria-hidden="true"
                                      className="rh-notch-banner-art is-dark-art"
                                    />
                                    <img
                                      src={cover.light}
                                      alt=""
                                      aria-hidden="true"
                                      className="rh-notch-banner-art is-light-art"
                                    />
                                  </>
                                )}
                                <div className="rh-notch-banner-aura" aria-hidden="true" />
                                <div className="rh-notch-banner-pills">
                                  <span className={`remote-risk-badge is-${host.riskTier}`}>
                                    {riskTierLabel(host.riskTier)}
                                  </span>
                                  {reachable && host.lastLatencyMs !== null ? (
                                    <span className="rh-latency-pill" title="SSH 连接建立耗时">
                                      {host.lastLatencyMs} ms
                                    </span>
                                  ) : (
                                    <span className={`rh-status-pill is-${host.lastStatus}`}>
                                      {hostStatusLabel(host.lastStatus)}
                                    </span>
                                  )}
                                </div>
                              </div>

                              {/* Smooth S-Curve Stepped Foreground Plate */}
                              <div className="rh-notch-shoulder" aria-hidden="true">
                                <span className="rh-notch-tab-cap" />
                                <svg className="rh-notch-ramp" viewBox="0 0 56 28" preserveAspectRatio="none">
                                  <path d="M0,0 C20,0 28,28 56,28 L0,28 Z" fill="currentColor" />
                                </svg>
                              </div>

                              <div className="rh-notch-body">
                                <div className="rh-notch-index-row">
                                  <div className="rh-notch-index-left">
                                    <span className="rh-notch-num">{nodeIndex}</span>
                                    <span className={`rh-fleet-dot is-${host.lastStatus}`} aria-hidden="true" />
                                  </div>
                                  <span className="rh-notch-arrow" aria-hidden="true">
                                    <ArrowUpRight />
                                  </span>
                                </div>

                                <div className="rh-notch-identity">
                                  <strong className="rh-notch-title" title={host.name}>{host.name}</strong>
                                  <code className="rh-blade-endpoint" title={formatHostEndpoint(host)}>
                                    {formatHostEndpoint(host)}
                                  </code>
                                </div>

                                {hardware && (
                                  <div className="rh-blade-telemetry" title={hardware}>
                                    <span className="rh-blade-hw">{hardware}</span>
                                  </div>
                                )}

                                {!reachable && host.capabilities?.lastError && (
                                  <p className="remote-host-error-line">{host.capabilities.lastError}</p>
                                )}

                                {(clis.length > 0 || host.tags.length > 0) && (
                                  <div className="remote-host-chips">
                                    {clis.slice(0, maxVisibleClis).map((cli) => {
                                      const meta = cliDisplayMeta(cli.name);
                                      const tooltipParts = [cliDisplayTitle(cli.name), cli.version, cli.path, cli.reason].filter(Boolean);
                                      return (
                                        <span
                                          key={cli.name}
                                          className={`remote-cli-chip is-${cli.status}`}
                                          title={tooltipParts.join(' · ')}
                                        >
                                          {meta.label}
                                          {cli.status === 'unknown' ? ' ?' : ''}
                                        </span>
                                      );
                                    })}
                                    {clis.length > maxVisibleClis && (
                                      <span className="remote-cli-chip is-muted">+{clis.length - maxVisibleClis}</span>
                                    )}
                                    {host.tags.slice(0, maxVisibleTags).map((tag) => (
                                      <span key={tag} className="remote-tag-chip">#{tag}</span>
                                    ))}
                                    {host.tags.length > maxVisibleTags && (
                                      <span className="remote-tag-chip">+{host.tags.length - maxVisibleTags}</span>
                                    )}
                                  </div>
                                )}
                              </div>
                            </button>

                            <div className="rh-blade-foot">
                              <span className="rh-blade-foot-hint" title={footMeta || '查看主机详情'}>
                                {footMeta || '查看详情'}
                              </span>
                              <div className="rh-row-actions">
                                <button
                                  type="button"
                                  className="rh-pill-btn"
                                  title="打开命令行终端"
                                  aria-label={`打开 ${host.name} 的命令行终端`}
                                  onClick={() => { void openSshTerminal(host); }}
                                >
                                  <TerminalIcon aria-hidden="true" />
                                  <span>终端</span>
                                </button>
                                <button
                                  type="button"
                                  className="rh-icon-btn"
                                  title="测试连接"
                                  aria-label={`测试连接 ${host.name}`}
                                  disabled={probing}
                                  onClick={() => { void probeHost(host); }}
                                >
                                  <RefreshCw className={probing ? 'is-spinning' : undefined} aria-hidden="true" />
                                </button>
                                <button
                                  type="button"
                                  className="rh-icon-btn"
                                  title="更多操作"
                                  aria-label={`${host.name} 更多操作`}
                                  onClick={(event) => setMenu({ host, anchor: event.currentTarget })}
                                >
                                  <Ellipsis aria-hidden="true" />
                                </button>
                              </div>
                            </div>
                          </article>
                        );
                      })}
                    </section>
                  )}
                </>
              )}
            </RemoteWorkspaceShell>
          )}
        </div>
      </main>

      {menu && (
        <ActionMenu
          anchor={menu.anchor}
          placement="below"
          align="end"
          label={`${menu.host.name} 操作`}
          items={menuItems}
          onClose={() => setMenu(null)}
        />
      )}
      {confirm.dialog}

      {editorState.open && (
        <RemoteHostEditor
          host={editorState.host}
          hosts={hosts || []}
          platform={platform}
          onClose={() => setEditorState({ open: false })}
          onSaved={(saved, shouldProbe) => {
            upsertHost(saved);
            setEditorState({ open: false });
            toast(`已保存主机 ${saved.name}`, 'success');
            if (shouldProbe) void probeHost(saved);
          }}
        />
      )}

      {placementLaunchOpen && hosts && (
        <RemotePlacementLaunchDialog
          hosts={hosts}
          onClose={() => setPlacementLaunchOpen(false)}
          onResult={(res) => {
            setPlacementLaunchOpen(false);
            setPlacementsRefreshKey((n) => n + 1);
            if (res.ok) {
              toast(res.note || '后台任务已启动', 'success');
            } else if (res.challenge) {
              setChallengeState({
                challenge: res.challenge,
                targetHostId: res.challenge.hostId,
                retryAction: 'probe',
              });
            }
          }}
        />
      )}

      {workspaceCreateOpen && hosts && (
        <RemoteWorkspaceEditor
          hosts={hosts}
          onClose={() => setWorkspaceCreateOpen(false)}
          onSaved={(saved) => {
            setWorkspaceCreateOpen(false);
            setWorkspacesRefreshKey((n) => n + 1);
            toast(`已添加远程文件夹 ${saved.name}`, 'success');
          }}
        />
      )}

      {tunnelCreateOpen && hosts && (
        <RemoteTunnelEditor
          hosts={hosts}
          onClose={() => setTunnelCreateOpen(false)}
          onSaved={(saved, shouldStart) => {
            setTunnelCreateOpen(false);
            toast(`已保存端口映射 ${saved.name}`, 'success');
            if (shouldStart) {
              void window.piApi.remoteTunnelStart(saved.id).then((res) => {
                setTunnelsRefreshKey((n) => n + 1);
                if (res.ok) {
                  toast(`端口映射已开启：${res.tunnel.localHost}:${res.tunnel.boundPort ?? res.tunnel.localPort}`, 'success');
                } else if (res.challenge) {
                  setChallengeState({
                    challenge: res.challenge,
                    targetHostId: saved.hostId,
                    tunnelId: saved.id,
                    retryAction: 'tunnel',
                  });
                } else {
                  toast(res.message || '开启端口映射失败', 'error');
                }
              });
            } else {
              setTunnelsRefreshKey((n) => n + 1);
            }
          }}
        />
      )}

      {importOpen && (
        <SshConfigImportDialog
          onClose={() => setImportOpen(false)}
          onImported={({ imported, skipped }) => {
            setImportOpen(false);
            void loadHosts();
            toast(
              skipped > 0
                ? `已导入 ${imported.length} 台主机，跳过 ${skipped} 项重复或无效条目`
                : `已导入 ${imported.length} 台主机`,
              'success',
            );
          }}
        />
      )}

      {challengeState && (
        <FingerprintConfirmDialog
          challenge={challengeState.challenge}
          onClose={() => setChallengeState(null)}
          onConfirmed={(updated) => {
            upsertHost(updated);
            const targetId = challengeState.targetHostId;
            const retryTunnelId = challengeState.tunnelId;
            const action = challengeState.retryAction;
            setChallengeState(null);
            if (action === 'tunnel' && retryTunnelId) {
              void window.piApi.remoteTunnelStart(retryTunnelId).then((res) => {
                setTunnelsRefreshKey((n) => n + 1);
                if (res.ok) {
                  toast(`端口映射已开启：${res.tunnel.localHost}:${res.tunnel.boundPort ?? res.tunnel.localPort}`, 'success');
                } else if (res.challenge) {
                  setChallengeState({
                    challenge: res.challenge,
                    targetHostId: targetId,
                    tunnelId: retryTunnelId,
                    retryAction: 'tunnel',
                  });
                } else {
                  toast(res.message || '开启端口映射失败', 'error');
                }
              });
              return;
            }
            const targetHost = (hosts || []).find((item) => item.id === targetId) || updated;
            if (action === 'terminal') {
              void openSshTerminal(targetHost);
            } else {
              void probeHost(targetHost);
            }
          }}
        />
      )}

      {drawerHost && (
        <RemoteHostDrawer
          host={drawerHost}
          hosts={hosts || []}
          probing={probingIds.has(drawerHost.id)}
          hasPrev={drawerIndex > 0}
          hasNext={drawerIndex >= 0 && drawerIndex < filtered.length - 1}
          onPrev={() => {
            if (drawerIndex > 0) setDrawerHostId(filtered[drawerIndex - 1].id);
          }}
          onNext={() => {
            if (drawerIndex >= 0 && drawerIndex < filtered.length - 1) {
              setDrawerHostId(filtered[drawerIndex + 1].id);
            }
          }}
          onProbe={(target) => { void probeHost(target); }}
          onOpenTerminal={(target) => { void openSshTerminal(target); }}
          onEdit={(target) => setEditorState({ open: true, host: target })}
          onDelete={(target) => { void handleDelete(target); }}
          onHostUpdated={upsertHost}
          onClose={() => setDrawerHostId(null)}
        />
      )}
    </>
  );
}

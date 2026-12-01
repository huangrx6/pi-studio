import { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Pencil,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Terminal as TerminalIcon,
  Trash2,
  X,
} from 'lucide-react';
import { SideDrawer } from '../../shared/ui/SideDrawer';
import type { RemoteHost, RemoteProbeCliItem } from '../../types/remote-hosts';
import {
  authMethodLabel,
  cliDisplayMeta,
  cliDisplayTitle,
  cliStateLabel,
  formatHostEndpoint,
  hostStatusLabel,
  riskTierLabel,
} from './remote-hosts-model';
import { RemoteTunnelsView } from './RemoteTunnelsView';
import { RemoteWorkspacesView } from './RemoteWorkspacesView';
import { RemotePlacementsView } from './RemotePlacementsView';

type DrawerTab = 'overview' | 'clis' | 'workspaces' | 'tunnels' | 'placements';

const CLI_CATEGORY_ORDER: ReadonlyArray<{ id: RemoteProbeCliItem['category']; label: string }> = [
  { id: 'agent', label: 'AI 编程工具' },
  { id: 'language', label: '编程语言与包管理' },
  { id: 'runtime', label: '系统与常用工具' },
  { id: 'custom', label: '自定义检测项' },
];

export function RemoteHostDrawer({
  host,
  hosts,
  probing,
  hasPrev,
  hasNext,
  onPrev,
  onNext,
  onProbe,
  onOpenTerminal,
  onEdit,
  onDelete,
  onHostUpdated,
  onClose,
}: {
  host: RemoteHost;
  hosts: RemoteHost[];
  probing: boolean;
  hasPrev: boolean;
  hasNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  onProbe: (host: RemoteHost) => void;
  onOpenTerminal: (host: RemoteHost) => void;
  onEdit: (host: RemoteHost) => void;
  onDelete: (host: RemoteHost) => void;
  onHostUpdated?: (host: RemoteHost) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<DrawerTab>('overview');
  const [showMissingClis, setShowMissingClis] = useState(false);
  const caps = host.capabilities || {};
  const clis = caps.detectedClis || [];
  const jumpHost = host.jumpHostId ? hosts.find((item) => item.id === host.jumpHostId) : null;

  const { installedClis, unknownClis, missingClis, detectedGroups, missingGroups } = useMemo(() => {
    const installed = clis.filter((item) => item.status === 'installed');
    const unknown = clis.filter((item) => item.status === 'unknown');
    const missing = clis.filter((item) => item.status === 'missing');
    const present = [...installed, ...unknown];

    const groupItems = (items: RemoteProbeCliItem[]) => CLI_CATEGORY_ORDER
      .map((cat) => ({
        id: cat.id,
        label: cat.label,
        items: items.filter((entry) => entry.category === cat.id),
      }))
      .filter((group) => group.items.length > 0);

    return {
      installedClis: installed,
      unknownClis: unknown,
      missingClis: missing,
      detectedGroups: groupItems(present),
      missingGroups: groupItems(missing),
    };
  }, [clis]);

  return (
    <SideDrawer label={`${host.name} 主机详情`} size="lg" onClose={onClose}>
      {({ requestClose }) => (
        <div className="remote-drawer">
          <header className="remote-drawer-header">
            <div className="remote-drawer-title-group">
              <div className="remote-drawer-title-row">
                <span className={`remote-status-dot is-${host.lastStatus}`} aria-hidden="true" />
                <h2>{host.name}</h2>
                <span className={`remote-risk-badge is-${host.riskTier}`}>{riskTierLabel(host.riskTier)}</span>
              </div>
              <p className="remote-drawer-sub">
                <code>{formatHostEndpoint(host)}</code>
                <span>{hostStatusLabel(host.lastStatus)}</span>
                {host.lastLatencyMs !== null && <span>延迟 {host.lastLatencyMs} ms</span>}
              </p>
            </div>
            <div className="remote-drawer-nav">
              <button type="button" className="icon-button" title="上一台主机" aria-label="上一台主机" disabled={!hasPrev} onClick={onPrev}>
                <ChevronLeft aria-hidden="true" />
              </button>
              <button type="button" className="icon-button" title="下一台主机" aria-label="下一台主机" disabled={!hasNext} onClick={onNext}>
                <ChevronRight aria-hidden="true" />
              </button>
              <button type="button" className="icon-button" title="关闭详情" aria-label="关闭详情" onClick={() => requestClose()}>
                <X aria-hidden="true" />
              </button>
            </div>
          </header>

          <div className="remote-drawer-actions">
            <button type="button" className="settings-add-button" onClick={() => onOpenTerminal(host)}>
              <TerminalIcon aria-hidden="true" /> 打开终端
            </button>
            <button type="button" className="settings-outline" disabled={probing} onClick={() => onProbe(host)}>
              <RefreshCw className={probing ? 'is-spinning' : undefined} aria-hidden="true" />
              {probing ? '正在测试…' : '测试连接'}
            </button>
            <button type="button" className="settings-outline" onClick={() => onEdit(host)}>
              <Pencil aria-hidden="true" /> 编辑
            </button>
            <button type="button" className="settings-outline is-danger-outline" onClick={() => onDelete(host)}>
              <Trash2 aria-hidden="true" /> 删除
            </button>
          </div>

          <div className="remote-drawer-tabs" role="tablist" aria-label="主机详情标签">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'overview'}
              className={`remote-drawer-tab${tab === 'overview' ? ' is-active' : ''}`}
              onClick={() => setTab('overview')}
            >
              基本与配置
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'clis'}
              className={`remote-drawer-tab${tab === 'clis' ? ' is-active' : ''}`}
              onClick={() => setTab('clis')}
            >
              环境检测{installedClis.length > 0 ? ` (${installedClis.length})` : ''}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'workspaces'}
              className={`remote-drawer-tab${tab === 'workspaces' ? ' is-active' : ''}`}
              onClick={() => setTab('workspaces')}
            >
              远程文件
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'tunnels'}
              className={`remote-drawer-tab${tab === 'tunnels' ? ' is-active' : ''}`}
              onClick={() => setTab('tunnels')}
            >
              端口映射
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'placements'}
              className={`remote-drawer-tab${tab === 'placements' ? ' is-active' : ''}`}
              onClick={() => setTab('placements')}
            >
              后台任务
            </button>
          </div>

          <div className="remote-drawer-body">
            {tab === 'overview' && (
              <div className="remote-drawer-sections">
                {host.lastStatus !== 'reachable' && caps.lastError && (
                  <div className="remote-fp-banner is-danger" role="alert">
                    <ShieldAlert aria-hidden="true" />
                    <div>
                      <strong>最近一次连接失败原因</strong>
                      <p>{caps.lastError}</p>
                    </div>
                  </div>
                )}

                <section className="remote-detail-card">
                  <h3>连接信息</h3>
                  <dl className="remote-kv-grid">
                    <div>
                      <dt>登录地址</dt>
                      <dd><code>{formatHostEndpoint(host)}</code></dd>
                    </div>
                    <div>
                      <dt>登录方式</dt>
                      <dd>{authMethodLabel(host.authMethod)}</dd>
                    </div>
                    <div>
                      <dt>连接方式</dt>
                      <dd>
                        {jumpHost
                          ? <>经由中转服务器 <strong>{jumpHost.name}</strong></>
                          : '直接连接'}
                      </dd>
                    </div>
                    <div>
                      <dt>本机密钥保护</dt>
                      <dd>已开启（不向服务器转发本机密钥）</dd>
                    </div>
                    <div>
                      <dt>默认文件夹</dt>
                      <dd>
                        <code>{host.defaultWorkdir || '未设置'}</code>
                        {caps.defaultWorkdirExists === false && (
                          <span className="remote-host-badge is-warning">服务器上不存在该目录</span>
                        )}
                      </dd>
                    </div>
                  </dl>
                </section>

                <section className="remote-detail-card">
                  <h3>服务器安全指纹</h3>
                  {host.hostKeyFingerprint ? (
                    <div className={`remote-fp-status${host.lastStatus === 'fingerprint_mismatch' ? ' is-danger' : ''}`}>
                      {host.lastStatus === 'fingerprint_mismatch'
                        ? <ShieldAlert aria-hidden="true" />
                        : <ShieldCheck aria-hidden="true" />}
                      <div className="remote-fp-mono">
                        <code>{host.hostKeyAlgorithm}</code>
                        <code>{host.hostKeyFingerprint}</code>
                      </div>
                    </div>
                  ) : (
                    <p className="remote-detail-muted">尚未记录服务器指纹。首次测试连接或打开终端时会请您确认一次，之后每次自动核对。</p>
                  )}
                </section>

                <section className="remote-detail-card">
                  <h3>系统与硬件信息</h3>
                  {caps.probedAt ? (
                    <dl className="remote-kv-grid">
                      <div>
                        <dt>操作系统</dt>
                        <dd>{caps.osPretty || caps.platform || '未知'}</dd>
                      </div>
                      <div>
                        <dt>芯片架构 / 内核</dt>
                        <dd>{[caps.arch, caps.kernel].filter(Boolean).join(' · ') || '未知'}</dd>
                      </div>
                      <div>
                        <dt>处理器 / 内存</dt>
                        <dd>{[caps.cpuCores ? `${caps.cpuCores} 核` : '', caps.memoryGb ? `${caps.memoryGb} GB` : ''].filter(Boolean).join(' / ') || '未知'}</dd>
                      </div>
                      <div>
                        <dt>显卡 (GPU)</dt>
                        <dd>{caps.gpuSummary || '未检测到'}</dd>
                      </div>
                      <div>
                        <dt>默认命令行</dt>
                        <dd><code>{caps.probedShell || '未知'}</code></dd>
                      </div>
                      <div>
                        <dt>最近检查时间</dt>
                        <dd>{new Date(caps.probedAt).toLocaleString()}</dd>
                      </div>
                    </dl>
                  ) : (
                    <p className="remote-detail-muted">还没有获取服务器配置信息，点击上方「测试连接」即可自动查看。</p>
                  )}
                </section>
              </div>
            )}

            {tab === 'clis' && (
              <div className="remote-env-view">
                {clis.length === 0 ? (
                  <p className="remote-detail-muted">还没有检测这台服务器的环境。点击上方「测试连接」，系统会自动扫描已安装的常见 AI 助手、编程语言与系统工具（只读检查，不会修改服务器文件）。</p>
                ) : (
                  <>
                    <div className="remote-tunnels-inline-header">
                      <span>
                        已检测到 <strong>{installedClis.length}</strong> 项可用工具
                        {unknownClis.length > 0 ? ` · ${unknownClis.length} 项待确认` : ''}
                      </span>
                      <div className="remote-heading-actions">
                        <button
                          type="button"
                          className="settings-outline"
                          onClick={() => onEdit(host)}
                        >
                          自定义检测项
                        </button>
                      </div>
                    </div>

                    {detectedGroups.length === 0 ? (
                      <div className="remote-import-empty">
                        <p>这台服务器上暂未检测到预设的常见工具。</p>
                        <p>你可以点击上方「打开终端」自行安装需要的工具，或点击「自定义检测项」补充你想检查的命令。</p>
                      </div>
                    ) : (
                      <div className="remote-env-groups">
                        {detectedGroups.map((group) => (
                          <section key={group.id} className="remote-env-group">
                            <h3 className="remote-env-group-title">
                              {group.label}
                              <span>{group.items.length}</span>
                            </h3>
                            <div className="remote-cli-list">
                              {group.items.map((item) => {
                                const meta = cliDisplayMeta(item.name);
                                const showCmdBadge = meta.label.toLowerCase() !== item.name.toLowerCase();
                                return (
                                  <div key={item.name} className="remote-cli-row">
                                    <div className="remote-cli-main">
                                      <strong>{cliDisplayTitle(item.name)}</strong>
                                      {showCmdBadge && (
                                        <code className="remote-cli-cmd-tag">{item.name}</code>
                                      )}
                                      <span className={`remote-cli-pill is-${item.status}`}>{cliStateLabel(item.status)}</span>
                                    </div>
                                    <div className="remote-cli-meta">
                                      {item.version && <code className="remote-cli-version">{item.version}</code>}
                                      {item.path && <span className="remote-cli-path">{item.path}</span>}
                                      {item.reason && <span className="remote-cli-reason">{item.reason}</span>}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </section>
                        ))}
                      </div>
                    )}

                    {missingClis.length > 0 && (
                      <div className="remote-env-missing">
                        <button
                          type="button"
                          className="remote-env-missing-toggle"
                          aria-expanded={showMissingClis}
                          onClick={() => setShowMissingClis((prev) => !prev)}
                        >
                          <ChevronDown className={showMissingClis ? 'is-open' : undefined} aria-hidden="true" />
                          <span>未检测到（{missingClis.length} 项常见预设工具）</span>
                        </button>

                        {showMissingClis && (
                          <div className="remote-env-missing-body">
                            {missingGroups.map((group) => (
                              <div key={group.id} className="remote-env-missing-group">
                                <span className="remote-env-missing-label">{group.label}</span>
                                <div className="remote-env-missing-chips">
                                  {group.items.map((item) => {
                                    const meta = cliDisplayMeta(item.name);
                                    const showCmd = meta.label.toLowerCase() !== item.name.toLowerCase();
                                    return (
                                      <span
                                        key={item.name}
                                        className="remote-missing-pill"
                                        title={`检测命令：${item.name}`}
                                      >
                                        <span className="remote-missing-pill-name">{cliDisplayTitle(item.name)}</span>
                                        {showCmd && (
                                          <code className="remote-missing-pill-cmd">{item.name}</code>
                                        )}
                                      </span>
                                    );
                                  })}
                                </div>
                              </div>
                            ))}
                            <p className="remote-detail-muted">
                              仅列出本次自动检测的常见预设工具；如需检测其他命令，可点上方「自定义检测项」添加，或直接打开终端自行安装。
                            </p>
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {tab === 'workspaces' && (
              <RemoteWorkspacesView
                compact
                hosts={hosts}
                fixedHostId={host.id}
                onHostUpdated={onHostUpdated}
              />
            )}

            {tab === 'tunnels' && (
              <RemoteTunnelsView
                compact
                hosts={hosts}
                fixedHostId={host.id}
                onHostUpdated={onHostUpdated}
              />
            )}

            {tab === 'placements' && (
              <RemotePlacementsView
                compact
                hosts={hosts}
                fixedHostId={host.id}
                onHostUpdated={onHostUpdated}
              />
            )}
          </div>
        </div>
      )}
    </SideDrawer>
  );
}

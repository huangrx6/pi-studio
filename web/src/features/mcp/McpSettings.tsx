import { Accordion } from '../../shared/ui/Accordion';
import { ArrowUpRight, Globe, Pencil, Plus, Terminal, Trash2 } from 'lucide-react';
import { PluginHeroSculpture } from '../plugins/PluginStage';
import { groupMcpServersByOwnership, type McpOwnershipFields } from './mcp-ownership';
import { mcpConnectionStatus } from './mcp-status';
import './styles/mcp-settings.css';

export type McpSettingsServer = McpOwnershipFields & {
  name: string;
  transport: string;
  enabled: boolean;
  connected: boolean;
  target: string;
  description: string;
  exposure: 'direct' | 'deferred' | 'hidden';
  toolCount: number;
  error: string;
};

function exposureLabel(exposure: McpSettingsServer['exposure']): string {
  if (exposure === 'deferred') return '按需发现';
  if (exposure === 'direct') return '直接注入';
  return '隐藏';
}

function McpServerRow<T extends McpSettingsServer>({
  server,
  busy,
  recoveryPending,
  onOpen,
  onEdit,
  onToggle,
  onDelete,
}: {
  server: T;
  busy: boolean;
  recoveryPending: boolean;
  onOpen: (server: T) => void;
  onEdit: (name: string) => void;
  onToggle: (name: string, enabled: boolean) => void;
  onDelete: (name: string) => void;
}) {
  const status = mcpConnectionStatus(server);
  const pluginOwned = server.origin === 'plugin' && Boolean(server.ownerPluginId?.trim());
  const isStdio = server.transport === 'stdio';
  const protocolLabel = isStdio ? 'STDIO' : 'HTTP';

  return (
    <li className="mcp-server-row" data-state={status.state} data-origin={server.origin || 'user'}>
      <span className="mcp-card-watermark" aria-hidden="true">{protocolLabel}</span>

      <header className="mcp-node-head">
        <span className="mcp-node-emblem" data-transport={isStdio ? 'stdio' : 'http'} aria-hidden="true">
          {isStdio ? <Terminal /> : <Globe />}
        </span>
        <div className="mcp-node-identity">
          <div className="mcp-server-headline">
            <button
              type="button"
              className="mcp-server-open settings-row-link"
              aria-label={`查看 MCP ${server.name} 详情`}
              onClick={() => onOpen(server)}
            >
              <strong>{server.name}</strong>
            </button>
          </div>
          <div className="mcp-node-status-row">
            <span className="mcp-status-pill" data-state={status.state}>
              <span className="mcp-status-dot" data-state={status.state} aria-hidden="true" />
              <span className="mcp-server-state">{status.label}</span>
            </span>
            {pluginOwned && (
              <span className="mcp-server-origin">
                {server.managed ? '插件托管' : '插件附带'}{server.userOverride ? ' · 已改' : ''}
              </span>
            )}
          </div>
        </div>
        <div className="mcp-node-switch-wrap">
          <button
            type="button"
            className={`switch ${server.enabled ? 'is-on' : ''}`}
            role="switch"
            aria-checked={server.enabled}
            disabled={busy || recoveryPending}
            onClick={() => onToggle(server.name, !server.enabled)}
            aria-label={`${server.name} ${server.enabled ? '禁用' : '启用'}`}
          >
            <span />
          </button>
        </div>
      </header>

      <div className="mcp-node-signal">
        <code className="mcp-server-target" title={server.target}>{server.target}</code>
        {server.description && (
          <p className="mcp-server-description" title={server.description}>{server.description}</p>
        )}
      </div>

      {server.error.trim() && (
        <Accordion className="mcp-server-error" compact summary={server.enabled ? '查看连接错误' : '查看上次连接错误'}>
          <pre tabIndex={0}>{server.error}</pre>
        </Accordion>
      )}

      <dl className="mcp-node-specs" aria-label="服务器参数">
        <div>
          <dt>传输协议</dt>
          <dd className="is-mono">{isStdio ? '本地 STDIO' : '远程 HTTP'}</dd>
        </div>
        <div>
          <dt>暴露策略</dt>
          <dd>{exposureLabel(server.exposure)}</dd>
        </div>
        <div>
          <dt>可用工具</dt>
          <dd className="is-mono">{server.toolCount} 个方法</dd>
        </div>
      </dl>

      <footer className="mcp-node-footer">
        <span className="mcp-node-detail-hint" aria-hidden="true">
          <span>配置工具与授权</span>
          <ArrowUpRight />
        </span>
        <div className="mcp-server-actions">
          <button
            type="button"
            className="icon-button"
            disabled={busy}
            aria-label={`编辑 ${server.name}`}
            title="编辑"
            onClick={() => onEdit(server.name)}
          >
            <Pencil />
          </button>
          <button
            type="button"
            className="icon-button"
            data-destructive="true"
            disabled={busy || recoveryPending}
            aria-label={`删除 MCP ${server.name}`}
            title="删除"
            onClick={() => onDelete(server.name)}
          >
            <Trash2 />
          </button>
        </div>
      </footer>
    </li>
  );
}

export function McpSettings<T extends McpSettingsServer>({
  servers,
  busy,
  recoveryPending = false,
  refreshBusy = false,
  onAdd,
  onOpen,
  onEdit,
  onToggle,
  onDelete,
  onBrowsePlugins,
}: {
  servers: readonly T[];
  busy: boolean;
  recoveryPending?: boolean;
  refreshBusy?: boolean;
  onAdd: () => void;
  onOpen: (server: T) => void;
  onEdit: (name: string) => void;
  onToggle: (name: string, enabled: boolean) => void;
  onDelete: (name: string) => void;
  onBrowsePlugins?: () => void;
}) {
  const groups = groupMcpServersByOwnership(servers);
  const showGroupHeaders = groups.some((group) => group.ownerPluginId);

  return (
    <div className="settings-sections mcp-settings">
      {servers.length ? (
        <div className="mcp-server-groups" aria-label="MCP 服务器">
          {groups.map((group) => {
            if (!group.servers.length && group.ownerPluginId) return null;
            if (!group.servers.length && showGroupHeaders) {
              return (
                <section className="mcp-server-group" key="user-empty" aria-label={group.label}>
                  <header className="mcp-server-group-header">
                    <h3>{group.label}</h3>
                    <span>暂无</span>
                  </header>
                </section>
              );
            }
            if (!group.servers.length) return null;
            return (
              <section className="mcp-server-group" key={group.ownerPluginId || 'user'} aria-label={group.label}>
                {showGroupHeaders && (
                  <header className="mcp-server-group-header">
                    <h3>{group.label}</h3>
                    <span>{group.servers.length}</span>
                  </header>
                )}
                <ul className="mcp-server-list">
                  {group.servers.map((server) => (
                    <McpServerRow
                      key={server.name}
                      server={server}
                      busy={busy}
                      recoveryPending={recoveryPending}
                      onOpen={onOpen}
                      onEdit={onEdit}
                      onToggle={onToggle}
                      onDelete={onDelete}
                    />
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      ) : (
        <div className="plg-empty-stage mcp-empty-deck">
          <PluginHeroSculpture section="mcp" />
          <h3>还没有 MCP 服务器</h3>
          <p>接入符合 Model Context Protocol 标准的外部工具与数据源，让智能体安全调用数据库、接口或本机脚本。</p>
          <div className="plg-empty-pillars">
            <div className="plg-empty-pillar">
              <strong>本机 STDIO 进程</strong>
              <span>直接启动本地命令行服务，低延迟访问私有工具与文件。</span>
            </div>
            <div className="plg-empty-pillar">
              <strong>远程 HTTP 与 OAuth</strong>
              <span>连接云端 MCP 网关，支持按需发现与独立 OAuth 授权管理。</span>
            </div>
          </div>
          <div className="plg-empty-actions">
            <button
              type="button"
              className="settings-save"
              disabled={busy || refreshBusy}
              aria-label="添加 MCP 服务器"
              onClick={onAdd}
            >
              <Plus aria-hidden="true" />添加服务器
            </button>
            {onBrowsePlugins && (
              <button type="button" className="settings-outline" onClick={onBrowsePlugins}>
                浏览插件
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

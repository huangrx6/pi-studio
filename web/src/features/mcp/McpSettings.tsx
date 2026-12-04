import { Accordion } from '../../shared/ui/Accordion';
import { Globe, Pencil, Plus, Terminal, Trash2 } from 'lucide-react';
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
  return (
    <li className="mcp-server-row" data-state={status.state} data-origin={server.origin || 'user'}>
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

      <footer className="mcp-node-footer">
        <span>{isStdio ? '本机命令' : '服务地址'}</span>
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
        <div className="plg-empty-stage mcp-empty-state">
          <PluginHeroSculpture section="mcp" />
          <h2>还没有添加外部工具</h2>
          <p>添加后，AI 就能用这些工具查资料、处理文件。</p>
          <div className="plg-empty-actions">
            <button
              type="button"
              className="settings-save"
              disabled={busy || refreshBusy}
              onClick={onAdd}
            >
              <Plus aria-hidden="true" />添加外部工具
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

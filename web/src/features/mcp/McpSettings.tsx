import { useResourceFilter } from '../../shared/ui/ResourceFilter';
import { SettingsEmptyState } from '../../shared/settings/SettingsEmptyState';
import { Accordion } from '../../shared/ui/Accordion';
import { Globe, Pencil, Plus, Terminal, Trash2 } from 'lucide-react';
import { groupMcpServersByOwnership, type McpOwnershipFields } from './mcp-ownership';
import { mcpConnectionStatus } from './mcp-status';
import '../../shared/styles/resource-list.css';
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
  const transportLabel = isStdio ? '本机命令' : '远程服务';
  const tone = status.state === 'connected' ? 'ready' : status.state === 'waiting' ? 'pending' : status.state;
  return (
    <li className="mcp-server-row resource-item" data-state={status.state} data-origin={server.origin || 'user'}>
      <div className="resource-row">
        <div className="resource-heading">
          <span className="resource-mark" data-transport={isStdio ? 'stdio' : 'http'} role="img" aria-label={transportLabel}>
            {isStdio ? <Terminal /> : <Globe />}
          </span>
          <button
            type="button"
            className="mcp-server-open resource-open resource-name"
            aria-label={`查看 MCP ${server.name} 详情`}
            aria-haspopup="dialog"
            title={`${server.name} · ${transportLabel}`}
            onClick={() => onOpen(server)}
          >
            {server.name}
          </button>
          {pluginOwned && <small>{server.managed ? '插件托管' : '插件附带'}{server.userOverride && ' · 已改'}</small>}
        </div>
        <span className="resource-state mcp-server-state" data-tone={tone}>{status.label}</span>
        <div className="mcp-server-actions resource-actions">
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
        {server.description.trim()
          ? <p className="resource-description" title={server.description}>{server.description}</p>
          : <code className="mcp-server-target resource-info" title={server.target}>{server.target}</code>}
      </div>
      {server.error.trim() && (
        <Accordion className="mcp-server-error" compact summary={server.enabled ? '查看连接错误' : '查看上次连接错误'}>
          <pre tabIndex={0}>{server.error}</pre>
        </Accordion>
      )}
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
  const { visible, toolbar, noResults } = useResourceFilter(servers, '服务器', [
    { label: '已连接', matches: s => mcpConnectionStatus(s).state === 'connected' },
    { label: '未连接', matches: s => s.enabled && mcpConnectionStatus(s).state !== 'connected' },
    { label: '已停用', matches: s => !s.enabled },
  ], s => [s.name, s.description, s.target, s.transport, s.ownerPluginId]);
  const groups = groupMcpServersByOwnership(visible);
  const showGroupHeaders = groups.some((group) => group.ownerPluginId);

  return (
    <div className="settings-sections mcp-settings">
      {toolbar}
      {servers.length ? noResults || (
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
                <ul className="mcp-server-list resource-list">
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
        <SettingsEmptyState
          scene="mcp"
          heading="h2"
          title="连接第一个 MCP 服务器"
          description="添加本地命令或远程服务，选择允许 AI 使用的工具。"
          actions={<>
            <button type="button" className="settings-save" disabled={busy || refreshBusy} onClick={onAdd}>
              <Plus aria-hidden="true" />添加外部工具
            </button>
            {onBrowsePlugins && (
              <button type="button" className="settings-outline" onClick={onBrowsePlugins}>浏览插件</button>
            )}
          </>}
        />
      )}
    </div>
  );
}

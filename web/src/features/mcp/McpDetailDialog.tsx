import { PathLabel } from '../../shared/files/PathLabel';
import { Accordion } from '../../shared/ui/Accordion';
import { useEffect, useRef, useState } from 'react';
import { Globe, Search, Terminal } from 'lucide-react';
import type { SettingsSnapshot } from '../../types/global.d';
import type { CommittedProjection } from '../../types/mutation-types';
import { errorText } from '../../shared/lib/error-text';
import { DetailDialog } from '../../shared/ui/DetailDialog';
import { SettingsToast, useSettingsToast } from '../../shared/settings/SettingsToast';
import { mcpConnectionStatus } from './mcp-status';
import './styles/mcp-detail.css';

type McpServer = {
  name: string; transport: string; enabled: boolean; target: string; cwd: string;
  description: string; exposure: 'direct' | 'deferred' | 'hidden'; timeoutSeconds: number;
  envKeys: string[]; headerKeys: string[]; oauthConnected: boolean; connected: boolean;
  toolCount: number; error: string; stderr: string;
  tools: SettingsSnapshot['mcp'][number]['tools'];
};
type Props = {
  server: McpServer;
  workspace: string;
  onClose: () => void;
  /** Read only. Reject on failure; parent must not reopen a closed/replaced detail. */
  onRefresh: () => Promise<void>;
  /** Commit notice only: may arrive after this detail has closed. */
  onCommitted?: (result: CommittedProjection<SettingsSnapshot>, cwd: string, summary: string) => void;
  onRecovered?: (snapshot: SettingsSnapshot, cwd: string) => void;
};
type Operation = 'refresh' | 'method';
const TOOL_LIST_LIMIT = 5;
function exposureLabel(exposure: string) {
  return exposure === 'deferred' ? '按需加载' : exposure === 'direct' ? '直接加载' : '仅内部调用';
}

export function McpDetailDialog(props: Props) {
  const { server, workspace } = props;
  const stopRefresh = useRef<(() => void) | null>(null);
  const identity = JSON.stringify([server.name, server.transport, server.target, server.cwd, workspace]);
  return <DetailDialog side title={server.name} icon={server.transport === 'stdio' ? Terminal : Globe}
    layout="list" closeLabel="关闭 MCP 详情" itemKey={identity} label="外部工具详情" className="mcp-detail-dialog"
    onClosing={() => stopRefresh.current?.()} onClose={props.onClose}>
    {(_close, expanded) => <McpDetailScope key={identity} {...props} expanded={expanded} stopRefresh={stopRefresh} />}
  </DetailDialog>;
}

// Only the connection's pending reads, filters and disclosures reset on selection.
function McpDetailScope({ server, workspace, onRefresh, onCommitted, onRecovered, expanded, stopRefresh }: Props & {
  expanded?: boolean;
  stopRefresh: { current: (() => void) | null };
}) {
  const showToast = useSettingsToast();
  const status = mcpConnectionStatus(server);
  const registeredTools = Array.isArray(server.tools) ? server.tools : [];
  const live = useRef(true);
  const locked = useRef(false);
  const recoveryPending = useRef(false);
  const recoverySummary = useRef('');
  const runtimeRefreshNeeded = useRef(false);
  const recoveredSnapshot = useRef<SettingsSnapshot | null>(null);
  const [operation, setOperation] = useState<Operation | null>(null);
  const [refreshError, setRefreshError] = useState('');
  const [toolsOpen, setToolsOpen] = useState(status.state === 'connected' && registeredTools.length > 0 && registeredTools.length <= TOOL_LIST_LIMIT);
  const [toolSearch, setToolSearch] = useState('');
  const searchable = registeredTools.length > TOOL_LIST_LIMIT;
  const query = searchable ? toolSearch.trim().toLowerCase() : '';
  const visibleTools = query ? registeredTools.filter(tool =>
    [tool.originalName, tool.name, tool.description].join(' ').toLowerCase().includes(query),
  ) : registeredTools;
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  useEffect(() => {
    live.current = true;
    stopRefresh.current = () => { live.current = false; };
    return () => { live.current = false; stopRefresh.current = null; };
  }, [stopRefresh]);

  const begin = (kind: Operation) => {
    if (!live.current || locked.current || (recoveryPending.current && kind !== 'refresh')) return false;
    locked.current = true;
    setOperation(kind);
    return true;
  };
  const finish = () => {
    locked.current = false;
    if (live.current) setOperation(null);
  };

  async function refreshDetails(message = 'MCP 详情已刷新') {
    try {
      if (runtimeRefreshNeeded.current) {
        recoveredSnapshot.current = await window.piApi.refreshMcp(workspace);
        runtimeRefreshNeeded.current = false;
        if (!live.current) return;
      }
      await onRefresh();
      if (!live.current) return;
      if (recoveredSnapshot.current) onRecovered?.(recoveredSnapshot.current, workspace);
      recoveryPending.current = false;
      setRefreshError('');
      showToast(message);
    } catch (cause) {
      if (live.current) setRefreshError(errorText(cause));
    }
  }
  async function retryRefresh() {
    if (!begin('refresh')) return;
    try { await refreshDetails(); } finally { finish(); }
  }
  async function projectChange(result: CommittedProjection<SettingsSnapshot>, summary: string) {
    recoveryPending.current = true;
    recoverySummary.current = summary;
    runtimeRefreshNeeded.current = result.projection.status === 'error';
    recoveredSnapshot.current = result.projection.status === 'ready' ? result.projection.value : null;
    // Report a committed write even if the dialog has closed during the request.
    try { onCommitted?.(result, workspace, summary); } catch {
      if (live.current) setRefreshError('页面状态更新未完成，请重试刷新。');
      return;
    }
    if (!live.current) return;
    if (result.projection.status === 'error') {
      setRefreshError(result.projection.message);
      return;
    }
    await refreshDetails(summary);
  }
  async function changeMethod(method: string, enabled: boolean) {
    if (!begin('method')) return;
    try {
      const result = await window.piApi.setMcpMethodEnabled({ server: server.name, method, enabled, cwd: workspace });
      await projectChange(result, `已${enabled ? '启用' : '停用'} ${method}`);
    } catch (cause) {
      if (live.current) showToast(errorText(cause), 'error');
    } finally { finish(); }
  }

  const busy = operation !== null;
  const writeDisabled = busy || Boolean(refreshError);
  const credentialNames = server.transport === 'stdio' ? server.envKeys : server.headerKeys;
  const stderr = server.stderr;

  const connectionFacts = (
    <dl className="mcp-detail-facts">
      <div><dt>适用范围</dt><dd>所有工作区</dd></div>
      {server.transport === 'stdio' && <div><dt>工作目录</dt><dd><PathLabel path={server.cwd || 'Weave 应用数据目录'} /></dd></div>}
      <div><dt>调用方式</dt><dd>{server.exposure === 'deferred' ? '需要时查找' : server.exposure === 'direct' ? '始终可用' : '不提供给 AI'}</dd></div>
      <div><dt>请求超时</dt><dd>{server.timeoutSeconds || 60} 秒</dd></div>
      <div><dt>凭据名称</dt><dd>{Array.isArray(credentialNames) && credentialNames.length
        ? <>{credentialNames.join('、')} <span>（值已隐藏）</span></> : '无'}</dd></div>
      {server.transport === 'http' && <div><dt>OAuth</dt><dd>{server.oauthConnected ? '已授权' : '未授权'}</dd></div>}
    </dl>
  );

  const renderMethods = () => registeredTools.length ? <>
    {searchable && <label className="search-field mcp-tool-search">
      <Search aria-hidden="true" />
      <input type="search" aria-label="搜索工具" placeholder="搜索工具名称或说明"
        value={toolSearch} onChange={event => setToolSearch(event.target.value)} />
      <span role="status">{visibleTools.length} / {registeredTools.length}</span>
    </label>}
    <p>开关会自动保存，下次请求时生效。</p>
    {!visibleTools.length && <p>没有匹配的工具，请换个关键词。</p>}
    <div className="mcp-detail-tools">
      {visibleTools.map(tool => <div key={tool.name}>
        <code>{tool.originalName}</code>
        <small>{exposureLabel(tool.exposure)}</small>
        {'enabled' in tool && <button type="button" role="switch" aria-label={`启用 MCP 方法 ${tool.originalName}`}
          aria-checked={tool.enabled} className={`switch ${tool.enabled ? 'is-on' : ''}`} disabled={writeDisabled}
          onClick={() => void changeMethod(tool.originalName, !tool.enabled)}><span /></button>}
        {tool.description && <p>{tool.description}</p>}
      </div>)}
    </div>
  </> : <p>{status.state === 'connected' ? '这个服务没有提供工具。' : '连接成功后，这里会显示可用的工具。'}</p>;

  return (
    <div data-panel-content="" className="mcp-detail-body">
      <div className="mcp-connection panel-block">
        <div className="mcp-connection-state">
          <span className="mcp-detail-status" data-state={status.state}>{status.label}</span>
          <span>{server.transport === 'stdio' ? '本地进程' : '远程服务'}</span>
        </div>
        {server.description && <p className="mcp-detail-description">{server.description}</p>}
        <div className="mcp-detail-target"><span>{server.transport === 'stdio' ? '启动命令' : '连接地址'}</span><PathLabel path={server.target} /></div>
        {refreshError && <SettingsToast tone="error" message={`${recoverySummary.current} 详情刷新失败。${refreshError}`}>
          <button type="button" className="text-button" disabled={busy} onClick={() => void retryRefresh()}>{operation === 'refresh' ? '正在刷新…' : '重试刷新'}</button>
        </SettingsToast>}
        {server.error && <p className="mcp-detail-feedback is-error">{server.error}</p>}
        {expanded ? <section className="mcp-detail-section">
          <h3>连接参数</h3>
          {connectionFacts}
        </section> : <Accordion className="mcp-detail-section" summary="连接参数">{connectionFacts}</Accordion>}
        {stderr && <Accordion className="mcp-detail-section" open={diagnosticsOpen} onToggle={event => setDiagnosticsOpen(event.currentTarget.open)} summary="诊断信息">
          {diagnosticsOpen && <><p>凭据和已保存的 Header 值已脱敏。</p><pre className="mcp-stderr">{stderr}</pre></>}
        </Accordion>}
      </div>
      {expanded ? <section className="mcp-detail-section mcp-tool-browser panel-block">
        <h3>工具 <span>{registeredTools.length}</span></h3>
        {renderMethods()}
      </section> : <Accordion longContent className="mcp-detail-section mcp-tool-browser panel-block" open={toolsOpen}
        onToggle={event => setToolsOpen(event.currentTarget.open)} summary="工具" badge={registeredTools.length}>
        {toolsOpen && renderMethods()}
      </Accordion>}
    </div>
  );
}

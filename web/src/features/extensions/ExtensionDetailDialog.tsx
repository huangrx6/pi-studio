import { PathLabel } from '../../shared/files/PathLabel';
import { Accordion } from '../../shared/ui/Accordion';
import { useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  Copy,
  Cpu,
  Info,
  LayoutGrid,
  Package,
  RotateCw,
  Settings2,
  Shield,
  ShieldCheck,
  ShieldX,
  Trash2,
} from 'lucide-react';
import type { ExtensionHostItem } from '../../types/extension-types';
import {
  extensionContributionCount,
  extensionScopeLabel,
  extensionSourceLabel,
  extensionStateLabel,
  extensionStateTone,
  extensionTierLabel,
} from './extension-presentation';
import { DetailDialog } from '../../shared/ui/DetailDialog';
import { ExtensionIdentityIcon } from './ExtensionIdentityIcon';
import { SettingsToast, toast } from '../../shared/settings/SettingsToast';
import { isPluginOwnedResource } from '../../shared/lib/plugin-ownership.ts';
import './styles/extension-detail.css';

export type BuiltinExtensionSettingsTab = 'browser' | 'desktop-control';

const BUILTIN_SETTINGS_TARGET: Record<string, { tab: BuiltinExtensionSettingsTab; label: string }> = {
  'builtin:studio-browser-tools': { tab: 'browser', label: '打开浏览器设置' },
  'builtin:studio-desktop-control': { tab: 'desktop-control', label: '打开电脑操控设置' },
};

const PERMISSION_LABELS: Record<string, string> = {
  'agent.tools': '智能体工具',
  'agent.sections': '系统提示词',
  'agent.hooks': '工具钩子',
  'agent.tasks': '持久任务',
  'ui.commands': '命令',
  'ui.panels': '界面面板',
  'ui.settings': '设置面板',
  'ui.data': '实时数据',
  'provider.credentials': '模型凭证',
  network: '网络访问',
};

function dateText(timestamp: number | undefined) {
  if (!timestamp) return '未知';
  return new Intl.DateTimeFormat('zh-CN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(timestamp));
}

function DetailValue({ label, value, path = false }: { label: string; value: string; path?: boolean }) {
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${label}已复制`);
    } catch {
      toast.error('复制失败，请手动选择文本复制');
    }
  }

  return <div className="extension-detail-value">
    {path ? <PathLabel path={value} /> : <code>{value}</code>}
    <button type="button" className="icon-button" title={`复制${label}`} aria-label={`复制${label}`} onClick={copy}>
      <Copy aria-hidden="true" />
    </button>
  </div>;
}

function CapabilityEntry({ title, identifier, description }: {
  title?: string;
  identifier?: string;
  description?: string;
}) {
  return <dd>
    <div className="extension-capability-name">
      {title && <span>{title}</span>}
      {identifier && <code>{identifier}</code>}
    </div>
    {description && <small>{description}</small>}
  </dd>;
}

function CapabilityDisclosure({ expanded, summary, children }: {
  expanded?: boolean;
  summary: string;
  children: ReactNode;
}) {
  const [choice, setChoice] = useState<boolean>();
  const open = choice ?? Boolean(expanded);
  return <Accordion longContent className="extension-detail-capabilities" summary={<><LayoutGrid aria-hidden="true" />提供的能力</>} badge={summary}
    compact open={open} onToggle={event => {
      // Only an explicit toggle should override the default for each panel size.
      if (event.currentTarget.open !== open) setChoice(event.currentTarget.open);
    }}>
    {children}
  </Accordion>;
}

export function ExtensionDetailDialog({
  item,
  displaySettings,
  settingsPanel,
  busy,
  refreshError,
  refreshing,
  onRefresh,
  onClose,
  onRollback,
  onTrust,
  onToggle,
  onDelete,
  onOpenPlugins,
  onOpenSettingsPage,
}: {
  item: ExtensionHostItem;
  displaySettings?: ReactNode;
  settingsPanel?: ReactNode;
  busy: boolean;
  refreshError: string | null;
  refreshing: boolean;
  onRefresh: () => void;
  onClose: () => void;
  onRollback: (item: ExtensionHostItem) => void;
  onTrust: (item: ExtensionHostItem, trusted: boolean) => void;
  onToggle: (item: ExtensionHostItem, enabled: boolean) => void;
  onDelete: (id: string, name: string) => void;
  onOpenPlugins: () => void;
  onOpenSettingsPage?: (tab: BuiltinExtensionSettingsTab) => void;
}) {
  const stateTone = extensionStateTone(item);
  const contributions = extensionContributionCount(item);
  const contributes = item.manifest?.contributes;
  const contributedTools = contributes?.tools || [];
  const contributedCommands = contributes?.commands || [];
  const contributedPanels = contributes?.panels || [];
  const contributedComposer = contributes?.composer || [];
  const contributedDataSources = contributes?.dataSources || [];
  const capabilitySummaryParts = [
    contributedTools.length ? `${contributedTools.length} 个工具` : '',
    contributedCommands.length ? `${contributedCommands.length} 个命令` : '',
    contributedPanels.length ? `${contributedPanels.length} 个面板` : '',
    contributedComposer.length ? `${contributedComposer.length} 个输入动作` : '',
    contributedDataSources.length ? `${contributedDataSources.length} 个数据源` : '',
  ].filter(Boolean);
  const hasCapabilities = capabilitySummaryParts.length > 0;
  const builtinSettingsTarget = item.scope === 'builtin' ? BUILTIN_SETTINGS_TARGET[item.id] : undefined;
  const permissions = item.manifest?.permissions || [];
  const requirements = item.requirements || [];
  const runtimeNames = item.runtimeNames || [];
  const installation = item.installation;
  const publisher = installation?.publisher || item.manifest?.publisher || item.manifest?.author;
  const source = installation?.source || item.source || item.manifest?.source;
  const disableBlocked = item.enabled && !item.canDisable;
  const revokeBlocked = item.trusted && !item.canDisable;
  const pluginOwned = isPluginOwnedResource(item);
  const pluginManaged = pluginOwned && item.managed && !item.userOverride && !item.canRemove;
  const trustStatus = item.trusted ? '已信任' : '未信任';
  const permissionSummary = permissions.length ? `${permissions.length} 项声明权限` : '未声明权限';
  const contentHash = item.contentHash?.trim();
  const versionHash = installation?.sha256?.trim();

  return <DetailDialog side layout="list" closeLabel="关闭扩展详情" itemKey={item.id} label="扩展详情" className="extension-detail-dialog" onClose={onClose}>
    {(close, expanded) => <>
    {refreshError && <SettingsToast tone="error" message={refreshError}>
      <button type="button" className="settings-outline" disabled={refreshing} onClick={onRefresh}>
        {refreshing ? '正在刷新…' : '刷新扩展状态'}
      </button>
    </SettingsToast>}
    <div className="detail-body extension-detail-body">
      <div className="extension-detail-hero">
        <div className="extension-enable-row">
          <div className="extension-detail-heading-row">
            <span className="detail-icon" aria-hidden="true"><ExtensionIdentityIcon item={item} /></span>
            <div className="extension-detail-identity">
              <h2 title={item.name}>{item.name}</h2>
              <div className="extension-detail-sub">{[publisher, 'v' + item.version, extensionScopeLabel(item.scope)].filter(Boolean).join(' · ')}</div>
            </div>
          </div>
          <div className="extension-enable-controls">
            <span className={`extension-detail-state is-${stateTone}`}>{extensionStateLabel(item)}</span>
            <button type="button" className={`switch ${item.enabled ? 'is-on' : ''}`} role="switch" aria-checked={item.enabled}
              aria-label={`${item.enabled ? '停用' : '启用'} ${item.name}`} disabled={busy || disableBlocked}
              title={disableBlocked ? item.disableBlockedReason : undefined} onClick={() => onToggle(item, !item.enabled)}><span /></button>
          </div>
        </div>
        {item.manifest?.description && <p className="extension-detail-desc">{item.manifest.description}</p>}
        {disableBlocked && item.disableBlockedReason && <p className="extension-detail-action-note">{item.disableBlockedReason}</p>}
      </div>
      {item.blockedReason && <div className="extension-detail-notice is-error" role="status">
        <AlertTriangle aria-hidden="true" /><span>{item.blockedReason}</span>
      </div>}
      {settingsPanel && <section className="extension-detail-section" aria-label="扩展设置">
        <h3>扩展设置</h3>
        {settingsPanel}
      </section>}
      {displaySettings}
      <div className="extension-detail-disclosures" key={item.id}>
        {hasCapabilities && <CapabilityDisclosure expanded={expanded} summary={capabilitySummaryParts.join(' · ')}>
          <dl className="extension-detail-facts extension-capability-list">
            {contributedPanels.map(panel => <div key={panel.id}>
              <dt>{panel.slot === 'tool.view' ? '工具面板视图' : panel.slot === 'status.detail' ? '状态栏详情' : '会话摘要'}</dt>
              <CapabilityEntry title={panel.title || panel.id} description={panel.description} />
            </div>)}
            {contributedCommands.length > 0 && <div>
              <dt>快捷命令</dt>
              {contributedCommands.map(cmd => <CapabilityEntry key={cmd.id} title={cmd.title}
                identifier={`/${cmd.id}`} description={cmd.description} />)}
            </div>}
            {contributedComposer.length > 0 && <div>
              <dt>输入动作</dt>
              {contributedComposer.map(act => <CapabilityEntry key={act.id} title={act.title || act.id}
                description={act.description} />)}
            </div>}
            {contributedTools.length > 0 && <div>
              <dt>扩展工具</dt>
              {contributedTools.map(tool => <CapabilityEntry key={tool.name} identifier={tool.name}
                description={tool.description} />)}
            </div>}
            {contributedDataSources.length > 0 && <div>
              <dt>数据源</dt>
              {contributedDataSources.map(src => <CapabilityEntry key={src.id} title={src.title}
                identifier={src.id} description={src.description} />)}
            </div>}
          </dl>
        </CapabilityDisclosure>}
        <Accordion longContent className="extension-detail-source" summary={<><Shield aria-hidden="true" />来源与权限</>}
          badge={`${trustStatus} · ${permissionSummary}`} compact defaultOpen={!item.trusted}>
          <div className="extension-detail-disclosure-body">
            <dl className="extension-detail-facts">
              <div><dt>安装来源</dt><dd>{source ? <DetailValue label="安装来源" value={source} path /> : '未注明'}</dd></div>
              {pluginOwned && <div>
                <dt>所属插件</dt>
                <dd>
                  <code>{item.ownerPluginId}</code>
                  {pluginManaged && item.removeBlockedReason
                    ? <small>{item.removeBlockedReason}</small>
                    : item.managed && !item.userOverride && <span className="extension-detail-owner">插件托管</span>}
                </dd>
              </div>}
              {item.trustSource && <div>
                <dt>信任来源</dt>
                <dd>{item.trustSource === 'install' ? '安装时确认' : '设置页手动确认'}
                  {item.trustedAt && <span className="extension-detail-trusted-at">{dateText(item.trustedAt)}</span>}
                </dd>
              </div>}
              <div><dt>声明的权限</dt><dd>
                {permissions.length > 0 ? <ul className="extension-detail-permissions">
                  {permissions.map(permission => <li key={permission}>{PERMISSION_LABELS[permission] || permission}</li>)}
                </ul> : '未声明扩展权限'}
              </dd></div>
            </dl>
            <p className="extension-detail-callout">
              <Info aria-hidden="true" />
              <span>权限声明不代表运行隔离。扩展的 Node 代码在 Electron 主进程执行。</span>
            </p>
            {!pluginManaged && item.scope !== 'builtin' && !item.canRemove && item.removeBlockedReason && <p className="extension-detail-action-note">{item.removeBlockedReason}</p>}
          </div>
        </Accordion>
        <Accordion longContent className="extension-detail-technical" summary={<><Cpu aria-hidden="true" />技术与运行信息</>} compact>
          <div className="extension-detail-disclosure-body">
            <dl className="extension-detail-facts extension-detail-specs">
              <div><dt>层级</dt><dd>{extensionTierLabel(item.tier)}</dd></div>
              <div><dt>贡献能力</dt><dd>{contributions} 项</dd></div>
              <div><dt>安装时间</dt><dd>{dateText(item.installedAt)}</dd></div>
              <div><dt>最后更新</dt><dd>{dateText(item.updatedAt)}</dd></div>
            </dl>
            <dl className="extension-detail-facts">
              {installation && <div><dt>来源类型</dt><dd>{extensionSourceLabel(installation.sourceKind)}</dd></div>}
              <div><dt>扩展 ID</dt><dd><DetailValue label="扩展 ID" value={item.id} /></dd></div>
              <div><dt>运行时</dt><dd>{runtimeNames.length > 0
                ? <DetailValue label="运行时" value={runtimeNames.join(', ')} /> : '没有运行时名称'}</dd></div>
              {requirements.length > 0 && <div><dt>依赖</dt><dd><code>{requirements.join(', ')}</code></dd></div>}
              {contentHash && <div><dt>内容哈希</dt><dd><DetailValue label="内容哈希" value={contentHash} /></dd></div>}
              {versionHash && <div><dt>版本哈希</dt><dd><DetailValue label="版本哈希" value={versionHash} /></dd></div>}
            </dl>
            {installation && (installation.versions.length > 0 || installation.canRollback) && <section className="extension-detail-subsection">
              <div className="extension-detail-section-head">
                <h4>版本记录 <span>{installation.versions.length}</span></h4>
                {installation.canRollback && <button type="button" className="settings-outline extension-version-rollback" disabled={busy} onClick={() => onRollback(item)}>
                  <RotateCw aria-hidden="true" />回滚版本
                </button>}
              </div>
              <div className="extension-version-list">
                {installation.versions.map((version) => <div key={`${version.version}:${version.activatedAt}`} className={version.active ? 'is-active' : undefined}>
                  <span><strong>v{version.version}</strong>{version.active && <em>当前</em>}</span>
                  <small>{extensionSourceLabel(version.sourceKind)} · {dateText(version.activatedAt)}</small>
                </div>)}
              </div>
            </section>}
          </div>
        </Accordion>
      </div>
    </div>
    <footer className="detail-footer extension-detail-footer">
      <div className="extension-detail-footer-start">
        {pluginManaged ? <button type="button" className="settings-outline extension-detail-manage" disabled={busy}
          onClick={onOpenPlugins}><Package aria-hidden="true" />前往插件页</button> : builtinSettingsTarget && onOpenSettingsPage ? (
            <button type="button" className="settings-outline extension-detail-manage" disabled={busy}
              onClick={() => onOpenSettingsPage(builtinSettingsTarget.tab)}>
              <Settings2 aria-hidden="true" />{builtinSettingsTarget.label}
            </button>
          ) : item.scope !== 'builtin' && <button type="button" className="extension-detail-remove" disabled={busy || !item.canRemove}
            aria-label={`卸载 ${item.name}`} title={item.canRemove ? '卸载扩展' : item.removeBlockedReason}
            onClick={() => onDelete(item.id, item.name)}><Trash2 aria-hidden="true" />卸载</button>}
      </div>
      <div className="extension-detail-footer-end">
        {(item.scope === 'project' || (item.scope === 'user' && item.manifest.runtime?.durableEntry)) && <button
          type="button"
          className="settings-outline"
          disabled={busy || revokeBlocked}
          title={revokeBlocked ? item.disableBlockedReason : undefined}
          onClick={() => onTrust(item, !item.trusted)}
        >{item.trusted ? <ShieldX aria-hidden="true" /> : <ShieldCheck aria-hidden="true" />}{item.trusted ? '撤销信任' : '信任扩展'}</button>}
      </div>
    </footer>
    </>}
  </DetailDialog>;
}

import { ArrowLeft, ChevronRight, Copy, Ellipsis, ExternalLink, MessageSquareText, X } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { ActionMenu, type MenuAction } from '../../shared/ui/ActionMenu';
import { HintButton } from '../../shared/ui/HintButton';
import { SettingsTabs } from '../../shared/settings/SettingsTabs';
import { catalogCover, PluginPreview } from './PluginPreview';
import { LoadingIndicator } from '../../shared/ui/LoadingState';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { errorText } from '../../shared/lib/error-text';
import { PackageIcon } from '../../shared/ui/PackageIcon';
import type { ModalDismiss } from '../../shared/ui/useModalDialog';
import type { PluginInstallPreview, PluginMarketItem, StudioPluginSummary } from '../../types/global';
import type { PluginCatalogEntry } from './plugin-catalog';

type PluginProvides = StudioPluginSummary['provides'] | PluginMarketItem['provides'];
type ResourceSection = 'mcp' | 'skills' | 'extensions';
export type OpenPluginResource = (section: ResourceSection) => void;

function count(value: number | unknown[] | undefined) {
  return typeof value === 'number' ? value : value?.length ?? 0;
}

export type PluginResourceBadge = {
  kind: 'mcp' | 'skills' | 'cli' | 'extension';
  label: string;
};

export function pluginResourceBadges(provides: PluginProvides): PluginResourceBadge[] {
  const mcp = count(provides.mcp);
  const skills = count(provides.skills);
  const cli = count(provides.cli);
  const items: PluginResourceBadge[] = [];
  if (mcp) items.push({ kind: 'mcp', label: `${mcp} 个 MCP` });
  if (skills) items.push({ kind: 'skills', label: `${skills} 个技能` });
  if (cli) items.push({ kind: 'cli', label: `${cli} 个命令行工具` });
  if (provides.extension) items.push({ kind: 'extension', label: '界面扩展' });
  return items;
}

export function pluginResourceLabels(provides: PluginProvides) {
  return pluginResourceBadges(provides).map(item => item.label);
}

function PackageResources({
  provides,
  fallbackProvides,
  onOpen,
}: {
  provides: PluginProvides;
  fallbackProvides?: PluginMarketItem['provides'];
  onOpen?: OpenPluginResource;
}) {
  const mcpItems = Array.isArray(provides.mcp)
    ? provides.mcp
    : 'mcpDetails' in provides ? provides.mcpDetails : fallbackProvides?.mcpDetails;
  const fallbackSkills = new Map(
    (fallbackProvides?.skillDetails ?? []).map(item => [item.name || item.path, item.description || '']),
  );
  const rawSkillItems = Array.isArray(provides.skills)
    ? provides.skills
    : 'skillDetails' in provides ? provides.skillDetails : fallbackProvides?.skillDetails;
  const skillItems = rawSkillItems?.map(item => ({
    ...item,
    description: item.description || fallbackSkills.get(item.name || item.path) || '',
  }));
  const cliItems = Array.isArray(provides.cli)
    ? provides.cli
    : 'cliDetails' in provides ? provides.cliDetails : fallbackProvides?.cliDetails;
  const primaryExtension = typeof provides.extension === 'object' && provides.extension
    ? provides.extension
    : 'extensionDetails' in provides ? provides.extensionDetails : null;
  const fallbackExtension = fallbackProvides?.extensionDetails ?? null;
  const extensionInfo = primaryExtension
    ? {
      ...fallbackExtension,
      ...primaryExtension,
      toolDetails: primaryExtension.toolDetails?.length ? primaryExtension.toolDetails : fallbackExtension?.toolDetails,
      panels: primaryExtension.panels?.length ? primaryExtension.panels : fallbackExtension?.panels,
      commands: primaryExtension.commands?.length ? primaryExtension.commands : fallbackExtension?.commands,
    }
    : fallbackExtension;
  const toolItems = extensionInfo?.toolDetails?.length
    ? extensionInfo.toolDetails
    : (extensionInfo?.tools ?? []).map(name => ({ name, description: '' }));
  const panelItems = extensionInfo?.panels ?? [];
  const commandItems = extensionInfo?.commands ?? [];

  const uiEntries: ReactNode[] = [];
  for (const panel of panelItems) {
    uiEntries.push(
      <li key={`panel:${panel.id}`}>
        <div className="plugin-resource-row-head">
          <strong>{panel.title}</strong>
          <span className="plugin-resource-tag">{panel.scope === 'global' ? '主画布应用' : '工作台面板'}</span>
        </div>
        {panel.description && <small>{panel.description}</small>}
      </li>,
    );
  }
  for (const command of commandItems) {
    uiEntries.push(
      <li key={`cmd:${command.id}`}>
        <div className="plugin-resource-row-head">
          <code>/{command.id}</code>
          <span>{command.title}</span>
          <span className="plugin-resource-tag">快捷命令</span>
        </div>
        {command.description && <small>{command.description}</small>}
      </li>,
    );
  }
  if (!uiEntries.length && provides.extension) {
    uiEntries.push(
      <li key="ext:root">
        <div className="plugin-resource-row-head">
          <strong>{extensionInfo?.name || '界面扩展'}</strong>
          {extensionInfo?.path && <code>{extensionInfo.path}</code>}
        </div>
        {extensionInfo?.description && <small>{extensionInfo.description}</small>}
      </li>,
    );
  }

  const blocks: {
    title: string;
    total: number;
    entries?: ReactNode;
    section?: ResourceSection;
  }[] = [
    {
      title: '界面扩展',
      total: (panelItems.length + commandItems.length) || (provides.extension ? 1 : 0),
      section: 'extensions',
      entries: uiEntries,
    },
    {
      title: '智能体工具',
      total: toolItems.length,
      entries: toolItems.map(tool => (
        <li key={tool.name}>
          <code>{tool.name}</code>
          {tool.description && <small>{tool.description}</small>}
        </li>
      )),
    },
    {
      title: '技能',
      total: count(provides.skills),
      section: 'skills',
      entries: skillItems?.length
        ? skillItems.map(item => (
          <li key={item.path}>
            <code>{item.name || item.path}</code>
            {item.description && <small>{item.description}</small>}
          </li>
        ))
        : 'skillNames' in provides && provides.skillNames?.map(name => <li key={name}><code>{name}</code></li>),
    },
    {
      title: 'MCP 服务器',
      total: count(provides.mcp),
      section: 'mcp',
      entries: mcpItems?.length
        ? mcpItems.map(item => <li key={item.name}><code>{item.name}</code>{item.description && <small>{item.description}</small>}</li>)
        : 'mcpNames' in provides && provides.mcpNames?.map(name => <li key={name}><code>{name}</code></li>),
    },
    {
      title: '命令行工具',
      total: count(provides.cli),
      entries: cliItems?.length
        ? cliItems.map(item => <li key={item.id}>
          <span>{item.name}</span>
          {item.description && <small>{item.description}</small>}
          {item.commands?.map((command, index) => <code key={index}>{command.example || command.summary}</code>)}
        </li>)
        : 'cliNames' in provides && provides.cliNames?.map(name => <li key={name}><code>{name}</code></li>),
    },
  ];
  return <div className="plugin-resource-list">
    {blocks.filter(block => block.total).map(({ title, total, entries, section }) => <section className="plugin-resource-block" key={title}>
      <div>
        <h4>{title}</h4>
        <small>{total} 项</small>
        {section && onOpen && <button type="button" className="settings-text-button" onClick={() => onOpen(section)}>
          查看{title}<ChevronRight aria-hidden="true" />
        </button>}
      </div>
      {entries && (!Array.isArray(entries) || entries.length > 0) && <ul>{entries}</ul>}
    </section>)}
  </div>;
}

export type PluginSection = 'overview' | 'resources';
const sections = [{ value: 'overview', label: '概览' }, { value: 'resources', label: '能力' }] as const;

export function PluginDetail({
  item, installed, initialSection, inDrawer = false, busy, preparing, catalogUnavailable, openablePanelId,
  onOpenApp, onClose, onOpenResource, onInstall, onToggle, onUninstall,
}: PluginCatalogEntry & {
  initialSection?: PluginSection;
  inDrawer?: boolean;
  busy: boolean;
  preparing: boolean;
  catalogUnavailable: boolean;
  openablePanelId?: string;
  onOpenApp?: (panelId: string) => void;
  onClose: () => void;
  onOpenResource?: OpenPluginResource;
  onInstall: (listing: PluginMarketItem, origin: HTMLButtonElement) => void;
  onToggle: (plugin: StudioPluginSummary) => void;
  onUninstall: (plugin: StudioPluginSummary) => void;
}) {
  const showToast = useSettingsToast();
  const id = useId();
  const [section, setSection] = useState<PluginSection>(initialSection ?? 'overview');
  const [menu, setMenu] = useState<HTMLButtonElement>();
  const listing = 'sourceId' in item ? item : undefined;
  const version = installed?.version || listing?.latestVersion;
  const description = listing?.summary || item.description;
  const cover = catalogCover(item);
  const provides = installed?.provides ?? item.provides;
  const badges = pluginResourceBadges(provides);
  const actions: MenuAction[] = [];
  if (item.homepage) actions.push({ label: '项目主页', icon: ExternalLink,
    run: () => void window.piApi.openExternal(item.homepage).catch(error => showToast(errorText(error), 'error')) });
  if (installed) {
    if (installed.enabled) actions.push({ label: '停用插件', run: () => onToggle(installed) });
    if (listing && menu) actions.push({ label: installed.version === listing.latestVersion ? '重新安装' : '更换版本',
      disabled: catalogUnavailable, run: () => onInstall(listing, menu) });
    actions.push({ label: '卸载插件', destructive: true, dividerBefore: true, run: () => onUninstall(installed) });
  }
  if (inDrawer) {
    return (
      <section className="plugin-detail-page is-drawer" aria-label={`插件 ${item.name}`}>
        <div className="plugin-detail-drawer-head">
          <div className="plugin-drawer-topbar">
            <div className="plugin-drawer-id-group">
              <HintButton
                className="plugin-drawer-id-chip"
                hint="复制插件 ID"
                placement="below"
                aria-label="复制插件 ID"
                onClick={() => void navigator.clipboard.writeText(item.id).then(() => showToast('已复制插件 ID'), () => showToast('复制失败', 'error'))}
              >
                <code>{item.id}</code>
                <Copy aria-hidden="true" />
              </HintButton>
              {item.publisher && <span className="plugin-drawer-source-meta">{item.publisher}</span>}
              {listing && <span className="plugin-drawer-source-meta">{listing.sourceName}</span>}
            </div>
            <div className="plugin-drawer-window-controls">
              {!installed && listing && (
                <button
                  type="button"
                  className="plugin-drawer-cta"
                  disabled={busy || catalogUnavailable}
                  aria-busy={preparing || undefined}
                  onClick={event => onInstall(listing, event.currentTarget)}
                >
                  {preparing && <LoadingIndicator />}安装
                </button>
              )}
              {installed && !installed.enabled && (
                <button type="button" className="plugin-drawer-cta" disabled={busy} onClick={() => onToggle(installed)}>
                  启用
                </button>
              )}
              {installed?.enabled && openablePanelId && onOpenApp && (
                <HintButton
                  className="icon-button"
                  hint="打开应用"
                  placement="below"
                  aria-label="打开应用"
                  disabled={busy}
                  onClick={() => onOpenApp(openablePanelId)}
                >
                  <ExternalLink />
                </HintButton>
              )}
              {actions.length > 0 && (
                <HintButton
                  className="icon-button"
                  hint="更多插件操作"
                  placement="below"
                  aria-haspopup="menu"
                  aria-expanded={Boolean(menu)}
                  aria-label="更多插件操作"
                  disabled={busy}
                  onClick={event => setMenu(menu ? undefined : event.currentTarget)}
                >
                  <Ellipsis />
                </HintButton>
              )}
              <HintButton
                className="icon-button"
                hint="关闭"
                placement="below"
                aria-label="关闭插件详情"
                disabled={busy}
                onClick={onClose}
              >
                <X />
              </HintButton>
              {menu && <ActionMenu items={actions} anchor={menu} placement="below" align="end" onClose={() => setMenu(undefined)} />}
            </div>
          </div>

          <div className="plugin-drawer-identity">
            <span className="plugin-package-icon plugin-detail-icon">
              <PackageIcon source={item.iconDataUrl || installed?.iconDataUrl} name={item.name} />
            </span>
            <div className="plugin-detail-title">
              <div className="plugin-detail-heading-row">
                <h2>{item.name}</h2>
                {version && <span className="plugin-detail-pill">v{version}</span>}
                {installed && (
                  <span className={`plugin-detail-pill ${installed.enabled ? 'is-enabled' : 'is-disabled'}`}>
                    {installed.enabled && <i className="plugin-detail-status-dot" aria-hidden="true" />}
                    <span>{installed.enabled ? '已启用' : '已停用'}</span>
                  </span>
                )}
                {installed && listing && installed.version !== listing.latestVersion && (
                  <span className="plugin-drawer-update-note">来源 v{listing.latestVersion}</span>
                )}
              </div>
              {description && <p className="plugin-detail-summary">{description}</p>}
              {badges.length > 0 && (
                <div className="plugin-detail-badges is-inline" aria-label="包含能力">
                  {badges.map(badge => (
                    <button
                      type="button"
                      className="plugin-detail-badge"
                      key={badge.kind}
                      onClick={() => setSection('resources')}
                    >
                      {badge.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="plugin-drawer-tabs" role="tablist" aria-label="插件详情">
            {sections.map((tabItem) => (
              <button
                key={tabItem.value}
                id={`${id}-${tabItem.value}`}
                type="button"
                role="tab"
                aria-selected={section === tabItem.value}
                aria-controls={`${id}-panel`}
                className={`plugin-drawer-tab${section === tabItem.value ? ' is-active' : ''}`}
                onClick={() => setSection(tabItem.value)}
              >
                {tabItem.label}
              </button>
            ))}
          </div>
        </div>

        <div role="tabpanel" id={id + '-panel'} aria-labelledby={id + '-' + section} className="plugin-detail-drawer-body plugin-detail-content">
          {section === 'overview' ? <>
            {cover && <PluginPreview item={item} screenshot />}
            {cover && (
              <section className="plugin-example">
                <span className="plugin-example-icon" aria-hidden="true"><MessageSquareText /></span>
                <div className="plugin-example-copy">
                  <h3>在会话中试试</h3>
                  <p>{cover.example}</p>
                </div>
                <button
                  type="button"
                  className="icon-button"
                  aria-label="复制示例提示词"
                  title="复制提示词"
                  onClick={() => void navigator.clipboard.writeText(cover.example).then(() => showToast('已复制示例提示词'), () => showToast('复制失败', 'error'))}
                >
                  <Copy aria-hidden="true" />
                </button>
              </section>
            )}
            {item.description && item.description !== description && <p className="plugin-detail-prose">{item.description}</p>}
          </> : <PackageResources provides={provides} fallbackProvides={listing?.provides} onOpen={installed ? onOpenResource : undefined} />}
        </div>
      </section>
    );
  }

  return <section className="plugin-detail-page" aria-label={`插件 ${item.name}`}>
    <button className="plugin-detail-back" type="button" onClick={onClose} disabled={busy}><ArrowLeft />返回插件目录</button>

    <div className="settings-preference-card plugin-detail-hero-card">
      <header className="plugin-detail-header">
        <span className="plugin-package-icon plugin-detail-icon"><PackageIcon source={item.iconDataUrl || installed?.iconDataUrl} name={item.name} /></span>
        <div className="plugin-detail-title">
          <div className="plugin-detail-heading-row">
            <h2>{item.name}</h2>
            {version && <span className="plugin-detail-pill">v{version}</span>}
            {installed && (
              <span className={`plugin-detail-pill ${installed.enabled ? 'is-enabled' : 'is-disabled'}`}>
                {installed.enabled ? '已启用' : '已停用'}
              </span>
            )}
          </div>
          {description && <p className="plugin-detail-summary">{description}</p>}
        </div>
        <div className="plugin-detail-actions">
          {!installed && listing && <button className="settings-save" disabled={busy || catalogUnavailable} aria-busy={preparing || undefined}
            onClick={event => onInstall(listing, event.currentTarget)}>{preparing && <LoadingIndicator />}安装</button>}
          {installed && !installed.enabled && <button className="settings-save" disabled={busy} onClick={() => onToggle(installed)}>启用</button>}
          {installed?.enabled && openablePanelId && onOpenApp && <button className="settings-save" disabled={busy}
            onClick={() => onOpenApp(openablePanelId)}>打开应用</button>}
          {actions.length > 0 && <button type="button" className="icon-button" aria-haspopup="menu" aria-expanded={Boolean(menu)}
            aria-label="更多插件操作" title="更多插件操作" disabled={busy}
            onClick={event => setMenu(menu ? undefined : event.currentTarget)}><Ellipsis /></button>}
          {menu && <ActionMenu items={actions} anchor={menu} placement="below" align="end" onClose={() => setMenu(undefined)} />}
        </div>
      </header>
      <div className="plugin-detail-subbar">
        <SettingsTabs tabs={sections} id={id} label="插件详情" value={section} onChange={setSection} />
        {badges.length > 0 && (
          <div className="plugin-detail-badges" aria-label="包含能力">
            {badges.map(badge => <span className="plugin-detail-badge" key={badge.kind}>{badge.label}</span>)}
          </div>
        )}
      </div>
    </div>

    <div role="tabpanel" id={id + '-panel'} aria-labelledby={id + '-' + section} className="settings-preference-card plugin-detail-content">
      {section === 'overview' ? <>
        {cover && <PluginPreview item={item} screenshot />}
        {cover && (
          <section className="plugin-example">
            <span className="plugin-example-icon" aria-hidden="true"><MessageSquareText /></span>
            <div className="plugin-example-copy">
              <h3>在会话中试试</h3>
              <p>{cover.example}</p>
            </div>
            <button
              type="button"
              className="icon-button"
              aria-label="复制示例提示词"
              title="复制提示词"
              onClick={() => void navigator.clipboard.writeText(cover.example).then(() => showToast('已复制示例提示词'), () => showToast('复制失败', 'error'))}
            >
              <Copy aria-hidden="true" />
            </button>
          </section>
        )}
        {item.description && item.description !== description && <p className="plugin-detail-prose">{item.description}</p>}
        <div className="plugin-detail-meta">
          <div className="plugin-detail-facts">
            {item.publisher && <span>{item.publisher}</span>}
            {listing && <span>{listing.sourceName}</span>}
            {installed && listing && installed.version !== listing.latestVersion && <span>来源版本 v{listing.latestVersion}</span>}
          </div>
          <div className="plugin-detail-id">
            <code>{item.id}</code>
            <button type="button" className="icon-button" aria-label="复制插件 ID" title="复制插件 ID"
              onClick={() => void navigator.clipboard.writeText(item.id).then(() => showToast('已复制插件 ID'), () => showToast('复制失败', 'error'))}><Copy /></button>
          </div>
        </div>
      </> : <PackageResources provides={provides} fallbackProvides={listing?.provides} onOpen={installed ? onOpenResource : undefined} />}
    </div>
  </section>;
}

export function PluginInstallReview({ preview, busy, error, onClose, onSubmit }: {
  preview: PluginInstallPreview;
  busy: boolean;
  error: string;
  onClose: () => void;
  onSubmit: (dismiss: ModalDismiss) => void;
}) {
  const action = preview.upgrade ? '安装此版本' : preview.existingVersion ? '重新安装' : '确认安装';
  return <SettingsDialog wide className="plugin-form-dialog" title="安装预览" description="确认插件版本和附带资源后继续。"
    action={action} busyAction="正在安装…" busy={busy} loading={false} unavailable={!preview.canInstall}
    error={error || null} autoFocusFirstField={false} onClose={onClose} onSubmit={onSubmit}>
    <div className="plugin-flat-form plugin-install-review">
      <section className="plugin-flat-section">
        <div className="plugin-review-hero">
          <span className="plugin-package-icon"><PackageIcon source={preview.iconDataUrl} name={preview.name} /></span>
          <div className="plugin-review-hero-copy">
            <h3>{preview.name}</h3>
            {preview.description && <p>{preview.description}</p>}
          </div>
        </div>
        <dl className="detail-list plugin-review-facts">
          <div><dt>插件 ID</dt><dd><code>{preview.id}</code></dd></div>
          {preview.publisher && <div><dt>发布者</dt><dd>{preview.publisher}</dd></div>}
          {preview.existingVersion && <div><dt>已装版本</dt><dd>v{preview.existingVersion}</dd></div>}
          <div><dt>安装版本</dt><dd>v{preview.version}</dd></div>
        </dl>
      </section>
      {pluginResourceLabels(preview.provides).length > 0 && <section className="plugin-flat-section">
        <h3>附带资源</h3>
        <PackageResources provides={preview.provides} />
      </section>}
      {preview.collisions.length > 0 && <section className="plugin-flat-section plugin-install-conflicts" role="alert">
        <h3>名称冲突</h3>
        <p>请先处理下列同名资源，再重新准备安装。</p>
        <ul>{preview.collisions.map(item => <li key={`${item.kind}:${item.name}`}>
          {item.kind === 'mcp' ? 'MCP 服务器' : '扩展'} · <code>{item.name}</code>
        </li>)}</ul>
      </section>}
    </div>
  </SettingsDialog>;
}

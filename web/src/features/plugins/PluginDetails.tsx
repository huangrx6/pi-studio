import { PathLabel } from '../../shared/files/PathLabel';
import {
  Ellipsis,
  ArrowUpCircle,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  Globe,
  MessageSquareText,
  Power,
  PowerOff,
  RefreshCw,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { useId, useMemo, useState, type ReactNode } from 'react';
import { ActionMenu, type MenuAction } from '../../shared/ui/ActionMenu';
import { Select } from '../../shared/ui/Select';
import { SettingsTabs } from '../../shared/settings/SettingsTabs';
import { catalogCover, libraryArt, PluginPreview } from './PluginPreview';
import { LoadingIndicator } from '../../shared/ui/LoadingState';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { errorText } from '../../shared/lib/error-text';
import { PackageIcon } from '../../shared/ui/PackageIcon';
import type { ModalDismiss } from '../../shared/ui/useModalDialog';
import type { PluginInstallPreview, PluginMarketItem, StudioPluginSummary } from '../../types/global';
import {
  comparePluginVersions,
  formatPluginTimestamp,
  getPluginVersionRelation,
  pluginCategoryLabel,
  type PluginCatalogEntry,
  type PluginVersionRelation,
} from './plugin-catalog';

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
          {extensionInfo?.path && <PathLabel path={extensionInfo.path} />}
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
            {item.name ? <code>{item.name}</code> : <PathLabel path={item.path} />}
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

function VersionManagementCard({
  item,
  listing,
  installed,
  versionRelation,
  latestActionInHeader,
  busy,
  preparing,
  catalogUnavailable,
  onInstall,
}: {
  item: PluginMarketItem | StudioPluginSummary;
  listing?: PluginMarketItem;
  installed?: StudioPluginSummary;
  versionRelation: PluginVersionRelation;
  latestActionInHeader: boolean;
  busy: boolean;
  preparing: boolean;
  catalogUnavailable: boolean;
  onInstall: (listing: PluginMarketItem, origin: HTMLButtonElement, version?: string) => void;
}) {
  const showToast = useSettingsToast();
  const availableVersions = useMemo(() => {
    const raw = listing?.versions ?? [];
    const seen = new Set<string>();
    const list: string[] = [];
    for (const entry of raw) {
      const ver = entry?.version?.trim();
      if (ver && !seen.has(ver)) {
        seen.add(ver);
        list.push(ver);
      }
    }
    if (listing?.latestVersion && !seen.has(listing.latestVersion)) {
      list.unshift(listing.latestVersion);
    }
    return list.sort((a, b) => comparePluginVersions(b, a));
  }, [listing]);

  const defaultSelected = listing?.latestVersion || availableVersions[0] || installed?.version || '';
  const [selectedVersion, setSelectedVersion] = useState(defaultSelected);
  const activeSelected = availableVersions.includes(selectedVersion) ? selectedVersion : defaultSelected;
  const currentVersion = installed?.version || listing?.latestVersion || '';
  const timestamp = installed ? formatPluginTimestamp(installed.updatedAt || installed.installedAt) : '';
  const sourceLabel = listing?.sourceName || (installed ? '本地安装' : '—');
  const hasMultipleVersions = availableVersions.length > 1;

  const showVersionAction = !latestActionInHeader || activeSelected !== listing?.latestVersion;
  const selectedIsCurrent = Boolean(installed && activeSelected === installed.version);
  const selectedIsUpgrade = Boolean(installed && activeSelected && comparePluginVersions(activeSelected, installed.version) > 0);
  const versionButtonLabel = !installed
    ? `安装 v${activeSelected}`
    : selectedIsCurrent
      ? '重新安装'
      : selectedIsUpgrade
        ? `更新到 v${activeSelected}`
        : `切换到 v${activeSelected}`;

  return (
    <section className={`plugin-version-card${versionRelation === 'update' ? ' is-update' : ''}`} aria-label="版本与安装信息">
      <div className="plugin-version-card-head">
        <h3>版本与安装</h3>
        {versionRelation === 'update' && listing ? (
          <span className="plugin-version-tag is-update">可更新至 v{listing.latestVersion}</span>
        ) : versionRelation === 'latest' ? (
          <span className="plugin-version-tag is-latest">已是最新版本</span>
        ) : versionRelation === 'ahead' && listing ? (
          <span className="plugin-version-tag">来源版本 v{listing.latestVersion}</span>
        ) : !installed && (
          <span className="plugin-version-tag">未安装</span>
        )}
      </div>

      <dl className="plugin-version-grid">
        <div>
          <dt>{installed ? '当前版本' : '最新版本'}</dt>
          <dd className="is-mono">{currentVersion ? `v${currentVersion}` : '—'}</dd>
        </div>
        {item.publisher && <div><dt>发布者</dt><dd title={item.publisher}>{item.publisher}</dd></div>}
        {sourceLabel !== item.publisher && <div><dt>插件来源</dt><dd title={sourceLabel}>{sourceLabel}</dd></div>}
        {item.category && <div><dt>分类</dt><dd>{pluginCategoryLabel(item.category)}</dd></div>}
        {timestamp && <div>
          <dt>{installed?.updatedAt && installed.updatedAt !== installed.installedAt ? '更新时间' : '安装时间'}</dt>
          <dd className="is-mono">{timestamp}</dd>
        </div>}
        <div>
          <dt>插件 ID</dt>
          <dd>
            <button type="button" className="plugin-copy-id" title={item.id} aria-label="复制插件 ID"
              onClick={() => void navigator.clipboard.writeText(item.id).then(() => showToast('已复制插件 ID'), () => showToast('复制失败', 'error'))}>
              <code>{item.id}</code><Copy aria-hidden="true" />
            </button>
          </dd>
        </div>
      </dl>

      {listing && (hasMultipleVersions || (installed && showVersionAction)) && (
        <div className="plugin-version-footer">
          {hasMultipleVersions && (
            <div className="plugin-version-picker">
              <Select
                label="选择插件版本"
                value={activeSelected}
                disabled={busy || catalogUnavailable}
                options={availableVersions.map(ver => {
                  const tags: string[] = [];
                  if (installed?.version === ver) tags.push('当前');
                  if (listing.latestVersion === ver) tags.push('最新');
                  return {
                    value: ver,
                    label: tags.length ? `v${ver} (${tags.join(' · ')})` : `v${ver}`,
                  };
                })}
                onChange={setSelectedVersion}
              />
            </div>
          )}
          {showVersionAction && <button
            type="button"
            className="plugin-drawer-btn secondary-button"
            disabled={busy || catalogUnavailable}
            aria-busy={preparing || undefined}
            onClick={event => onInstall(listing, event.currentTarget, hasMultipleVersions ? activeSelected : listing.latestVersion)}
          >
            {preparing ? <LoadingIndicator /> : selectedIsUpgrade ? <ArrowUpCircle aria-hidden="true" /> : <RotateCcw aria-hidden="true" />}
            <span>{versionButtonLabel}</span>
          </button>}
        </div>
      )}
    </section>
  );
}

export function PluginDetail({
  item, installed, initialSection, busy, preparing, checkingUpdate = false, catalogUnavailable, openablePanelId,
  onOpenApp, onOpenResource, onInstall, onCheckUpdate, onToggle, onUninstall,
}: PluginCatalogEntry & {
  initialSection?: PluginSection;
  busy: boolean;
  preparing: boolean;
  checkingUpdate?: boolean;
  catalogUnavailable: boolean;
  openablePanelId?: string;
  onOpenApp?: (panelId: string) => void;
  onOpenResource?: OpenPluginResource;
  onInstall: (listing: PluginMarketItem, origin: HTMLButtonElement, version?: string) => void;
  onCheckUpdate?: (listing: PluginMarketItem, installed?: StudioPluginSummary) => void;
  onToggle: (plugin: StudioPluginSummary) => void;
  onUninstall: (plugin: StudioPluginSummary) => void;
}) {
  const showToast = useSettingsToast();
  const id = useId();
  const [section, setSection] = useState<PluginSection>(initialSection ?? 'overview');
  const listing = 'sourceId' in item ? item : undefined;
  const [menuAnchor, setMenuAnchor] = useState<HTMLButtonElement | null>(null);
  const versionRelation = getPluginVersionRelation(installed?.version, listing?.latestVersion);
  const hasUpdate = Boolean(installed && listing && versionRelation === 'update');
  const description = item.description || listing?.summary || installed?.description;
  const cover = catalogCover(item);
  const artwork = libraryArt.get(item.id);
  const provides = installed?.provides ?? item.provides;

  const openHomepage = () => {
    if (!item.homepage) return;
    void window.piApi.openExternal(item.homepage).catch(error => showToast(errorText(error), 'error'));
  };

  const menu: MenuAction[] = [];
  if (item.homepage) menu.push({ label: '打开项目主页', icon: Globe, run: openHomepage });
  const canOpen = installed?.enabled && openablePanelId && onOpenApp;
  const updateInHeader = hasUpdate && installed?.enabled && !canOpen;
  if (installed && listing && onCheckUpdate && !hasUpdate && (canOpen || !installed.enabled)) {
    menu.push({
      label: checkingUpdate ? '检查中…' : '检查更新', icon: RefreshCw, disabled: checkingUpdate,
      run: () => onCheckUpdate(listing, installed),
    });
  }
  if (installed) {
    if (installed.enabled) menu.push({ label: '停用插件', icon: PowerOff, run: () => onToggle(installed) });
    menu.push({ label: '卸载插件', icon: Trash2, destructive: true, dividerBefore: true, run: () => onUninstall(installed) });
  }

  function primaryAction() {
    if (!installed && listing) {
      return <button type="button" className="plugin-drawer-btn primary-button" disabled={busy || catalogUnavailable}
        aria-busy={preparing || undefined} onClick={event => onInstall(listing, event.currentTarget)}>
        {preparing ? <LoadingIndicator /> : <Download aria-hidden="true" />}安装
      </button>;
    }
    if (canOpen) {
      return <button type="button" className="plugin-drawer-btn primary-button" disabled={busy} onClick={() => onOpenApp(openablePanelId)}>
        <ExternalLink aria-hidden="true" />打开应用
      </button>;
    }
    if (installed && !installed.enabled) {
      return <button type="button" className="plugin-drawer-btn primary-button" disabled={busy} onClick={() => onToggle(installed)}>
        <Power aria-hidden="true" />启用插件
      </button>;
    }
    if (listing && updateInHeader) {
      return <button type="button" className="plugin-drawer-btn primary-button" disabled={busy || catalogUnavailable}
        aria-busy={preparing || undefined} onClick={event => onInstall(listing, event.currentTarget, listing.latestVersion)}>
        {preparing ? <LoadingIndicator /> : <ArrowUpCircle aria-hidden="true" />}更新
      </button>;
    }
    if (installed && listing && onCheckUpdate) {
      return <button type="button" className="plugin-drawer-btn secondary-button" disabled={busy || checkingUpdate}
        aria-busy={checkingUpdate || undefined} onClick={() => onCheckUpdate(listing, installed)}>
        <RefreshCw className={checkingUpdate ? 'spin' : undefined} aria-hidden="true" />{checkingUpdate ? '检查中…' : '检查更新'}
      </button>;
    }
    return null;
  }

  return (
    <section className="plugin-detail-page" aria-label={`插件 ${item.name}`}>
      <header className="plugin-detail-drawer-head">
        <div className="plugin-drawer-toolbar">
          <div className="plugin-drawer-identity">
            {artwork ? <img className="plugin-detail-print" src={artwork} alt="" /> :
              <span className="plugin-detail-icon"><PackageIcon source={item.iconDataUrl || installed?.iconDataUrl} name={item.name} /></span>}
            <span className="plugin-detail-status">
              <strong title={item.name}>{item.name}</strong>
              <span>{installed ? installed.enabled ? '已启用' : '已停用' : '未安装'}</span>
            </span>
          </div>
          <div className="plugin-drawer-actions" role="group" aria-label="插件操作">
            {primaryAction()}
            {menu.length > 0 && <button type="button" className="icon-button" aria-label="更多插件操作" title="更多插件操作"
              aria-haspopup="menu" aria-expanded={!!menuAnchor} disabled={busy}
              onClick={event => setMenuAnchor(menuAnchor ? null : event.currentTarget)}>
              <Ellipsis />
            </button>}
            {menuAnchor && !busy && <ActionMenu anchor={menuAnchor} placement="below" align="end" items={menu}
              onClose={() => setMenuAnchor(null)} />}
          </div>
        </div>
        <SettingsTabs panel tabs={sections} id={id} label="插件详情" value={section} onChange={setSection} />
      </header>
      <div role="tabpanel" id={id + '-panel'} aria-labelledby={id + '-' + section} key={section}
        className="plugin-detail-drawer-body plugin-detail-content">
        {section === 'overview' ? <>
          {(cover?.image || cover?.art) && <PluginPreview item={item} screenshot />}
          {description && <section className="plugin-detail-prose">
            <h3>插件介绍</h3>
            <p>{description}</p>
          </section>}
          {cover?.example && (
            <section className="plugin-example">
              <h3><MessageSquareText aria-hidden="true" />在会话中试试</h3>
              <button type="button" className="icon-button" aria-label="复制示例提示词" title="复制提示词"
                onClick={() => void navigator.clipboard.writeText(cover.example).then(() => showToast('已复制示例提示词'), () => showToast('复制失败', 'error'))}>
                <Copy aria-hidden="true" />
              </button>
              <p>{cover.example}</p>
            </section>
          )}
          <VersionManagementCard item={item} listing={listing} installed={installed} versionRelation={versionRelation}
            latestActionInHeader={!installed || Boolean(updateInHeader)}
            busy={busy} preparing={preparing} catalogUnavailable={catalogUnavailable} onInstall={onInstall} />
        </> : <PackageResources provides={provides} fallbackProvides={listing?.provides} onOpen={installed ? onOpenResource : undefined} />}
      </div>
    </section>
  );
}

export function PluginInstallReview({ preview, execution, busy, error, onClose, onRequestClose, onSubmit }: {
  preview: Omit<PluginInstallPreview, 'token'>;
  execution?: { id: string; name: string; version: string; contentHash: string };
  busy: boolean;
  error: string;
  onClose: () => void;
  onRequestClose?: (dismiss: ModalDismiss) => void;
  onSubmit: (dismiss: ModalDismiss) => void;
}) {
  const action = execution ? (preview.upgrade ? '更新并信任' : '安装并信任') : preview.upgrade
    ? `更新到 v${preview.version}`
    : preview.existingVersion
      ? (preview.existingVersion === preview.version ? '重新安装' : `切换到 v${preview.version}`)
      : '确认安装';
  const busyAction = preview.upgrade ? '正在更新…' : '正在安装…';
  return <SettingsDialog wide className="plugin-form-dialog" title={preview.upgrade ? '更新预览' : '安装预览'}
    action={action} busyAction={busyAction} busy={busy} loading={false} unavailable={!preview.canInstall}
    error={error || null} autoFocusFirstField={false} confirmDiscard={false} confirmSave={false}
    onClose={onClose} onRequestClose={onRequestClose} onSubmit={onSubmit}>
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
      {execution && <section className="plugin-flat-section plugin-review-trust" aria-label="扩展信任">
        <h3>此插件会在电脑上运行代码</h3>
        <p>它可以访问你有权限访问的文件和其他本机资源。</p>
        <details>
          <summary>查看扩展授权详情</summary>
          <dl className="detail-list plugin-review-facts">
            <div><dt>扩展</dt><dd>{execution.name} <code>{execution.id} · v{execution.version}</code></dd></div>
            <div><dt>安装范围</dt><dd>用户</dd></div>
            <div><dt>来源</dt><dd><code>{preview.source}</code></dd></div>
            <div><dt>内容摘要</dt><dd><code>{execution.contentHash}</code></dd></div>
          </dl>
        </details>
      </section>}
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

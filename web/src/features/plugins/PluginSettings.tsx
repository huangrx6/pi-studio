import { changeStudioPage } from '../../shared/lib/studio-transition';
import { FolderOpen, Plus, RotateCw, Settings2 } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { ActionMenu } from '../../shared/ui/ActionMenu';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { SideDrawer } from '../../shared/ui/SideDrawer';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { errorText } from '../../shared/lib/error-text';
import { useSurfaceActive } from '../../shared/lib/surface-visibility';
import type { ModalDismiss } from '../../shared/ui/useModalDialog';
import type { PluginInstallPreview, PluginMarketItem, SettingsSnapshot, StudioPluginSummary } from '../../types/global';
import { PluginDetail, PluginInstallReview, type OpenPluginResource, type PluginSection } from './PluginDetails';
import { PluginCatalog } from './PluginCatalog';
import { getPluginVersionRelation } from './plugin-catalog';
import { getPluginMarket, loadPluginMarket, subscribePluginMarket } from './plugin-market';
import { PluginSources } from './PluginSources';
import { PluginWorkspaceAction } from './PluginWorkspaceHeader';
import './styles/plugin-workspace.css';
import './styles/plugin-settings.css';

type Operation = 'prepare' | 'install' | 'toggle' | 'uninstall';

export function PluginSettings({
  plugins,
  busy,
  cwd,
  toolbar,
  catalogVisit,
  showStatusFilter = false,
  openablePanels,
  onOpenApp,
  onChanged,
  onOpenResource,
  refreshingInstalled,
  onRefreshInstalled,
}: {
  plugins: readonly StudioPluginSummary[];
  busy: boolean;
  cwd: string;
  toolbar: HTMLDivElement | null;
  catalogVisit?: number;
  showStatusFilter?: boolean;
  openablePanels?: ReadonlyMap<string, string>;
  onOpenApp?: (panelId: string) => void;
  onChanged: (settings: SettingsSnapshot, message: string) => void;
  onOpenResource?: OpenPluginResource;
  refreshingInstalled?: boolean;
  onRefreshInstalled?: () => Promise<void>;
}) {
  const showToast = useSettingsToast();
  const confirmation = useActionConfirmation();
  const [operation, setOperation] = useState<Operation>();
  const [preparingId, setPreparingId] = useState('');
  const lock = useRef<Operation | undefined>(undefined);
  const active = useRef(false);
  const visible = useSurfaceActive();
  const reviewToken = useRef('');
  const reviewOrigin = useRef<HTMLButtonElement>();
  const reviewSource = useRef<string>();
  const [localMenu, setLocalMenu] = useState<HTMLButtonElement>();
  const [detail, setDetail] = useState<{ id: string; sourceId?: string; section?: PluginSection }>();
  const pageRef = useRef<HTMLDivElement>(null);
  const [review, setReview] = useState<PluginInstallPreview>();
  const [installError, setInstallError] = useState('');
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const { catalog, loading: catalogLoading, error: catalogError } = useSyncExternalStore(subscribePluginMarket, getPluginMarket);
  const refreshing = catalogLoading || refreshingInstalled;
  const locked = busy || operation !== undefined;
  const catalogUnavailable = (!catalog && catalogLoading) || Boolean(catalogError);
  const installed = detail && plugins.find(plugin => plugin.id === detail.id);
  const detailListings = detail?.sourceId ? catalog?.catalogs.find(source => source.source.id === detail.sourceId)?.plugins : catalog?.plugins;
  const detailItem = detail && (detailListings?.find(item => item.id === detail.id) ?? installed);

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      if (lock.current !== 'install') disposeReview();
    };
  }, []);

  useEffect(() => {
    void loadPluginMarket();
    setDetail(undefined);
  }, [catalogVisit]);

  useEffect(() => {
    if (!visible) {
      setDetail(undefined);
      setLocalMenu(undefined);
    }
  }, [visible]);

  const refreshCatalog = () => { void loadPluginMarket(true); };

  function disposeReview() {
    const token = reviewToken.current;
    reviewToken.current = '';
    if (token) void window.piApi.disposePluginInstall(token).catch(() => {});
  }

  function focusOrigin(origin: HTMLButtonElement) {
    requestAnimationFrame(() => {
      if (active.current && origin.isConnected) origin.focus({ preventScroll: true });
    });
  }

  function closeReview() {
    const origin = reviewOrigin.current;
    reviewOrigin.current = undefined;
    disposeReview();
    setReview(undefined);
    if (origin) focusOrigin(origin);
  }

  function begin(next: Operation) {
    if (busy || lock.current) return false;
    lock.current = next;
    setOperation(next);
    return true;
  }

  function finish() {
    lock.current = undefined;
    if (active.current) {
      setOperation(undefined);
      setPreparingId('');
    }
  }

  async function prepare(origin: HTMLButtonElement, load: () => Promise<PluginInstallPreview | undefined>, sourceId?: string, targetId = '') {
    if (!begin('prepare')) return;
    setPreparingId(targetId);
    try {
      const preview = await load();
      if (!preview) return;
      reviewToken.current = preview.token;
      if (!active.current) {
        disposeReview();
        return;
      }
      reviewOrigin.current = origin;
      reviewSource.current = sourceId;
      setInstallError('');
      if (preview.requiresExecutionReview && preview.canInstall) {
        lock.current = 'install';
        setOperation('install');
        await installPreview(preview);
      } else setReview(preview);
    } catch (error) {
      if (active.current) showToast(errorText(error), 'error');
    } finally {
      finish();
      if (!reviewOrigin.current) focusOrigin(origin);
    }
  }

  function prepareLocal(kind: 'directory' | 'package', origin: HTMLButtonElement) {
    void prepare(origin, async () => {
      const source = await window.piApi.pickPluginSource(kind);
      if (source && active.current) return window.piApi.preparePluginInstall({ source });
    });
  }

  function prepareMarket(item: PluginMarketItem, origin: HTMLButtonElement, version?: string) {
    void prepare(origin, () => window.piApi.prepareMarketPlugin({
      id: item.id,
      sourceId: item.sourceId,
      version: version || item.latestVersion || undefined,
    }), item.sourceId, item.id);
  }

  async function handleCheckUpdate(item: PluginMarketItem, current?: StudioPluginSummary) {
    if (checkingUpdate || locked) return;
    setCheckingUpdate(true);
    try {
      const nextCatalog = await loadPluginMarket(true);
      if (!active.current) return;
      const latestState = getPluginMarket();
      if (latestState.error && !nextCatalog) {
        showToast(`检查更新失败：${latestState.error}`, 'error');
        return;
      }
      const sourceCatalog = nextCatalog?.catalogs.find(entry => entry.source.id === item.sourceId);
      const sourceError = sourceCatalog?.error || nextCatalog?.errors.find(entry => entry.sourceId === item.sourceId)?.message;
      const refreshed = sourceCatalog?.plugins.find(entry => entry.id === item.id)
        ?? nextCatalog?.plugins.find(entry => entry.id === item.id);
      if (sourceError && !refreshed) {
        showToast(`检查更新失败：${sourceError}`, 'error');
        return;
      }
      const latestVersion = refreshed?.latestVersion || item.latestVersion;
      const installedVersion = current?.version;
      const relation = getPluginVersionRelation(installedVersion, latestVersion);
      if (relation === 'update') {
        showToast(`发现新版本 v${latestVersion}`, 'info');
      } else if (relation === 'ahead') {
        showToast(`当前版本 v${installedVersion} 高于来源版本 v${latestVersion}`, 'info');
      } else if (latestVersion) {
        showToast(`已是最新版本 v${latestVersion}`, 'success');
      } else {
        showToast('插件目录已刷新', 'success');
      }
    } finally {
      if (active.current) setCheckingUpdate(false);
    }
  }

  async function install(dismiss: ModalDismiss) {
    if (!review?.canInstall || !begin('install')) return;
    try { await installPreview(review, dismiss); }
    finally { finish(); }
  }

  async function installPreview(preview: PluginInstallPreview, dismiss?: ModalDismiss) {
    setInstallError('');
    try {
      const result = await window.piApi.installPlugin({ token: preview.token, cwd });
      if (result.cancelled) {
        if (dismiss) await dismiss(closeReview);
        else closeReview();
        return;
      }
      reviewToken.current = '';
      reviewOrigin.current = undefined;
      const doneMessage = preview.upgrade
        ? '插件已更新'
        : preview.existingVersion
          ? (preview.existingVersion === preview.version ? '插件已重新安装' : '插件版本已切换')
          : '插件已安装';
      onChanged(result.settings, doneMessage);
      const finishReview = () => {
        reviewSource.current = undefined;
        setReview(undefined);
      };
      if (dismiss) await dismiss(finishReview);
      else if (active.current) finishReview();
    } catch (error) {
      if (active.current && dismiss) setInstallError(errorText(error));
      else if (active.current) {
        closeReview();
        showToast(errorText(error), 'error');
      } else disposeReview();
    }
  }

  async function toggle(plugin: StudioPluginSummary) {
    if (!begin('toggle')) return;
    const enabled = !plugin.enabled;
    try {
      const { settings } = await window.piApi.setPluginEnabled({ id: plugin.id, enabled, cwd });
      onChanged(settings, enabled ? '插件已启用' : '插件已停用');
    } catch (error) {
      showToast(errorText(error), 'error');
    } finally {
      finish();
    }
  }

  async function uninstall(plugin: StudioPluginSummary) {
    if (locked) return;
    const accepted = await confirmation.confirm({
      title: `卸载插件「${plugin.name}」？`,
      description: '将移除该插件及其托管资源，保留已自定义的资源配置。',
      confirmLabel: '卸载插件',
      tone: 'danger',
    });
    if (!accepted || !active.current || !begin('uninstall')) return;
    try {
      const { settings } = await window.piApi.uninstallPlugin({ id: plugin.id, cwd });
      onChanged(settings, '插件已卸载');
      if (active.current) setDetail(undefined);
    } catch (error) {
      showToast(errorText(error), 'error');
    } finally {
      finish();
    }
  }

  return <div className="plugin-settings-page" ref={pageRef}>
    {toolbar && createPortal(<>
      <PluginWorkspaceAction label="刷新目录" ariaLabel="刷新插件与目录" icon={<RotateCw className={refreshing ? 'spin' : undefined} aria-hidden="true" />}
        disabled={refreshing || locked} onClick={() => { refreshCatalog(); void onRefreshInstalled?.(); }} />
      {!showStatusFilter && <PluginWorkspaceAction label="管理插件源" icon={<Settings2 aria-hidden="true" />} disabled={locked} onClick={() => setSourcesOpen(true)} />}
      <PluginWorkspaceAction label={showStatusFilter ? "添加插件" : "本地安装"} icon={showStatusFilter ? <Plus /> : <FolderOpen />} primary disabled={locked}
        aria-haspopup="menu" aria-expanded={Boolean(localMenu)} onClick={event => setLocalMenu(localMenu ? undefined : event.currentTarget)} />
    </>, toolbar)}
    <PluginCatalog
      plugins={plugins}
      catalog={catalog}
      loading={catalogLoading}
      error={catalogError}
      busy={locked}
      catalogUnavailable={catalogUnavailable}
      preparingId={operation === 'prepare' ? preparingId : ''}
      showStatusFilter={showStatusFilter}
      searchHost={showStatusFilter ? toolbar : null}
      openablePanels={openablePanels}
      onOpenApp={onOpenApp}
      onToggle={toggle}
      onInstall={prepareMarket}
      onOpen={({ item }, section) => void changeStudioPage('panel', () => {
        setDetail({ id: item.id, sourceId: 'sourceId' in item ? item.sourceId : undefined, section });
      })}
    />
    {localMenu && <ActionMenu anchor={localMenu} placement="below" align="end" onClose={() => setLocalMenu(undefined)} items={[
      { label: '选择插件目录…', run: () => prepareLocal('directory', localMenu) },
      { label: '选择插件包…', run: () => prepareLocal('package', localMenu) },
      ...(showStatusFilter ? [{ label: '管理插件源', icon: Settings2, dividerBefore: true, run: () => setSourcesOpen(true) }] : []),
    ]} />}
    {visible && detailItem && (
      <SideDrawer title="插件详情" closeLabel="关闭插件详情" closeDisabled={locked} layout="list"
        itemKey={detailItem.id}
        label={`插件 ${detailItem.name}`}
        className="plugin-detail-drawer"
        beforeClose={() => !locked}
        onClose={() => setDetail(undefined)}
      >
        {({ requestClose }) => (
          <PluginDetail
            key={detailItem.id}
            initialSection={detail?.section}
            onToggle={toggle}
            item={detailItem}
            installed={installed}
            busy={locked}
            preparing={operation === 'prepare' && preparingId === detailItem.id}
            checkingUpdate={checkingUpdate}
            catalogUnavailable={catalogUnavailable}
            openablePanelId={openablePanels?.get(detailItem.id)}
            onOpenApp={onOpenApp ? (panelId) => requestClose(() => onOpenApp(panelId)) : undefined}
            onOpenResource={onOpenResource ? (nextSection) => requestClose(() => onOpenResource(nextSection)) : undefined}
            onInstall={prepareMarket}
            onCheckUpdate={handleCheckUpdate}
            onUninstall={uninstall}
          />
        )}
      </SideDrawer>
    )}
    {review && <PluginInstallReview preview={review} busy={operation === 'install'} error={installError}
      onClose={closeReview} onSubmit={dismiss => void install(dismiss)} />}
    {sourcesOpen && <PluginSources onClose={() => setSourcesOpen(false)} onChanged={refreshCatalog} />}
    {confirmation.dialog}
  </div>;
}

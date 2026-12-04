import { lazy, useCallback, useEffect, useLayoutEffect, useRef, type ComponentProps, type RefObject } from 'react';
import { LoadingState } from '../../shared/ui/LoadingState';
import type { DiscoveredModel } from '../../features/models/model-settings-types';
import type { ModelOption, ModelSelection } from '../../types/model-types';
import type { SettingsDraftGuard } from '../../shared/settings/settings-draft-guard';
import type { MobileView, PermissionMode, SettingsTab } from '../layout/app-shell-config';
import type {
  SettingsSnapshot,
  PiWorkspace,
} from '../layout/app-types';
import type { SettingsWorkspace } from '../hooks/useSettingsWorkspace';
import { SettingsDraftContext } from '../../shared/settings/SettingsDraftGuard';
import { DeferredSettingsBoundary } from '../../shared/settings/DeferredSettingsBoundary';
import { SettingsToast } from '../../shared/settings/SettingsToast';
import { quotaExtensionAvailable } from '../../types/provider-quota';
import { ShellHeader } from '../layout/ShellLayout';
import { isComposingKey, restoreDismissedFocus } from '../../shared/lib/keyboard-navigation';
import type { AppearanceSettingsProps } from '../../features/appearance/appearance-controls';

const loadAgentToolsSettings = () => import('../../features/tools/AgentToolsSettings');
const loadHarnessSettings = () => import('../../features/harness/HarnessSettings');
const loadPermissionPolicySettings = () => import('../../features/permissions/PermissionPolicySettings');
const loadSecretVaultSettings = () => import('../../features/secrets/SecretVaultSettings');
const loadAgentsSettings = () => import('../../features/agents/AgentsSettings');
const loadSubagentSettings = () => import('../../features/subagents/SubagentSettings');
const loadTeamEnginesSettings = () => import('../../features/team/TeamEnginesSettings');
const loadTeamOrchestrationSettings = () => import('../../features/team/TeamOrchestrationSettings');
const loadUsageSettings = () => import('../../features/usage/UsageSettings');
const loadRequestEventsSettings = () => import('../../features/usage/RequestEventsSettings');
const loadArchivedConversationsSettings = () => import('../../features/archives/ArchivedConversationsSettings');
const loadDeviceStorageSettings = () => import('../../features/storage/DeviceStorageSettings');
const loadShortcutSettings = () => import('../../features/shortcuts/ShortcutSettings');
const loadSpeechSettings = () => import('../../features/speech/SpeechSettings');
const loadModelSettings = () => import('../../features/models/ModelSettings');
const loadGeneralSettings = () => import('../../features/appearance/GeneralSettings');
const loadAppearanceSettings = () => import('../../features/appearance/AppearanceSettings');
const loadNotificationSettings = () => import('../../features/notifications/NotificationSettings');
const loadTerminalSettings = () => import('../../features/terminal/TerminalSettings');
const loadFloatingWorkspaceSettings = () => import('../../features/tool-window/FloatingWorkspaceSettings');
const loadNetworkSettings = () => import('../../features/network/NetworkSettings');
const loadGitSettings = () => import('../../features/git/GitSettings');
const loadAboutSettings = () => import('../../features/about/AboutSettings');
const loadBrowserSettings = () => import('../../features/browser/BrowserSettings');
const loadDesktopControlSettings = () => import('../../features/desktop-control/DesktopControlSettings');
const loadMobileSettings = () => import('../../features/mobile/MobileSettings');

const TAB_PRELOADERS: Record<string, Array<() => Promise<unknown>>> = {
  general: [loadGeneralSettings],
  appearance: [loadAppearanceSettings],
  notifications: [loadNotificationSettings],
  shortcuts: [loadShortcutSettings],
  speech: [loadSpeechSettings],
  models: [loadModelSettings],
  usage: [loadUsageSettings],
  'request-events': [loadRequestEventsSettings],
  agents: [loadAgentsSettings],
  subagents: [loadSubagentSettings],
  'team-engines': [loadTeamEnginesSettings],
  'team-orchestration': [loadTeamOrchestrationSettings],
  tools: [loadAgentToolsSettings],
  permissions: [loadPermissionPolicySettings],
  harness: [loadHarnessSettings],
  secrets: [loadSecretVaultSettings],
  'floating-workspace': [loadFloatingWorkspaceSettings],
  terminal: [loadTerminalSettings],
  browser: [loadBrowserSettings],
  'desktop-control': [loadDesktopControlSettings],
  git: [loadGitSettings],
  mobile: [loadMobileSettings],
  network: [loadNetworkSettings],
  archives: [loadArchivedConversationsSettings],
  storage: [loadDeviceStorageSettings],
  about: [loadAboutSettings],
};

export function preloadSettingsTab(id: string) {
  const loaders = TAB_PRELOADERS[id];
  if (!loaders) return;
  for (const load of loaders) void load().catch(() => {});
}

const AgentToolsSettings = lazy(async () => ({ default: (await loadAgentToolsSettings()).AgentToolsSettings }));
const HarnessSettings = lazy(async () => ({ default: (await loadHarnessSettings()).HarnessSettings }));
const PermissionPolicySettings = lazy(async () => ({ default: (await loadPermissionPolicySettings()).PermissionPolicySettings }));
const SecretVaultSettings = lazy(async () => ({ default: (await loadSecretVaultSettings()).SecretVaultSettings }));
const AgentsSettings = lazy(async () => ({ default: (await loadAgentsSettings()).AgentsSettings }));
const SubagentSettings = lazy(async () => ({ default: (await loadSubagentSettings()).SubagentSettings }));
const TeamEnginesSettings = lazy(async () => ({ default: (await loadTeamEnginesSettings()).TeamEnginesSettings }));
const TeamOrchestrationSettings = lazy(async () => ({ default: (await loadTeamOrchestrationSettings()).TeamOrchestrationSettings }));
const UsageSettings = lazy(async () => ({ default: (await loadUsageSettings()).UsageSettings }));
const RequestEventsSettings = lazy(async () => ({ default: (await loadRequestEventsSettings()).RequestEventsSettings }));
const ArchivedConversationsSettings = lazy(async () => ({ default: (await loadArchivedConversationsSettings()).ArchivedConversationsSettings }));
const DeviceStorageSettings = lazy(async () => ({ default: (await loadDeviceStorageSettings()).DeviceStorageSettings }));
const ShortcutSettings = lazy(async () => ({ default: (await loadShortcutSettings()).ShortcutSettings }));
const SpeechSettings = lazy(async () => ({ default: (await loadSpeechSettings()).SpeechSettings }));
const ModelSettings = lazy(async () => ({ default: (await loadModelSettings()).ModelSettings }));
const GeneralSettings = lazy(async () => ({ default: (await loadGeneralSettings()).GeneralSettings }));
const AppearanceSettings = lazy(async () => ({ default: (await loadAppearanceSettings()).AppearanceSettings }));
const NotificationSettings = lazy(async () => ({ default: (await loadNotificationSettings()).NotificationSettings }));
const TerminalSettings = lazy(async () => ({ default: (await loadTerminalSettings()).TerminalSettings }));
const FloatingWorkspaceSettings = lazy(async () => ({ default: (await loadFloatingWorkspaceSettings()).FloatingWorkspaceSettings }));
const NetworkSettings = lazy(async () => ({ default: (await loadNetworkSettings()).NetworkSettings }));
const GitSettings = lazy(async () => ({ default: (await loadGitSettings()).GitSettings }));
const AboutSettings = lazy(async () => ({ default: (await loadAboutSettings()).AboutSettings }));
const BrowserSettings = lazy(async () => ({ default: (await loadBrowserSettings()).BrowserSettings }));
const DesktopControlSettings = lazy(async () => ({ default: (await loadDesktopControlSettings()).DesktopControlSettings }));
const MobileSettings = lazy(async () => ({ default: (await loadMobileSettings()).MobileSettings }));

type WorkspaceNotices = {
  conversationListRefreshError: boolean;
  stateLoading: boolean;
  onRefreshConversations: () => void;
};

export type SettingsOverlayProps = {
  sidebar: { collapsed: boolean; setCollapsed: (collapsed: boolean) => void };
  workspace: string;
  workspaces: PiWorkspace[];
  onOpenWorktree: (path: string) => Promise<void>;
  onOpenGitChanges: () => void;
  onChooseWorkspace: () => void;
  onOpenBrowser: (url?: string) => void;
  onOpenMobileView?: (view: MobileView) => void;
  onOpenLogs: () => void;
  onOpenConversation?: (conversationId: string) => void;
  sessionId?: string;
  models: ModelOption[];
  defaultModelSelection: ModelSelection;
  settings: SettingsWorkspace;
  settingsError: string | null;
  draftGuard: SettingsDraftGuard;
  workspaceNotices: WorkspaceNotices;
  appearance: AppearanceSettingsProps;
  permission: {
    cwd: string;
    sessionId?: string;
    onPolicyChanged: (state: { available: boolean; mode: PermissionMode }) => void;
  };
  archives: ComponentProps<typeof ArchivedConversationsSettings>;
  about: Omit<ComponentProps<typeof AboutSettings>, 'onOpenStorage'>;
};

/**
 * Settings content beside the shared navigation.
 * Plugins / MCP / Skills / Extensions are hosted in the permanent sidebar Plugins hub.
 */
export function SettingsOverlay({
  sidebar,
  workspace,
  workspaces,
  onOpenWorktree,
  onOpenGitChanges,
  onChooseWorkspace,
  onOpenBrowser,
  onOpenMobileView,
  onOpenLogs,
  onOpenConversation,
  sessionId,
  models: modelOptions,
  defaultModelSelection,
  settings,
  settingsError,
  draftGuard,
  workspaceNotices,
  appearance,
  permission,
  archives,
  about,
}: SettingsOverlayProps) {
  const { state, controller } = settings;
  const {
    settingsOpen: open,
    settingsTab: tab,
    settingsAnchor,
    setSettingsAnchor,
    requestEventsFilter,
    setRequestEventsFilter,
    openRequestEvents,
    modelSettingsFocus,
    setModelSettingsFocus,
    openModelPricing,
    agentSection,
    settingsData: data,
    settingsContentRef: contentRef,
    resourceWriteBusy,
    modelRefreshError,
    modelRefreshSummary,
    modelRefreshBusy,
    enabledModels,
    defaultModelBusy,
    providerModels,
    providerCatalogState,
    providerDiscovery,
    expandedProvider,
    modelView,
    modelQuery,
    setModelView,
    setModelQuery,
    setProviderDiscovery,
    resourcePendingRef,
    setSettingsData,
  } = state;

  const updateData = (update: (current: SettingsSnapshot) => SettingsSnapshot) => {
    setSettingsData((current) => current ? update(current) : current);
  };

  // Search, dialogs and popovers handle Escape before it closes Settings.
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isComposingKey(event)) return;
      if (document.querySelector('dialog[open], [popover="auto"]:popover-open, [data-status-popover="open"]')) return;
      event.preventDefault();
      void controller.closeSettings();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [controller, open]);

  const expandRef = useRef<HTMLButtonElement>(null);
  const clearSettingsAnchor = useCallback(() => setSettingsAnchor(undefined), [setSettingsAnchor]);

  useEffect(() => {
    if (open && sidebar.collapsed) restoreDismissedFocus(expandRef.current);
  }, [open, sidebar.collapsed]);

  useEffect(() => {
    if (!open) return undefined;
    const warm = () => {
      for (const id of Object.keys(TAB_PRELOADERS)) preloadSettingsTab(id);
    };
    if (typeof window.requestIdleCallback === 'function') {
      const handle = window.requestIdleCallback(warm, { timeout: 900 });
      return () => window.cancelIdleCallback(handle);
    }
    const timer = window.setTimeout(warm, 250);
    return () => window.clearTimeout(timer);
  }, [open]);

  useLayoutEffect(() => {
    if (open && contentRef.current) contentRef.current.scrollTop = 0;
  }, [open, tab, contentRef]);

  if (!open) return null;

  const select = (id: string) => { void controller.selectSettingsTab(id as SettingsTab); };
  const activeMainToolProfile = data?.toolProfiles?.profiles.find(
    item => item.id === data.toolProfiles.activeMainProfileId,
  );
  const needsSnapshot = tab === 'models' || tab === 'tools' || tab === 'harness' || tab === 'about';
  const waitingForSnapshot = needsSnapshot && !data && !settingsError;
  const frameKey = `${tab}:${waitingForSnapshot ? 'loading' : 'ready'}`;

  return (
    <SettingsDraftContext.Provider value={draftGuard}>
      <section className="settings-overlay" aria-labelledby="settings-window-title">
        <div className="content-region">
          <ShellHeader
            className="settings-header"
            onExpandSidebar={sidebar.collapsed ? () => sidebar.setCollapsed(false) : undefined}
            expandRef={expandRef}
          >
            <span id="settings-window-title">设置</span>
          </ShellHeader>
          <main className="shell-canvas settings-content" ref={contentRef as RefObject<HTMLElement>}>
            <DeferredSettingsBoundary
              key={tab}
              isGeneral={tab === 'general'}
              onOpenGeneral={() => select('general')}
            >
              <div className="settings-page-frame" key={frameKey}>
                {workspaceNotices.conversationListRefreshError && (
                  <SettingsToast message="操作已完成，但会话列表刷新失败。" tone="error">
                    <button type="button" className="settings-outline" disabled={workspaceNotices.stateLoading} onClick={workspaceNotices.onRefreshConversations}>
                      {workspaceNotices.stateLoading ? '正在刷新…' : '刷新会话列表'}
                    </button>
                  </SettingsToast>
                )}
                {settingsError && <div className="settings-error" role="alert">{settingsError}</div>}
                {tab === 'models' && modelRefreshError && (
                  <SettingsToast tone="error" message={`${modelRefreshSummary}，刷新尚未完成。${modelRefreshError}`}>
                    <button type="button" className="settings-outline" disabled={modelRefreshBusy} onClick={() => void controller.refreshSavedModelConfiguration()}>
                      {modelRefreshBusy ? '正在刷新…' : '刷新模型配置'}
                    </button>
                  </SettingsToast>
                )}
                {waitingForSnapshot && (
                  <div className="settings-loading-panel">
                    <LoadingState variant="panel">正在加载设置…</LoadingState>
                  </div>
                )}
                {tab === 'general' && <GeneralSettings {...appearance} models={modelOptions} />}
                {tab === 'appearance' && <AppearanceSettings {...appearance} />}
                {tab === 'notifications' && (
                  <NotificationSettings
                    onOpenStorage={() => select('storage')}
                    onOpenBrowserSettings={() => select('browser')}
                  />
                )}
                {tab === 'shortcuts' && <ShortcutSettings preferences={appearance.preferences} onChange={appearance.onChange} />}
                {tab === 'speech' && (
                  <SpeechSettings
                    workspace={workspace}
                    models={modelOptions}
                    preferences={appearance.preferences}
                    onChangePreference={appearance.onChange}
                    onOpenModels={() => select('models')}
                  />
                )}
                {tab === 'floating-workspace' && (
                  <FloatingWorkspaceSettings
                    onOpenToolPanel={() => {
                      void controller.closeSettings({ restoreFocus: false }).then((closed) => {
                        if (closed) void window.piApi.openToolWindow?.();
                      });
                    }}
                    onOpenShortcuts={() => select('shortcuts')}
                    onOpenTerminalSettings={() => select('terminal')}
                    onOpenBrowserSettings={() => select('browser')}
                  />
                )}
                {tab === 'terminal' && <TerminalSettings preferences={appearance.preferences} onChange={appearance.onChange} />}
                {tab === 'network' && <NetworkSettings />}
                {tab === 'browser' && <BrowserSettings onOpenBrowser={(view) => {
                  void controller.closeSettings({ restoreFocus: false }).then(closed => { if (closed) onOpenBrowser(view); });
                }} />}
                {tab === 'desktop-control' && <DesktopControlSettings />}
                {tab === 'mobile' && (
                  <MobileSettings
                    onOpenMobileView={onOpenMobileView ? (view) => {
                      void controller.closeSettings({ restoreFocus: false }).then((closed) => {
                        if (closed) onOpenMobileView(view);
                      });
                    } : undefined}
                  />
                )}
                {tab === 'secrets' && <SecretVaultSettings />}
                {tab === 'git' && <GitSettings
                  cwd={workspace}
                  workspaces={workspaces}
                  preferences={appearance.preferences}
                  onChange={appearance.onChange}
                  onOpenWorktree={onOpenWorktree}
                  onChooseWorkspace={onChooseWorkspace}
                  onOpenChanges={sessionId ? () => {
                    void controller.closeSettings({ restoreFocus: false }).then(closed => { if (closed) onOpenGitChanges(); });
                  } : undefined}
                />}
                {tab === 'permissions' && (
                  <PermissionPolicySettings
                    cwd={permission.cwd}
                    sessionId={permission.sessionId}
                    initialProfiles={data?.permissionProfiles}
                    onPolicyChanged={permission.onPolicyChanged}
                    onProfilesUpdated={(permissionProfiles) => updateData((current) => ({ ...current, permissionProfiles }))}
                  />
                )}
                {tab === 'archives' && <ArchivedConversationsSettings {...archives} />}
                {tab === 'storage' && (
                  <DeviceStorageSettings
                    onOpenArchives={() => select('archives')}
                    onOpenWorktrees={() => select('subagent-worktrees')}
                    onOpenLogs={onOpenLogs}
                  />
                )}
                {data && tab === 'tools' && (
                  <AgentToolsSettings
                    cwd={workspace}
                    initialProfiles={data.toolProfiles}
                    mcpServers={data.mcp}
                    onOpenMcp={() => void controller.selectPluginSection('mcp')}
                    onOpenExtensions={() => void controller.selectPluginSection('extensions')}
                    onSaved={(snapshot) => updateData((current) => ({
                      ...current,
                      ...(snapshot.agentTools ? { agentTools: snapshot.agentTools } : {}),
                      toolProfiles: snapshot.toolProfiles,
                      ...(snapshot.temporaryCapabilities ? { temporaryCapabilities: snapshot.temporaryCapabilities } : {}),
                    }))}
                  />
                )}
                {data && tab === 'harness' && (
                  <HarnessSettings
                    key={workspace}
                    cwd={workspace}
                    initial={data.harness}
                    enabledTools={[
                      ...data.agentTools.enabled.filter(name => !name.startsWith('mcp__')),
                      ...(data.mcp || []).flatMap(server => server.tools?.filter(tool => tool.enabled).map(tool => tool.name) || []),
                    ]}
                    onUpdated={(harness) => updateData((current) => ({ ...current, harness }))}
                    onCompactionRevealed={settingsAnchor === 'harness-compaction' ? clearSettingsAnchor : undefined}
                  />
                )}
                {tab === 'agents' && (
                  <AgentsSettings
                    section={agentSection || 'main'}
                    onSectionChange={(section) => void controller.selectAgentSection(section)}
                    cwd={workspace}
                    workspaces={workspaces}
                    toolProfiles={data?.toolProfiles}
                    permissionProfiles={data?.permissionProfiles}
                    harness={data?.harness}
                    temporaryCapabilities={data?.temporaryCapabilities}
                    onToolProfilesChange={(toolProfiles, temporaryCapabilities) => updateData((current) => {
                      const main = toolProfiles.profiles.find(p => p.id === toolProfiles.activeMainProfileId);
                      return {
                        ...current,
                        toolProfiles,
                        ...(main ? { agentTools: { enabled: main.enabled, sources: main.sources } } : {}),
                        ...(temporaryCapabilities ? { temporaryCapabilities } : {}),
                      };
                    })}
                    onPermissionProfilesChange={(permissionProfiles) => updateData((current) => ({ ...current, permissionProfiles }))}
                    onHarnessChange={(harness) => updateData((current) => ({ ...current, harness }))}
                    onOpenTab={(target) => select(target)}
                  />
                )}
                {tab === 'subagents' && (
                  <SubagentSettings
                    cwd={workspace}
                    workspaces={workspaces}
                    models={modelOptions}
                    enabledAgentTools={activeMainToolProfile?.enabled}
                    onOpenAgentTools={() => select('tools')}
                    onWorktreesRevealed={settingsAnchor === 'subagent-worktrees' ? clearSettingsAnchor : undefined}
                  />
                )}
                {tab === 'team-engines' && (
                  <TeamEnginesSettings
                    onOpenOrchestration={() => select('team-orchestration')}
                  />
                )}
                {tab === 'team-orchestration' && (
                  <TeamOrchestrationSettings
                    onOpenEngines={() => select('team-engines')}
                  />
                )}
                {tab === 'usage' && (
                  <UsageSettings
                    active={open}
                    includeRemoved={appearance.preferences.usageIncludeRemovedProjects}
                    onIncludeRemovedChange={value => appearance.onChange('usageIncludeRemovedProjects', value)}
                    onOpenExtensions={() => void controller.selectPluginSection('extensions')}
                    onOpenRequestEvents={(filter) => openRequestEvents(filter)}
                    onOpenModelPricing={(modelRef) => openModelPricing(modelRef)}
                  />
                )}
                {tab === 'request-events' && (
                  <RequestEventsSettings
                    active={open}
                    initialFilter={requestEventsFilter}
                    onInitialFilterConsumed={() => setRequestEventsFilter(undefined)}
                    onOpenExtensions={() => void controller.selectPluginSection('extensions')}
                    onOpenConversation={onOpenConversation ? (id) => {
                      void controller.closeSettings({ restoreFocus: false }).then((closed) => {
                        if (closed) onOpenConversation(id);
                      });
                    } : undefined}
                  />
                )}
                {data && tab === 'models' && (
                  <ModelSettings
                    providers={data.providers}
                    quotaAvailable={quotaExtensionAvailable(data.extensions)}
                    models={modelOptions}
                    enabledModels={enabledModels}
                    defaultModelSelection={defaultModelSelection}
                    defaultModelBusy={defaultModelBusy}
                    settingsBusy={resourceWriteBusy}
                    recoveryPending={resourcePendingRef.current.models}
                    providerModels={providerModels}
                    providerCatalogState={providerCatalogState}
                    providerDiscovery={providerDiscovery}
                    expandedProvider={expandedProvider}
                    initialFocus={modelSettingsFocus ?? (settingsAnchor === 'model-pricing' ? { view: 'pricing' } : null)}
                    modelView={modelView}
                    modelQuery={modelQuery}
                    actions={{
                      onModelViewChange: setModelView,
                      onModelQueryChange: setModelQuery,
                      onSelectDefaultModel: (id) => void controller.selectDefaultModel(id),
                      onSelectDefaultThinking: (level) => void controller.selectDefaultThinking(level),
                      onAddProvider: () => void controller.openEditor('provider'),
                      onEditProvider: (id) => void controller.openEditor('provider', id),
                      onSaveProviderInline: (draft) => controller.saveProviderInline(draft),
                      onSetEnabled: (ids) => void controller.setEnabled(ids),
                      onManageProvider: (id) => controller.loadProviderModels(id),
                      onReloadProvider: (id) => controller.refreshProviderModels(id).catch(() => {}),
                      onDiscoverProvider: (id) => void controller.discoverProviderModels(id),
                      onOpenModelEditor: controller.openModelEditor,
                      onDeleteModel: (id, item) => void controller.deleteCustomModel(id, item),
                      onToggleProvider: (provider, enabled) => void controller.toggleProvider(provider, enabled),
                      onDeleteProvider: (provider) => void controller.deleteProvider(provider),
                      onDiscoverySelection: (id, selected) => setProviderDiscovery((current) => ({
                        ...current,
                        [id]: { ...current[id], selected },
                      })),
                      onDismissDiscovery: (id) => setProviderDiscovery((current) => {
                        const next = { ...current };
                        delete next[id];
                        return next;
                      }),
                      onImportModels: (id, items: DiscoveredModel[]) => void controller.importProviderModels(id, items),
                      onFocusConsumed: () => {
                        setModelSettingsFocus(null);
                        if (settingsAnchor === 'model-pricing') clearSettingsAnchor();
                      },
                    }}
                  />
                )}
                {data && tab === 'about' && (
                  <AboutSettings
                    {...about}
                    onOpenStorage={() => select('storage')}
                  />
                )}
              </div>
            </DeferredSettingsBoundary>
          </main>
        </div>
      </section>
    </SettingsDraftContext.Provider>
  );
}

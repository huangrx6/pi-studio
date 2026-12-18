import { changeStudioPage } from '../../shared/lib/studio-transition';
import { PageLoading } from '../../shared/ui/PageLoading';
import { lazy, memo, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { BookOpen, Plus, RotateCw } from 'lucide-react';
import { ShellHeader } from '../../shell/layout/ShellLayout';
import { SettingsToast, useSettingsToast } from '../../shared/settings/SettingsToast';
import { errorText } from '../../shared/lib/error-text';
import { useSurfaceActive } from '../../shared/lib/surface-visibility';
import { useStableCallback } from '../../shared/lib/use-stable-callback';
import type { ExtensionUiItem } from '../../types/extension-types';
import type { PiWorkspace } from '../../shell/layout/app-types';
import type { PluginWorkspaceSection } from '../../shell/layout/app-shell-config';
import type { SettingsWorkspace } from '../../shell/hooks/useSettingsWorkspace';
import type { InstalledExtensionsSection as InstalledExtensionsSectionType } from '../extensions/InstalledExtensionsSection';
import { PluginWorkspaceAction } from './PluginWorkspaceHeader';
import { PluginWorkspaceShell } from './PluginStage';

const loadPluginSettings = () => import('./PluginSettings');
const loadMcpSettings = () => import('../mcp/McpSettings');
const loadInstalledSkills = () => import('../skills/InstalledSkills');
const loadSkillHub = () => import('../skills/SkillHub');
const loadInstalledExtensionsSection = () => import('../extensions/InstalledExtensionsSection');
const loadPublisherTrustSettings = () => import('../extensions/PublisherTrustSettings');

export function preloadPluginHub() {
  return Promise.all([
    loadPluginSettings(),
    loadMcpSettings(),
    loadInstalledSkills(),
    loadSkillHub(),
    loadInstalledExtensionsSection(),
    loadPublisherTrustSettings(),
  ]);
}

const PluginSettings = lazy(async () => {
  const module = await loadPluginSettings();
  return { default: module.PluginSettings };
}) as typeof import('./PluginSettings').PluginSettings;
const McpSettings = lazy(async () => {
  const module = await loadMcpSettings();
  return { default: module.McpSettings };
}) as typeof import('../mcp/McpSettings').McpSettings;
const InstalledSkills = lazy(async () => {
  const module = await loadInstalledSkills();
  return { default: module.InstalledSkills };
}) as typeof import('../skills/InstalledSkills').InstalledSkills;
const SkillHub = lazy(async () => {
  const module = await loadSkillHub();
  return { default: module.SkillHub };
});
const InstalledExtensionsSection = lazy(async () => {
  const module = await loadInstalledExtensionsSection();
  return { default: module.InstalledExtensionsSection };
});
const PublisherTrustSettings = lazy(async () => {
  const module = await loadPublisherTrustSettings();
  return { default: module.PublisherTrustSettings };
});

type PluginHubCanvasProps = {
  section: PluginWorkspaceSection;
  onSectionChange: (section: PluginWorkspaceSection) => void;
  catalogVisit: number;
  cwd: string;
  workspace: string;
  workspaces: PiWorkspace[];
  workspaceRef: React.RefObject<string>;
  activeWorkspaceName?: string;
  settings: SettingsWorkspace;
  settingsError: string | null;
  panels: readonly ExtensionUiItem[];
  extensionOrder: ComponentProps<typeof InstalledExtensionsSectionType>['displayOrder'];
  sidebarCollapsed: boolean;
  onExpandSidebar: () => void;
  onOpenApp: (panelId: string) => void;
};

/**
 * Unified first-class Plugins & Ecosystem hub permanently pinned in the main sidebar.
 * Hosts Plugins catalog, MCP servers, Skills, and Extensions in one cohesive workspace.
 */
function PluginHubCanvasComponent({
  section,
  onSectionChange,
  catalogVisit,
  cwd,
  workspace,
  workspaces,
  workspaceRef,
  activeWorkspaceName,
  settings,
  settingsError,
  panels,
  extensionOrder,
  sidebarCollapsed,
  onExpandSidebar,
  onOpenApp,
}: PluginHubCanvasProps) {
  const showToast = useSettingsToast();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [pluginToolbar, setPluginToolbar] = useState<HTMLDivElement | null>(null);
  const [refreshingSnapshot, setRefreshingSnapshot] = useState(false);
  const snapshotRequest = useRef(0);
  const active = useSurfaceActive();
  const { state, controller } = settings;
  const {
    settingsData: data,
    resourceWriteBusy,
    mcpRefreshError,
    mcpRefreshSummary,
    mcpRefreshBusy,
    extensionRefreshError,
    extensionRefreshBusy,
    skillRefreshError,
    skillRefreshSummary,
    skillRefreshBusy,
    resourcePendingRef,
    openMcpDetail,
    skillRefreshRequestRef,
    setExtensionDetail,
    setExtensionInstallerOpen,
    setExtensionInstallPreview,
    openSkillDetail,
    deleteSkill,
    toggleSkillTrust,
  } = state;

  // These three drawers render in AppDialogs, outside the page that opened them.
  // Leaving the page must also invalidate any in-flight reads owned by the drawer.
  const closePageDetail = useStableCallback((owner: PluginWorkspaceSection) => {
    if (owner === 'extensions') setExtensionDetail(null);
    if (owner === 'mcp') state.closeMcpDetail();
    if (owner === 'skills') state.closeSkillDetail();
  });
  useLayoutEffect(() => {
    if (active) return () => closePageDetail(section);
  }, [active, section, closePageDetail]);

  const refreshSnapshot = useStableCallback(async () => {
    const request = ++snapshotRequest.current;
    setRefreshingSnapshot(true);
    try {
      await controller.refreshPluginResources();
    } finally {
      if (request === snapshotRequest.current) setRefreshingSnapshot(false);
    }
  });

  useEffect(() => {
    if (!active) return;
    void refreshSnapshot();
    const onFocus = () => void refreshSnapshot();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [active, section, workspace, refreshSnapshot]);

  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [section]);

  const openablePanels = useMemo(() => {
    const map = new Map<string, string>();
    for (const panel of panels) {
      if (panel.slot !== 'tool.view') continue;
      const bareId = panel.extensionId.replace(/^(?:user|project|builtin):/, '');
      if (!map.has(bareId)) map.set(bareId, panel.id);
    }
    return map;
  }, [panels]);

  const waitingForSnapshot = !data && !settingsError;

  const status = useMemo<{ tone: 'success' | 'warning'; label: string } | undefined>(() => {
    if (!data) return;
    if (section === 'mcp') {
      const failedCount = data.mcp.filter(item => item.enabled && item.error.trim()).length;
      const connectedCount = data.mcp.filter(item => item.enabled && item.connected).length;
      if (failedCount) return { tone: 'warning', label: `${failedCount} 个连接失败` };
      if (connectedCount) return { tone: 'success', label: `${connectedCount} 个已连接` };
    }
    if (section === 'skills') {
      const attentionCount = data.skills.filter(item => !item.trusted).length + data.skillErrors.length;
      if (attentionCount) return { tone: 'warning', label: `${attentionCount} 项需检查` };
    }
    if (section === 'extensions') {
      const untrustedCount = data.extensions.filter(item => item.scope !== 'builtin' && !item.trusted).length;
      const attentionCount = untrustedCount + data.extensionErrors.length;
      if (attentionCount) return { tone: 'warning', label: `${attentionCount} 项需检查` };
    }
  }, [data, section]);

  let actions: ReactNode;
  if (section === 'mcp') {
    actions = <>
      <PluginWorkspaceAction
        label={mcpRefreshBusy ? '正在刷新…' : '刷新状态'}
        ariaLabel="刷新 MCP 服务器状态"
        icon={<RotateCw className={mcpRefreshBusy ? 'spin' : undefined} aria-hidden="true" />}
        disabled={resourceWriteBusy || mcpRefreshBusy || resourcePendingRef.current.mcp || waitingForSnapshot}
        onClick={() => void controller.refreshSavedMcpConfiguration()}
      />
      {Boolean(data?.mcp.length) && <PluginWorkspaceAction
        label="添加外部工具"
        icon={<Plus aria-hidden="true" />}
        primary
        disabled={resourceWriteBusy || mcpRefreshBusy}
        onClick={() => void controller.openEditor('mcp')}
      />}
    </>;
  } else if (section === 'skills') {
    actions = (
      <PluginWorkspaceAction
        label="添加技能"
        icon={<Plus aria-hidden="true" />}
        primary
        onClick={() => void controller.openEditor('skill')}
      />
    );
  } else if (section === 'extensions') {
    actions = <>
      <PluginWorkspaceAction
        label="开发与发布"
        icon={<BookOpen aria-hidden="true" />}
        onClick={() => void window.piApi.openExternal('https://huangrx6.github.io/weave/plugin-dev.html#cli-publish')}
      />
      <PluginWorkspaceAction
        label="重新加载"
        icon={<RotateCw className={extensionRefreshBusy ? 'spin' : undefined} aria-hidden="true" />}
        disabled={resourceWriteBusy || extensionRefreshBusy}
        onClick={() => void controller.reloadExtensions()}
      />
      <PluginWorkspaceAction
        label="安装扩展"
        icon={<Plus aria-hidden="true" />}
        primary
        disabled={resourceWriteBusy || extensionRefreshBusy || Boolean(extensionRefreshError)}
        onClick={() => {
          setExtensionInstallPreview(null);
          setExtensionInstallerOpen(true);
        }}
      />
    </>;
  }

  return (
    <>
      <ShellHeader
        className="chat-header main-app-header"
        onExpandSidebar={sidebarCollapsed ? onExpandSidebar : undefined}
      >
        <div className="main-app-heading">
          {sidebarCollapsed && <span className="main-app-title">插件</span>}
        </div>
      </ShellHeader>
      <main className="main shell-canvas plg-canvas" aria-label="插件与生态">
        <div className="plg-scroll settings-content" ref={scrollRef}>
          <PluginWorkspaceShell
            section={section}
            statusPill={status && (
              <span className="plg-status-pill" data-tone={status.tone}>
                <span className="plg-status-dot" aria-hidden="true" />
                {status.label}
              </span>
            )}
            actions={section === 'skills' || section === 'extensions' ? <>
              <div className="library-tools" ref={setPluginToolbar} />
              {actions}
            </> : actions}
            actionsRef={section === 'plugins' ? setPluginToolbar : undefined}
          >
            {settingsError && <SettingsToast tone="error" message={settingsError}>
              <button type="button" className="settings-outline" disabled={refreshingSnapshot || resourceWriteBusy}
                onClick={() => void refreshSnapshot()}>重新读取资源</button>
            </SettingsToast>}
            {section === 'mcp' && mcpRefreshError && (
              <SettingsToast tone="error" message={resourcePendingRef.current.mcp
                ? `${mcpRefreshSummary}，刷新尚未完成。${mcpRefreshError}` : mcpRefreshError}>
                <button
                  type="button"
                  className="settings-outline"
                  disabled={mcpRefreshBusy || resourceWriteBusy}
                  onClick={() => void controller.refreshSavedMcpConfiguration()}
                >
                  {mcpRefreshBusy ? '正在刷新…' : '刷新 MCP 状态'}
                </button>
              </SettingsToast>
            )}
            {section === 'extensions' && extensionRefreshError && (
              <SettingsToast tone="error" message={extensionRefreshError}>
                <button
                  type="button"
                  className="settings-outline"
                  disabled={extensionRefreshBusy || resourceWriteBusy}
                  onClick={() => void controller.refreshSavedExtensionConfiguration()}
                >
                  {extensionRefreshBusy ? '正在刷新…' : '刷新扩展状态'}
                </button>
              </SettingsToast>
            )}
            {section === 'skills' && skillRefreshError && (
              <SettingsToast tone="error" message={resourcePendingRef.current.skills
                ? `${skillRefreshSummary}，刷新尚未完成。${skillRefreshError}` : `技能刷新失败。${skillRefreshError}`}>
                <button
                  type="button"
                  className="settings-outline"
                  disabled={skillRefreshBusy || resourceWriteBusy}
                  onClick={() => void controller.refreshSavedSkillConfiguration()}
                >
                  {skillRefreshBusy ? '正在刷新…' : '刷新技能状态'}
                </button>
              </SettingsToast>
            )}
            {waitingForSnapshot ? (
              <PageLoading onRetry={() => void refreshSnapshot()}>正在加载…</PageLoading>
            ) : data && (
              <div className="plugin-workspace-panel" key={section}>
                <Suspense fallback={<PageLoading>正在加载…</PageLoading>}>
                  {section === 'plugins' && (
                    <PluginSettings
                      toolbar={pluginToolbar}
                      plugins={data.plugins || []}
                      busy={resourceWriteBusy}
                      cwd={cwd}
                      catalogVisit={catalogVisit}
                      refreshingInstalled={refreshingSnapshot}
                      onRefreshInstalled={refreshSnapshot}
                      showStatusFilter
                      openablePanels={openablePanels}
                      onOpenApp={onOpenApp}
                      onOpenResource={onSectionChange}
                      onChanged={(snapshot, message) => {
                        controller.invalidateResourceReads();
                        controller.acceptRuntimeSnapshot(snapshot, message);
                      }}
                    />
                  )}
                  {section === 'mcp' && (
                    <McpSettings
                      servers={data.mcp}
                      busy={resourceWriteBusy}
                      recoveryPending={resourcePendingRef.current.mcp}
                      refreshBusy={mcpRefreshBusy}
                      onAdd={() => void controller.openEditor('mcp')}
                      onOpen={server => void changeStudioPage('panel', () => openMcpDetail(server))}
                      onEdit={(name) => void controller.openEditor('mcp', name)}
                      onToggle={(name, enabled) => void controller.toggleMcp(name, enabled)}
                      onDelete={(name) => void controller.deleteMcp(name)}
                      onBrowsePlugins={() => onSectionChange('plugins')}
                    />
                  )}
                  {section === 'skills' && (
                    <div className="settings-sections">
                      <InstalledSkills
                        toolsHost={pluginToolbar}
                        skills={data.skills}
                        errors={data.skillErrors}
                        paths={{
                          userStudio: data.skillsPath,
                          userAgents: data.agentsSkillsPath,
                          projectStudio: data.projectSkillsPath,
                          projectAgents: data.projectAgentsSkillsPath,
                        }}
                        workspaceName={activeWorkspaceName}
                        busy={resourceWriteBusy || resourcePendingRef.current.skills}
                        refreshing={skillRefreshBusy}
                        onRefresh={() => void controller.refreshSavedSkillConfiguration()}
                        onOpen={skill => void changeStudioPage('panel', () => openSkillDetail(skill))}
                        onTrust={(skill) => toggleSkillTrust(skill, true)}
                        onDelete={(skill) => deleteSkill(skill)}
                      />
                      <SkillHub
                        workspace={workspace}
                        workspaces={workspaces}
                        userSkillsPath={data.skillsPath}
                        sharedSkillsPath={data.agentsSkillsPath}
                        onCommitted={(result, targetCwd) => {
                          controller.invalidateResourceReads();
                          controller.reportSkillRefresh(
                            targetCwd,
                            `技能「${result.installed.name}」已安装`,
                            result.projection.status === 'error' ? result.projection.message : '请刷新当前技能状态。',
                          );
                        }}
                        onInstalled={async (result, targetCwd) => {
                          if (workspace !== workspaceRef.current) return;
                          if (result.projection.status !== 'ready') throw new Error(result.projection.message);
                          const revision = skillRefreshRequestRef.current;
                          try {
                            const snapshot = targetCwd === workspace
                              ? result.projection.value
                              : await window.piApi.settings(workspace);
                            if (workspace !== workspaceRef.current || revision !== skillRefreshRequestRef.current) return;
                            controller.acceptSkillResources(snapshot, targetCwd);
                            showToast(`技能「${result.installed.name}」已安装`, 'success');
                          } catch (cause) {
                            if (workspace === workspaceRef.current && revision === skillRefreshRequestRef.current) {
                              controller.reportSkillRefresh(targetCwd, `技能「${result.installed.name}」已安装`, errorText(cause));
                            }
                            throw cause;
                          }
                        }}
                        onNotify={(message, tone = 'info') => showToast(message, tone)}
                      />
                    </div>
                  )}
                  {section === 'extensions' && (
                    <div className="settings-sections extensions-settings">
                      <InstalledExtensionsSection
                        toolsHost={pluginToolbar}
                        items={data.extensions}
                        errors={data.extensionErrors}
                        displayOrder={extensionOrder}
                        publisherSettings={<PublisherTrustSettings />}
                        onOpenDetail={item => void changeStudioPage('panel', () => setExtensionDetail(item))}
                        onBrowsePlugins={() => onSectionChange('plugins')}
                      />
                    </div>
                  )}
                </Suspense>
              </div>
            )}
          </PluginWorkspaceShell>
        </div>
      </main>
    </>
  );
}

export const PluginHubCanvas = memo(PluginHubCanvasComponent);

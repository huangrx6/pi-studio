import { lazy, memo, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { BookOpen, Plus, RotateCw } from 'lucide-react';
import { ShellHeader } from '../../shell/layout/ShellLayout';
import { LoadingState } from '../../shared/ui/LoadingState';
import { SettingsToast, useSettingsToast } from '../../shared/settings/SettingsToast';
import { errorText } from '../../shared/lib/error-text';
import type { ExtensionUiItem } from '../../types/extension-types';
import type { PiWorkspace } from '../../shell/layout/app-types';
import type { PluginWorkspaceSection } from '../../shell/layout/app-shell-config';
import type { SettingsWorkspace } from '../../shell/hooks/useSettingsWorkspace';
import type { InstalledExtensionsSection as InstalledExtensionsSectionType } from '../extensions/InstalledExtensionsSection';
import { PluginWorkspaceAction } from './PluginWorkspaceHeader';
import { PluginWorkspaceShell, type PluginOpsMetric } from './PluginStage';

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

  useEffect(() => {
    void controller.refreshSettingsSnapshot();
  }, [controller, cwd]);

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

  const sectionSummary = useMemo<{
    count?: number;
    statusPill?: ReactNode;
    opsMetrics?: PluginOpsMetric[];
    footerLeft: string;
  }>(() => {
    if (!data) {
      return { footerLeft: '正在同步插件与扩展生态状态…' };
    }

    if (section === 'plugins') {
      const plugins = data.plugins || [];
      const enabledCount = plugins.filter(item => item.enabled).length;
      const ratio = plugins.length ? Math.round((enabledCount / plugins.length) * 100) : 0;
      const pluginMcpCount = data.mcp.filter(item => item.origin === 'plugin').length;
      const pluginSkillCount = data.skills.filter(item => item.origin === 'plugin').length;
      const pluginExtCount = data.extensions.filter(item => Boolean(item.ownerPluginId)).length;
      const totalContributed = pluginMcpCount + pluginSkillCount + pluginExtCount;
      return {
        count: plugins.length,
        statusPill: plugins.length > 0 ? (
          <span className="plg-status-pill" data-tone={enabledCount > 0 ? 'success' : undefined}>
            <span className="plg-status-dot" aria-hidden="true" />
            <span>{enabledCount} 项已启用</span>
          </span>
        ) : undefined,
        opsMetrics: [
          {
            key: 'plugins-installed',
            label: '已安装插件',
            value: <><span>{enabledCount}</span><small>/ {plugins.length} 个</small></>,
            badge: `${ratio}% 启用`,
            badgeTone: enabledCount > 0 ? 'accent' : 'neutral',
            progress: ratio,
            sub: plugins.length > 0 ? `${plugins.length - enabledCount} 个当前停用` : '浏览目录或从本地安装首个插件',
            wash: 'accent',
          },
          {
            key: 'plugins-apps',
            label: '工作台即开应用',
            value: <><span>{openablePanels.size}</span><small>个交互面板</small></>,
            badge: openablePanels.size > 0 ? '就绪' : '待安装',
            badgeTone: openablePanels.size > 0 ? 'success' : 'neutral',
            sub: '提供独立沙箱视图，可从卡片或侧栏直达',
            wash: openablePanels.size > 0 ? 'success' : 'none',
          },
          {
            key: 'plugins-contributed',
            label: '托管能力集成',
            value: <><span>{totalContributed}</span><small>项挂载资源</small></>,
            badge: '多形态',
            sub: `${pluginExtCount} 扩展 · ${pluginMcpCount} MCP · ${pluginSkillCount} 技能`,
          },
        ],
        footerLeft: `已安装 ${plugins.length} 个插件包 · ${enabledCount} 个启用中`,
      };
    }

    if (section === 'mcp') {
      const servers = data.mcp;
      const connectedCount = servers.filter(item => item.enabled && item.connected).length;
      const errorCount = servers.filter(item => item.enabled && Boolean(item.error.trim())).length;
      const totalTools = servers.reduce((sum, item) => sum + (item.enabled ? item.toolCount : 0), 0);
      const stdioCount = servers.filter(item => item.transport === 'stdio').length;
      const httpCount = servers.length - stdioCount;
      const deferredCount = servers.filter(item => item.exposure === 'deferred').length;
      const onlineRate = servers.length ? Math.round((connectedCount / servers.length) * 100) : 0;
      return {
        count: servers.length,
        statusPill: errorCount > 0 ? (
          <span className="plg-status-pill" data-tone="warning">
            <span className="plg-status-dot" aria-hidden="true" />
            <span>{errorCount} 项连接异常</span>
          </span>
        ) : connectedCount > 0 ? (
          <span className="plg-status-pill" data-tone="success">
            <span className="plg-status-dot" aria-hidden="true" />
            <span>{connectedCount} 项在线</span>
          </span>
        ) : undefined,
        opsMetrics: servers.length > 0 ? [
          {
            key: 'mcp-online',
            label: '在线服务节点',
            value: <><span>{connectedCount}</span><small>/ {servers.length} 个</small></>,
            badge: errorCount > 0 ? `${errorCount} 异常` : `${onlineRate}% 在线`,
            badgeTone: errorCount > 0 ? 'warning' : connectedCount > 0 ? 'success' : 'neutral',
            progress: onlineRate,
            sub: errorCount > 0 ? '展开节点错误面板查看连接诊断' : '所有启用节点运行平稳',
            wash: errorCount > 0 ? 'warning' : 'success',
          },
          {
            key: 'mcp-tools',
            label: '活跃工具方法',
            value: <><span>{totalTools}</span><small>个工具</small></>,
            badge: `${deferredCount} 按需发现`,
            badgeTone: totalTools > 0 ? 'accent' : 'neutral',
            sub: '按需暴露模式仅在需要时注入上下文',
            wash: 'accent',
          },
          {
            key: 'mcp-transport',
            label: '传输协议分布',
            value: <><span>{stdioCount}</span><small>STDIO · {httpCount} HTTP</small></>,
            badge: '双协议',
            sub: `${servers.filter(item => item.origin === 'plugin').length} 个插件托管 · ${servers.filter(item => item.origin !== 'plugin').length} 个自定义`,
          },
        ] : undefined,
        footerLeft: `共 ${servers.length} 个 MCP 服务器 · ${connectedCount} 个在线 · ${totalTools} 个可用工具`,
      };
    }

    if (section === 'skills') {
      const skills = data.skills;
      const availableCount = skills.filter(item => item.available).length;
      const autoCount = skills.filter(item => item.available && !item.disableModelInvocation).length;
      const untrustedCount = skills.filter(item => !item.trusted).length;
      const userCount = skills.filter(item => item.scope === 'user').length;
      const projectCount = skills.filter(item => item.scope === 'project').length;
      const attentionCount = untrustedCount + data.skillErrors.length;
      const readyRate = skills.length ? Math.round((availableCount / skills.length) * 100) : 0;
      return {
        count: skills.length,
        statusPill: attentionCount > 0 ? (
          <span className="plg-status-pill" data-tone="warning">
            <span className="plg-status-dot" aria-hidden="true" />
            <span>{attentionCount} 项待确认</span>
          </span>
        ) : skills.length > 0 ? (
          <span className="plg-status-pill" data-tone="success">
            <span className="plg-status-dot" aria-hidden="true" />
            <span>{availableCount} 项生效中</span>
          </span>
        ) : undefined,
        opsMetrics: [
          {
            key: 'skills-ready',
            label: '生效技能指令',
            value: <><span>{availableCount}</span><small>/ {skills.length} 个</small></>,
            badge: `${autoCount} 自动发现`,
            badgeTone: availableCount > 0 ? 'accent' : 'neutral',
            progress: readyRate,
            sub: skills.length > 0 ? `${skills.length - autoCount} 个仅显式调用或暂不可用` : '可添加本地技能或从下方技能源安装',
            wash: 'accent',
          },
          {
            key: 'skills-scope',
            label: '作用域分布',
            value: <><span>{userCount}</span><small>全局 · {projectCount} 项目</small></>,
            badge: activeWorkspaceName || '当前工作区',
            sub: `${skills.filter(item => item.origin === 'plugin').length} 个来自插件 · ${skills.filter(item => item.origin === 'agents').length} 个共享技能`,
          },
          {
            key: 'skills-trust',
            label: '信任与安全校验',
            value: <><span>{attentionCount}</span><small>项需处理</small></>,
            badge: attentionCount > 0 ? '待复核' : '全部就绪',
            badgeTone: attentionCount > 0 ? 'warning' : 'success',
            sub: attentionCount > 0 ? `${untrustedCount} 项未信任 · ${data.skillErrors.length} 项清单提示` : '全部已安装技能均通过清单与信任校验',
            wash: attentionCount > 0 ? 'warning' : 'success',
          },
        ],
        footerLeft: `已安装 ${skills.length} 个技能 · ${availableCount} 个当前可用`,
      };
    }

    const installedExts = data.extensions.filter(item => item.scope !== 'builtin');
    const builtinExts = data.extensions.filter(item => item.scope === 'builtin');
    const activeInstalled = installedExts.filter(item => item.enabled && item.available).length;
    const activeBuiltin = builtinExts.filter(item => item.enabled).length;
    const pendingTrust = installedExts.filter(item => !item.trusted).length;
    const diagCount = data.extensionErrors.length;
    const activeRate = installedExts.length ? Math.round((activeInstalled / installedExts.length) * 100) : 0;
    let totalTools = 0;
    let totalPanels = 0;
    let totalCommands = 0;
    for (const item of data.extensions) {
      if (!item.enabled) continue;
      totalTools += item.manifest?.contributes?.tools?.length ?? 0;
      totalPanels += item.manifest?.contributes?.panels?.length ?? 0;
      totalCommands += item.manifest?.contributes?.commands?.length ?? 0;
    }
    return {
      count: installedExts.length,
      statusPill: diagCount > 0 || pendingTrust > 0 ? (
        <span className="plg-status-pill" data-tone="warning">
          <span className="plg-status-dot" aria-hidden="true" />
          <span>{diagCount + pendingTrust} 项需关注</span>
        </span>
      ) : (
        <span className="plg-status-pill" data-tone="success">
          <span className="plg-status-dot" aria-hidden="true" />
          <span>{activeInstalled + activeBuiltin} 项运行中</span>
        </span>
      ),
      opsMetrics: [
        {
          key: 'ext-installed',
          label: '已安装扩展',
          value: <><span>{activeInstalled}</span><small>/ {installedExts.length} 个运行中</small></>,
          badge: pendingTrust > 0 ? `${pendingTrust} 待信任` : `${activeRate}% 活跃`,
          badgeTone: pendingTrust > 0 ? 'warning' : activeInstalled > 0 ? 'accent' : 'neutral',
          progress: activeRate,
          sub: installedExts.length > 0 ? '点击任意卡片调整权限、面板位置与独立设置' : '支持从本地目录、扩展包或插件目录安装',
          wash: pendingTrust > 0 ? 'warning' : 'accent',
        },
        {
          key: 'ext-builtins',
          label: '内置能力模块',
          value: <><span>{activeBuiltin}</span><small>/ {builtinExts.length} 个启用</small></>,
          badge: 'Pi Studio 核心',
          badgeTone: 'success',
          sub: '可在下方「内置扩展」折叠面板中单独查看与启停',
          wash: 'success',
        },
        {
          key: 'ext-capabilities',
          label: '当前挂载能力',
          value: <><span>{totalTools + totalPanels + totalCommands}</span><small>项扩展点</small></>,
          badge: `${totalPanels} 界面面板`,
          sub: `${totalTools} 工具 · ${totalPanels} 面板 · ${totalCommands} 指令`,
        },
      ],
      footerLeft: `已安装 ${installedExts.length} 个扩展 · 内置 ${builtinExts.length} 个能力模块`,
    };
  }, [data, section, openablePanels.size, activeWorkspaceName]);

  let actions: ReactNode;
  if (section === 'mcp' && data?.mcp.length) {
    actions = <>
      <PluginWorkspaceAction
        label={mcpRefreshBusy ? '正在刷新…' : '刷新状态'}
        ariaLabel="刷新 MCP 服务器状态"
        icon={<RotateCw className={mcpRefreshBusy ? 'spin' : undefined} aria-hidden="true" />}
        disabled={resourceWriteBusy || mcpRefreshBusy || resourcePendingRef.current.mcp}
        onClick={() => void controller.refreshSavedMcpConfiguration()}
      />
      <PluginWorkspaceAction
        label="添加服务器"
        ariaLabel="添加 MCP 服务器"
        icon={<Plus aria-hidden="true" />}
        primary
        disabled={resourceWriteBusy || mcpRefreshBusy}
        onClick={() => void controller.openEditor('mcp')}
      />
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
        onClick={() => void window.piApi.openExternal('https://github.com/huangrx6/pi-studio/blob/main/docs/extensions/distribution.md')}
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
            count={sectionSummary.count}
            statusPill={sectionSummary.statusPill}
            actions={actions}
            actionsRef={section === 'plugins' ? setPluginToolbar : undefined}
            opsMetrics={sectionSummary.opsMetrics}
            footerLeft={sectionSummary.footerLeft}
          >
            {settingsError && <div className="settings-error" role="alert">{settingsError}</div>}
            {section === 'mcp' && mcpRefreshError && (
              <SettingsToast tone="error" message={`${mcpRefreshSummary}，刷新尚未完成。${mcpRefreshError}`}>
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
              <SettingsToast tone="error" message={`${skillRefreshSummary}，刷新尚未完成。${skillRefreshError}`}>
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
              <div className="settings-loading-panel">
                <LoadingState variant="panel">正在加载插件生态…</LoadingState>
              </div>
            ) : data && (
              <div className="plugin-workspace-panel" key={section}>
                <Suspense fallback={<LoadingState variant="section">正在加载…</LoadingState>}>
                  {section === 'plugins' && (
                    <PluginSettings
                      toolbar={pluginToolbar}
                      plugins={data.plugins || []}
                      busy={resourceWriteBusy}
                      cwd={cwd}
                      catalogVisit={catalogVisit}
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
                      onOpen={openMcpDetail}
                      onEdit={(name) => void controller.openEditor('mcp', name)}
                      onToggle={(name, enabled) => void controller.toggleMcp(name, enabled)}
                      onDelete={(name) => void controller.deleteMcp(name)}
                      onBrowsePlugins={() => onSectionChange('plugins')}
                    />
                  )}
                  {section === 'skills' && (
                    <div className="settings-sections">
                      <InstalledSkills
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
                        onOpen={openSkillDetail}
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
                        items={data.extensions}
                        errors={data.extensionErrors}
                        displayOrder={extensionOrder}
                        publisherSettings={<PublisherTrustSettings />}
                        onOpenDetail={setExtensionDetail}
                        installDisabled={resourceWriteBusy || extensionRefreshBusy || Boolean(extensionRefreshError)}
                        onInstall={() => {
                          setExtensionInstallPreview(null);
                          setExtensionInstallerOpen(true);
                        }}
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

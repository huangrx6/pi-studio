import { cancelStudioPageTransition, changeStudioPage } from '../../shared/lib/studio-transition';
import type { ProviderEditorDraft as ProviderDraft } from '../../features/models/ProviderEditorFields';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import type {
  SettingsEditor,
  SettingsSnapshot,
} from '../layout/app-types';
import type {
  AgentConfigSection,
  AgentProfilesSection,
  AgentRolesSection,
  PluginWorkspaceSection,
  SettingsTab,
} from '../layout/app-shell-config';
import { isPluginWorkspaceTab, resolveSettingsDestination } from '../layout/app-shell-config';
import type {
  ModelOption,
  ModelSelection,
} from '../../types/model-types';
import type { emptyCustomModelConfig } from '../../features/models/model-settings-types';
import type {
  ProviderCatalogState,
  ProviderDiscoveryState,
  ProviderModelInfo,
} from '../../features/models/model-settings-types';
import type {
  ExtensionHostItem,
  ExtensionInstallPreview,
  OfficialExtensionCatalogSnapshot,
} from '../../types/extension-types';
import type {
  McpInfo,
  McpTestResult,
  PiWorkspace,
  SkillInfo,
} from '../layout/app-types';
import { errorText } from '../../shared/lib/error-text';
import { runtimeRefreshFailure } from '../../shared/lib/runtime-refresh';
import type { createSettingsDraftGuard } from '../../shared/settings/settings-draft-guard';
import {
  type TokenField,
  type TokenUnit,
} from '../../shared/lib/token-units';

type Setter<T> = Dispatch<SetStateAction<T>>;
type CustomModelDraft = ReturnType<typeof emptyCustomModelConfig>;
type McpDraft = {
  name: string;
  transport: string;
  command: string;
  args: string;
  cwd: string;
  url: string;
  description: string;
  env: string;
  headers: string;
  exposure: string;
  timeoutSeconds: string;
  toolExposure: string;
  clearEnv: boolean;
  clearHeaders: boolean;
};

export type AppSettingsDependencies = {
  [key: string]: any;
  setModelSelection: Setter<ModelSelection>;
  setDefaultModelSelection: Setter<ModelSelection>;
  setModels: Setter<ModelOption[]>;
  setEnabledModels: Setter<string[]>;
  setSettingsOpen: Setter<boolean>;
  setSettingsTab: Setter<SettingsTab>;
  setSettingsFocus: Setter<{ kind: 'subagent-worktrees'; id: number } | { kind: 'model-pricing'; id: number; modelRef?: string } | null>;
  settingsFocusSeqRef: MutableRefObject<number>;
  pluginSection: PluginWorkspaceSection;
  setPluginSection: Setter<PluginWorkspaceSection>;
  onOpenPluginHub?: (section: PluginWorkspaceSection) => void;
  agentSection: AgentConfigSection;
  setAgentSection: Setter<AgentConfigSection>;
  agentRolesSection: AgentRolesSection;
  setAgentRolesSection: Setter<AgentRolesSection>;
  agentProfileSection: AgentProfilesSection;
  setAgentProfileSection: Setter<AgentProfilesSection>;
  setSettingsData: Setter<SettingsSnapshot | null>;
  setSettingsError: Setter<string | null>;
  showToast: (message: string, tone?: 'success' | 'error' | 'info') => void;
  setExtensionDetail: Setter<ExtensionHostItem | null>;
  setOfficialExtensions: Setter<OfficialExtensionCatalogSnapshot | null>;
  setOfficialExtensionsBusy: Setter<boolean>;
  setOfficialExtensionsError: Setter<string | null>;
  setOfficialExtensionBusyId: Setter<string | null>;
  setExtensionInstallerOpen: Setter<boolean>;
  setExtensionInstallPreview: Setter<ExtensionInstallPreview | null>;
  setEditor: Setter<SettingsEditor | null>;
  setEditorError: Setter<string | null>;
  setEditorLoading: Setter<boolean>;
  setEditorSaving: Setter<boolean>;
  setEditorCommitted: Setter<boolean>;
  setResourceScope: Setter<'user' | 'project'>;
  setSkillWorkspace: Setter<string>;
  setDefaultModelBusy: Setter<boolean>;
  setProviderDraft: Setter<ProviderDraft>;
  setMcpDraft: (update: McpDraft | ((current: McpDraft) => McpDraft)) => void;
  setMcpDraftState: Setter<McpDraft>;
  setMcpTestResult: Setter<McpTestResult | null>;
  setMcpTesting: Setter<boolean>;
  setModelQuery: Setter<string>;
  setModelView: Setter<'all' | 'provider'>;
  setExpandedProvider: Setter<string | null>;
  setProviderModels: Setter<Record<string, ProviderModelInfo[]>>;
  setModelRefreshError: Setter<string | null>;
  setModelRefreshBusy: Setter<boolean>;
  setModelRefreshSummary: Setter<string>;
  setMcpRefreshError: Setter<string | null>;
  setMcpRefreshSummary: Setter<string>;
  setMcpRefreshBusy: Setter<boolean>;
  setSkillRefreshError: Setter<string | null>;
  setSkillRefreshSummary: Setter<string>;
  setSkillRefreshBusy: Setter<boolean>;
  setExtensionRefreshError: Setter<string | null>;
  setExtensionRefreshBusy: Setter<boolean>;
  setResourceWriteBusy: Setter<boolean>;
  setProviderCatalogState: Setter<Record<string, ProviderCatalogState>>;
  setProviderDiscovery: Setter<Record<string, ProviderDiscoveryState>>;
  setCustomModel: Setter<CustomModelDraft>;
  setTokenUnits: Setter<Record<TokenField, TokenUnit>>;
  setMcpDetailState: Setter<McpInfo | null>;
  closeMcpDetail: () => void;
  setSkillDetail: (value: SkillInfo | null) => void;
  settingsData: SettingsSnapshot | null;
  providerModels: Record<string, ProviderModelInfo[]>;
  providerCatalogState: Record<string, ProviderCatalogState>;
  customModel: CustomModelDraft;
  tokenUnits: Record<TokenField, TokenUnit>;
  providerDraft: ProviderDraft;
  mcpDraft: McpDraft;
  workspaces: PiWorkspace[];
  models: ModelOption[];
  settingsDraftGuard: ReturnType<typeof createSettingsDraftGuard>;
  settingsLeaveConfirmation: ReturnType<typeof useActionConfirmation>;
  actionConfirmation: ReturnType<typeof useActionConfirmation>;
};

import { useResourceCoordination } from "./useResourceCoordination";
import { useModelResourceActions } from "./useModelResourceActions";
import { useMcpSkillResourceActions } from "./useMcpSkillResourceActions";
import { useExtensionResourceActions } from "./useExtensionResourceActions";

export function useAppSettingsController(deps: AppSettingsDependencies) {
  const {
    workspace,
    workspaceRef,
    sessionRef,
    sessionLoadRef,
    setModelSelection,
    setDefaultModelSelection,
    setModels,
    setEnabledModels,
    modelRevisionRef,
    modelWritesRef,
    defaultModelWorkspaceRef,
    settingsRequestRef,
    settingsOpen,
    setSettingsOpen,
    settingsTab,
    setSettingsTab,
    setSettingsFocus,
    settingsFocusSeqRef,
    setPluginSection,
    onOpenPluginHub,
    agentSection,
    setAgentSection,
    agentRolesSection,
    setAgentRolesSection,
    agentProfileSection,
    setAgentProfileSection,
    setSettingsData,
    setSettingsError,
    settingsDraftGuard,
    settingsLeaveConfirmation,
    settingsReturnFocusRef,
    setExtensionDetail,
    setExtensionInstallerOpen,
    setExtensionInstallPreview,
    editorSaveRef,
    setModelQuery,
    setModelView,
    setExpandedProvider,
    resourceWriteRef,
    resourceCommitRef,
    providerDiscoveryRequestsRef,
    setProviderDiscovery,
    closeMcpDetail,
    closeSkillDetail,
    showToast,
  } = deps;

  const coord = useResourceCoordination(deps);
  const { discardEditor } = coord;

  function acceptRuntimeSnapshot(snapshot: SettingsSnapshot, successMessage?: string) {
    setSettingsData(snapshot);
    const failure = runtimeRefreshFailure(snapshot.runtimeRefresh);
    if (failure) {
      showToast(failure, 'error');
    } else if (successMessage) {
      setSettingsError(null);
      showToast(successMessage, 'success');
    }
  }

  /**
   * 打开设置页并刷新快照。
   * 设置页与对话共用同一个窗口，所以关闭后把焦点还给触发元素。
   */
  async function canLeaveSettings() {
    if (!settingsOpen) return true;
    const allowed = await settingsDraftGuard.canLeave((labels) => settingsLeaveConfirmation.confirm({
      title: '丢弃未保存的设置更改？',
      cardClassName: settingsTab === 'agents' ? 'subagent-confirm' : undefined,
      description: `尚未保存：${labels.join('、')}。离开会丢弃这些编辑；已提交的保存仍会继续。`,
      confirmLabel: '丢弃并离开',
      cancelLabel: '继续编辑',
      tone: 'danger',
    }));
    if (allowed) discardEditor();
    return allowed;
  }

  function resetTransientSettingsUi() {
    setModelView('all');
    setModelQuery('');
    setExpandedProvider(null);
    for (const [id, request] of providerDiscoveryRequestsRef.current) {
      providerDiscoveryRequestsRef.current.set(id, request + 1);
    }
    setProviderDiscovery({});
  }

  function applySettingsDestination(
    tab: SettingsTab,
    focusOverride?: { kind: 'subagent-worktrees' } | { kind: 'model-pricing'; modelRef?: string },
  ) {
    const destination = resolveSettingsDestination(tab);
    if (destination.tab !== 'plugins') setSettingsTab(destination.tab);
    const focus = focusOverride ?? (destination.anchor ? { kind: destination.anchor } : null);
    setSettingsFocus(focus ? { ...focus, id: ++settingsFocusSeqRef.current } : null);
    if (destination.pluginSection) setPluginSection(destination.pluginSection);
    if (destination.agentSection) setAgentSection(destination.agentSection);
    if (destination.rolesSection) setAgentRolesSection(destination.rolesSection);
    if (destination.profileSection) setAgentProfileSection(destination.profileSection);
  }

  async function refreshSettingsSnapshot() {
    setSettingsError(null);
    const request = ++settingsRequestRef.current;
    const revision = modelRevisionRef.current.get(`default:${workspace}`) ?? 0;
    const generation = sessionLoadRef.current;
    try {
      const [snapshot, modelResult] = await Promise.all([window.piApi.settings(workspace), window.piApi.models(workspace)]);
      if (request !== settingsRequestRef.current || workspace !== workspaceRef.current) return;
      setSettingsData(snapshot);
      setModels(modelResult.models);
      setEnabledModels(modelResult.enabled ?? []);
      if (revision === (modelRevisionRef.current.get(`default:${workspace}`) ?? 0) && !modelWritesRef.current.has(`default:${workspace}`)) {
        defaultModelWorkspaceRef.current = workspace;
        setDefaultModelSelection(modelResult.defaultSelection ?? modelResult.selection);
        if (!sessionRef.current && generation === sessionLoadRef.current) setModelSelection(modelResult.defaultSelection ?? modelResult.selection);
      }
    } catch (error) {
      if (request === settingsRequestRef.current && workspace === workspaceRef.current) setSettingsError(errorText(error));
    }
  }

  async function refreshPluginResources() {
    if (resourceWriteRef.current || resourceCommitRef.current || editorSaveRef.current) return;
    const request = ++settingsRequestRef.current;
    const current = () => request === settingsRequestRef.current && workspace === workspaceRef.current;
    setSettingsError(null);
    try {
      const snapshot = await window.piApi.settings(workspace);
      if (current()) setSettingsData(snapshot);
    } catch (error) {
      if (current()) setSettingsError(errorText(error));
    }
  }

  async function selectSettingsTab(tab: SettingsTab) {
    if (isPluginWorkspaceTab(tab)) {
      const destination = resolveSettingsDestination(tab);
      await selectPluginSection(destination.pluginSection ?? 'plugins');
      return;
    }
    const destination = resolveSettingsDestination(tab);
    const sameTab = destination.tab === settingsTab;
    const sameAgentSection = !destination.agentSection || destination.agentSection === agentSection;
    const sameRolesSection = !destination.rolesSection || destination.rolesSection === agentRolesSection;
    const sameProfileSection = !destination.profileSection || destination.profileSection === agentProfileSection;
    if (sameTab && sameAgentSection && sameRolesSection && sameProfileSection && !destination.anchor) return cancelStudioPageTransition();
    if (!sameTab && !await canLeaveSettings()) return;
    const select = () => {
      applySettingsDestination(tab);
      if (!sameTab) resetTransientSettingsUi();
    };
    if (settingsOpen && (!sameTab || !sameAgentSection || !sameRolesSection || !sameProfileSection)) await changeStudioPage('settings', select);
    else select();
  }

  async function closeSettings({ restoreFocus = true, navigate, transition = 'workspace' }: {
    restoreFocus?: boolean; navigate?: () => void; transition?: 'workspace';
  } = {}) {
    if (!await canLeaveSettings()) return false;
    const close = () => {
      if (!restoreFocus) settingsReturnFocusRef.current = null;
      setSettingsFocus(null);
      setSettingsTab('general');
      setAgentSection('engines');
      setAgentRolesSection('bots');
      setAgentProfileSection('tools');
      resetTransientSettingsUi();
      setExtensionDetail(null);
      setExtensionInstallerOpen(false);
      setExtensionInstallPreview(null);
      closeSkillDetail();
      closeMcpDetail();
      setSettingsOpen(false);
      navigate?.();
    };
    await changeStudioPage(transition, close);
    return true;
  }

  async function openSettings(
    tab?: SettingsTab,
    focusOverride?: { kind: 'subagent-worktrees' } | { kind: 'model-pricing'; modelRef?: string },
  ) {
    if (tab && isPluginWorkspaceTab(tab)) {
      const destination = resolveSettingsDestination(tab);
      await selectPluginSection(destination.pluginSection ?? 'plugins');
      return;
    }
    const leavingPage = settingsOpen && tab && resolveSettingsDestination(tab).tab !== settingsTab;
    if (leavingPage && !await canLeaveSettings()) return;
    if (!settingsOpen) settingsReturnFocusRef.current = document.activeElement as HTMLElement;
    let refresh: Promise<void> | undefined;
    const open = () => {
      if (tab) {
        applySettingsDestination(tab, focusOverride);
        if (leavingPage) resetTransientSettingsUi();
      } else if (!settingsOpen) {
        setSettingsTab('general');
        setSettingsFocus(null);
        resetTransientSettingsUi();
      }
      setSettingsOpen(true);
      refresh = refreshSettingsSnapshot();
    };
    if (!settingsOpen || leavingPage) await changeStudioPage(settingsOpen ? 'settings' : 'workspace', open);
    else open();
    await refresh;
  }

  // __SETTINGS_ACTIONS_CONTINUE__

  async function selectPluginSection(section: PluginWorkspaceSection) {
    if (settingsOpen && !await canLeaveSettings()) return;
    await changeStudioPage(settingsOpen ? 'workspace' : 'capabilities', () => {
      if (settingsOpen) {
        settingsReturnFocusRef.current = null;
        setSettingsFocus(null);
        setSettingsTab('general');
        setAgentSection('engines');
        setAgentRolesSection('bots');
        setAgentProfileSection('tools');
        resetTransientSettingsUi();
        setSettingsOpen(false);
      }
      setPluginSection(section);
      onOpenPluginHub?.(section);
    });
  }

  async function selectAgentSection(section: AgentConfigSection) {
    if (section === agentSection && settingsTab === 'agents') return;
    const leavingPage = settingsTab !== 'agents';
    if (leavingPage && !await canLeaveSettings()) return;
    await changeStudioPage('settings', () => {
      setSettingsTab('agents');
      setSettingsFocus(null);
      setAgentSection(section);
      if (leavingPage) resetTransientSettingsUi();
    });
  }

  async function selectAgentRolesSection(section: AgentRolesSection) {
    if (section === agentRolesSection && settingsTab === 'agent-roles') return;
    const leavingPage = settingsTab !== 'agent-roles';
    if (leavingPage && !await canLeaveSettings()) return;
    await changeStudioPage('settings', () => {
      setSettingsTab('agent-roles');
      setSettingsFocus(null);
      setAgentRolesSection(section);
      if (leavingPage) resetTransientSettingsUi();
    });
  }

  async function selectAgentProfileSection(section: AgentProfilesSection) {
    if (section === agentProfileSection && settingsTab === 'agent-profiles') return;
    const leavingPage = settingsTab !== 'agent-profiles';
    if (!await canLeaveSettings()) return;
    await changeStudioPage('settings', () => {
      setSettingsTab('agent-profiles');
      setSettingsFocus(null);
      setAgentProfileSection(section);
      if (leavingPage) resetTransientSettingsUi();
    });
  }

  const modelActions = useModelResourceActions(deps, coord);
  const mcpSkillActions = useMcpSkillResourceActions(deps, coord);
  const extensionActions = useExtensionResourceActions(deps, {
    acceptRuntimeSnapshot,
    invalidateResourceReads: coord.invalidateResourceReads,
  });

  return {
    acceptRuntimeSnapshot,
    canLeaveSettings,
    resetTransientSettingsUi,
    applySettingsDestination,
    refreshSettingsSnapshot,
    refreshPluginResources,
    selectSettingsTab,
    closeSettings,
    openSettings,
    selectPluginSection,
    selectAgentSection,
    selectAgentRolesSection,
    selectAgentProfileSection,
    ...coord,
    ...modelActions,
    ...mcpSkillActions,
    ...extensionActions,
  };
}

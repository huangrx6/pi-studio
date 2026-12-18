import { changeStudioPage } from './shared/lib/studio-transition';
import { UpdateEntry } from './features/update/UpdateEntry';
import { PanelProvider } from './shared/ui/PanelDock';
import { seedTemporaryChat } from './features/temporary-chat/temporary-chat-store';
import { ModelPickerContext } from './features/models/model-picker-context';
import { useSessionNavigation } from './shell/hooks/useSessionNavigation';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ExtensionSlot } from './features/extensions/ExtensionSlot';
import type { ExtensionSummaryContext } from './features/extensions/ExtensionSummaries';
import { StudioStatusBar } from './shell/layout/StudioStatusBar';
import { SettingsToast, useSettingsToast } from './shared/settings/SettingsToast';
import { SurfaceActiveContext } from './shared/lib/surface-visibility';
import { SettingsDraftContext } from './shared/settings/SettingsDraftGuard';
import { ExtensionAppearanceContext } from './features/extensions/ExtensionStatusIcon';
import { ConversationActionPalette } from './features/conversation/actions/ConversationActionPalette';
import type { RemoteHost, RemoteWorkspace } from './types/remote-hosts';
import { RemotePairingConfirmModal } from './features/mobile/RemotePairingConfirmModal';
import { DictationProvider } from './features/speech/DictationProvider';
import { smartJoinInsertion } from './shared/lib/dictation/target-router';
import type { TeamRoute } from './features/team/TeamCanvas';
import { readCachedNavigation } from './shell/layout/navigation-persistence';
import {
  apiTypeOptions,
  settingsPages,
  type HostsView,
  type MobileView,
  type PlansView,
  type PluginWorkspaceSection,
  type SettingsTab,
  type SidebarSection,
} from './shell/layout/app-shell-config';
import { AppDialogs } from './shell/layout/AppDialogs';
import { QuitConfirmDialog } from './shell/layout/QuitConfirmDialog';
import type { ModalDismiss } from './shared/ui/useModalDialog';
import { BackgroundLayer } from './shell/layout/BackgroundLayer';
import { useGitWorkspaceStatus } from './shell/hooks/useGitWorkspaceStatus';
import { GitRepositoryContext, useWorkspaceRepositories } from './features/git/useWorkspaceRepositories';
import { StatusBarGitChip } from './features/git/StatusBarGitChip';
import { SettingsNavigation } from './shell/settings/SettingsNavigation';
import { TemporaryHistoryList } from './features/temporary-chat/TemporaryHistoryList';
import { SpatialStudioShell } from './shell/spatial/SpatialStudioShell';
import type { SpatialLocation } from './shell/spatial/spatial-types';
import { useAppFoundation } from './shell/hooks/useAppFoundation';
import { useWindowChrome } from './shell/hooks/useWindowChrome';
import { trackDismissFocus } from './shared/lib/keyboard-navigation';
import { useLaunchScreen } from './shell/hooks/useLaunchScreen';
import { useConversationController } from './shell/hooks/useConversationController';
import { MarkdownActions } from './shared/markdown/markdown-actions';
import { loadPluginHub, loadSettings, loadTemporaryChat } from './shell/spatial/spaceLoaders';
import { preloadFilePreview } from './shared/files/DeferredFilePreview';
import { errorText } from './shared/lib/error-text';
import { PageLoading } from './shared/ui/PageLoading';

const PluginHubCanvas = lazy(() => loadPluginHub().then(module => ({ default: module.PluginHubCanvas })));
const TemporaryChatCanvas = lazy(() => loadTemporaryChat().then(module => ({ default: module.TemporaryChatCanvas })));
const PlansCanvas = lazy(() => import('./features/plans/PlansCanvas').then(module => ({ default: module.PlansCanvas })));
const RemoteHostsCanvas = lazy(() => import('./features/remote-hosts/RemoteHostsCanvas').then(module => ({ default: module.RemoteHostsCanvas })));
const MobileCanvas = lazy(() => import('./features/mobile/MobileCanvas').then(module => ({ default: module.MobileCanvas })));
const SettingsOverlay = lazy(() => loadSettings().then(module => ({ default: module.SettingsOverlay })));
const SettingsEditorDialog = lazy(() => import('./shell/settings/SettingsEditorDialog').then(module => ({ default: module.SettingsEditorDialog })));
const LogViewerModal = lazy(() => import('./features/logs/LogViewerModal').then(module => ({ default: module.LogViewerModal })));
const ProjectLauncherModal = lazy(() => import('./shell/sidebar/ProjectLauncherModal').then(module => ({ default: module.ProjectLauncherModal })));
const RemoteWorkspaceBrowserDrawer = lazy(() => import('./features/remote-hosts/RemoteWorkspaceBrowserDrawer').then(module => ({ default: module.RemoteWorkspaceBrowserDrawer })));

function preloadDeferredSettingsTab(id: string) {
  void loadSettings()
    .then(module => module.preloadSettingsTab(id))
    .catch(() => {});
}

/** Application composition root: foundation state, conversation runtime, then layout. */
export function App() {
  useWindowChrome();
  useEffect(trackDismissFocus, []);
  const showSettingsToast = useSettingsToast();
  useEffect(() => {
    const warm = () => {
      void preloadFilePreview().catch(() => {});
    };
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(warm, { timeout: 2500 });
      return () => window.cancelIdleCallback(id);
    }
    const timer = window.setTimeout(warm, 1200);
    return () => window.clearTimeout(timer);
  }, []);
  const foundation = useAppFoundation();
  const conversation = useConversationController(foundation);
  const {
    preferences,
    handleBackgroundUnavailable,
    updateSnapshot,
    updateProgress,
    openUpdateDialog,
    updateDialogOpen,
    closeUpdateDialog,
    checkUpdates,
    downloadUpdate,
    installUpdate,
    shortcutsOpen,
    setShortcutsOpen,
    workspaces,
    workspace,
    session,
    modelSelection,
    models,
    defaultModelSelection,
    conversationListRefreshError,
    stateLoading,
    sidebarMutating,
    activeWorkspace,
    openTemporaryChat,
    teamRoute, setTeamRoute,
    workbench,
    openBrowserTab,
    openFile,
    loadState,
    actionConfirmation,
    settingsLeaveConfirmation,
    settingsDraftGuard,
    confirmRequest,
    setConfirmRequest,
    fullPermissionOpen,
    fullPermissionAck,
    setFullPermissionAck,
    setFullPermissionOpen,
    applyPermission,
    settingsError,
    setError,
    turnActive,
    messages,
    visiblePermission,
    setPrompt,
    composerEditorRef,
  } = foundation;
  const { setOuterReady } = useLaunchScreen(
    foundation.initialStateSettled && foundation.composerPersistenceReady
      && (visiblePermission?.status === 'ready' || visiblePermission?.status === 'error'),
    preferences.backgroundMedia?.url,
    false,
  );
  const {
    settingsWorkspace,
    settingsOpen,
    settingsTab,
    settingsData,
    setMcpRefreshError,
    setMcpRefreshSummary,
    skillRefreshError,
    skillRefreshSummary,
    skillRefreshBusy,
    extensionRefreshError,
    extensionRefreshBusy,
    resourceWriteBusy,
    extensionInstallerOpen,
    setExtensionInstallerOpen,
    extensionInstallPreview,
    setExtensionInstallPreview,
    extensionDetail,
    setExtensionDetail,
    skillDetail,
    toggleSkillTrust,
    closeSkillDetail,
    mcpDetail,
    closeMcpDetail,
    mcpDetailOwnerGeneration,
    mcpOAuthRecoveryRef,
    mcpRefreshRequestRef,
    resourcePendingRef,
    mcpDetailGenerationRef,
    openSettings,
    closeSettings,
    refreshSavedSkillConfiguration,
    notifyExtension,
    appHubOpen,
    section,
    selectSection,
    statusPanelId,
    closeStatusPanel,
    conversationExtensions,
    openExtensionPanel,
    handleOpenFile,
    sendPromptFromExtension,
    refreshConversationList,
    undoArchive, restoreArchivedConversation,
    permanentlyDeleteArchivedConversation,
    deleteArchivedGroup,
    actionPaletteOpen,
    setActionPaletteOpen,
    availableConversationActions,
    actionResourcesLoading,
    actionResourcesError,
    executeConversationAction,
  } = conversation;

  const [projectLauncherOpen, setProjectLauncherOpen] = useState(false);
  const [quickRemoteWorkspace, setQuickRemoteWorkspace] = useState<RemoteWorkspace | null>(null);

  const [requestedProject, setRequestedProject] = useState<{ cwd: string } | null>(null);
  const selectLocalWorkspace = useCallback((cwd: string) => {
    foundation.changeWorkspace(cwd);
    setRequestedProject({ cwd });
  }, [foundation.changeWorkspace]);
  const pickLocalWorkspace = useCallback(() => {
    void window.piApi.chooseWorkspace().then(selected => {
      if (!selected) return;
      selectLocalWorkspace(selected);
      void loadState().catch(cause => showSettingsToast(errorText(cause), 'error'));
    }).catch(cause => showSettingsToast(errorText(cause), 'error'));
  }, [loadState, selectLocalWorkspace, showSettingsToast]);

  const chooseFile = useCallback(() => setProjectLauncherOpen(true), []);
  const beforeScratchpad = useRef<SidebarSection>('conversations');
  useEffect(() => {
    if (section !== 'temporary') beforeScratchpad.current = section;
  }, [section]);
  const closeScratchpad = () => selectSection(beforeScratchpad.current);

  const openRemoteHostTerminal = useCallback((host: RemoteHost) => {
    void window.piApi.openToolWindow({
      kind: 'terminal',
      remoteHostId: host.id,
      title: host.name,
    }).catch(error => showSettingsToast(errorText(error), 'error'));
  }, [showSettingsToast]);

  const [spatialLocation, setSpatialLocation] = useState<SpatialLocation>({ level: 'desktop' });
  const activeSpatialCwd = 'cwd' in spatialLocation ? spatialLocation.cwd : '';
  const panelWorkspace = activeSpatialCwd || workbench.cwd;
  // 全局页面（应用与插件等）的 owner/cwd 是 ''；插件与工具窗口的 IPC 仍需要一个真实工作区，
  // 否则安装插件会以空工作区刷新运行时，把项目技能与项目路径覆盖成空。
  const ipcWorkspace = panelWorkspace || workspace;
  const repositories = useWorkspaceRepositories(panelWorkspace);
  const { status: gitStatus, refresh: refreshGitStatus } = useGitWorkspaceStatus(panelWorkspace, repositories.selected?.id);
  const checkout = gitStatus?.worktrees.find(tree => tree.path === panelWorkspace);
  const checkedOutBranch = checkout?.branch || checkout?.head?.slice(0, 8);
  const listedBranch = workspaces.find(row => row.cwd === panelWorkspace)?.worktree?.branch;
  useEffect(() => {
    if (checkedOutBranch && checkedOutBranch !== listedBranch) void loadState().catch(cause => setError(errorText(cause)));
  }, [panelWorkspace, checkedOutBranch, listedBranch, loadState, setError]);
  const openGit = workbench.openGitTab;
  const openSessionRequestEvents = useCallback((conversationId?: string) => {
    settingsWorkspace.state.openRequestEvents(conversationId ? { conversationId } : undefined);
  }, [settingsWorkspace.state]);
  /** Latest browser opener, read through a ref so the context value stays stable. */
  const markdownLinkRef = useRef<(url: string) => void>(() => {});
  markdownLinkRef.current = (url: string) => {
    void (async () => {
      const raw = String(url || '').trim();
      if (!raw) return;
      try {
        const settings = await window.piApi.browserAdvancedSettings?.();
        let local = false;
        try {
          const parsed = new URL(raw);
          local = parsed.protocol === 'file:'
            || parsed.hostname === 'localhost'
            || parsed.hostname === '127.0.0.1'
            || parsed.hostname === '[::1]'
            || parsed.hostname.endsWith('.localhost');
        } catch {
          // Absolute/relative filesystem paths and bare localhost hosts.
          local = raw.startsWith('file:')
            || raw.startsWith('/')
            || raw.startsWith('~/')
            || raw.startsWith('./')
            || raw.startsWith('../')
            || /^[A-Za-z]:[\\/]/.test(raw)
            || /^localhost(?::\d+)?(?:[/?#].*)?$/i.test(raw)
            || /^127\.0\.0\.1(?::\d+)?(?:[/?#].*)?$/i.test(raw);
        }
        const target = (local ? settings?.localLinkOpenTarget : settings?.webLinkOpenTarget) === 'system'
          ? 'system'
          : 'workbench';

        if (target === 'system') {
          if (/^https?:\/\//i.test(raw)) {
            await window.piApi.openLink(raw, 'external');
            return;
          }
          if (local) {
            const filePath = (() => {
              try {
                if (/^file:/i.test(raw)) return decodeURIComponent(new URL(raw).pathname || '');
              } catch {
                // fall through
              }
              return raw.replace(/^file:\/\//i, '');
            })();
            if (filePath) {
              await window.piApi.openWith({ path: filePath, source: 'external' });
              return;
            }
          }
        }

        const browsable = raw === 'about:blank'
          || /^https?:\/\//i.test(raw)
          || /^file:.*\.html?([?#].*)?$/i.test(raw)
          || /\.html?([?#].*)?$/i.test(raw)
          || /^localhost(?::\d+)?(?:[/?#].*)?$/i.test(raw)
          || /^127\.0\.0\.1(?::\d+)?(?:[/?#].*)?$/i.test(raw);
        if (local && !browsable) {
          const filePath = (() => {
            try {
              if (/^file:/i.test(raw)) return decodeURIComponent(new URL(raw).pathname || '');
            } catch {
              // fall through
            }
            return raw.replace(/^file:\/\//i, '');
          })();
          if (filePath) {
            void openFile(filePath, undefined, 'external');
            return;
          }
        }
        openBrowserTab(raw, { background: Boolean(settings?.openLinksInBackground) });
        return;
      } catch {
        // Fall through to workbench browser.
      }
      openBrowserTab(raw);
    })();
  };

  const [plansView, setPlansView] = useState<PlansView>(() => readCachedNavigation().plansView);
  const [hostsView, setHostsView] = useState<HostsView>(() => readCachedNavigation().hostsView);
  const navigateTeam = useCallback((route: TeamRoute) => {
    if ((route.view === 'thread' || route.view === 'new') && route.cwd) foundation.expandWorkspace(route.cwd);
    selectSection('team');
    setTeamRoute(route);
  }, [selectSection, setTeamRoute, foundation.expandWorkspace]);
  const [mobileView, setMobileView] = useState<MobileView>(() => readCachedNavigation().mobileView);
  const {
    activeId: temporaryId,
    selection: temporaryModel,
    history: temporaryHistory,
    archivedHistory: archivedTemporaryHistory,
    allHistory: allTemporaryHistory,
    loading: temporaryHistoryLoading,
    error: temporaryHistoryError,
    open: openTemporaryHistory,
    refresh: refreshTemporaryHistory,
    rename: renameTemporaryHistory,
    archive: archiveTemporaryHistory,
    remove: deleteTemporaryHistory,
  } = conversation.temporary;
  const runInWorkbench = useCallback(async (action: () => void | Promise<unknown>) => {
    if (settingsOpen && !await closeSettings({ restoreFocus: false })) return;
    await action();
  }, [settingsOpen, closeSettings]);
  const onSidebarSectionChange = useCallback((next: SidebarSection) => {
    void runInWorkbench(() => {
      selectSection(next);
    });
  }, [runInWorkbench, selectSection]);
  const [catalogVisit, setCatalogVisit] = useState(0);
  const [logViewerOpen, setLogViewerOpen] = useState<boolean>();
  const showPlansView = useCallback((view: PlansView) => {
    void changeStudioPage('capabilities', () => setPlansView(view));
  }, []);
  const showMobileView = useCallback((view: MobileView) => {
    void changeStudioPage('capabilities', () => setMobileView(view));
  }, []);
  const handleSelectPluginSection = useCallback((nextSection: PluginWorkspaceSection) => {
    if (nextSection === 'plugins') setCatalogVisit(visit => visit + 1);
    void settingsWorkspace.controller.selectPluginSection(nextSection);
  }, [settingsWorkspace.controller]);
  const openLaunchableApp = useCallback((panelId: string) => {
    void openExtensionPanel(panelId);
  }, [openExtensionPanel]);
  const renderSettingsNavigation = () => <SettingsNavigation
    pages={settingsPages}
    activeId={settingsTab}
    onPreload={preloadDeferredSettingsTab}
    onSelect={id => { void settingsWorkspace.controller.selectSettingsTab(id as SettingsTab); }}
  />;

  const openSettingsPage = useCallback((page?: Parameters<typeof openSettings>[0]) => {
    void openSettings(page);
  }, [openSettings]);
  const openModelsSettings = useCallback(() => {
    void openSettings('models');
  }, [openSettings]);

  const quotaProviders = useMemo(
    () => (settingsData?.providers ?? [])
      .filter((provider) => provider.enabled && provider.quotaEnabled)
      .map((provider) => ({ id: provider.id, name: provider.name })),
    [settingsData?.providers],
  );
  const pickerContext = useMemo(() => ({
    models, defaultSelection: defaultModelSelection, quotaProviders, onManage: openModelsSettings,
  }), [models, defaultModelSelection, quotaProviders, openModelsSettings]);

  const extensionPicker = useMemo<ExtensionSummaryContext>(() => ({
    surface: conversationExtensions.surface,
    cwd: panelWorkspace,
    sessionId: session?.id,
    modelRef: modelSelection.modelRef,
    onOpenPanel: panelId => { void openExtensionPanel(panelId); },
    onOpenSettings: openSettingsPage,
    onSendPrompt: (text, submit) => { void runInWorkbench(() => sendPromptFromExtension(text, submit)); },
    onNotify: notifyExtension,
  }), [
    conversationExtensions.surface,
    modelSelection.modelRef,
    notifyExtension,
    openExtensionPanel,
    openSettingsPage,
    panelWorkspace,
    runInWorkbench,
    sendPromptFromExtension,
    session?.id,
  ]);
  const activeThreadMetricsId = spatialLocation.level === 'board' && spatialLocation.threadId
    ? `thread:${spatialLocation.threadId}`
    : undefined;
  const showStatusBarGit = (spatialLocation.level === 'project' || spatialLocation.level === 'board')
    && Boolean(activeSpatialCwd)
    && Boolean(gitStatus?.available);
  const chatExtensions = useMemo(() => {
    if (section === 'temporary') {
      return { ...extensionPicker, sessionId: undefined, modelRef: temporaryModel?.modelRef };
    }
    if (activeThreadMetricsId) {
      return { ...extensionPicker, sessionId: activeThreadMetricsId };
    }
    return extensionPicker;
  }, [section, temporaryModel?.modelRef, activeThreadMetricsId, extensionPicker]);
  const temporaryChat = section === 'temporary' ? allTemporaryHistory.find(row => row.id === temporaryId) : undefined;
  const sessionTitle = section === 'temporary' ? temporaryChat?.title || '临时对话'
    : section === 'team' && teamRoute.view === 'thread'
      ? '协作线程'
      : session?.title || '对话';
  const tabNavigation = useRef(conversation);
  tabNavigation.current = conversation;
  const openRegisteredWorktree = useCallback(async (targetCwd: string) => {
    if (settingsOpen && !await closeSettings({ restoreFocus: false })) return;
    await loadState();
    selectLocalWorkspace(targetCwd);
    await tabNavigation.current.openWorktree(targetCwd);
  }, [settingsOpen, closeSettings, loadState, selectLocalWorkspace]);
  const statusBarPanel = conversationExtensions.statusPanels.find(item => item.id === statusPanelId);
  const statusBarItems = useMemo(() => {
    if (!activeThreadMetricsId) {
      return section === 'temporary'
        ? conversationExtensions.statusBarItems
        : conversationExtensions.globalStatusBarItems;
    }
    const base = conversationExtensions.globalStatusBarItems;
    const metricsChip = conversationExtensions.surface.items.find(
      (item) => item.extensionId === 'builtin:studio-metrics'
        && item.slot !== 'status.detail'
        && item.slot !== 'tool.view',
    );
    if (
      !metricsChip
      || preferences.extensionPlacements[metricsChip.id] === 'hidden'
      || base.some((item) => item.id === metricsChip.id)
    ) {
      return base;
    }
    return [metricsChip, ...base];
  }, [
    activeThreadMetricsId,
    section,
    conversationExtensions.statusBarItems,
    conversationExtensions.globalStatusBarItems,
    conversationExtensions.surface.items,
    preferences.extensionPlacements,
  ]);
  const statusBarMetricsOpen = statusBarPanel?.extensionId === 'builtin:studio-metrics';

  const extensionWorkspaces = useMemo(
    () => workspaces.map(item => ({ name: item.name, path: item.cwd })),
    [workspaces],
  );

  const markdownActionsValue = useMemo(() => ({
    cwd: panelWorkspace,
    openFile: handleOpenFile,
    openLocalFile: (path: string) => {
      // All local links honor localLinkOpenTarget (one setting; Studio picks the surface).
      void (async () => {
        const raw = String(path || '').trim();
        if (!raw) return;
        try {
          const settings = await window.piApi.browserAdvancedSettings?.();
          if (settings?.localLinkOpenTarget === 'system') {
            await window.piApi.openWith({ path: raw, source: 'external' });
            return;
          }
        } catch {
          // Fall through to workbench / in-app preview.
        }
        if (/\.html?$/i.test(raw.split(/[?#]/)[0] || '')) {
          markdownLinkRef.current(raw);
          return;
        }
        void openFile(raw, undefined, 'external');
      })();
    },
    openLink: (url: string) => markdownLinkRef.current(url),
  }), [panelWorkspace, session?.id, handleOpenFile, openFile]);

  useEffect(() => (
    window.piApi.onWorkbenchRefresh?.(event => {
      if (event.scope === 'all' || event.scope === 'sessions') void loadState({ silent: true }).catch(() => { /* 刷新失败不打断界面 */ });
    })
  ), [loadState]);

  const toolKey = workbench.owner || 'studio';
  useEffect(() => {
    void window.piApi.setToolWindowShortcuts?.(preferences.shortcuts)?.catch(() => {});
  }, [preferences.shortcuts]);
  useEffect(() => {
    if (settingsOpen) void window.piApi.hideToolWindow({ overlayOnly: true }).catch(cause => setError(errorText(cause)));
  }, [settingsOpen, setError]);
  const toolSessionId = section === 'conversations' ? session?.id : undefined;
  useLayoutEffect(() => {
    void window.piApi.setToolWindowContext?.({key: toolKey, cwd: ipcWorkspace, sessionId: toolSessionId,
      title: workbench.owner ? sessionTitle : 'Weave', workspaces: extensionWorkspaces}).catch(cause => setError(errorText(cause)));
  }, [toolKey, ipcWorkspace, toolSessionId, sessionTitle, workbench.owner, extensionWorkspaces, setError]);
  useLayoutEffect(() => window.piApi.onToolWindowAction?.(action => {
    if (action.ownerKey !== toolKey) return;
    if (action.kind === 'settings') {
      openSettingsPage(action.page);
      return;
    }
    void runInWorkbench(() => {
      if (action.kind === 'focus-owner') {
        const target = action.targetOwnerKey;
        if (target.startsWith('conversation:')) {
          const id = target.slice('conversation:'.length);
          if (id) return conversation.openSession({ id });
        } else if (target.startsWith('temporary:')) {
          const id = target.slice('temporary:'.length);
          if (id) {
            selectSection('temporary');
            return openTemporaryHistory(id);
          }
        } else if (target.startsWith('thread:')) {
          const threadId = target.slice('thread:'.length);
          const cwd = action.cwd || workspace || workspaces[0]?.cwd;
          if (threadId && cwd) navigateTeam({ view: 'thread', cwd, threadId });
        }
        return;
      }
      if (action.kind === 'file') return openFile(action.path, toolSessionId, 'external');
      if (action.kind === 'temporary') return openTemporaryChat(action.options);
      if (action.kind === 'prompt' && section === 'temporary') {
        seedTemporaryChat(temporaryId, action.text, action.submit);
        workbench.activate('chat');
      }
      if (action.kind === 'prompt' && section === 'conversations') {
        workbench.activate('chat');
        sendPromptFromExtension(action.text, action.submit);
      }
    });
  }), [toolKey, toolSessionId, temporaryId, section, workspaces, conversation.openSession, selectSection, openTemporaryHistory, navigateTeam, openFile, openSettingsPage, openTemporaryChat, runInWorkbench, sendPromptFromExtension, workbench.activate]);
  const navigationReady = useSessionNavigation(foundation, conversation, {
    pluginSection: settingsWorkspace.state.pluginSection,
    setPluginSection: settingsWorkspace.state.setPluginSection,
    plansView,
    setPlansView,
    hostsView,
    setHostsView,
    mobileView,
    setMobileView,
  });
  const previousTree = useRef<{ cwd: string; owner: string }>();
  useEffect(() => {
    // Refreshing Git can discover a new repository or branch. Restore its session
    // after leaving settings so the refresh cannot navigate away from the page.
    if (settingsOpen || !navigationReady || !workbench.ready || !workbench.shared) return;
    const last = previousTree.current;
    previousTree.current = { cwd: workbench.cwd, owner: workbench.layoutOwner };
    if (last?.cwd !== workbench.cwd || last.owner === workbench.layoutOwner) return;
    void tabNavigation.current.openWorktree(workbench.cwd);
  }, [settingsOpen, navigationReady, workbench.ready, workbench.shared, workbench.cwd, workbench.layoutOwner]);
  const handleInsertDictationToConversation = useCallback(async (text: string): Promise<boolean> => {
    const cleaned = text.trim();
    if (!cleaned) return false;
    if (settingsOpen && !await closeSettings({ restoreFocus: false })) return false;
    if (section !== 'conversations' || appHubOpen) selectSection('conversations');
    workbench.activate('chat');
    requestAnimationFrame(() => {
      const editor = composerEditorRef.current;
      if (editor) {
        const current = editor.value;
        const joined = smartJoinInsertion(current.slice(-1), cleaned);
        editor.focus();
        editor.setSelectionRange(current.length, current.length);
        editor.replaceSelection(joined);
        return;
      }
      setPrompt((prev) => `${prev}${smartJoinInsertion(prev.slice(-1), cleaned)}`);
      requestAnimationFrame(() => {
        const mounted = composerEditorRef.current;
        if (!mounted) return;
        mounted.focus();
        const len = mounted.value.length;
        mounted.setSelectionRange(len, len);
      });
    });
    return true;
  }, [settingsOpen, closeSettings, section, appHubOpen, selectSection, workbench, composerEditorRef, setPrompt]);
  const showDraft = (id: string) => {
    if (id !== temporaryId) void changeStudioPage('project', () => openTemporaryHistory(id));
  };
  return (
    <PanelProvider>
    <GitRepositoryContext.Provider value={repositories}>
    <MarkdownActions.Provider value={markdownActionsValue}>
    <ExtensionAppearanceContext.Provider value={preferences.extensionAppearances}>
    <DictationProvider
      workspace={workspace}
      shortcuts={preferences.shortcuts}
      onOpenSpeechSettings={() => openSettingsPage('speech')}
      onInsertToConversation={handleInsertDictationToConversation}
    >
    {/* 单层全窗口底层壁纸，不改变窗口布局与外框。 */}
    {preferences.backgroundMedia && <BackgroundLayer
      media={preferences.backgroundMedia}
      opacity={preferences.backgroundOpacity}
      blur={preferences.backgroundBlur}
      onReady={setOuterReady}
      onError={() => handleBackgroundUnavailable(preferences.backgroundMedia!.url)}
    />}
    <div
      className={`app ${preferences.backgroundMedia ? 'has-custom-background' : ''}`}
    >
      {!settingsOpen && actionPaletteOpen && <ConversationActionPalette
        actions={availableConversationActions}
        loading={actionResourcesLoading}
        resourceError={actionResourcesError}
        onExecute={executeConversationAction}
        onClose={() => setActionPaletteOpen(false)}
      />}
      <ModelPickerContext.Provider value={pickerContext}>
      <SpatialStudioShell
        workspaces={workspaces}
        loadingProjects={stateLoading}
        onAddProject={chooseFile}
        onRemoveProject={(cwd) => conversation.sidebarAction('workspace', cwd, 'remove')}
        onReloadProjects={loadState}
        onOpenSettings={openSettingsPage}
        section={section}
        requestedProject={requestedProject}
        settingsOpen={settingsOpen}
        shortcuts={preferences.shortcuts}
        onSectionChange={selectSection}
        onTeamRoute={setTeamRoute}
        onLocationChange={setSpatialLocation}
        onWorkspaceChange={foundation.changeWorkspace}
        onCloseSettings={closeSettings}
        onCloseScratchpad={closeScratchpad}
        onNewScratchpad={() => void changeStudioPage('project', () => openTemporaryChat())}
        theme={preferences.theme}
        onThemeChange={(nextTheme) => foundation.updatePreference('theme', nextTheme)}
        onToggleToolWindow={foundation.toggleToolWindow}
        onOpenTerminal={() => foundation.openTerminalTab(true)}
        onOpenBrowser={() => openBrowserTab()}
        onOpenUpdateDialog={openUpdateDialog}
        scratchHistory={{ active: temporaryId, items: temporaryHistory, open: showDraft }}
        scratchHistoryList={<TemporaryHistoryList scratchpad
          activeId={temporaryId} history={temporaryHistory} archivedHistory={archivedTemporaryHistory}
          loading={temporaryHistoryLoading} error={temporaryHistoryError} onRetry={refreshTemporaryHistory}
          onOpen={showDraft} onRename={renameTemporaryHistory}
          onArchive={archiveTemporaryHistory} onDelete={deleteTemporaryHistory}
        />}
        updateEntry={!updateDialogOpen && <UpdateEntry state={updateSnapshot.state} progress={updateProgress} onOpen={openUpdateDialog} />}
        renderSettingsNavigation={renderSettingsNavigation}
        settingsLinks={settingsOpen ? settingsPages.map(({ id, label, group, icon }) => ({
          id, label, group, icon, active: settingsTab === id, select: () => void settingsWorkspace.controller.selectSettingsTab(id),
        })) : []}
        capabilityPages={{
          plugins: { value: settingsWorkspace.state.pluginSection, select: handleSelectPluginSection },
          plans: { value: plansView, select: setPlansView },
          hosts: { value: hostsView, select: setHostsView },
          mobile: { value: mobileView, select: setMobileView },
        }}
        renderPluginsHub={() => (
          <SurfaceActiveContext.Provider value={!settingsOpen && section !== 'temporary'}>
            <PluginHubCanvas
              section={settingsWorkspace.state.pluginSection}
              onSectionChange={handleSelectPluginSection}
              catalogVisit={catalogVisit}
              cwd={ipcWorkspace}
              workspace={workspace}
              workspaces={workspaces}
              workspaceRef={foundation.workspaceRef}
              activeWorkspaceName={activeWorkspace?.name}
              settings={settingsWorkspace}
              settingsError={settingsError}
              panels={conversationExtensions.panels}
              extensionOrder={{
                items: conversationExtensions.orderableItems,
                order: conversationExtensions.order,
                saving: conversationExtensions.savingOrder,
                onSave: conversationExtensions.saveOrder,
                onRetry: conversationExtensions.retryOrder,
              }}
              sidebarCollapsed={false}
              onExpandSidebar={() => {}}
              onOpenApp={openLaunchableApp}
            />
          </SurfaceActiveContext.Provider>
        )}
        renderPlans={() => (<>
          <PlansCanvas
            view={plansView}
            onViewChange={showPlansView}
            workspaces={workspaces}
            currentWorkspace={workspace}
            onReloadProjects={loadState}
            onOpenSession={(id) => { void conversation.openSession({ id }); }}
          />
        </>)}
        renderHosts={() => (<>
          <RemoteHostsCanvas view={hostsView} />
        </>)}
        renderMobile={() => (<>
          <MobileCanvas
            view={mobileView}
            sidebarCollapsed={false}
            onExpandSidebar={() => {}}
            onSelectView={showMobileView}
            onOpenMobileSettings={() => void settingsWorkspace.controller.openSettings('mobile')}
          />
        </>)}
      >
        {section === 'temporary' && !settingsOpen && (
          <section className="spatial-scratch" aria-label="草稿纸">
            <Suspense fallback={<main className="main shell-canvas temporary-main-canvas"><PageLoading>正在打开草稿纸…</PageLoading></main>}>
              <TemporaryChatCanvas id={temporaryId} layout={workbench} stepDisplay={preferences.stepDisplay}
                stepCollapse={preferences.stepCollapse} />
            </Suspense>
          </section>
        )}

        {settingsOpen && (
          <div className="spatial-settings-page">
            <Suspense fallback={
              <section className="settings-overlay" aria-busy="true">
                <div className="content-region">
                  <PageLoading>正在打开设置…</PageLoading>
                </div>
              </section>
            }>
              <SettingsOverlay
                onOpenWorktree={openRegisteredWorktree}
                onOpenGitChanges={() => openGit('changes')}
                onChooseWorkspace={chooseFile}
                onOpenBrowser={(url) => openBrowserTab(url || '')}
                onOpenMobileView={(view) => {
                  setMobileView(view);
                  onSidebarSectionChange('mobile');
                }}
                onOpenLogs={() => setLogViewerOpen(true)}
                onOpenConversation={(id) => { void conversation.openSession({ id }); }}
                workspace={workspace}
                workspaces={workspaces}
                sessionId={session?.id}
                models={models}
                defaultModelSelection={defaultModelSelection}
                settings={settingsWorkspace}
                settingsError={settingsError}
                draftGuard={settingsDraftGuard}
                workspaceNotices={{
                  conversationListRefreshError,
                  stateLoading,
                  onRefreshConversations: () => void refreshConversationList(),
                }}
                appearance={{
                  preferences,
                  onChange: foundation.updatePreference,
                  backgroundBusy: foundation.backgroundBusy,
                  onChooseBackground: () => void foundation.chooseBackground(),
                  onRemoveBackground: () => void foundation.removeBackground(),
                  onBackgroundUnavailable: handleBackgroundUnavailable,
                  menuBar: foundation.menuBarPreference,
                  menuBarBusy: foundation.menuBarBusy,
                  onMenuBarChange: (enabled) => void foundation.changeMenuBarVisibility(enabled),
                }}
                permission={{
                  cwd: workspace,
                  sessionId: session?.id,
                  onPolicyChanged: foundation.acceptPermissionState,
                }}
                archives={{
                  actionsDisabled: sidebarMutating || conversationListRefreshError,
                  workspaces,
                  onRestore: restoreArchivedConversation,
                  onDelete: permanentlyDeleteArchivedConversation,
                  onDeleteGroup: deleteArchivedGroup,
                }}
                about={{
                  snapshot: updateSnapshot,
                  runtime: settingsData?.runtimeVersions,
                  updatesOpen: updateDialogOpen,
                  onOpenUpdates: openUpdateDialog,
                }}
              />
            </Suspense>
          </div>
        )}
      </SpatialStudioShell>
      </ModelPickerContext.Provider>

      {settingsWorkspace.state.editor && (
        <SettingsDraftContext.Provider value={settingsDraftGuard}>
          <Suspense fallback={null}>
            <SettingsEditorDialog
            editor={settingsWorkspace.state.editor}
            editorError={settingsWorkspace.state.editorError}
            editorLoading={settingsWorkspace.state.editorLoading}
            editorSaving={settingsWorkspace.state.editorSaving}
            editorCommitted={settingsWorkspace.state.editorCommitted}
            editorUnavailable={settingsWorkspace.state.editorUnavailable}
            editorRequestId={settingsWorkspace.state.editorRequestId}
            settingsData={settingsData}
            mediaCandidates={[
              ...(settingsWorkspace.state.providerDiscovery[settingsWorkspace.state.providerDraft.providerId]?.models ?? []),
              ...(settingsData?.customModels ?? [])
                .filter(model => model.providerId === settingsWorkspace.state.providerDraft.providerId)
                .map(model => ({ id: model.modelId, name: model.name })),
            ]}
            providerDraft={settingsWorkspace.state.providerDraft}
            setProviderDraft={settingsWorkspace.state.setProviderDraft}
            apiTypeOptions={apiTypeOptions}
            customModel={settingsWorkspace.state.customModel}
            setCustomModel={settingsWorkspace.state.setCustomModel}
            tokenUnits={settingsWorkspace.state.tokenUnits}
            changeTokenUnit={settingsWorkspace.controller.changeTokenUnit}
            toggleModelReasoning={settingsWorkspace.controller.toggleModelReasoning}
            toggleModelThinkingLevel={settingsWorkspace.controller.toggleModelThinkingLevel}
            mcpDraft={settingsWorkspace.state.mcpDraft}
            setMcpDraft={settingsWorkspace.state.setMcpDraft}
            mcpTesting={settingsWorkspace.state.mcpTesting}
            mcpTestResult={settingsWorkspace.state.mcpTestResult}
            testCurrentMcp={settingsWorkspace.controller.testCurrentMcp}
            mcpOAuth={(() => {
              const editingMcp = settingsWorkspace.state.editor?.kind === 'mcp' && settingsWorkspace.state.editor.editId
                ? settingsData?.mcp.find(server => server.name === settingsWorkspace.state.editor?.editId)
                : undefined;
              return editingMcp ? {
                serverName: editingMcp.name,
                connected: editingMcp.oauthConnected,
                workspace,
                onCommitted: (_result: unknown, _cwd: string, summary: string) => {
                  settingsWorkspace.controller.reportMcpOAuthCommitted(summary);
                },
                onRecovered: (snapshot: NonNullable<typeof settingsData>) => {
                  settingsWorkspace.controller.acceptMcpResources(snapshot);
                },
                onRefresh: async () => {
                  const applied = await settingsWorkspace.controller.refreshMcpEditorOAuth(
                    workspace,
                    settingsWorkspace.state.editorRequestId,
                  );
                  if (!applied) throw new Error('页面状态已变化，请重试刷新。');
                },
              } : null;
            })()}
            resourceScope={settingsWorkspace.state.resourceScope}
            setResourceScope={settingsWorkspace.state.setResourceScope}
            skillWorkspace={settingsWorkspace.state.skillWorkspace}
            setSkillWorkspace={settingsWorkspace.state.setSkillWorkspace}
            workspaces={workspaces}
            skillWorkspaceOptions={settingsWorkspace.state.skillWorkspaceOptions}
            onClose={(dismiss?: ModalDismiss) => void settingsWorkspace.controller.closeEditor(dismiss)}
            onRetryLoad={() => {
              const currentEditor = settingsWorkspace.state.editor;
              if (currentEditor?.editId) {
                void settingsWorkspace.controller.openEditor(currentEditor.kind, currentEditor.editId, currentEditor.providerId, true);
              }
            }}
            onSubmit={settingsWorkspace.submitEditor}
          />
          </Suspense>
        </SettingsDraftContext.Provider>
      )}

      {logViewerOpen !== undefined && (
        <Suspense fallback={null}>
          <LogViewerModal
            open={logViewerOpen}
            onClose={() => {
              setLogViewerOpen(false);
            }}
          />
        </Suspense>
      )}

      <StudioStatusBar
        gitControls={showStatusBarGit && gitStatus ? (
          <StatusBarGitChip
            cwd={activeSpatialCwd}
            status={gitStatus}
            repositories={repositories}
            onRefresh={refreshGitStatus}
            onOpenWorktree={openRegisteredWorktree}
            onOpenGitSettings={() => openSettingsPage('git')}
          />
        ) : undefined}
        sessionMessages={statusBarMetricsOpen && !activeThreadMetricsId ? messages : undefined}
        turnActive={statusBarMetricsOpen && !activeThreadMetricsId ? turnActive : undefined}
        onOpenRemoteControl={() => {
          setMobileView('devices');
          onSidebarSectionChange('mobile');
        }}
        onOpenRequestEvents={(cid) => openSessionRequestEvents(cid)}
        extensions={chatExtensions}
        items={statusBarItems}
        panel={statusBarPanel}
        workspace={workspace}
        workspaces={extensionWorkspaces}
        onOpenTemporaryChat={options => { void runInWorkbench(() => openTemporaryChat(options)); }}
        onClose={closeStatusPanel}
      />

      {undoArchive && <SettingsToast tone="success" message="会话已归档">
        <button type="button" disabled={sidebarMutating || !!conversationListRefreshError}
          onClick={() => void restoreArchivedConversation(undoArchive)
            .catch(error => showSettingsToast(errorText(error), 'error'))}>撤销归档</button>
      </SettingsToast>}
      <AppDialogs
        confirmation={{
          actionDialog: actionConfirmation.dialog,
          settingsLeaveDialog: settingsLeaveConfirmation.dialog,
          request: confirmRequest,
          setRequest: setConfirmRequest,
          fullPermissionOpen,
          fullPermissionAck,
          setFullPermissionAck,
          setFullPermissionOpen,
          applyPermission,
        }}
        extensions={{
          detail: extensionDetail,
          display: { preferences, onChange: foundation.updatePreference },
          settingsPanel: extensionDetail?.available && extensionDetail.manifest?.contributes?.settings?.length ? <ExtensionSlot
            key={extensionDetail.id}
            slot="settings.panel"
            extensionId={extensionDetail.id}
            cwd={workspace}
            sessionId={session?.cwd === workspace ? session?.id : undefined}
            modelRef={modelSelection.modelRef}
            onOpenSettings={openSettingsPage}
            onOpenPanel={extensionPicker.onOpenPanel}
            onSendPrompt={sendPromptFromExtension}
            onNotify={({ message, tone }) => showSettingsToast(message, tone === 'error' || tone === 'success' ? tone : 'info')}
          /> : undefined,
          setDetail: setExtensionDetail,
          busy: resourceWriteBusy || extensionRefreshBusy || Boolean(extensionRefreshError),
          refreshError: extensionRefreshError,
          refreshing: extensionRefreshBusy || resourceWriteBusy,
          installerOpen: extensionInstallerOpen,
          installPreview: extensionInstallPreview,
          setInstallerOpen: setExtensionInstallerOpen,
          setInstallPreview: setExtensionInstallPreview,
          workspace,
          workspaceName: activeWorkspace?.name,
          registryUrl: settingsData?.extensionRegistryUrl || '',
        }}
        updates={{
          open: updateDialogOpen,
          snapshot: updateSnapshot,
          close: closeUpdateDialog,
          check: checkUpdates,
          download: downloadUpdate,
          install: installUpdate,
        }}
        mcp={{
          server: mcpDetail,
          close: closeMcpDetail,
          workspace,
          ownerGeneration: mcpDetailOwnerGeneration,
          ownerGenerationRef: mcpDetailGenerationRef,
          workspaceRef: foundation.workspaceRef,
          recoveryRef: mcpOAuthRecoveryRef,
          requestRef: mcpRefreshRequestRef,
          pendingRef: resourcePendingRef,
          setSummary: setMcpRefreshSummary,
          setError: setMcpRefreshError,
        }}
        skills={{
          detail: skillDetail,
          busy: resourceWriteBusy || resourcePendingRef.current.skills,
          error: skillRefreshError ? `${skillRefreshSummary}，刷新尚未完成。${skillRefreshError}` : null,
          refreshing: skillRefreshBusy,
          onRefresh: skillRefreshError ? () => void refreshSavedSkillConfiguration() : undefined,
          onClose: closeSkillDetail,
          onTrust: (skill, trusted) => void toggleSkillTrust(skill, trusted),
        }}
        shortcuts={{ open: shortcutsOpen, close: () => setShortcutsOpen(false) }}
        controller={settingsWorkspace.controller}
      />

      <QuitConfirmDialog />

      {projectLauncherOpen && (
        <Suspense fallback={null}>
          <ProjectLauncherModal
            workspaces={workspaces}
            activeWorkspace={workspace}
            onClose={() => setProjectLauncherOpen(false)}
            onChooseLocalFolder={pickLocalWorkspace}
            onSelectLocalWorkspace={selectLocalWorkspace}
            onOpenRemoteWorkspace={(ws) => setQuickRemoteWorkspace(ws)}
            onOpenRemoteTerminal={openRemoteHostTerminal}
            onManageRemoteHosts={() => {
              setHostsView('list');
              onSidebarSectionChange('hosts');
            }}
          />
        </Suspense>
      )}

      {quickRemoteWorkspace && (
        <Suspense fallback={null}>
          <RemoteWorkspaceBrowserDrawer
            workspace={quickRemoteWorkspace}
            onClose={() => setQuickRemoteWorkspace(null)}
          />
        </Suspense>
      )}

      <RemotePairingConfirmModal />

    </div>
    </DictationProvider>
    </ExtensionAppearanceContext.Provider>
    </MarkdownActions.Provider>
    </GitRepositoryContext.Provider>
    </PanelProvider>
  );
}

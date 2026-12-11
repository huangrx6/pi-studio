import { seedTemporaryChat } from './features/temporary-chat/temporary-chat-store';
import { RightEditorGroup, SessionDocument, SessionContentTabs } from './shell/session/SessionContent';
import { useSessionNavigation } from './shell/hooks/useSessionNavigation';
import { SessionInspectorPanel } from './shell/session/SessionInspectorPanel';
import { SessionInspectionCard } from './shell/session/SessionInspectionCard';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { ExtensionSlot } from './features/extensions/ExtensionSlot';
import type { ExtensionSummaryContext } from './features/extensions/ExtensionSummaries';
import { StudioStatusBar } from './shell/layout/StudioStatusBar';
import { useSettingsToast } from './shared/settings/SettingsToast';
import { SurfaceActiveContext } from './shared/lib/surface-visibility';
import { SettingsDraftContext } from './shared/settings/SettingsDraftGuard';
import { ExtensionAppearanceContext } from './features/extensions/ExtensionStatusIcon';
import { ConversationActionPalette } from './features/conversation/actions/ConversationActionPalette';
import type { TurnRequestsTarget } from './features/conversation/diff-and-trace/TurnRequestsDrawer';
import type { QueuedPreview } from './features/conversation/composer/QueuedMessages';
import type { RemoteHost, RemoteWorkspace } from './types/remote-hosts';
import { RemotePairingConfirmModal } from './features/mobile/RemotePairingConfirmModal';
import { DictationProvider } from './features/speech/DictationProvider';
import { smartJoinInsertion } from './features/speech/target-router';
import type { TeamRoute } from './features/team/TeamCanvas';
import { AppSidebar, type HostsView, type MobileView, type PlansView, type SidebarSection } from './shell/sidebar/AppSidebar';
import { apiTypeOptions, settingsPages, type PluginWorkspaceSection, type SettingsTab } from './shell/layout/app-shell-config';
import { AppDialogs } from './shell/layout/AppDialogs';
import { QuitConfirmDialog } from './shell/layout/QuitConfirmDialog';
import type { ModalDismiss } from './shared/ui/useModalDialog';
import { BackgroundLayer, BackgroundMediaNode } from './shell/layout/BackgroundLayer';
import { ConversationProgress } from './shell/session/ConversationProgress';
import { useGitWorkspaceStatus } from './shell/hooks/useGitWorkspaceStatus';
import { GitRepositoryContext, useWorkspaceRepositories } from './features/git/useWorkspaceRepositories';
import { GitStatusPicker } from './features/git/GitStatusPicker';
import { ConversationWorkspace } from './shell/session/ConversationWorkspace';
import { SettingsNavigation } from './shell/settings/SettingsNavigation';
import { ShellLayout, WorkspacePanelToggle } from './shell/layout/ShellLayout';
import { SidebarResizeHandle, useSidebarWidth } from './shell/sidebar/SidebarResizeHandle';
import { useAppFoundation } from './shell/hooks/useAppFoundation';
import { useWindowChrome } from './shell/hooks/useWindowChrome';
import { trackDismissFocus } from './shared/lib/keyboard-navigation';
import { useLaunchScreen } from './shell/hooks/useLaunchScreen';
import { useConversationController } from './shell/hooks/useConversationController';
import { longTaskPresentation } from './features/conversation/tasks/long-task-presentation';
import { MarkdownActions } from './shared/markdown/markdown-actions';
import { preloadFilePreview } from './shared/files/DeferredFilePreview';
import { errorText } from './shared/lib/error-text';
import { LoadingState } from './shared/ui/LoadingState';

let workbenchPanePromise: Promise<typeof import('./shell/right-panel/WorkbenchPane')> | null = null;

function preloadWorkbenchPane() {
  workbenchPanePromise ??= import('./shell/right-panel/WorkbenchPane').catch((error) => {
    workbenchPanePromise = null;
    throw error;
  });
  return workbenchPanePromise;
}

const WorkbenchPane = lazy(async () => {
  const module = await preloadWorkbenchPane();
  return { default: module.WorkbenchPane };
});
const PluginHubCanvas = lazy(() => import('./features/plugins/PluginHubCanvas').then(module => ({ default: module.PluginHubCanvas })));
const TemporaryChatCanvas = lazy(() => import('./features/temporary-chat/TemporaryChatCanvas').then(module => ({ default: module.TemporaryChatCanvas })));
const PlansCanvas = lazy(() => import('./features/plans/PlansCanvas').then(module => ({ default: module.PlansCanvas })));
const RemoteHostsCanvas = lazy(() => import('./features/remote-hosts/RemoteHostsCanvas').then(module => ({ default: module.RemoteHostsCanvas })));
const MobileCanvas = lazy(() => import('./features/mobile/MobileCanvas').then(module => ({ default: module.MobileCanvas })));
const TeamCanvas = lazy(() => import('./features/team/TeamCanvas').then(module => ({ default: module.TeamCanvas })));
const SettingsOverlay = lazy(() => import('./shell/settings/SettingsOverlay').then(module => ({ default: module.SettingsOverlay })));
const SettingsEditorDialog = lazy(() => import('./shell/settings/SettingsEditorDialog').then(module => ({ default: module.SettingsEditorDialog })));
const LogViewerModal = lazy(() => import('./features/logs/LogViewerModal').then(module => ({ default: module.LogViewerModal })));
const TurnRequestsDrawer = lazy(() => import('./features/conversation/diff-and-trace/TurnRequestsDrawer').then(module => ({ default: module.TurnRequestsDrawer })));
const ComparisonFileDialog = lazy(() => import('./shell/right-panel/WorkspaceFiles').then(module => ({ default: module.ComparisonFileDialog })));
const ProjectLauncherModal = lazy(() => import('./shell/sidebar/ProjectLauncherModal').then(module => ({ default: module.ProjectLauncherModal })));
const RemoteWorkspaceBrowserDrawer = lazy(() => import('./features/remote-hosts/RemoteWorkspaceBrowserDrawer').then(module => ({ default: module.RemoteWorkspaceBrowserDrawer })));

function preloadDeferredSettingsTab(id: string) {
  void import('./shell/settings/SettingsOverlay')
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
      void preloadWorkbenchPane().catch(() => {});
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
  const [sidebarWidth, setSidebarWidth] = useSidebarWidth();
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
    allExpanded,
    toggleAllExpanded,
    workspaceSearchOpen,
    workspaceSearchTrigger,
    setWorkspaceSearchOpen,
    closeSidebarSearch,
    workspaceQuery,
    sidebarSessionFilter,
    changeWorkspaceQuery,
    changeSidebarFilter,
    conversationListRefreshError,
    stateLoading,
    sidebarMutating,
    visibleProjects,
    expanded,
    sidebarFiltering,
    searchCollapsed,
    sidebarCollapsed,
    setSidebarCollapsed,
    activeWorkspace,
    queuedPrompts,
    queueAdmissionPendingBySession,
    openTemporaryChat,
    filesOpen,
    teamRoute, setTeamRoute,
    workbench,
    openPanel,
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
    outlineItems,
    outlineActive,
    setError,
    error,
    turnActive,
    compaction,
    retryInfo,
    conversationSubscriptionError,
    sessionLoading,
    messages,
    busy,
    stopping,
    preparing,
    composerFeedback,
    setComposerFeedback,
    visiblePermission,
    changePermission,
    retryPermissionMode,
    modelPickerRequest,
    setModelPickerRequest,
    sessionLoadRef,
    longTaskBusy,
    prompt,
    setPrompt,
    composerAttachments,
    composerImages,
    composerImageIndexes,
    composerDraftKeyRef,
    composerEditorRef,
    composerWrapRef,
    composerComposingRef,
    composerMenu,
    composerMenuIndex,
    composerMenuLoading,
    composerMenuError,
    composerCommandOptions,
    composerMentionOptions,
    composerCommands,
    retryComposerSuggestions,
    queuedEditContext,
  } = foundation;
  const { setOuterReady, setInnerSettled } = useLaunchScreen(
    foundation.initialStateSettled && foundation.composerPersistenceReady
      && (visiblePermission?.status === 'ready' || visiblePermission?.status === 'error'),
    preferences.backgroundMedia?.url,
    preferences.backgroundInsideVisibility > 0,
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
    loadModelCatalog,
    selectModel,
    selectThinking,
    activeContextPolicy,
    contextUsageInfo,
    compactContext,
    scrollRef,
    topSentinelRef,
    bottomSentinelRef,
    chatContentRef,
    turnWindowFrom,
    visibleTurns,
    todoDetails,
    toolResultMap,
    transcriptTurns,
    lastAssistantTurnIndex,
    nextUserTimestamps,
    requestPlacement,
    pendingAssistantVisible,
    pendingTurnError,
    outlineSamples,
    markUserScrollIntent,
    pauseTranscriptFollow,
    resumeTranscriptFollow,
    handleTranscriptScroll,
    jumpToOutline,
    jumpToMessage,
    setNearBottomListener,
    resetToLatest,
    transcriptTruncated,
    notifyExtension,
    focusConversation,
    inspection, inspectorToggleRef, cardSummary, openProgress, inspectSession,
    appHubOpen,
    openAppHub,
    section,
    selectSection,
    statusPanelId,
    closeStatusPanel,
    conversationExtensions,
    openExtensionPanel,
    liveDiff,
    handleOpenFile,
    handleOpenAttachment,
    handleOpenChanges,
    undoTurnDiff,
    subagentWorkspace,
    handleEditMessage,
    addComposerFiles,
    attachPastedText,
    removeComposerAttachment,
    pickComposerAttachments,
    send,
    sendQueuedNow,
    sendAllQueued,
    changeLongTaskStatus,
    stopGeneration,
    continueGeneration,
    continuing,
    editQueued,
    deleteQueued,
    reorderQueued,
    startSession,
    selectDraftWorkspace,
    updateComposerMenu,
    sendPromptFromExtension,
    selectComposerOption,
    retryConversationSubscription,
    refreshConversationList,
    restoreArchivedConversation,
    permanentlyDeleteArchivedConversation,
    deleteArchivedGroup,
    actionPaletteOpen,
    setActionPaletteOpen,
    availableConversationActions,
    actionResourcesLoading,
    actionResourcesError,
    executeConversationAction,
    sidebarActions,
    isNewConversation,
  } = conversation;

  const [projectLauncherOpen, setProjectLauncherOpen] = useState(false);
  const [quickRemoteWorkspace, setQuickRemoteWorkspace] = useState<RemoteWorkspace | null>(null);

  /** 选择本机工作区文件夹；新对话里只切换草稿工作区，已有对话则直接开始新会话。 */
  const pickLocalWorkspace = useCallback(() => {
    void window.piApi.chooseWorkspace().then((selected) => {
      if (selected) {
        if (isNewConversation) selectDraftWorkspace(selected);
        else void startSession(selected);
        void loadState().catch(() => { /* 列表刷新失败时保留已有列表 */ });
      }
    }).catch(error => setError(errorText(error)));
  }, [isNewConversation, loadState, selectDraftWorkspace, setError, startSession]);

  /** 打开统一的「添加项目」中间面板（支持选择本机文件夹或远程主机目录）。 */
  const chooseFile = useCallback(() => {
    setProjectLauncherOpen(true);
  }, []);

  const selectLocalWorkspace = useCallback((cwd: string) => {
    if (isNewConversation) selectDraftWorkspace(cwd);
    else void startSession(cwd);
  }, [isNewConversation, selectDraftWorkspace, startSession]);

  const openRemoteHostTerminal = useCallback((host: RemoteHost) => {
    void window.piApi.openToolWindow({
      kind: 'terminal',
      remoteHostId: host.id,
      title: host.name,
    }).catch(error => showSettingsToast(errorText(error), 'error'));
  }, [showSettingsToast]);

  const queuedPreviews: QueuedPreview[] = useMemo(() => queuedPrompts.map((item) => ({
    id: item.id,
    text: item.text.trim() || (item.attachments.some((attachment) => attachment.kind === 'image') ? '图片消息' : '附件消息'),
    images: item.attachments.filter((attachment) => attachment.kind === 'image').length,
    files: item.attachments.filter((attachment) => attachment.kind === 'file').length,
    error: item.autoRetryError,
    admissionPending: Boolean(
      session?.id
      && queueAdmissionPendingBySession[session.id] === item.submission.requestId,
    ),
  })), [queuedPrompts, queueAdmissionPendingBySession, session?.id]);
  const queueAdmissionPending = Boolean(
    session?.id && queueAdmissionPendingBySession[session.id],
  );
  const panelWorkspace = workbench.cwd;
  // 全局页面（应用与插件等）的 owner/cwd 是 ''；插件与工具窗口的 IPC 仍需要一个真实工作区，
  // 否则安装插件会以空工作区刷新运行时，把项目技能与项目路径覆盖成空。
  const ipcWorkspace = panelWorkspace || workspace;
  const repositories = useWorkspaceRepositories(panelWorkspace);
  const { status: gitStatus } = useGitWorkspaceStatus(panelWorkspace, repositories.selected?.id);
  const checkout = gitStatus?.worktrees.find(tree => tree.path === panelWorkspace);
  const checkedOutBranch = checkout?.branch || checkout?.head?.slice(0, 8);
  const listedBranch = workspaces.find(row => row.cwd === panelWorkspace)?.worktree?.branch;
  useEffect(() => {
    if (checkedOutBranch && checkedOutBranch !== listedBranch) void loadState().catch(cause => setError(errorText(cause)));
  }, [panelWorkspace, checkedOutBranch, listedBranch, loadState, setError]);
  const openGit = workbench.openGitTab;
  const progressContent = (
    <ConversationProgress
      key={session?.id}
      sessionId={session?.id}
      goal={session?.longTask}
      running={turnActive}
      goalBusy={longTaskBusy}
      onGoalAction={changeLongTaskStatus}
      onEditGoal={() => {
        focusConversation();
        sendPromptFromExtension('/goal ', false);
      }}
      tasks={todoDetails}
      onOpenTasks={() => openProgress('tasks')}
      agents={subagentWorkspace.subagentChildren}
      onAgents={subagentWorkspace.openAgentOverview}
      onAgent={subagentWorkspace.openAgentTranscript}
    />
  );
  const [turnRequestsTarget, setTurnRequestsTarget] = useState<TurnRequestsTarget | null>(null);
  const latestRequestTrace = useMemo(() => {
    const all = [
      ...requestPlacement.byAssistantTurn.values(),
      ...requestPlacement.unansweredByUserTurn.values(),
      requestPlacement.pending,
    ].flat();
    return all.sort((a, b) => b.createdAt - a.createdAt)[0];
  }, [requestPlacement]);
  const openSessionRequestEvents = useCallback((conversationId?: string) => {
    settingsWorkspace.state.openRequestEvents(conversationId ? { conversationId } : undefined);
  }, [settingsWorkspace.state]);
  const handleOpenTurnRequests = useCallback((info: {
    taskIds: string[];
    fromAt?: number;
    toAt?: number;
    fallbackTraces?: import('./types/chat-types').RequestTrace[];
  }) => {
    if (!session?.id) return;
    setTurnRequestsTarget({
      conversationId: session.id,
      taskIds: info.taskIds,
      fromAt: info.fromAt,
      toAt: info.toAt,
      fallbackTraces: info.fallbackTraces,
      initialTab: 'overview',
      title: '本轮请求详情',
    });
  }, [session?.id]);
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

  const [plansView, setPlansView] = useState<PlansView>('schedule');
  const [hostsView, setHostsView] = useState<HostsView>('list');
  const navigateTeam = useCallback((route: TeamRoute) => {
    if (route.view === 'workspace' && route.cwd) foundation.expandWorkspace(route.cwd);
    selectSection('team');
    setTeamRoute(route);
  }, [selectSection, setTeamRoute, foundation.expandWorkspace]);
  const [mobileView, setMobileView] = useState<MobileView>('pairing');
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
  const onSidebarStartSession = useCallback(() => { void startSession(); }, [startSession]);
  const runInWorkbench = useCallback(async (action: () => void | Promise<unknown>) => {
    if (settingsOpen && !await closeSettings({ restoreFocus: false })) return;
    await action();
  }, [settingsOpen, closeSettings]);
  const onSidebarSectionChange = useCallback((next: SidebarSection) => {
    void runInWorkbench(() => {
      if (next === 'team' && teamRoute.view === 'inbox') {
        const targetCwd = workspace || workspaces[0]?.cwd;
        if (targetCwd) {
          setTeamRoute({ view: 'workspace', cwd: targetCwd });
        }
      }
      selectSection(next);
    });
  }, [runInWorkbench, selectSection, teamRoute.view, workspace, workspaces, setTeamRoute]);
  const onSidebarOpenSettings = useCallback((page?: Parameters<typeof openSettings>[0]) => { void openSettings(page); }, [openSettings]);
  const onSidebarOpenSearch = useCallback(() => setWorkspaceSearchOpen(true), [setWorkspaceSearchOpen]);
  const onSidebarRefreshList = useCallback(() => { void refreshConversationList(); }, [refreshConversationList]);
  const onSidebarCollapse = useCallback(() => setSidebarCollapsed(true), [setSidebarCollapsed]);
  const [catalogVisit, setCatalogVisit] = useState(0);
  const [logViewerOpen, setLogViewerOpen] = useState<boolean>();
  const [unreadErrorCount, setUnreadErrorCount] = useState(0);
  useEffect(() => {
    let active = true;
    void window.piApi.logsStatus?.().then(status => {
      if (active) setUnreadErrorCount(status.unreadErrorCount || 0);
    }).catch(() => {});
    const off = window.piApi.onLogsEvent?.(event => {
      if (active && event.status) setUnreadErrorCount(event.status.unreadErrorCount || 0);
    });
    return () => { active = false; off?.(); };
  }, []);
  const handleSelectPluginSection = useCallback((nextSection: PluginWorkspaceSection) => {
    if (nextSection === 'plugins') setCatalogVisit(visit => visit + 1);
    void settingsWorkspace.controller.selectPluginSection(nextSection);
  }, [settingsWorkspace.controller]);
  const sidebarLaunchableApps = conversationExtensions.toolPanels;
  const openLaunchableApp = useCallback((panelId: string) => {
    void openExtensionPanel(panelId);
  }, [openExtensionPanel]);
  const sidebarFilterKey = useMemo(
    () => `${workspaceQuery}\u0000${sidebarSessionFilter}`,
    [workspaceQuery, sidebarSessionFilter],
  );
  const settingsNavigation = settingsOpen && <SettingsNavigation
    pages={settingsPages}
    activeId={settingsTab}
    searchShortcut={preferences.shortcuts.palette} onPreload={preloadDeferredSettingsTab}
    onSelect={id => { void settingsWorkspace.controller.selectSettingsTab(id as SettingsTab); }}
    collapsed={sidebarCollapsed} onCollapsedChange={setSidebarCollapsed}
  />;
  const sidebarNode = useMemo(() => (
    <AppSidebar
      onStartSession={onSidebarStartSession}
      section={section}
      onSectionChange={onSidebarSectionChange}
      plansView={plansView}
      onPlansViewChange={setPlansView}
      hostsView={hostsView}
      onHostsViewChange={setHostsView}
      teamRoute={teamRoute}
      onTeamNavigate={navigateTeam}
      mobileView={mobileView}
      onMobileViewChange={setMobileView}
      onOpenTemporaryChat={openTemporaryChat}
      activeTemporaryId={temporaryId}
      temporaryHistory={temporaryHistory}
      archivedTemporaryHistory={archivedTemporaryHistory}
      temporaryHistoryLoading={temporaryHistoryLoading}
      temporaryHistoryError={temporaryHistoryError}
      onRetryTemporaryHistory={refreshTemporaryHistory}
      onOpenTemporaryHistory={openTemporaryHistory}
      onRenameTemporaryHistory={renameTemporaryHistory}
      onArchiveTemporaryHistory={archiveTemporaryHistory}
      onDeleteTemporaryHistory={deleteTemporaryHistory}
      onOpenSettings={onSidebarOpenSettings}
      unreadErrorCount={unreadErrorCount}
      onOpenLogs={() => setLogViewerOpen(true)}
      launchableApps={sidebarLaunchableApps}
      pluginSection={settingsWorkspace.state.pluginSection}
      onSelectPluginSection={handleSelectPluginSection}
      onOpenApp={openLaunchableApp}
      workspace={workspace}
      sessionId={section === 'conversations' ? session?.id : undefined}
      isNewConversation={!session && !settingsOpen && section === 'conversations'}
      workspaces={workspaces}
      allExpanded={allExpanded}
      onToggleAllExpanded={toggleAllExpanded}
      workspaceSearchOpen={workspaceSearchOpen}
      workspaceSearchTrigger={workspaceSearchTrigger}
      onOpenWorkspaceSearch={onSidebarOpenSearch}
      onCloseWorkspaceSearch={closeSidebarSearch}
      onChooseFile={chooseFile}
      workspaceQuery={workspaceQuery}
      sidebarSessionFilter={sidebarSessionFilter}
      onWorkspaceQueryChange={changeWorkspaceQuery}
      onSidebarFilterChange={changeSidebarFilter}
      conversationListRefreshError={conversationListRefreshError}
      stateLoading={stateLoading}
      settingsOpen={settingsOpen}
      settingsNavigation={settingsNavigation}
      onRefreshConversationList={onSidebarRefreshList}
      sidebarMutating={sidebarMutating}
      visibleProjects={visibleProjects}
      expanded={expanded}
      sidebarFiltering={sidebarFiltering}
      searchCollapsed={searchCollapsed}
      filterKey={sidebarFilterKey}
      sidebarCollapsed={sidebarCollapsed}
      sidebarActions={sidebarActions}
      onCollapse={onSidebarCollapse}
    />
  ), [
    allExpanded,
    changeSidebarFilter,
    changeWorkspaceQuery,
    chooseFile,
    closeSidebarSearch,
    conversationListRefreshError,
    expanded,
    handleSelectPluginSection,
    onSidebarCollapse,
    onSidebarOpenSearch,
    onSidebarOpenSettings,
    onSidebarRefreshList,
    onSidebarStartSession,
    openTemporaryHistory,
    mobileView,
    plansView,
    hostsView,
    refreshTemporaryHistory,
    section,
    onSidebarSectionChange,
    openTemporaryChat,
    navigateTeam, teamRoute,
    temporaryHistory,
    archivedTemporaryHistory,
    temporaryHistoryError,
    temporaryHistoryLoading,
    temporaryId,
    renameTemporaryHistory,
    archiveTemporaryHistory,
    deleteTemporaryHistory,
    searchCollapsed,
    session?.id,
    settingsOpen,
    settingsNavigation,
    settingsWorkspace.state.pluginSection,
    sidebarActions,
    sidebarCollapsed,
    sidebarFilterKey,
    sidebarFiltering,
    sidebarLaunchableApps, openLaunchableApp,
    sidebarMutating,
    sidebarSessionFilter,
    stateLoading,
    toggleAllExpanded,
    visibleProjects,
    workspaceQuery,
    workspaceSearchOpen,
    workspaceSearchTrigger,
    workspace,
    workspaces,
  ]);

  const sidebarResizeHandle = <SidebarResizeHandle collapsed={sidebarCollapsed} onResize={setSidebarWidth} />;


  const openGitFile = useCallback((root: string, path: string) => {
    void openFile(path, undefined, 'workspace', { cwd: root });
  }, [openFile]);
  const openSettingsPage = useCallback((page?: Parameters<typeof openSettings>[0]) => {
    void openSettings(page);
  }, [openSettings]);
  const openModelsSettings = useCallback(() => {
    void openSettings('models');
  }, [openSettings]);
  const resetTranscriptToLatest = useCallback(() => resetToLatest(), [resetToLatest]);
  const longTaskCanResume = Boolean(longTaskPresentation(session?.longTask, turnActive)?.canResume);
  const workspaceShell = useMemo(() => ({
    isNewConversation,
    sessionLoading,
    messageCount: messages.length,
    sidebarCollapsed,
    setSidebarCollapsed,
    session,
    preferences,
    turnActive,
    busy,
    stopping,
    continuing,
    longTaskCanResume,
    error,
    setError,
    compaction,
    retryInfo,
    liveDiff,
    conversationSubscriptionError,
    retryConversationSubscription,
    settingsOpen,
    visible: section === 'conversations' && !settingsOpen && !workbench.activeTab,
  }), [
    busy,
    compaction,
    continuing,
    conversationSubscriptionError,
    error,
    isNewConversation,
    liveDiff,
    longTaskCanResume,
    messages.length,
    workbench.activeTab,
    preferences,
    retryConversationSubscription,
    retryInfo,
    section,
    session,
    sessionLoading,
    setError,
    setSidebarCollapsed,
    settingsOpen,
    sidebarCollapsed,
    stopping,
    turnActive,
  ]);

  const headerUpdate = useMemo(() => (
    updateSnapshot.state === 'available'
    || updateSnapshot.state === 'downloading'
    || updateSnapshot.state === 'downloaded'
      ? {
        state: updateSnapshot.state,
        latestVersion: updateSnapshot.latestVersion,
        progress: updateProgress,
        onOpen: openUpdateDialog,
      }
      : null
  ), [openUpdateDialog, updateProgress, updateSnapshot.latestVersion, updateSnapshot.state]);

  const quotaProviders = useMemo(
    () => (settingsData?.providers ?? [])
      .filter((provider) => provider.enabled && provider.quotaEnabled)
      .map((provider) => ({ id: provider.id, name: provider.name })),
    [settingsData?.providers],
  );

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
  const chatExtensions = useMemo(() => section === 'temporary'
    ? { ...extensionPicker, sessionId: undefined, modelRef: temporaryModel?.modelRef }
    : extensionPicker, [section, temporaryModel?.modelRef, extensionPicker]);
  const temporaryChat = section === 'temporary' ? allTemporaryHistory.find(row => row.id === temporaryId) : undefined;
  const sessionTitle = section === 'temporary' ? temporaryChat?.title || '临时对话'
    : section === 'team' && teamRoute.view === 'workspace'
      ? workspaces.find(item => item.cwd === teamRoute.cwd)?.rooms?.find(room => room.id === teamRoute.roomId)?.name || '团队群聊'
      : session?.title || '对话';
  const chatTabTitle = workbench.shared || (section === 'temporary' && !temporaryChat) ? undefined : sessionTitle;
  const contentTabs = workbench.owner && (chatTabTitle || workbench.layout.tabs.length > 0) ? <SessionContentTabs
    controller={workbench} chatTabTitle={chatTabTitle}
    sessions={workspaces.find(row => row.cwd === workbench.cwd)?.sessions}
    onOpenConversation={id => { void conversation.openSession({ id }); }}
    onInspectConversation={inspectSession}
    onClose={(ids, keepId) => {
      const next = workbench.closeTabs(ids, 'left', keepId);
      if (!next || !workbench.shared || session?.id === next.lastConversationId) return;
      if (next.lastConversationId) void conversation.openSession({ id: next.lastConversationId }, true, false);
      else void startSession(workbench.cwd, { focusTab: false });
    }} /> : undefined;
  const panelToggleRef = useRef<HTMLButtonElement>(null);
  const tabNavigation = useRef(conversation);
  tabNavigation.current = conversation;
  const openRegisteredWorktree = useCallback(async (cwd: string) => {
    await loadState();
    await tabNavigation.current.openWorktree(cwd);
  }, [loadState]);
  const openStatusPanel = conversationExtensions.statusPanels.find(item => item.id === statusPanelId);
  const openPanelBelongsToHeader = Boolean(
    openStatusPanel
    && section === 'conversations'
    && conversationExtensions.headerItems.some(
      item => item.extensionId === openStatusPanel.extensionId && item.details === openStatusPanel.contributionId,
    ),
  );
  const headerStatusPanel = openPanelBelongsToHeader ? openStatusPanel : undefined;
  const statusBarPanel = openPanelBelongsToHeader ? undefined : openStatusPanel;
  const statusBarMetricsOpen = statusBarPanel?.extensionId === 'builtin:studio-metrics';

  const conversationGitControls = useMemo(() => (
    panelWorkspace && repositories.selected ? (
      <GitStatusPicker
        cwd={panelWorkspace}
        status={gitStatus}
        onOpenGit={!isNewConversation ? () => { void runInWorkbench(() => openGit()); } : undefined}
        onOpenWorktree={cwd => runInWorkbench(async () => {
          await openRegisteredWorktree(cwd);
        })}
      />
    ) : null
  ), [gitStatus, isNewConversation, openGit, openRegisteredWorktree, panelWorkspace, repositories.selected, runInWorkbench]);

  const extensionWorkspaces = useMemo(
    () => workspaces.map(item => ({ name: item.name, path: item.cwd })),
    [workspaces],
  );
  const headerExtensions = useMemo(() => ({
    context: chatExtensions,
    items: conversationExtensions.headerItems,
    panel: headerStatusPanel,
    workspaces: extensionWorkspaces,
    sessionMessages: headerStatusPanel?.extensionId === 'builtin:studio-metrics' ? messages : undefined,
    turnActive,
    onOpenRequestEvents: (cid?: string) => openSessionRequestEvents(cid),
    onOpenTemporaryChat: (options?: import('./features/extensions/ExtensionViewPanel').OpenTemporaryChatOptions) => {
      void runInWorkbench(() => openTemporaryChat(options));
    },
    onClose: closeStatusPanel,
  }), [
    chatExtensions,
    closeStatusPanel,
    conversationExtensions.headerItems,
    extensionWorkspaces,
    headerStatusPanel,
    messages,
    openSessionRequestEvents,
    openTemporaryChat,
    runInWorkbench,
    turnActive,
  ]);

  const workspaceHeader = useMemo(() => ({
    tabs: contentTabs,
    gitControls: conversationGitControls,
    headerExtensions,
    update: headerUpdate,
  }), [contentTabs, conversationGitControls, headerExtensions, headerUpdate]);
  const openGitChangesRef = useRef<() => void>(() => {});
  openGitChangesRef.current = () => openGit('changes');
  const handleOpenGitChanges = useCallback(() => {
    openGitChangesRef.current();
  }, []);
  const workspaceActions = useMemo(() => ({
    openAttachment: handleOpenAttachment,
    openFile: handleOpenFile,
    openChanges: handleOpenChanges,
    openGit: handleOpenGitChanges,
    undoTurnDiff,
    editMessage: handleEditMessage,
    continueGeneration,
    openTurnRequests: handleOpenTurnRequests,
  }), [
    continueGeneration,
    handleEditMessage,
    handleOpenAttachment,
    handleOpenChanges,
    handleOpenFile,
    handleOpenGitChanges,
    handleOpenTurnRequests,
    undoTurnDiff,
  ]);

  const workspaceTranscript = useMemo(() => ({
    scrollRef,
    topSentinelRef,
    bottomSentinelRef,
    chatContentRef,
    turnWindowFrom,
    visibleTurns,
    todoDetails,
    toolResultMap,
    transcriptTurns,
    lastAssistantTurnIndex,
    jumpToMessage,
    resetToLatest: resetTranscriptToLatest,
    transcriptTruncated,
    nextUserTimestamps,
    requestPlacement,
    pendingAssistantVisible,
    pendingTurnError,
    outlineSamples,
    markUserScrollIntent,
    pauseTranscriptFollow,
    resumeTranscriptFollow,
    handleTranscriptScroll,
    jumpToOutline,
    setNearBottomListener,
  }), [
    bottomSentinelRef,
    chatContentRef,
    handleTranscriptScroll,
    jumpToMessage,
    jumpToOutline,
    lastAssistantTurnIndex,
    markUserScrollIntent,
    nextUserTimestamps,
    outlineSamples,
    pauseTranscriptFollow,
    pendingAssistantVisible,
    pendingTurnError,
    requestPlacement,
    resetTranscriptToLatest,
    resumeTranscriptFollow,
    scrollRef,
    setNearBottomListener,
    todoDetails,
    toolResultMap,
    topSentinelRef,
    transcriptTruncated,
    transcriptTurns,
    turnWindowFrom,
    visibleTurns,
  ]);

  const workspaceOutline = useMemo(() => ({
    items: outlineItems,
    samples: outlineSamples,
    active: outlineActive,
    jump: jumpToOutline,
  }), [
    jumpToOutline,
    outlineActive,
    outlineItems,
    outlineSamples,
  ]);

  const modelPickerContextKey = `${workspace}:${session?.id ?? 'draft'}:${sessionLoadRef.current}`;

  const workspaceComposer = useMemo(() => ({
    isNewConversation,
    workspace,
    workspaces,
    workspacesLoaded: foundation.workspacesLoaded,
    session,
    modelSelection,
    prompt,
    setPrompt,
    composerAttachments,
    composerImages,
    composerImageIndexes,
    composerDraftKeyRef,
    composerEditorRef,
    composerWrapRef,
    composerComposingRef,
    composerMenu,
    composerMenuIndex,
    composerMenuLoading,
    composerMenuError,
    composerCommandOptions,
    composerMentionOptions,
    composerCommands,
    updateComposerMenu,
    setComposerMenu: foundation.setComposerMenu,
    setComposerMenuIndex: foundation.setComposerMenuIndex,
    selectComposerOption,
    retryComposerSuggestions,
    addComposerFiles,
    attachPastedText,
    removeComposerAttachment,
    pickComposerAttachments,
    openFile,
    send,
    stopGeneration,
    continueGeneration,
    continuing,
    canContinue: Boolean(!isNewConversation && session?.canContinue && !longTaskCanResume),
    sendQueuedNow,
    sendAllQueued,
    editQueued,
    deleteQueued,
    reorderQueued,
    queuedPrompts,
    queuedPreviews,
    queuedEditContext,
    queueAdmissionPending,
    sendPromptFromExtension,
    turnActive,
    stopping,
    busy,
    stateLoading,
    sessionLoading,
    preparing,
    compaction,
    composerFeedback,
    setComposerFeedback,
    visiblePermission,
    changePermission,
    retryPermissionMode,
    contextUsageInfo,
    activeContextPolicy,
    latestRequestTrace,
    compactContext,
    settingsOpen,
    loadModelCatalog,
    selectModel,
    selectThinking,
    modelPickerRequest,
    modelPickerContextKey,
    setModelPickerRequest,
    quotaProviders,
    onConfigureModels: openModelsSettings,
    onOpenSettings: openSettingsPage,
    selectDraftWorkspace,
    chooseFile,
    setActionPaletteOpen,
    error,
    setError,
    extensionAboveItems: conversationExtensions.aboveItems,
    extensionBelowItems: conversationExtensions.belowItems,
    extensionSurface: conversationExtensions.surface,
    openExtensionPanel,
    notifyExtension,
  }), [
    activeContextPolicy,
    addComposerFiles,
    attachPastedText,
    busy,
    changePermission,
    chooseFile,
    compaction,
    compactContext,
    composerAttachments,
    composerCommandOptions,
    composerCommands,
    composerComposingRef,
    composerDraftKeyRef,
    composerEditorRef,
    composerFeedback,
    composerMentionOptions,
    composerImageIndexes,
    composerImages,
    composerMenu,
    composerMenuError,
    composerMenuIndex,
    composerMenuLoading,
    composerWrapRef,
    contextUsageInfo,
    conversationExtensions.aboveItems,
    conversationExtensions.belowItems,
    conversationExtensions.surface,
    deleteQueued,
    editQueued,
    error,
    foundation.setComposerMenu,
    foundation.setComposerMenuIndex,
    foundation.workspacesLoaded,
    isNewConversation,
    latestRequestTrace,
    loadModelCatalog,
    longTaskCanResume,
    modelPickerContextKey,
    modelPickerRequest,
    modelSelection,
    quotaProviders,
    notifyExtension,
    openFile,
    openModelsSettings,
    openSettingsPage,
    pickComposerAttachments,
    openExtensionPanel,
    preparing,
    prompt,
    queueAdmissionPending,
    queuedEditContext,
    queuedPreviews,
    queuedPrompts,
    removeComposerAttachment,
    reorderQueued,
    retryComposerSuggestions,
    retryPermissionMode,
    selectComposerOption,
    selectDraftWorkspace,
    selectModel,
    selectThinking,
    send,
    sendAllQueued,
    sendPromptFromExtension,
    sendQueuedNow,
    session,
    sessionLoading,
    setActionPaletteOpen,
    setComposerFeedback,
    setError,
    setModelPickerRequest,
    setPrompt,
    settingsOpen,
    stateLoading,
    stopGeneration,
    stopping,
    continueGeneration,
    continuing,
    turnActive,
    updateComposerMenu,
    visiblePermission,
    workspace,
    workspaces,
  ]);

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
      title: workbench.owner ? sessionTitle : 'Pi Studio', workspaces: extensionWorkspaces}).catch(cause => setError(errorText(cause)));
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
        } else if (target.startsWith('room:')) {
          const roomId = target.slice('room:'.length);
          const cwd = action.cwd || workspaces.find(item => item.rooms?.some(r => r.id === roomId))?.cwd;
          if (roomId) navigateTeam({ view: 'workspace', cwd, roomId });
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
  const navigationReady = useSessionNavigation(foundation, conversation);
  const previousTree = useRef<{ cwd: string; owner: string }>();
  useEffect(() => {
    if (!navigationReady || !workbench.ready || !workbench.shared) return;
    const last = previousTree.current;
    previousTree.current = { cwd: workbench.cwd, owner: workbench.layoutOwner };
    if (last?.cwd !== workbench.cwd || last.owner === workbench.layoutOwner) return;
    void tabNavigation.current.openWorktree(workbench.cwd);
  }, [navigationReady, workbench.ready, workbench.shared, workbench.cwd, workbench.layoutOwner]);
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
  return (
    <GitRepositoryContext.Provider value={repositories}>
    <MarkdownActions.Provider value={markdownActionsValue}>
    <ExtensionAppearanceContext.Provider value={preferences.extensionAppearances}>
    <DictationProvider
      workspace={workspace}
      shortcuts={preferences.shortcuts}
      onOpenSpeechSettings={() => openSettingsPage('speech')}
      onInsertToConversation={handleInsertDictationToConversation}
    >
    {/* 四周留白使用独立的背景透明度、柔化和遮罩设置。 */}
    {preferences.backgroundMedia && <BackgroundLayer
      media={preferences.backgroundMedia}
      opacity={preferences.backgroundOpacity}
      blur={preferences.backgroundBlur}
      scrim={preferences.backgroundSurfaceOpacity}
      still={preferences.backgroundInsideVisibility > 0 && preferences.backgroundMedia.kind === 'video'}
      onReady={setOuterReady}
      onError={() => handleBackgroundUnavailable(preferences.backgroundMedia!.url)}
    />}
    <div
      className={`app ${sidebarCollapsed ? 'is-sidebar-collapsed' : ''} ${preferences.backgroundMedia ? 'has-custom-background' : ''} ${preferences.backgroundMedia && preferences.backgroundInsideVisibility > 0 ? 'is-wallpaper-inside' : ''}`}
      style={{
        '--wallpaper-inside': preferences.backgroundInsideVisibility / 100,
        '--sidebar-preferred-width': sidebarWidth ? `${sidebarWidth}px` : undefined,
      } as CSSProperties}
    >
      {preferences.backgroundMedia && preferences.backgroundInsideVisibility > 0 && <div className="window-wallpaper" aria-hidden="true">
        <BackgroundMediaNode media={preferences.backgroundMedia} className="window-wallpaper-media" onReady={setInnerSettled}
          onError={() => setInnerSettled(preferences.backgroundMedia!.url)} />
      </div>}
      {!settingsOpen && actionPaletteOpen && <ConversationActionPalette
        actions={availableConversationActions}
        loading={actionResourcesLoading}
        resourceError={actionResourcesError}
        onExecute={executeConversationAction}
        onClose={() => setActionPaletteOpen(false)}
      />}
      <ShellLayout
        active={!settingsOpen}
        isNewConversation={isNewConversation && section === 'conversations'}
        resizeHandle={sidebarResizeHandle}
        sidebar={sidebarNode}
      >
      {(() => {
        if (section === 'temporary') return <Suspense fallback={null}><TemporaryChatCanvas
          id={temporaryId}
          tabs={contentTabs} layout={workbench}
          stepDisplay={preferences.stepDisplay}
          stepCollapse={preferences.stepCollapse}
          quotaProviders={quotaProviders}
          onManage={openModelsSettings}
          onExpandSidebar={sidebarCollapsed ? () => setSidebarCollapsed(false) : undefined}
        /></Suspense>;
        if (section === 'plans') return <Suspense fallback={null}><PlansCanvas
          view={plansView}
          onViewChange={setPlansView}
          workspaces={workspaces}
          currentWorkspace={workspace}
          onReloadProjects={loadState}
          onOpenSession={id => { void conversation.openSession({ id }); }}
          onExpandSidebar={sidebarCollapsed ? () => setSidebarCollapsed(false) : undefined}
        /></Suspense>;
        if (section === 'hosts') return <Suspense fallback={null}><RemoteHostsCanvas
          view={hostsView}
          onExpandSidebar={sidebarCollapsed ? () => setSidebarCollapsed(false) : undefined}
        /></Suspense>;
        if (section === 'team') return <Suspense fallback={null}><TeamCanvas
          tabs={contentTabs}
          documentTabs={workbench.layout.tabs.length > 0 ? contentTabs : undefined}
          onActivateChat={() => workbench.activate('chat')}
          gitControls={panelWorkspace && repositories.selected ? (
            <GitStatusPicker
              cwd={panelWorkspace}
              status={gitStatus}
              onOpenWorktree={cwd => runInWorkbench(async () => {
                await loadState();
                navigateTeam({ view: 'workspace', cwd });
              })}
            />
          ) : undefined}
          route={teamRoute}
          onNavigate={navigateTeam}
          workspaces={workspaces}
          loadingProjects={stateLoading}
          projectsError={conversationListRefreshError}
          onReloadProjects={loadState}
          onOpenSettings={openSettingsPage}
          onExpandSidebar={sidebarCollapsed ? () => setSidebarCollapsed(false) : undefined}
        /></Suspense>;
        if (section === 'mobile') return <Suspense fallback={null}><MobileCanvas
          view={mobileView}
          sidebarCollapsed={sidebarCollapsed}
          onExpandSidebar={() => setSidebarCollapsed(false)}
          onSelectView={setMobileView}
          onOpenMobileSettings={() => void settingsWorkspace.controller.openSettings('mobile')}
        /></Suspense>;
        return appHubOpen ? (
          <SurfaceActiveContext.Provider value={!settingsOpen && !workbench.activeTab}>
            <Suspense fallback={null}>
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
                sidebarCollapsed={sidebarCollapsed}
                onExpandSidebar={() => setSidebarCollapsed(false)}
                onOpenApp={openLaunchableApp}
              />
            </Suspense>
          </SurfaceActiveContext.Provider>
        ) : (
          <SurfaceActiveContext.Provider value={workspaceShell.visible}>
            <ConversationWorkspace
              shell={workspaceShell}
              header={workspaceHeader}
              actions={workspaceActions}
              transcript={workspaceTranscript}
              outline={workspaceOutline}
              composer={workspaceComposer}
              inspector={session && inspection.view.mode !== 'hidden' && <SessionInspectionCard key={session.id}
                view={inspection.view} title={session.title} summary={cardSummary.title} detail={cardSummary.detail} toggleRef={inspectorToggleRef}
                onChange={inspection.patch} onClose={() => { inspection.patch({ mode: 'hidden' }); focusConversation(); }}>
                <SessionInspectorPanel view={inspection.view} session={session} preferences={preferences} modelSelection={modelSelection}
                  progress={progressContent} subagents={subagentWorkspace}
                  onSelectTab={tab => inspection.patch({ tab })} onOpenProgress={openProgress}
                  onOpenFile={handleOpenFile} onFocusConversation={() => { inspection.patch({ mode: 'compact' }); focusConversation(); }} />
              </SessionInspectionCard>}
            />
          </SurfaceActiveContext.Provider>
        );
      })()}

      {workbench.activeTab && workbench.owner && <SessionDocument key={workbench.layoutOwner + workbench.activeTab.id}
        tab={workbench.activeTab} controller={workbench} turns={workbench.activeTab.sessionId === session?.id ? (liveDiff ? [...(session?.turnDiffs ?? []), liveDiff] : session?.turnDiffs) : undefined} preferences={preferences} />}
      {workbench.owner && workbench.layout.right && <RightEditorGroup controller={workbench} preferences={preferences} />}
      {workbench.comparisonSource && <Suspense fallback={null}>
        <ComparisonFileDialog key={workbench.comparisonSource.id} source={workbench.comparisonSource} layout={workbench.layout}
          onChoose={workbench.compareWith} onClose={workbench.cancelComparison} />
      </Suspense>}
      {workbench.panelAvailable && <WorkspacePanelToggle expanded={filesOpen} toggleRef={panelToggleRef}
        onToggle={filesOpen ? workbench.closePanel : openPanel} />}
      {filesOpen && <Suspense fallback={<aside id="workspace-side-panel" className={'file-panel is-open' + (workbench.panelOverlay ? ' is-overlay' : '')} aria-busy="true" />}>
        <WorkbenchPane key={workbench.owner || panelWorkspace} controller={workbench} toggleRef={panelToggleRef} gitSessionId={section === 'conversations' ? session?.id : workbench.owner.startsWith('room:') ? workbench.owner : undefined}
          openGitFile={openGitFile} />
      </Suspense>}
      </ShellLayout>

      {settingsOpen && (
        <Suspense fallback={
          <section className="settings-overlay" aria-busy="true">
            <div className="content-region">
              <LoadingState variant="panel">正在打开设置…</LoadingState>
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
            sidebar={{ collapsed: sidebarCollapsed, setCollapsed: setSidebarCollapsed }}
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
              onOpenUpdates: openUpdateDialog,
            }}
          />
        </Suspense>
      )}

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
              setUnreadErrorCount(0);
            }}
          />
        </Suspense>
      )}

      <StudioStatusBar
        sessionMessages={statusBarMetricsOpen ? messages : undefined}
        turnActive={statusBarMetricsOpen ? turnActive : undefined}
        onOpenRemoteControl={() => {
          setMobileView('devices');
          onSidebarSectionChange('mobile');
        }}
        onOpenRequestEvents={(cid) => openSessionRequestEvents(cid)}
        extensions={chatExtensions}
        items={section === 'conversations' || section === 'temporary' ? conversationExtensions.statusBarItems : conversationExtensions.globalStatusBarItems}
        panel={statusBarPanel}
        workspace={workspace}
        workspaces={extensionWorkspaces}
        onOpenTemporaryChat={options => { void runInWorkbench(() => openTemporaryChat(options)); }}
        onClose={closeStatusPanel}
      />

      {turnRequestsTarget && (
        <Suspense fallback={null}>
          <TurnRequestsDrawer
            target={turnRequestsTarget}
            onClose={() => setTurnRequestsTarget(null)}
            onOpenSessionEvents={(cid) => openSessionRequestEvents(cid)}
          />
        </Suspense>
      )}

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
  );
}

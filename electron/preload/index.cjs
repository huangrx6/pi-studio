/**
 * 预加载脚本：把主进程能力以 `window.piApi` 暴露给渲染进程。
 *
 * 只暴露白名单方法（不做通用 invoke 转发），渲染进程无法访问任意通道。
 * 通道名需要与 electron/main/ipc/*.cjs 中注册的保持一致。
 *
 * 分组：主题与状态 / 会话 / 文件 / 附件 / 模型 / 设置 / 事件订阅。
 */

const { contextBridge, ipcRenderer } = require('electron');

// A tray or menu command can arrive before the workspace has mounted and recovered its drafts.
const MAX_PENDING_NAVIGATION = 32;
let workspaceReady = false;
// 启动期可能连发多条导航（连点两个会话、先会话后设置）：必须排队保序，只留最后一条会丢事件。
const pendingNavigation = [];
function navigationEvent(channel) {
  const listeners = new Set();
  ipcRenderer.on(channel, (_event, payload) => {
    const deliver = () => { for (const listener of listeners) listener(payload); };
    if (workspaceReady) deliver();
    else if (pendingNavigation.length < MAX_PENDING_NAVIGATION) pendingNavigation.push(deliver);
  });
  return (listener) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  };
}

const projectDirArg = process.argv.find((arg) => arg.startsWith('--weave-project-dir='));
const projectDataDir = projectDirArg ? projectDirArg.slice('--weave-project-dir='.length) : '.weave';

contextBridge.exposeInMainWorld('piApi', {
  // 平台是编译期就确定的事实，交给主进程给，渲染层不用靠 navigator 猜。
  platform: process.platform,
  projectDataDir,
  setToolWindowContext: (context) => ipcRenderer.invoke('pi:tool-window-context', context),
  openToolWindow: (request) => ipcRenderer.invoke('pi:tool-window-open', request),
  onToolWindowAction: navigationEvent('pi:tool-window-action'),
  setToolWindowAnchor: rect => ipcRenderer.invoke('pi:tool-window-anchor', rect),
  hideToolWindow: options => ipcRenderer.invoke('pi:tool-window-hide', options),
  toggleToolWindow: () => ipcRenderer.invoke('pi:tool-window-toggle'),
  setToolWindowShortcuts: (shortcuts) => ipcRenderer.invoke('pi:tool-window-shortcuts', shortcuts),
  toolWindowVisible: () => ipcRenderer.invoke('pi:tool-window-visible'),
  onToolWindowVisibility: listener => {
    const handle = (_event, visible, overlayVisible) => listener(visible, overlayVisible);
    ipcRenderer.on('pi:tool-window-visibility', handle);
    return () => ipcRenderer.removeListener('pi:tool-window-visibility', handle);
  },
  floatingWorkspaceSettings: () => ipcRenderer.invoke('pi:floating-workspace-settings'),
  floatingWorkspaceSetSettings: (patch) => ipcRenderer.invoke('pi:floating-workspace-set-settings', patch || {}),
  floatingWorkspacePickDirectory: () => ipcRenderer.invoke('pi:floating-workspace-pick-dir'),
  floatingWorkspaceResetPlacement: () => ipcRenderer.invoke('pi:floating-workspace-reset-placement'),
  onFloatingWorkspaceChanged: listener => {
    const handle = (_event, prefs) => listener(prefs);
    ipcRenderer.on('pi:floating-workspace-changed', handle);
    return () => ipcRenderer.removeListener('pi:floating-workspace-changed', handle);
  },
  onQuitConfirmRequest: listener => {
    const handle = (_event, request) => listener(request);
    ipcRenderer.on('pi:quit-confirm-request', handle);
    return () => ipcRenderer.removeListener('pi:quit-confirm-request', handle);
  },
  respondQuitConfirm: (payload) => ipcRenderer.invoke('pi:quit-confirm-response', payload),
  notificationsSnapshot: () => ipcRenderer.invoke('pi:notifications-snapshot'),
  notificationsSetSettings: (patch) => ipcRenderer.invoke('pi:notifications-set-settings', patch || {}),
  notificationsTest: (kind) => ipcRenderer.invoke('pi:notifications-test', kind),
  notificationsPreviewSound: (soundId) => ipcRenderer.invoke('pi:notifications-preview-sound', soundId),
  notificationsOpenSystemSettings: () => ipcRenderer.invoke('pi:notifications-open-system-settings'),
  notificationsClearHistory: () => ipcRenderer.invoke('pi:notifications-clear-history'),
  notificationsMarkAllRead: () => ipcRenderer.invoke('pi:notifications-mark-all-read'),
  notificationsNavigate: (route, itemId) => ipcRenderer.invoke('pi:notifications-navigate', route, itemId),
  setNotificationActiveContext: (ctx) => ipcRenderer.send('pi:notifications-active-context', ctx),
  reportTerminalBell: (payload) => ipcRenderer.send('pi:notifications-terminal-bell', payload),
  reportBrowserTabsState: (payload) => ipcRenderer.send('pi:notifications-browser-tabs-state', payload),
  onNotificationsChanged: (listener) => {
    const handler = (_event, prefs) => listener(prefs);
    ipcRenderer.on('pi:notifications-changed', handler);
    return () => ipcRenderer.removeListener('pi:notifications-changed', handler);
  },
  onNotificationsHistoryChanged: (listener) => {
    const handler = (_event, items) => listener(items);
    ipcRenderer.on('pi:notifications-history-changed', handler);
    return () => ipcRenderer.removeListener('pi:notifications-history-changed', handler);
  },
  onNotificationsStatusChanged: (listener) => {
    const handler = (_event, status) => listener(status);
    ipcRenderer.on('pi:notifications-status-changed', handler);
    return () => ipcRenderer.removeListener('pi:notifications-status-changed', handler);
  },
  onNotificationNavigate: navigationEvent('pi:notification-navigate'),
  waitForStartup: () => ipcRenderer.invoke('pi:startup-ready'),
  networkSettings: () => ipcRenderer.invoke('pi:network-settings'),
  saveNetworkSettings: (settings) => ipcRenderer.invoke('pi:network-save', settings),
  detectNetworkProxy: (settings) => ipcRenderer.invoke('pi:network-detect', settings),
  testNetworkConnection: (settings) => ipcRenderer.invoke('pi:network-test', settings),
  workspaceReady: () => {
    workspaceReady = true;
    for (const deliver of pendingNavigation.splice(0)) deliver();
  },
  temporaryHistory: (options) => ipcRenderer.invoke('pi:temporary-history', options),
  temporaryRead: (id) => ipcRenderer.invoke('pi:temporary-read', id),
  temporaryModel: (payload) => ipcRenderer.invoke('pi:temporary-model', payload),
  temporaryComposerResources: () => ipcRenderer.invoke('pi:temporary-composer-resources'),
  temporaryPrompt: (payload) => ipcRenderer.invoke('pi:temporary-prompt', payload),
  temporaryRename: (id, title) => ipcRenderer.invoke('pi:temporary-rename', { id, title }),
  temporaryArchive: (id, archived) => ipcRenderer.invoke('pi:temporary-archive', { id, archived }),
  temporarySetPlugins: (id, pluginIds) => ipcRenderer.invoke('pi:temporary-set-plugins', { id, pluginIds }),
  temporaryDelete: (id) => ipcRenderer.invoke('pi:temporary-delete', id),
  temporaryStop: (id) => ipcRenderer.invoke('pi:temporary-stop', id),
  temporaryClose: (id) => ipcRenderer.invoke('pi:temporary-close', id),
  onTemporary: (listener) => { const handler = (_event, payload) => listener(payload); ipcRenderer.on('pi:temporary-event', handler); return () => ipcRenderer.removeListener('pi:temporary-event', handler); },
  setAppearance: (theme, palette, radiusStyle, visualStyle) => (
    ipcRenderer.invoke('pi:set-appearance', theme, palette, radiusStyle, visualStyle)
  ),
  setWindowZoom: (factor) => ipcRenderer.invoke('pi:set-window-zoom', factor),
  windowState: () => ipcRenderer.invoke('pi:window-state'),
  deviceStorage: () => ipcRenderer.invoke('pi:device-storage'),
  deviceStorageLocation: (id, action) => ipcRenderer.invoke('pi:device-storage-location', id, action),
  deviceStorageCleanup: () => ipcRenderer.invoke('pi:device-storage-cleanup'),
  terminalShells: () => ipcRenderer.invoke('pi:terminal-shells'),
  terminalSessionsList: () => ipcRenderer.invoke('pi:terminal-sessions-list'),
  terminalSessionKill: (id) => ipcRenderer.invoke('pi:terminal-session-kill', { id }),
  terminalSessionsKillAll: () => ipcRenderer.invoke('pi:terminal-sessions-kill-all'),
  terminalSetMaxSessions: (maxSessions) => ipcRenderer.invoke('pi:terminal-set-max-sessions', { maxSessions }),
  terminalImportThemeFile: () => ipcRenderer.invoke('pi:terminal-import-theme'),
  terminalScanWarpThemes: () => ipcRenderer.invoke('pi:terminal-scan-warp-themes'),
  remoteHostsList: () => ipcRenderer.invoke('pi:remote-hosts-list'),
  remoteHostSave: (input) => ipcRenderer.invoke('pi:remote-host-save', input),
  remoteHostDelete: (id) => ipcRenderer.invoke('pi:remote-host-delete', id),
  remoteHostTrustFingerprint: (payload) => ipcRenderer.invoke('pi:remote-host-trust-fingerprint', payload),
  remoteHostProbe: (id) => ipcRenderer.invoke('pi:remote-host-probe', id),
  remoteHostPickPrivateKey: () => ipcRenderer.invoke('pi:remote-host-pick-key'),
  remoteHostChooseCover: () => ipcRenderer.invoke('pi:remote-host-cover-choose'),
  remoteHostRemoveCover: (url) => ipcRenderer.invoke('pi:remote-host-cover-remove', url),
  remoteHostsPreviewSshConfig: (configPath) => ipcRenderer.invoke('pi:remote-hosts-preview-ssh-config', configPath),
  remoteHostsImportSshConfig: (payload) => ipcRenderer.invoke('pi:remote-hosts-import-ssh-config', payload),
  remoteTunnelsList: (hostId) => ipcRenderer.invoke('pi:remote-tunnels-list', hostId),
  remoteTunnelSave: (input) => ipcRenderer.invoke('pi:remote-tunnel-save', input),
  remoteTunnelDelete: (id) => ipcRenderer.invoke('pi:remote-tunnel-delete', id),
  remoteTunnelStart: (id) => ipcRenderer.invoke('pi:remote-tunnel-start', id),
  remoteTunnelStop: (id) => ipcRenderer.invoke('pi:remote-tunnel-stop', id),
  remoteWorkspacesList: (hostId) => ipcRenderer.invoke('pi:remote-workspaces-list', hostId),
  remoteWorkspaceSave: (input) => ipcRenderer.invoke('pi:remote-workspace-save', input),
  remoteWorkspaceDelete: (id) => ipcRenderer.invoke('pi:remote-workspace-delete', id),
  remoteWorkspaceListDir: (payload) => ipcRenderer.invoke('pi:remote-workspace-list-dir', payload),
  remoteWorkspaceReadFile: (payload) => ipcRenderer.invoke('pi:remote-workspace-read-file', payload),
  remoteWorkspaceWriteFile: (payload) => ipcRenderer.invoke('pi:remote-workspace-write-file', payload),
  remotePlacementsList: (hostId) => ipcRenderer.invoke('pi:remote-placements-list', hostId),
  remotePlacementLaunch: (input) => ipcRenderer.invoke('pi:remote-placement-launch', input),
  remotePlacementReconcile: (requestKey) => ipcRenderer.invoke('pi:remote-placement-reconcile', requestKey),
  remotePlacementStop: (requestKey) => ipcRenderer.invoke('pi:remote-placement-stop', requestKey),
  remotePlacementAdjudicate: (payload) => ipcRenderer.invoke('pi:remote-placement-adjudicate', payload),
  remotePlacementSendInbox: (payload) => ipcRenderer.invoke('pi:remote-placement-send-inbox', payload),
  remotePlacementLogs: (requestKey) => ipcRenderer.invoke('pi:remote-placement-logs', requestKey),
  remotePlacementGc: (requestKey) => ipcRenderer.invoke('pi:remote-placement-gc', requestKey),
  logsReport: (payload) => ipcRenderer.invoke('pi:logs-report', payload),
  logsQuery: (params) => ipcRenderer.invoke('pi:logs-query', params),
  logsStatus: () => ipcRenderer.invoke('pi:logs-status'),
  logsSettingsSave: (patch) => ipcRenderer.invoke('pi:logs-settings-save', patch),
  logsClear: () => ipcRenderer.invoke('pi:logs-clear'),
  logsMarkRead: () => ipcRenderer.invoke('pi:logs-mark-read'),
  logsOpenDir: () => ipcRenderer.invoke('pi:logs-open-dir'),
  logsExportPreview: () => ipcRenderer.invoke('pi:logs-export-preview'),
  logsExport: () => ipcRenderer.invoke('pi:logs-export'),
  onLogsEvent: (listener) => {
    const handler = (_event, payload) => listener(payload);
    ipcRenderer.on('pi:logs-event', handler);
    return () => ipcRenderer.removeListener('pi:logs-event', handler);
  },
  onWindowState: (listener) => {
    const handler = (_event, state) => listener(state);
    ipcRenderer.on('pi:window-state', handler);
    return () => ipcRenderer.removeListener('pi:window-state', handler);
  },
  updateState: () => ipcRenderer.invoke('pi:update-state'),
  checkForUpdates: (options) => ipcRenderer.invoke('pi:check-for-updates', options),
  downloadUpdate: () => ipcRenderer.invoke('pi:download-update'),
  installUpdate: () => ipcRenderer.invoke('pi:install-update'),
  menuBarSettings: () => ipcRenderer.invoke('pi:menu-bar-settings'),
  setMenuBarVisible: (enabled) => ipcRenderer.invoke('pi:menu-bar-set-visible', enabled),
  markMenuBarSessionSeen: (id) => ipcRenderer.send('pi:menu-bar-session-seen', id),
  chooseBackgroundMedia: (payload) => ipcRenderer.invoke('pi:background-media-choose', payload),
  removeBackgroundMedia: (url) => ipcRenderer.invoke('pi:background-media-remove', url),
  modeGet: (payload) => ipcRenderer.invoke('pi:mode-get', payload),
  modeSet: (payload) => ipcRenderer.invoke('pi:mode-set', payload),
  permissionPolicyGet: (payload) => ipcRenderer.invoke('pi:permission-policy-get', payload),
  permissionPolicySet: (payload) => ipcRenderer.invoke('pi:permission-policy-set', payload),
  permissionPolicyReset: (payload) => ipcRenderer.invoke('pi:permission-policy-reset', payload),
  permissionEvaluate: (payload) => ipcRenderer.invoke('pi:permission-evaluate', payload),
  permissionEvaluateProfile: (payload) => ipcRenderer.invoke('pi:permission-evaluate-profile', payload),
  permissionProfiles: (cwd) => ipcRenderer.invoke('pi:permission-profiles-get', cwd),
  savePermissionProfile: (payload) => ipcRenderer.invoke('pi:save-permission-profile', payload),
  selectPermissionProfile: (payload) => ipcRenderer.invoke('pi:select-permission-profile', payload),
  resetPermissionProfile: (payload) => ipcRenderer.invoke('pi:reset-permission-profile', payload),
  deletePermissionProfile: (payload) => ipcRenderer.invoke('pi:delete-permission-profile', payload),
  confirmResponse: (payload) => ipcRenderer.send('pi:confirm-response', payload),
  state: (cwd) => ipcRenderer.invoke('pi:state', cwd),
  saveExpandedProjects: (keys) => ipcRenderer.invoke('pi:save-expanded-projects', keys),
  planList: () => ipcRenderer.invoke('pi:plan-list'),
  planWeek: boundaries => ipcRenderer.invoke('pi:plan-week', boundaries),
  planHistory: (cursor, planId) => ipcRenderer.invoke('pi:plan-history', cursor, planId),
  planRunDetails: runId => ipcRenderer.invoke('pi:plan-run-details', runId),
  planPreview: (rule, id) => ipcRenderer.invoke('pi:plan-preview', rule, id),
  planRiskPreview: input => ipcRenderer.invoke('pi:plan-risk-preview', input),
  planConfirmRisk: (id, fingerprint) => ipcRenderer.invoke('pi:plan-confirm-risk', id, fingerprint),
  planOpenArtifact: (runId, targetPath) => ipcRenderer.invoke('pi:plan-open-artifact', runId, targetPath),
  planPickDirectory: title => ipcRenderer.invoke('pi:plan-pick-directory', title),
  planChooseIcon: () => ipcRenderer.invoke('pi:plan-icon-choose'),
  planRemoveIcon: (url) => ipcRenderer.invoke('pi:plan-icon-remove', url),
  planSave: input => ipcRenderer.invoke('pi:plan-save', input),
  planAction: (action, id) => ipcRenderer.invoke('pi:plan-action', action, id),
  onPlansChanged: listener => {
    const handler = () => listener();
    ipcRenderer.on('pi:plans-changed', handler);
    return () => ipcRenderer.removeListener('pi:plans-changed', handler);
  },
  // ---- Multi-Agent Workbench v2.0 (Threads + Shared Blackboard + Presets) ----
  teamThreadsList: (cwd, options) => ipcRenderer.invoke('pi:team-threads-list', cwd, options),
  teamThreadGet: (threadId) => ipcRenderer.invoke('pi:team-thread-get', threadId),
  teamThreadCreate: (cwd, input) => ipcRenderer.invoke('pi:team-thread-create', cwd, input),
  teamThreadUpdate: (threadId, patch) => ipcRenderer.invoke('pi:team-thread-update', threadId, patch),
  teamThreadAutoTitle: (threadId) => ipcRenderer.invoke('pi:team-thread-auto-title', threadId),
  teamThreadSetDeps: (threadId, dependsOnIds) => ipcRenderer.invoke('pi:team-thread-set-deps', threadId, dependsOnIds),
  teamThreadSend: (threadId, input) => ipcRenderer.invoke('pi:team-thread-send', threadId, input),
  teamBoardWhiteboard: (id, eventId) => ipcRenderer.invoke('pi:team-board-whiteboard', id, eventId),
  teamBoardSaveWhiteboard: (id, eventId, revision, doc) => ipcRenderer.invoke('pi:team-board-save-whiteboard', id, eventId, revision, doc),
  teamBoardEditing: (id, eventId, busy) => ipcRenderer.invoke('pi:team-board-editing', id, eventId, busy),
  teamBoardSnapshot: (id, eventId) => ipcRenderer.invoke('pi:team-board-snapshot', id, eventId),
  teamBoardApplyProposal: (id, eventId, decision) => ipcRenderer.invoke('pi:team-board-apply-proposal', id, eventId, decision),
  teamBoardUndo: (id, eventId) => ipcRenderer.invoke('pi:team-board-undo', id, eventId),
  teamBoardRestoreBlock: (id, eventId, blockId) => ipcRenderer.invoke('pi:team-board-restore-block', id, eventId, blockId),
  teamBoardAdoptCorrection: (id, eventId, blockId) => ipcRenderer.invoke('pi:team-board-adopt-correction', id, eventId, blockId),
  teamBoardPinBlock: (id, eventId, blockId, blockRevision) => ipcRenderer.invoke('pi:team-board-pin-block', id, eventId, blockId, blockRevision),
  teamBoardHistory: (id, answerEventId) => ipcRenderer.invoke('pi:team-board-history', id, answerEventId),
  teamBoardDraw: (id, { answerEventId }) => ipcRenderer.invoke('pi:team-board-draw', id, { answerEventId }),
  teamBoardCancelDraw: (id, { answerEventId }) => ipcRenderer.invoke('pi:team-board-cancel-draw', id, { answerEventId }),
  teamBoardUpdateCardState: (id, { answerEventId, revisionId, patch }) => ipcRenderer.invoke('pi:team-board-card-state', id, { answerEventId, revisionId, patch }),
  teamBoardImage: (id, input) => ipcRenderer.invoke('pi:team-board-image', id, input),
  teamBoardAttachImage: (id, input) => ipcRenderer.invoke('pi:team-board-attach-image', id, input),
  teamBoardRemoveImage: (id, input) => ipcRenderer.invoke('pi:team-board-remove-image', id, input),
  teamBoardAttachFiles: (id, input) => ipcRenderer.invoke('pi:team-board-attach-files', id, input),
  teamBoardRemoveFile: (id, input) => ipcRenderer.invoke('pi:team-board-remove-file', id, input),
  teamBoardImageModels: () => ipcRenderer.invoke('pi:team-board-image-models'),
  teamBoardGenerateImage: (id, input) => ipcRenderer.invoke('pi:team-board-generate-image', id, input),
  teamThreadDispatch: (threadId, options) => ipcRenderer.invoke('pi:team-thread-dispatch', threadId, options),
  teamThreadStop: (threadId, options) => ipcRenderer.invoke('pi:team-thread-stop', threadId, options),
  teamThreadArchive: (threadId) => ipcRenderer.invoke('pi:team-thread-archive', threadId),
  teamThreadDelete: (threadId) => ipcRenderer.invoke('pi:team-thread-delete', threadId),
  teamThreadDeleteRound: (threadId, input) => ipcRenderer.invoke('pi:team-thread-delete-round', threadId, input),
  teamThreadContinueRelay: (threadId) => ipcRenderer.invoke('pi:team-thread-continue-relay', threadId),
  teamThreadApprovePlan: (threadId, eventId, options) => ipcRenderer.invoke('pi:team-thread-approve-plan', threadId, eventId, options),
  teamThreadReplyEscalation: (threadId, eventId, options) => ipcRenderer.invoke('pi:team-thread-reply-escalation', threadId, eventId, options),
  teamThreadResolvePermission: (threadId, eventId, decision) => ipcRenderer.invoke('pi:team-thread-resolve-permission', threadId, eventId, decision),
  teamBlackboardList: (threadId) => ipcRenderer.invoke('pi:team-blackboard-list', threadId),
  teamBlackboardUpsert: (threadId, input) => ipcRenderer.invoke('pi:team-blackboard-upsert', threadId, input),
  teamBlackboardDelete: (threadId, entryKey) => ipcRenderer.invoke('pi:team-blackboard-delete', threadId, entryKey),
  teamBlackboardReadArtifact: (threadId, ref) => ipcRenderer.invoke('pi:team-blackboard-read-artifact', threadId, ref),
  teamThreadRerunBlackboard: (threadId, note) => ipcRenderer.invoke('pi:team-thread-rerun-blackboard', threadId, note),
  teamRaceInspect: (raceThreadId) => ipcRenderer.invoke('pi:team-race-inspect', raceThreadId),
  teamRaceSelectWinner: (raceThreadId, winnerThreadId, options) => ipcRenderer.invoke('pi:team-race-select-winner', raceThreadId, winnerThreadId, options),
  teamThreadDiff: (threadId, options) => ipcRenderer.invoke('pi:team-thread-diff', threadId, options),
  teamThreadMergeConflicts: (threadId) => ipcRenderer.invoke('pi:team-thread-merge-conflicts', threadId),
  teamThreadDeliver: (threadId, options) => ipcRenderer.invoke('pi:team-thread-deliver', threadId, options),
  teamThreadDiscardWorktree: (threadId, options) => ipcRenderer.invoke('pi:team-thread-discard-worktree', threadId, options),
  teamThreadVerify: (threadId, options) => ipcRenderer.invoke('pi:team-thread-verify', threadId, options),
  teamThreadRunCmd: (threadId, command) => ipcRenderer.invoke('pi:team-thread-run-cmd', threadId, command),
  teamThreadReview: (threadId, options) => ipcRenderer.invoke('pi:team-thread-review', threadId, options),
  teamWorktreeSetupStatus: (cwd) => ipcRenderer.invoke('pi:team-worktree-setup-status', cwd),
  teamTrustWorktreeSetup: (cwd, trusted) => ipcRenderer.invoke('pi:team-trust-worktree-setup', cwd, trusted),
  teamThreadTerminalAttach: (threadId, options) => ipcRenderer.invoke('pi:team-thread-terminal-attach', threadId, options),
  teamThreadTerminalDetach: (threadId) => ipcRenderer.invoke('pi:team-thread-terminal-detach', threadId),
  teamThreadTerminalStart: (threadId, options) => ipcRenderer.invoke('pi:team-thread-terminal-start', threadId, options),
  teamThreadTerminalWrite: (threadId, data) => ipcRenderer.invoke('pi:team-thread-terminal-write', threadId, data),
  teamThreadTerminalResize: (threadId, cols, rows) => ipcRenderer.invoke('pi:team-thread-terminal-resize', threadId, cols, rows),
  teamThreadTerminalHibernate: (threadId) => ipcRenderer.invoke('pi:team-thread-terminal-hibernate', threadId),
  onTeamThreadTerminalEvent: (listener) => {
    const handler = (_event, payload) => listener(payload);
    ipcRenderer.on('pi:team-thread-terminal-event', handler);
    return () => ipcRenderer.removeListener('pi:team-thread-terminal-event', handler);
  },
  teamAttention: (cwd) => ipcRenderer.invoke('pi:team-attention', cwd),
  teamDrawDecisionMicroDiagrams: (input) => ipcRenderer.invoke('pi:team-draw-decision-microdiagrams', input),
  reviewListAnnotations: (scopeKind, scopeId, options) => ipcRenderer.invoke('pi:review-list-annotations', scopeKind, scopeId, options),
  reviewSaveAnnotation: (input) => ipcRenderer.invoke('pi:review-save-annotation', input),
  reviewSaveVisualAnnotation: (input) => ipcRenderer.invoke('pi:review-save-visual-annotation', input),
  reviewDeleteAnnotation: (id) => ipcRenderer.invoke('pi:review-delete-annotation', id),
  reviewResolveAnnotation: (id, status) => ipcRenderer.invoke('pi:review-resolve-annotation', id, status),
  reviewSubmitBatch: (scopeKind, scopeId, options) => ipcRenderer.invoke('pi:review-submit-batch', scopeKind, scopeId, options),
  teamBotsList: () => ipcRenderer.invoke('pi:team-bots-list'),
  teamBotResources: (cwd) => ipcRenderer.invoke('pi:team-bot-resources', cwd),
  teamSaveBot: (input) => ipcRenderer.invoke('pi:team-save-bot', input),
  teamDeleteBot: (id, revision) => ipcRenderer.invoke('pi:team-delete-bot', id, revision),
  teamListBotTemplates: () => ipcRenderer.invoke('pi:team-list-bot-templates'),
  teamSaveBotTemplate: (input) => ipcRenderer.invoke('pi:team-save-bot-template', input),
  teamDeleteBotTemplate: (id) => ipcRenderer.invoke('pi:team-delete-bot-template', id),
  teamSettings: () => ipcRenderer.invoke('pi:team-settings'),
  teamSaveSettings: (patch) => ipcRenderer.invoke('pi:team-save-settings', patch),
  teamEngineModels: (engineId, cwd, withCapabilities, refresh) => ipcRenderer.invoke('pi:team-engine-models', engineId, cwd, withCapabilities, refresh),
  teamEngines: (options) => ipcRenderer.invoke('pi:team-engines', options),
  teamProbeEngine: (engineId, options) => ipcRenderer.invoke('pi:team-probe-engine', engineId, options),
  teamHosts: () => ipcRenderer.invoke('pi:team-hosts'),
  onTeamStateChanged: (listener) => {
    const handler = (_event, payload) => listener(payload);
    ipcRenderer.on('pi:team-state-changed', handler);
    return () => ipcRenderer.removeListener('pi:team-state-changed', handler);
  },
  onAttentionBadgeChanged: (listener) => {
    const handler = (_event, payload) => listener(payload);
    ipcRenderer.on('pi:attention-badge-changed', handler);
    return () => ipcRenderer.removeListener('pi:attention-badge-changed', handler);
  },
  gitRepositories: (cwd) => ipcRenderer.invoke('pi:git-repositories', cwd),
  gitWorkspaceStatus: (cwd, repository, mode) => ipcRenderer.invoke('pi:git-workspace-status', cwd, repository, mode),
  gitWorkspaceChanges: (cwd, repository) => ipcRenderer.invoke('pi:git-workspace-changes', cwd, repository),
  gitWorktree: (cwd, input) => ipcRenderer.invoke('pi:git-worktree', cwd, input),
  gitBranches: (cwd, repository) => ipcRenderer.invoke('pi:git-branches', cwd, repository),
  gitWorkspaceRead: (cwd, input) => ipcRenderer.invoke('pi:git-workspace-read', cwd, input),
  gitCheckout: (cwd, input) => ipcRenderer.invoke('pi:git-checkout', cwd, input),
  gitRead: (id, input) => ipcRenderer.invoke('pi:git-read', id, input),
  gitWrite: (id, input) => ipcRenderer.invoke('pi:git-write', id, input),
  conversationList: () => ipcRenderer.invoke('pi:conversation-list'),
  createConversation: (payload) => ipcRenderer.invoke('pi:conversation-create', payload),
  conversationPage: (payload) => ipcRenderer.invoke('pi:conversation-page', payload),
  conversationOutline: (id) => ipcRenderer.invoke('pi:conversation-outline', id),
  conversationSearch: (payload) => ipcRenderer.invoke('pi:conversation-search', payload),
  conversationRequestTrace: (id, requestId) => ipcRenderer.invoke('pi:conversation-request-trace', { id, requestId }),
  conversationTodoHistory: (options) => ipcRenderer.invoke('pi:conversation-todo-history', options),
  conversationTodoHistoryDelete: (options) => ipcRenderer.invoke('pi:conversation-todo-history-delete', options),
  conversationTodo: (id) => ipcRenderer.invoke('pi:conversation-todo', id),
  conversationSnapshot: (id) => ipcRenderer.invoke('pi:conversation-snapshot', id),
  conversationSubmit: (payload) => ipcRenderer.invoke('pi:conversation-submit', payload),
  conversationEdit: (payload) => ipcRenderer.invoke('pi:conversation-edit', payload),
  conversationContinue: (payload) => ipcRenderer.invoke('pi:conversation-continue', payload),
  conversationConfigure: (payload) => ipcRenderer.invoke('pi:conversation-configure', payload),
  conversationInterrupt: (id) => ipcRenderer.invoke('pi:conversation-interrupt', { id }),
  conversationCompact: (payload) => ipcRenderer.invoke('pi:conversation-compact', payload),
  conversationAction: (payload) => ipcRenderer.invoke('pi:conversation-action', payload),
  conversationTaskGraph: (id) => ipcRenderer.invoke('pi:conversation-task-graph', id),
  sessionSubagents: (id) => ipcRenderer.invoke('pi:conversation-subagents', id),
  subagentTranscript: (payload) => ipcRenderer.invoke('pi:conversation-subagent-transcript', payload),
  deleteSubagent: (payload) => ipcRenderer.invoke('pi:conversation-subagent-delete', payload),
  replySubagentSupervisor: (payload) => ipcRenderer.invoke('pi:conversation-subagent-reply', payload),
  subscribeConversation: (id) => ipcRenderer.invoke('pi:conversation-subscribe', id),
  unsubscribeConversation: (id) => ipcRenderer.invoke('pi:conversation-unsubscribe', id),
  readLayout: (owner, surface) => ipcRenderer.invoke('pi:layout-get', owner, surface),
  writeLayout: (owner, surface, value) => ipcRenderer.invoke('pi:layout-set', owner, surface, value),
  files: (cwd, path) => ipcRenderer.invoke('pi:files', { cwd, path }),
  file: (cwd, path) => ipcRenderer.invoke('pi:file', { cwd, path }),
  writeFile: (payload) => ipcRenderer.invoke('pi:file-write', payload),
  filePreview: (cwd, path) => ipcRenderer.invoke('pi:file-preview', { cwd, path }),
  workspaceCode: request => ipcRenderer.invoke('pi:workspace-code', request),
  onFilesChanged: (listener) => {
    const handler = (_event, keys) => listener(keys);
    ipcRenderer.on('pi:files-changed', handler);
    return () => ipcRenderer.removeListener('pi:files-changed', handler);
  },
  onWorkbenchRefresh: (listener) => {
    const handler = (_event, payload) => listener(payload);
    ipcRenderer.on('pi:workbench-refresh', handler);
    return () => ipcRenderer.removeListener('pi:workbench-refresh', handler);
  },
  undoTurnDiff: (payload) => ipcRenderer.invoke('pi:undo-turn-diff', payload),
  turnDiffFile: (payload) => ipcRenderer.invoke('pi:turn-diff-file', payload),
  turnFilePreview: (payload) => ipcRenderer.invoke('pi:turn-file-preview', payload),
  turnDiffAbsoluteFile: (payload) => ipcRenderer.invoke('pi:turn-diff-absolute-file', payload),
  filePreviewAbsolute: (payload) => ipcRenderer.invoke('pi:file-preview-absolute', payload),
  attachmentFile: (payload) => ipcRenderer.invoke('pi:attachment-file', payload),
  fileActions: (payload) => ipcRenderer.invoke('pi:file-actions', payload),
  pathInspect: (payload) => ipcRenderer.invoke('pi:path-inspect', payload),
  openWith: (payload) => ipcRenderer.invoke('pi:open-with', payload),
  revealFile: (payload) => ipcRenderer.invoke('pi:reveal-file', payload),
  openExternal: (url) => ipcRenderer.invoke('pi:open-external', url),
  openLink: (url, mode) => ipcRenderer.invoke('pi:open-link', { url, mode }),
  browserDownloads: () => ipcRenderer.invoke('pi:browser-downloads'),
  browserDownloadCancel: (id) => ipcRenderer.invoke('pi:browser-download-cancel', id),
  browserDownloadClear: (id) => ipcRenderer.invoke('pi:browser-download-clear', id),
  browserDownloadReveal: (id) => ipcRenderer.invoke('pi:browser-download-reveal', id),
  browserDownloadOpen: (id) => ipcRenderer.invoke('pi:browser-download-open', id),
  browserDownloadsFolder: () => ipcRenderer.invoke('pi:browser-downloads-folder'),
  browserClearData: (payload) => ipcRenderer.invoke('pi:browser-clear-data', payload),
  browserPreparePartition: (payload) => ipcRenderer.invoke('pi:browser-partition-prepare', payload || {}),
  browserProfileCreate: (payload) => ipcRenderer.invoke('pi:browser-profile-create', payload || {}),
  browserProfileRemove: (payload) => ipcRenderer.invoke('pi:browser-profile-remove', payload || {}),
  browserCookiesStats: (payload) => ipcRenderer.invoke('pi:browser-cookies-stats', payload || {}),
  browserCookiesClear: (payload) => ipcRenderer.invoke('pi:browser-cookies-clear', payload || {}),
  browserCookiesImport: (payload) => ipcRenderer.invoke('pi:browser-cookies-import', payload || {}),
  browserTabs: () => ipcRenderer.invoke('pi:browser-tabs'),
  browserControlState: () => ipcRenderer.invoke('pi:browser-control-state'),
  browserControlPause: (payload) => ipcRenderer.invoke('pi:browser-control-pause', payload),
  browserSitePolicies: () => ipcRenderer.invoke('pi:browser-site-policies'),
  browserSitePolicyUpsert: (payload) => ipcRenderer.invoke('pi:browser-site-policy-upsert', payload),
  browserSitePolicyRemove: (payload) => ipcRenderer.invoke('pi:browser-site-policy-remove', payload),
  browserSitePolicyResolve: (payload) => ipcRenderer.invoke('pi:browser-site-policy-resolve', payload),
  browserAdvancedSettings: () => ipcRenderer.invoke('pi:browser-advanced-settings'),
  browserSetEvaluateEnabled: (payload) => ipcRenderer.invoke('pi:browser-set-evaluate-enabled', payload),
  browserSetPreferences: (payload) => ipcRenderer.invoke('pi:browser-set-preferences', payload),
  browserPickDownloadDirectory: () => ipcRenderer.invoke('pi:browser-pick-download-directory'),
  browserExternalTargets: () => ipcRenderer.invoke('pi:browser-external-targets'),
  browserExternalAttach: (payload) => ipcRenderer.invoke('pi:browser-external-attach', payload),
  browserExternalDetach: (payload) => ipcRenderer.invoke('pi:browser-external-detach', payload),
  browserExternalSessions: () => ipcRenderer.invoke('pi:browser-external-sessions'),
  browserPasswords: () => ipcRenderer.invoke('pi:browser-passwords'),
  browserPasswordUpsert: (payload) => ipcRenderer.invoke('pi:browser-password-upsert', payload),
  browserPasswordRemove: (payload) => ipcRenderer.invoke('pi:browser-password-remove', payload),
  browserPasswordsClearAll: () => ipcRenderer.invoke('pi:browser-passwords-clear-all'),
  browserPasswordsImportCsv: (payload) => ipcRenderer.invoke('pi:browser-passwords-import-csv', payload || {}),
  browserPasswordReveal: (payload) => ipcRenderer.invoke('pi:browser-password-reveal', payload),
  browserPasswordAutofill: (payload) => ipcRenderer.invoke('pi:browser-password-autofill', payload),
  browserExtensions: () => ipcRenderer.invoke('pi:browser-extensions'),
  browserExtensionLoad: (payload) => ipcRenderer.invoke('pi:browser-extension-load', payload || {}),
  browserExtensionToggle: (payload) => ipcRenderer.invoke('pi:browser-extension-toggle', payload || {}),
  browserExtensionScanChrome: (payload) => ipcRenderer.invoke('pi:browser-extension-scan-chrome', payload || {}),
  browserExtensionOpenPrivacySettings: () => ipcRenderer.invoke('pi:browser-extension-open-privacy'),
  browserExtensionInstallStore: (payload) => ipcRenderer.invoke('pi:browser-extension-install-store', payload || {}),
  browserExtensionRemove: (payload) => ipcRenderer.invoke('pi:browser-extension-remove', payload),
  onBrowserEvent: (listener) => {
    const handler = (_event, payload) => listener(payload);
    ipcRenderer.on('pi:browser-event', handler);
    return () => ipcRenderer.removeListener('pi:browser-event', handler);
  },
  desktopControlStatus: () => ipcRenderer.invoke('pi:desktop-control-status'),
  desktopControlPreferences: () => ipcRenderer.invoke('pi:desktop-control-preferences'),
  desktopControlSetPreferences: (payload) => ipcRenderer.invoke('pi:desktop-control-set-preferences', payload),
  desktopControlPermissions: (options) => ipcRenderer.invoke('pi:desktop-control-permissions', options),
  desktopControlOpenPermissionSettings: (payload) => ipcRenderer.invoke('pi:desktop-control-open-permission-settings', payload),
  desktopControlAppMappings: (options) => ipcRenderer.invoke('pi:desktop-control-app-mappings', options),
  desktopControlInstalledApps: () => ipcRenderer.invoke('pi:desktop-control-installed-apps'),
  desktopControlAlwaysAllowAdd: (payload) => ipcRenderer.invoke('pi:desktop-control-always-allow-add', payload),
  desktopControlAlwaysAllowRemove: (payload) => ipcRenderer.invoke('pi:desktop-control-always-allow-remove', payload),
  desktopControlActivity: (payload) => ipcRenderer.invoke('pi:desktop-control-activity', payload),
  desktopControlActivityClear: () => ipcRenderer.invoke('pi:desktop-control-activity-clear'),
  desktopControlPreviewCapture: (payload) => ipcRenderer.invoke('pi:desktop-control-preview-capture', payload),
  desktopControlFocusWindow: (payload) => ipcRenderer.invoke('pi:desktop-control-focus-window', payload),
  onDesktopControlPreview: (listener) => {
    const handler = (_event, payload) => listener(payload);
    ipcRenderer.on('pi:desktop-control-preview', handler);
    return () => ipcRenderer.removeListener('pi:desktop-control-preview', handler);
  },
  runtimeServices: (payload) => ipcRenderer.invoke('pi:runtime-services', payload),
  runtimeServiceStop: (payload) => ipcRenderer.invoke('pi:runtime-service-stop', payload),
  composerResources: (payload) => ipcRenderer.invoke('pi:conversation-resources', payload),
  searchFileContents: (payload) => ipcRenderer.invoke('pi:search-file-contents', payload),
  cancelFileContentSearch: (requestId) => ipcRenderer.send('pi:cancel-file-content-search', requestId),
  searchFiles: (payload) => ipcRenderer.invoke('pi:search-files', payload),
  saveAttachment: (payload) => ipcRenderer.invoke('pi:save-attachment', payload),
  pickAttachments: (payload) => ipcRenderer.invoke('pi:pick-attachments', payload),
  saveUpload: (payload) => ipcRenderer.invoke('pi:save-upload', payload),
  copyImage: (payload) => ipcRenderer.invoke('pi:copy-image', payload),
  copyRichText: (payload) => ipcRenderer.invoke('pi:copy-rich-text', payload),
  chooseWorkspace: () => ipcRenderer.invoke('pi:choose-workspace'),
  models: (cwd) => ipcRenderer.invoke('pi:models', cwd),
  contextPolicy: (payload) => ipcRenderer.invoke('pi:context-policy', payload),
  usageSummary: (payload) => ipcRenderer.invoke('pi:usage-summary', payload),
  usageModels: (payload) => ipcRenderer.invoke('pi:usage-models', payload),
  usageCurrencySettings: () => ipcRenderer.invoke('pi:usage-currency-settings'),
  saveUsageCurrencySettings: (payload) => ipcRenderer.invoke('pi:usage-currency-save', payload),
  usageRequestEvents: (payload) => ipcRenderer.invoke('pi:usage-request-events', payload),
  usageRequestEventDetail: (payload) => ipcRenderer.invoke('pi:usage-request-event-detail', payload),
  usageRequestEventFilters: (payload) => ipcRenderer.invoke('pi:usage-request-event-filters', payload),
  usageTurnRequests: (payload) => ipcRenderer.invoke('pi:usage-turn-requests', payload),
  usageSessionMetrics: (payload) => ipcRenderer.invoke('pi:usage-session-metrics', payload),
  usageRecalculateModelCost: (payload) => ipcRenderer.invoke('pi:usage-recalculate-model-cost', payload),
  usageRequestEventsExport: (payload) => ipcRenderer.invoke('pi:usage-request-events-export', payload),
  saveModelPricing: (payload) => ipcRenderer.invoke('pi:save-model-pricing', payload),
  modelPricingOverview: (options) => ipcRenderer.invoke('pi:model-pricing-overview', options),
  onRequestEventRecorded: (listener) => {
    const handler = (_event, payload) => listener(payload);
    ipcRenderer.on('pi:request-event-recorded', handler);
    return () => ipcRenderer.removeListener('pi:request-event-recorded', handler);
  },
  providerModels: (providerId) => ipcRenderer.invoke('pi:provider-models', providerId),
  discoverProviderModels: (providerId) => ipcRenderer.invoke('pi:discover-provider-models', { providerId }),
  importProviderModels: (payload) => ipcRenderer.invoke('pi:import-provider-models', payload),
  providerQuota: (providerId, refresh = false) => ipcRenderer.invoke('pi:provider-quota', { providerId, refresh }),
  onProviderQuotaInvalidated: (listener) => {
    const handler = (_event, providerId) => listener(providerId);
    ipcRenderer.on('pi:provider-quota-invalidated', handler);
    return () => ipcRenderer.removeListener('pi:provider-quota-invalidated', handler);
  },
  providerQuotaFields: input => ipcRenderer.invoke('pi:provider-quota-fields', input),
  previewQuotaMapping: (input) => ipcRenderer.invoke('pi:preview-quota-mapping', input),
  providerConfig: (providerId) => ipcRenderer.invoke('pi:provider-config', providerId),
  previewCredentialMigration: () => ipcRenderer.invoke('pi:secrets-migration-preview'),
  migrateCredentials: (input) => ipcRenderer.invoke('pi:secrets-migrate', input),
  listSecrets: (options) => ipcRenderer.invoke('pi:secrets-list', options),
  setSecret: (payload) => ipcRenderer.invoke('pi:secret-set', payload),
  removeSecret: (name) => ipcRenderer.invoke('pi:secret-remove', name),
  mcpConfig: (name) => ipcRenderer.invoke('pi:mcp-config', name),
  testMcp: (input) => ipcRenderer.invoke('pi:test-mcp', input),
  testSavedMcp: (name) => ipcRenderer.invoke('pi:test-saved-mcp', name),
  startMcpOAuth: (name, cwd) => ipcRenderer.invoke('pi:mcp-oauth-start', { name, cwd }),
  logoutMcpOAuth: (name, cwd) => ipcRenderer.invoke('pi:mcp-oauth-logout', { name, cwd }),
  setEnabledModels: (payload) => ipcRenderer.invoke('pi:set-enabled-models', payload),
  addCustomModel: (payload) => ipcRenderer.invoke('pi:add-custom-model', payload),
  settings: (cwd) => ipcRenderer.invoke('pi:settings', cwd),
  conversationExtensionUiPreferences: () => ipcRenderer.invoke('pi:conversation-extension-ui-preferences'),
  saveConversationExtensionUiPreferences: (payload) => ipcRenderer.invoke('pi:save-conversation-extension-ui-preferences', payload),
  conversationTitleSettings: () => ipcRenderer.invoke('pi:conversation-title-settings'),
  saveConversationTitleSettings: (payload) => ipcRenderer.invoke('pi:save-conversation-title-settings', payload),
  testConversationTitle: (payload) => ipcRenderer.invoke('pi:test-conversation-title', payload),
  agentToolCatalog: (payload) => ipcRenderer.invoke('pi:agent-tool-catalog', payload),
  setAgentTools: (payload) => ipcRenderer.invoke('pi:set-agent-tools', payload),
  toolProfiles: (cwd) => ipcRenderer.invoke('pi:tool-profiles-get', cwd),
  saveToolProfile: (payload) => ipcRenderer.invoke('pi:save-tool-profile', payload),
  selectToolProfile: (payload) => ipcRenderer.invoke('pi:select-tool-profile', payload),
  resetToolProfile: (payload) => ipcRenderer.invoke('pi:reset-tool-profile', payload),
  deleteToolProfile: (payload) => ipcRenderer.invoke('pi:delete-tool-profile', payload),
  temporaryCapabilities: () => ipcRenderer.invoke('pi:temporary-capabilities'),
  harnessSettings: (cwd) => ipcRenderer.invoke('pi:harness-settings', cwd),
  saveHarnessProfile: (payload) => ipcRenderer.invoke('pi:save-harness-profile', payload),
  selectHarnessProfile: (payload) => ipcRenderer.invoke('pi:select-harness-profile', payload),
  resetHarnessProfile: (payload) => ipcRenderer.invoke('pi:reset-harness-profile', payload),
  deleteHarnessProfile: (payload) => ipcRenderer.invoke('pi:delete-harness-profile', payload),
  saveRuntimePolicy: (payload) => ipcRenderer.invoke('pi:save-runtime-policy', payload),
  subagentSettings: (cwd) => ipcRenderer.invoke('pi:subagent-settings', cwd),
  subagentProfiles: () => ipcRenderer.invoke('pi:subagent-profiles'),
  subagentProfileResources: (cwd) => ipcRenderer.invoke('pi:subagent-profile-resources', cwd),
  subagentBudget: (payload) => ipcRenderer.invoke('pi:subagent-budget', payload),
  saveSubagentSettings: (payload) => ipcRenderer.invoke('pi:save-subagent-settings', payload),
  managedWorktrees: (payload) => ipcRenderer.invoke('pi:managed-worktrees', payload),
  managedWorktree: (id) => ipcRenderer.invoke('pi:managed-worktree', id),
  applyManagedWorktree: (id) => ipcRenderer.invoke('pi:apply-managed-worktree', id),
  discardManagedWorktree: (payload) => ipcRenderer.invoke('pi:discard-managed-worktree', payload),
  cleanupManagedWorktrees: () => ipcRenderer.invoke('pi:cleanup-managed-worktrees'),
  revealManagedWorktree: (id) => ipcRenderer.invoke('pi:reveal-managed-worktree', id),
  setKey: (payload) => ipcRenderer.invoke('pi:set-key', payload),
  setMcpEnabled: (payload) => ipcRenderer.invoke('pi:set-mcp-enabled', payload),
  setMcpMethodEnabled: (payload) => ipcRenderer.invoke('pi:set-mcp-method-enabled', payload),
  setProviderEnabled: (payload) => ipcRenderer.invoke('pi:set-provider-enabled', payload),
  removeProvider: (payload) => ipcRenderer.invoke('pi:remove-provider', payload),
  refreshModels: (cwd, refreshCatalog) => ipcRenderer.invoke('pi:models-refresh', cwd, refreshCatalog),
  addProvider: (payload) => ipcRenderer.invoke('pi:add-provider', payload),
  addMcp: (payload) => ipcRenderer.invoke('pi:add-mcp', payload),
  refreshSkills: (cwd) => ipcRenderer.invoke('pi:skills-refresh', cwd),
  addSkill: (payload) => ipcRenderer.invoke('pi:add-skill', payload),
  pickWorktreeParent: () => ipcRenderer.invoke('pi:pick-worktree-parent'),
  pickSkillSourceDirectory: () => ipcRenderer.invoke('pi:pick-skill-source-directory'),
  pickSkillRegistryFile: () => ipcRenderer.invoke('pi:pick-skill-registry-file'),
  skillHub: (payload) => ipcRenderer.invoke('pi:skill-hub', payload),
  addSkillSource: (payload) => ipcRenderer.invoke('pi:add-skill-source', payload),
  setSkillSourceEnabled: (payload) => ipcRenderer.invoke('pi:set-skill-source-enabled', payload),
  removeSkillSource: (id) => ipcRenderer.invoke('pi:remove-skill-source', id),
  prepareSkillInstall: (payload) => ipcRenderer.invoke('pi:prepare-skill-install', payload),
  installPreparedSkill: (payload) => ipcRenderer.invoke('pi:install-prepared-skill', payload),
  disposePreparedSkill: (token) => ipcRenderer.invoke('pi:dispose-prepared-skill', token),
  addExtension: (payload) => ipcRenderer.invoke('pi:add-extension', payload),
  pickPluginSource: (kind) => ipcRenderer.invoke('pi:pick-plugin-source', { kind }),
  preparePluginInstall: (payload) => ipcRenderer.invoke('pi:plugin-prepare', payload),
  installPlugin: (payload) => ipcRenderer.invoke('pi:plugin-install', payload),
  disposePluginInstall: (token) => ipcRenderer.invoke('pi:plugin-dispose', { token }),
  uninstallPlugin: (payload) => ipcRenderer.invoke('pi:plugin-uninstall', payload),
  setPluginEnabled: (payload) => ipcRenderer.invoke('pi:plugin-set-enabled', payload),
  listPlugins: () => ipcRenderer.invoke('pi:plugins-list'),
  pluginMarket: (payload) => ipcRenderer.invoke('pi:plugin-market', payload || {}),
  pluginSources: () => ipcRenderer.invoke('pi:plugin-sources'),
  addPluginSource: (payload) => ipcRenderer.invoke('pi:plugin-source-add', payload),
  setPluginSourceEnabled: (payload) => ipcRenderer.invoke('pi:plugin-source-set-enabled', payload),
  removePluginSource: (id) => ipcRenderer.invoke('pi:plugin-source-remove', id),
  prepareMarketPlugin: (payload) => ipcRenderer.invoke('pi:plugin-market-prepare', payload),
  pickPluginRegistryFile: () => ipcRenderer.invoke('pi:pick-plugin-registry-file'),
  pickPluginSourceDirectory: () => ipcRenderer.invoke('pi:pick-plugin-source-directory'),
  pickExtensionSource: (kind) => ipcRenderer.invoke('pi:pick-extension-source', { kind }),
  prepareExtensionInstall: (payload) => ipcRenderer.invoke('pi:extension-prepare', payload),
  checkExtensionUpdates: (payload) => ipcRenderer.invoke('pi:extensions-check-updates', payload),
  officialExtensions: (payload) => ipcRenderer.invoke('pi:official-extensions', payload),
  prepareOfficialExtension: (id) => ipcRenderer.invoke('pi:official-extension-prepare', { id }),
  setOfficialExtensionAutoUpdate: (payload) => ipcRenderer.invoke('pi:official-extension-auto-update', payload),
  refreshExtensionInstall: (token) => ipcRenderer.invoke('pi:extension-install-refresh', { token }),
  disposeExtensionInstallRecovery: (token) => ipcRenderer.invoke('pi:extension-install-recovery-dispose', { token }),
  installExtension: (payload) => ipcRenderer.invoke('pi:extension-install', payload),
  disposeExtensionInstall: (token) => ipcRenderer.invoke('pi:extension-dispose', { token }),
  rollbackExtension: (payload) => ipcRenderer.invoke('pi:extension-rollback', payload),
  refreshExtensionMutation: (token) => ipcRenderer.invoke('pi:extension-mutation-refresh', { token }),
  disposeExtensionMutationRecovery: (token) => ipcRenderer.invoke('pi:extension-mutation-recovery-dispose', { token }),
  extensionPublisherTrust: () => ipcRenderer.invoke('pi:extension-publisher-trust'),
  revokeExtensionPublisherKey: (payload) => ipcRenderer.invoke('pi:extension-publisher-revoke', payload),
  setExtensionRegistryUrl: (url) => ipcRenderer.invoke('pi:extension-registry-set', { url }),
  refreshMcp: (cwd) => ipcRenderer.invoke('pi:mcp-refresh', cwd),
  removeMcp: (name, cwd) => ipcRenderer.invoke('pi:remove-mcp', name, cwd),
  removeSkill: (path, cwd) => ipcRenderer.invoke('pi:remove-skill', path, cwd),
  setSkillTrusted: (payload) => ipcRenderer.invoke('pi:skill-trust', payload),
  removeExtension: (payload) => ipcRenderer.invoke('pi:remove-extension', payload),
  extensionsSnapshot: (cwd) => ipcRenderer.invoke('pi:extensions-snapshot', cwd),
  reloadExtensions: (cwd) => ipcRenderer.invoke('pi:extensions-reload', cwd),
  setExtensionEnabled: (payload) => ipcRenderer.invoke('pi:extensions-enable', payload),
  setExtensionTrusted: (payload) => ipcRenderer.invoke('pi:extensions-trust', payload),
  extensionsUi: (cwd) => ipcRenderer.invoke('pi:extensions-ui', cwd),
  openExtensionDataView: (payload) => ipcRenderer.invoke('pi:extension-data-view-open', payload),
  closeExtensionDataView: (subscriptionId) => ipcRenderer.invoke('pi:extension-data-view-close', subscriptionId),
  invokeExtensionView: (payload) => ipcRenderer.invoke('pi:extension-view-invoke', payload),
  onExtensionPanelRequested: (listener) => {
    const handler = (_event, payload) => listener(payload);
    ipcRenderer.on('pi:extension-panel-requested', handler);
    return () => ipcRenderer.removeListener('pi:extension-panel-requested', handler);
  },
  onExtensionDataView: (listener) => {
    const handler = (_event, payload) => listener(payload);
    ipcRenderer.on('pi:extension-data-view', handler);
    return () => ipcRenderer.removeListener('pi:extension-data-view', handler);
  },
  runExtensionCommand: (payload) => ipcRenderer.invoke('pi:extensions-command', payload),
  onExtensionsChanged: (listener) => {
    const handler = () => listener();
    ipcRenderer.on('pi:extensions-changed', handler);
    return () => ipcRenderer.removeListener('pi:extensions-changed', handler);
  },
  removeCustomModel: (payload) => ipcRenderer.invoke('pi:remove-custom-model', payload),
  readClipboardText: () => ipcRenderer.invoke('pi:clipboard-read-text'),
  writeClipboardText: (text) => ipcRenderer.invoke('pi:clipboard-write-text', text),
  // ---- 主进程 → 渲染进程 的事件订阅（返回取消订阅函数）----
  onConfirmRequest: (listener) => { const handler = (_event, payload) => listener(payload); ipcRenderer.on('pi:confirm-request', handler); return () => ipcRenderer.removeListener('pi:confirm-request', handler); },
  onConfirmDismissed: (listener) => { const handler = (_event, id) => listener(id); ipcRenderer.on('pi:confirm-dismissed', handler); return () => ipcRenderer.removeListener('pi:confirm-dismissed', handler); },
  onOpenSettings: navigationEvent('pi:open-settings'),
  onOpenUpdate: navigationEvent('pi:open-update'),
  onUpdateState: (listener) => {
    const handler = (_event, payload) => listener(payload);
    ipcRenderer.on('pi:update-state', handler);
    return () => ipcRenderer.removeListener('pi:update-state', handler);
  },
  onOpenMain: navigationEvent('pi:open-main'),
  onOpenSession: navigationEvent('pi:open-session'),
  onRuntimeRefresh: (listener) => {
    const handler = (_event, payload) => listener(payload);
    ipcRenderer.on('pi:runtime-refresh', handler);
    return () => ipcRenderer.removeListener('pi:runtime-refresh', handler);
  },
  setModel: (modelRef, cwd) => ipcRenderer.invoke('pi:set-model', modelRef, cwd),
  setDefaultModel: (modelRef, cwd) => ipcRenderer.invoke('pi:set-default-model', modelRef, cwd),
  setThinkingLevel: (payload) => ipcRenderer.invoke('pi:set-thinking-level', payload),
  setDefaultThinkingLevel: (payload) => ipcRenderer.invoke('pi:set-default-thinking-level', payload),
  onConversationListChanged: (listener) => { const handler = () => listener(); ipcRenderer.on('pi:conversation-list-changed', handler); return () => ipcRenderer.removeListener('pi:conversation-list-changed', handler); },
  onConversationEvent: (listener) => {
    const handler = (_event, payload) => listener(payload);
    ipcRenderer.on('pi:conversation-event', handler);
    return () => ipcRenderer.removeListener('pi:conversation-event', handler);
  },
  // ---- 远程控制（手机 / 异地端 → 本机 Weave）----
  remoteControlState: () => ipcRenderer.invoke('pi:remote-control-state'),
  remoteControlSetConfig: (patch) => ipcRenderer.invoke('pi:remote-control-set-config', patch),
  remoteControlTestRelay: (origin) => ipcRenderer.invoke('pi:remote-control-test-relay', origin),
  remoteControlStartPairing: (opts) => ipcRenderer.invoke('pi:remote-control-start-pairing', opts),
  remoteControlCancelPairing: (pairingId) => ipcRenderer.invoke('pi:remote-control-cancel-pairing', pairingId),
  remoteControlDecidePairing: (payload) => ipcRenderer.invoke('pi:remote-control-decide-pairing', payload),
  remoteControlListDevices: () => ipcRenderer.invoke('pi:remote-control-list-devices'),
  remoteControlUpdateDevice: (payload) => ipcRenderer.invoke('pi:remote-control-update-device', payload),
  remoteControlRevokeDevice: (id) => ipcRenderer.invoke('pi:remote-control-revoke-device', id),
  remoteControlRevokeAll: () => ipcRenderer.invoke('pi:remote-control-revoke-all'),
  remoteControlListAudit: (opts) => ipcRenderer.invoke('pi:remote-control-list-audit', opts),
  remoteControlResetHostIdentity: () => ipcRenderer.invoke('pi:remote-control-reset-host-identity'),
  onRemoteControlEvent: (listener) => {
    const handler = (_event, payload) => listener(payload);
    ipcRenderer.on('pi:remote-control-event', handler);
    return () => ipcRenderer.removeListener('pi:remote-control-event', handler);
  },
  // ---- 语音听写（Speech-to-Text Dictation）----
  speechState: (payload) => ipcRenderer.invoke('pi:speech-state', payload),
  speechSaveSettings: (payload) => ipcRenderer.invoke('pi:speech-save-settings', payload),
  speechVocabAdd: (payload) => ipcRenderer.invoke('pi:speech-vocab-add', payload),
  speechVocabUpdate: (payload) => ipcRenderer.invoke('pi:speech-vocab-update', payload),
  speechVocabDelete: (payload) => ipcRenderer.invoke('pi:speech-vocab-delete', payload),
  speechVocabExport: (payload) => ipcRenderer.invoke('pi:speech-vocab-export', payload),
  speechPermissionStatus: () => ipcRenderer.invoke('pi:speech-permission-status'),
  speechPermissionRequest: () => ipcRenderer.invoke('pi:speech-permission-request'),
  speechPermissionOpenSettings: () => ipcRenderer.invoke('pi:speech-permission-open-settings'),
  speechCloudTest: (payload) => ipcRenderer.invoke('pi:speech-cloud-test', payload),
  speechLocalDownload: (payload) => ipcRenderer.invoke('pi:speech-local-download', payload),
  speechLocalCancel: (payload) => ipcRenderer.invoke('pi:speech-local-cancel', payload),
  speechLocalDelete: (payload) => ipcRenderer.invoke('pi:speech-local-delete', payload),
  speechSessionStart: (payload) => ipcRenderer.invoke('pi:speech-session-start', payload),
  speechSessionChunk: (payload) => ipcRenderer.invoke('pi:speech-session-chunk', payload),
  speechSessionFinish: (payload) => ipcRenderer.invoke('pi:speech-session-finish', payload),
  speechSkipCleanup: () => ipcRenderer.invoke('pi:speech-skip-cleanup'),
  speechSessionCancel: (payload) => ipcRenderer.invoke('pi:speech-session-cancel', payload),
  onSpeechEvent: (listener) => {
    const handler = (_event, payload) => listener(payload);
    ipcRenderer.on('pi:speech-event', handler);
    return () => ipcRenderer.removeListener('pi:speech-event', handler);
  },
});

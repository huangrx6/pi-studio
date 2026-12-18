/**
 * `window.piApi` 的全局类型声明（渲染进程 ↔ Electron 主进程的唯一契约）。
 *
 * 实现位于 electron/preload/index.cjs：它用 contextBridge 白名单暴露方法，每个方法
 * 对应一个 ipcRenderer.invoke 通道；事件类方法（onXxx）注册 ipcRenderer.on
 * 监听并返回取消订阅函数，调用方必须在 effect cleanup 中调用，避免重复累积。
 *
 * 约定：invoke 方法失败会 reject（错误信息通常直接可展示）；事件回调是推模式，
 * 渲染进程需自行按 sessionId / requestId 过滤。本文件只声明类型，不产生运行时代码。
 */

export type SecretUsage = { kind: 'provider' | 'env' | 'headers'; id: string; field: string };
export type CredentialMigrationPreview = {
  revision: string;
  items: Array<SecretUsage & { index: number; name: string; recommended: boolean; reuse: boolean }>;
  skipped: number;
};
export type SecretSummary = {
  name: string;
  updatedAt: number;
  uses?: SecretUsage[];
};
import type { BrowserBatchStatus, BrowserBatchTimelineSnapshot } from './browser-timeline';
import type { FileContentResults, FileSearchOptions, PiWorkspace } from './workspace';
import type { ProviderQuotaConfig, ProviderQuotaSnapshot, QuotaFieldSuggestion, QuotaMetric, QuotaPreviewInput } from './provider-quota';
import type { CommittedProjection, MutationProjection } from './mutation-types';
import type { ExtensionInstallResult, ExtensionMutationResult } from './extension-types';
import type { ChatAttachment, ChatMessage, ComposerAttachment, ComposerCapability, ComposerCommand, ComposerFile, RequestTrace, TurnDiff, UploadedAttachment } from './chat-types';
import type { ConcreteThinkingLevel, EngineModelCatalog, ModelCatalog, ModelSelection, ThinkingLevel } from './model-types';
import type {
  AgentToolCatalog,
  AgentToolProfilePatch,
  AgentToolSelection,
  TemporaryCapabilitiesSnapshot,
  ToolProfilesSnapshot,
} from './agent-tool-types';
import type { ManagedWorktree, SubagentBudgetSnapshot, SubagentChild, SubagentConfig, SubagentProfile, SubagentProfileResources, SubagentSettingsSnapshot, SubagentTranscript } from './subagent-types';
import type { NetworkSettings, NetworkRoute, NetworkTestResult } from './network-types';
import type { DeviceStorageCleanupResult, DeviceStorageSnapshot } from './device-storage';
import type {
  LogClearResult,
  LogExportPreview,
  LogExportResult,
  LogPushEvent,
  LogQueryParams,
  LogQueryResult,
  LogSettingsPatch,
  LogStatusSummary,
  RendererLogReportPayload,
  RendererLogReportResult,
} from './log-types';
import type {
  HarnessProfileDraft,
  HarnessSettingsSnapshot,
  RuntimePolicy,
} from './harness-types';
import type {
  ConversationEvent,
  ConversationEditInput,
  ConversationEditResult,
  ConversationOutline,
  ConversationSearchResult,
  ConversationPage,
  ConversationPageCursor,
  ConversationPosition,
  ConversationSnapshot,
  ConversationSubmitInput,
  ConversationSubmitResult,
  ConversationSummary,
  ConversationTaskGraph,
  LongTaskState,
} from './durable-types';
import type { BackgroundMedia } from '../shared/lib/preferences';
import type { FilePreviewResult } from './file-preview-types';
import type { UpdateSnapshot } from './update-types';
import type { RuntimeRefreshSnapshot, StudioRuntimeVersions } from './runtime-types';
import type { GitAction, GitBranches, GitCheckout, GitHead, GitReadParams, GitReadResult, GitRepository, GitWorkspaceStatus, WorktreeInputs, WorktreeResults } from './git-types';
import type {
  RuntimeServiceScanMode,
  RuntimeServiceSnapshot,
  RuntimeServiceStopResult,
  TerminalEvent,
  TerminalSessionSnapshot,
} from './runtime-panel-types';
import type {
  BillingMode,
  EffectiveModelPricing,
  ModelPricingConfig,
  RequestEventDetailResponse,
  RequestEventFilterOptions,
  RequestEventRecordedNotice,
  RequestEventsPage,
  RequestEventsQuery,
  TurnRequestsResponse,
  UsageAnalyticsSnapshot,
  UsageCurrency,
  UsageCurrencySettings,
  UsageModelMix,
  UsageProjectScope,
} from './usage-types';
import type {
  ExtensionCommandResult,
  ExtensionDataViewEvent,
  ExtensionDataViewOpenRequest,
  ExtensionDataViewOpenResult,
  ExtensionHostSnapshot,
  ExtensionInstallPreview,
  ExtensionInstallScope,
  ExtensionUpdateCheckSnapshot,
  ExtensionUiSnapshot,
  ConversationExtensionUiPreferences,
} from './extension-types';
import type {
  RemoteHost,
  RemoteHostInput,
  RemoteHostProbeResponse,
  RemotePlacementActionResult,
  RemotePlacementAdjudicationDecision,
  RemotePlacementLaunchInput,
  RemotePlacementLogsResult,
  RemotePlacementSummary,
  RemoteTunnel,
  RemoteTunnelInput,
  RemoteTunnelStartResult,
  RemoteWorkspace,
  RemoteWorkspaceInput,
  RemoteWorkspaceListDirResult,
  RemoteWorkspaceReadFileResult,
  RemoteWorkspaceWriteFileResult,
  SshConfigImportCandidate,
  SshConfigImportPreview,
} from './remote-hosts';
import type {
  PermissionConfirmRequest,
  PermissionConfirmResponse,
  PermissionEvaluation,
  PermissionPolicy,
  PermissionPolicyState,
  PermissionProfilePatch,
  PermissionProfilesSnapshot,
  PermissionScope,
} from './permission-types';

export type McpConnectionTestResult = {
  ok: boolean;
  durationMs: number;
  instructions: string;
  capabilities: { tools: boolean; resources: boolean; prompts: boolean };
  tools: Array<{
    name: string;
    title: string;
    description: string;
    argumentCount: number;
    requiredCount: number;
    exposure: string;
  }>;
  resources: Array<{ uri: string; name: string; mimeType: string }>;
  prompts: Array<{ name: string; description: string }>;
  stderr: string;
};

export type SkillSource = {
  id: string;
  name: string;
  type: 'directory' | 'registry' | 'github';
  location: string;
  enabled: boolean;
  lastSyncedAt?: number;
  itemCount: number;
  lastError: string;
  createdAt: number;
  updatedAt: number;
};

export type SkillCatalogItem = {
  id: string;
  listingId: string;
  sourceId: string;
  sourceName: string;
  sourceType: 'directory' | 'registry' | 'github';
  name: string;
  description: string;
  version: string;
  invocation: 'automatic' | 'explicit';
  repository: string;
  homepage: string;
  resourceCount?: number;
  totalBytes?: number;
  promptTokens: number;
  installed: boolean;
  installedVersion?: string;
  installedPath?: string;
  updateAvailable: boolean;
};

export type SkillHubSnapshot = {
  refreshedAt: number;
  sources: SkillSource[];
  catalogs: Array<{
    source: SkillSource;
    items: SkillCatalogItem[];
    diagnostics: Array<{ path: string; message: string }>;
  }>;
};

export type SkillInstallPreview = {
  token: string;
  sourceId: string;
  listingId: string;
  sourceName: string;
  sourceType: 'directory' | 'registry' | 'github';
  /** user = Weave 应用目录，shared = ~/.agents/skills，project = 工作区 .weave/skills（开发模式 .weave-dev/skills）。 */
  scope: 'user' | 'shared' | 'project';
  requiresTrust: boolean;
  alreadyInstalled?: boolean;
  canUpdate: boolean;
  installedVersion: string;
  name: string;
  description: string;
  version: string;
  invocation: 'automatic' | 'explicit';
  resourceCount: number;
  totalBytes: number;
  promptTokens: number;
  files: Array<{ path: string; size: number }>;
  sha256: string;
};

/** 侧边栏里的会话摘要（不含消息正文）。 */
interface PiSessionSummary {
  /** 会话 id，所有会话级 IPC 的主键。 */
  id: string;
  /** 所属工作区绝对路径。 */
  cwd: string;
  /** 会话标题（取首条用户消息或用户重命名）。 */
  title: string;
  /** 最后更新时间戳（毫秒）。 */
  updatedAt: number;
  /** 消息数量，用于侧边栏展示。 */
  messageCount: number;
  /** 是否置顶；置顶会话排在列表前部。 */
  pinned?: boolean;
  /** 是否已归档；归档会话从默认列表隐藏。 */
  archived?: boolean;
  /** 工作项类型；旧会话缺省为普通对话。 */
  kind?: 'conversation' | 'durable';
  /** 主进程当前是否仍有该会话的 Durable 任务在运行。 */
  running?: boolean;
}

/** 打开会话时返回的完整详情。 */
interface PiDetail {
  /** 会话 id。 */
  id: string;
  /** 会话所属工作区路径。 */
  cwd: string;
  /** 会话标题。 */
  title: string;
  /** 工作项类型；旧会话缺省为普通对话。 */
  kind?: 'conversation' | 'durable';
  /** 完整消息历史（含 toolResult）。 */
  messages: ChatMessage[];
  /** 该会话自己的模型与推理等级（会话级，不跟随全局）。 */
  model?: ModelSelection;
  /** 已持久化的每轮 Git 变更（按轮次结束时间配对）。 */
  turnDiffs?: TurnDiff[];
  /** 是否还有更早的历史消息未加载。 */
  hasMore?: boolean;
  /** 当前窗口第一条消息在完整 transcript 中的绝对序号。 */
  messageStart?: number;
  /** 完整 transcript 的消息总数（不是当前窗口长度）。 */
  totalMessages?: number;
  running?: boolean;
  compacting?: boolean;
  requestId?: string;
}

/** 右侧对话大纲中的一条用户提问（轻量，不含消息正文对象）。 */
interface PiSessionOutlineItem {
  /** 在完整 transcript 中的绝对消息序号，作为稳定 DOM 锚点。 */
  sourceIndex: number;
  /** 压缩空白后的纯文本。 */
  text: string;
  timestamp?: number;
}

interface PiSessionOutline {
  id: string;
  items: PiSessionOutlineItem[];
  /** 完整 transcript 的消息总数。 */
  totalMessages: number;
}

/** 设置面板一次性读取的快照，覆盖模型、来源、MCP、技能、扩展等配置。 */

export type StudioPluginSummary = {
  id: string;
  name: string;
  version: string;
  publisher: string;
  description: string;
  icon: string;
  iconDataUrl?: string;
  category: string;
  homepage: string;
  sourcePath: string;
  installPath: string;
  provides: {
    mcp?: Array<{ name: string; transport?: string; description?: string }>;
    skills?: Array<{ path: string; name?: string; description?: string }>;
    cli?: Array<{ id: string; name: string; kind?: string; description?: string; pathEnv?: boolean; commands?: Array<{ summary?: string; example?: string }> }>;
    extension?: {
      path: string;
      id?: string;
      name?: string;
      description?: string;
      tools?: string[];
      toolDetails?: Array<{ name: string; description?: string }>;
      panels?: Array<{ id: string; title: string; description?: string; slot?: string; scope?: string }>;
      commands?: Array<{ id: string; title: string; description?: string; placement?: string }>;
    } | null;
  };
  enabled: boolean;
  contentHash: string;
  installedAt: number;
  updatedAt: number;
};

export type PluginMarketSource = {
  id: string;
  name: string;
  type: 'official' | 'registry' | 'directory';
  location: string;
  enabled: boolean;
  builtin?: boolean;
};

export type PluginMarketItem = {
  id: string;
  name: string;
  publisher: string;
  summary: string;
  description: string;
  category: string;
  icon: string;
  iconDataUrl?: string;
  media?: {
    art?: { dark: string; light: string };
    image?: { dark: string; light: string };
    alt?: string;
    example?: string;
  };
  homepage: string;
  repository: string;
  keywords: string[];
  provides: {
    mcp: number;
    skills: number;
    cli: number;
    extension: boolean;
    mcpNames?: string[];
    skillNames?: string[];
    cliNames?: string[];
    mcpDetails?: Array<{ name: string; description?: string }>;
    skillDetails?: Array<{ path: string; name?: string; description?: string }>;
    cliDetails?: Array<{ id: string; name: string; description?: string; commands?: Array<{ summary?: string; example?: string }> }>;
    extensionDetails?: {
      path: string;
      id?: string;
      name?: string;
      description?: string;
      tools?: string[];
      toolDetails?: Array<{ name: string; description?: string }>;
      panels?: Array<{ id: string; title: string; description?: string; slot?: string; scope?: string }>;
      commands?: Array<{ id: string; title: string; description?: string; placement?: string }>;
    } | null;
  };
  versions: Array<{
    version: string;
    packagePath?: string;
    download?: string;
    sha256?: string;
    size?: number;
    publishedAt?: string;
  }>;
  latestVersion: string;
  sourceId: string;
  sourceName: string;
  sourceType: string;
  installed: boolean;
  installedVersion: string | null;
  installedEnabled: boolean | null;
  updateAvailable: boolean;
};

export type PluginMarketSnapshot = {
  expiresAt: number;
  sources: PluginMarketSource[];
  catalogs: Array<{
    source: PluginMarketSource;
    count: number;
    name?: string;
    updatedAt?: string;
    diagnostics?: Array<{ path: string; message: string }>;
    error: string;
    plugins: PluginMarketItem[];
  }>;
  plugins: PluginMarketItem[];
  categories: string[];
  errors: Array<{ sourceId: string; message: string }>;
  query: string;
  category: string;
  sourceId: string;
  updatedAt: number;
};

export type PluginInstallPreview = {
  token: string;
  sourceKind: string;
  source: string;
  id: string;
  name: string;
  version: string;
  publisher: string;
  description: string;
  category: string;
  icon: string;
  iconDataUrl?: string;
  contentHash: string;
  provides: StudioPluginSummary['provides'];
  existingVersion: string | null;
  upgrade: boolean;
  alreadyInstalled: boolean;
  collisions: Array<{ kind: string; name: string; origin?: string; ownerPluginId?: string }>;
  canInstall: boolean;
  requiresExecutionReview?: boolean;
};

export interface SettingsSnapshot {
  /** 用户手动添加的模型。 */
  customModels: Array<{ providerId: string; modelId: string; name: string; contextWindow?: number; maxTokens?: number; supportsImages: boolean; reasoning: boolean; thinkingSource?: import('./model-types').ThinkingSource; thinkingLevels?: ConcreteThinkingLevel[]; enabled?: boolean; origin?: 'configured' | 'override' }>;
  /** 模型来源列表。 */
  providers: Array<{ id: string; name: string; mode: string; authConfigured?: boolean; quotaEnabled?: boolean; envName?: string; envAvailable?: boolean; icon?: string; models: number; mediaModelCount?: number; modelsUrl?: string; enabled: boolean; builtin: boolean }>;
  /** MCP 服务器列表。 */
  mcp: Array<{
    name: string;
    transport: string;
    enabled: boolean;
    target: string;
    cwd: string;
    description: string;
    exposure: 'direct' | 'deferred' | 'hidden';
    toolExposure: Record<string, 'direct' | 'deferred' | 'hidden'>;
    timeoutSeconds: number;
    envKeys: string[];
    headerKeys: string[];
    ownerPluginId: string;
    origin: 'plugin' | 'user' | 'builtin';
    managed: boolean;
    userOverride: boolean;
    oauthConnected: boolean;
    connected: boolean;
    toolCount: number;
    error: string;
    stderr: string;
    tools: Array<{ name: string; originalName: string; description: string; exposure: 'direct' | 'deferred' | 'hidden'; enabled: boolean }>;
  }>;
  /** 已安装插件包。 */
  plugins: StudioPluginSummary[];
  /** 已安装技能。 */
  skills: Array<{
    name: string;
    description: string;
    path: string;
    baseDir: string;
    scope: 'user' | 'project';
    origin: 'studio' | 'agents' | 'plugin';
    finderAliasPath?: string;
    ownerPluginId?: string;
    managed?: boolean;
    userOverride?: boolean;
    bytes: number;
    version: string;
    promptTokens: number;
    resourceCount: number;
    totalBytes: number;
    fingerprint: string;
    trusted: boolean;
    trustChanged: boolean;
    available: boolean;
    disableModelInvocation: boolean;
    warnings: string[];
  }>;
  skillErrors: Array<{ path: string; message: string }>;
  skillSources: SkillSource[];
  /** 已安装扩展。 */
  extensions: ExtensionHostSnapshot['extensions'];
  officialExtensions: import('./extension-types').OfficialExtensionCatalogItem[];
  extensionErrors: ExtensionHostSnapshot['errors'];
  extensionApiVersion: number;
  extensionRegistryUrl: string;
  /** 当前启用的模型 id。 */
  enabledModels: string[];
  /** Weave 的智能体工具白名单。 */
  agentTools: AgentToolSelection;
  /** 多方案工具配置（项目线程/工作区/临时对话）。 */
  toolProfiles: ToolProfilesSnapshot;
  /** 多方案权限策略配置（项目线程/工作区/临时对话）。 */
  permissionProfiles: PermissionProfilesSnapshot;
  /** 当前临时对话可用能力快照。 */
  temporaryCapabilities?: TemporaryCapabilitiesSnapshot;
  /** 当前工作区生效的 Harness 配置与全部可切换 profile。 */
  harness: HarnessSettingsSnapshot;
  /** Studio 的 SQLite 数据库与私有资源目录。 */
  storagePath: string;
  runtimeVersions: StudioRuntimeVersions;
  databasePath: string;
  attachmentsPath: string;
  backupsPath: string;
  skillsPath: string;
  agentsSkillsPath: string;
  projectSkillsPath: string;
  projectAgentsSkillsPath: string;
  extensionsPath: string;
  projectExtensionsPath: string;
  /** 当前模型与推理等级。 */
  model: ModelSelection;
  /** 保存配置后，主进程热更新会话运行时的结果。 */
  runtimeRefresh?: RuntimeRefreshSnapshot;
}

/** Refreshed catalog and settings from the same explicit workspace request. */
export interface ModelResourceSnapshot {
  settings: SettingsSnapshot;
  models: ModelCatalog;
}

/** Native menu-bar integration exposed by the main process. */
interface MenuBarSettings {
  available: boolean;
  enabled: boolean;
  platform: string;
}

/**
 * Native window chrome state. Native fullscreen also hides the macOS traffic
 * lights, so the shell stops reserving their gutter.
 */
interface NativeWindowState {
  fullscreen: boolean;
}

type BrowserMediaPermissions = {
  camera: boolean;
  microphone: boolean;
  notifications: boolean;
  clipboard: boolean;
  geolocation: boolean;
  fullscreen: boolean;
};

type BrowserProfile = {
  id: string;
  name: string;
  partition: string;
  builtIn?: boolean;
};

type BrowserPreferences = {
  agentControlEnabled: boolean;
  defaultHomepage?: string;
  defaultSearchEngine?: 'google' | 'bing' | 'baidu' | 'duckduckgo' | 'off' | string;
  defaultZoom?: number;
  memorySaverEnabled?: boolean;
  memorySaverIdleHours?: number;
  browserAppearance?: 'system' | 'light' | 'dark' | string;
  showFullUrl: boolean;
  webLinkOpenTarget: 'workbench' | 'system' | string;
  localLinkOpenTarget: 'workbench' | 'system' | string;
  openLinksInBackground?: boolean;
  linkOpenInstructAgent?: boolean;
  linkOpenBlockExternal?: boolean;
  mediaPermissions?: BrowserMediaPermissions;
  profileMode?: 'shared' | 'workspace' | string;
  activeProfileId?: string;
  profiles?: BrowserProfile[];
  requireBiometricForPasswords?: boolean;
  extensionsEnabled?: boolean;
  annotatedScreenshots: 'always' | 'never' | string;
  askDownloadPath: boolean;
  downloadDirectory: string;
  evaluateEnabled: boolean;
  cdpEnabled: boolean;
  externalChromeEnabled: boolean;
  externalChromeEndpoint: string;
  defaultDownloadDirectory?: string;
  biometricSupported?: boolean;
  biometricLabel?: string;
};

type DesktopAllowApp = {
  id: string;
  name: string;
  bundleId?: string;
  path?: string;
  icon?: string;
  blocked?: boolean;
  running?: boolean;
};

type DesktopActivityEntry = {
  id: string;
  at: number;
  tool: string;
  ok: boolean;
  code?: string;
  appName?: string;
  bundleId?: string;
  windowId?: number | null;
  title?: string;
  detail?: string;
};

type DesktopPermissionStatus = {
  platform: string;
  supported: boolean;
  screenRecording: string;
  accessibility: boolean;
  keyboardInput?: 'unverified' | 'available' | 'denied';
  ready: boolean;
  message?: string;
};

type DesktopControlPreferences = {
  enabled: boolean;
  allowAnyApp: boolean;
  alwaysAllow: DesktopAllowApp[];
};

type DesktopControlStatus = DesktopControlPreferences & {
  alwaysAllowCount: number;
  permission: DesktopPermissionStatus;
  platform: string;
  supported: boolean;
  ready: boolean;
  self?: { name?: string; bundleId?: string; path?: string };
  activity?: DesktopActivityEntry[];
};

declare global {
  interface Window {
    /**
     * 预加载脚本注入的主进程 API。
     * 所有 invoke 方法都是异步的；事件订阅方法返回取消订阅函数。
     */
    toolWindowApi: {
      finishHide(id: string): Promise<void>;
      stageAnchor(rect: { x: number; y: number; width: number; height: number }): Promise<void>;
      stageFrozen(): Promise<void>;
      onStageFreeze(listener: (dataUrl: string | null) => void): () => void;
      popupMenu?(payload: {
        x?: number;
        y?: number;
        items: import('./tool-window').ToolWindowNativeMenuItem[];
      }): Promise<{ clickedId: string | null }>;
      state(): Promise<import('./tool-window').ToolWindowState>;
      onState(listener: (state: import('./tool-window').ToolWindowState) => void): () => void;
      command(owner: string, command: import('./tool-window').ToolWindowCommand): Promise<void>;
    };
    piApi: {
      setToolWindowAnchor(rect: { x: number; y: number; width: number; height: number }): Promise<void>;
      hideToolWindow(options?: { overlayOnly?: boolean }): Promise<void>;
      toggleToolWindow(): Promise<void>;
      setToolWindowShortcuts(shortcuts: Record<string, string>): Promise<void>;
      toolWindowVisible(): Promise<boolean>;
      onToolWindowVisibility(listener: (visible: boolean, overlayVisible: boolean) => void): () => void;
      floatingWorkspaceSettings(): Promise<import('./tool-window').FloatingWorkspacePreferences>;
      floatingWorkspaceSetSettings(
        patch: Partial<import('./tool-window').FloatingWorkspacePreferences>,
      ): Promise<import('./tool-window').FloatingWorkspacePreferences>;
      floatingWorkspacePickDirectory(): Promise<{
        cancelled: boolean;
        path?: string;
        preferences: import('./tool-window').FloatingWorkspacePreferences;
      }>;
      floatingWorkspaceResetPlacement(): Promise<{ ok: boolean }>;
      onFloatingWorkspaceChanged(
        listener: (preferences: import('./tool-window').FloatingWorkspacePreferences) => void,
      ): () => void;
      onQuitConfirmRequest(listener: (request: import('./tool-window').QuitConfirmRequest) => void): () => void;
      respondQuitConfirm(payload: { requestId: string; action: import('./tool-window').QuitConfirmAction }): Promise<void>;
      notificationsSnapshot?(): Promise<import('./notifications').NotificationsSnapshot>;
      notificationsSetSettings?(
        patch: Partial<import('./notifications').NotificationPreferences>,
      ): Promise<{
        preferences: import('./notifications').NotificationPreferences;
        status: import('./notifications').NotificationDeliveryStatus;
      }>;
      notificationsTest?(kind?: 'completed' | 'input'): Promise<{
        delivered: boolean;
        reason: string;
        status: import('./notifications').NotificationDeliveryStatus;
      }>;
      notificationsPreviewSound?(soundId: string): Promise<{ played: boolean }>;
      notificationsOpenSystemSettings?(): Promise<{ opened: boolean }>;
      notificationsClearHistory?(): Promise<{ ok: boolean }>;
      notificationsMarkAllRead?(): Promise<{ ok: boolean }>;
      notificationsNavigate?(route: import('./notifications').NotificationRoute, itemId?: string): Promise<{ ok: boolean }>;
      setNotificationActiveContext?(ctx: {
        conversationId?: string;
        cwd?: string;
        terminalId?: string;
        section?: string;
        toolWindowVisible?: boolean;
        toolWindowMode?: string;
      }): void;
      reportTerminalBell?(payload: {
        terminalId?: string;
        title?: string;
        cwd?: string;
        focused?: boolean;
        hostId?: string;
      }): void;
      reportBrowserTabsState?(payload: {
        totalTabs: number;
        hiddenLoadedTabs: number;
        memorySaverEnabled: boolean;
      }): void;
      onNotificationsChanged?(
        listener: (preferences: import('./notifications').NotificationPreferences) => void,
      ): () => void;
      onNotificationsHistoryChanged?(
        listener: (items: import('./notifications').NotificationHistoryItem[]) => void,
      ): () => void;
      onNotificationsStatusChanged?(
        listener: (status: import('./notifications').NotificationDeliveryStatus) => void,
      ): () => void;
      onNotificationNavigate?(
        listener: (route: import('./notifications').NotificationRoute) => void,
      ): () => void;
      setToolWindowContext(context: import('./tool-window').ToolWindowContext): Promise<void>;
      openToolWindow(request?: import('./tool-window').ToolWindowRequest): Promise<void>;
      onToolWindowAction(listener: (action: import('./tool-window').ToolWindowAction & { ownerKey: string }) => void): () => void;
      networkSettings(): Promise<NetworkSettings>;
      saveNetworkSettings(settings: NetworkSettings): Promise<NetworkSettings>;
      detectNetworkProxy(settings: NetworkSettings): Promise<NetworkRoute>;
      testNetworkConnection(settings: NetworkSettings): Promise<NetworkTestResult>;
      /** 主进程的平台标识（process.platform），渲染层不再靠 navigator 猜。 */
      readonly platform: 'darwin' | 'win32' | 'linux' | string;
      readonly projectDataDir?: string;
      // ---- 主题、状态与会话 ----
      /** 切换原生窗口、应用图标、菜单栏与全局组件圆角。 */
      setAppearance(
        theme: 'light' | 'dark' | 'system',
        palette: import('../shared/lib/preferences').PalettePreference,
        radiusStyle: import('../shared/lib/preferences').RadiusStyle,
        visualStyle?: import('../shared/lib/preferences').VisualStyle,
      ): Promise<void>;
      setWindowZoom?(factor: number): Promise<{ zoomFactor: number }>;
      /** Read the native window chrome state used by the shell layout. */
      windowState(): Promise<NativeWindowState>;
      deviceStorage(): Promise<DeviceStorageSnapshot>;
      deviceStorageLocation(id: string, action: 'open' | 'copy'): Promise<void>;
      deviceStorageCleanup(): Promise<DeviceStorageCleanupResult>;
      /** Follow native fullscreen changes; returns an unsubscribe function. */
      onWindowState(listener: (state: NativeWindowState) => void): () => void;
      /** Read the current updater snapshot. */
      updateState(): Promise<UpdateSnapshot>;
      /** Check the latest public GitHub Release. */
      checkForUpdates(options?: { interactive?: boolean }): Promise<UpdateSnapshot>;
      /** Download the currently available release. */
      downloadUpdate(): Promise<UpdateSnapshot>;
      /** Restart and install a downloaded release. */
      installUpdate(): Promise<{ started: boolean }>;
      /** Read the persisted menu-bar visibility preference. */
      menuBarSettings(): Promise<MenuBarSettings>;
      /** Show or remove the native menu-bar status item. */
      setMenuBarVisible(enabled: boolean): Promise<MenuBarSettings>;
      /** Mark one completed result as seen after its conversation is actually visible. */
      markMenuBarSessionSeen?(id: string): void;
      /** 打开系统文件选择器，并把图片或视频复制到应用私有背景目录。 */
      chooseBackgroundMedia(payload?: { replaceUrl?: string }): Promise<BackgroundMedia | null>;
      /** 删除应用私有背景目录中的媒体文件；无效地址会被安全忽略。 */
      removeBackgroundMedia(url: string): Promise<{ removed: boolean }>;
      /** 读取 Studio SQLite 中的工具批准方式。 */
      modeGet(payload?: { cwd?: string; sessionId?: string }): Promise<PermissionPolicyState>;
      /** 切换批准方式；Durable 权限 hook 在下一次工具调用前热读取。 */
      modeSet(payload: {
        mode: PermissionPolicyState['mode'];
        scope?: PermissionScope;
        cwd?: string;
        sessionId?: string;
      }): Promise<PermissionPolicyState & { applied: boolean }>;
      /** 读取按作用域继承后的完整权限策略。 */
      permissionPolicyGet(payload?: { cwd?: string; sessionId?: string }): Promise<PermissionPolicyState>;
      /** 保存一个完整作用域的声明式策略。 */
      permissionPolicySet(payload: {
        scope: PermissionScope;
        cwd?: string;
        sessionId?: string;
        policy: PermissionPolicy;
      }): Promise<PermissionPolicyState>;
      /** 删除工作区或会话覆盖，恢复为继承更宽作用域；user 重置为 smart。 */
      permissionPolicyReset(payload: {
        scope: PermissionScope;
        cwd?: string;
        sessionId?: string;
      }): Promise<PermissionPolicyState>;
      /** 用与运行时完全相同的规则引擎预览一次工具调用。 */
      permissionEvaluate(payload: {
        scope: PermissionScope;
        cwd?: string;
        sessionId?: string;
        policy: PermissionPolicy;
        call: { name: string; arguments?: Record<string, unknown> };
      }): Promise<PermissionEvaluation>;
      /** 读取权限策略方案列表及项目线程/工作区/临时对话绑定。 */
      permissionProfiles(cwd?: string): Promise<PermissionProfilesSnapshot>;
      /** 创建或保存一个权限策略方案。 */
      savePermissionProfile(payload: {
        cwd?: string;
        mode?: 'create' | 'edit';
        profile: PermissionProfilePatch;
      }): Promise<PermissionProfilesSnapshot>;
      /** 将指定权限方案绑定到项目线程全局、当前工作区、继承或临时对话。 */
      selectPermissionProfile(payload: {
        cwd?: string;
        id: string;
        scope: 'global' | 'workspace' | 'inherit' | 'temporary';
      }): Promise<PermissionProfilesSnapshot>;
      /** 将内置权限方案重置为默认值。 */
      resetPermissionProfile(payload: { cwd?: string; id: string }): Promise<PermissionProfilesSnapshot>;
      /** 删除自定义权限方案，引用它的作用域自动回退。 */
      deletePermissionProfile(payload: { cwd?: string; id: string }): Promise<PermissionProfilesSnapshot>;
      /** 用指定权限策略对象直接预览一次工具调用结果（用于方案编辑器）。 */
      permissionEvaluateProfile(payload: {
        cwd?: string;
        policy: PermissionPolicy;
        call: { name: string; arguments?: Record<string, unknown> };
      }): Promise<PermissionEvaluation>;
      /** 扩展请求确认工具操作时触发；需要调用 confirmResponse 回传结果。 */
      onConfirmRequest(listener: (payload: PermissionConfirmRequest) => void): () => void;
      onConfirmDismissed(listener: (id: string) => void): () => void;
      /** 回传确认结果；超时或窗口关闭视为拒绝。 */
      confirmResponse(payload: PermissionConfirmResponse): void;
      /** 读取侧边栏工作区/会话列表、当前模型与工作目录。 */
      waitForStartup(): Promise<void>;
      workspaceReady(): void;
      saveExpandedProjects(keys: string[]): Promise<void>;
      state(cwd?: string): Promise<{ expandedProjects: string[]; workspaces: PiWorkspace[]; model: ModelSelection; cwd: string }>;
      /** 当前会话目录的 Git 分支、提交、改动和 worktree 状态。 */
      gitRepositories(cwd: string): Promise<GitRepository[]>;
      gitWorkspaceStatus(cwd?: string, repository?: string, mode?: 'summary'): Promise<GitWorkspaceStatus>;
      gitWorkspaceChanges(cwd: string, repository: string): Promise<import('./git-types').GitFile[]>;
      gitWorktree<K extends keyof WorktreeInputs>(cwd: string, input: { kind: K; repository?: string } & WorktreeInputs[K]): Promise<WorktreeResults[K]>;
      gitBranches(cwd: string, repository: string): Promise<GitBranches>;
      gitWorkspaceRead<K extends 'history' | 'detail' | 'diff'>(cwd: string, input: { kind: K; repository?: string } & GitReadParams[K]): Promise<GitReadResult[K]>;
      gitCheckout(cwd: string, input: GitCheckout): Promise<void>;
      gitRead<K extends keyof GitReadResult>(id: string, input: { kind: K; repository?: string } & GitReadParams[K]): Promise<GitReadResult[K]>;
      gitWrite(id: string, input: GitAction & GitHead & { repository?: string }): Promise<void>;
      /** 新建一条 Durable 会话；持久目标由 /goal 在同一会话中按需启用。 */
      createConversation(payload: {
        adoptDraftTools?: boolean;
        cwd: string;
        title?: string;
        goal?: string;
      }): Promise<ConversationPage>;
      /** 读取固定大小的历史窗口；around 按稳定 entry ID 直接返回目标前后的一窗。 */
      conversationPage(payload: {
        id: string;
        limit?: number;
        turnLimit?: number;
        cursor?: ConversationPageCursor;
        before?: ConversationPosition;
        after?: ConversationPosition;
        /** 直接读取目标附近；指定 turnLimit 时保留目标所在的完整轮次。 */
        around?: number;
      }): Promise<ConversationPage | undefined>;
      /** 获取完整提问大纲；仅用于导航，不参与消息窗口渲染。 */
      conversationOutline(id: string): Promise<ConversationOutline | undefined>;
      /** 搜索整段会话内容（含尚未加载进窗口的历史），返回条目 id 与片段。 */
      conversationSearch(payload: {
        id: string;
        query: string;
        limit?: number;
      }): Promise<ConversationSearchResult | undefined>;
      /** Full request snapshot; the page only carries summaries. */
      conversationRequestTrace(id: string, requestId: string): Promise<RequestTrace | undefined>;
      /** 获取会话当前运行、压缩和任务快照。 */
      conversationTodoHistory(options: { id: string; cursor?: number; limit?: number }): Promise<import('./chat-types').TodoHistoryPage>;
      conversationTodoHistoryDelete(options: { id: string; planId?: number }): Promise<{ deletedCount: number }>;
      conversationTodo(id: string): Promise<import('./chat-types').TodoDetails | undefined>;
      conversationSnapshot(id: string): Promise<ConversationSnapshot | undefined>;
      /** 订阅一条会话；返回与事件流同一一致性边界的初始快照。 */
      subscribeConversation(id: string): Promise<ConversationSnapshot>;
      unsubscribeConversation(id: string): Promise<{ ok: boolean }>;
      /** 提交输入。繁忙策略直接映射 Durable 的 steer / followUp / reject。 */
      conversationSubmit(payload: ConversationSubmitInput): Promise<ConversationSubmitResult>;
      /** 原位编辑一条用户消息，并重新生成该分支。 */
      conversationEdit(payload: ConversationEditInput): Promise<ConversationEditResult>;
      /** 从当前上下文断点继续回答，不新增用户消息。 */
      conversationContinue(payload: { id: string; requestId?: string }): Promise<ConversationSubmitResult>;
      /** 热切换模型与 thinking；繁忙时只影响下一请求。 */
      conversationConfigure(payload: {
        id: string;
        modelRef?: string;
        thinkingLevel?: ThinkingLevel;
      }): Promise<ModelSelection>;
      conversationInterrupt(id: string): Promise<{ ok: boolean }>;
      /** 手动压缩上下文：空闲时立即应用，运行中在下一个边界应用，不中断当前回合。 */
      conversationCompact(payload: { id: string; instructions?: string }): Promise<{ ok: boolean; taskId: string }>;
      conversationAction(payload: {
        kind: 'workspace' | 'session';
        id: string;
        action:
          | 'rename'
          | 'remove'
          | 'pin'
          | 'archive'
          | 'fork'
          | 'remove-archived'
          | 'long-task-set'
          | 'long-task-edit'
          | 'long-task-complete'
          | 'long-task-clear'
          | 'long-task-pause'
          | 'long-task-resume';
        name?: string;
        sessionIds?: string[];
        entryId?: string;
        goal?: string;
        completionCriteria?: string;
        summary?: string;
      }): Promise<ConversationSummary | {
        ok: boolean;
        longTask?: LongTaskState;
        wasRunning?: boolean;
        started?: boolean;
        deletedSessionIds?: string[];
        pendingFileCleanups?: number;
      }>;
      conversationTaskGraph(id: string): Promise<ConversationTaskGraph>;
      /** 读取当前会话的子智能体总览，包含已完成记录与实时快照。 */
      sessionSubagents(id: string): Promise<SubagentChild[]>;
      /** 读取一个受信任子智能体 session 的只读 transcript。 */
      subagentTranscript(payload: { sessionId: string; childKey: string; limit?: number; cursor?: string }): Promise<SubagentTranscript>;
      /** 永久删除当前父会话中的一个子智能体及其独立上下文。 */
      deleteSubagent(payload: { sessionId: string; childKey: string }): Promise<{ ok: boolean; name: string; deletedConversations: number; pendingFileCleanups?: number }>;
      replySubagentSupervisor(payload: { sessionId: string; childKey: string; requestId: string; message: string }): Promise<{ ok: boolean; requestId: string; childKey: string; reporterTaskId: string }>;
      // ---- 聊天发送 ----
      // ---- 文件浏览 ----
      /** 列出工作区某目录下的条目。 */
      files(cwd: string, path: string): Promise<{ path: string; entries: Array<{ name: string; path: string; type: 'file' | 'directory'; size: number }> }>;
      /** 读取单个文件文本；binary 为 true 时 text 不可直接展示。 */
      file(cwd: string, path: string): Promise<{ path: string; size: number; binary: boolean; text: string }>;
      /** 读取有大小上限、可直接交给统一预览组件的数据。 */
      filePreview(cwd: string, path: string): Promise<FilePreviewResult>;
      workspaceCode(request: import('./workspace').CodeQuery): Promise<import('./workspace').CodeQueryResult>;
      readLayout(owner: string, surface: 'center' | 'navigation' | 'inspector'): Promise<unknown>;
      writeLayout(owner: string, surface: 'center' | 'navigation' | 'inspector', value: object): Promise<void>;
      onFilesChanged(listener: (keys: string[]) => void): () => void;
      onWorkbenchRefresh?(listener: (event: {
        scope: 'all' | 'extensions' | 'files' | 'git' | 'sessions';
        extensionId?: string;
        sourceId?: string;
      }) => void): () => void;
      writeFile(payload: { cwd: string; path: string; text: string; expectedText: string }): Promise<{ ok: boolean; path: string; size: number }>;
      planList(): Promise<import('./plans').StudioPlan[]>;
      planWeek(boundaries: number[]): Promise<import('./plans').PlanWeek>;
      planHistory(cursor?: import('./plans').PlanCursor, planId?: string): Promise<import('./plans').PlanHistory>;
      planRunDetails(runId: string): Promise<import('./plans').PlanRunDetails>;
      planPreview(rule: import('./plans').PlanSchedule, id?: string): Promise<number | null>;
      planRiskPreview(input: Partial<import('./plans').PlanInput>): Promise<import('./plans').PlanRiskPreview>;
      planConfirmRisk(id: string, fingerprint?: string): Promise<{ id: string; fingerprint: string; policyVersion: number; status: string }>;
      planOpenArtifact(runId: string, targetPath?: string): Promise<boolean>;
      planPickDirectory(title?: string): Promise<string | undefined>;
      planChooseIcon?(): Promise<{ url: string; name: string; mime: string; bytes: number } | null>;
      planRemoveIcon?(url: string): Promise<{ removed: boolean }>;
      planSave(input: import('./plans').PlanInput): Promise<string>;
      planAction(action: import('./plans').PlanAction, id: string): Promise<void>;
      onPlansChanged(listener: () => void): () => void;
      // ---- Multi-Agent Workbench v2.0 (Threads + Shared Blackboard + Presets) ----
      teamThreadsList(cwd?: string, options?: { includeSettled?: boolean; parentThreadId?: string }): Promise<import('./team').TeamThread[]>;
      teamThreadGet(threadId: string): Promise<import('./team').TeamThreadDetail | null>;
      teamThreadCreate(cwd: string, input: import('./team').TeamThreadCreateInput): Promise<import('./team').TeamThread | { thread: import('./team').TeamThread; variants: import('./team').TeamThread[] }>;
      teamThreadUpdate(threadId: string, patch: Partial<import('./team').TeamThread>): Promise<import('./team').TeamThread>;
      teamThreadAutoTitle(threadId: string): Promise<{ ok: boolean; title: string; error?: string }>;
      teamThreadSetDeps(threadId: string, dependsOnIds: string[]): Promise<import('./team').TeamThread>;
      teamThreadSend(threadId: string, input: import('./team').TeamThreadMessage): Promise<{ mode: 'steered' | 'queued_steer' | 'dispatched'; event: import('./team').TeamThreadEvent; thread: import('./team').TeamThread }>;
      teamBoardWhiteboard(threadId: string, answerId: string): Promise<import('../features/team/whiteboard').WhiteboardSnapshot>;
      teamBoardSaveWhiteboard(threadId: string, answerId: string, revision: number, doc: import('../features/team/whiteboard').WhiteboardDocument): Promise<number>;
      teamBoardEditing(threadId: string, answerId: string, busy: boolean): Promise<void>;
      teamBoardSnapshot(threadId: string, answerId: string): Promise<{
        snapshot: Record<string, unknown> | null;
        canUndo: boolean;
        commitSummary: Record<string, number> | null;
        pendingProposal: { summary: Record<string, number>; at: number } | null;
        whiteboard: import('../features/team/whiteboard').WhiteboardSnapshot;
        budget: { status: string; modelRef: string } | null;
        history: Array<{ revision: number; kind: string; summary: Record<string, unknown> | null; isActive: boolean; protected: boolean; createdAt: number }>;
      }>;
      teamBoardApplyProposal(threadId: string, answerId: string, decision: 'apply' | 'dismiss'): Promise<{ ok: boolean; status?: string; reason?: string }>;
      teamBoardUndo(threadId: string, answerId: string): Promise<{ ok: boolean; reason?: string }>;
      teamBoardRestoreBlock(threadId: string, answerId: string, blockId: string): Promise<{ ok: boolean; reason?: string }>;
      teamBoardAdoptCorrection(threadId: string, answerId: string, blockId: string): Promise<{ ok: boolean; reason?: string }>;
      teamBoardPinBlock(threadId: string, answerId: string, blockId: string, blockRevision?: number): Promise<{ revision: number; pinned: boolean; doc: import('../features/team/whiteboard').WhiteboardDocument }>;
      teamBoardHistory(threadId: string, answerEventId: string): Promise<import('./team').BoardDrawingRecord[]>;
      teamBoardDraw(threadId: string, input: { answerEventId: string }): Promise<{ ok: boolean; reason?: string; completedBlocks?: number }>;
      teamBoardCancelDraw(threadId: string, input: {answerEventId: string}): Promise<{ ok: boolean; cancelled: boolean }>;
      teamBoardUpdateCardState(
        threadId: string,
        input: {answerEventId: string; revisionId?: string; patch: import('../features/team/board-v2').BoardCardStatePatch},
      ): Promise<{ ok: boolean; revisionId: string; state: import('../features/team/board-v2').BoardCardState }>;
      teamBoardImage(threadId: string, input: {answerEventId: string; assetId: string}): Promise<string | null>;
      teamBoardAttachImage(threadId: string, input: {answerEventId: string; dataUrl: string; alt: string}): Promise<import('./team').BoardAsset>;
      teamBoardRemoveImage(threadId: string, input: {answerEventId: string; assetId: string}): Promise<boolean>;
      teamBoardAttachFiles(threadId: string, input: {answerEventId: string; files: import('./team').BoardFileRef[]}): Promise<import('./team').BoardFileRef[]>;
      teamBoardRemoveFile(threadId: string, input: {answerEventId: string; path: string}): Promise<boolean>;
      teamBoardImageModels(): Promise<{value: string; label: string}[]>;
      teamBoardGenerateImage(threadId: string, input: {answerEventId: string; revisionId?: string; modelRef?: string; prompt?: string}): Promise<import('./team').BoardAsset>;
      teamThreadDispatch(threadId: string, options?: { extraNote?: string; trigger?: string; userEventId?: string; concurrent?: boolean }): Promise<import('./team').TeamThread>;
      teamThreadStop(threadId: string, options?: { answerEventId?: string }): Promise<import('./team').TeamThread | null>;
      teamThreadArchive(threadId: string): Promise<import('./team').TeamThread>;
      teamThreadDelete(threadId: string): Promise<{ ok: boolean; id: string; workspace?: string; deletedIds?: string[] }>;
      teamThreadDeleteRound(threadId: string, input: { roundId?: string; answerEventId?: string }): Promise<{
        ok: boolean;
        threadId: string;
        deletedRoundIds: string[];
        deletedAnswerIds: string[];
        deletedEventIds: string[];
        deletedCount: number;
        descendantCount: number;
      }>;
      teamThreadContinueRelay(threadId: string): Promise<import('./team').TeamThread>;
      teamThreadApprovePlan(threadId: string, eventId: string, options?: { nodesOverride?: import('./team').TeamPlanNode[]; autoAdvance?: boolean }): Promise<{ event: import('./team').TeamThreadEvent; threads: import('./team').TeamThread[] }>;
      teamThreadReplyEscalation(threadId: string, eventId: string, options: { reply: string; resume?: boolean }): Promise<{ event: import('./team').TeamThreadEvent; thread: import('./team').TeamThread }>;
      teamThreadResolvePermission(threadId: string, eventId: string, decision: import('./team').TeamPermissionDecision): Promise<{ ok: boolean; event: import('./team').TeamThreadEvent; thread: import('./team').TeamThread }>;
      teamBlackboardList(threadId: string): Promise<import('./team').TeamBlackboardEntry[]>;
      teamBlackboardUpsert(threadId: string, input: { key: string; summary: string; data?: Record<string, unknown>; artifacts?: import('./team').TeamBlackboardArtifact[]; codeRef?: import('./team').TeamBlackboardCodeRef; producerThreadId?: string }): Promise<import('./team').TeamBlackboardEntry>;
      teamBlackboardDelete(threadId: string, entryKey: string): Promise<{ ok: boolean }>;
      teamBlackboardReadArtifact(threadId: string, ref: string): Promise<{ ref: string; content: string; truncated: boolean }>;
      teamThreadRerunBlackboard(threadId: string, note?: string): Promise<import('./team').TeamThread>;
      teamRaceInspect(raceThreadId: string): Promise<import('./team').TeamRaceComparison>;
      teamRaceSelectWinner(raceThreadId: string, winnerThreadId: string, options?: { deliverMode?: import('./team').TeamDeliveryMode | 'none'; commitMessage?: string; discardLosers?: boolean }): Promise<import('./team').TeamRaceWinnerResult>;
      teamThreadDiff(threadId: string, options?: { summaryOnly?: boolean }): Promise<import('./team').TeamThreadDiff>;
      teamThreadMergeConflicts(threadId: string): Promise<import('./team').TeamMergeConflictReport>;
      teamThreadDeliver(threadId: string, options?: { mode?: import('./team').TeamDeliveryMode; commitMessage?: string; conflictStrategy?: 'abort' | 'theirs'; resolvedFiles?: Record<string, string | null> }): Promise<import('./team').TeamDeliverResult>;
      teamThreadDiscardWorktree(threadId: string, options?: { force?: boolean; markSettled?: boolean }): Promise<{ ok: boolean; thread: import('./team').TeamThread }>;
      teamThreadVerify(threadId: string, options?: { command?: string }): Promise<import('./team').WorktreeVerifyResult>;
      teamThreadRunCmd(threadId: string, command: string): Promise<import('./team').WorktreeCommandResult>;
      teamThreadReview(threadId: string, options?: { reviewerBotId?: string }): Promise<{ ok: boolean; verdict: string; summary: string; notesCount: number; thread: import('./team').TeamThread }>;
      teamWorktreeSetupStatus(cwd: string): Promise<import('./team').WorktreeSetupStatus>;
      teamTrustWorktreeSetup(cwd: string, trusted?: boolean): Promise<import('./team').WorktreeSetupStatus>;
      teamThreadTerminalAttach(threadId: string, options?: { lastSequence?: number | null }): Promise<import('./team').TeamThreadTerminalState>;
      teamThreadTerminalDetach(threadId?: string): Promise<{ ok: boolean }>;
      teamThreadTerminalStart(threadId: string, options?: {
        cols?: number;
        rows?: number;
        mode?: 'shell' | 'pty';
        resume?: boolean;
        forceRestart?: boolean;
        shellIntegration?: boolean;
        shell?: string;
        shellArgs?: string;
        env?: Record<string, string>;
      }): Promise<import('./team').TeamThreadTerminalState>;
      teamThreadTerminalWrite(threadId: string, data: string): Promise<{ ok: boolean }>;
      teamThreadTerminalResize(threadId: string, cols: number, rows: number): Promise<{ ok: boolean; cols?: number; rows?: number }>;
      teamThreadTerminalHibernate(threadId: string): Promise<{ ok: boolean }>;
      onTeamThreadTerminalEvent(listener: (event: import('./team').TeamThreadTerminalEvent) => void): () => void;
      teamAttention(cwd?: string): Promise<import('./team').TeamAttentionSnapshot>;
      teamDrawDecisionMicroDiagrams(input: {
        question: string;
        options: string[];
        seed?: number;
      }): Promise<import('./team').TeamDecisionMicroDiagramsResult>;
      reviewListAnnotations(scopeKind: import('./team').ReviewScopeKind, scopeId: string, options?: { includeResolved?: boolean }): Promise<import('./team').ReviewAnnotation[]>;
      reviewSaveAnnotation(input: import('./team').ReviewAnnotationInput): Promise<import('./team').ReviewAnnotation>;
      reviewSaveVisualAnnotation(input: import('./team').VisualAnnotationInput): Promise<import('./team').ReviewAnnotation>;
      reviewDeleteAnnotation(id: string): Promise<{ ok: boolean; id: string }>;
      reviewResolveAnnotation(id: string, status?: import('./team').ReviewAnnotationStatus): Promise<import('./team').ReviewAnnotation>;
      reviewSubmitBatch(scopeKind: import('./team').ReviewScopeKind, scopeId: string, options?: { summaryNote?: string; annotationIds?: string[]; dispatch?: boolean }): Promise<import('./team').ReviewSubmitBatchResult>;
      teamBotsList(): Promise<import('./team').TeamBot[]>;
      teamBotResources(cwd?: string): Promise<import('./team').TeamBotResources>;
      teamSaveBot(input: import('./team').TeamBotInput): Promise<import('./team').TeamBot>;
      teamDeleteBot(id: string, revision?: number): Promise<{ ok: boolean; id: string }>;
      teamListBotTemplates(): Promise<import('./team').TeamBotTemplateRecord[]>;
      teamSaveBotTemplate(input: import('./team').TeamBotTemplateInput): Promise<import('./team').TeamBotTemplateRecord>;
      teamDeleteBotTemplate(id: string): Promise<{ ok: boolean; id: string }>;
      teamSettings(): Promise<import('./team').TeamSettings>;
      teamSaveSettings(patch: Partial<import('./team').TeamSettings>): Promise<import('./team').TeamSettings>;
      teamEngineModels(engineId: string, cwd: string): Promise<string[]>;
      teamEngineModels(engineId: string, cwd: string, withCapabilities: true): Promise<EngineModelCatalog['models']>;
      teamEngineModels(engineId: string, cwd: string, withCapabilities: 'catalog', refresh?: boolean): Promise<EngineModelCatalog>;
      teamEngines(options?: { forceRefresh?: boolean }): Promise<import('./team').TeamEngineInfo[]>;
      teamProbeEngine?(engineId: string, options?: { customBinary?: string }): Promise<import('./team').TeamEngineHealthResult>;
      teamHosts(): Promise<import('./team').TeamExecutionHost[]>;
      onTeamStateChanged(listener: (event: import('./team').TeamStateChangedEvent) => void): () => void;
      onAttentionBadgeChanged(listener: (counts: import('./team').TeamAttentionCounts) => void): () => void;
      temporaryHistory(options?: { includeArchived?: boolean }): Promise<import('./chat-types').TemporaryChatSummary[]>;
      temporaryRead(id: string): Promise<import('./chat-types').TemporaryChatDetail | null>;
      temporaryModel(payload?: { modelRef?: string; thinkingLevel?: import('./model-types').ThinkingLevel }): Promise<import('./model-types').ModelSelection>;
      temporaryComposerResources(): Promise<{ capabilities: import('./chat-types').ComposerCapability[] }>;
      temporaryPrompt(payload: { id: string; text: string; images: { data: string; mimeType: string }[]; modelRef: string; thinkingLevel: string; mountedPlugins?: string[] }): Promise<{ ok: boolean }>;
      temporaryRename(id: string, title: string): Promise<import('./chat-types').TemporaryChatSummary>;
      temporaryArchive(id: string, archived: boolean): Promise<import('./chat-types').TemporaryChatSummary>;
      temporarySetPlugins(id: string, pluginIds: string[]): Promise<{ mountedPlugins: import('./chat-types').TemporaryMountedPlugin[] }>;
      temporaryDelete(id: string): Promise<{ ok: boolean; deleted: boolean }>;
      temporaryStop(id: string): Promise<void>;
      temporaryClose(id: string): Promise<void>;
      onTemporary(listener: (event:
        | { id: string; type: 'message' | 'done'; message?: ChatMessage }
        | { id: string; type: 'error'; message: string }
        | { id: string; type: 'title'; title: string }
        | { id: string; type: 'archived'; archived: boolean }
        | { id: string; type: 'plugins'; mountedPlugins: import('./chat-types').TemporaryMountedPlugin[] }
        | { id: string; type: 'deleted' }
      ) => void): () => void;
      undoTurnDiff(payload: { sessionId: string; at: number }): Promise<void>;
      turnDiffFile(payload: { sessionId: string; at: number; path: string; full?: boolean; ignoreWhitespace?: boolean }): Promise<import('./chat-types').TurnDiffFile>;
      turnFilePreview(payload: { sessionId: string; at: number; path: string; side: 'before' | 'after' }): Promise<import('./file-preview-types').FilePreviewResult>;
      turnDiffAbsoluteFile(payload: { sessionId: string; path: string }): Promise<{ path: string; size: number; binary: boolean; text: string; changeKey: string }>;
      /** 打开聊天里出现的任意文件引用：`~`、相对路径与工作区外绝对路径都由主进程解析。 */
      filePreviewAbsolute(payload: { path: string; cwd?: string; sessionId?: string }): Promise<FilePreviewResult>;
      /** 只读打开 Studio 自己管理的附件文件；主进程会拒绝附件目录之外的路径。 */
      attachmentFile(payload: { path: string }): Promise<FilePreviewResult>;
      /** 查询系统里可用来打开该文件的应用。 */
      fileActions(payload: { cwd?: string; path: string; source?: 'workspace' | 'attachment' | 'diff' | 'external'; sessionId?: string }): Promise<{ apps: Array<{ name: string; path: string; icon?: string }> }>;
      /** 批量确认聊天正文里的路径候选是否真实存在（每次最多 64 条，结果与入参顺序对齐）。 */
      pathInspect(payload: { cwd?: string; paths: string[] }): Promise<Array<{ exists: boolean; kind?: 'file' | 'directory' }>>;
      /** 用指定应用（或系统默认应用）打开文件。 */
      openWith(payload: { cwd?: string; path: string; appPath?: string; source?: 'workspace' | 'attachment' | 'diff' | 'external'; sessionId?: string }): Promise<{ ok: boolean }>;
      /** 在 Finder 中定位文件。 */
      revealFile(payload: { cwd?: string; path: string; source?: 'workspace' | 'attachment' | 'diff' | 'external'; sessionId?: string }): Promise<{ ok: boolean }>;
      /** 用系统浏览器打开任意 http(s) 链接。 */
      openExternal(url: string): Promise<{ ok: boolean }>;
      /** 按偏好打开链接：external 走系统浏览器，window 走应用内子窗口。 */
      openLink(url: string, mode: 'external' | 'window'): Promise<{ ok: boolean }>;
      /** 内嵌浏览器下载列表与目录。 */
      browserDownloads(): Promise<{
        downloads: Array<{
          id: string;
          url: string;
          filename: string;
          path: string;
          state: string;
          receivedBytes: number;
          totalBytes: number;
          mimeType: string;
          risky: boolean;
          error: string;
          startedAt: number;
          endedAt: number | null;
        }>;
        directory: string;
      }>;
      browserDownloadCancel(id: string): Promise<{ ok: boolean; error?: string; download?: unknown }>;
      browserDownloadClear(id?: string): Promise<{ ok: boolean; error?: string; downloads?: unknown }>;
      browserDownloadReveal(id: string): Promise<{ ok: boolean }>;
      browserDownloadOpen(id: string): Promise<{ ok: boolean }>;
      browserDownloadsFolder(): Promise<{ ok: boolean; path?: string }>;
      /** 清除内嵌浏览器 Cookie、缓存与站点存储（不删下载文件）。 */
      browserClearData(payload?: { profileId?: string; partition?: string }): Promise<{ ok: boolean }>;
      browserPreparePartition?(payload?: { profileId?: string; partition?: string }): Promise<{ ok: boolean; partition: string }>;
      browserProfileCreate?(payload: { name: string }): Promise<{ ok: boolean; profile?: BrowserProfile; preferences?: BrowserPreferences }>;
      browserProfileRemove?(payload: { id: string }): Promise<{ ok: boolean; preferences?: BrowserPreferences }>;
      browserCookiesStats?(payload?: { profileId?: string; partition?: string }): Promise<{ ok: boolean; partition?: string; count: number; domains: Array<{ domain: string; count: number }> }>;
      browserCookiesClear?(payload?: { profileId?: string; partition?: string }): Promise<{ ok: boolean; cleared?: number; partition?: string }>;
      browserCookiesImport?(payload?: { profileId?: string; partition?: string; text?: string }): Promise<{ ok: boolean; cancelled?: boolean; imported?: number; failed?: number; stats?: { count: number; domains: Array<{ domain: string; count: number }> } }>;
      browserTabs(): Promise<{ tabs: Array<{
        id: string;
        url: string;
        title: string;
        active: boolean;
        loading: boolean;
        webContentsId: number | null;
      }> }>;
      browserTabRegister(payload: {
        id?: string;
        webContentsId: number;
        url?: string;
        title?: string;
        loading?: boolean;
        active?: boolean;
      }): Promise<{ ok: boolean; tab?: unknown }>;
      browserTabUpdate(payload: {
        id: string;
        url?: string;
        title?: string;
        loading?: boolean;
        active?: boolean;
      }): Promise<{ ok: boolean; tab?: unknown }>;
      browserTabMute?(payload: { id: string; muted: boolean }): Promise<{ ok: boolean; tab?: { id: string; muted?: boolean; isAgentTab?: boolean } }>;
      browserTabUnregister(id: string): Promise<{ ok: boolean }>;
      browserBatchTimeline?(tabId: string): Promise<BrowserBatchTimelineSnapshot | null>;
      browserControlState(): Promise<{
        paused: boolean;
        pausedTabs: string[];
        activity?: { active: boolean; tabId?: string; action?: string; label?: string; startedAt?: number };
      }>;
      browserControlPause(payload: { paused?: boolean; tabId?: string }): Promise<{
        paused: boolean;
        pausedTabs: string[];
        activity?: { active: boolean; tabId?: string; action?: string; label?: string; startedAt?: number };
      }>;
      browserSitePolicies(): Promise<{ policies: Array<{
        id: string;
        originPattern: string;
        actionClass: string;
        decision: string;
        note?: string;
        updatedAt?: number;
      }> }>;
      browserSitePolicyUpsert(payload: {
        originPattern: string;
        actionClass: string;
        decision: 'allow' | 'ask' | 'deny' | string;
        note?: string;
      }): Promise<{ policies: unknown }>;
      browserSitePolicyRemove(payload: {
        id?: string;
        originPattern?: string;
        actionClass?: string;
      }): Promise<{ policies: unknown }>;
      browserSitePolicyResolve(payload: {
        url?: string;
        actionClass?: string;
      }): Promise<{ decision: string; source?: string; origin?: string }>;
      browserAdvancedSettings(): Promise<BrowserPreferences>;
      browserSetEvaluateEnabled(payload: { enabled?: boolean }): Promise<BrowserPreferences & { evaluateEnabled: boolean }>;
      browserSetPreferences(payload: Partial<BrowserPreferences>): Promise<{ ok: boolean; preferences: BrowserPreferences } & BrowserPreferences>;
      browserPickDownloadDirectory(): Promise<{ ok: boolean; cancelled?: boolean; path?: string; preferences?: BrowserPreferences }>;
      browserExternalTargets(): Promise<{
        ok: boolean;
        endpoint?: string;
        browser?: string;
        targets?: Array<{ id: string; type: string; title: string; url: string; webSocketDebuggerUrl?: string }>;
        attached?: Array<{ sessionId: string; targetId: string; title: string; url: string }>;
        warning?: string;
      }>;
      browserExternalAttach(payload: { targetId: string }): Promise<{ ok: boolean; session?: unknown; warning?: string }>;
      browserExternalDetach(payload?: { sessionId?: string }): Promise<{ ok: boolean; sessionId?: string; detached?: string; error?: string }>;
      browserExternalSessions(): Promise<{ sessions: Array<{ sessionId: string; targetId: string; title: string; url: string; attachedAt?: number }> }>;
      browserPasswords(): Promise<{ ok: boolean; available?: boolean; locked?: boolean; passwords: Array<{ id: string; origin: string; username: string; note?: string; updatedAt?: number }> }>;
      browserPasswordUpsert(payload: { id?: string; origin: string; username: string; password?: string; note?: string }): Promise<{ ok: boolean; passwords?: unknown }>;
      browserPasswordRemove(payload: { id: string }): Promise<{ ok: boolean; passwords?: unknown }>;
      browserPasswordsClearAll?(): Promise<{ ok: boolean; passwords?: unknown }>;
      browserPasswordsImportCsv?(payload?: { csv?: string }): Promise<{ ok: boolean; cancelled?: boolean; imported?: number; updated?: number; passwords?: unknown }>;
      browserPasswordReveal(payload: { id: string }): Promise<{ ok: boolean; password?: { id: string; origin: string; username: string; password: string } }>;
      browserPasswordAutofill?(payload: { id: string; tabId: string }): Promise<{ ok: boolean; username?: string; filledUsername?: boolean; filledPassword?: boolean }>;
      browserExtensions(): Promise<{ ok: boolean; supported?: boolean; extensions: Array<{ id: string; name: string; version?: string; path?: string; enabled?: boolean; loaded?: boolean }> }>;
      browserExtensionLoad(payload?: { path?: string }): Promise<{ ok: boolean; cancelled?: boolean; extensions?: unknown }>;
      browserExtensionToggle?(payload: { id?: string; path?: string; enabled: boolean }): Promise<{ ok: boolean; extensions?: unknown }>;
      browserExtensionScanChrome?(payload?: { pickDirectory?: boolean }): Promise<{
        ok: boolean;
        cancelled?: boolean;
        extensions: Array<{
          id: string;
          name: string;
          description?: string;
          version?: string;
          browser: string;
          profile?: string;
          path: string;
          installed?: boolean;
        }>;
        permissionDenied?: Array<{ browser: string; dir: string; code: string }>;
        customDir?: string;
      }>;
      browserExtensionOpenPrivacySettings?(): Promise<{ ok: boolean }>;
      browserExtensionInstallStore?(payload: { input: string }): Promise<{ ok: boolean; extensions?: unknown }>;
      browserExtensionRemove(payload: { id?: string; path?: string }): Promise<{ ok: boolean; extensions?: unknown }>;
      desktopControlStatus(): Promise<DesktopControlStatus>;
      desktopControlPreferences(): Promise<DesktopControlPreferences>;
      desktopControlSetPreferences(payload: Partial<DesktopControlPreferences>): Promise<{ ok: boolean; preferences: DesktopControlPreferences; status?: DesktopControlStatus }>;
      desktopControlPermissions(options?: { refresh?: boolean }): Promise<DesktopPermissionStatus>;
      desktopControlOpenPermissionSettings(payload?: { kind?: 'screen' | 'accessibility' | string } | string): Promise<{ ok: boolean; kind?: string; url?: string; prompted?: boolean }>;
      desktopControlAppMappings(options?: { refresh?: boolean }): Promise<{
        ok: boolean;
        mappings: Array<{
          id: string;
          name: string;
          displayName: string;
          bundleId: string;
          executableName: string;
          path: string;
          blocked: boolean;
          allowed: boolean;
          decision: string;
        }>;
        error?: string;
        code?: string;
      }>;
      desktopControlInstalledApps(): Promise<{ ok: boolean; apps: DesktopAllowApp[]; error?: string; code?: string }>;
      desktopControlAlwaysAllowAdd(payload: Partial<DesktopAllowApp>): Promise<{ ok: boolean; preferences: DesktopControlPreferences; status?: DesktopControlStatus }>;
      desktopControlAlwaysAllowRemove(payload: { id?: string } | string): Promise<{ ok: boolean; preferences: DesktopControlPreferences; status?: DesktopControlStatus }>;
      desktopControlActivity(payload?: { limit?: number } | number): Promise<{ ok: boolean; activity: DesktopActivityEntry[] }>;
      desktopControlActivityClear(): Promise<{ ok: boolean; activity: DesktopActivityEntry[]; status?: DesktopControlStatus }>;
      desktopControlPreviewCapture(payload: {
        appName?: string;
        bundleId?: string;
        windowId: number;
        sessionId?: string;
        maxEdge?: number;
        ifUpdatedAfter?: number;
      }): Promise<{
        ok: boolean;
        unchanged?: boolean;
        sessionId?: string;
        appName?: string;
        bundleId?: string;
        windowId?: number;
        title?: string;
        bounds?: { x: number; y: number; width: number; height: number } | null;
        overlayCount?: number;
        imageDataUrl?: string;
        panels?: Array<{ windowId: number; imageDataUrl: string; imageWidth?: number | null; imageHeight?: number | null }>;
        imageWidth?: number | null;
        imageHeight?: number | null;
        updatedAt?: number;
        error?: string;
        code?: string;
      }>;
      desktopControlFocusWindow(payload: {
        appName?: string;
        bundleId?: string;
        windowId?: number;
        sessionId?: string;
        focus?: boolean;
      }): Promise<{ ok: boolean; released?: boolean; appName?: string; bundleId?: string; error?: string; code?: string }>;
      onDesktopControlPreview(listener: (event: {
        sessionId: string;
        appName: string;
        bundleId: string;
        windowId: number;
        title: string;
        action: string;
        runId?: string;
        status: 'active' | 'idle' | 'error' | 'closed';
        staged?: boolean;
        errorMessage?: string;
        overlayCount?: number;
        bounds?: { x: number; y: number; width: number; height: number } | null;
        cursor?: { normX: number; normY: number; kind: 'click' | 'type' | 'scroll' | 'drag' } | null;
        imageDataUrl?: string;
        panels?: Array<{ windowId: number; imageDataUrl: string; imageWidth?: number | null; imageHeight?: number | null }>;
        imageWidth?: number | null;
        imageHeight?: number | null;
        updatedAt: number;
      }) => void): () => void;
      onBrowserEvent(listener: (event: {
        type: string;
        webContentsId?: number;
        batchStatus?: BrowserBatchStatus;
        preferences?: BrowserPreferences;
        sessions?: Array<{ sessionId: string; targetId: string; title: string; url: string; attachedAt?: number }>;
        paused?: boolean;
        pausedTabs?: string[];
        active?: boolean;
        tabId?: string;
        action?: string;
        label?: string;
        startedAt?: number;
        activity?: { active: boolean; tabId?: string; action?: string; label?: string; startedAt?: number };
        reason?: string;
        download?: {
          id: string;
          url: string;
          filename: string;
          path: string;
          state: string;
          receivedBytes: number;
          totalBytes: number;
          mimeType: string;
          risky: boolean;
          error: string;
          startedAt: number;
          endedAt: number | null;
        };
        tab?: unknown;
        tabs?: unknown;
      }) => void): () => void;
      onBrowserCommand(listener: (command: {
        type: 'open' | 'focus' | 'reveal' | 'close-tab' | 'viewport' | string;
        requestId?: string;
        url?: string;
        tabId?: string;
        newTab?: boolean;
        viewport?: { width: number; height: number; label?: string } | null;
      }) => void): () => void;
      /** 探测当前系统可用的 Shell 列表与默认 Shell。 */
      terminalShells(): Promise<{
        defaultShell: string;
        shells: {
          path: string;
          name: string;
          label: string;
          isDefault: boolean;
          integrationSupported: boolean;
        }[];
      }>;
      terminalSessionsList?(): Promise<{
        sessions: Array<{
          id: string;
          title: string;
          shell: string;
          cwd: string;
          status: 'running' | 'exited';
          createdAt: number;
          exitedAt?: number;
          exitCode?: number;
          pid?: number;
          remote?: boolean;
        }>;
        maxSessions: number;
        systemPtyLimit: number | null;
      }>;
      terminalSessionKill?(id: string): Promise<{ ok: boolean }>;
      terminalSessionsKillAll?(): Promise<{ ok: boolean; killed: number }>;
      terminalSetMaxSessions?(maxSessions: number): Promise<{ maxSessions: number }>;
      terminalImportThemeFile?(): Promise<{
        cancelled: boolean;
        filename?: string;
        content?: string;
      }>;
      terminalScanWarpThemes?(): Promise<{
        themes: Array<{ filename: string; content: string }>;
      }>;
      /** 读取工作区可供一键运行的脚本（package.json scripts / Makefile）。 */
      terminalWorkspaceScripts(payload: { cwd?: string } | string): Promise<{
        cwd: string;
        packageManager: string | null;
        scripts: {
          name: string;
          command: string;
          detail: string;
          source: 'package.json' | 'Makefile';
        }[];
      }>;
      /** 将当前终端输出内容保存为本地日志文件。 */
      terminalExportLog(payload: {
        content: string;
        suggestedName?: string;
        cwd?: string;
      }): Promise<{ ok: boolean; canceled?: boolean; path?: string }>;
      /** 通过受信任主帧读取系统剪贴板纯文本（避免 file:// 与工具窗口的 Chromium 权限拒绝）。 */
      readClipboardText?(): Promise<string>;
      /** 通过受信任主帧写入系统剪贴板纯文本。 */
      writeClipboardText?(text: string): Promise<boolean>;
      /** 创建或重新连接当前窗口独占的 PTY 会话。 */
      terminalCreate(payload: {
        id: string;
        cwd: string;
        cols: number;
        rows: number;
        /** 是否注入 OSC 133 shell 集成钩子（支持 zsh / bash / fish）。 */
        shellIntegration?: boolean;
        /** 可选自定义 Shell 绝对路径；为空时使用系统默认。 */
        shell?: string;
        /** 可选附加启动参数。 */
        shellArgs?: string | string[];
        /** 可选附加环境变量。 */
        env?: Record<string, string>;
        /** 若传入已配置的远程主机 ID，则通过内置 ssh2 引擎打开远程交互式 SSH 终端。 */
        remoteHostId?: string;
      }): Promise<TerminalSessionSnapshot>;
      /** 单向写入 PTY，不阻塞按键路径。 */
      terminalWrite(id: string, data: string): void;
      /** 单向同步几何，失败时主进程静默丢弃。 */
      terminalResize(id: string, cols: number, rows: number): void;
      terminalClose(id: string): Promise<{ ok: boolean }>;
      /** 拖放文件的真实路径；非 Electron 环境返回空串。 */
      filePathOf(file: File): string;
      onTerminalEvent(listener: (event: TerminalEvent) => void): () => void;
      /** 扫描 TCP 监听端口，并按当前任务/工作区标记归属依据。 */
      runtimeServices(payload: { cwd?: string; roots?: string[]; mode?: RuntimeServiceScanMode }): Promise<RuntimeServiceSnapshot>;
      /** 终止已经通过主进程身份与操作系统用户校验的服务。 */
      runtimeServiceStop(payload: {
        pid: number;
        port: number;
        startedAt: number;
      }): Promise<RuntimeServiceStopResult>;

      // ---- 输入框辅助 ----
      /** 读取斜杠命令、提示词、技能等输入资源。 */
      composerResources(payload: { sessionId?: string; cwd?: string; includeCapabilities?: boolean }): Promise<{
        commands: ComposerCommand[];
        skills: ComposerCommand[];
        capabilities?: ComposerCapability[];
      }>;
      /** 按关键字搜索工作区文件，供 @ 提及补全。 */
      searchFileContents(payload: { cwd: string; query: string; options: FileSearchOptions; requestId: string }): Promise<FileContentResults>;
      cancelFileContentSearch(requestId: string): void;
      searchFiles(payload: { cwd: string; query: string }): Promise<{ files: ComposerFile[] }>;

      // ---- 附件 ----
      /** 把长文本保存成附件文件，返回路径与可直接插回输入框的 promptText。 */
      saveAttachment(payload: { sessionId: string; text: string }): Promise<ChatAttachment & { notice: string; promptText: string; marker: string }>;
      /** 打开系统文件选择器挑选附件。 */
      pickAttachments(payload: { sessionId?: string }): Promise<{ attachments: ComposerAttachment[] }>;
      /** 保存粘贴/拖入的上传文件，返回带 marker 的落盘信息。 */
      saveUpload(payload: { sessionId?: string; name: string; mime: string; data: string }): Promise<UploadedAttachment>;
      /** 把受支持的内联图片 data URI 写入系统剪贴板。 */
      copyImage(payload: { src: string }): Promise<{ ok: boolean }>;
      /** 把消息正文与内联图片一起写入剪贴板：text 给纯文本输入框，html 保留图片。 */
      copyRichText(payload: { text: string; html: string }): Promise<{ ok: boolean }>;
      /** 打开系统目录选择器，返回所选工作区路径。 */
      chooseWorkspace(): Promise<string | undefined>;

      // ---- 模型 ----
      /** 读取模型目录、启用列表与当前选择。 */
      models(cwd?: string): Promise<ModelCatalog>;
      /** 当前模型的上下文窗口与自动压缩阈值（只读）。 */
      contextPolicy(payload?: { modelRef?: string }): Promise<{ modelRef: string; contextWindow: number; autoCompactPercent: number; compactAtTokens: number | null }>;
      /** Read aggregate token usage from Studio SQLite for the last N local days. */
      usageSummary(payload?: UsageProjectScope & { days?: number }): Promise<UsageAnalyticsSnapshot>;
      /** Read the model mix for an explicit window: every stored day, a N-day window, or an inclusive local-day range. */
      usageModels(payload?: UsageProjectScope & { all?: boolean; days?: number; sinceDay?: string; untilDay?: string }): Promise<UsageModelMix>;
      /** 读取和保存费用展示币种与参考汇率。 */
      usageCurrencySettings(): Promise<UsageCurrencySettings>;
      saveUsageCurrencySettings(payload: Partial<UsageCurrencySettings>): Promise<UsageCurrencySettings>;
      /** 分页查询全局请求事件流水与筛选汇总。 */
      usageRequestEvents(payload?: RequestEventsQuery): Promise<RequestEventsPage>;
      /** 读取单条请求事件详情及可选脱敏载荷快照。 */
      usageRequestEventDetail(payload: { requestId: string; includeTrace?: boolean }): Promise<RequestEventDetailResponse | undefined>;
      /** 读取请求事件筛选下拉选项（模型、会话、项目）。 */
      usageRequestEventFilters(payload?: { workspace?: string; conversationQuery?: string }): Promise<RequestEventFilterOptions>;
      /** 读取某轮回答关联的所有模型请求事件。 */
      usageTurnRequests(payload: { conversationId: string; boardEventId?: string; taskIds?: string[]; fromAt?: number; toAt?: number }): Promise<TurnRequestsResponse>;
      /** 读取当前会话的累计统计与实时吞吐摘要。 */
      usageSessionMetrics(payload: { conversationId: string }): Promise<import('./usage-types').ConversationMetricsSummary>;
      /** 按新配置单价重算指定模型的历史请求事件费用。 */
      usageRecalculateModelCost(payload: { providerId: string; modelId: string; onlyUnpriced?: boolean }): Promise<{ updatedCount: number }>;
      /** 导出当前筛选下的请求事件为 CSV 或 JSON。 */
      usageRequestEventsExport(payload: { filter?: RequestEventsQuery; format: 'csv' | 'json' }): Promise<{ canceled: boolean; path?: string; count: number }>;
      /** 快速保存某个模型的单价配置并可选重算历史记录。 */
      saveModelPricing(payload: { providerId: string; modelId: string; pricing: ModelPricingConfig | null; recalculate?: 'none' | 'unpriced' | 'all' }): Promise<{ ok: boolean; pricing: ModelPricingConfig | null; recalculatedCount: number }>;
      modelPricingOverview(options?: { forceRefresh?: boolean }): Promise<import('./usage-types').ModelPricingOverviewSnapshot>;
      /** 订阅轻量级新请求事件到达通知。 */
      onRequestEventRecorded(listener: (notice: RequestEventRecordedNotice) => void): () => void;
      /** 读取某来源下可选模型及启用状态。 */
      providerModels(providerId: string): Promise<{ billingMode: BillingMode; pricingMultiplier: number; models: Array<{ id: string; model: string; name: string; enabled: boolean; contextWindow?: number; maxTokens?: number; supportsImages?: boolean; reasoning?: boolean; thinkingSource?: import('./model-types').ThinkingSource; thinkingLevels?: ConcreteThinkingLevel[]; pricing?: ModelPricingConfig | null; effectivePricing?: EffectiveModelPricing; origin: 'builtin' | 'configured' | 'override'; deletable: boolean }> }>;
      /** 从来源的 /models 接口读取模型，不保存到 Pi 配置。 */
      discoverProviderModels(providerId: string): Promise<{ endpoint: string; models: Array<{ id: string; name: string; contextWindow?: number; maxTokens?: number; supportsImages: boolean; reasoning: boolean; thinkingSource?: import('./model-types').ThinkingSource; thinkingLevels: ConcreteThinkingLevel[] }> }>;
      /** 把发现的模型合并到来源，已有模型保持不变。 */
      importProviderModels(payload: { providerId: string; models: Array<{ id: string; name: string; contextWindow?: number; maxTokens?: number; supportsImages: boolean; reasoning: boolean; syncThinking?: boolean; thinkingSource?: import('./model-types').ThinkingSource; thinkingLevels?: ConcreteThinkingLevel[] }>; cwd?: string }): Promise<CommittedProjection<ModelResourceSnapshot>>;
      /** 读取来源的 baseUrl、API 类型与图标。 */
      providerQuota(providerId: string, refresh?: boolean): Promise<ProviderQuotaSnapshot>;
      onProviderQuotaInvalidated(listener: (providerId: string) => void): () => void;
      providerQuotaFields(input: Pick<ProviderQuotaConfig, 'endpoint' | 'auth' | 'authName' | 'headers'> & { providerId: string; apiKey?: string }): Promise<QuotaFieldSuggestion[]>;
      previewQuotaMapping(input: QuotaPreviewInput): Promise<QuotaMetric[]>;
      providerConfig(providerId: string): Promise<{ providerId: string; savedSecretName?: string; name: string; baseUrl: string; api: string; icon: string; modelsUrl: string; mediaModels?: { speech: string[]; image: string[] }; quota: ProviderQuotaConfig | null; billingMode?: BillingMode; pricingMultiplier?: number; pricingCurrency?: UsageCurrency | ''; allowInferredPricing?: boolean; builtin: boolean; enabled: boolean }>;
      /** 切换模型，返回新的选择快照。 */
      setModel(modelRef: string, cwd?: string): Promise<ModelSelection>;
      /** 设置 Studio 新对话的默认模型。 */
      setDefaultModel(modelRef: string, cwd?: string): Promise<ModelSelection>;
      /** 切换推理等级，返回新的选择快照。 */
      setThinkingLevel(payload: { modelRef: string; level: ThinkingLevel; cwd?: string }): Promise<ModelSelection>;
      /** 设置 Studio 新对话的默认推理等级。 */
      setDefaultThinkingLevel(payload: { level: ThinkingLevel; cwd?: string }): Promise<ModelSelection>;
      /** 设置启用的模型 id 列表。 */
      setEnabledModels(payload: { models: string[]; cwd?: string }): Promise<CommittedProjection<ModelResourceSnapshot>>;
      /** 添加或编辑自定义模型，成功后返回最新设置快照。 */
      addCustomModel(payload: { providerId: string; modelId: string; name: string; contextWindow?: number; maxTokens?: number; supportsImages?: boolean; reasoning?: boolean; thinkingSource?: import('./model-types').ThinkingSource; thinkingLevels?: ConcreteThinkingLevel[]; pricing?: ModelPricingConfig | null; editing?: boolean; origin?: 'builtin' | 'configured' | 'override'; cwd?: string }): Promise<CommittedProjection<ModelResourceSnapshot>>;
      /** 删除自定义模型。 */
      removeCustomModel(payload: { providerId: string; modelId: string; cwd?: string }): Promise<CommittedProjection<ModelResourceSnapshot>>;

      // ---- 设置：MCP / 技能 / 扩展 / 包 ----
      /** 读取完整设置快照。 */
      settings(cwd?: string): Promise<SettingsSnapshot>;
      /** 读取扩展的全局显示顺序。 */
      conversationExtensionUiPreferences(): Promise<ConversationExtensionUiPreferences>;
      /** 保存扩展的全局显示顺序。 */
      saveConversationExtensionUiPreferences(payload: { globalOrder: string[] }): Promise<ConversationExtensionUiPreferences>;
      /** 读取会话自动命名设置。 */
      conversationTitleSettings(): Promise<{ enabled: boolean; modelRef: string; customPrompt: string }>;
      /** 保存会话自动命名设置。 */
      saveConversationTitleSettings(payload: { enabled?: boolean; modelRef?: string; customPrompt?: string }): Promise<{ enabled: boolean; modelRef: string; customPrompt: string }>;
      /** 使用指定模型与提示词测试生成一条会话标题。 */
      testConversationTitle(payload?: { modelRef?: string; customPrompt?: string; question?: string }): Promise<{ ok: boolean; title: string; modelRef: string; modelName: string; error?: string }>;
      /** 扫描当前工作区可用的核心、扩展包与本地扩展工具。 */
      agentToolCatalog(payload?: { cwd?: string; refresh?: boolean }): Promise<AgentToolCatalog>;
      /** 保存智能体工具白名单与来源快照。 */
      setAgentTools(payload: { tools: AgentToolSelection; cwd?: string }): Promise<SettingsSnapshot>;
      /** 读取工具方案列表及项目线程/工作区/临时对话绑定。 */
      toolProfiles(cwd?: string): Promise<ToolProfilesSnapshot>;
      /** 创建或保存一个工具方案，并返回更新后的临时对话可用能力。 */
      saveToolProfile(payload: {
        cwd?: string;
        mode?: 'create' | 'edit';
        profile: AgentToolProfilePatch;
      }): Promise<{
        toolProfiles: ToolProfilesSnapshot;
        temporaryCapabilities: TemporaryCapabilitiesSnapshot;
        runtimeRefresh?: RuntimeRefreshSnapshot;
      }>;
      /** 将工具方案绑定到项目线程全局、当前工作区、继承或临时对话。 */
      selectToolProfile(payload: {
        cwd?: string;
        id: string;
        scope: 'global' | 'workspace' | 'inherit' | 'temporary';
      }): Promise<{
        toolProfiles: ToolProfilesSnapshot;
        temporaryCapabilities: TemporaryCapabilitiesSnapshot;
        runtimeRefresh?: RuntimeRefreshSnapshot;
      }>;
      /** 重置内置工具方案并同步临时对话能力快照。 */
      resetToolProfile(payload: { cwd?: string; id: string }): Promise<{
        toolProfiles: ToolProfilesSnapshot;
        temporaryCapabilities: TemporaryCapabilitiesSnapshot;
        runtimeRefresh?: RuntimeRefreshSnapshot;
      }>;
      /** 删除自定义工具方案。 */
      deleteToolProfile(payload: { cwd?: string; id: string }): Promise<{
        toolProfiles: ToolProfilesSnapshot;
        temporaryCapabilities: TemporaryCapabilitiesSnapshot;
        runtimeRefresh?: RuntimeRefreshSnapshot;
      }>;
      /** 读取当前临时对话实际可调用的内置工具、扩展工具与 MCP 服务。 */
      temporaryCapabilities(): Promise<TemporaryCapabilitiesSnapshot>;
      /** 读取 Harness 配置 profile、section 定义与当前工作区选择。 */
      harnessSettings(cwd?: string): Promise<HarnessSettingsSnapshot>;
      /** 保存当前 profile；变更在下一请求生效。 */
      saveHarnessProfile(payload: {
        cwd?: string;
        mode?: 'create' | 'edit';
        profile: HarnessProfileDraft;
      }): Promise<HarnessSettingsSnapshot>;
      /** 为全局默认、当前工作区或临时对话选择 profile。 */
      selectHarnessProfile(payload: {
        cwd?: string;
        id: string;
        scope: 'global' | 'workspace' | 'inherit' | 'temporary';
      }): Promise<HarnessSettingsSnapshot>;
      /** 恢复内置或自定义 profile 的 Studio 基线内容。 */
      resetHarnessProfile(payload: {
        cwd?: string;
        id: string;
      }): Promise<HarnessSettingsSnapshot>;
      /** 删除自定义 profile，并清理指向它的工作区选择。 */
      deleteHarnessProfile(payload: {
        cwd?: string;
        id: string;
      }): Promise<HarnessSettingsSnapshot>;
      /** 保存所有 Durable 会话共享的运行策略；下一任务边界生效。 */
      saveRuntimePolicy(payload: {
        cwd?: string;
        policy: RuntimePolicy;
      }): Promise<HarnessSettingsSnapshot>;
      /** 读取 Studio 子智能体的模型、thinking 与工具权限。 */
      subagentSettings(cwd?: string): Promise<SubagentSettingsSnapshot>;
      subagentProfiles(): Promise<SubagentProfile[]>;
      subagentProfileResources(cwd: string): Promise<SubagentProfileResources>;
      subagentBudget(payload: { id: string; cwd?: string }): Promise<SubagentBudgetSnapshot>;
      /** 保存一个范围的模型、thinking 与子智能体工具白名单。 */
      saveSubagentSettings(payload: { cwd: string; scope: 'user' | 'project'; settings: SubagentConfig }): Promise<SubagentSettingsSnapshot>;
      managedWorktrees(payload?: { cwd?: string; includeTerminal?: boolean }): Promise<ManagedWorktree[]>;
      managedWorktree(id: string): Promise<ManagedWorktree & { patch: string }>;
      applyManagedWorktree(id: string): Promise<{ ok: boolean; changedFiles: number; removed?: boolean; cleanupError?: string }>;
      discardManagedWorktree(payload: { id: string; force?: boolean }): Promise<{ ok: boolean; alreadyTerminal?: boolean }>;
      cleanupManagedWorktrees(): Promise<{ removed: number; failures: string[] }>;
      revealManagedWorktree(id: string): Promise<{ ok: boolean }>;
      /** 保存某来源的 API Key。 */
      setKey(payload: { providerId: string; apiKey: string; cwd?: string }): Promise<CommittedProjection<ModelResourceSnapshot>>;
      /** 保存来源配置（baseUrl、API 类型、首个模型、可选 API Key）。 */
      addProvider(payload: { providerId: string; name: string; baseUrl: string; api: string; apiKey?: string; savedSecretName?: string; unlinkSecret?: boolean; icon?: string; modelsUrl?: string; mediaModels?: { speech: string[]; image: string[] }; quota?: ProviderQuotaConfig | null; billingMode?: BillingMode; pricingMultiplier?: number; pricingCurrency?: UsageCurrency | ''; allowInferredPricing?: boolean; editing?: boolean; cwd?: string }): Promise<CommittedProjection<ModelResourceSnapshot>>;
      /** Retry runtime/catalog refresh without writing provider metadata or credentials. */
      refreshModels(cwd?: string, refreshCatalog?: boolean): Promise<ModelResourceSnapshot>;
      /** 启用或停用一个模型来源；停用后其模型不会进入新的模型目录。 */
      setProviderEnabled(payload: { providerId: string; enabled: boolean; cwd?: string }): Promise<CommittedProjection<ModelResourceSnapshot>>;
      /** 永久删除来源连接、模型配置和已保存凭据。 */
      removeProvider(payload: { providerId: string; cwd?: string }): Promise<CommittedProjection<ModelResourceSnapshot>>;
      /** Names only by default. The management page can request binding metadata. */
      previewCredentialMigration(): Promise<CredentialMigrationPreview>;
      migrateCredentials(input: { revision: string; indices: number[] }): Promise<{
        migrated: number; created: number; reused: number; refreshFailed?: boolean;
      }>;
      listSecrets(options?: { includeUsage?: boolean }): Promise<SecretSummary[]>;
      setSecret(payload: { name: string; value: string }): Promise<SecretSummary & { refreshFailed?: boolean }>;
      removeSecret(name: string): Promise<{ ok: boolean }>;
      /** 读取 MCP 服务器配置详情。 */
      mcpConfig(name: string): Promise<{
        name: string;
        transport: string;
        command: string;
        args: string[];
        cwd: string;
        url: string;
        description: string;
        env: string;
        headers: string;
        envKeys: string[];
        headerKeys: string[];
        exposure: 'direct' | 'deferred' | 'hidden';
        toolExposure: Record<string, 'direct' | 'deferred' | 'hidden'>;
        timeoutSeconds: number;
        enabled: boolean;
      }>;
      testMcp(input: Record<string, unknown>): Promise<McpConnectionTestResult>;
      testSavedMcp(name: string): Promise<McpConnectionTestResult>;
      startMcpOAuth(name: string, cwd?: string): Promise<CommittedProjection<SettingsSnapshot>>;
      logoutMcpOAuth(name: string, cwd?: string): Promise<CommittedProjection<SettingsSnapshot>>;
      /** 保存 MCP 服务器；originalName 用于编辑时重命名。 */
      addMcp(payload: {
        name: string;
        transport: string;
        command?: string;
        args: string[];
        mcpCwd?: string;
        url?: string;
        description?: string;
        env?: string;
        headers?: string;
        clearEnv?: boolean;
        clearHeaders?: boolean;
        exposure?: 'direct' | 'deferred' | 'hidden';
        toolExposure?: Record<string, 'direct' | 'deferred' | 'hidden'>;
        timeoutSeconds?: number;
        originalName?: string;
        cwd?: string;
      }): Promise<CommittedProjection<SettingsSnapshot>>;
      /** 启用/停用 MCP 服务器。 */
      setMcpEnabled(payload: { name: string; enabled: boolean; cwd?: string }): Promise<CommittedProjection<SettingsSnapshot>>;
      setMcpMethodEnabled(payload: { server: string; method: string; enabled: boolean; cwd?: string }): Promise<CommittedProjection<SettingsSnapshot>>;
      /** 只重建 MCP 运行时并读取状态，不重复保存或删除配置。 */
      refreshMcp(cwd?: string): Promise<SettingsSnapshot>;
      /** 删除 MCP 服务器。 */
      removeMcp(name: string, cwd?: string): Promise<CommittedProjection<SettingsSnapshot>>;
      /** 添加技能（scope 决定用户级还是工作区级）。 */
      addSkill(payload: { scope: 'user' | 'project'; cwd?: string }): Promise<CommittedProjection<SettingsSnapshot> | undefined>;
      refreshSkills(cwd?: string): Promise<SettingsSnapshot>;
      pickWorktreeParent(): Promise<string | undefined>;
      pickSkillSourceDirectory(): Promise<string | undefined>;
      pickSkillRegistryFile(): Promise<string | undefined>;
      skillHub(payload?: { refresh?: boolean }): Promise<SkillHubSnapshot>;
      addSkillSource(payload: {
        id?: string;
        name?: string;
        type: 'directory' | 'registry' | 'github';
        location: string;
        enabled?: boolean;
      }): Promise<SkillSource>;
      setSkillSourceEnabled(payload: { id: string; enabled: boolean }): Promise<SkillSource>;
      removeSkillSource(id: string): Promise<{ ok: boolean }>;
      prepareSkillInstall(payload: {
        sourceId: string;
        listingId: string;
        scope: 'user' | 'shared' | 'project';
        cwd?: string;
      }): Promise<SkillInstallPreview>;
      installPreparedSkill(payload: { token: string; cwd?: string }): Promise<{
        committed: true;
        installed: {
          name: string;
          version: string;
          scope: 'user' | 'shared' | 'project';
          path: string;
          baseDir: string;
        };
        projection: MutationProjection<SettingsSnapshot>;
      }>;
      disposePreparedSkill(token: string): Promise<{ ok: boolean }>;
      /** 删除技能目录。 */
      removeSkill(path: string, cwd?: string): Promise<CommittedProjection<SettingsSnapshot>>;
      /** 信任或撤销当前工作区中的项目技能。 */
      setSkillTrusted(payload: { path: string; trusted: boolean; cwd?: string }): Promise<CommittedProjection<SettingsSnapshot>>;
      /** 添加扩展。 */
      addExtension(payload: { scope: string; cwd?: string }): Promise<any>;
      pickPluginSource(kind: 'directory' | 'package'): Promise<string | undefined>;
      preparePluginInstall(payload: { source: string }): Promise<PluginInstallPreview>;
      installPlugin(payload: { token: string; cwd?: string }): Promise<{ cancelled: true } | { cancelled?: false; plugin: StudioPluginSummary; installed: { mcp: string[]; skills: Array<{ name: string; path: string }>; extension: string[]; cli: string[] }; settings: SettingsSnapshot }>;
      disposePluginInstall(token: string): Promise<{ ok: boolean }>;
      uninstallPlugin(payload: { id: string; cwd?: string; keepOverrides?: boolean }): Promise<{ id: string; removed: unknown; settings: SettingsSnapshot }>;
      setPluginEnabled(payload: { id: string; enabled: boolean; cwd?: string }): Promise<{ plugin: StudioPluginSummary; settings: SettingsSnapshot }>;
      listPlugins(): Promise<StudioPluginSummary[]>;
      pluginMarket(payload?: { query?: string; category?: string; sourceId?: string; refresh?: boolean; localOnly?: boolean; cachedOnly?: boolean }): Promise<PluginMarketSnapshot>;
      pluginSources(): Promise<PluginMarketSource[]>;
      addPluginSource(payload: { name?: string; type: 'registry' | 'directory'; location: string }): Promise<PluginMarketSource>;
      setPluginSourceEnabled(payload: { id: string; enabled: boolean }): Promise<PluginMarketSource>;
      removePluginSource(id: string): Promise<{ ok: boolean; id: string }>;
      prepareMarketPlugin(payload: { id: string; version?: string; sourceId?: string }): Promise<PluginInstallPreview>;
      pickPluginRegistryFile(): Promise<string | undefined>;
      pickPluginSourceDirectory(): Promise<string | undefined>;

      /** 打开系统选择器，返回扩展目录或 `.pi-extension.zip` 的本地路径。 */
      pickExtensionSource(kind: 'directory' | 'package'): Promise<string | undefined>;
      /** 在 quarantine 中校验来源并生成安装预览；此时不会修改活动版本。 */
      prepareExtensionInstall(payload: {
        source: string;
        scope: ExtensionInstallScope;
        cwd?: string;
        registryUrl?: string;
        expectedSha256?: string;
        allowPrerelease?: boolean;
      }): Promise<ExtensionInstallPreview>;
      /** Check stable registry, GitHub, official, or HTTPS sources without installing. */
      checkExtensionUpdates(payload: {
        scope: ExtensionInstallScope;
        cwd?: string;
        registryUrl?: string;
        allowPrerelease?: boolean;
      }): Promise<ExtensionUpdateCheckSnapshot>;
      /** Read the signed/current packaged official catalog and safely apply compatible, non-expanding updates. */
      officialExtensions(payload?: { cwd?: string }): Promise<import('./extension-types').OfficialExtensionCatalogSnapshot>;
      /** Prepare an official extension through the same quarantine and integrity pipeline as user extensions. */
      prepareOfficialExtension(id: string): Promise<ExtensionInstallPreview>;
      /** Persist whether a non-expanding official update may be applied automatically. */
      setOfficialExtensionAutoUpdate(payload: {
        id: string;
        enabled: boolean;
      }): Promise<import('./extension-types').OfficialExtensionCatalogItem>;
      /** 确认预览后原子安装或升级扩展。 */
      installExtension(payload: {
        token: string;
        scope: ExtensionInstallScope;
        cwd?: string;
        acceptedPermissions: string[];
        acceptedProviderAccess?: string[];
        acceptedRequirements?: boolean;
        acceptedExecution?: boolean;
        acceptedPublisherKey?: boolean;
      }): Promise<ExtensionInstallResult>;
      /** Continue only the unfinished post-install phases owned by this window. */
      refreshExtensionInstall(token: string): Promise<ExtensionInstallResult>;
      disposeExtensionInstallRecovery(token: string): Promise<void>;
      /** 丢弃未提交的安装预览与 quarantine 文件。 */
      disposeExtensionInstall(token: string): Promise<void>;
      /** 切换到一个已保留的历史版本，无需重新下载。 */
      rollbackExtension(payload: { id: string; scope: ExtensionInstallScope; cwd?: string }): Promise<ExtensionMutationResult>;
      refreshExtensionMutation(token: string): Promise<ExtensionMutationResult>;
      disposeExtensionMutationRecovery(token: string): Promise<void>;
      extensionPublisherTrust(): Promise<import('./extension-types').ExtensionPublisherTrustSnapshot>;
      revokeExtensionPublisherKey(payload: {
        publisher: string;
        keyId: string;
      }): Promise<import('./extension-types').ExtensionPublisherTrustSnapshot>;
      /** 保存 registry 地址；仅接受 HTTPS 与本机回环 HTTP。 */
      setExtensionRegistryUrl(url: string): Promise<{ extensionRegistryUrl: string }>;
      /** 删除扩展。 */
      removeExtension(payload: { id: string; cwd?: string; preserveData?: boolean }): Promise<ExtensionMutationResult>;
      /** 读取扩展宿主与声明式 UI contribution 快照。 */
      extensionsSnapshot(cwd?: string): Promise<ExtensionHostSnapshot>;
      /** 重新扫描并热加载用户、项目与 MCP 扩展。 */
      reloadExtensions(cwd?: string): Promise<{ status: string; refreshedAt: number; studio: ExtensionHostSnapshot }>;
      /** 启用或停用一个扩展；下一请求生效。 */
      setExtensionEnabled(payload: { id: string; enabled: boolean; cwd?: string }): Promise<ExtensionMutationResult>;
      /** 信任或撤销一个项目扩展。 */
      setExtensionTrusted(payload: { id: string; trusted: boolean; cwd?: string }): Promise<ExtensionMutationResult>;
      /** 读取 JSON-safe 的声明式 UI contribution 快照。 */
      extensionsUi(cwd?: string): Promise<ExtensionUiSnapshot>;
      /** 打开一个有引用计数和生命周期清理保证的实时扩展数据视图。 */
      openExtensionDataView(payload: ExtensionDataViewOpenRequest): Promise<ExtensionDataViewOpenResult>;
      /** 关闭当前窗口持有的实时扩展数据视图。 */
      closeExtensionDataView(subscriptionId: string): Promise<{ closed: boolean }>;
      /** 扩展实时数据更新；调用方按 subscriptionId 或 sourceId 过滤。 */
      onExtensionDataView(listener: (event: ExtensionDataViewEvent) => void): () => void;
      /** 通用插件视图 RPC 调用；输入和输出都必须可序列化为 JSON。 */
      invokeExtensionView(payload: {
        subscriptionId: string;
        method: string;
        params?: unknown;
      }): Promise<unknown>;
      onExtensionPanelRequested(listener: (event: { sessionId?: string; ownerKey?: string; panelId: string }) => void): () => void;
      /** 执行扩展命令；命令内声明的 UI 动作仍由白名单校验。 */
      runExtensionCommand(payload: {
        commandId: string;
        sessionId?: string;
        cwd?: string;
        input?: string;
      }): Promise<ExtensionCommandResult>;
      /** 扩展启停、信任或热加载后通知所有槽位刷新。 */
      onExtensionsChanged(listener: () => void): () => void;

      // ---- 事件订阅（返回取消订阅函数） ----
      /** 应用菜单「设置…」被点击。 */
      onOpenSettings(listener: () => void): () => void;
      /** App menu, tray, notification or brand action asked to show updates. */
      onOpenUpdate(listener: () => void): () => void;
      /** Updater state changed in the main process. */
      onUpdateState(listener: (snapshot: UpdateSnapshot) => void): () => void;
      /** The menu-bar panel asked to reveal the main workspace. */
      onOpenMain(listener: () => void): () => void;
      /** A menu-bar completion card asked to open one exact session. */
      onOpenSession(listener: (session: { id: string; cwd: string; title: string }) => void): () => void;
      /** A saved setting refreshed idle runtimes or queued a busy session for its next idle boundary. */
      onRuntimeRefresh(listener: (snapshot: RuntimeRefreshSnapshot) => void): () => void;
      /** 会话索引变化（草稿、标题或排序更新）时刷新侧边栏。 */
      onConversationListChanged(listener: () => void): () => void;
      /** Durable 会话的已提交事件；只能处理已订阅的 conversationId。 */
      onConversationEvent(listener: (event: ConversationEvent) => void): () => void;

      // ---- 应用日志（受控上报、只读二次脱敏查询、导出与实时推送） ----
      /** 渲染进程错误/告警上报；主进程按不可信输入校验、按来源限流并脱敏。 */
      logsReport?(payload: RendererLogReportPayload): Promise<RendererLogReportResult>;
      /** 只读日志分页查询；默认近 1 天，主进程读侧二次脱敏且在密钥未就绪时 fail-closed。 */
      logsQuery?(params?: LogQueryParams): Promise<LogQueryResult>;
      /** 只读日志状态摘要（不含任何本地文件路径）。 */
      logsStatus?(): Promise<LogStatusSummary>;
      /** 保存日志保留天数、容量上限或临时调试级别。 */
      logsSettingsSave?(patch: LogSettingsPatch): Promise<LogStatusSummary>;
      /** 清理本地历史日志文件。 */
      logsClear?(): Promise<LogClearResult>;
      /** 标记未读错误日志为已读。 */
      logsMarkRead?(): Promise<LogStatusSummary>;
      /** 在系统文件管理器中打开日志目录。 */
      logsOpenDir?(): Promise<{ ok: boolean }>;
      /** 预览诊断包导出摘要。 */
      logsExportPreview?(): Promise<LogExportPreview>;
      /** 导出脱敏诊断包文件。 */
      logsExport?(): Promise<LogExportResult>;
      /** 订阅主进程日志实时推送与状态摘要。 */
      onLogsEvent?(listener: (event: LogPushEvent) => void): () => void;

      // ---- 远程主机管理（Phase 1：CRUD、TOFU 指纹确认、登录 Shell 探测、SSH Config 导入） ----
      remoteHostsList(): Promise<{ hosts: RemoteHost[]; platform: string }>;
      remoteHostSave(input: RemoteHostInput): Promise<RemoteHost>;
      remoteHostDelete(id: string): Promise<{ ok: boolean }>;
      remoteHostTrustFingerprint(payload: {
        id: string;
        algorithm?: string;
        fingerprint?: string;
        reset?: boolean;
      }): Promise<RemoteHost>;
      remoteHostProbe(payload: { id: string }): Promise<RemoteHostProbeResponse>;
      remoteHostPickPrivateKey(): Promise<{ canceled: boolean; path?: string }>;
      remoteHostChooseCover?(): Promise<{ url: string; name: string; mime: string; bytes: number } | null>;
      remoteHostRemoveCover?(url: string): Promise<{ removed: boolean }>;
      remoteHostsPreviewSshConfig(): Promise<SshConfigImportPreview>;
      remoteHostsImportSshConfig(payload: {
        candidates: SshConfigImportCandidate[];
      }): Promise<{ imported: RemoteHost[]; skipped: number }>;
      remoteTunnelsList(hostId?: string): Promise<RemoteTunnel[]>;
      remoteTunnelSave(input: RemoteTunnelInput): Promise<RemoteTunnel>;
      remoteTunnelDelete(id: string): Promise<{ ok: boolean }>;
      remoteTunnelStart(id: string): Promise<RemoteTunnelStartResult>;
      remoteTunnelStop(id: string): Promise<RemoteTunnel>;
      remoteWorkspacesList(hostId?: string): Promise<RemoteWorkspace[]>;
      remoteWorkspaceSave(input: RemoteWorkspaceInput): Promise<RemoteWorkspace>;
      remoteWorkspaceDelete(id: string): Promise<{ ok: boolean }>;
      remoteWorkspaceListDir(payload: { workspaceId: string; path?: string }): Promise<RemoteWorkspaceListDirResult>;
      remoteWorkspaceReadFile(payload: { workspaceId: string; path: string }): Promise<RemoteWorkspaceReadFileResult>;
      remoteWorkspaceWriteFile(payload: {
        workspaceId: string;
        path: string;
        content: string;
        expectedSha256?: string;
        createIfMissing?: boolean;
      }): Promise<RemoteWorkspaceWriteFileResult>;
      remotePlacementsList(hostId?: string): Promise<RemotePlacementSummary[]>;
      remotePlacementLaunch(input: RemotePlacementLaunchInput): Promise<RemotePlacementActionResult>;
      remotePlacementReconcile(requestKey: string): Promise<RemotePlacementActionResult>;
      remotePlacementStop(requestKey: string): Promise<RemotePlacementActionResult>;
      remotePlacementAdjudicate(payload: {
        requestKey: string;
        decision: RemotePlacementAdjudicationDecision;
        note?: string;
      }): Promise<RemotePlacementActionResult>;
      remotePlacementSendInbox(payload: {
        requestKey: string;
        kind?: string;
        body: string;
      }): Promise<{ ok: boolean; seq?: number; delivered?: boolean; message?: string; challenge?: import('./remote-hosts').RemoteHostFingerprintChallenge }>;
      remotePlacementLogs(requestKey: string): Promise<RemotePlacementLogsResult>;
      remotePlacementGc(requestKey: string): Promise<RemotePlacementActionResult>;
      remoteControlState(): Promise<import('./remote-control').RemoteControlState>;
      remoteControlSetConfig(patch: Partial<import('./remote-control').RemoteControlConfig>): Promise<import('./remote-control').RemoteControlState>;
      remoteControlTestRelay(origin: string): Promise<import('./remote-control').RemoteControlRelayTestResult>;
      remoteControlStartPairing(opts?: { scopes?: import('./remote-control').RemoteControlScope[] }): Promise<import('./remote-control').RemoteControlPairingStartResult>;
      remoteControlCancelPairing(pairingId?: string): Promise<boolean>;
      remoteControlDecidePairing(payload: { pairingId: string; decision: 'allow' | 'deny' }): Promise<import('./remote-control').RemoteControlPairingDecisionResult>;
      remoteControlListDevices(): Promise<import('./remote-control').RemoteControlDevice[]>;
      remoteControlUpdateDevice(payload: {
        id: string;
        patch: {
          name?: string;
          scopes?: import('./remote-control').RemoteControlScope[];
          allowWorkspaceEditApprove?: boolean;
        };
      }): Promise<import('./remote-control').RemoteControlDevice | null>;
      remoteControlRevokeDevice(id: string): Promise<import('./remote-control').RemoteControlDevice | null>;
      remoteControlRevokeAll(): Promise<{ revokedCount: number }>;
      remoteControlListAudit(opts?: { limit?: number; offset?: number }): Promise<import('./remote-control').RemoteControlAuditEntry[]>;
      remoteControlResetHostIdentity(): Promise<{ hostId: string; hostFingerprint: string }>;
      onRemoteControlEvent(listener: (event: import('./remote-control').RemoteControlPushEvent) => void): () => void;
      speechState(payload?: { workspacePath?: string }): Promise<import('./speech-types').SpeechStateSnapshot>;
      speechSaveSettings(payload: {
        patch: Partial<import('./speech-types').SpeechSettings>;
        workspacePath?: string;
      }): Promise<import('./speech-types').SpeechStateSnapshot>;
      speechVocabAdd(payload: {
        scopeType: 'global' | 'workspace';
        workspacePath?: string;
        term: string;
        misheard?: string | string[];
      }): Promise<{ entry: import('./speech-types').SpeechVocabularyEntry; state: import('./speech-types').SpeechStateSnapshot }>;
      speechVocabUpdate(payload: {
        id: string;
        term?: string;
        misheard?: string | string[];
        enabled?: boolean;
        workspacePath?: string;
      }): Promise<{ entry: import('./speech-types').SpeechVocabularyEntry; state: import('./speech-types').SpeechStateSnapshot }>;
      speechVocabDelete(payload: {
        id: string;
        workspacePath?: string;
      }): Promise<{ deleted: boolean; state: import('./speech-types').SpeechStateSnapshot }>;
      speechVocabExport(payload: { workspacePath: string }): Promise<{ filePath: string; count: number }>;
      speechPermissionStatus(): Promise<import('./speech-types').SpeechPermissionStatus>;
      speechPermissionRequest(): Promise<{ granted: boolean; status: string; platform: string }>;
      speechPermissionOpenSettings(): Promise<boolean>;
      speechCloudTest(payload: {
        providerId: string;
        modelId?: string;
      }): Promise<import('./speech-types').SpeechCloudTestResult>;
      speechLocalDownload(payload: {
        modelId: string;
        workspacePath?: string;
      }): Promise<import('./speech-types').SpeechStateSnapshot>;
      speechLocalCancel(payload: { modelId: string }): Promise<{ cancelled: boolean }>;
      speechLocalDelete(payload: {
        modelId: string;
        workspacePath?: string;
      }): Promise<import('./speech-types').SpeechStateSnapshot>;
      speechSessionStart(payload?: {
        workspacePath?: string;
        sampleRate?: number;
      }): Promise<import('./speech-types').SpeechSessionStartResult>;
      speechSessionChunk(payload: {
        sessionId: string;
        chunk: Uint8Array;
      }): Promise<{ accepted: boolean; capped: boolean; totalBytes: number }>;
      speechSessionFinish(payload: {
        sessionId: string;
        skipAiCleanup?: boolean;
      }): Promise<import('./speech-types').SpeechTranscriptResult>;
      speechSkipCleanup(): Promise<{ skipped: boolean }>;
      speechSessionCancel(payload?: {
        sessionId?: string;
      }): Promise<{ cancelled: boolean }>;
      onSpeechEvent(listener: (event: import('./speech-types').SpeechPushEvent) => void): () => void;
    };
  }
}

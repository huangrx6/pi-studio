import { Bot, Inbox, LayoutGrid, MessageCircleDashed, MessagesSquare, UsersRound } from 'lucide-react';
import { studioIcons } from '../../shared/ui/studio-icons';

export const sidebarSections = {
  conversations: { label: '对话', icon: MessagesSquare },
  temporary: { label: '临时对话', icon: MessageCircleDashed },
  team: { label: '团队', icon: UsersRound },
  plugins: { label: '插件', icon: LayoutGrid },
  plans: { label: '计划', icon: studioIcons.schedule },
  hosts: { label: '主机', icon: studioIcons.hosts },
  mobile: { label: '手机端', icon: studioIcons.mobile },
};

export const hostsMenu = [
  { id: 'list', label: '主机管理', icon: studioIcons.hosts },
  { id: 'workspaces', label: '远程文件', icon: studioIcons.files },
  { id: 'tunnels', label: '端口映射', icon: studioIcons.ports },
  { id: 'placements', label: '后台任务', icon: studioIcons.jobs },
] as const;

export const pluginMenu = [
  { id: 'plugins', label: '插件目录', icon: studioIcons.plugins },
  { id: 'mcp', label: 'MCP工具', icon: studioIcons.mcp },
  { id: 'skills', label: '技能管理', icon: studioIcons.skills },
  { id: 'extensions', label: '扩展管理', icon: studioIcons.extensions },
] as const;

export const teamMenu = [
  { id: 'inbox', label: '待处理', icon: Inbox },
  { id: 'members', label: 'Bot 预设', icon: Bot },
] as const;

export const mobileMenu = [
  { id: 'pairing', label: '扫码配对', icon: studioIcons.pairing },
  { id: 'devices', label: '设备管理', icon: studioIcons.devices },
] as const;

export type SidebarSection = keyof typeof sidebarSections;
export type PluginWorkspaceSection = typeof pluginMenu[number]['id'];
export type PlansView = 'schedule' | 'plans' | 'runs';
export type HostsView = typeof hostsMenu[number]['id'];
export type TeamView = 'inbox' | 'members' | 'new' | 'thread';
export type MobileView = typeof mobileMenu[number]['id'];

// Single source of truth for settings navigation & search keywords.
// Plugins / MCP / Skills / Extensions live in the permanent sidebar Plugins hub;
// their deep-link ids stay valid in SettingsTab and route directly to the Plugins hub.
export const settingsPages = [
  // 1. 外观与交互
  {
    id: 'general',
    group: '外观与交互',
    label: '通用',
    icon: studioIcons.general,
    keywords: ['对话', '步骤', '收起', '代码视图', '会话命名', '自动命名', '标题', '菜单栏', '托盘', '桌面驻留'],
  },
  {
    id: 'appearance',
    group: '外观与交互',
    label: '外观',
    icon: studioIcons.appearance,
    keywords: ['外观', '主题', '深色', '浅色', '强调色', '颜色', '圆角', '字体', '字号', '排版', '对话字号', '背景', '壁纸', '欢迎页', '氛围', '透明度', '柔化', '遮罩', '动效', '流光', '光效', '思考滑块', '思考强度', '思考样式', '思考滑块配色'],
  },
  {
    id: 'notifications',
    group: '外观与交互',
    label: '通知',
    icon: studioIcons.notifications,
    keywords: ['通知', '桌面通知', '提醒', '声音', '提示音', '音效', '响铃', '免打扰', '专注', '抑制', '审批', '磁盘空间', '浏览器标签', 'notification', 'sound', 'bell', 'dock'],
  },
  {
    id: 'shortcuts',
    group: '外观与交互',
    label: '快捷键',
    icon: studioIcons.shortcuts,
    keywords: ['键盘', '热键', 'shortcut'],
  },
  {
    id: 'speech',
    group: '外观与交互',
    label: '语音',
    icon: studioIcons.speech,
    keywords: ['语音', '听写', '语音输入', '麦克风', 'ASR', 'STT', 'Whisper', 'SenseVoice', 'Parakeet', 'dictation', 'voice', 'speech', '词汇', '词表', 'AI 整理'],
  },
  // 2. 模型与用量
  {
    id: 'models',
    group: '模型与用量',
    label: '模型配置',
    icon: studioIcons.models,
    keywords: ['API', '密钥', '供应商', '模型来源', 'provider', 'thinking', '推理', '配额', '价格', '定价', '单价', '汇率', '倍率', '套餐', '计费', '预设', 'OpenAI', 'Anthropic', 'DeepSeek', 'Gemini', 'Ollama'],
  },
  {
    id: 'usage',
    group: '模型与用量',
    label: '使用量',
    icon: studioIcons.usage,
    keywords: ['Token', '用量', '成本', '费用', '统计', 'Metrics', '采集', '已移除', '项目', '汇率', '人民币'],
  },
  {
    id: 'request-events',
    group: '模型与用量',
    label: '调用记录',
    icon: studioIcons['request-events'],
    keywords: ['请求', '事件', '请求事件', '调用', '日志', '延迟', 'TTFT', 'TPS', '速度', '缓存', '命中率', '费用', 'Trace', '快照', '排障', '明细'],
  },
  // 3. 智能体与安全
  {
    id: 'agents',
    group: '智能体与安全',
    label: '执行与协作',
    icon: studioIcons.agents,
    keywords: ['执行与协作', '执行引擎', '外部引擎', 'CLI', 'Claude', 'Codex', 'OpenCode', 'Gemini', 'Antigravity', 'Cursor', 'Kiro', 'Copilot', 'Qwen', 'Kimi', 'Droid', 'Aider', 'ACP', '连通性', '自检', '多任务', '协作', '编排', '子智能体', '子代理', '并发', '安全阀', 'Team MCP', '自动审查', 'Worktree', '工作树', '预算', '画板图解', 'subagent', 'orchestration'],
  },
  {
    id: 'agent-profiles',
    group: '智能体与安全',
    label: '工具与权限',
    icon: studioIcons['agent-profiles'],
    keywords: ['工具与权限', '能力方案', '智能体配置', '项目线程', '临时对话', '默认方案', '工具', '智能体工具', '命令', 'bash', '工具方案', '扩展工具', 'MCP', '权限', '权限策略', '授权', '批准', '规则', '安全', '策略', '权限方案', 'Harness', '提示词与运行', '提示词', '指令', 'prompt', 'AGENTS', '上下文', '重试', '超时', '压缩'],
  },
  {
    id: 'agent-roles',
    group: '智能体与安全',
    label: '角色管理',
    icon: studioIcons['agent-roles'],
    keywords: ['角色管理', '角色', '角色预设', '角色模板', '角色与模板', 'Bot', '人设', '成员', '模板库', '团队成员', 'roles', 'templates', '智能体'],
  },
  {
    id: 'secrets',
    group: '智能体与安全',
    label: '密钥管理',
    icon: studioIcons.secrets,
    keywords: ['凭据保险箱', '测试凭据', '密码', '密钥', '令牌', '占位符', 'secret', 'token', '凭据引用', '加密'],
  },
  // 4. 工作台能力
  {
    id: 'floating-workspace',
    group: '工作台能力',
    label: '工具面板',
    icon: studioIcons['floating-workspace'],
    keywords: ['浮动', '浮动工作区', '工具面板', '浮窗', '状态栏', '浮动按钮', '终端目录', '全局', '按会话', '尺寸', '位置', '退出确认', 'floating', 'workspace', 'tool panel'],
  },
  {
    id: 'terminal',
    group: '工作台能力',
    label: '终端',
    icon: studioIcons.terminal,
    keywords: ['Terminal', 'Shell', 'zsh', '字体', '字号', '配色', '主题', '光标', '行高', '背景色', '集成'],
  },
  {
    id: 'browser',
    group: '工作台能力',
    label: '浏览器',
    icon: studioIcons.browser,
    keywords: ['Browser', 'CDP', 'Chrome', '下载', '历史', '网站权限', 'webview', '内嵌浏览器', '链接', '自动填充', '密码', '扩展程序'],
  },
  {
    id: 'desktop-control',
    group: '工作台能力',
    label: '电脑操控',
    icon: studioIcons['desktop-control'],
    keywords: ['Desktop', 'Computer Use', '屏幕', '辅助功能', '窗口', '截图', '应用映射', '桌面'],
  },
  {
    id: 'git',
    group: '工作台能力',
    label: 'Git',
    icon: studioIcons.git,
    keywords: ['仓库', 'Git 工作流', 'Git 与 Worktree', '工作树', 'worktree', 'Git workflow', 'gitworkflow', '差异', '换行', '分支'],
  },
  {
    id: 'mobile',
    group: '工作台能力',
    label: '移动端',
    icon: studioIcons.mobile,
    keywords: ['手机', '手机端', '远程', '远程控制', '中继', '配对', '二维码', 'Noise', 'iPhone', 'Android', 'SideStore', '防休眠', 'mobile', 'relay'],
  },
  // 5. 系统与数据
  {
    id: 'network',
    group: '系统与数据',
    label: '网络代理',
    icon: studioIcons.network,
    keywords: ['proxy', '代理', '网络', 'VPN', '连接', 'HTTP', 'SOCKS', '超时'],
  },
  {
    id: 'archives',
    group: '系统与数据',
    label: '归档会话',
    icon: studioIcons.archives,
    keywords: ['历史', '恢复', '归档'],
  },
  {
    id: 'storage',
    group: '系统与数据',
    label: '存储与日志',
    icon: studioIcons.storage,
    keywords: ['storage', '磁盘', '硬盘', '空间', '占用', '缓存', '附件', '工作树', '数据目录', '数据库', '文件夹', '日志', 'logs', '诊断', '导出', '调试', '清理', '保留'],
  },
  {
    id: 'about',
    group: '系统与数据',
    label: '关于',
    icon: studioIcons.about,
    keywords: ['版本', '更新', '帮助', '许可', '诊断'],
  },
] as const;

/** Sidebar page ids inside Settings. */
export type SettingsNavTab = typeof settingsPages[number]['id'];

/**
 * Openable settings destinations. Plugin hub targets (`plugins` / `mcp` / `skills` / `extensions`)
 * remain valid deep-link ids and route directly to the permanent sidebar Plugins hub.
 */
export type SettingsTab =
  | SettingsNavTab
  | PluginWorkspaceSection
  | 'team-engines'
  | 'subagents'
  | 'subagent-worktrees'
  | 'team-orchestration'
  | 'temporary-chat'
  | 'main-agent'
  | 'agent-templates'
  | 'tools'
  | 'permissions'
  | 'harness'
  | 'model-pricing';

/** Sub-tabs inside 设置 → 执行与协作. */
export type AgentConfigSection = 'engines' | 'orchestration';
/** Sub-tabs inside 设置 → 角色管理. */
export type AgentRolesSection = 'bots' | 'templates';
/** Sub-tabs inside 设置 → 工具与权限. */
export type AgentProfilesSection = 'tools' | 'permissions' | 'harness';

export type SettingsDestination = {
  tab: SettingsNavTab | 'plugins';
  pluginSection?: PluginWorkspaceSection;
  agentSection?: AgentConfigSection;
  rolesSection?: AgentRolesSection;
  profileSection?: AgentProfilesSection;
  anchor?: 'subagent-worktrees' | 'model-pricing';
};

/** Resolve settings shortcuts to a settings page or the permanent Plugins hub. */
export function resolveSettingsDestination(tab: SettingsTab): SettingsDestination {
  if (tab === 'plugins' || tab === 'mcp' || tab === 'skills' || tab === 'extensions') {
    return { tab: 'plugins', pluginSection: tab };
  }
  if (tab === 'subagent-worktrees') return { tab: 'agents', agentSection: 'orchestration', anchor: tab };
  if (tab === 'subagents' || tab === 'team-orchestration') return { tab: 'agents', agentSection: 'orchestration' };
  if (tab === 'team-engines' || tab === 'agents') return { tab: 'agents', agentSection: 'engines' };
  if (tab === 'model-pricing') return { tab: 'models', anchor: tab };
  if (tab === 'temporary-chat' || tab === 'main-agent' || tab === 'tools' || tab === 'agent-profiles') {
    return { tab: 'agent-profiles', profileSection: 'tools' };
  }
  if (tab === 'permissions') return { tab: 'agent-profiles', profileSection: 'permissions' };
  if (tab === 'harness') return { tab: 'agent-profiles', profileSection: 'harness' };
  if (tab === 'agent-templates') return { tab: 'agent-roles', rolesSection: 'templates' };
  if (tab === 'agent-roles') return { tab: 'agent-roles', rolesSection: 'bots' };
  return { tab };
}

export function isPluginWorkspaceTab(tab: SettingsTab | SettingsDestination['tab']): boolean {
  return tab === 'plugins' || tab === 'mcp' || tab === 'skills' || tab === 'extensions';
}

// 新增模型来源时可选的上游 API 协议。
export const apiTypeOptions = [
  { value: 'openai-completions', label: 'OpenAI Completions' },
  { value: 'openai-responses', label: 'OpenAI Responses' },
  { value: 'anthropic-messages', label: 'Anthropic Messages' },
  { value: 'google-generative-ai', label: 'Google Generative AI' },
];

// 输入框左侧的权限模式；Durable 权限 hook 在每次工具调用前读取 SQLite。
export const permissionOptions = [
  { value: 'ask', label: '请求批准', description: '编辑文件或联网前询问' },
  { value: 'smart', label: '帮我批准', description: '仅对风险操作请求批准' },
  { value: 'full', label: '完全权限', description: '不再询问，直接执行' },
];

export type PermissionMode = 'ask' | 'smart' | 'full';
export type PermissionUiState = {
  scopeKey: string;
  available: boolean;
  mode: PermissionMode;
  status: 'loading' | 'ready' | 'error';
};

export const EMPTY_PERMISSION_UI_STATE: PermissionUiState = {
  scopeKey: '',
  available: false,
  mode: 'smart',
  status: 'loading',
};

export function permissionScopeKey(cwd: string, sessionId?: string): string {
  return `${cwd}\u0000${sessionId || ''}`;
}

export function BrandMark({ className = '' }: { className?: string }) {
  return <span className={`brand-mark pi-mark ${className}`.trim()} aria-hidden="true" />;
}

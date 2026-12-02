import {
  Activity, ArchiveRestore, ArrowLeftRight, BarChart3, Bell, Bot, Code2, Cpu, HardDrive, Inbox, Info, Keyboard, KeyRound,
  Globe, Mic, Package, Palette, Monitor, Server, Settings, ShieldCheck, Wrench, AppWindow, Plug, FileCode2, Layers3,
  CalendarDays, Columns3, FolderOpen, LayoutGrid, LayoutTemplate, MessageCircleDashed, MessagesSquare,
  MonitorSmartphone, PanelsTopLeft, QrCode, Smartphone, SquareTerminal, Terminal, UsersRound, Network, Workflow,
} from 'lucide-react';
import { BranchIcon } from '../../features/git/git-icons';

export const sidebarSections = {
  conversations: { label: '对话', icon: MessagesSquare },
  temporary: { label: '临时对话', icon: MessageCircleDashed },
  team: { label: '团队', icon: UsersRound },
  plugins: { label: '插件', icon: LayoutGrid },
  plans: { label: '计划', icon: CalendarDays },
  hosts: { label: '主机', icon: Server },
  mobile: { label: '手机端', icon: Smartphone },
};

export const hostsMenu = [
  { id: 'list', label: '主机列表', icon: Server },
  { id: 'workspaces', label: '远程文件', icon: FolderOpen },
  { id: 'tunnels', label: '端口映射', icon: ArrowLeftRight },
  { id: 'placements', label: '后台任务', icon: Cpu },
] as const;

export const pluginMenu = [
  { id: 'plugins', label: '插件目录', icon: Package },
  { id: 'mcp', label: '外部工具 (MCP)', icon: Plug },
  { id: 'skills', label: '技能', icon: FileCode2 },
  { id: 'extensions', label: '扩展', icon: Layers3 },
] as const;

export const teamMenu = [
  { id: 'inbox', label: '指挥台', icon: Inbox },
  { id: 'board', label: '协作看板', icon: Columns3 },
  { id: 'members', label: 'AI 成员', icon: Bot },
  { id: 'templates', label: '模板库', icon: LayoutTemplate },
] as const;

export const mobileMenu = [
  { id: 'pairing', label: '手机配对', icon: QrCode },
  { id: 'devices', label: '已配对设备', icon: MonitorSmartphone },
] as const;

export type SidebarSection = keyof typeof sidebarSections;
export type PluginWorkspaceSection = typeof pluginMenu[number]['id'];
export type HostsView = typeof hostsMenu[number]['id'];
export type TeamView = typeof teamMenu[number]['id'];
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
    icon: Settings,
    keywords: ['对话', '步骤', '收起', '代码视图', '会话命名', '自动命名', '标题', '菜单栏', '托盘', '桌面驻留'],
  },
  {
    id: 'appearance',
    group: '外观与交互',
    label: '外观',
    icon: Palette,
    keywords: ['外观', '主题', '深色', '浅色', '强调色', '颜色', '圆角', '字体', '字号', '排版', '对话字号', '背景', '壁纸', '欢迎页', '氛围', '透明度', '柔化', '遮罩', '动效', '流光', '光效', '思考滑块'],
  },
  {
    id: 'notifications',
    group: '外观与交互',
    label: '通知',
    icon: Bell,
    keywords: ['通知', '桌面通知', '提醒', '声音', '提示音', '音效', '响铃', '免打扰', '专注', '抑制', '审批', '磁盘空间', '浏览器标签', 'notification', 'sound', 'bell', 'dock'],
  },
  {
    id: 'shortcuts',
    group: '外观与交互',
    label: '快捷键',
    icon: Keyboard,
    keywords: ['键盘', '热键', 'shortcut'],
  },
  {
    id: 'speech',
    group: '外观与交互',
    label: '语音',
    icon: Mic,
    keywords: ['语音', '听写', '语音输入', '麦克风', 'ASR', 'STT', 'Whisper', 'SenseVoice', 'Parakeet', 'dictation', 'voice', 'speech', '词汇', '词表', 'AI 整理'],
  },
  // 2. 模型与用量
  {
    id: 'models',
    group: '模型与用量',
    label: '模型配置',
    icon: Cpu,
    keywords: ['API', '密钥', '供应商', '模型来源', 'provider', 'thinking', '推理', '配额', '价格', '定价', '单价', '汇率', '倍率', '套餐', '计费', '预设', 'OpenAI', 'Anthropic', 'DeepSeek', 'Gemini', 'Ollama'],
  },
  {
    id: 'usage',
    group: '模型与用量',
    label: '使用量',
    icon: BarChart3,
    keywords: ['Token', '用量', '成本', '费用', '统计', 'Metrics', '采集', '已移除', '项目', '汇率', '人民币'],
  },
  {
    id: 'request-events',
    group: '模型与用量',
    label: '调用记录',
    icon: Activity,
    keywords: ['请求', '事件', '请求事件', '调用', '日志', '延迟', 'TTFT', 'TPS', '速度', '缓存', '命中率', '费用', 'Trace', '快照', '排障', '明细'],
  },
  // 3. 智能体与安全
  {
    id: 'agents',
    group: '智能体与安全',
    label: '智能体配置',
    icon: Bot,
    keywords: ['主对话', '临时对话', 'agent', '装配', '方案绑定'],
  },
  {
    id: 'subagents',
    group: '智能体与安全',
    label: '子智能体',
    icon: Network,
    keywords: ['子代理', '多智能体', '角色', '并行', '预算', '工作树', 'worktree', 'subagent'],
  },
  {
    id: 'team-engines',
    group: '智能体与安全',
    label: '外部 CLI 引擎',
    icon: Terminal,
    keywords: ['CLI', '外部引擎', 'Claude', 'Codex', 'OpenCode', 'Gemini', 'Antigravity', 'Cursor', 'Kiro', 'Copilot', 'Qwen', 'Kimi', 'Droid', 'Aider', 'ACP', '连通性', '自检', '代理'],
  },
  {
    id: 'team-orchestration',
    group: '智能体与安全',
    label: '团队编排',
    icon: Workflow,
    keywords: ['编排', '多智能体', '并发', '安全阀', 'Team MCP', '桥接', '接力', '自动审查', 'Worktree', 'DAG', 'orchestration'],
  },
  {
    id: 'tools',
    group: '智能体与安全',
    label: '智能体工具',
    icon: Wrench,
    keywords: ['工具', '命令', 'bash', '工具方案', '扩展工具', 'MCP', '临时对话'],
  },
  {
    id: 'permissions',
    group: '智能体与安全',
    label: '权限策略',
    icon: ShieldCheck,
    keywords: ['授权', '批准', '规则', '安全', '权限', '策略', '工具覆盖', '权限方案', '临时对话'],
  },
  {
    id: 'harness',
    group: '智能体与安全',
    label: '提示词与运行',
    icon: Code2,
    keywords: ['Harness', 'Harness 配置', '提示词', '指令', 'prompt', 'AGENTS', '上下文', '重试', '超时', '压缩', '临时对话'],
  },
  {
    id: 'secrets',
    group: '智能体与安全',
    label: '密钥管理',
    icon: KeyRound,
    keywords: ['凭据保险箱', '测试凭据', '密码', '密钥', '令牌', '占位符', 'secret', 'token', '凭据引用', '加密'],
  },
  // 4. 工作台能力
  {
    id: 'floating-workspace',
    group: '工作台能力',
    label: '浮动工作区',
    icon: PanelsTopLeft,
    keywords: ['浮动', '浮动工作区', '工具面板', '浮窗', '状态栏', '浮动按钮', '终端目录', '全局', '按会话', '尺寸', '位置', '退出确认', 'floating', 'workspace', 'tool panel'],
  },
  {
    id: 'terminal',
    group: '工作台能力',
    label: '终端',
    icon: SquareTerminal,
    keywords: ['Terminal', 'Shell', 'zsh', '字体', '字号', '配色', '主题', '光标', '行高', '背景色', '集成'],
  },
  {
    id: 'browser',
    group: '工作台能力',
    label: '浏览器',
    icon: AppWindow,
    keywords: ['Browser', 'CDP', 'Chrome', '下载', '历史', '网站权限', 'webview', '内嵌浏览器', '链接', '自动填充', '密码', '扩展程序'],
  },
  {
    id: 'desktop-control',
    group: '工作台能力',
    label: '电脑操控',
    icon: Monitor,
    keywords: ['Desktop', 'Computer Use', '屏幕', '辅助功能', '窗口', '截图', '应用映射', '桌面'],
  },
  {
    id: 'git',
    group: '工作台能力',
    label: 'Git',
    icon: BranchIcon,
    keywords: ['仓库', 'Git 工作流', 'Git 与 Worktree', '工作树', 'worktree', 'Git workflow', 'gitworkflow', '差异', '换行', '分支'],
  },
  {
    id: 'mobile',
    group: '工作台能力',
    label: '移动端',
    icon: Smartphone,
    keywords: ['手机', '手机端', '远程', '远程控制', '中继', '配对', '二维码', 'Noise', 'iPhone', 'Android', 'SideStore', '防休眠', 'mobile', 'relay'],
  },
  // 5. 系统与数据
  {
    id: 'network',
    group: '系统与数据',
    label: '网络代理',
    icon: Globe,
    keywords: ['proxy', '代理', '网络', 'VPN', '连接', 'HTTP', 'SOCKS', '超时'],
  },
  {
    id: 'archives',
    group: '系统与数据',
    label: '归档会话',
    icon: ArchiveRestore,
    keywords: ['历史', '恢复', '归档'],
  },
  {
    id: 'storage',
    group: '系统与数据',
    label: '存储与日志',
    icon: HardDrive,
    keywords: ['storage', '磁盘', '硬盘', '空间', '占用', '缓存', '附件', '工作树', '数据目录', '数据库', '文件夹', '日志', 'logs', '诊断', '导出', '调试', '清理', '保留'],
  },
  {
    id: 'about',
    group: '系统与数据',
    label: '关于',
    icon: Info,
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
  | 'harness-compaction'
  | 'subagent-worktrees'
  | 'temporary-chat'
  | 'main-agent'
  | 'model-pricing';

/** Sub-tabs inside 设置 → 智能体配置. */
export type AgentConfigSection = 'main' | 'temporary';

export type SettingsDestination = {
  tab: SettingsNavTab | 'plugins';
  pluginSection?: PluginWorkspaceSection;
  agentSection?: AgentConfigSection;
  anchor?: 'harness-compaction' | 'subagent-worktrees' | 'model-pricing';
};

/** Resolve settings shortcuts to a settings page or the permanent Plugins hub. */
export function resolveSettingsDestination(tab: SettingsTab): SettingsDestination {
  if (tab === 'plugins' || tab === 'mcp' || tab === 'skills' || tab === 'extensions') {
    return { tab: 'plugins', pluginSection: tab };
  }
  if (tab === 'harness-compaction') return { tab: 'harness', anchor: tab };
  if (tab === 'subagent-worktrees') return { tab: 'subagents', anchor: tab };
  if (tab === 'model-pricing') return { tab: 'models', anchor: tab };
  if (tab === 'subagents') return { tab: 'subagents' };
  if (tab === 'temporary-chat') return { tab: 'agents', agentSection: 'temporary' };
  if (tab === 'main-agent') return { tab: 'agents', agentSection: 'main' };
  if (tab === 'agents') return { tab: 'agents', agentSection: 'main' };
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

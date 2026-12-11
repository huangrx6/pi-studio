import type {
  TeamBot,
  TeamBotTemplateCategoryId,
  TeamBotTemplateInput,
  TeamBotTemplateRecord,
} from '../../types/team';

export type TeamBotTemplateCategory = 'all' | TeamBotTemplateCategoryId;
export type TeamBotTemplate = TeamBotTemplateRecord;

export const TEAM_BOT_TEMPLATE_CATEGORIES: { id: TeamBotTemplateCategory; label: string }[] = [
  { id: 'all', label: '全部岗位' },
  { id: 'lead', label: '统筹调度' },
  { id: 'engineering', label: '代码实现' },
  { id: 'quality', label: '质量审阅' },
  { id: 'research', label: '调研分析' },
  { id: 'custom', label: '自定义' },
];

export const TEMPLATE_CATEGORY_LABEL: Record<TeamBotTemplateCategoryId, string> = {
  lead: '统筹调度',
  engineering: '代码实现',
  quality: '质量审阅',
  research: '调研分析',
  custom: '自定义',
};

export function inferCategoryFromRole(roleKind?: TeamBot['roleKind']): TeamBotTemplateCategoryId {
  switch (roleKind) {
    case 'lead':
      return 'lead';
    case 'reviewer':
      return 'quality';
    case 'researcher':
      return 'research';
    default:
      return 'engineering';
  }
}

export function botToTemplateDraft(bot: TeamBot): TeamBotTemplateInput {
  const isBuiltinEngine = !bot.engineId || bot.engineId === 'pi-studio';
  const tags: string[] = [];
  if (bot.defaultIsolation === 'worktree') tags.push('Worktree 隔离');
  if (bot.enginePermissionMode === 'full_auto') tags.push('全自动执行');
  else if (bot.roleKind === 'reviewer') tags.push('独立审阅');
  return {
    name: `${bot.name} 模板`,
    title: bot.title || '',
    category: inferCategoryFromRole(bot.roleKind),
    avatarId: bot.avatarId || 'bot-cobalt-visor',
    roleKind: bot.roleKind || 'worker',
    engineId: bot.engineId || 'pi-studio',
    engineModel: isBuiltinEngine ? (bot.model || '') : (bot.engineModel || ''),
    engineReasoning: bot.engineReasoning || 'default',
    enginePermissionMode: bot.enginePermissionMode || 'cli_default',
    engineLaunchMode: bot.engineLaunchMode || 'chat',
    executionHostId: bot.executionHostId || 'local',
    capabilityMode: bot.capabilityMode || (isBuiltinEngine ? 'overlay_studio' : 'cli_native'),
    enableTeamMcp: bot.enableTeamMcp !== false,
    defaultIsolation: bot.defaultIsolation || 'worktree',
    tags,
    description: bot.description || '',
    instructions: bot.instructions || '',
  };
}

export const TEAM_BOT_TEMPLATES: TeamBotTemplateRecord[] = [
  {
    id: 'tpl-team-leader',
    name: 'Team Leader',
    title: '团队总控 · 掌控并调度其他 Bots',
    category: 'lead',
    avatarId: 'bot-astro-helm',
    roleKind: 'lead',
    engineId: 'pi-studio',
    enginePermissionMode: 'workspace_auto',
    defaultIsolation: 'workspace',
    tags: ['总控调度', '全局编排', '统筹验收'],
    description: '作为团队唯一总控，理解用户意图、拆解任务并调度频道内其他专业 Bot 协同完成，跟进阻塞并统一汇总交付。',
    instructions: [
      '你是本团队的 Team Leader（总控调度官），核心职责是掌控全局、拆解任务并调度频道内其他专业 Bot 协同交付，而非自己闷头实现所有细节。',
      '1. 收到需求后先明确目标、范围与验收标准：简单问答可直接回答；涉及开发、调研、测试或审阅等工作，优先根据频道内各 Bot 的职责与绑定引擎合理分工。',
      '2. 群聊协作时，直接用 `@Bot名称` 明确指派子任务与输入输出约定；涉及多模块并行改动时，先给出清晰的拆解计划，并使用 `team_propose_dag` 提交依赖图供用户确认后并行派发。',
      '3. 持续跟踪各 Bot 的执行进展与产出：发现接口冲突、遗漏或阻塞时主动协调；遇到需要业务拍板或高风险变更时及时向用户请示。',
      '4. 子任务全部完成后，汇总关键改动、验证结果与遗留风险，向用户输出清晰简洁的一站式交付总结。',
    ].join('\n'),
    builtin: true,
  },
  {
    id: 'tpl-architect-lead',
    name: '架构主控',
    title: '需求拆解与 DAG 编排',
    category: 'lead',
    avatarId: 'bot-cobalt-visor',
    roleKind: 'lead',
    engineId: '',
    enginePermissionMode: 'workspace_auto',
    defaultIsolation: 'worktree',
    tags: ['DAG 编排', '技术裁决'],
    description: '先通读代码与架构边界，将复杂需求拆解为可并行执行的依赖图并把关最终交付。',
    instructions: '先阅读相关源码与仓库约定，给出边界清晰的拆解计划与验收标准；遇到架构权衡主动向指挥台发起求助而非臆断。',
    builtin: true,
  },
  {
    id: 'tpl-fullstack-dev',
    name: '全栈研发工程师',
    title: '端到端功能交付',
    category: 'engineering',
    avatarId: 'bot-mint-cube',
    roleKind: 'worker',
    engineId: '',
    enginePermissionMode: 'full_auto',
    defaultIsolation: 'worktree',
    tags: ['Worktree 隔离', '闭环验证'],
    description: '在独立 Git Worktree 中完成前后端联动开发、类型校验与自动化测试闭环。',
    instructions: '保持改动收敛在任务范围内，遵循项目既有目录归属与代码风格；完成后运行相关测试并简要汇报修改文件与验证结果。',
    builtin: true,
  },
  {
    id: 'tpl-frontend-craft',
    name: '前端 UI 工程师',
    title: '界面与交互打磨',
    category: 'engineering',
    avatarId: 'bot-coral-ears',
    roleKind: 'worker',
    engineId: '',
    enginePermissionMode: 'full_auto',
    defaultIsolation: 'worktree',
    tags: ['设计令牌', '响应式'],
    description: '专注 React/TypeScript 组件实现、明暗双主题设计变量、动效细节与无障碍体验。',
    instructions: '严格使用全局设计令牌与共享基础组件（不使用原生 select 与硬编码色值），兼顾明暗主题、键盘可达性与窄屏布局。',
    builtin: true,
  },
  {
    id: 'tpl-backend-core',
    name: '后端与数据工程师',
    title: '服务层与持久化',
    category: 'engineering',
    avatarId: 'bot-octo-coder',
    roleKind: 'worker',
    engineId: '',
    enginePermissionMode: 'full_auto',
    defaultIsolation: 'worktree',
    tags: ['事务安全', '契约测试'],
    description: '负责核心服务逻辑、SQLite 迁移、IPC/RPC 协议契约、并发治理与边界错误处理。',
    instructions: '坚持清晰事务边界与可序列化 JSON 契约，不引入多余兼容层；所有改动必须附带可复现的单元或集成测试。',
    builtin: true,
  },
  {
    id: 'tpl-code-reviewer',
    name: '独立代码审阅官',
    title: 'Diff 审查与风险拦截',
    category: 'quality',
    avatarId: 'bot-obsidian-owl',
    roleKind: 'reviewer',
    engineId: '',
    enginePermissionMode: 'cli_default',
    defaultIsolation: 'workspace',
    tags: ['只读审阅', '安全边界'],
    description: '以干净上下文独立审查分支 Diff，重点拦截回归缺陷、并发隐患、安全漏洞与测试缺口。',
    instructions: '按影响级别（must_fix / suggestion / question）列出真实可复现的问题并指出具体文件与行号，避免无意义的代码风格吹毛求疵。',
    builtin: true,
  },
  {
    id: 'tpl-bug-debugger',
    name: 'Bug 排障专家',
    title: '根因定位与精准修复',
    category: 'quality',
    avatarId: 'bot-duck-debug',
    roleKind: 'worker',
    engineId: '',
    enginePermissionMode: 'full_auto',
    defaultIsolation: 'worktree',
    tags: ['最小复现', '防回归'],
    description: '结合日志、堆栈与最小复现用例定位根因，实施最小精准修复并补齐回归测试。',
    instructions: '先用一手源码和复现测试证明根因再动代码，区分已验证事实与推测；修复后验证原有测试套件无退化。',
    builtin: true,
  },
  {
    id: 'tpl-qa-automation',
    name: '自动化测试工程师',
    title: '单测与集成覆盖',
    category: 'quality',
    avatarId: 'bot-shiba-scout',
    roleKind: 'reviewer',
    engineId: '',
    enginePermissionMode: 'full_auto',
    defaultIsolation: 'worktree',
    tags: ['边界压测', '零 flaky'],
    description: '补齐核心路径单元测试、跨模块集成测试与异常分支覆盖，消除不稳定断言。',
    instructions: '优先覆盖关键业务不变量、错误恢复和边界条件；测试应隔离临时目录与数据库，不得污染本地工作区或用户数据。',
    builtin: true,
  },
  {
    id: 'tpl-tech-researcher',
    name: '技术调研员',
    title: '方案比选与文档沉淀',
    category: 'research',
    avatarId: 'bot-amber-lens',
    roleKind: 'researcher',
    engineId: '',
    enginePermissionMode: 'cli_default',
    defaultIsolation: 'workspace',
    tags: ['竞品对照', '结构化结论'],
    description: '在动手实现前快速调研仓库现状、官方协议文档与业界方案，输出可落地的对比结论。',
    instructions: '只采信官方文档与实际源码证据，明确标注版本差异、取舍理由与落地风险，输出简明决策建议。',
    builtin: true,
  },
];

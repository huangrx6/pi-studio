'use strict';

/**
 * Official-only coding agent engine catalog for Pi Studio Team.
 *
 * Every entry represents either Pi Studio's built-in Pi Durable runtime or an
 * official first-party coding agent CLI (no community wrappers).
 */

const ENGINE_PERMISSION_MODES = Object.freeze(['cli_default', 'workspace_auto', 'full_auto']);
const ENGINE_LAUNCH_MODES = Object.freeze(['chat', 'terminal']);
const ENGINE_REASONING_LEVELS = Object.freeze(['default', ...require('../../models/index.cjs').THINKING_LEVELS]);
const CAPABILITY_MODES = Object.freeze(['cli_native', 'overlay_studio']);

const OFFICIAL_ENGINE_CATALOG = Object.freeze([
  Object.freeze({
    id: 'pi-studio',
    name: 'Weave 内置',
    vendor: 'Weave',
    group: 'builtin',
    description: '基于 Pi Durable 的原生内置引擎，直接复用 Weave 模型库、Harness、Skills 与 MCP。',
    binaries: [],
    versionArgs: [],
    protocol: 'durable',
    supportsChat: true,
    supportsTerminal: false,
    supportsResume: true,
    locationSupport: ['local'],
    skillDirs: [],
    mcpInjection: 'native',
    worktreeMcpFile: '',
    installHint: '已内置，无需安装',
    installCommand: '',
    reasoningLevels: ENGINE_REASONING_LEVELS,
  }),
  Object.freeze({
    id: 'claude-code',
    name: 'Claude Code',
    vendor: 'Anthropic',
    group: 'international',
    description: 'Anthropic 官方终端编程代理，支持标准 ACP 适配器（claude-agent-acp）与原生 stream-json 双向流。',
    binaries: ['claude'],
    acpBinaries: ['claude-agent-acp'],
    acpArgs: [],
    acpInstallHint: 'npm install -g @agentclientprotocol/claude-agent-acp',
    versionArgs: ['--version'],
    protocol: 'stream-json',
    supportsChat: true,
    supportsTerminal: true,
    supportsResume: true,
    locationSupport: ['local', 'remote_ssh'],
    skillDirs: ['.agents/skills', '.claude/skills'],
    mcpInjection: 'flag_mcp_config',
    worktreeMcpFile: '',
    installHint: 'npm install -g @anthropic-ai/claude-code',
    installCommand: 'npm install -g @anthropic-ai/claude-code',
    reasoningLevels: ['default', 'low', 'medium', 'high', 'xhigh', 'max'],
  }),
  Object.freeze({
    id: 'codex',
    name: 'Codex CLI',
    vendor: 'OpenAI',
    group: 'international',
    description: 'OpenAI 官方终端编程代理，支持标准 ACP 适配器（codex-acp）与内置沙箱 JSON 事件流。',
    binaries: ['codex'],
    acpBinaries: ['codex-acp'],
    acpArgs: [],
    acpInstallHint: 'npm install -g @agentclientprotocol/codex-acp',
    versionArgs: ['--version'],
    protocol: 'stream-json',
    supportsChat: true,
    supportsTerminal: true,
    supportsResume: true,
    locationSupport: ['local', 'remote_ssh'],
    skillDirs: ['.agents/skills'],
    mcpInjection: 'flag_codex_override',
    worktreeMcpFile: '',
    installHint: 'npm install -g @openai/codex',
    installCommand: 'npm install -g @openai/codex',
    reasoningLevels: ['default', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
  }),
  Object.freeze({
    id: 'gemini-cli',
    name: 'Gemini CLI',
    vendor: 'Google',
    group: 'international',
    description: 'Google 官方开源终端编程代理（@google/gemini-cli），支持 JSON 流与 ACP 协议。',
    binaries: ['gemini'],
    versionArgs: ['--version'],
    protocol: 'stream-json',
    acpNative: true,
    acpArgs: ['--experimental-acp'],
    supportsChat: true,
    supportsTerminal: true,
    supportsResume: true,
    locationSupport: ['local', 'remote_ssh'],
    skillDirs: ['.agents/skills', '.gemini/skills'],
    mcpInjection: 'worktree_json',
    worktreeMcpFile: '.gemini/settings.json',
    installHint: 'npm install -g @google/gemini-cli',
    installCommand: 'npm install -g @google/gemini-cli',
    reasoningLevels: ['default', 'low', 'medium', 'high'],
  }),
  Object.freeze({
    id: 'antigravity-cli',
    name: 'Antigravity CLI',
    vendor: 'Google',
    group: 'international',
    description: 'Google Antigravity 官方命令行代理（agy），原生支持标准 ACP 长连接与 Team MCP，独立于开源 Gemini CLI 生态。',
    binaries: ['agy'],
    versionArgs: ['--version'],
    protocol: 'stream-json',
    acpNative: true,
    acpArgs: ['acp'],
    supportsChat: true,
    supportsTerminal: true,
    supportsResume: true,
    locationSupport: ['local', 'remote_ssh'],
    skillDirs: ['.agents/skills'],
    mcpInjection: 'acp_session',
    worktreeMcpFile: '',
    installHint: '通过 Antigravity 官方安装包安装 agy CLI',
    installCommand: '',
    reasoningLevels: ['default', 'low', 'medium', 'high', 'xhigh', 'max'],
  }),
  Object.freeze({
    id: 'opencode',
    name: 'OpenCode',
    vendor: 'OpenCode',
    group: 'opensource',
    description: 'MIT 开源多模型旗舰终端代理，原生支持 run --format json 与标准 ACP，兼容 OpenCode Go 等多供应商模型。',
    binaries: ['opencode'],
    versionArgs: ['--version'],
    protocol: 'stream-json',
    acpNative: true,
    acpArgs: ['acp'],
    supportsChat: true,
    supportsTerminal: true,
    supportsResume: true,
    locationSupport: ['local', 'remote_ssh'],
    skillDirs: ['.agents/skills', '.opencode/skills'],
    mcpInjection: 'worktree_json',
    worktreeMcpFile: 'opencode.json',
    installHint: 'curl -fsSL https://opencode.ai/install | bash 或 npm install -g opencode-ai',
    installCommand: 'curl -fsSL https://opencode.ai/install | bash',
    reasoningLevels: ['default', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
  }),
  Object.freeze({
    id: 'qwen-code',
    name: 'Qwen Code',
    vendor: 'Alibaba Qwen',
    group: 'domestic',
    description: '阿里通义千问官方开源终端代理，支持无头 JSON 流、Skills 与 MCP。',
    binaries: ['qwen'],
    versionArgs: ['--version'],
    protocol: 'stream-json',
    supportsChat: true,
    supportsTerminal: true,
    supportsResume: true,
    locationSupport: ['local', 'remote_ssh'],
    skillDirs: ['.agents/skills', '.qwen/skills'],
    mcpInjection: 'worktree_json',
    worktreeMcpFile: '.qwen/settings.json',
    installHint: 'npm install -g @qwen-code/qwen-code',
    installCommand: 'npm install -g @qwen-code/qwen-code',
    reasoningLevels: ['default', 'low', 'medium', 'high'],
  }),
  Object.freeze({
    id: 'kimi-cli',
    name: 'Kimi CLI',
    vendor: 'Moonshot AI',
    group: 'domestic',
    description: '月之暗面官方 Kimi Code 终端代理，支持百万级上下文、子代理与 MCP。',
    binaries: ['kimi'],
    versionArgs: ['--version'],
    protocol: 'stream-json',
    supportsChat: true,
    supportsTerminal: true,
    supportsResume: false,
    locationSupport: ['local', 'remote_ssh'],
    skillDirs: ['.agents/skills'],
    mcpInjection: 'flag_mcp_config',
    worktreeMcpFile: '',
    installHint: 'uv tool install kimi-cli',
    installCommand: 'uv tool install kimi-cli',
    reasoningLevels: ['default', 'low', 'medium', 'high'],
  }),
  Object.freeze({
    id: 'codebuddy-cli',
    name: 'CodeBuddy CLI',
    vendor: 'Tencent',
    group: 'domestic',
    description: '腾讯云官方终端编程代理（@tencent-ai/codebuddy-code），支持多模型与国内网络直连。',
    binaries: ['codebuddy'],
    versionArgs: ['--version'],
    protocol: 'stream-json',
    supportsChat: true,
    supportsTerminal: true,
    supportsResume: false,
    locationSupport: ['local', 'remote_ssh'],
    skillDirs: ['.agents/skills', '.codebuddy/skills'],
    mcpInjection: 'flag_mcp_config',
    worktreeMcpFile: '',
    installHint: 'npm install -g @tencent-ai/codebuddy-code',
    installCommand: 'npm install -g @tencent-ai/codebuddy-code',
    reasoningLevels: ['default', 'low', 'medium', 'high'],
  }),
  Object.freeze({
    id: 'cursor-agent',
    name: 'Cursor Agent CLI',
    vendor: 'Cursor',
    group: 'international',
    description: 'Cursor 官方命令行代理，支持非交互输出与终端交互模式。',
    binaries: ['cursor-agent', 'agent'],
    versionArgs: ['--version'],
    protocol: 'stream-json',
    supportsChat: true,
    supportsTerminal: true,
    supportsResume: true,
    locationSupport: ['local', 'remote_ssh'],
    skillDirs: ['.agents/skills', '.cursor/skills'],
    mcpInjection: 'worktree_json',
    worktreeMcpFile: '.cursor/mcp.json',
    installHint: 'curl https://cursor.com/install -fsS | bash',
    installCommand: 'curl https://cursor.com/install -fsS | bash',
    reasoningLevels: ['default', 'low', 'medium', 'high'],
  }),
  Object.freeze({
    id: 'kiro-cli',
    name: 'Kiro CLI',
    vendor: 'AWS',
    group: 'international',
    description: 'AWS 官方 Spec 驱动终端代理，原生支持标准 kiro-cli acp 协议。',
    binaries: ['kiro-cli'],
    versionArgs: ['--version'],
    protocol: 'acp',
    acpArgs: ['acp'],
    supportsChat: true,
    supportsTerminal: true,
    supportsResume: true,
    locationSupport: ['local', 'remote_ssh'],
    skillDirs: ['.agents/skills', '.kiro/skills'],
    mcpInjection: 'acp_session',
    worktreeMcpFile: '',
    installHint: '通过 AWS Kiro 官方脚本安装 kiro-cli',
    installCommand: '',
    reasoningLevels: ['default', 'low', 'medium', 'high', 'xhigh', 'max'],
  }),
  Object.freeze({
    id: 'copilot-cli',
    name: 'GitHub Copilot CLI',
    vendor: 'GitHub',
    group: 'international',
    description: 'GitHub 官方 Copilot 命令行代理，深度集成 Git 与 GitHub 工作流。',
    binaries: ['copilot'],
    versionArgs: ['--version'],
    protocol: 'stream-json',
    supportsChat: true,
    supportsTerminal: true,
    supportsResume: false,
    locationSupport: ['local', 'remote_ssh'],
    skillDirs: ['.agents/skills'],
    mcpInjection: 'prompt_only',
    worktreeMcpFile: '',
    installHint: 'npm install -g @github/copilot',
    installCommand: 'npm install -g @github/copilot',
    reasoningLevels: ['default', 'low', 'medium', 'high', 'xhigh', 'max'],
  }),
  Object.freeze({
    id: 'factory-droid',
    name: 'Factory Droid',
    vendor: 'Factory',
    group: 'international',
    description: 'Factory 官方终端工程代理（droid），擅长端到端编码与测试验证。',
    binaries: ['droid'],
    versionArgs: ['--version'],
    protocol: 'stream-json',
    supportsChat: true,
    supportsTerminal: true,
    supportsResume: false,
    locationSupport: ['local', 'remote_ssh'],
    skillDirs: ['.agents/skills'],
    mcpInjection: 'prompt_only',
    worktreeMcpFile: '',
    installHint: 'npm install -g @factory/cli',
    installCommand: 'npm install -g @factory/cli',
    reasoningLevels: ['default', 'low', 'medium', 'high', 'xhigh', 'max'],
  }),
  Object.freeze({
    id: 'pi-cli',
    name: 'Pi CLI (外部进程)',
    vendor: 'Pi',
    group: 'opensource',
    description: '独立安装的外部官方 pi 命令行代理，仅作为隔离 Worktree 子进程运行（可安装 pi-acp 桥接启用 ACP 长连接）。',
    binaries: ['pi'],
    acpBinaries: ['pi-acp'],
    acpArgs: [],
    acpInstallHint: 'npm install -g pi-acp',
    versionArgs: ['--version'],
    protocol: 'stream-json',
    supportsChat: true,
    supportsTerminal: true,
    supportsResume: false,
    locationSupport: ['local', 'remote_ssh'],
    skillDirs: ['.agents/skills'],
    mcpInjection: 'prompt_only',
    worktreeMcpFile: '',
    installHint: 'npm install -g @mariozechner/pi-coding-agent',
    installCommand: 'npm install -g @mariozechner/pi-coding-agent',
    reasoningLevels: ENGINE_REASONING_LEVELS,
  }),
  Object.freeze({
    id: 'aider',
    name: 'Aider',
    vendor: 'Aider',
    group: 'opensource',
    description: '经典 Git-native 开源终端结对编程代理。',
    binaries: ['aider'],
    versionArgs: ['--version'],
    protocol: 'pty',
    supportsChat: true,
    supportsTerminal: true,
    supportsResume: false,
    locationSupport: ['local', 'remote_ssh'],
    skillDirs: ['.agents/skills'],
    mcpInjection: 'prompt_only',
    worktreeMcpFile: '',
    installHint: 'pip install aider-chat',
    installCommand: 'pip install aider-chat',
    reasoningLevels: ['default'],
  }),
  Object.freeze({
    id: 'custom-acp',
    name: '自定义 ACP 代理',
    vendor: 'Custom',
    group: 'custom',
    description: '接入任意遵循 Agent Client Protocol (ACP) 标准的官方或企业内部 CLI。',
    binaries: [],
    versionArgs: [],
    protocol: 'acp',
    supportsChat: true,
    supportsTerminal: false,
    supportsResume: true,
    locationSupport: ['local', 'remote_ssh'],
    skillDirs: ['.agents/skills'],
    mcpInjection: 'acp_session',
    worktreeMcpFile: '',
    installHint: '在成员配置中填写 ACP 启动命令与参数',
    installCommand: '',
    reasoningLevels: ['default', 'low', 'medium', 'high'],
  }),
  Object.freeze({
    id: 'custom-cli',
    name: '自定义 CLI 代理',
    vendor: 'Custom',
    group: 'custom',
    description: '接入任意自定义命令行代理，支持无头模式或交互终端模式。',
    binaries: [],
    versionArgs: [],
    protocol: 'pty',
    supportsChat: true,
    supportsTerminal: true,
    supportsResume: false,
    locationSupport: ['local', 'remote_ssh'],
    skillDirs: ['.agents/skills'],
    mcpInjection: 'prompt_only',
    worktreeMcpFile: '',
    installHint: '在成员配置中填写 CLI 启动命令与参数模板',
    installCommand: '',
    reasoningLevels: ['default'],
  }),
]);

const ENGINE_BY_ID = new Map(OFFICIAL_ENGINE_CATALOG.map((engine) => [engine.id, engine]));

function getEngineSpec(engineId) {
  return ENGINE_BY_ID.get(String(engineId || '').trim()) || ENGINE_BY_ID.get('pi-studio');
}

function isValidEngineId(engineId) {
  return ENGINE_BY_ID.has(String(engineId || '').trim());
}

function listEngineSpecs() {
  return OFFICIAL_ENGINE_CATALOG.map((spec) => ({ ...spec }));
}

/**
 * Build interactive TUI invocation arguments for launching an official CLI
 * directly inside a Bot Terminal Wall PTY pane (no `-p` / headless print flags).
 */
function buildInteractiveCliInvocation(specInput, { bot = {}, sessionId = '', overlay = null, isolated = true } = {}) {
  const spec = typeof specInput === 'string' ? getEngineSpec(specInput) : (specInput || getEngineSpec(bot?.engineId));
  const model = String(bot?.engineModel || '').trim();
  const reasoning = String(bot?.engineReasoning || 'default').trim();
  const perm = String(bot?.enginePermissionMode || 'cli_default').trim();
  const extraOverlayArgs = Array.isArray(overlay?.extraArgs) ? overlay.extraArgs : [];
  const customArgs = Array.isArray(bot?.customEngine?.args) ? bot.customEngine.args : [];
  const cleanSessionId = String(sessionId || '').trim();

  switch (spec.id) {
    case 'claude-code': {
      const args = [];
      if (model) args.push('--model', model);
      if (reasoning !== 'default' && spec.reasoningLevels?.includes(reasoning)) args.push('--effort', reasoning);
      if (cleanSessionId) args.push('--resume', cleanSessionId);
      if (perm === 'workspace_auto') args.push('--permission-mode', 'acceptEdits');
      else if (perm === 'full_auto') args.push('--dangerously-skip-permissions');
      args.push(...extraOverlayArgs, ...customArgs);
      return { args, supportsBracketedPaste: true };
    }
    case 'codex': {
      const args = cleanSessionId ? ['resume', cleanSessionId] : [];
      if (model) args.push('--model', model);
      if (reasoning && reasoning !== 'default' && reasoning !== 'off') {
        args.push('-c', `model_reasoning_effort=${JSON.stringify(reasoning)}`);
      }
      if (perm === 'workspace_auto') {
        args.push('--sandbox', 'workspace-write');
      } else if (perm === 'full_auto') {
        args.push('--dangerously-bypass-approvals-and-sandbox');
      }
      if (!isolated) args.push('-c', 'approval_policy="on-request"');
      args.push(...extraOverlayArgs, ...customArgs);
      return { args, supportsBracketedPaste: true };
    }
    case 'opencode': {
      const args = [];
      if (model) args.push('--model', model);
      if (cleanSessionId) args.push('--session', cleanSessionId);
      args.push(...extraOverlayArgs, ...customArgs);
      return { args, supportsBracketedPaste: true };
    }
    case 'gemini-cli': {
      const args = [];
      if (model) args.push('-m', model);
      if (cleanSessionId) args.push('--resume', cleanSessionId);
      if (perm === 'full_auto') args.push('--yolo');
      args.push(...extraOverlayArgs, ...customArgs);
      return { args, supportsBracketedPaste: true };
    }
    case 'qwen-code': {
      const args = [];
      if (model) args.push('-m', model);
      if (cleanSessionId) args.push('--resume', cleanSessionId);
      if (perm === 'full_auto') args.push('--yolo');
      args.push(...extraOverlayArgs, ...customArgs);
      return { args, supportsBracketedPaste: true };
    }
    case 'cursor-agent': {
      const args = [];
      if (model) args.push('--model', model);
      if (cleanSessionId) args.push('--resume', cleanSessionId);
      if (perm === 'full_auto') args.push('--force');
      args.push(...extraOverlayArgs, ...customArgs);
      return { args, supportsBracketedPaste: true };
    }
    case 'kiro-cli': {
      const args = ['chat'];
      if (model) args.push('--model', model);
      if (reasoning !== 'default' && spec.reasoningLevels?.includes(reasoning)) args.push('--effort', reasoning);
      if (cleanSessionId) args.push('--resume');
      args.push(...extraOverlayArgs, ...customArgs);
      return { args, supportsBracketedPaste: true };
    }
    case 'kimi-cli': {
      const args = [];
      if (model) args.push('--model', model);
      if (perm === 'full_auto') args.push('--yolo');
      args.push(...extraOverlayArgs, ...customArgs);
      return { args, supportsBracketedPaste: true };
    }
    case 'codebuddy-cli': {
      const args = [];
      if (model) args.push('--model', model);
      if (perm === 'full_auto') args.push('--dangerously-skip-permissions');
      args.push(...extraOverlayArgs, ...customArgs);
      return { args, supportsBracketedPaste: true };
    }
    case 'antigravity-cli': {
      const args = [];
      if (model) args.push('--model', model);
      if (cleanSessionId) args.push('--resume', cleanSessionId);
      if (reasoning && reasoning !== 'default' && reasoning !== 'off') {
        args.push('--effort', reasoning);
      }
      if (perm === 'full_auto') args.push('--dangerously-skip-permissions');
      else if (perm === 'workspace_auto') args.push('--mode', 'accept-edits');
      args.push(...extraOverlayArgs, ...customArgs);
      return { args, supportsBracketedPaste: true };
    }
    case 'copilot-cli': {
      const args = [];
      if (model) args.push('--model', model);
      if (reasoning !== 'default' && spec.reasoningLevels?.includes(reasoning)) args.push('--effort', reasoning);
      if (perm === 'full_auto') args.push('--allow-all-tools');
      args.push(...extraOverlayArgs, ...customArgs);
      return { args, supportsBracketedPaste: true };
    }
    case 'factory-droid': {
      const args = [];
      if (model) args.push('--model', model);
      if (reasoning !== 'default' && spec.reasoningLevels?.includes(reasoning)) args.push('--reasoning-effort', reasoning);
      if (perm === 'full_auto') args.push('--auto', 'high');
      else if (perm === 'workspace_auto') args.push('--auto', 'medium');
      args.push(...extraOverlayArgs, ...customArgs);
      return { args, supportsBracketedPaste: true };
    }
    case 'pi-cli': {
      const args = [];
      if (model) args.push('--model', model);
      if (reasoning && reasoning !== 'default') args.push('--thinking', reasoning);
      args.push(...extraOverlayArgs, ...customArgs);
      return { args, supportsBracketedPaste: true };
    }
    case 'aider': {
      const args = [];
      if (model) args.push('--model', model);
      if (perm === 'full_auto') args.push('--yes-always');
      args.push(...extraOverlayArgs, ...customArgs);
      return { args, supportsBracketedPaste: true };
    }
    default: {
      const args = customArgs.filter((arg) => !String(arg).includes('{{prompt}}'));
      args.push(...extraOverlayArgs);
      return { args, supportsBracketedPaste: true };
    }
  }
}

module.exports = {
  CAPABILITY_MODES,
  ENGINE_LAUNCH_MODES,
  ENGINE_PERMISSION_MODES,
  ENGINE_REASONING_LEVELS,
  OFFICIAL_ENGINE_CATALOG,
  buildInteractiveCliInvocation,
  getEngineSpec,
  isValidEngineId,
  listEngineSpecs,
};

'use strict';

const catalog = require('./catalog.cjs');
const discovery = require('./discovery.cjs');
const capabilityOverlay = require('./capability-overlay.cjs');
const teamMcpBridge = require('./team-mcp-bridge.cjs');
const { executePiStudioAdapter } = require('./adapters/pi-studio-adapter.cjs');
const { executeStreamCliAdapter } = require('./adapters/stream-cli-adapter.cjs');
const { executeAcpAdapter } = require('./adapters/acp-adapter.cjs');
const { executePtyAdapter } = require('./adapters/pty-adapter.cjs');

/**
 * Unified Team Agent Engine router.
 *
 * - Routes `pi-studio` to the native Pi Durable adapter.
 * - For external official CLIs:
 *   1. Validates execution location (`local` vs configured SSH `remote_hosts`).
 *   2. Prepares Worktree-scoped Skill symlinks + `.git/info/exclude` + per-run
 *      temporary MCP config + loopback `pi-studio-team` MCP bridge.
 *   3. Dispatches to the engine's primary protocol (`acp`, `stream-json`, or `pty`).
 *   4. Guarantees 100% cleanup of overlays and temporary tokens in `finally`.
 */

async function executeRemoteHostTask({ task, bot, prompt }) {
  const remoteHosts = require('../../remote-hosts/index.cjs');
  const host = remoteHosts.getHost(bot.executionHostId);
  if (!host) {
    throw new Error(`成员「${bot.name}」绑定的远程主机不存在，请重新选择执行主机`);
  }
  const workspaces = remoteHosts.listWorkspaces(host.id) || [];
  const targetWorkspace = workspaces[0];
  const remoteCwd = targetWorkspace?.remotePath || host.defaultWorkdir || '~';
  const spec = catalog.getEngineSpec(bot.engineId);

  const launch = await remoteHosts.launchPlacement({
    hostId: host.id,
    workspacePath: remoteCwd,
    title: `#${task.seqNo} ${task.title}`,
    command: spec.binaries?.[0] || bot.customEngine?.binaryPath || 'pi',
    prompt,
    model: bot.engineModel || '',
  });
  if (!launch?.ok) {
    throw new Error(launch?.message || `无法在远程主机「${host.name}」启动 ${spec.name}`);
  }
  return {
    conversationId: '',
    engineSessionId: launch.placement?.requestKey || '',
    status: 'completed',
    summary: `已派发至远程主机「${host.name}」（${remoteCwd}）执行`,
    tokens: 0,
    costUsd: 0,
    transcript: [
      { role: 'user', content: [{ type: 'text', text: prompt }], timestamp: Date.now() },
      {
        role: 'assistant',
        content: [{ type: 'text', text: `任务已提交至远程主机「${host.name}」路径 ${remoteCwd}（Placement: ${launch.placement?.requestKey || '-'}）。` }],
        timestamp: Date.now(),
      },
    ],
  };
}

async function executeWithEngineAdapter({
  task,
  bot,
  run,
  worktreeInfo,
  prompt,
  signal,
  onTeamChange,
  onTranscriptUpdate,
}) {
  const spec = catalog.getEngineSpec(bot?.engineId);

  if (spec.id === 'pi-studio') {
    return executePiStudioAdapter({ task, bot, run, worktreeInfo, prompt, signal, onTranscriptUpdate });
  }

  if (bot?.executionHostId && bot.executionHostId !== 'local') {
    return executeRemoteHostTask({ task, bot, prompt });
  }

  const overlay = await capabilityOverlay.prepareCapabilityOverlay({
    task,
    bot,
    executionCwd: worktreeInfo.cwd,
    isolated: Boolean(worktreeInfo.isolated),
    onTeamChange,
  });

  const effectivePrompt = overlay.skillPromptBlock
    ? `${prompt}\n${overlay.skillPromptBlock}`
    : prompt;

  try {
    if (bot.engineLaunchMode === 'terminal' || spec.protocol === 'pty') {
      return await executePtyAdapter({
        task,
        bot,
        worktreeInfo,
        prompt: effectivePrompt,
        overlay,
        signal,
        onTranscriptUpdate,
      });
    }
    if (spec.protocol === 'acp') {
      return await executeAcpAdapter({
        task,
        bot,
        worktreeInfo,
        prompt: effectivePrompt,
        overlay,
        signal,
        onTranscriptUpdate,
      });
    }
    return await executeStreamCliAdapter({
      task,
      bot,
      worktreeInfo,
      prompt: effectivePrompt,
      overlay,
      signal,
      onTranscriptUpdate,
    });
  } finally {
    overlay.cleanup();
  }
}

module.exports = {
  ...catalog,
  ...discovery,
  ...capabilityOverlay,
  ...teamMcpBridge,
  executeAcpAdapter,
  executePiStudioAdapter,
  executePtyAdapter,
  executeStreamCliAdapter,
  executeWithEngineAdapter,
};

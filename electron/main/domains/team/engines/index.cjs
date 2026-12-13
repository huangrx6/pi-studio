'use strict';

const catalog = require('./catalog.cjs');
const discovery = require('./discovery.cjs');
const capabilityOverlay = require('./capability-overlay.cjs');
const teamMcpBridge = require('./team-mcp-bridge.cjs');
const {
  executePiStudioAdapter,
  updateActivePiStudioPermissionMode,
} = require('./adapters/pi-studio-adapter.cjs');
const { executeStreamCliAdapter } = require('./adapters/stream-cli-adapter.cjs');
const {
  cancelPendingAcpPermission,
  closeAcpSession,
  closeAcpSessionsForBot,
  executeAcpAdapter,
  getAcpPoolStats,
  hasPendingAcpPermission,
  registerPendingAcpPermission,
  resolveAcpPermissionRequest,
  shutdownAcpSessions,
  updateActiveAcpTurnPermissionMode,
} = require('./adapters/acp-adapter.cjs');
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

function splitCliArgs(raw) {
  const input = String(raw || '').trim();
  if (!input) return [];
  const args = [];
  let current = '';
  let quote = '';
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (quote) {
      if (ch === quote) quote = '';
      else if (ch === '\\' && quote === '"' && i + 1 < input.length) current += input[++i];
      else current += ch;
      continue;
    }
    if (ch === '"' || ch === '\'') {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current) {
        args.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (current) args.push(current);
  return args;
}

function applyEngineSettingsToBot(bot, enginePref) {
  if (!bot || !enginePref || typeof enginePref !== 'object') return bot;
  const botCustom = bot.customEngine && typeof bot.customEngine === 'object' ? bot.customEngine : {};
  const prefArgs = splitCliArgs(enginePref.extraArgs);
  const botArgs = Array.isArray(botCustom.args) ? botCustom.args : [];
  const mergedArgs = [...prefArgs, ...botArgs];
  const mergedBinary = (typeof botCustom.binaryPath === 'string' && botCustom.binaryPath.trim())
    ? botCustom.binaryPath.trim()
    : (typeof enginePref.binaryOverride === 'string' ? enginePref.binaryOverride.trim() : '');

  return {
    ...bot,
    engineModel: bot.engineModel || enginePref.defaultModel || '',
    engineReasoning: bot.engineReasoning && bot.engineReasoning !== 'default'
      ? bot.engineReasoning
      : (enginePref.defaultReasoning || 'default'),
    enginePermissionMode: bot.enginePermissionMode && bot.enginePermissionMode !== 'cli_default'
      ? bot.enginePermissionMode
      : (enginePref.defaultPermissionMode || 'cli_default'),
    customEngine: {
      ...botCustom,
      ...(mergedBinary ? { binaryPath: mergedBinary } : {}),
      ...(mergedArgs.length ? { args: mergedArgs } : {}),
    },
  };
}

function readEnginePreferenceSafe(engineId) {
  try {
    const { getTeamSettings } = require('../team-store.cjs');
    return getTeamSettings().engines?.[engineId] || null;
  } catch {
    return null;
  }
}

async function shouldPreferAcp(spec, effectiveBot) {
  if (spec.protocol === 'acp') return true;
  if (effectiveBot?.customEngine?.preferProtocol === 'stream-json') return false;
  if (spec.acpNative && !effectiveBot?.customEngine?.binaryPath) return true;
  if (Array.isArray(spec.acpBinaries) && spec.acpBinaries.length > 0 && !effectiveBot?.customEngine?.binaryPath) {
    try {
      const { probe } = await discovery.resolveEngineBinary(spec.id, effectiveBot.customEngine);
      return Boolean(probe?.acpAvailable && probe?.acpMode === 'bridge');
    } catch {
      return false;
    }
  }
  return false;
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
  onPermissionRequest,
  sessionPoolKey = '',
  keepAlive,
}) {
  const spec = catalog.getEngineSpec(bot?.engineId);
  const effectiveBot = spec.id === 'pi-studio'
    ? bot
    : applyEngineSettingsToBot(bot, readEnginePreferenceSafe(spec.id));

  if (spec.id === 'pi-studio') {
    return executePiStudioAdapter({ task, bot: effectiveBot, run, worktreeInfo, prompt, signal, onTranscriptUpdate });
  }

  if (effectiveBot?.executionHostId && effectiveBot.executionHostId !== 'local') {
    return executeRemoteHostTask({ task, bot: effectiveBot, prompt });
  }

  const overlay = await capabilityOverlay.prepareCapabilityOverlay({
    task,
    bot: effectiveBot,
    executionCwd: worktreeInfo.cwd,
    isolated: Boolean(worktreeInfo.isolated),
    onTeamChange,
  });

  const effectivePrompt = overlay.skillPromptBlock
    ? `${prompt}\n${overlay.skillPromptBlock}`
    : prompt;

  let overlayClaimed = false;
  try {
    if (effectiveBot.engineLaunchMode === 'terminal' || spec.protocol === 'pty') {
      return await executePtyAdapter({
        task,
        bot: effectiveBot,
        worktreeInfo,
        prompt: effectivePrompt,
        overlay,
        signal,
        onTranscriptUpdate,
      });
    }
    const preferAcp = await shouldPreferAcp(spec, effectiveBot);
    if (preferAcp) {
      return await executeAcpAdapter({
        task,
        bot: effectiveBot,
        worktreeInfo,
        prompt: effectivePrompt,
        overlay,
        onOverlayClaimed: () => { overlayClaimed = true; },
        signal,
        onTranscriptUpdate,
        onPermissionRequest,
        sessionPoolKey,
        keepAlive,
      });
    }
    return await executeStreamCliAdapter({
      task,
      bot: effectiveBot,
      worktreeInfo,
      prompt: effectivePrompt,
      overlay,
      signal,
      onTranscriptUpdate,
    });
  } finally {
    if (!overlayClaimed) overlay.cleanup();
  }
}

module.exports = {
  ...catalog,
  ...discovery,
  ...capabilityOverlay,
  ...teamMcpBridge,
  applyEngineSettingsToBot,
  cancelPendingAcpPermission,
  closeAcpSession,
  closeAcpSessionsForBot,
  executeAcpAdapter,
  executePiStudioAdapter,
  executePtyAdapter,
  executeStreamCliAdapter,
  executeWithEngineAdapter,
  getAcpPoolStats,
  hasPendingAcpPermission,
  registerPendingAcpPermission,
  resolveAcpPermissionRequest,
  shutdownAcpSessions,
  splitCliArgs,
  updateActiveAcpTurnPermissionMode,
  updateActivePiStudioPermissionMode,
};

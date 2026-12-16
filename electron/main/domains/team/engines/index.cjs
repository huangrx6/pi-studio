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

const { executeRemoteHostTask } = require('./adapters/remote-adapter.cjs');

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
    // The agent editor exposes cli_default as an explicit choice. An
    // engine-wide full_auto preference must not override that choice.
    enginePermissionMode: bot.enginePermissionMode && (bot.roleId || bot.enginePermissionMode !== 'cli_default')
      ? bot.enginePermissionMode
      : (enginePref.defaultPermissionMode || 'cli_default'),
    harnessProfileId: (typeof bot.harnessProfileId === 'string' && bot.harnessProfileId.trim())
      ? bot.harnessProfileId.trim()
      : (typeof bot.harnessId === 'string' && bot.harnessId.trim())
        ? bot.harnessId.trim()
        : (typeof enginePref.harnessProfileId === 'string' ? enginePref.harnessProfileId.trim() : ''),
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

/**
 * Strictly opt-in Harness addendum injection for external CLI engines.
 * Only appends when the engine (or bot) explicitly selects a Harness profile,
 * the profile exists, its `addendum` section is enabled, and `customInstructions`
 * is non-empty. Never injects by default.
 */
function resolveExternalEngineHarnessBlock(harnessProfileId) {
  const id = typeof harnessProfileId === 'string' ? harnessProfileId.trim() : '';
  if (!id) return '';
  try {
    const { getHarnessProfileById } = require('../../../core/app-settings.cjs');
    const profile = getHarnessProfileById(id);
    if (!profile || profile.sections?.addendum === false) return '';
    const instructions = String(profile.customInstructions || '').trim();
    if (!instructions) return '';
    const title = String(profile.name || profile.id || 'Harness').trim();
    return `【附加指令（Harness · ${title}）】\n${instructions}`;
  } catch {
    return '';
  }
}

function resolveExternalEngineOpenUIBlock(harnessProfileId, cwd = '', existingBlock = '') {
  try {
    const { getTeamSettings } = require('../team-store.cjs');
    if (getTeamSettings().boardAutoDraw === false) return '';
    const { getHarnessProfile, getHarnessProfileById } = require('../../../core/app-settings.cjs');
    const id = typeof harnessProfileId === 'string' ? harnessProfileId.trim() : '';
    const profile = (id && getHarnessProfileById(id)) || getHarnessProfile(cwd || '');
    if (profile?.sections?.openui === false) return '';
    if (typeof existingBlock === 'string' && /```openui\b/i.test(existingBlock)) return '';
    const { OPENUI_PROMPT } = require('../../../core/openui-prompt.cjs');
    const instructions = String(profile?.sectionOverrides?.openui || OPENUI_PROMPT).trim();
    if (!instructions) return '';
    return `【交互画板（OpenUI）】\n${instructions}`;
  } catch {
    return '';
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
  mentions,
  userImages,
  signal = new AbortController().signal,
  onTeamChange,
  onTranscriptUpdate,
  onPermissionRequest,
  sessionPoolKey = '',
  keepAlive,
}) {
  if (bot?.engineId && !catalog.isValidEngineId(bot.engineId)) throw new Error('智能体执行引擎不存在');
  const spec = catalog.getEngineSpec(bot?.engineId);
  const effectiveBot = spec.id === 'pi-studio'
    ? bot
    : applyEngineSettingsToBot(bot, readEnginePreferenceSafe(spec.id));

  const harnessBlock = spec.id === 'pi-studio'
    ? ''
    : resolveExternalEngineHarnessBlock(effectiveBot?.harnessProfileId);
  const openuiBlock = spec.id === 'pi-studio' || task?.ephemeral
    ? ''
    : resolveExternalEngineOpenUIBlock(effectiveBot?.harnessProfileId, worktreeInfo?.cwd, harnessBlock);
  const promptWithHarness = [prompt, harnessBlock, openuiBlock].filter(Boolean).join('\n\n');

  if (effectiveBot?.executionHostId && effectiveBot.executionHostId !== 'local') {
    // Local CLI overrides can include local paths and private arguments.
    return executeRemoteHostTask({ task, bot: { ...effectiveBot, customEngine: bot.customEngine }, prompt: promptWithHarness, signal, userImages });
  }

  if (spec.id === 'pi-studio') {
    return executePiStudioAdapter({ task, bot: effectiveBot, run, worktreeInfo, prompt, mentions, userImages, signal, onTranscriptUpdate });
  }

  const overlay = await capabilityOverlay.prepareCapabilityOverlay({
    task,
    bot: effectiveBot,
    executionCwd: worktreeInfo.cwd,
    isolated: Boolean(worktreeInfo.isolated),
    onTeamChange,
  });

  const effectivePrompt = overlay.skillPromptBlock
    ? `${promptWithHarness}\n${overlay.skillPromptBlock}`
    : promptWithHarness;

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
  resolveExternalEngineHarnessBlock,
  resolveExternalEngineOpenUIBlock,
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

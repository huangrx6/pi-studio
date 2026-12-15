'use strict';

const { spawn } = require('node:child_process');
const readline = require('node:readline');
const { resolveEngineBinary } = require('../discovery.cjs');
const { createStreamUpdates } = require('../../team-stream-updates.cjs');
const {
  DETACHED_SPAWN,
  appendThought,
  transcriptTimeline,
  createTailBuffer,
  killProcessTree,
  truncateToolArguments,
} = require('./process-utils.cjs');

const ACP_HANDSHAKE_TIMEOUT_MS = 30_000;
const ACP_SESSION_NEW_TIMEOUT_MS = 60_000;
const ACP_EMIT_INTERVAL_MS = 250;
const ACP_IDLE_TTL_MS = 10 * 60_000;
const ACP_IDLE_SWEEP_MS = 60_000;
const MAX_ACP_TEXT_CHARS = 196_608;
const MAX_ACP_STDERR_CHARS = 32_768;

// Long-lived ACP session pool: poolKey -> AcpClientSession
const sessionPool = new Map();
// All currently live ACP client sessions (including in-flight turns not yet returned to pool)
const activeSessions = new Set();
// Live pending human permission approvals: messageId -> { resolve, options, botId, onAllowAllTurn, onAutoApproved }
const pendingPermissions = new Map();
let idleSweepTimer = null;

function ensureIdleSweep() {
  if (idleSweepTimer) return;
  idleSweepTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of sessionPool.entries()) {
      if (!entry.busy && now - entry.lastUsedAt >= ACP_IDLE_TTL_MS) {
        sessionPool.delete(key);
        entry.destroy();
      }
    }
    if (sessionPool.size === 0 && idleSweepTimer) {
      clearInterval(idleSweepTimer);
      idleSweepTimer = null;
    }
  }, ACP_IDLE_SWEEP_MS);
  idleSweepTimer.unref?.();
}

function registerPendingAcpPermission(messageId, entry) {
  if (!messageId) return;
  pendingPermissions.set(messageId, entry);
}

function hasPendingAcpPermission(messageId) {
  return Boolean(messageId && pendingPermissions.has(messageId));
}

function resolveAcpPermissionRequest(messageId, { optionId = '', decision = '', reply = '', allowAllTurn = false } = {}) {
  const entry = pendingPermissions.get(messageId);
  if (!entry) return false;
  pendingPermissions.delete(messageId);
  const options = Array.isArray(entry.options) ? entry.options : [];

  let chosen = optionId ? options.find((o) => o.optionId === optionId) : null;
  // Studio's grants are scoped to the turn or board. Never persist them at provider level.
  if (!chosen && ['allow_once', 'allow_turn', 'allow_always', 'deny'].includes(decision)) {
    chosen = options.find(o => o.kind === (decision === 'deny' ? 'reject_once' : 'allow_once'));
  } else if (!chosen) {
    const normalized = String(decision || reply || '').trim().toLowerCase();
    if (normalized && options.length > 0) {
      chosen = options.find((o) => String(o.name || '').trim().toLowerCase() === normalized) || null;
    }
    if (!chosen) {
      if (/(?:不|勿|别|莫)\s*(?:允许|同意|批准|通过)|拒绝|取消|禁止|\b(?:don't|do\s+not|not)\s+(?:allow|approve|ok|yes)\b|\b(?:reject|deny|cancel|refuse|decline|no)\b/i.test(normalized)) {
        chosen = options.find((o) => o.kind === 'reject_once') || options.find((o) => o.kind === 'reject_always') || null;
      } else if (/始终|总是|\balways\b|allow_always/i.test(normalized)) {
        chosen = options.find((o) => o.kind === 'allow_always') || options.find((o) => o.kind === 'allow_once') || null;
      } else if (/允许|同意|批准|通过|\b(?:allow|yes|ok|approve)\b/i.test(normalized)) {
        chosen = options.find((o) => o.kind === 'allow_once') || options.find((o) => o.kind === 'allow_always') || null;
      }
    }
  }

  const isAllowChoice = Boolean(chosen && !String(chosen.kind || '').startsWith('reject'));
  if (allowAllTurn && isAllowChoice) {
    try {
      entry.onAllowAllTurn?.();
    } catch {
      // ignore
    }
  }

  entry.resolve(
    chosen
      ? { outcome: { outcome: 'selected', optionId: chosen.optionId } }
      : { outcome: { outcome: 'cancelled' } },
  );
  return true;
}

function updateActiveAcpTurnPermissionMode(botId, nextMode) {
  if (!botId || !nextMode) return 0;
  let updated = 0;
  for (const session of activeSessions) {
    if (session.activeTurn && session.activeTurn.botId === botId) {
      session.activeTurn.permissionMode = nextMode;
      updated += 1;
    }
  }
  const autoAllow = nextMode === 'full_auto';
  if (autoAllow) {
    for (const [messageId, entry] of [...pendingPermissions.entries()]) {
      if (entry.botId !== botId) continue;
      pendingPermissions.delete(messageId);
      const options = Array.isArray(entry.options) ? entry.options : [];
      const chosen = options.find(o => o.kind === 'allow_once');
      try {
        if (chosen) entry.onAutoApproved?.(chosen.name || '自动放行', nextMode);
      } catch {
        // ignore
      }
      entry.resolve(
        chosen
          ? { outcome: { outcome: 'selected', optionId: chosen.optionId } }
          : { outcome: { outcome: 'cancelled' } },
      );
      updated += 1;
    }
  }
  return updated;
}

function cancelPendingAcpPermission(messageId) {
  const entry = pendingPermissions.get(messageId);
  if (!entry) return false;
  pendingPermissions.delete(messageId);
  entry.resolve({ outcome: { outcome: 'cancelled' } });
  return true;
}

function flattenAcpConfigOptionValues(option) {
  const out = [];
  const rawOptions = Array.isArray(option?.options) ? option.options : [];
  for (const item of rawOptions) {
    if (!item || typeof item !== 'object') continue;
    if (Array.isArray(item.options)) {
      for (const nested of item.options) {
        if (nested && typeof nested.value === 'string' && nested.value.trim()) {
          out.push(nested.value.trim());
        }
      }
    } else if (typeof item.value === 'string' && item.value.trim()) {
      out.push(item.value.trim());
    }
  }
  return out;
}

function findAcpConfigOption(configOptions, predicates) {
  if (!Array.isArray(configOptions)) return null;
  for (const predicate of predicates) {
    const found = configOptions.find((opt) => opt && typeof opt === 'object' && predicate(opt));
    if (found) return found;
  }
  return null;
}

function acpEffortOption(options) {
  return findAcpConfigOption(options, [
    opt => opt.category === 'thought_level',
    opt => ['effort', 'reasoning_effort', 'reasoning', 'thinking_level', 'variant'].includes(opt.id),
  ]);
}

function rememberSessionModels(session, bot, workspace) {
  if (bot.executionHostId && bot.executionHostId !== 'local') return;
  const option = findAcpConfigOption(session.configOptions, [opt => opt.category === 'model', opt => opt.id === 'model']);
  const active = option?.currentValue || session.models?.currentModelId;
  const effort = acpEffortOption(session.configOptions);
  require('../model-options.cjs').rememberModels(bot.engineId, workspace, [
    ...flattenAcpConfigOptionValues(option),
    ...(Array.isArray(session.models?.availableModels) ? session.models.availableModels.map(m => m?.modelId || m?.id) : []),
    active, session.models?.currentModelId,
  ], active, effort && Array.isArray(effort.options) ? flattenAcpConfigOptionValues(effort) : undefined);
}

function isRpcMethodNotFound(err) {
  if (!err) return false;
  if (err.code === -32601) return true;
  const msg = String(err.message || '');
  return /method not found|not implemented|unsupported/i.test(msg);
}

function resolveAcpModelValue(requestedModel, { configOptions = [], models = null } = {}) {
  const req = String(requestedModel || '').trim();
  if (!req) return '';

  const modelOption = findAcpConfigOption(configOptions, [
    (opt) => opt.category === 'model',
    (opt) => opt.id === 'model',
  ]);
  const optionValues = modelOption
    ? flattenAcpConfigOptionValues(modelOption)
    : (Array.isArray(models?.availableModels)
      ? models.availableModels
          .map((m) => String(m?.modelId || m?.id || '').trim())
          .filter(Boolean)
      : []);
  const currentValue = String(modelOption?.currentValue || models?.currentModelId || '').trim();

  if (optionValues.length === 0) return req;

  const exact = optionValues.find((v) => v === req);
  if (exact) return exact;

  const lowerReq = req.toLowerCase();
  const ciExact = optionValues.find((v) => v.toLowerCase() === lowerReq);
  if (ciExact) return ciExact;

  // Bare model ID (e.g. `deepseek-v4.1-flash`) when the ACP agent uses `provider/model`.
  if (!req.includes('/')) {
    const currentProvider = currentValue.includes('/')
      ? currentValue.slice(0, currentValue.indexOf('/'))
      : '';
    if (currentProvider) {
      const prefixed = `${currentProvider}/${req}`.toLowerCase();
      const providerMatch = optionValues.find((v) => v.toLowerCase() === prefixed);
      if (providerMatch) return providerMatch;
    }
    const suffixMatches = optionValues.filter((v) => {
      const slash = v.indexOf('/');
      return slash > 0 && v.slice(slash + 1).toLowerCase() === lowerReq;
    });
    if (suffixMatches.length === 1) return suffixMatches[0];
    if (suffixMatches.length > 1) {
      const preferred = suffixMatches.find((v) => v.toLowerCase().startsWith('opencode/'));
      return preferred || suffixMatches[0];
    }
  }

  return req;
}

async function applyAcpSessionPreferences(session, { model = '', reasoning = '' } = {}) {
  const requestedModel = String(model || '').trim();
  if (requestedModel) {
    const modelOption = findAcpConfigOption(session.configOptions, [
      (opt) => opt.category === 'model',
      (opt) => opt.id === 'model',
    ]);
    const targetModel = resolveAcpModelValue(requestedModel, {
      configOptions: session.configOptions,
      models: session.models,
    });
    const currentModel = String(session.appliedModel || modelOption?.currentValue || session.models?.currentModelId || '').trim();

    if (targetModel && targetModel !== currentModel) {
      if (modelOption) {
        try {
          const res = await session.callRpc('session/set_config_option', {
            sessionId: session.sessionId,
            configId: modelOption.id,
            value: targetModel,
          }, ACP_HANDSHAKE_TIMEOUT_MS);
          if (Array.isArray(res?.configOptions)) session.configOptions = res.configOptions;
          session.appliedModel = targetModel;
        } catch (err) {
          if (isRpcMethodNotFound(err)) {
            await session.callRpc('session/set_model', {
              sessionId: session.sessionId,
              modelId: targetModel,
            }, ACP_HANDSHAKE_TIMEOUT_MS);
            session.appliedModel = targetModel;
          } else {
            throw err;
          }
        }
      } else {
        try {
          await session.callRpc('session/set_model', {
            sessionId: session.sessionId,
            modelId: targetModel,
          }, ACP_HANDSHAKE_TIMEOUT_MS);
          session.appliedModel = targetModel;
        } catch (err) {
          if (!isRpcMethodNotFound(err)) throw err;
          try {
            const res = await session.callRpc('session/set_config_option', {
              sessionId: session.sessionId,
              configId: 'model',
              value: targetModel,
            }, ACP_HANDSHAKE_TIMEOUT_MS);
            if (Array.isArray(res?.configOptions)) session.configOptions = res.configOptions;
            session.appliedModel = targetModel;
          } catch (fallbackErr) {
            if (!isRpcMethodNotFound(fallbackErr)) throw fallbackErr;
            throw new Error('该引擎不支持切换模型，请选择引擎默认模型。');
          }
        }
      }
    }
  }

  const requestedReasoning = String(reasoning || '').trim().toLowerCase();
  if (requestedReasoning && requestedReasoning !== 'default') {
    const reasoningOption = acpEffortOption(session.configOptions);
    if (reasoningOption) {
      const values = flattenAcpConfigOptionValues(reasoningOption);
      const { normalizeThinkingLevels } = require('../../../models/index.cjs');
      const matched = values.length > 0
        ? values.find(v => v.toLowerCase() === requestedReasoning)
          ?? values.find(v => normalizeThinkingLevels([v])[0] === requestedReasoning)
        : requestedReasoning;
      if (matched && matched !== String(reasoningOption.currentValue || '').trim()) {
        try {
          const res = await session.callRpc('session/set_config_option', {
            sessionId: session.sessionId,
            configId: reasoningOption.id,
            value: matched,
          }, ACP_HANDSHAKE_TIMEOUT_MS);
          if (Array.isArray(res?.configOptions)) session.configOptions = res.configOptions;
        } catch {
          // Best-effort: not every model or ACP server supports every reasoning level.
        }
      }
    }
  }
}

function buildAcpSpawnConfig(spec, probe, bot) {
  const useBridge = probe.acpMode === 'bridge' && probe.acpBinaryPath;
  const binaryPath = useBridge ? probe.acpBinaryPath : (probe.acpBinaryPath || probe.binaryPath);
  const extraArgs = Array.isArray(bot?.customEngine?.args) && bot.customEngine.args.length
    ? bot.customEngine.args
    : [];
  const baseArgs = useBridge
    ? (Array.isArray(spec.acpArgs) ? spec.acpArgs : [])
    : (Array.isArray(spec.acpArgs) ? spec.acpArgs : ['acp']);
  const acpArgs = spec.group === 'custom'
    ? (extraArgs.length ? extraArgs : baseArgs)
    : [...baseArgs, ...extraArgs];
  return { binaryPath, acpArgs };
}

function createAcpClientSession({ binaryPath, acpArgs, cwd, env, specName }) {
  const stderrBuf = createTailBuffer(MAX_ACP_STDERR_CHARS, '');
  const child = spawn(binaryPath, acpArgs, {
    cwd,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: DETACHED_SPAWN,
    windowsHide: true,
  });

  let nextId = 1;
  let closed = false;
  let spawnError = null;
  let killTimer = null;
  const pending = new Map();

  const session = {
    child,
    cwd,
    binaryPath,
    sessionId: '',
    initialized: false,
    configOptions: [],
    models: null,
    appliedModel: '',
    busy: false,
    lastUsedAt: Date.now(),
    activeTurn: null,
    overlay: null,
    isAlive() {
      return !closed && !spawnError && child.exitCode === null && !child.killed;
    },
    sendRpc(payload) {
      if (closed || !child.stdin || !child.stdin.writable) return;
      try {
        child.stdin.write(`${JSON.stringify(payload)}\n`);
      } catch {
        // ignore broken pipe
      }
    },
    callRpc(method, params = {}, timeoutMs = 0) {
      if (spawnError) return Promise.reject(spawnError);
      if (closed) return Promise.reject(new Error(`${specName} ACP 会话已关闭`));
      const id = nextId;
      nextId += 1;
      return new Promise((resolve, reject) => {
        let timer = null;
        if (timeoutMs > 0) {
          timer = setTimeout(() => {
            if (!pending.has(id)) return;
            pending.delete(id);
            reject(new Error(`${specName} ACP 请求 ${method} 超时（${Math.round(timeoutMs / 1000)}s）`));
          }, timeoutMs);
          timer.unref?.();
        }
        pending.set(id, { resolve, reject, timer });
        session.sendRpc({ jsonrpc: '2.0', id, method, params });
      });
    },
    destroy() {
      if (closed) return;
      closed = true;
      activeSessions.delete(session);
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = null;
      }
      const activeTurn = session.activeTurn;
      session.activeTurn = null;
      try {
        activeTurn?.abortPermissions?.();
      } catch {
        // ignore
      }
      const ownedOverlay = session.overlay;
      session.overlay = null;
      try {
        ownedOverlay?.cleanup?.();
      } catch {
        // ignore
      }
      rejectAllPending(new Error('ACP 会话已结束'));
      try {
        rl.close();
        child.stdin?.end();
        killProcessTree(child, 'SIGTERM');
        if (child.exitCode === null) {
          killTimer = setTimeout(() => {
            killTimer = null;
            if (child.exitCode === null) killProcessTree(child, 'SIGKILL');
          }, 3_000);
          killTimer.unref?.();
        }
      } catch {
        // ignore
      }
    },
  };

  function rejectAllPending(err) {
    for (const entry of pending.values()) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(err);
    }
    pending.clear();
  }

  async function handleAgentRequest(msg) {
    if (msg.method === 'session/request_permission') {
      const turn = session.activeTurn;
      const options = Array.isArray(msg.params?.options) ? msg.params.options : [];
      const permMode = turn?.permissionMode || 'cli_default';
      // An ACP permission prompt carries no verifiable workspace boundary.
      // Let the user decide unless they approved this turn or full automation.
      const autoAllow = permMode === 'full_auto';

      if (autoAllow || turn?.allowForTurn) {
        const chosen = options.find(o => o.kind === 'allow_once');
        session.sendRpc({
          jsonrpc: '2.0',
          id: msg.id,
          result: chosen
            ? { outcome: { outcome: 'selected', optionId: chosen.optionId } }
            : { outcome: { outcome: 'cancelled' } },
        });
        return;
      }

      if (typeof turn?.onPermissionRequest === 'function') {
        try {
          const decision = await turn.onPermissionRequest({
            params: msg.params || {},
            toolCall: msg.params?.toolCall || null,
            options,
            signal: turn.permissionSignal || null,
            onAllowAllTurn: () => {
              if (session.activeTurn === turn) turn.allowForTurn = true;
            },
          });
          session.sendRpc({
            jsonrpc: '2.0',
            id: msg.id,
            result: decision && decision.outcome
              ? decision
              : { outcome: { outcome: 'cancelled' } },
          });
        } catch {
          session.sendRpc({
            jsonrpc: '2.0',
            id: msg.id,
            result: { outcome: { outcome: 'cancelled' } },
          });
        }
        return;
      }

      const fallbackReject = options.find((o) => o.kind === 'reject_once')
        || options.find((o) => o.kind === 'reject_always')
        || null;
      session.sendRpc({
        jsonrpc: '2.0',
        id: msg.id,
        result: fallbackReject
          ? { outcome: { outcome: 'selected', optionId: fallbackReject.optionId } }
          : { outcome: { outcome: 'cancelled' } },
      });
      return;
    }

    session.sendRpc({
      jsonrpc: '2.0',
      id: msg.id,
      error: { code: -32601, message: `Unsupported client method: ${msg.method}` },
    });
  }

  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (msg.id !== undefined && msg.method) {
      void handleAgentRequest(msg);
    } else if (msg.id !== undefined && pending.has(msg.id)) {
      const entry = pending.get(msg.id);
      pending.delete(msg.id);
      if (entry.timer) clearTimeout(entry.timer);
      if (msg.error) {
        const rpcErr = new Error(msg.error.message || 'ACP 请求失败');
        rpcErr.code = msg.error.code;
        rpcErr.data = msg.error.data;
        entry.reject(rpcErr);
      } else {
        entry.resolve(msg.result);
      }
    } else if (msg.method) {
      session.activeTurn?.onNotification(msg);
    }
  });

  child.stderr.on('data', (chunk) => {
    stderrBuf.push(chunk.toString('utf8'));
  });

  child.on('error', (err) => {
    spawnError = new Error(`启动 ${specName} ACP 失败：${err.message}`);
    closed = true;
    rejectAllPending(spawnError);
  });

  child.on('exit', (code) => {
    closed = true;
    activeSessions.delete(session);
    if (killTimer) {
      clearTimeout(killTimer);
      killTimer = null;
    }
    const activeTurn = session.activeTurn;
    session.activeTurn = null;
    try {
      activeTurn?.abortPermissions?.();
    } catch {
      // ignore
    }
    const ownedOverlay = session.overlay;
    session.overlay = null;
    try {
      ownedOverlay?.cleanup?.();
    } catch {
      // ignore
    }
    for (const [key, pooled] of sessionPool.entries()) {
      if (pooled === session) sessionPool.delete(key);
    }
    rejectAllPending(new Error(`${specName} ACP 进程提前退出（退出码 ${code}）：${stderrBuf.toString().trim().slice(-400)}`));
  });

  activeSessions.add(session);
  return session;
}

function closeAcpSession(poolKeyOrPrefix) {
  if (!poolKeyOrPrefix) return false;
  let closedCount = 0;
  for (const [key, existing] of [...sessionPool.entries()]) {
    if (
      key === poolKeyOrPrefix
      || key.startsWith(`${poolKeyOrPrefix}::`)
      || key.startsWith(`${poolKeyOrPrefix}:`)
    ) {
      sessionPool.delete(key);
      existing.destroy();
      closedCount += 1;
    }
  }
  return closedCount > 0;
}

function closeAcpSessionsForBot(botId) {
  if (!botId) return false;
  const marker = `:${botId}::`;
  let closedCount = 0;
  for (const [key, existing] of [...sessionPool.entries()]) {
    if (key.includes(marker)) {
      sessionPool.delete(key);
      existing.destroy();
      closedCount += 1;
    }
  }
  return closedCount > 0;
}

function shutdownAcpSessions() {
  for (const [, entry] of pendingPermissions.entries()) {
    try {
      entry.resolve({ outcome: { outcome: 'cancelled' } });
    } catch {
      // ignore
    }
  }
  pendingPermissions.clear();
  for (const [, session] of sessionPool.entries()) {
    session.destroy();
  }
  sessionPool.clear();
  if (idleSweepTimer) {
    clearInterval(idleSweepTimer);
    idleSweepTimer = null;
  }
}

function getAcpPoolStats() {
  return {
    activeSessions: sessionPool.size,
    pendingPermissions: pendingPermissions.size,
  };
}

/**
 * Standard Agent Client Protocol (ACP) JSON-RPC 2.0 over stdio adapter.
 * Supports persistent multi-turn session pooling, real-time streaming updates,
 * cancellation, and interactive human permission approval bridging.
 */
async function executeAcpAdapter({
  task,
  bot,
  worktreeInfo,
  prompt,
  overlay,
  onOverlayClaimed,
  signal,
  onTranscriptUpdate,
  onPermissionRequest,
  sessionPoolKey = '',
  keepAlive,
}) {
  const { spec, probe, env } = await resolveEngineBinary(bot.engineId, bot.customEngine);
  const { binaryPath, acpArgs } = buildAcpSpawnConfig(spec, probe, bot);
  if ((!probe.available && !probe.acpAvailable) || !binaryPath) {
    throw new Error(`未检测到 ACP 引擎「${spec.name}」，请先安装（${spec.acpInstallHint || spec.installHint}）或配置可执行路径`);
  }

  const childEnv = {
    ...env,
    ...(worktreeInfo?.port ? { PI_WORKTREE_PORT: String(worktreeInfo.port) } : {}),
    ...(bot.customEngine?.env || {}),
    ...(overlay?.extraEnv || {}),
  };

  const shouldPool = typeof keepAlive === 'boolean'
    ? Boolean(keepAlive && sessionPoolKey)
    : Boolean(sessionPoolKey && process.env.NODE_ENV !== 'test');

  const configFingerprint = `${acpArgs.join('\0')}::${bot.enginePermissionMode || 'cli_default'}`;
  const poolKey = shouldPool ? `${sessionPoolKey}::${worktreeInfo.cwd}::${binaryPath}::${configFingerprint}` : '';
  let session = poolKey ? sessionPool.get(poolKey) : null;
  if (session && (!session.isAlive() || session.busy)) {
    if (!session.isAlive()) {
      sessionPool.delete(poolKey);
      session.destroy();
    }
    session = null;
  }

  const reused = Boolean(session);
  if (!session) {
    session = createAcpClientSession({
      binaryPath,
      acpArgs,
      cwd: worktreeInfo.cwd,
      env: childEnv,
      specName: spec.name,
    });
    if (shouldPool && overlay && typeof onOverlayClaimed === 'function') {
      session.overlay = overlay;
      onOverlayClaimed();
    }
  }

  session.busy = true;
  session.lastUsedAt = Date.now();

  const startedAt = Date.now();
  const textBuf = createTailBuffer(MAX_ACP_TEXT_CHARS, '');
  const MAX_ACP_TIMELINE_ITEMS = 400;
  const MAX_ACP_TEXT_BLOCK_CHARS = 48_000;
  const timeline = [];
  const toolById = new Map();
  let thoughtSeq = 0;
  let textSeq = 0;

  const pushTimelineItem = (item) => {
    if (timeline.length >= MAX_ACP_TIMELINE_ITEMS) {
      const removed = timeline.shift();
      if (removed?.type === 'toolCall' && removed.id) toolById.delete(removed.id);
    }
    timeline.push(item);
  };

  const buildTranscript = () => {
    const blocks = [];
    let hasTimelineText = false;
    for (const item of transcriptTimeline(timeline)) {
      if (item.type === 'thinking') {
        const clean = String(item.thinking || '').trim();
        if (clean) blocks.push({ type: 'thinking', id: item.id, thinking: clean });
      } else if (item.type === 'toolCall') {
        blocks.push({
          type: 'toolCall',
          id: item.id,
          name: item.name,
          ...(item.kind ? { kind: item.kind } : {}),
          arguments: item.arguments,
          status: item.status,
          ...(item.output ? { output: item.output } : {}),
        });
      } else if (item.type === 'text') {
        const clean = String(item.text || '').trim();
        if (clean) {
          hasTimelineText = true;
          blocks.push({ type: 'text', id: item.id, text: clean });
        }
      }
    }
    if (!hasTimelineText) {
      const text = textBuf.toString().trim();
      if (text) blocks.push({ type: 'text', text: text.slice(-48_000) });
    }
    return [
      { role: 'user', content: [{ type: 'text', text: String(prompt || '').slice(0, 8_000) }], timestamp: startedAt },
      ...(blocks.length ? [{ role: 'assistant', content: blocks, timestamp: Date.now() }] : []),
    ];
  };

  const updates = createStreamUpdates(ACP_EMIT_INTERVAL_MS, () => onTranscriptUpdate?.(buildTranscript()));

  const turnPermissionController = new AbortController();
  session.activeTurn = {
    botId: bot?.id || '',
    permissionMode: bot.enginePermissionMode || 'cli_default',
    permissionSignal: turnPermissionController.signal,
    abortPermissions() {
      if (!turnPermissionController.signal.aborted) turnPermissionController.abort();
    },
    onPermissionRequest,
    onNotification(msg) {
      const method = msg.method;
      const params = msg.params || {};
      if (method !== 'session/update') return;
      const update = params.update || params;
      const kind = update.sessionUpdate || update.type || '';
      if (kind === 'agent_message_chunk' && typeof update.content?.text === 'string') {
        const chunk = update.content.text;
        textBuf.push(chunk);
        const tail = timeline[timeline.length - 1];
        if (tail && tail.type === 'text') {
          const next = tail.text + chunk;
          tail.text = next.length > MAX_ACP_TEXT_BLOCK_CHARS
            ? next.slice(-MAX_ACP_TEXT_BLOCK_CHARS)
            : next;
        } else if (chunk) {
          textSeq += 1;
          pushTimelineItem({
            type: 'text',
            id: `acp-text-${textSeq}`,
            text: chunk.length > MAX_ACP_TEXT_BLOCK_CHARS
              ? chunk.slice(-MAX_ACP_TEXT_BLOCK_CHARS)
              : chunk,
          });
        }
      } else if (kind === 'agent_thought_chunk' && typeof update.content?.text === 'string') {
        appendThought(timeline, pushTimelineItem, `acp-think-${++thoughtSeq}`, update.content.text);
      } else if (kind === 'tool_call' || kind === 'tool_call_update') {
        const toolId = String(update.toolCallId || `acp-tool-${toolById.size + 1}`);
        let call = toolById.get(toolId);
        if (!call) {
          call = { id: toolId, name: 'tool', kind: '', arguments: {}, status: 'running' };
          toolById.set(toolId, call);
          pushTimelineItem({ type: 'toolCall', ...call });
          call = timeline[timeline.length - 1];
          toolById.set(toolId, call);
        }
        if (typeof update.kind === 'string' && update.kind.trim()) {
          call.kind = update.kind.trim().toLowerCase().slice(0, 32);
        }
        if (update.title || update.name) call.name = String(update.title || update.name).slice(0, 160);
        if (update.rawInput) call.arguments = truncateToolArguments(update.rawInput);
        if (Array.isArray(update.locations) && update.locations.length > 0) {
          const locPath = update.locations.find((loc) => typeof loc?.path === 'string' && loc.path.trim())?.path;
          if (locPath && (!call.arguments || (!call.arguments.path && !call.arguments.file_path))) {
            call.arguments = { ...(call.arguments || {}), path: String(locPath).slice(0, 260) };
          }
        }
        if (update.status) call.status = ['completed', 'failed'].includes(update.status) ? update.status : 'running';
        if (Array.isArray(update.content)) {
          const last = update.content.filter((part) => part?.type === 'content' && part.content?.type === 'text').at(-1);
          if (typeof last?.content.text === 'string') call.output = last.content.text.slice(-2000);
        }
      } else if (kind === 'config_option_update' && Array.isArray(update.configOptions)) {
        session.configOptions = update.configOptions;
        rememberSessionModels(session, bot, task.workspace);
        return;
      } else {
        return;
      }
      if (onTranscriptUpdate) updates.schedule();
    },
  };

  let aborted = false;
  const onAbort = () => {
    aborted = true;
    if (session.sessionId) {
      session.sendRpc({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: session.sessionId } });
    }
    if (poolKey && sessionPool.get(poolKey) === session) {
      sessionPool.delete(poolKey);
    }
    session.destroy();
  };
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }

  let succeeded = false;
  try {
    if (!session.initialized) {
      await session.callRpc('initialize', {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } },
        clientInfo: { name: 'pi-studio', version: '1.0.0' },
      }, ACP_HANDSHAKE_TIMEOUT_MS);
      session.initialized = true;
    }

    if (task.resetSession) {
      session.sessionId = '';
    }

    if (!session.sessionId) {
      const created = await session.callRpc('session/new', {
        cwd: worktreeInfo.cwd,
        mcpServers: overlay?.acpMcpServers || [],
      }, ACP_SESSION_NEW_TIMEOUT_MS);
      session.sessionId = created?.sessionId || task.engineSessionId || '';
      if (Array.isArray(created?.configOptions)) {
        session.configOptions = created.configOptions;
      }
      if (created?.models && typeof created.models === 'object') {
        session.models = created.models;
      }
    }

    rememberSessionModels(session, bot, task.workspace);
    await applyAcpSessionPreferences(session, {
      model: bot?.engineModel || '',
      reasoning: bot?.engineReasoning || '',
    });
    rememberSessionModels(session, bot, task.workspace);

    const promptRes = await session.callRpc('session/prompt', {
      sessionId: session.sessionId,
      prompt: [{ type: 'text', text: prompt }],
    });

    if (typeof promptRes?.text === 'string' && promptRes.text.trim()) {
      textBuf.push(promptRes.text);
    }

    succeeded = true;
    const transcript = buildTranscript();
    return {
      conversationId: '',
      engineSessionId: session.sessionId,
      protocol: 'acp',
      reusedSession: reused,
      status: signal?.aborted ? 'stopped' : 'completed',
      summary: (textBuf.toString().trim() || '已完成 ACP 执行').slice(0, 600),
      tokens: 0,
      costUsd: 0,
      transcript,
    };
  } finally {
    updates.flush();
    if (!turnPermissionController.signal.aborted) turnPermissionController.abort();
    session.activeTurn = null;
    session.busy = false;
    session.lastUsedAt = Date.now();
    if (signal) signal.removeEventListener('abort', onAbort);

    if (shouldPool && succeeded && !aborted && session.isAlive()) {
      const existing = sessionPool.get(poolKey);
      if (existing && existing !== session) {
        if (existing.busy && existing.isAlive()) {
          session.destroy();
        } else {
          existing.destroy();
          sessionPool.set(poolKey, session);
        }
      } else {
        sessionPool.set(poolKey, session);
      }
      ensureIdleSweep();
    } else {
      if (poolKey && sessionPool.get(poolKey) === session) {
        sessionPool.delete(poolKey);
      }
      session.destroy();
    }
  }
}

module.exports = {
  cancelPendingAcpPermission,
  closeAcpSession,
  closeAcpSessionsForBot,
  executeAcpAdapter,
  getAcpPoolStats,
  hasPendingAcpPermission,
  registerPendingAcpPermission,
  resolveAcpModelValue,
  resolveAcpPermissionRequest,
  shutdownAcpSessions,
  updateActiveAcpTurnPermissionMode,
};

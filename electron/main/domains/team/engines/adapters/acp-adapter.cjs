'use strict';

const { spawn } = require('node:child_process');
const readline = require('node:readline');
const { resolveEngineBinary } = require('../discovery.cjs');
const { createStreamUpdates } = require('../../team-stream-updates.cjs');
const {
  DETACHED_SPAWN,
  createTailBuffer,
  killProcessTree,
  truncateToolArguments,
} = require('./process-utils.cjs');

const ACP_HANDSHAKE_TIMEOUT_MS = 30_000;
const ACP_EMIT_INTERVAL_MS = 250;
const MAX_ACP_TEXT_CHARS = 196_608;
const MAX_ACP_THINKING_CHARS = 65_536;
const MAX_ACP_STDERR_CHARS = 32_768;
const MAX_ACP_TOOL_CALLS = 64;

/**
 * Standard Agent Client Protocol (ACP) JSON-RPC 2.0 over stdio adapter.
 * Works with any official CLI supporting ACP (`kiro-cli acp`, `opencode acp`,
 * `gemini --experimental-acp`, `custom-acp`, etc.).
 */
async function executeAcpAdapter({
  task,
  bot,
  worktreeInfo,
  prompt,
  overlay,
  signal,
  onTranscriptUpdate,
}) {
  const { spec, probe, env } = await resolveEngineBinary(bot.engineId, bot.customEngine);
  if (!probe.available || !probe.binaryPath) {
    throw new Error(`未检测到 ACP 引擎「${spec.name}」，请先安装（${spec.installHint}）或配置可执行路径`);
  }

  const acpArgs = Array.isArray(bot.customEngine?.args) && bot.customEngine.args.length
    ? bot.customEngine.args
    : (Array.isArray(spec.acpArgs) ? spec.acpArgs : ['acp']);

  const childEnv = {
    ...env,
    ...(worktreeInfo?.port ? { PI_WORKTREE_PORT: String(worktreeInfo.port) } : {}),
    ...(bot.customEngine?.env || {}),
    ...(overlay?.extraEnv || {}),
  };

  const startedAt = Date.now();
  const textBuf = createTailBuffer(MAX_ACP_TEXT_CHARS, '');
  const thinkingBuf = createTailBuffer(MAX_ACP_THINKING_CHARS, '');
  const stderrBuf = createTailBuffer(MAX_ACP_STDERR_CHARS, '');
  const toolCalls = [];
  let sessionId = task.engineSessionId || '';

  const buildTranscript = () => {
    const blocks = [];
    const thinking = thinkingBuf.toString().trim();
    if (thinking) blocks.push({ type: 'thinking', thinking: thinking.slice(-8_000) });
    for (const tc of toolCalls.slice(-40)) {
      blocks.push({ type: 'toolCall', ...tc });
    }
    const text = textBuf.toString().trim();
    if (text) blocks.push({ type: 'text', text: text.slice(-16_000) });
    return [
      { role: 'user', content: [{ type: 'text', text: String(prompt || '').slice(0, 8_000) }], timestamp: startedAt },
      ...(blocks.length ? [{ role: 'assistant', content: blocks, timestamp: Date.now() }] : []),
    ];
  };

  const child = spawn(probe.binaryPath, acpArgs, {
    cwd: worktreeInfo.cwd,
    env: childEnv,
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: DETACHED_SPAWN,
    windowsHide: true,
  });

  let nextId = 1;
  const updates = createStreamUpdates(ACP_EMIT_INTERVAL_MS, () => onTranscriptUpdate?.(buildTranscript()));
  let killTimer = null;
  let spawnError = null;
  const pending = new Map();

  function rejectAllPending(err) {
    for (const entry of pending.values()) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(err);
    }
    pending.clear();
  }

  function sendRpc(payload) {
    if (!child.stdin || !child.stdin.writable) return;
    try {
      child.stdin.write(`${JSON.stringify(payload)}\n`);
    } catch {
      // ignore broken pipe
    }
  }

  function callRpc(method, params = {}, timeoutMs = 0) {
    if (spawnError) return Promise.reject(spawnError);
    const id = nextId;
    nextId += 1;
    return new Promise((resolve, reject) => {
      let timer = null;
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          if (!pending.has(id)) return;
          pending.delete(id);
          reject(new Error(`${spec.name} ACP 请求 ${method} 超时（${Math.round(timeoutMs / 1000)}s）`));
        }, timeoutMs);
        timer.unref?.();
      }
      pending.set(id, { resolve, reject, timer });
      sendRpc({ jsonrpc: '2.0', id, method, params });
    });
  }

  function handleAgentNotification(msg) {
    const method = msg.method;
    const params = msg.params || {};
    if (method === 'session/update') {
      const update = params.update || params;
      const kind = update.sessionUpdate || update.type || '';
      if (kind === 'agent_message_chunk' && typeof update.content?.text === 'string') {
        textBuf.push(update.content.text);
      } else if (kind === 'agent_thought_chunk' && typeof update.content?.text === 'string') {
        thinkingBuf.push(update.content.text);
      } else if (kind === 'tool_call' || kind === 'tool_call_update') {
        let call = toolCalls.find((tool) => tool.id === update.toolCallId);
        if (!call) {
          if (toolCalls.length >= MAX_ACP_TOOL_CALLS) toolCalls.shift();
          call = { id: update.toolCallId || `acp-tool-${toolCalls.length + 1}`, name: 'tool', arguments: {}, status: 'running' };
          toolCalls.push(call);
        }
        if (update.title || update.name) call.name = String(update.title || update.name).slice(0, 120);
        if (update.rawInput) call.arguments = truncateToolArguments(update.rawInput);
        if (update.status) call.status = ['completed', 'failed'].includes(update.status) ? update.status : 'running';
        if (Array.isArray(update.content)) {
          const last = update.content.filter((part) => part?.type === 'content' && part.content?.type === 'text').at(-1);
          if (typeof last?.content.text === 'string') call.output = last.content.text.slice(-1000);
        }
      } else return;
      if (onTranscriptUpdate) updates.schedule();
    }
  }

  function handleAgentRequest(msg) {
    if (msg.method === 'session/request_permission') {
      const options = Array.isArray(msg.params?.options) ? msg.params.options : [];
      const allow = bot.enginePermissionMode === 'full_auto' || bot.enginePermissionMode === 'workspace_auto';
      const chosen = allow
        ? (options.find((o) => o.kind === 'allow_once' || o.kind === 'allow_always') || options[0])
        : (options.find((o) => o.kind === 'reject_once') || options[0]);
      sendRpc({
        jsonrpc: '2.0',
        id: msg.id,
        result: chosen
          ? { outcome: { outcome: 'selected', optionId: chosen.optionId } }
          : { outcome: { outcome: 'cancelled' } },
      });
      return;
    }
    sendRpc({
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
      handleAgentRequest(msg);
    } else if (msg.id !== undefined && pending.has(msg.id)) {
      const entry = pending.get(msg.id);
      pending.delete(msg.id);
      if (entry.timer) clearTimeout(entry.timer);
      if (msg.error) entry.reject(new Error(msg.error.message || 'ACP 请求失败'));
      else entry.resolve(msg.result);
    } else if (msg.method) {
      handleAgentNotification(msg);
    }
  });

  child.stderr.on('data', (chunk) => {
    stderrBuf.push(chunk.toString('utf8'));
  });

  const onError = (err) => {
    spawnError = new Error(`启动 ${spec.name} ACP 失败：${err.message}`);
    rejectAllPending(spawnError);
  };
  child.on('error', onError);

  const onExit = (code) => {
    rejectAllPending(new Error(`${spec.name} ACP 进程提前退出（退出码 ${code}）：${stderrBuf.toString().trim().slice(-400)}`));
  };
  child.on('exit', onExit);

  const onAbort = () => {
    if (sessionId) {
      sendRpc({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } });
    }
    killProcessTree(child, 'SIGTERM');
    killTimer = setTimeout(() => {
      killProcessTree(child, 'SIGKILL');
    }, 3_000);
    killTimer.unref?.();
  };
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    await callRpc('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } },
      clientInfo: { name: 'pi-studio', version: '1.0.0' },
    }, ACP_HANDSHAKE_TIMEOUT_MS);

    const created = await callRpc('session/new', {
      cwd: worktreeInfo.cwd,
      mcpServers: overlay?.acpMcpServers || [],
    }, ACP_HANDSHAKE_TIMEOUT_MS);
    sessionId = created?.sessionId || sessionId || '';

    const promptRes = await callRpc('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: prompt }],
    });

    if (typeof promptRes?.text === 'string' && promptRes.text.trim()) {
      textBuf.push(promptRes.text);
    }

    const transcript = buildTranscript();
    return {
      conversationId: '',
      engineSessionId: sessionId,
      status: signal?.aborted ? 'stopped' : 'completed',
      summary: (textBuf.toString().trim() || '已完成 ACP 执行').slice(0, 600),
      tokens: 0,
      costUsd: 0,
      transcript,
    };
  } finally {
    updates.flush();
    if (killTimer) clearTimeout(killTimer);
    if (signal) signal.removeEventListener('abort', onAbort);
    child.removeListener('exit', onExit);
    child.removeListener('error', onError);
    rejectAllPending(new Error('ACP 会话已结束'));
    try {
      rl.close();
      child.stdin?.end();
      killProcessTree(child, 'SIGTERM');
    } catch {
      // ignore
    }
  }
}

module.exports = {
  executeAcpAdapter,
};

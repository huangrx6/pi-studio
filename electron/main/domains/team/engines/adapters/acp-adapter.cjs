'use strict';

const { spawn } = require('node:child_process');
const readline = require('node:readline');
const { resolveEngineBinary } = require('../discovery.cjs');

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
  const textChunks = [];
  const thinkingChunks = [];
  const toolCalls = [];
  const stderrChunks = [];
  let sessionId = task.engineSessionId || '';

  const buildTranscript = () => {
    const blocks = [];
    const thinking = thinkingChunks.join('').trim();
    if (thinking) blocks.push({ type: 'thinking', thinking: thinking.slice(0, 8_000) });
    for (const tc of toolCalls.slice(0, 40)) {
      blocks.push({ type: 'toolCall', id: tc.id, name: tc.name, arguments: tc.arguments });
    }
    const text = textChunks.join('').trim();
    if (text) blocks.push({ type: 'text', text: text.slice(0, 16_000) });
    return [
      { role: 'user', content: [{ type: 'text', text: String(prompt || '').slice(0, 8_000) }], timestamp: startedAt },
      ...(blocks.length ? [{ role: 'assistant', content: blocks, timestamp: Date.now() }] : []),
    ];
  };

  const child = spawn(probe.binaryPath, acpArgs, {
    cwd: worktreeInfo.cwd,
    env: childEnv,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let nextId = 1;
  const pending = new Map();

  function sendRpc(payload) {
    if (!child.stdin.writable) return;
    child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  function callRpc(method, params = {}) {
    const id = nextId;
    nextId += 1;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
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
        textChunks.push(update.content.text);
      } else if (kind === 'agent_thought_chunk' && typeof update.content?.text === 'string') {
        thinkingChunks.push(update.content.text);
      } else if (kind === 'tool_call') {
        toolCalls.push({
          id: update.toolCallId || `acp-tool-${toolCalls.length + 1}`,
          name: update.title || update.name || 'tool',
          arguments: update.rawInput || {},
        });
      }
      try {
        onTranscriptUpdate?.(buildTranscript());
      } catch {
        // ignore
      }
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
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || 'ACP 请求失败'));
      else resolve(msg.result);
    } else if (msg.method) {
      handleAgentNotification(msg);
    }
  });

  child.stderr.on('data', (chunk) => {
    if (stderrChunks.length < 30) stderrChunks.push(chunk.toString('utf8').slice(0, 1_000));
  });

  const onExit = (code) => {
    for (const { reject } of pending.values()) {
      reject(new Error(`${spec.name} ACP 进程提前退出（退出码 ${code}）：${stderrChunks.join('').trim().slice(0, 400)}`));
    }
    pending.clear();
  };
  child.on('exit', onExit);

  const onAbort = () => {
    if (sessionId) {
      sendRpc({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } });
    }
    try {
      child.kill('SIGTERM');
    } catch {
      // ignore
    }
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
    });

    const created = await callRpc('session/new', {
      cwd: worktreeInfo.cwd,
      mcpServers: overlay?.acpMcpServers || [],
    });
    sessionId = created?.sessionId || sessionId || '';

    const promptRes = await callRpc('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: prompt }],
    });

    if (typeof promptRes?.text === 'string' && promptRes.text.trim()) {
      textChunks.push(promptRes.text);
    }

    const transcript = buildTranscript();
    return {
      conversationId: '',
      engineSessionId: sessionId,
      status: signal?.aborted ? 'stopped' : 'completed',
      summary: (textChunks.join('').trim() || '已完成 ACP 执行').slice(0, 600),
      tokens: 0,
      costUsd: 0,
      transcript,
    };
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort);
    child.removeListener('exit', onExit);
    try {
      child.stdin.end();
      child.kill('SIGTERM');
    } catch {
      // ignore
    }
  }
}

module.exports = {
  executeAcpAdapter,
};

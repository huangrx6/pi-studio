'use strict';

const { spawn } = require('node:child_process');
const readline = require('node:readline');
const { resolveEngineBinary } = require('../discovery.cjs');
const {
  DETACHED_SPAWN,
  createTailBuffer,
  killProcessTree,
  truncateToolArguments,
} = require('./process-utils.cjs');

const MAX_TEXT_CHARS = 196_608;
const MAX_THINKING_CHARS = 65_536;
const MAX_STDERR_CHARS = 32_768;
const MAX_RAW_LINES = 200;
const MAX_TOOL_CALLS = 64;
const STREAM_EMIT_INTERVAL_MS = 250;

/**
 * Headless JSON-stream adapter for official coding agent CLIs:
 * - Claude Code (`claude -p --output-format stream-json --verbose`)
 * - Codex CLI (`codex exec --json`)
 * - OpenCode (`opencode run --format json`)
 * - Gemini CLI (`gemini -p ... -o stream-json`)
 * - Qwen Code (`qwen -p ... --output-format stream-json`)
 * - Cursor Agent (`cursor-agent -p ... --output-format stream-json`)
 * - Antigravity / Kimi / CodeBuddy / Copilot / Droid / Pi CLI
 */

function buildStreamCliInvocation(spec, { bot, prompt, sessionId = '', overlay, isolated = true }) {
  const model = String(bot?.engineModel || '').trim();
  const reasoning = String(bot?.engineReasoning || 'default').trim();
  const perm = String(bot?.enginePermissionMode || 'cli_default').trim();
  const extraOverlayArgs = Array.isArray(overlay?.extraArgs) ? overlay.extraArgs : [];
  const customArgs = Array.isArray(bot?.customEngine?.args) ? bot.customEngine.args : [];

  switch (spec.id) {
    case 'claude-code': {
      const args = ['-p', prompt, '--output-format', 'stream-json', '--verbose'];
      if (model) args.push('--model', model);
      if (sessionId) args.push('--resume', sessionId);
      if (perm === 'workspace_auto') args.push('--permission-mode', 'acceptEdits');
      else if (perm === 'full_auto') args.push('--dangerously-skip-permissions');
      args.push(...extraOverlayArgs, ...customArgs);
      return { args };
    }
    case 'codex': {
      const resuming = Boolean(sessionId);
      const args = resuming ? ['exec', 'resume', '--json'] : ['exec', '--json'];
      if (!isolated) args.push('--skip-git-repo-check');
      if (model) args.push('--model', model);
      if (reasoning && reasoning !== 'default' && reasoning !== 'off') {
        args.push('-c', `model_reasoning_effort=${JSON.stringify(reasoning)}`);
      }
      if (perm === 'workspace_auto') {
        if (resuming) args.push('-c', 'sandbox_mode="workspace-write"');
        else args.push('--sandbox', 'workspace-write');
      } else if (perm === 'full_auto') {
        args.push('--dangerously-bypass-approvals-and-sandbox');
      }
      args.push(...extraOverlayArgs, ...customArgs, '--');
      if (resuming) args.push(sessionId, prompt);
      else args.push(prompt);
      return { args };
    }
    case 'opencode': {
      const args = ['run', '--format', 'json'];
      if (model) args.push('--model', model);
      if (sessionId) args.push('--session', sessionId);
      if (reasoning && reasoning !== 'default' && reasoning !== 'off') {
        args.push('--variant', reasoning);
      }
      if (perm === 'full_auto') args.push('--auto');
      args.push(...extraOverlayArgs, ...customArgs, '--', prompt);
      return { args };
    }
    case 'gemini-cli': {
      const args = ['-p', prompt, '-o', 'stream-json'];
      if (model) args.push('-m', model);
      if (perm === 'full_auto' || perm === 'workspace_auto') args.push('--yolo');
      args.push(...extraOverlayArgs, ...customArgs);
      return { args };
    }
    case 'qwen-code': {
      const args = ['-p', prompt, '--output-format', 'stream-json'];
      if (model) args.push('-m', model);
      if (perm === 'full_auto' || perm === 'workspace_auto') args.push('--yolo');
      args.push(...extraOverlayArgs, ...customArgs);
      return { args };
    }
    case 'cursor-agent': {
      const args = ['-p', prompt, '--output-format', 'stream-json'];
      if (model) args.push('--model', model);
      if (sessionId) args.push('--resume', sessionId);
      if (perm === 'full_auto') args.push('--force');
      args.push(...extraOverlayArgs, ...customArgs);
      return { args };
    }
    case 'kimi-cli': {
      const args = ['--print', '-p', prompt];
      if (model) args.push('--model', model);
      if (perm === 'full_auto') args.push('--yolo');
      args.push(...extraOverlayArgs, ...customArgs);
      return { args };
    }
    case 'codebuddy-cli': {
      const args = ['-p', prompt, '--output-format', 'stream-json'];
      if (model) args.push('--model', model);
      if (perm === 'full_auto') args.push('--dangerously-skip-permissions');
      args.push(...extraOverlayArgs, ...customArgs);
      return { args };
    }
    case 'antigravity-cli': {
      const args = ['-p', prompt];
      if (model) args.push('--model', model);
      args.push(...extraOverlayArgs, ...customArgs);
      return { args };
    }
    case 'copilot-cli': {
      const args = ['-p', prompt];
      if (model) args.push('--model', model);
      if (perm === 'full_auto') args.push('--allow-all-tools');
      args.push(...extraOverlayArgs, ...customArgs);
      return { args };
    }
    case 'factory-droid': {
      const args = ['exec', prompt];
      if (model) args.push('--model', model);
      if (perm === 'full_auto') args.push('--auto', 'high');
      else if (perm === 'workspace_auto') args.push('--auto', 'medium');
      args.push(...extraOverlayArgs, ...customArgs);
      return { args };
    }
    case 'pi-cli': {
      const args = ['-p', '--mode', 'json', '--no-session'];
      if (model) args.push('--model', model);
      if (reasoning && reasoning !== 'default') args.push('--thinking', reasoning);
      args.push(...extraOverlayArgs, ...customArgs, '--', prompt);
      return { args };
    }
    default: {
      const args = customArgs.length
        ? customArgs.map((arg) => arg.replace(/\{\{prompt\}\}/g, prompt))
        : ['-p', prompt];
      if (!customArgs.some((arg) => arg.includes('{{prompt}}')) && customArgs.length > 0) {
        args.push(prompt);
      }
      return { args };
    }
  }
}

function createStreamAccumulator(prompt) {
  const startedAt = Date.now();
  const textBuf = createTailBuffer(MAX_TEXT_CHARS, '\n');
  const thinkingBuf = createTailBuffer(MAX_THINKING_CHARS, '\n');
  const liveTextBuf = createTailBuffer(MAX_TEXT_CHARS, '');
  const liveThinkingBuf = createTailBuffer(MAX_THINKING_CHARS, '');
  const state = {
    sessionId: '',
    toolCalls: [],
    errors: [],
    rawLines: [],
    tokens: 0,
    costUsd: 0,
    finalResultText: '',
  };

  function pushToolCall(id, name, args) {
    if (state.toolCalls.length >= MAX_TOOL_CALLS) {
      state.toolCalls.shift();
    }
    state.toolCalls.push({
      id: id || `tool-${state.toolCalls.length + 1}`,
      name: String(name || 'tool').slice(0, 120),
      arguments: truncateToolArguments(args),
    });
  }

  function ingestLine(line) {
    const trimmed = String(line || '').trim();
    if (!trimmed) return;
    if (state.rawLines.length >= MAX_RAW_LINES) state.rawLines.shift();
    state.rawLines.push(trimmed.slice(0, 1_000));

    let obj = null;
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        obj = JSON.parse(trimmed);
      } catch {
        obj = null;
      }
    }
    if (!obj || typeof obj !== 'object') {
      textBuf.push(trimmed);
      return;
    }

    // Session ID extraction across Claude, Codex, OpenCode, Gemini, Qwen, Pi CLI.
    const sid = obj.session_id || obj.sessionID || obj.thread_id || obj.conversation_id
      || obj.part?.sessionID || obj.session?.id;
    if (typeof sid === 'string' && sid.trim()) state.sessionId = sid.trim();

    // Cost & token usage extraction.
    if (typeof obj.total_cost_usd === 'number') state.costUsd = obj.total_cost_usd;
    else if (typeof obj.cost_usd === 'number') state.costUsd = obj.cost_usd;
    else if (typeof obj.part?.cost === 'number') state.costUsd += obj.part.cost;
    else if (typeof obj.message?.usage?.cost?.total === 'number') state.costUsd = Math.max(state.costUsd, obj.message.usage.cost.total);

    const usage = obj.usage || obj.stats || obj.part?.tokens || obj.message?.usage;
    if (usage && typeof usage === 'object') {
      const total = Number(
        usage.total_tokens
        || usage.totalTokens
        || usage.total
        || ((Number(usage.input_tokens || usage.input || 0) + Number(usage.output_tokens || usage.output || 0))),
      );
      if (Number.isFinite(total) && total > 0) {
        state.tokens = Math.max(state.tokens, total);
      }
    }

    // Structured error events (Codex `error` / `turn.failed`, OpenCode `error`, etc.).
    if (obj.type === 'error' || obj.type === 'turn.failed') {
      const errMsg = typeof obj.message === 'string'
        ? obj.message
        : (typeof obj.error?.message === 'string' ? obj.error.message : '');
      if (errMsg.trim()) {
        if (state.errors.length >= 16) state.errors.shift();
        state.errors.push(errMsg.trim().slice(0, 400));
      }
      return;
    }

    // Pi CLI (`pi --mode json`) session & assistant message events.
    if (obj.type === 'session' && typeof obj.id === 'string' && obj.id.trim()) {
      state.sessionId = obj.id.trim();
      return;
    }
    if (obj.type === 'message_update' && obj.assistantMessageEvent && typeof obj.assistantMessageEvent === 'object') {
      const ev = obj.assistantMessageEvent;
      if (ev.type === 'text_delta' && typeof ev.delta === 'string') {
        liveTextBuf.push(ev.delta);
      } else if (ev.type === 'thinking_delta' && typeof ev.delta === 'string') {
        liveThinkingBuf.push(ev.delta);
      }
      return;
    }
    if (obj.type === 'message_end' && obj.message?.role === 'assistant' && Array.isArray(obj.message.content)) {
      liveTextBuf.clear();
      liveThinkingBuf.clear();
      for (const block of obj.message.content) {
        if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
          textBuf.push(block.text);
        } else if (block?.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.trim()) {
          thinkingBuf.push(block.thinking);
        } else if (block?.type === 'toolCall') {
          pushToolCall(block.id, block.name, block.arguments);
        }
      }
      return;
    }

    // OpenCode JSON events: { type: 'text' | 'reasoning' | 'tool_use' | 'step_finish', part: { ... } }
    if (obj.type === 'text' && typeof obj.part?.text === 'string') {
      textBuf.push(obj.part.text);
      return;
    }
    if (obj.type === 'reasoning' && typeof obj.part?.text === 'string') {
      thinkingBuf.push(obj.part.text);
      return;
    }
    if (obj.type === 'tool_use' && obj.part) {
      pushToolCall(
        obj.part.callID || obj.part.id,
        obj.part.tool || obj.part.name,
        obj.part.state?.input || obj.part.input,
      );
      return;
    }

    // Claude Code / Qwen / Gemini stream-json assistant messages.
    if (obj.type === 'assistant' && Array.isArray(obj.message?.content)) {
      for (const block of obj.message.content) {
        if (block?.type === 'text' && typeof block.text === 'string') textBuf.push(block.text);
        else if (block?.type === 'thinking' && typeof block.thinking === 'string') thinkingBuf.push(block.thinking);
        else if (block?.type === 'tool_use') {
          pushToolCall(block.id, block.name, block.input);
        }
      }
      return;
    }
    if (obj.type === 'result' && typeof obj.result === 'string' && obj.result.trim()) {
      state.finalResultText = obj.result.trim().slice(0, MAX_TEXT_CHARS);
      return;
    }

    // Codex exec --json events: { type: 'item.completed', item: { type: 'agent_message' | 'reasoning' | 'command_execution', ... } }
    if (obj.item && typeof obj.item === 'object') {
      if (obj.item.type === 'agent_message' && typeof obj.item.text === 'string') {
        textBuf.push(obj.item.text);
        return;
      }
      if (obj.item.type === 'reasoning' && typeof obj.item.text === 'string') {
        thinkingBuf.push(obj.item.text);
        return;
      }
      if (obj.item.type === 'command_execution' || obj.item.type === 'mcp_tool_call') {
        pushToolCall(obj.item.id, obj.item.tool || obj.item.type, { command: obj.item.command || '' });
        return;
      }
    }

    // Generic text delta / message content fallback (Gemini CLI, Pi CLI, etc.).
    if (typeof obj.content === 'string' && obj.role !== 'user') {
      textBuf.push(obj.content);
    } else if (typeof obj.delta === 'string') {
      textBuf.push(obj.delta);
    } else if (typeof obj.text === 'string' && obj.type !== 'user') {
      textBuf.push(obj.text);
    }
  }

  function buildTranscript() {
    const assistantBlocks = [];
    const thinking = thinkingBuf.toString(liveThinkingBuf.toString()).trim();
    if (thinking) assistantBlocks.push({ type: 'thinking', thinking: thinking.slice(-8_000) });
    for (const tc of state.toolCalls.slice(-40)) {
      assistantBlocks.push({ type: 'toolCall', id: tc.id, name: tc.name, arguments: tc.arguments });
    }
    const mergedText = textBuf.toString(liveTextBuf.toString()).trim();
    const rawBody = state.finalResultText || mergedText || '';
    const body = rawBody.length > 16_000 ? rawBody.slice(-16_000) : rawBody;
    if (body) assistantBlocks.push({ type: 'text', text: body });

    const messages = [
      {
        role: 'user',
        content: [{ type: 'text', text: String(prompt || '').slice(0, 8_000) }],
        timestamp: startedAt,
      },
    ];
    if (assistantBlocks.length) {
      messages.push({
        role: 'assistant',
        content: assistantBlocks,
        timestamp: Date.now(),
      });
    }
    return messages;
  }

  function summary() {
    const mergedText = textBuf.toString(liveTextBuf.toString()).trim();
    const text = (state.finalResultText || mergedText).trim();
    return (text || '已完成本轮执行').slice(0, 600);
  }

  return { state, ingestLine, buildTranscript, summary };
}

async function executeStreamCliAdapter({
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
    throw new Error(`未检测到官方 CLI「${spec.name}」，请先在本机安装（${spec.installHint}）或配置自定义可执行路径`);
  }

  const invocation = buildStreamCliInvocation(spec, {
    bot,
    prompt,
    sessionId: spec.supportsResume ? (task.engineSessionId || '') : '',
    overlay,
    isolated: Boolean(worktreeInfo?.isolated),
  });

  const childEnv = {
    ...env,
    ...(worktreeInfo?.port ? { PI_WORKTREE_PORT: String(worktreeInfo.port) } : {}),
    ...(bot.customEngine?.env || {}),
    ...(overlay?.extraEnv || {}),
  };

  const acc = createStreamAccumulator(prompt);
  const stderrBuf = createTailBuffer(MAX_STDERR_CHARS, '');

  return new Promise((resolve, reject) => {
    const child = spawn(probe.binaryPath, invocation.args, {
      cwd: worktreeInfo.cwd,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: DETACHED_SPAWN,
      windowsHide: true,
    });

    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    let settled = false;
    let killTimer = null;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      if (killTimer) clearTimeout(killTimer);
      try {
        rl.close();
      } catch {
        // ignore
      }
      if (signal) signal.removeEventListener('abort', onAbort);
      fn(value);
    };

    const onAbort = () => {
      killProcessTree(child, 'SIGTERM');
      killTimer = setTimeout(() => {
        killProcessTree(child, 'SIGKILL');
      }, 3_000);
      killTimer.unref?.();
    };

    if (signal) {
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener('abort', onAbort, { once: true });
      }
    }

    let lastEmit = 0;
    rl.on('line', (line) => {
      acc.ingestLine(line);
      const now = Date.now();
      if (typeof onTranscriptUpdate === 'function' && (lastEmit === 0 || now - lastEmit >= STREAM_EMIT_INTERVAL_MS)) {
        lastEmit = now;
        try {
          onTranscriptUpdate(acc.buildTranscript());
        } catch {
          // ignore
        }
      }
    });

    child.stderr.on('data', (chunk) => {
      stderrBuf.push(chunk.toString('utf8'));
    });

    child.on('error', (err) => {
      finish(reject, new Error(`启动 ${spec.name} 失败：${err.message}`));
    });

    child.on('close', (code) => {
      const transcript = acc.buildTranscript();
      if (signal?.aborted) {
        finish(resolve, {
          conversationId: '',
          engineSessionId: acc.state.sessionId || task.engineSessionId || '',
          status: 'stopped',
          summary: '任务已手动停止',
          tokens: acc.state.tokens,
          costUsd: acc.state.costUsd,
          transcript,
        });
        return;
      }
      if (code !== 0) {
        const structuredError = acc.state.errors.at(-1) || '';
        const stderrText = structuredError || stderrBuf.toString().trim() || acc.state.rawLines.slice(-5).join('\n');
        finish(reject, new Error(`${spec.name} 执行失败（退出码 ${code}）：${stderrText.slice(-600) || '无错误输出'}`));
        return;
      }
      finish(resolve, {
        conversationId: '',
        engineSessionId: acc.state.sessionId || task.engineSessionId || '',
        status: 'completed',
        summary: acc.summary(),
        tokens: acc.state.tokens,
        costUsd: acc.state.costUsd,
        transcript,
      });
    });
  });
}

module.exports = {
  buildStreamCliInvocation,
  createStreamAccumulator,
  executeStreamCliAdapter,
};

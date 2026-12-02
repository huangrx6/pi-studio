'use strict';

const { spawn } = require('node:child_process');
const readline = require('node:readline');
const { resolveEngineBinary } = require('../discovery.cjs');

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

function buildStreamCliInvocation(spec, { bot, prompt, sessionId = '', overlay }) {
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
      const args = ['exec', '--json'];
      if (model) args.push('--model', model);
      if (reasoning && reasoning !== 'default' && reasoning !== 'off') {
        args.push('-c', `model_reasoning_effort=${JSON.stringify(reasoning)}`);
      }
      if (perm === 'workspace_auto') args.push('--sandbox', 'workspace-write');
      else if (perm === 'full_auto') args.push('--full-auto');
      args.push(...extraOverlayArgs, ...customArgs, prompt);
      return { args };
    }
    case 'opencode': {
      const args = ['run', '--format', 'json'];
      if (model) args.push('--model', model);
      if (sessionId) args.push('--session', sessionId);
      if (reasoning && reasoning !== 'default' && reasoning !== 'off') {
        args.push('--variant', reasoning);
      }
      args.push(...extraOverlayArgs, ...customArgs, prompt);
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
      const args = ['-p', prompt, '--mode', 'json'];
      if (model) args.push('--model', model);
      if (reasoning && reasoning !== 'default') args.push('--thinking', reasoning);
      args.push(...extraOverlayArgs, ...customArgs);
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
  const state = {
    sessionId: '',
    textChunks: [],
    thinkingChunks: [],
    toolCalls: [],
    rawLines: [],
    tokens: 0,
    costUsd: 0,
    finalResultText: '',
  };

  function ingestLine(line) {
    const trimmed = String(line || '').trim();
    if (!trimmed) return;
    if (state.rawLines.length < 200) state.rawLines.push(trimmed.slice(0, 1_000));

    let obj = null;
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        obj = JSON.parse(trimmed);
      } catch {
        obj = null;
      }
    }
    if (!obj || typeof obj !== 'object') {
      state.textChunks.push(trimmed);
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

    // OpenCode JSON events: { type: 'text' | 'reasoning' | 'tool_use' | 'step_finish', part: { ... } }
    if (obj.type === 'text' && typeof obj.part?.text === 'string') {
      state.textChunks.push(obj.part.text);
      return;
    }
    if (obj.type === 'reasoning' && typeof obj.part?.text === 'string') {
      state.thinkingChunks.push(obj.part.text);
      return;
    }
    if (obj.type === 'tool_use' && obj.part) {
      state.toolCalls.push({
        id: obj.part.callID || obj.part.id || `tool-${state.toolCalls.length + 1}`,
        name: obj.part.tool || obj.part.name || 'tool',
        arguments: obj.part.state?.input || obj.part.input || {},
      });
      return;
    }

    // Claude Code / Qwen / Gemini stream-json assistant messages.
    if (obj.type === 'assistant' && Array.isArray(obj.message?.content)) {
      for (const block of obj.message.content) {
        if (block?.type === 'text' && typeof block.text === 'string') state.textChunks.push(block.text);
        else if (block?.type === 'thinking' && typeof block.thinking === 'string') state.thinkingChunks.push(block.thinking);
        else if (block?.type === 'tool_use') {
          state.toolCalls.push({
            id: block.id || `tool-${state.toolCalls.length + 1}`,
            name: block.name || 'tool',
            arguments: block.input || {},
          });
        }
      }
      return;
    }
    if (obj.type === 'result' && typeof obj.result === 'string' && obj.result.trim()) {
      state.finalResultText = obj.result.trim();
      return;
    }

    // Codex exec --json events: { type: 'item.completed', item: { type: 'agent_message' | 'reasoning' | 'command_execution', ... } }
    if (obj.item && typeof obj.item === 'object') {
      if (obj.item.type === 'agent_message' && typeof obj.item.text === 'string') {
        state.textChunks.push(obj.item.text);
        return;
      }
      if (obj.item.type === 'reasoning' && typeof obj.item.text === 'string') {
        state.thinkingChunks.push(obj.item.text);
        return;
      }
      if (obj.item.type === 'command_execution' || obj.item.type === 'mcp_tool_call') {
        state.toolCalls.push({
          id: obj.item.id || `tool-${state.toolCalls.length + 1}`,
          name: obj.item.tool || obj.item.type,
          arguments: { command: obj.item.command || '' },
        });
        return;
      }
    }

    // Generic text delta / message content fallback (Gemini CLI, Pi CLI, etc.).
    if (typeof obj.content === 'string' && obj.role !== 'user') {
      state.textChunks.push(obj.content);
    } else if (typeof obj.delta === 'string') {
      state.textChunks.push(obj.delta);
    } else if (typeof obj.text === 'string' && obj.type !== 'user') {
      state.textChunks.push(obj.text);
    }
  }

  function buildTranscript() {
    const assistantBlocks = [];
    const thinking = state.thinkingChunks.join('\n').trim();
    if (thinking) assistantBlocks.push({ type: 'thinking', thinking: thinking.slice(0, 8_000) });
    for (const tc of state.toolCalls.slice(0, 40)) {
      assistantBlocks.push({ type: 'toolCall', id: tc.id, name: tc.name, arguments: tc.arguments });
    }
    const body = (state.finalResultText || state.textChunks.join('\n').trim() || '').slice(0, 16_000);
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
    const text = (state.finalResultText || state.textChunks.join('\n').trim()).trim();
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
  });

  const childEnv = {
    ...env,
    ...(worktreeInfo?.port ? { PI_WORKTREE_PORT: String(worktreeInfo.port) } : {}),
    ...(bot.customEngine?.env || {}),
    ...(overlay?.extraEnv || {}),
  };

  const acc = createStreamAccumulator(prompt);
  const stderrChunks = [];

  return new Promise((resolve, reject) => {
    const child = spawn(probe.binaryPath, invocation.args, {
      cwd: worktreeInfo.cwd,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let settled = false;
    let killTimer = null;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      if (killTimer) clearTimeout(killTimer);
      if (signal) signal.removeEventListener('abort', onAbort);
      fn(value);
    };

    const onAbort = () => {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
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

    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    let lastEmit = 0;
    rl.on('line', (line) => {
      acc.ingestLine(line);
      const now = Date.now();
      if (typeof onTranscriptUpdate === 'function' && (lastEmit === 0 || now - lastEmit >= 120)) {
        lastEmit = now;
        try {
          onTranscriptUpdate(acc.buildTranscript());
        } catch {
          // ignore
        }
      }
    });

    child.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      if (stderrChunks.length < 40) stderrChunks.push(text.slice(0, 1_000));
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
        const stderrText = stderrChunks.join('').trim() || acc.state.rawLines.slice(-5).join('\n');
        finish(reject, new Error(`${spec.name} 执行失败（退出码 ${code}）：${stderrText.slice(0, 600) || '无错误输出'}`));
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

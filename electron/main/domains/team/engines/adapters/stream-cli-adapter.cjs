'use strict';

const { execFile, spawn } = require('node:child_process');
const readline = require('node:readline');
const { promisify } = require('node:util');
const { resolveEngineBinary } = require('../discovery.cjs');
const { createStreamUpdates } = require('../../team-stream-updates.cjs');
const {
  DETACHED_SPAWN,
  createTailBuffer,
  killProcessTree,
  truncateToolArguments,
} = require('./process-utils.cjs');

const execFileAsync = promisify(execFile);
const MAX_TEXT_CHARS = 196_608;
const MAX_THINKING_CHARS = 65_536;
const MAX_STDERR_CHARS = 32_768;
const MAX_RAW_LINES = 200;
const MAX_TOOL_CALLS = 80;
const STREAM_EMIT_INTERVAL_MS = 120;
const AGY_DEFAULT_FALLBACK_MODEL = 'gemini-4-carbon-medium';
const AGY_MODEL_CACHE_TTL_MS = 10 * 60_000;

let cachedAgyDefaultModel = '';
let cachedAgyDefaultModelAt = 0;

function stripShellCommandWrapper(command) {
  const raw = String(command || '').trim();
  if (!raw) return '';
  const match = raw.match(/^(?:\/(?:usr\/)?bin\/(?:zsh|bash|sh)|zsh|bash|sh)\s+-(?:l?c)\s+([\s\S]+)$/);
  if (!match) return raw;
  let inner = match[1].trim();
  if ((inner.startsWith('"') && inner.endsWith('"')) || (inner.startsWith("'") && inner.endsWith("'"))) {
    inner = inner.slice(1, -1);
  }
  return inner.trim() || raw;
}

function formatCliErrorSummary(rawMessage) {
  let text = String(rawMessage || '').trim();
  if (!text) return '无错误输出';
  const agyIdx = text.indexOf('AGY_ERROR:');
  if (agyIdx !== -1) {
    const jsonPart = text.slice(agyIdx + 'AGY_ERROR:'.length).trim();
    try {
      const parsed = JSON.parse(jsonPart);
      if (parsed && typeof parsed.short_error === 'string' && parsed.short_error.trim()) {
        return parsed.short_error.trim();
      }
    } catch {
      // Fall through to trimmed prefix.
    }
    const prefix = text.slice(0, agyIdx).trim();
    if (prefix) text = prefix;
  }
  return text.replace(/^error:\s*/i, '').slice(-500);
}

async function resolveDefaultAgyModel(binaryPath, env) {
  try {
    const { getTeamSettings } = require('../../team-store.cjs');
    const configured = getTeamSettings()?.engines?.['antigravity-cli']?.defaultModel;
    if (typeof configured === 'string' && configured.trim()) {
      return configured.trim();
    }
  } catch {
    // Ignore when running in isolated unit tests without DB.
  }
  if (cachedAgyDefaultModel && Date.now() - cachedAgyDefaultModelAt < AGY_MODEL_CACHE_TTL_MS) {
    return cachedAgyDefaultModel;
  }
  if (binaryPath && process.env.NODE_ENV !== 'test') {
    try {
      const { stdout } = await execFileAsync(binaryPath, ['models'], {
        timeout: 6_000,
        maxBuffer: 128 * 1024,
        env,
      });
      const lines = String(stdout || '')
        .replace(/\r/g, '\n')
        .split('\n')
        .map((line) => line.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').trim())
        .filter((line) => line && !line.includes('Fetching available models'));
      const modelIds = [];
      for (const line of lines) {
        const token = line.split(/\s+/)[0];
        if (token && /^[a-z0-9][a-z0-9._-]{2,64}$/i.test(token)) {
          modelIds.push(token);
        }
      }
      const preferred = modelIds.find((id) => /gemini-.*carbon-medium|gemini-.*neon-medium|claude-sonnet/i.test(id))
        || modelIds[0]
        || '';
      if (preferred) {
        cachedAgyDefaultModel = preferred;
        cachedAgyDefaultModelAt = Date.now();
        return preferred;
      }
    } catch {
      // Fall back to known default below.
    }
  }
  return AGY_DEFAULT_FALLBACK_MODEL;
}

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
      const args = ['-p', prompt, '--output-format', 'stream-json', '--verbose', '--include-partial-messages'];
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
      if (reasoning !== 'off') args.push('--thinking');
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
      const effectiveModel = model || AGY_DEFAULT_FALLBACK_MODEL;
      const args = ['-p', prompt, '--output-format', 'stream-json', '--model', effectiveModel];
      if (sessionId) args.push('--resume', sessionId);
      if (reasoning && reasoning !== 'default' && reasoning !== 'off') {
        args.push('--effort', reasoning);
      }
      if (perm === 'full_auto') args.push('--dangerously-skip-permissions');
      else if (perm === 'workspace_auto') args.push('--mode', 'accept-edits');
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
    terminalError: false,
  };

  const itemTextMap = new Map();
  const itemReasoningMap = new Map();
  const MAX_TIMELINE_ITEMS = 400;
  const MAX_THINKING_SEGMENT_CHARS = 64_000;
  const MAX_TEXT_SEGMENT_CHARS = 16_000;
  const timeline = [];
  const timelineToolById = new Map();
  let thoughtSeq = 0;
  let textSeq = 0;

  function pushTimelineEntry(entry) {
    if (timeline.length >= MAX_TIMELINE_ITEMS) {
      const removed = timeline.shift();
      if (removed?.type === 'toolCall' && removed.id) timelineToolById.delete(removed.id);
    }
    timeline.push(entry);
  }

  function pushAssistantText(text, { live = false, replaceLive = false } = {}) {
    const raw = String(text || '');
    if (!raw) return;
    if (live) {
      if (replaceLive) liveTextBuf.clear();
      liveTextBuf.push(raw);
    } else {
      textBuf.push(raw);
    }
    const tail = timeline[timeline.length - 1];
    if (tail && tail.type === 'text') {
      if (live && replaceLive) {
        tail.text = raw.slice(-MAX_TEXT_SEGMENT_CHARS);
      } else if (!live && tail.live) {
        tail.text = raw.slice(-MAX_TEXT_SEGMENT_CHARS);
      } else {
        const sep = live ? '' : (tail.text && !tail.text.endsWith('\n') ? '\n' : '');
        const next = `${tail.text}${sep}${raw}`;
        tail.text = next.length > MAX_TEXT_SEGMENT_CHARS ? next.slice(-MAX_TEXT_SEGMENT_CHARS) : next;
      }
      tail.live = live;
      return;
    }
    textSeq += 1;
    pushTimelineEntry({
      type: 'text',
      id: `cli-text-${textSeq}`,
      text: raw.slice(-MAX_TEXT_SEGMENT_CHARS),
      live,
    });
  }

  function clearLiveTimelineEntries() {
    for (let i = timeline.length - 1; i >= 0; i -= 1) {
      if (timeline[i].live) timeline.splice(i, 1);
    }
  }

  function pushThinkingText(text, { live = false, replaceLive = false } = {}) {
    const raw = String(text || '');
    if (!raw) return;
    if (live) {
      if (replaceLive) liveThinkingBuf.clear();
      liveThinkingBuf.push(raw);
    } else {
      thinkingBuf.push(raw);
    }
    const tail = timeline[timeline.length - 1];
    if (tail && tail.type === 'thinking') {
      if (live && replaceLive) {
        tail.thinking = raw.slice(-MAX_THINKING_SEGMENT_CHARS);
      } else {
        const sep = live ? '' : (tail.thinking && !tail.thinking.endsWith('\n') ? '\n' : '');
        const next = `${tail.thinking}${sep}${raw}`;
        tail.thinking = next.length > MAX_THINKING_SEGMENT_CHARS ? next.slice(-MAX_THINKING_SEGMENT_CHARS) : next;
      }
      tail.live = live;
      return;
    }
    thoughtSeq += 1;
    pushTimelineEntry({
      type: 'thinking',
      id: `cli-think-${thoughtSeq}`,
      thinking: raw.slice(-MAX_THINKING_SEGMENT_CHARS),
      live,
    });
  }

  function pushToolCall(id, name, args, status = 'completed', output = '') {
    const resultText = typeof output === 'string' ? output.slice(-2000) : '';
    const cleanId = id ? String(id) : '';
    const normalizedArgs = args && typeof args === 'object' && typeof args.command === 'string'
      ? { ...args, command: stripShellCommandWrapper(args.command) }
      : args;
    const truncated = truncateToolArguments(normalizedArgs);
    if (cleanId) {
      const existing = state.toolCalls.find((tc) => tc.id === cleanId);
      if (existing) {
        if (name) existing.name = String(name).slice(0, 120);
        if (truncated && Object.keys(truncated).length > 0) existing.arguments = truncated;
        if (status) existing.status = status;
        if (resultText) existing.output = resultText;
        return;
      }
    }
    if (state.toolCalls.length >= MAX_TOOL_CALLS) {
      state.toolCalls.shift();
    }
    const item = {
      id: cleanId || `tool-${state.toolCalls.length + 1}`,
      name: String(name || 'tool').slice(0, 120),
      arguments: truncated,
      status,
      ...(resultText ? { output: resultText } : {}),
    };
    state.toolCalls.push(item);
    const tail = timeline[timeline.length - 1];
    if (tail && (tail.type === 'thinking' || tail.type === 'text')) tail.live = false;
    timelineToolById.set(item.id, item);
    pushTimelineEntry({ type: 'toolCall', id: item.id, ref: item });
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
      if (obj.type === 'turn.failed' || (obj.type === 'error' && obj.error?.name && obj.error?.data)) state.terminalError = true;
      const errMsg = typeof obj.message === 'string'
        ? obj.message
        : [obj.error?.message, obj.error?.data?.message, obj.error?.name].find((value) => typeof value === 'string') || '';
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
        pushAssistantText(ev.delta, { live: true });
      } else if (ev.type === 'thinking_delta' && typeof ev.delta === 'string') {
        pushThinkingText(ev.delta, { live: true });
      }
      return;
    }
    if (obj.type === 'message_end' && obj.message?.role === 'assistant' && Array.isArray(obj.message.content)) {
      liveTextBuf.clear();
      liveThinkingBuf.clear();
      clearLiveTimelineEntries();
      for (const block of obj.message.content) {
        if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
          pushAssistantText(block.text);
        } else if (block?.type === 'thinking' && !block.redacted && typeof block.thinking === 'string' && block.thinking.trim()) {
          pushThinkingText(block.thinking);
        } else if (block?.type === 'toolCall') {
          pushToolCall(block.id, block.name, block.arguments);
        }
      }
      return;
    }

    // OpenCode JSON events: { type: 'text' | 'reasoning' | 'tool_use' | 'step_finish', part: { ... } }
    if (obj.type === 'text' && typeof obj.part?.text === 'string') {
      pushAssistantText(obj.part.text);
      return;
    }
    if (obj.type === 'reasoning' && typeof obj.part?.text === 'string') {
      pushThinkingText(obj.part.text);
      return;
    }
    if (obj.type === 'tool_use' && obj.part) {
      pushToolCall(
        obj.part.callID || obj.part.id,
        obj.part.tool || obj.part.name,
        obj.part.state?.input || obj.part.input,
        obj.part.state?.status === 'error' ? 'failed' : 'completed',
        obj.part.state?.output || obj.part.state?.error,
      );
      return;
    }

    // Claude sends both deltas and an authoritative assistant block.
    if (obj.type === 'stream_event') {
      const event = obj.event;
      if (event?.type === 'content_block_delta') {
        if (event.delta?.type === 'text_delta') pushAssistantText(event.delta.text, { live: true });
        if (event.delta?.type === 'thinking_delta') pushThinkingText(event.delta.thinking, { live: true });
      } else if (event?.type === 'content_block_start' && event.content_block?.type === 'tool_use') {
        const block = event.content_block;
        pushToolCall(block.id, block.name, block.input, 'running');
      }
      return;
    }
    if (obj.type === 'user' && Array.isArray(obj.message?.content)) {
      for (const block of obj.message.content) {
        if (block?.type !== 'tool_result' || !block.tool_use_id) continue;
        const output = typeof block.content === 'string' ? block.content
          : Array.isArray(block.content) ? block.content.filter((part) => part?.type === 'text').at(-1)?.text : '';
        pushToolCall(block.tool_use_id, '', {}, block.is_error ? 'failed' : 'completed', output);
      }
      return;
    }
    if (obj.type === 'assistant' && Array.isArray(obj.message?.content)) {
      liveTextBuf.clear();
      liveThinkingBuf.clear();
      clearLiveTimelineEntries();
      for (const block of obj.message.content) {
        if (block?.type === 'text' && typeof block.text === 'string') {
          pushAssistantText(block.text);
        } else if (block?.type === 'thinking' && !block.redacted && typeof block.thinking === 'string') {
          pushThinkingText(block.thinking);
        } else if (block?.type === 'tool_use') {
          pushToolCall(block.id, block.name, block.input, 'running');
        }
      }
      return;
    }
    if (obj.type === 'result' && obj.is_error === true) {
      state.terminalError = true;
      if (state.errors.length >= 16) state.errors.shift();
      state.errors.push(formatCliErrorSummary(obj.result || obj.errors?.at?.(-1) || '引擎报告执行失败'));
      return;
    }
    if (obj.type === 'result' && typeof obj.result === 'string' && obj.result.trim()) {
      state.finalResultText = obj.result.trim().slice(0, MAX_TEXT_CHARS);
      return;
    }

    // Antigravity CLI (`agy -p ... --output-format stream-json`) NDJSON events.
    if (typeof obj.event === 'string') {
      if (obj.event === 'init') {
        const convId = obj.conversation_id || obj.init?.conversation_id;
        if (typeof convId === 'string' && convId.trim()) state.sessionId = convId.trim();
        return;
      }
      if (obj.event === 'step_update' && obj.step_update && typeof obj.step_update === 'object') {
        const su = obj.step_update;
        if (typeof su.conversation_id === 'string' && su.conversation_id.trim()) {
          state.sessionId = su.conversation_id.trim();
        }
        if (su.usage && typeof su.usage === 'object') {
          const total = Number(su.usage.total_tokens || ((Number(su.usage.input_tokens || 0) + Number(su.usage.output_tokens || 0))));
          if (Number.isFinite(total) && total > 0) state.tokens = Math.max(state.tokens, total);
        }
        if (typeof su.text_delta === 'string' && su.text_delta) {
          pushAssistantText(su.text_delta, { live: true });
        }
        if (typeof su.thinking_delta === 'string' && su.thinking_delta) {
          pushThinkingText(su.thinking_delta, { live: true });
        } else if (typeof su.thought_delta === 'string' && su.thought_delta) {
          pushThinkingText(su.thought_delta, { live: true });
        }
        const stepType = String(su.step_type || '').trim();
        if (
          stepType
          && stepType !== 'user_input'
          && stepType !== 'agent_response'
          && stepType !== 'planner_response'
        ) {
          const stepId = `agy-step-${su.step_index ?? state.toolCalls.length + 1}`;
          const stepStatus = su.state === 'DONE' ? 'completed' : su.state === 'ERROR' ? 'failed' : 'running';
          const summaryArg = su.command || su.path || su.query || su.summary || su.tool_name || '';
          pushToolCall(
            stepId,
            su.tool_name || stepType,
            summaryArg ? { command: String(summaryArg) } : {},
            stepStatus,
          );
        }
        return;
      }
      if (obj.event === 'result' && obj.result && typeof obj.result === 'object') {
        const res = obj.result;
        if (typeof res.conversation_id === 'string' && res.conversation_id.trim()) {
          state.sessionId = res.conversation_id.trim();
        }
        if (res.usage && typeof res.usage === 'object') {
          const total = Number(res.usage.total_tokens || ((Number(res.usage.input_tokens || 0) + Number(res.usage.output_tokens || 0))));
          if (Number.isFinite(total) && total > 0) state.tokens = Math.max(state.tokens, total);
        }
        if (typeof res.response === 'string' && res.response.trim()) {
          state.finalResultText = res.response.trim().slice(0, MAX_TEXT_CHARS);
          liveTextBuf.clear();
        }
        if (res.status === 'ERROR' || res.error) {
          state.terminalError = true;
          const errText = formatCliErrorSummary(typeof res.error === 'string' ? res.error : res.error?.message || res.message);
          if (errText) state.errors.push(errText);
        }
        return;
      }
    }

    // Codex exec --json events: item.started / item.updated / item.completed
    if (obj.item && typeof obj.item === 'object') {
      const itemId = String(obj.item.id || '');
      const isCompleted = obj.type === 'item.completed';
      const isStarted = obj.type === 'item.started';
      if (obj.item.type === 'agent_message' && typeof obj.item.text === 'string') {
        if (isCompleted) {
          if (itemId) itemTextMap.delete(itemId);
          liveTextBuf.clear();
          pushAssistantText(obj.item.text);
        } else if (itemId) {
          itemTextMap.set(itemId, obj.item.text);
          pushAssistantText([...itemTextMap.values()].join('\n'), { live: true, replaceLive: true });
        } else {
          pushAssistantText(obj.item.text, { live: true, replaceLive: true });
        }
        return;
      }
      if (obj.item.type === 'reasoning' && typeof obj.item.text === 'string') {
        if (isCompleted) {
          if (itemId) itemReasoningMap.delete(itemId);
          liveThinkingBuf.clear();
          const tail = timeline[timeline.length - 1];
          if (tail && tail.type === 'thinking' && tail.live) {
            tail.thinking = obj.item.text.slice(-MAX_THINKING_SEGMENT_CHARS);
            tail.live = false;
            thinkingBuf.push(obj.item.text);
          } else {
            pushThinkingText(obj.item.text);
          }
        } else if (itemId) {
          itemReasoningMap.set(itemId, obj.item.text);
          pushThinkingText([...itemReasoningMap.values()].join('\n'), { live: true, replaceLive: true });
        } else {
          pushThinkingText(obj.item.text, { live: true, replaceLive: true });
        }
        return;
      }
      if (obj.item.type === 'command_execution' || obj.item.type === 'mcp_tool_call') {
        const status = isCompleted
          ? (Number(obj.item.exit_code || 0) !== 0 ? 'failed' : 'completed')
          : isStarted
            ? 'running'
            : (obj.item.status === 'in_progress' ? 'running' : 'completed');
        pushToolCall(
          itemId || `codex-${state.toolCalls.length + 1}`,
          obj.item.tool || obj.item.type,
          { command: obj.item.command || '' },
          status,
          typeof obj.item.aggregated_output === 'string' ? obj.item.aggregated_output : '',
        );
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
    let hasTimelineText = false;
    if (timeline.length > 0) {
      for (const entry of timeline) {
        if (entry.type === 'thinking') {
          const clean = String(entry.thinking || '').trim();
          if (clean) assistantBlocks.push({ type: 'thinking', id: entry.id, thinking: clean });
        } else if (entry.type === 'toolCall' && entry.ref) {
          const tc = entry.ref;
          assistantBlocks.push({
            type: 'toolCall',
            id: tc.id,
            name: tc.name,
            arguments: tc.arguments,
            status: tc.status || 'completed',
            ...(tc.output ? { output: tc.output } : {}),
          });
        } else if (entry.type === 'text') {
          const clean = String(entry.text || '').trim();
          if (clean) {
            hasTimelineText = true;
            assistantBlocks.push({ type: 'text', id: entry.id, text: clean });
          }
        }
      }
      if (!hasTimelineText) {
        const mergedText = textBuf.toString(liveTextBuf.toString()).trim();
        const rawBody = state.finalResultText || mergedText || '';
        const body = rawBody.length > 16_000 ? rawBody.slice(-16_000) : rawBody;
        if (body) assistantBlocks.push({ type: 'text', text: body });
      }
    } else {
      const thinking = thinkingBuf.toString(liveThinkingBuf.toString()).trim();
      if (thinking) assistantBlocks.push({ type: 'thinking', thinking: thinking.slice(-64_000) });
      for (const tc of state.toolCalls.slice(-50)) {
        assistantBlocks.push({
          type: 'toolCall',
          id: tc.id,
          name: tc.name,
          arguments: tc.arguments,
          status: tc.status || 'completed',
          ...(tc.output ? { output: tc.output } : {}),
        });
      }
      const mergedText = textBuf.toString(liveTextBuf.toString()).trim();
      const rawBody = state.finalResultText || mergedText || '';
      const body = rawBody.length > 16_000 ? rawBody.slice(-16_000) : rawBody;
      if (body) assistantBlocks.push({ type: 'text', text: body });
    }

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

  const effectiveBot = spec.id === 'antigravity-cli' && !String(bot?.engineModel || '').trim()
    ? { ...bot, engineModel: await resolveDefaultAgyModel(probe.binaryPath, env) }
    : bot;

  const invocation = buildStreamCliInvocation(spec, {
    bot: effectiveBot,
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
    const updates = createStreamUpdates(STREAM_EMIT_INTERVAL_MS, () => onTranscriptUpdate?.(acc.buildTranscript()));
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      updates.flush();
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

    rl.on('line', (line) => {
      acc.ingestLine(line);
      if (onTranscriptUpdate) updates.schedule();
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
      if (code !== 0 || acc.state.terminalError) {
        const structuredError = acc.state.errors.at(-1) || '';
        const stderrText = structuredError || stderrBuf.toString().trim()
          || acc.state.rawLines.filter((line) => !line.startsWith('{') && !line.startsWith('[')).slice(-5).join('\n');
        finish(reject, new Error(`${spec.name} 执行失败${code ? `（退出码 ${code}）` : ''}：${formatCliErrorSummary(stderrText)}`));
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

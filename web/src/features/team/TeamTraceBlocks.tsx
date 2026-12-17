import { useMemo, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { FileKindIcon } from '../../shared/files/FileKindIcon';
import { Markdown } from '../../shared/markdown/Markdown';
import type { ChatMessage, TodoDetails } from '../../types/chat-types';

type TeamTranscriptMessage = {
  id?: string;
  role: string;
  content?: unknown;
  text?: string;
  thinking?: string;
  toolName?: string;
  toolCallId?: string;
  isError?: boolean;
  details?: { patch?: unknown; diff?: unknown };
  toolCalls?: Array<{ id?: string; name?: string; arguments?: Record<string, unknown> }>;
};
import { ActivityDetails } from '../conversation/tasks/ActivityDetails';
import { countPatchLines } from '../conversation/tasks/tool-edit-diff';
import {
  extractThoughtHeadline,
  type StepIconKind,
} from '../conversation/transcript/narrative-stream-model';
import { StepGlyph } from '../conversation/transcript/StepGlyph';
import type { ActivityEntry } from '../conversation/transcript/turn-content';
import '../conversation/styles/narrative-workstream.css';
import '../conversation/styles/execution-trace.css';

export interface RoomToolCallItem {
  id: string;
  name: string;
  toolKind?: string;
  summary?: string;
  arguments?: Record<string, unknown>;
  patch?: string;
  output?: string;
  status?: 'running' | 'completed' | 'failed';
}

export type RoomTraceStep =
  | {
      kind: 'thinking';
      id: string;
      text: string;
    }
  | {
      kind: 'text';
      id: string;
      text: string;
    }
  | ({
      kind: 'tool';
    } & RoomToolCallItem);

export function cleanToolOutputText(raw?: string): string {
  return String(raw || '')
    .replace(/<\/?harness>/gi, '')
    .trim();
}

export function cleanToolCommandSummary(summary?: string): string {
  const raw = String(summary || '').trim();
  if (!raw) return '';
  const match = raw.match(/^(?:\/(?:usr\/)?bin\/(?:zsh|bash|sh)|zsh|bash|sh)\s+-(?:l?c)\s+([\s\S]+)$/);
  if (!match) return raw;
  let inner = match[1].trim();
  if ((inner.startsWith('"') && inner.endsWith('"')) || (inner.startsWith("'") && inner.endsWith("'"))) {
    inner = inner.slice(1, -1);
  }
  return inner.trim() || raw;
}

/**
 * Strip repetitive shell prologue (export PATH=..., cd /worktree &&, set -euo pipefail)
 * so the visible trace row leads with the actual command the user cares about.
 */
export function stripShellBoilerplate(command: string): string {
  let text = command.replace(/\r?\n/g, ' ; ').replace(/\s+/g, ' ').trim();
  let guard = 0;
  while (guard < 6) {
    guard += 1;
    const next = text
      .replace(/^export\s+[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|[^\s;&]+)\s*(?:&&|;)?\s*/i, '')
      .replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|[^\s;&]+)\s+)+(?=[A-Za-z0-9_./-]+)/, '')
      .replace(/^cd\s+(?:"[^"]*"|'[^']*'|[^\s;&]+)\s*(?:&&|;)\s*/i, '')
      .replace(/^set\s+-[a-zA-Z]+(?:\s+-o\s+\w+)?\s*(?:&&|;)\s*/i, '')
      .replace(/^source\s+(?:"[^"]*"|'[^']*'|[^\s;&]+)\s*(?:&&|;)\s*/i, '')
      .trim();
    if (!next || next === text) break;
    text = next;
  }
  return text || command.trim();
}

function classifyShellIntent(cmd: string, isRunning: boolean): string {
  const s = cmd.trim();
  if (/(?:^|\s)(?:pytest|vitest|jest|mocha|cargo\s+test|go\s+test|pnpm\s+test|npm\s+test|node\s+--test)\b/i.test(s)) {
    return isRunning ? '正在测试' : '运行测试';
  }
  if (/(?:^|\s)(?:tsc|vite\s+build|pnpm\s+(?:run\s+)?build|npm\s+run\s+build|ruff|eslint|mypy|cargo\s+check|cargo\s+build)\b/i.test(s)) {
    return isRunning ? '正在检查' : '检查与构建';
  }
  if (/^git\s+(?:status|diff|log|show|branch|rev-parse|ls-files)\b/i.test(s)) {
    return isRunning ? '正在查 Git' : 'Git 检查';
  }
  if (/^(?:rg|grep|ag|fd|find)\b/i.test(s)) {
    return isRunning ? '正在检索' : '检索代码';
  }
  return '';
}

const SHELL_CMD_HEAD_RE = /^(?:git|find|ls|rg|grep|ag|fd|cat|head|tail|sed|awk|wc|sort|uniq|cut|tr|xargs|echo|printf|pwd|cd|mkdir|rm|cp|mv|chmod|chown|touch|ln|stat|file|which|whereis|env|export|ifconfig|ip|lsof|ps|kill|pkill|curl|wget|ssh|scp|rsync|tar|zip|unzip|open|pbcopy|pbpaste|defaults|xcodebuild|xcrun|swift|swiftc|pod|carthage|pnpm|npm|npx|yarn|bun|node|deno|tsx|tsc|vitest|jest|eslint|prettier|python|python3|pip|pip3|uv|pytest|poetry|ruff|mypy|go|cargo|rustc|make|cmake|docker|kubectl|gh|brew|sqlite3|psql|redis-cli|sh|bash|zsh)\b/i;

function looksLikeShellCommand(text: string): boolean {
  const clean = text.trim();
  if (!clean) return false;
  if (SHELL_CMD_HEAD_RE.test(clean)) return true;
  if (/\s(?:\|\||&&|\||2>|1>|>>)\s*/.test(clean)) return true;
  return false;
}

function looksLikeFilePath(value: string): boolean {
  const clean = value.trim();
  if (!clean || /\s/.test(clean)) return false;
  return clean.includes('/') || /\.[a-z0-9]{1,8}$/i.test(clean);
}

function normalizePathKey(value: string): string {
  return value.replace(/\\/g, '/').trim();
}

function basenameOf(filePath: string): string {
  return filePath.split(/[\\/]/).pop() || filePath;
}

function compactRelativeFileLabel(filePath: string, cwd?: string): string {
  const normalized = normalizePathKey(filePath);
  if (!normalized) return '';
  let display = normalized;
  if (cwd) {
    const cleanCwd = normalizePathKey(cwd).replace(/\/+$/, '');
    if (cleanCwd && display.startsWith(`${cleanCwd}/`)) {
      display = display.slice(cleanCwd.length + 1);
    }
  }
  if (display.startsWith('/')) {
    const parts = display.split('/').filter(Boolean);
    display = parts.length <= 2 ? parts.join('/') : parts.slice(-2).join('/');
  }
  if (display.length <= 52) return display;
  const parts = display.split('/').filter(Boolean);
  if (parts.length >= 2) {
    const tail = parts.slice(-2).join('/');
    if (tail.length <= 52) return tail;
  }
  return basenameOf(display);
}

function splitFileDisplay(label: string): { dir: string; name: string } {
  const slash = label.lastIndexOf('/');
  if (slash < 0) return { dir: '', name: label };
  return { dir: label.slice(0, slash + 1), name: label.slice(slash + 1) };
}

function compactText(value: unknown, limit = 72): string {
  if (typeof value !== 'string') return '';
  const clean = value.trim().replace(/\s+/g, ' ');
  if (!clean) return '';
  return clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean;
}

function summarizeArgs(args: unknown): string {
  if (!args || typeof args !== 'object') return '';
  const record = args as Record<string, unknown>;
  for (const key of ['filePath', 'file_path', 'path', 'command', 'cmd', 'pattern', 'query', 'url', 'message']) {
    const val = record[key];
    if (typeof val === 'string' && val.trim()) {
      return val.trim().replace(/\s+/g, ' ').slice(0, 160);
    }
  }
  return '';
}

function extractArgFilePath(args?: Record<string, unknown>): string {
  if (!args) return '';
  for (const key of ['path', 'file_path', 'filePath', 'target_file', 'filename']) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return '';
}

function extractArgCommand(args?: Record<string, unknown>): string {
  if (!args) return '';
  for (const key of ['command', 'cmd', 'CommandLine']) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) return cleanToolCommandSummary(val);
  }
  return '';
}

interface ParsedToolDisplay {
  icon: StepIconKind;
  prefix: string;
  filePath?: string;
  fileLabel?: string;
  detail?: string;
  command?: string;
  isWrite?: boolean;
}

/**
 * Parse tool metadata from Pi Durable, stream-json CLIs, and ACP titles
 * (e.g. `File apps/apple/.../Foo.swift`, `git status -sb ...`, `read`, `bash`)
 * into Conversation-equivalent icon, prefix, file label, and command text.
 */
export function parseRoomToolDisplay(
  tc: RoomToolCallItem,
  isRunning: boolean,
  cwd?: string,
): ParsedToolDisplay {
  const rawName = String(tc.name || 'tool').trim();
  const lower = rawName.toLowerCase();
  const toolKind = String(tc.toolKind || '').toLowerCase();
  const args = tc.arguments;
  const argPath = extractArgFilePath(args);
  const argCmd = extractArgCommand(args);
  const cleanedSummary = cleanToolCommandSummary(tc.summary);

  let icon: StepIconKind = 'other';
  let isWrite = false;
  let filePath = argPath;
  let command = argCmd;
  let detail = '';

  // 1. Explicit structured tool names
  if (lower === 'command_execution' || lower === 'run_command' || lower === 'bash' || lower === 'powershell' || lower === 'shell') {
    icon = 'command';
  } else if (lower === 'view_file' || lower === 'read_file' || lower === 'read' || lower === 'view_file_outline' || lower === 'view_code_item') {
    icon = 'read';
  } else if (lower === 'write_file' || lower === 'write' || lower === 'create_file') {
    icon = 'edit';
    isWrite = true;
  } else if (lower === 'edit_file' || lower === 'replace_file_content' || lower === 'multi_replace_file_content' || lower === 'edit' || lower === 'apply_patch') {
    icon = 'edit';
  } else if (lower === 'grep_search' || lower === 'find_by_name' || lower === 'grep' || lower === 'find' || lower === 'glob' || lower === 'ls' || lower === 'list_dir') {
    icon = 'search';
  } else if (lower.includes('web') || lower.includes('browser') || lower.includes('fetch')) {
    icon = 'web';
  } else if (lower.includes('subagent') || lower.includes('team_')) {
    icon = 'agent';
  } else {
    // 2. ACP `kind` or human-readable `title` heuristics
    const readTitleMatch = rawName.match(/^(?:file|read|reading|view|viewing|open|opening|读取|查看)\s+(.+)$/i);
    const writeTitleMatch = rawName.match(/^(?:write|writing|create|creating|new file|创建|写入)\s+(.+)$/i);
    const editTitleMatch = rawName.match(/^(?:edit|editing|update|updating|modify|modifying|patch|patching|delete|deleting|编辑|修改)\s+(.+)$/i);
    const searchTitleMatch = rawName.match(/^(?:search|searching|grep|find|finding|glob|list|listing|搜索|查找)\s+(.+)$/i);
    const webTitleMatch = rawName.match(/^(?:fetch|fetching|browse|browsing|web)\s+(.+)$/i);
    const runTitleMatch = rawName.match(/^(?:run|running|exec|execute|executing|command|shell|运行|执行)\s+(.+)$/i);

    if (toolKind === 'read' || readTitleMatch) {
      icon = 'read';
      if (!filePath && readTitleMatch) {
        const candidate = readTitleMatch[1].trim();
        if (looksLikeFilePath(candidate)) filePath = candidate;
        else detail = candidate;
      }
    } else if (writeTitleMatch) {
      icon = 'edit';
      isWrite = true;
      if (!filePath) {
        const candidate = writeTitleMatch[1].trim();
        if (looksLikeFilePath(candidate)) filePath = candidate;
        else detail = candidate;
      }
    } else if (toolKind === 'edit' || toolKind === 'delete' || toolKind === 'move' || editTitleMatch) {
      icon = 'edit';
      if (!filePath && editTitleMatch) {
        const candidate = editTitleMatch[1].trim();
        if (looksLikeFilePath(candidate)) filePath = candidate;
        else detail = candidate;
      }
    } else if (toolKind === 'search' || searchTitleMatch) {
      icon = 'search';
      if (searchTitleMatch) detail = searchTitleMatch[1].trim();
    } else if (toolKind === 'fetch' || webTitleMatch) {
      icon = 'web';
      if (webTitleMatch) detail = webTitleMatch[1].trim();
    } else if (toolKind === 'execute' || runTitleMatch || looksLikeShellCommand(rawName)) {
      icon = 'command';
      if (!command) {
        command = cleanToolCommandSummary(runTitleMatch ? runTitleMatch[1] : rawName);
      }
    } else if (looksLikeFilePath(rawName)) {
      icon = 'read';
      if (!filePath) filePath = rawName;
    }
  }

  if ((icon === 'read' || icon === 'edit') && !filePath && looksLikeFilePath(cleanedSummary)) {
    filePath = cleanedSummary;
  }
  if (icon === 'command' && !command) {
    command = cleanedSummary || (rawName !== 'bash' && rawName !== 'run_command' && rawName !== 'command_execution' && rawName !== 'shell' ? cleanToolCommandSummary(rawName) : '');
  }

  const fileLabel = filePath ? compactRelativeFileLabel(filePath, cwd) : undefined;

  if (icon === 'read') {
    return {
      icon,
      prefix: isRunning ? '正在读取' : '已读取',
      filePath: filePath || undefined,
      fileLabel,
      detail: fileLabel ? undefined : (compactText(detail || cleanedSummary, 64) || '文件'),
    };
  }

  if (icon === 'edit') {
    const prefix = isWrite
      ? (isRunning ? '正在创建' : '已创建')
      : (isRunning ? '正在编辑' : '已编辑');
    return {
      icon,
      isWrite,
      prefix,
      filePath: filePath || undefined,
      fileLabel,
      detail: fileLabel ? undefined : (compactText(detail || cleanedSummary, 64) || '文件'),
    };
  }

  if (icon === 'command') {
    const cleanCmd = command ? stripShellBoilerplate(command) : '';
    const intent = cleanCmd ? classifyShellIntent(cleanCmd, isRunning) : '';
    return {
      icon,
      prefix: intent,
      command: command || undefined,
      detail: compactText(cleanCmd || '执行命令', intent ? 66 : 78),
    };
  }

  if (icon === 'search') {
    const pattern = compactText(
      (args && (args.pattern || args.query || args.glob)) || detail || (!filePath ? cleanedSummary : ''),
      48,
    );
    return {
      icon,
      prefix: isRunning ? '正在搜索' : '已搜索',
      filePath: filePath || undefined,
      fileLabel,
      detail: pattern || undefined,
    };
  }

  if (icon === 'web') {
    return {
      icon,
      prefix: isRunning ? '正在访问' : '已访问',
      detail: compactText((args && (args.url || args.query)) || detail || cleanedSummary, 64) || undefined,
    };
  }

  if (icon === 'agent') {
    return {
      icon,
      prefix: isRunning ? '正在协作' : '协作调用',
      detail: compactText(cleanedSummary || rawName, 64),
    };
  }

  return {
    icon: 'other',
    prefix: rawName === 'mcp_tool_call' ? 'MCP 工具' : rawName,
    detail: cleanedSummary && cleanedSummary !== rawName ? compactText(cleanedSummary, 64) : undefined,
  };
}

function buildToolActivityDetailsInput(
  tc: RoomToolCallItem,
  parsed: ParsedToolDisplay,
  isRunning: boolean,
): { entry: Extract<ActivityEntry, { kind: 'tool' }>; result?: ChatMessage } {
  const baseArgs: Record<string, unknown> = tc.arguments ? { ...tc.arguments } : {};
  let toolName = tc.name;
  if (parsed.icon === 'command') {
    toolName = 'bash';
    if (!baseArgs.command && parsed.command) {
      baseArgs.command = parsed.command;
    }
  } else if (parsed.icon === 'read') {
    toolName = 'read';
    if (!baseArgs.path && !baseArgs.file_path && parsed.filePath) {
      baseArgs.path = parsed.filePath;
    }
  } else if (parsed.icon === 'edit') {
    toolName = parsed.isWrite ? 'write' : 'edit';
    if (!baseArgs.path && !baseArgs.file_path && parsed.filePath) {
      baseArgs.path = parsed.filePath;
    }
  } else if (Object.keys(baseArgs).length === 0 && tc.summary) {
    baseArgs.summary = cleanToolCommandSummary(tc.summary);
  }

  const entry: Extract<ActivityEntry, { kind: 'tool' }> = {
    kind: 'tool',
    key: tc.id,
    call: {
      type: 'toolCall',
      id: tc.id,
      name: toolName,
      arguments: baseArgs,
    },
    live: isRunning,
  };

  const cleanedOutput = cleanToolOutputText(tc.output);
  const result: ChatMessage | undefined = (!isRunning || cleanedOutput || tc.patch || tc.status === 'failed')
    ? {
        role: 'toolResult',
        toolCallId: tc.id,
        toolName,
        content: cleanedOutput ? [{ type: 'text', text: cleanedOutput }] : [],
        ...(tc.patch ? { details: { patch: tc.patch } } : {}),
        isError: tc.status === 'failed',
        timestamp: 0,
      }
    : undefined;

  return { entry, result };
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content
    .map((block) => (block && typeof block === 'object' && (block as { type?: string }).type === 'text'
      ? String((block as { text?: string }).text || '')
      : ''))
    .filter(Boolean)
    .join('\n')
    .trim();
}

export interface StructuredTranscriptTurn {
  role: 'user' | 'assistant';
  text: string;
  thinking: string;
  toolCalls: RoomToolCallItem[];
  steps: RoomTraceStep[];
}

/**
 * Group raw Pi Durable / external CLI transcript messages (`user`, `assistant`, `toolResult`)
 * into clean turns where `toolResult` outputs attach to their matching `toolCall`
 * and chronological `steps` preserve interleaved thinking & tool execution order.
 */
export function groupStructuredTranscript(messages: TeamTranscriptMessage[]): StructuredTranscriptTurn[] {
  const turns: StructuredTranscriptTurn[] = [];
  let currentAssistant: StructuredTranscriptTurn | null = null;
  const toolIndex = new Map<string, RoomToolCallItem>();
  const stepToolIndex = new Map<string, Extract<RoomTraceStep, { kind: 'tool' }>>();
  let thoughtSeq = 0;
  let textSeq = 0;

  const appendTextStep = (target: StructuredTranscriptTurn, clean: string, explicitId = '') => {
    target.text = target.text ? `${target.text}\n\n${clean}` : clean;
    const prevStep = target.steps[target.steps.length - 1];
    if (prevStep && prevStep.kind === 'text') {
      prevStep.text = `${prevStep.text}\n\n${clean}`;
    } else {
      textSeq += 1;
      target.steps.push({
        kind: 'text',
        id: explicitId || `text-${textSeq}`,
        text: clean,
      });
    }
  };

  const ensureAssistant = () => {
    if (!currentAssistant) {
      currentAssistant = { role: 'assistant', text: '', thinking: '', toolCalls: [], steps: [] };
      turns.push(currentAssistant);
    }
    return currentAssistant;
  };

  for (const raw of messages || []) {
    if (!raw || typeof raw !== 'object') continue;
    if (raw.role === 'user') {
      const text = extractTextFromContent(raw.content);
      if (text) {
        currentAssistant = null;
        toolIndex.clear();
        stepToolIndex.clear();
        turns.push({ role: 'user', text, thinking: '', toolCalls: [], steps: [] });
      }
      continue;
    }

    if (raw.role === 'toolResult') {
      const rec = raw as TeamTranscriptMessage;
      const output = cleanToolOutputText(extractTextFromContent(raw.content)).slice(-2000);
      const rawPatch = typeof rec.details?.patch === 'string' && rec.details.patch.trim()
        ? rec.details.patch
        : (typeof rec.details?.diff === 'string' && rec.details.diff.trim() ? rec.details.diff : '');
      const id = rec.toolCallId ? String(rec.toolCallId) : '';
      const existing = id ? toolIndex.get(id) : undefined;
      const existingStep = id ? stepToolIndex.get(id) : undefined;
      if (existing || existingStep) {
        const nextStatus = rec.isError ? 'failed' : 'completed';
        if (existing) {
          if (output) existing.output = output;
          if (rawPatch) existing.patch = rawPatch;
          existing.status = nextStatus;
        }
        if (existingStep) {
          if (output) existingStep.output = output;
          if (rawPatch) existingStep.patch = rawPatch;
          existingStep.status = nextStatus;
        }
      } else if (output || rawPatch) {
        const target = ensureAssistant();
        const item: RoomToolCallItem = {
          id: id || `tool-res-${target.toolCalls.length + 1}`,
          name: String(rec.toolName || 'tool'),
          ...(rawPatch ? { patch: rawPatch } : {}),
          ...(output ? { output } : {}),
          status: rec.isError ? 'failed' : 'completed',
        };
        target.toolCalls.push(item);
        target.steps.push({ kind: 'tool', ...item });
      }
      continue;
    }

    if (raw.role === 'assistant') {
      const target = ensureAssistant();
      const rawContent: unknown = raw.content;
      if (typeof rawContent === 'string') {
        const clean = rawContent.trim();
        if (clean) appendTextStep(target, clean);
      } else if (Array.isArray(rawContent)) {
        for (const block of rawContent) {
          if (!block || typeof block !== 'object') continue;
          const b = block as Record<string, unknown>;
          if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
            const clean = b.text.trim();
            appendTextStep(target, clean, typeof b.id === 'string' ? b.id : '');
          } else if (b.type === 'thinking' && !b.redacted && typeof b.thinking === 'string' && b.thinking.trim()) {
            const clean = b.thinking.trim();
            target.thinking = target.thinking ? `${target.thinking}\n\n${clean}` : clean;
            const prevStep = target.steps[target.steps.length - 1];
            if (prevStep && prevStep.kind === 'thinking') {
              prevStep.text = `${prevStep.text}\n\n${clean}`;
            } else {
              thoughtSeq += 1;
              target.steps.push({
                kind: 'thinking',
                id: typeof b.id === 'string' && b.id ? b.id : `think-${thoughtSeq}`,
                text: clean,
              });
            }
          } else if (b.type === 'toolCall' && typeof b.name === 'string') {
            const id = String(b.id || `${b.name}-${target.toolCalls.length + 1}`);
            const output = typeof b.output === 'string' ? cleanToolOutputText(b.output).slice(-2000) : '';
            const patch = typeof b.patch === 'string' && b.patch.trim() ? b.patch : '';
            const status = b.status === 'running' || b.status === 'failed' ? b.status : 'completed';
            const rawArgs = b.arguments && typeof b.arguments === 'object' && !Array.isArray(b.arguments)
              ? (b.arguments as Record<string, unknown>)
              : undefined;
            const toolKind = typeof b.kind === 'string' && b.kind.trim() ? b.kind.trim() : undefined;
            const summary = summarizeArgs(rawArgs);
            const existing = toolIndex.get(id);
            if (existing) {
              existing.name = b.name;
              if (toolKind) existing.toolKind = toolKind;
              if (summary) existing.summary = summary;
              if (rawArgs && Object.keys(rawArgs).length > 0) existing.arguments = rawArgs;
              if (patch) existing.patch = patch;
              if (output) existing.output = output;
              existing.status = status;
            } else {
              const item: RoomToolCallItem = {
                id,
                name: b.name,
                ...(toolKind ? { toolKind } : {}),
                summary,
                ...(rawArgs && Object.keys(rawArgs).length > 0 ? { arguments: rawArgs } : {}),
                ...(patch ? { patch } : {}),
                ...(output ? { output } : {}),
                status,
              };
              toolIndex.set(id, item);
              target.toolCalls.push(item);
            }
            const existingStep = stepToolIndex.get(id);
            if (existingStep) {
              existingStep.name = b.name;
              if (toolKind) existingStep.toolKind = toolKind;
              if (summary) existingStep.summary = summary;
              if (rawArgs && Object.keys(rawArgs).length > 0) existingStep.arguments = rawArgs;
              if (patch) existingStep.patch = patch;
              if (output) existingStep.output = output;
              existingStep.status = status;
            } else {
              const stepItem: Extract<RoomTraceStep, { kind: 'tool' }> = {
                kind: 'tool',
                id,
                name: b.name,
                ...(toolKind ? { toolKind } : {}),
                summary,
                ...(rawArgs && Object.keys(rawArgs).length > 0 ? { arguments: rawArgs } : {}),
                ...(patch ? { patch } : {}),
                ...(output ? { output } : {}),
                status,
              };
              stepToolIndex.set(id, stepItem);
              target.steps.push(stepItem);
            }
          }
        }
      }
    }
  }

  return turns.filter((t) => Boolean(t.text || t.thinking || t.toolCalls.length || t.steps.length));
}

function normalizeTraceSteps(
  steps: readonly RoomTraceStep[] | undefined,
  thinking: string,
  toolCalls: readonly RoomToolCallItem[],
  isStreaming: boolean,
  hasText: boolean,
): RoomTraceStep[] {
  if (Array.isArray(steps) && steps.length > 0) {
    return steps.filter((step) => {
      if (!step) return false;
      if (step.kind === 'thinking' || step.kind === 'text') return Boolean(step.text?.trim());
      return Boolean(step.name);
    }).map((step, i) => step.id ? step : { ...step, id: step.kind + ':' + i });
  }
  const fallback: RoomTraceStep[] = [];
  const cleanThinking = thinking.trim();
  const hasRunningTool = isStreaming && toolCalls.some((tc) => tc.status === 'running');
  const placeThinkingLast = Boolean(cleanThinking && isStreaming && !hasText && !hasRunningTool && toolCalls.length > 0);
  if (cleanThinking && !placeThinkingLast) {
    fallback.push({ kind: 'thinking', id: '__thinking__', text: cleanThinking });
  }
  for (const tc of toolCalls) {
    fallback.push({ kind: 'tool', ...tc });
  }
  if (cleanThinking && placeThinkingLast) {
    fallback.push({ kind: 'thinking', id: '__thinking__', text: cleanThinking });
  }
  return fallback;
}

/**
 * Partition chronological steps identically to Conversation's `partitionTurnNarrativeBlocks`:
 * - Everything up to and including the last thinking/tool step forms the process journal
 *   (including any intermediate progress narration text paragraphs in exact arrival order).
 * - Any text produced strictly AFTER the last thinking/tool step is the trailing answer.
 * - Backward-compatible with legacy messages whose `steps` contain no `text` entries.
 */
export function stripLiveBoardProtocolText(rawText: string, { settled = true } = {}): string {
  const input = typeof rawText === 'string' ? rawText : '';
  if (!input || !input.includes(':::')) return input;
  const normalized = input.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const hasTrailingNewline = normalized.endsWith('\n');
  const completeCount = settled ? lines.length : lines.length - 1;
  const visible: string[] = [];
  let inCard = false;
  let fence = '';
  let lastWasDirective = false;

  for (let i = 0; i < completeCount; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (inCard) {
      if (/^(`{3,}|~{3,})\s*(pi-dag|pi-result)\b/i.test(trimmed)) {
        inCard = false;
        const marker = /^(`{3,}|~{3,})/.exec(trimmed)![1];
        fence = marker[0].repeat(marker.length);
        visible.push(line);
        lastWasDirective = false;
        continue;
      }
      if (trimmed === ':::endcard' || /^:::endcard["']?\s*\/?>$/.test(trimmed) || trimmed === ':::') {
        inCard = false;
        lastWasDirective = true;
      }
      continue;
    }
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!fence) fence = marker[0].repeat(marker.length);
      else if (trimmed.startsWith(fence) && trimmed.slice(fence.length).trim() === '') fence = '';
      visible.push(line);
      lastWasDirective = false;
      continue;
    }
    if (!fence && (trimmed === ':::card' || trimmed.startsWith(':::card ') || trimmed.startsWith(':::board'))) {
      if (trimmed === ':::card' || trimmed.startsWith(':::card ')) inCard = true;
      lastWasDirective = true;
      continue;
    }
    if (lastWasDirective && trimmed === '' && (visible.length === 0 || visible[visible.length - 1].trim() === '')) {
      lastWasDirective = false;
      continue;
    }
    visible.push(line);
    lastWasDirective = false;
  }

  if (!settled && !hasTrailingNewline) {
    const tail = lines[lines.length - 1];
    const trimmedTail = tail.trimStart();
    const isPartialPrefix = trimmedTail.length > 0 && (
      ':::board'.startsWith(trimmedTail)
      || trimmedTail.startsWith(':::board')
      || ':::card'.startsWith(trimmedTail)
      || trimmedTail.startsWith(':::card')
    );
    if (!inCard && !(!fence && isPartialPrefix) && !(lastWasDirective && trimmedTail === '')) {
      visible.push(tail);
    }
  } else if (!settled && hasTrailingNewline && !inCard && !lastWasDirective && visible.length > 0) {
    visible.push('');
  }

  const out = visible.join('\n').replace(/\n{3,}/g, '\n\n');
  return settled ? out.trim() : out;
}

export function partitionRoomTraceSteps(
  rawSteps: readonly RoomTraceStep[] | undefined,
  fallbackText: string,
  options?: { settled?: boolean },
): {
  processSteps: RoomTraceStep[];
  trailingText: string;
  hasInterleavedText: boolean;
} {
  const settled = options?.settled ?? true;
  const cleanFallback = stripLiveBoardProtocolText(fallbackText, { settled });
  const steps: RoomTraceStep[] = [];
  if (Array.isArray(rawSteps)) {
    for (let i = 0; i < rawSteps.length; i += 1) {
      const step = rawSteps[i];
      if (!step) continue;
      if (step.kind === 'text') {
        const cleaned = stripLiveBoardProtocolText(step.text || '', { settled: settled || i < rawSteps.length - 1 });
        if (cleaned.trim()) steps.push({ ...step, text: cleaned });
      } else if (step.kind === 'thinking') {
        if (step.text?.trim()) steps.push(step);
      } else if (step.name) {
        steps.push(step);
      }
    }
  }

  const hasInterleavedText = steps.some((step) => step.kind === 'text');
  if (!hasInterleavedText) {
    return {
      processSteps: steps,
      trailingText: cleanFallback,
      hasInterleavedText: false,
    };
  }

  let lastWorkIndex = -1;
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    if (steps[i].kind === 'thinking' || steps[i].kind === 'tool') {
      lastWorkIndex = i;
      break;
    }
  }

  if (lastWorkIndex < 0) {
    const allText = steps
      .filter((s): s is Extract<RoomTraceStep, { kind: 'text' }> => s.kind === 'text')
      .map((s) => s.text.trim())
      .filter(Boolean)
      .join('\n\n');
    return {
      processSteps: [],
      trailingText: allText || fallbackText,
      hasInterleavedText: true,
    };
  }

  let processSteps = steps.slice(0, lastWorkIndex + 1);
  let trailingText = steps
    .slice(lastWorkIndex + 1)
    .filter((s): s is Extract<RoomTraceStep, { kind: 'text' }> => s.kind === 'text')
    .map((s) => s.text.trim())
    .filter(Boolean)
    .join('\n\n');

  // Self-heal legacy persisted turns where earlier tool calls were appended after the final answer
  // (leaving no trailing text after the last tool, while the sole/final text step holds the reply).
  const trimmedFallback = fallbackText.trim();
  if (options?.settled && !trailingText && trimmedFallback) {
    let lastTextIndex = -1;
    for (let i = processSteps.length - 1; i >= 0; i -= 1) {
      if (processSteps[i].kind === 'text') {
        lastTextIndex = i;
        break;
      }
    }
    if (lastTextIndex >= 0) {
      const afterLastText = processSteps.slice(lastTextIndex + 1);
      const onlyTrailingTools = afterLastText.length > 0 && afterLastText.every((s) => s.kind === 'tool');
      const lastTextStep = processSteps[lastTextIndex];
      const allProcessText = processSteps
        .filter((s): s is Extract<RoomTraceStep, { kind: 'text' }> => s.kind === 'text')
        .map((s) => s.text.trim())
        .join('\n\n');
      if (onlyTrailingTools && lastTextStep.kind === 'text' && (lastTextStep.text.trim() === trimmedFallback || allProcessText === trimmedFallback)) {
        trailingText = lastTextStep.text.trim();
        processSteps = processSteps.filter((_, idx) => idx !== lastTextIndex);
      }
    }
  }

  return {
    processSteps,
    trailingText,
    hasInterleavedText: true,
  };
}

function summarizeRoomWorkstream(
  steps: readonly RoomTraceStep[],
  isStreaming: boolean,
  cwd?: string,
): { icon: StepIconKind | 'summary'; title: string; meta?: string } {
  let thinkingCount = 0;
  let readCount = 0;
  let editCount = 0;
  let commandCount = 0;
  let searchCount = 0;
  let otherCount = 0;
  let failedCount = 0;

  for (const step of steps) {
    if (step.kind === 'text') continue;
    if (step.kind === 'thinking') {
      thinkingCount += 1;
      continue;
    }
    if (step.status === 'failed') failedCount += 1;
    const parsed = parseRoomToolDisplay(step, false, cwd);
    if (parsed.icon === 'read') readCount += 1;
    else if (parsed.icon === 'edit') editCount += 1;
    else if (parsed.icon === 'command') commandCount += 1;
    else if (parsed.icon === 'search') searchCount += 1;
    else otherCount += 1;
  }

  const workTotal = thinkingCount + readCount + editCount + commandCount + searchCount + otherCount;
  const toolTotal = workTotal - thinkingCount;
  if (toolTotal === 0 && thinkingCount > 0) {
    return {
      icon: 'thinking',
      title: isStreaming ? '正在思考' : '思考过程',
      meta: thinkingCount > 1 ? `${thinkingCount} 段` : undefined,
    };
  }

  const parts: string[] = [];
  if (thinkingCount > 0) parts.push('思考');
  if (readCount > 0) parts.push(`读取 ${readCount} 个文件`);
  if (searchCount > 0) parts.push(`搜索 ${searchCount} 次`);
  if (editCount > 0) parts.push(`修改 ${editCount} 处`);
  if (commandCount > 0) parts.push(`执行 ${commandCount} 条命令`);
  if (otherCount > 0) parts.push(`${otherCount} 个工具步骤`);
  if (failedCount > 0) parts.push(`${failedCount} 项异常`);

  const visible = parts.length > 3
    ? [...parts.slice(0, 3), `共 ${workTotal} 步`]
    : parts;

  return {
    icon: 'summary',
    title: isStreaming ? '正在执行' : '执行过程',
    meta: visible.length > 0 ? visible.join(' · ') : `${workTotal} 步`,
  };
}

/**
 * Derive a live bottom status phrase matching Conversation's `resolveLiveActivityLabel`:
 * running tool > active todo > tail step (thinking / text / tool) > waiting.
 */
export function resolveRoomLiveLabel(input: {
  steps?: readonly RoomTraceStep[];
  toolCalls?: readonly RoomToolCallItem[];
  thinking?: string;
  hasText: boolean;
  todo?: TodoDetails | null;
  cwd?: string;
  idleLabel?: string;
}): string {
  const steps = normalizeTraceSteps(
    input.steps,
    input.thinking || '',
    input.toolCalls || [],
    true,
    input.hasText,
  );

  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i];
    if (step.kind === 'tool' && step.status === 'running') {
      const parsed = parseRoomToolDisplay(step, true, input.cwd);
      if (parsed.icon === 'command') {
        const cmd = compactText(parsed.command || parsed.detail, 42);
        return cmd ? `正在执行 ${cmd}` : '正在执行命令';
      }
      if (parsed.filePath) {
        const name = basenameOf(parsed.filePath);
        return `${parsed.prefix} ${name}`.trim();
      }
      if (parsed.detail) {
        return `${parsed.prefix} ${compactText(parsed.detail, 34)}`.trim();
      }
      return parsed.prefix || '正在调用工具';
    }
  }

  if (input.todo && Array.isArray(input.todo.tasks)) {
    const active = input.todo.tasks.find((task) => task.status === 'in_progress' && !task.archivedAt && !task.closedAt);
    if (active) {
      return active.activeForm || active.subject;
    }
  }

  const tail = steps[steps.length - 1];
  if (tail?.kind === 'thinking') {
    const headline = extractThoughtHeadline(tail.text);
    if (headline) return headline;
    return '正在思考下一步';
  }
  if (tail?.kind === 'text') {
    return '正在生成回复';
  }
  if (tail?.kind === 'tool') {
    return '正在思考下一步';
  }

  if (input.hasText) {
    return '正在生成回复';
  }

  return input.idleLabel || '正在等待成员响应';
}

function ThinkingStepRow({
  step,
  isLive,
  expanded,
  onToggle,
}: {
  step: Extract<RoomTraceStep, { kind: 'thinking' }>;
  isLive: boolean;
  expanded: boolean;
  onToggle: () => void;
}) {
  const headline = useMemo(() => extractThoughtHeadline(step.text), [step.text]);

  return (
    <li className={`narrative-step is-thinking${isLive ? ' is-running' : ''}${expanded ? ' is-expanded' : ''}`}>
      <div className="narrative-step-line">
        <button
          type="button"
          className="narrative-step-trigger"
          aria-expanded={expanded}
          onClick={onToggle}
        >
          <span className="narrative-icon is-thinking" aria-hidden="true">
            <StepGlyph kind="thinking" />
          </span>
          <span className="narrative-step-copy">
            <span className="narrative-step-prefix">{isLive ? '正在思考' : '思考过程'}</span>
            {!expanded && headline && (
              <span className="narrative-step-detail">{headline}</span>
            )}
            {isLive && <span className="narrative-running-dot" aria-hidden="true" />}
          </span>
          {expanded && <ChevronDown className="narrative-step-chevron" aria-hidden="true" />}
        </button>
      </div>

      {expanded && (
        <div className="narrative-step-body is-thought-surface">
          <div className="narrative-thought-md">
            <Markdown codeChrome={false} streaming={isLive}>{step.text}</Markdown>
          </div>
        </div>
      )}
    </li>
  );
}

function ToolStepRow({
  step,
  isStreaming,
  cwd,
  expanded,
  onToggle,
}: {
  step: Extract<RoomTraceStep, { kind: 'tool' }>;
  isStreaming: boolean;
  cwd?: string;
  expanded: boolean;
  onToggle: () => void;
}) {
  const isRunning = isStreaming && step.status === 'running';
  const parsed = useMemo(() => parseRoomToolDisplay(step, isRunning, cwd), [step, isRunning, cwd]);
  const useFileIcon = Boolean((parsed.icon === 'read' || parsed.icon === 'edit') && parsed.filePath);
  const splitFile = parsed.fileLabel ? splitFileDisplay(parsed.fileLabel) : null;
  const cleanedOutput = cleanToolOutputText(step.output);
  const diffCounts = useMemo(
    () => (parsed.icon === 'edit' && step.patch ? countPatchLines(step.patch) : null),
    [parsed.icon, step.patch],
  );
  const hasDetails = Boolean(
    cleanedOutput
    || step.patch
    || parsed.command
    || parsed.filePath
    || step.summary
    || (step.arguments && Object.keys(step.arguments).length > 0),
  );

  const activityInput = useMemo(
    () => (expanded ? buildToolActivityDetailsInput(step, parsed, isRunning) : null),
    [expanded, step, parsed, isRunning],
  );

  return (
    <li className={`narrative-step is-${parsed.icon}${isRunning ? ' is-running' : ''}${hasDetails && expanded ? ' is-expanded' : ''}`}>
      <div className="narrative-step-line">
        <button
          type="button"
          className="narrative-step-trigger"
          aria-expanded={hasDetails ? expanded : undefined}
          onClick={() => hasDetails && onToggle()}
        >
          <span className={`narrative-icon is-${parsed.icon}${useFileIcon ? ' has-file-icon' : ''}`} aria-hidden="true">
            {useFileIcon && parsed.filePath ? (
              <>
                <FileKindIcon path={parsed.filePath} className="narrative-file-icon" />
                {parsed.icon === 'edit' && <span className="narrative-edit-dot" />}
              </>
            ) : (
              <StepGlyph kind={parsed.icon} />
            )}
          </span>
          <span className="narrative-step-copy">
            {parsed.prefix && <span className="narrative-step-prefix">{parsed.prefix}</span>}
            {splitFile ? (
              <span className="narrative-file-label" title={parsed.filePath || parsed.fileLabel}>
                {splitFile.dir && <span className="narrative-file-dir">{splitFile.dir}</span>}
                <span className="narrative-file-name">{splitFile.name}</span>
              </span>
            ) : parsed.detail ? (
              <span className={`narrative-step-detail${parsed.icon === 'command' ? ' is-mono' : ''}`} title={parsed.command || parsed.detail}>
                {parsed.detail}
              </span>
            ) : null}
            {diffCounts && (diffCounts.added > 0 || diffCounts.removed > 0) && (
              <span className="narrative-diff-counts" aria-label={`新增 ${diffCounts.added} 行，删除 ${diffCounts.removed} 行`}>
                {diffCounts.added > 0 && <span className="is-add">+{diffCounts.added}</span>}
                {diffCounts.removed > 0 && <span className="is-del">−{diffCounts.removed}</span>}
              </span>
            )}
            {step.status === 'failed' && <span className="narrative-step-detail">· 异常</span>}
            {isRunning && <span className="narrative-running-dot" aria-hidden="true" />}
          </span>
          {hasDetails && expanded && <ChevronDown className="narrative-step-chevron" aria-hidden="true" />}
        </button>
      </div>

      {hasDetails && expanded && activityInput && (
        <div className="narrative-step-body">
          <ActivityDetails entry={activityInput.entry} result={activityInput.result} />
        </div>
      )}
    </li>
  );
}

type WorkstreamTimelineGroup =
  | { kind: 'note'; key: string; text: string }
  | { kind: 'steps'; key: string; steps: Array<{ step: Exclude<RoomTraceStep, { kind: 'text' }>; index: number }> };

/**
 * Unified Conversation-style workstream block for Team group chat & task live transcript.
 * Reuses Conversation's exact `.narrative-stream` / `.narrative-branch` / `.narrative-step` /
 * `.narrative-journal-timeline` and `ActivityDetails` visual system, staying open throughout
 * live execution and preserving chronological thinking, tool, and intermediate narration order.
 */
export function TeamWorkstreamBlock({
  steps: rawSteps,
  thinking,
  toolCalls,
  isStreaming,
  hasText,
  cwd,
  mentionNames,
  controlledOpen,
  onOpenChange,
}: {
  steps?: readonly RoomTraceStep[];
  thinking: string;
  toolCalls: RoomToolCallItem[];
  isStreaming: boolean;
  hasText: boolean;
  elapsedSec?: number;
  cwd?: string;
  mentionNames?: readonly string[];
  controlledOpen?: boolean | null;
  onOpenChange?: (open: boolean) => void;
}) {
  const [groupExpandedOverride, setGroupExpandedOverride] = useState<boolean | null>(null);
  const [expandedSteps, setExpandedSteps] = useState<Record<string, boolean>>({});

  const steps = useMemo(
    () => normalizeTraceSteps(rawSteps, thinking, toolCalls, isStreaming, hasText)
      .filter((step) => !(step.kind === 'tool' && step.name.trim().toLowerCase() === 'todo')),
    [rawSteps, thinking, toolCalls, isStreaming, hasText],
  );

  type StepEntry = { step: Exclude<RoomTraceStep, { kind: 'text' }>; index: number };
  type ClusteredItem =
    | { kind: 'single'; entry: StepEntry }
    | { kind: 'cluster'; key: string; entries: StepEntry[]; label: string };

  const clusterStepEntries = (entries: StepEntry[]): ClusteredItem[] => {
    const isReadOnlyTool = (entry: StepEntry): boolean => {
      if (entry.step.kind !== 'tool') return false;
      if (entry.step.status === 'running' || entry.step.status === 'failed') return false;
      const d = parseRoomToolDisplay(entry.step, false, cwd);
      return d.icon === 'read' || d.icon === 'search' || d.icon === 'web';
    };
    const out: ClusteredItem[] = [];
    let i = 0;
    while (i < entries.length) {
      if (!isReadOnlyTool(entries[i])) {
        out.push({ kind: 'single', entry: entries[i] });
        i += 1;
        continue;
      }
      // Gather consecutive read/search tools (absorbing short transitional thinking between them).
      const run: StepEntry[] = [entries[i]];
      let j = i + 1;
      while (j < entries.length) {
        const cand = entries[j];
        if (isReadOnlyTool(cand)) {
          run.push(cand);
          j += 1;
        } else if (
          cand.step.kind === 'thinking'
          && cand.index !== steps.length - 1
          && j + 1 < entries.length
          && isReadOnlyTool(entries[j + 1])
        ) {
          run.push(cand);
          j += 1;
        } else {
          break;
        }
      }
      const toolCount = run.filter(r => r.step.kind === 'tool').length;
      if (toolCount >= 3) {
        let reads = 0;
        let searches = 0;
        let webs = 0;
        for (const r of run) {
          if (r.step.kind !== 'tool') continue;
          const d = parseRoomToolDisplay(r.step, false, cwd);
          if (d.icon === 'read') reads += 1;
          else if (d.icon === 'search') searches += 1;
          else if (d.icon === 'web') webs += 1;
        }
        const parts: string[] = [];
        if (reads > 0) parts.push(`查阅 ${reads} 个文件`);
        if (searches > 0) parts.push(`检索 ${searches} 次`);
        if (webs > 0) parts.push(`联网 ${webs} 次`);
        out.push({
          kind: 'cluster',
          key: `cluster-${run[0].step.id}-${run.length}`,
          entries: run,
          label: parts.join(' · ') || `查阅 ${toolCount} 项`,
        });
      } else {
        for (const r of run) out.push({ kind: 'single', entry: r });
      }
      i = j;
    }
    return out;
  };

  const timelineGroups = useMemo<WorkstreamTimelineGroup[]>(() => {
    const groups: WorkstreamTimelineGroup[] = [];
    for (let i = 0; i < steps.length; i += 1) {
      const step = steps[i];
      if (step.kind === 'text') {
        groups.push({ kind: 'note', key: step.id, text: step.text });
        continue;
      }
      const prev = groups[groups.length - 1];
      if (prev && prev.kind === 'steps') {
        prev.steps.push({ step, index: i });
      } else {
        groups.push({ kind: 'steps', key: `group-${step.id}`, steps: [{ step, index: i }] });
      }
    }
    return groups;
  }, [steps]);

  if (steps.length === 0) return null;

  const hasNotes = timelineGroups.some((g) => g.kind === 'note');
  const toggleStep = (key: string, initiallyOpen = false) => {
    setExpandedSteps((prev) => ({ ...prev, [key]: !(prev[key] ?? initiallyOpen) }));
  };

  const renderWorkStep = (step: Exclude<RoomTraceStep, { kind: 'text' }>, index: number) => {
    const isTail = index === steps.length - 1;
    if (step.kind === 'thinking') {
      const isLiveThinking = isStreaming && !hasText && isTail;
      const stateKey = (isLiveThinking ? 'live:' : 'past:') + step.id;
      return (
        <ThinkingStepRow
          key={step.id}
          step={step}
          isLive={isLiveThinking}
          expanded={expandedSteps[stateKey] ?? isLiveThinking}
          onToggle={() => toggleStep(stateKey, isLiveThinking)}
        />
      );
    }
    return (
      <ToolStepRow
        key={step.id}
        step={step}
        isStreaming={isStreaming}
        cwd={cwd}
        expanded={Boolean(expandedSteps[step.id])}
        onToggle={() => toggleStep(step.id)}
      />
    );
  };

  // Single work step renders directly without a redundant collapsible wrapper, matching NarrativeWorkstream.
  if (steps.length === 1 && steps[0].kind !== 'text') {
    const step = steps[0];
    if (step.kind === 'thinking') {
      const isLiveThinking = isStreaming && !hasText;
      const stateKey = (isLiveThinking ? 'live:' : 'past:') + step.id;
      const expanded = controlledOpen !== undefined && controlledOpen !== null
        ? controlledOpen
        : (expandedSteps[stateKey] ?? isLiveThinking);
      return (
        <section className={`narrative-stream${isStreaming ? ' is-live' : ''}`} aria-label="执行进展">
          <div className="narrative-group is-flat">
            <ul className="narrative-flat-list">
              <ThinkingStepRow
                key={step.id}
                step={step}
                isLive={isLiveThinking}
                expanded={expanded}
                onToggle={() => {
                  if (onOpenChange) onOpenChange(!expanded);
                  else toggleStep(stateKey, isLiveThinking);
                }}
              />
            </ul>
          </div>
        </section>
      );
    }
    const expanded = controlledOpen !== undefined && controlledOpen !== null
      ? controlledOpen
      : Boolean(expandedSteps[step.id]);
    return (
      <section className={`narrative-stream${isStreaming ? ' is-live' : ''}`} aria-label="执行进展">
        <div className="narrative-group is-flat">
          <ul className="narrative-flat-list">
            <ToolStepRow
              key={step.id}
              step={step}
              isStreaming={isStreaming}
              cwd={cwd}
              expanded={expanded}
              onToggle={() => {
                if (onOpenChange) onOpenChange(!expanded);
                else toggleStep(step.id);
              }}
            />
          </ul>
        </div>
      </section>
    );
  }

  // Keep the workstream open throughout live streaming (identical to Conversation's
  // NarrativeProcessJournal); collapse automatically only once the turn settles with a final answer.
  const defaultOpen = isStreaming || !hasText;
  const effectiveOverride = controlledOpen !== undefined ? controlledOpen : groupExpandedOverride;
  const groupOpen = effectiveOverride !== null ? effectiveOverride : defaultOpen;
  const toggleGroupOpen = () => {
    const next = !groupOpen;
    if (onOpenChange) onOpenChange(next);
    else setGroupExpandedOverride(next);
  };
  const summary = summarizeRoomWorkstream(steps, isStreaming, cwd);
  const isRunning = isStreaming;

  return (
    <section className={`narrative-stream${hasNotes ? ' is-journal-stream' : ''}${isStreaming ? ' is-live' : ''}`} aria-label="执行进展">
      <div className={`narrative-group${groupOpen ? ' is-open' : ''}${isRunning ? ' is-running' : ''}`}>
        <div className="narrative-stream-summary">
          <button
            type="button"
            className="narrative-group-trigger"
            aria-expanded={groupOpen}
            onClick={toggleGroupOpen}
          >
            <span className={`narrative-icon is-${summary.icon}`} aria-hidden="true">
              <StepGlyph kind={summary.icon} />
            </span>
            <span className="narrative-group-title">{summary.title}</span>
            {summary.meta && <span className="narrative-stream-count">{summary.meta}</span>}
            {isRunning && <span className="narrative-running-dot" aria-hidden="true" />}
            <ChevronDown className="narrative-chevron" aria-hidden="true" />
          </button>
        </div>

        <div className={`narrative-branch${hasNotes ? ' is-journal' : ''}`} hidden={!groupOpen}>
          {groupOpen && (
            <>
              <div className="narrative-journal-timeline">
                {timelineGroups.map((group) => (
                  group.kind === 'note' ? (
                    <div className="narrative-journal-note" key={group.key}>
                      <Markdown mentionNames={mentionNames}>{group.text}</Markdown>
                    </div>
                  ) : (
                    <ol className="narrative-step-list" key={group.key}>
                      {clusterStepEntries(group.steps).map((item) => {
                        if (item.kind === 'single') {
                          return renderWorkStep(item.entry.step, item.entry.index);
                        }
                        const clusterOpen = Boolean(expandedSteps[item.key]);
                        return (
                          <li key={item.key} className={`narrative-step narrative-tool-step${clusterOpen ? ' is-open' : ''}`}>
                            <button
                              type="button"
                              className="narrative-step-trigger"
                              aria-expanded={clusterOpen}
                              onClick={() => toggleStep(item.key)}
                            >
                              <span className="narrative-icon is-search" aria-hidden="true">
                                <StepGlyph kind="search" />
                              </span>
                              <span className="narrative-step-prefix">{item.label}</span>
                              <ChevronDown className="narrative-chevron" aria-hidden="true" />
                            </button>
                            {clusterOpen && (
                              <ol className="narrative-step-list narrative-cluster-list">
                                {item.entries.map(({ step, index }) => renderWorkStep(step, index))}
                              </ol>
                            )}
                          </li>
                        );
                      })}
                    </ol>
                  )
                ))}
              </div>

              {!isStreaming && hasText && steps.length >= 6 && (
                <button
                  type="button"
                  className="narrative-collapse-foot"
                  onClick={() => (onOpenChange ? onOpenChange(false) : setGroupExpandedOverride(false))}
                >
                  <ChevronUp aria-hidden="true" />
                  <span>收起过程</span>
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}

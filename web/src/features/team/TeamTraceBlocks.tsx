import { useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { FileKindIcon } from '../../shared/files/FileKindIcon';
import { Markdown } from '../../shared/markdown/Markdown';
import { LiveIndicatorGlyph } from '../../shared/ui/LiveIndicatorGlyph';
import type { TeamTaskTranscript } from '../../types/team';
import type { StepIconKind } from '../conversation/transcript/narrative-stream-model';
import { StepGlyph } from '../conversation/transcript/StepGlyph';
import '../conversation/styles/narrative-workstream.css';

export interface RoomToolCallItem {
  id: string;
  name: string;
  summary?: string;
  output?: string;
  status?: 'running' | 'completed' | 'failed';
}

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

function classifyToolIcon(name: string): StepIconKind {
  const lower = String(name || '').toLowerCase();
  if (lower === 'command_execution' || lower === 'run_command' || lower === 'bash' || lower === 'shell') {
    return 'command';
  }
  if (lower === 'view_file' || lower === 'read_file' || lower === 'read') {
    return 'read';
  }
  if (lower === 'write_file' || lower === 'edit_file' || lower === 'replace_file_content' || lower === 'edit' || lower === 'write') {
    return 'edit';
  }
  if (lower === 'grep_search' || lower === 'find_by_name' || lower === 'grep' || lower === 'find' || lower === 'glob' || lower === 'ls') {
    return 'search';
  }
  if (lower.includes('web') || lower.includes('browser') || lower.includes('fetch')) {
    return 'web';
  }
  if (lower.includes('subagent') || lower.includes('team_')) {
    return 'agent';
  }
  return 'other';
}

function formatToolPrefix(name: string, icon: StepIconKind): string {
  switch (icon) {
    case 'command':
      return '运行命令';
    case 'read':
      return '读取';
    case 'edit':
      return '编辑';
    case 'search':
      return '检索';
    case 'web':
      return '访问';
    default:
      return name === 'mcp_tool_call' ? 'MCP 工具' : name;
  }
}

function splitFileDisplay(label: string): { dir: string; name: string } {
  const slash = label.lastIndexOf('/');
  if (slash < 0) return { dir: '', name: label };
  return { dir: label.slice(0, slash + 1), name: label.slice(slash + 1) };
}

function looksLikeFilePath(value: string): boolean {
  if (!value || /\s/.test(value)) return false;
  return value.includes('/') || /\.[a-z0-9]{1,8}$/i.test(value);
}

function summarizeArgs(args: unknown): string {
  if (!args || typeof args !== 'object') return '';
  const record = args as Record<string, unknown>;
  for (const key of ['filePath', 'file_path', 'path', 'command', 'cmd', 'pattern', 'query', 'url', 'message']) {
    const val = record[key];
    if (typeof val === 'string' && val.trim()) {
      return val.trim().replace(/\s+/g, ' ').slice(0, 140);
    }
  }
  return '';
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
}

/**
 * Group raw Pi Durable / external CLI transcript messages (`user`, `assistant`, `toolResult`)
 * into clean turns where `toolResult` outputs attach to their matching `toolCall`.
 */
export function groupStructuredTranscript(messages: TeamTaskTranscript['messages']): StructuredTranscriptTurn[] {
  const turns: StructuredTranscriptTurn[] = [];
  let currentAssistant: StructuredTranscriptTurn | null = null;
  const toolIndex = new Map<string, RoomToolCallItem>();

  const ensureAssistant = () => {
    if (!currentAssistant) {
      currentAssistant = { role: 'assistant', text: '', thinking: '', toolCalls: [] };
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
        turns.push({ role: 'user', text, thinking: '', toolCalls: [] });
      }
      continue;
    }

    if (raw.role === 'toolResult') {
      const rec = raw as TeamTaskTranscript['messages'][number] & { toolCallId?: string; isError?: boolean; toolName?: string };
      const output = cleanToolOutputText(extractTextFromContent(raw.content)).slice(-1000);
      const existing = rec.toolCallId ? toolIndex.get(String(rec.toolCallId)) : undefined;
      if (existing) {
        if (output) existing.output = output;
        existing.status = rec.isError ? 'failed' : 'completed';
      } else if (output) {
        const target = ensureAssistant();
        const item: RoomToolCallItem = {
          id: String(rec.toolCallId || `tool-res-${target.toolCalls.length + 1}`),
          name: String(rec.toolName || 'tool'),
          output,
          status: rec.isError ? 'failed' : 'completed',
        };
        target.toolCalls.push(item);
      }
      continue;
    }

    if (raw.role === 'assistant') {
      const target = ensureAssistant();
      const rawContent: unknown = raw.content;
      if (typeof rawContent === 'string') {
        const clean = rawContent.trim();
        if (clean) target.text = target.text ? `${target.text}\n\n${clean}` : clean;
      } else if (Array.isArray(rawContent)) {
        for (const block of rawContent) {
          if (!block || typeof block !== 'object') continue;
          const b = block as Record<string, unknown>;
          if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
            const clean = b.text.trim();
            target.text = target.text ? `${target.text}\n\n${clean}` : clean;
          } else if (b.type === 'thinking' && !b.redacted && typeof b.thinking === 'string' && b.thinking.trim()) {
            const clean = b.thinking.trim();
            target.thinking = target.thinking ? `${target.thinking}\n\n${clean}` : clean;
          } else if (b.type === 'toolCall' && typeof b.name === 'string') {
            const id = String(b.id || `${b.name}-${target.toolCalls.length + 1}`);
            const output = typeof b.output === 'string' ? cleanToolOutputText(b.output).slice(-1000) : '';
            const status = b.status === 'running' || b.status === 'failed' ? b.status : 'completed';
            const existing = toolIndex.get(id);
            if (existing) {
              existing.name = b.name;
              const sum = summarizeArgs(b.arguments);
              if (sum) existing.summary = sum;
              if (output) existing.output = output;
              existing.status = status;
            } else {
              const item: RoomToolCallItem = {
                id,
                name: b.name,
                summary: summarizeArgs(b.arguments),
                ...(output ? { output } : {}),
                status,
              };
              toolIndex.set(id, item);
              target.toolCalls.push(item);
            }
          }
        }
      }
    }
  }

  return turns.filter((t) => Boolean(t.text || t.thinking || t.toolCalls.length));
}

function buildWorkstreamSummary(thinking: string, toolCalls: RoomToolCallItem[], isStreaming: boolean, elapsedSec: number): string {
  const stepCount = toolCalls.length;
  const failedCount = toolCalls.filter((tc) => tc.status === 'failed').length;
  if (isStreaming) {
    if (stepCount > 0) {
      const latest = toolCalls[toolCalls.length - 1];
      const icon = classifyToolIcon(latest.name);
      const action = formatToolPrefix(latest.name, icon);
      return `正在${action} · ${stepCount} 步${elapsedSec > 0 ? ` · ${elapsedSec}s` : ''}`;
    }
    return `正在思考${elapsedSec > 0 ? ` · ${elapsedSec}s` : '…'}`;
  }
  const parts: string[] = [];
  if (thinking) parts.push('已思考');
  if (stepCount > 0) parts.push(`执行了 ${stepCount} 个步骤`);
  if (failedCount > 0) parts.push(`${failedCount} 项异常`);
  return parts.join(' · ') || '执行过程';
}

/**
 * Unified Conversation-style workstream block for Team group chat & task live transcript.
 * Reuses Conversation's exact `.narrative-stream` / `.narrative-branch` / `.narrative-step` visual system.
 */
export function TeamWorkstreamBlock({
  thinking,
  toolCalls,
  isStreaming,
  hasText,
  elapsedSec = 0,
}: {
  thinking: string;
  toolCalls: RoomToolCallItem[];
  isStreaming: boolean;
  hasText: boolean;
  elapsedSec?: number;
}) {
  const [groupExpandedOverride, setGroupExpandedOverride] = useState<boolean | null>(null);
  const [expandedSteps, setExpandedSteps] = useState<Record<string, boolean>>({});
  const liveThoughtRef = useRef<HTMLParagraphElement | null>(null);

  const hasThinking = Boolean(thinking.trim());
  const hasTools = toolCalls.length > 0;
  const defaultOpen = isStreaming && !hasText;
  const groupOpen = groupExpandedOverride !== null ? groupExpandedOverride : defaultOpen;
  const showLiveThought = Boolean(hasThinking && isStreaming && !hasText && !expandedSteps['__thinking__']);

  useLayoutEffect(() => {
    const el = liveThoughtRef.current;
    if (!el || !showLiveThought) return;
    el.scrollTop = el.scrollHeight;
  }, [showLiveThought, thinking]);

  if (!hasThinking && !hasTools) return null;

  const summaryTitle = buildWorkstreamSummary(thinking, toolCalls, isStreaming, elapsedSec);
  const toggleStep = (key: string) => {
    setExpandedSteps((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  return (
    <div className="narrative-stream">
      <div className={`narrative-group${isStreaming ? ' is-running' : ''}`}>
        <div className="narrative-stream-summary">
          <button
            type="button"
            className="narrative-group-trigger"
            aria-expanded={groupOpen}
            onClick={() => setGroupExpandedOverride(!groupOpen)}
          >
            <span className="narrative-icon is-summary" aria-hidden="true">
              {isStreaming ? <LiveIndicatorGlyph /> : <StepGlyph kind="summary" />}
            </span>
            <span className="narrative-group-title">{summaryTitle}</span>
            <ChevronDown className="narrative-chevron" aria-hidden="true" />
          </button>
        </div>

        <div className="narrative-branch" hidden={!groupOpen}>
          <ol className="narrative-step-list">
            {hasThinking && (
              <li className={`narrative-step is-thinking${isStreaming && !hasTools && !hasText ? ' is-running' : ''}${expandedSteps['__thinking__'] ? ' is-expanded' : ''}`}>
                <div className="narrative-step-line">
                  <button
                    type="button"
                    className="narrative-step-trigger"
                    aria-expanded={Boolean(expandedSteps['__thinking__'])}
                    onClick={() => toggleStep('__thinking__')}
                  >
                    <span className="narrative-icon is-thinking" aria-hidden="true">
                      <StepGlyph kind="thinking" />
                    </span>
                    <span className="narrative-step-copy">
                      <span className="narrative-step-prefix">思考过程</span>
                      {!expandedSteps['__thinking__'] && !showLiveThought && (
                        <span className="narrative-step-detail">{thinking.slice(0, 80)}</span>
                      )}
                      {isStreaming && !hasTools && !hasText && (
                        <span className="narrative-running-dot" aria-hidden="true" />
                      )}
                    </span>
                    {expandedSteps['__thinking__'] && <ChevronDown className="narrative-step-chevron" aria-hidden="true" />}
                  </button>
                </div>

                {showLiveThought && (
                  <p ref={liveThoughtRef} className="narrative-step-thought">
                    {thinking.slice(-360)}
                  </p>
                )}

                {expandedSteps['__thinking__'] && (
                  <div className="narrative-step-body is-thought-surface">
                    <div className="narrative-thought-md">
                      <Markdown codeChrome={false} streaming={isStreaming}>{thinking}</Markdown>
                    </div>
                  </div>
                )}
              </li>
            )}

            {toolCalls.map((tc) => {
              const icon = classifyToolIcon(tc.name);
              const cmd = cleanToolCommandSummary(tc.summary);
              const prefix = formatToolPrefix(tc.name, icon);
              const useFileIcon = (icon === 'read' || icon === 'edit') && looksLikeFilePath(cmd);
              const splitFile = useFileIcon ? splitFileDisplay(cmd) : null;
              const isRunning = isStreaming && tc.status === 'running';
              const cleanedOutput = cleanToolOutputText(tc.output);
              const isExpanded = Boolean(expandedSteps[tc.id]);
              const canExpand = Boolean(cleanedOutput || cmd);

              return (
                <li
                  key={tc.id}
                  className={`narrative-step is-${icon}${isRunning ? ' is-running' : ''}${canExpand && isExpanded ? ' is-expanded' : ''}`}
                >
                  <div className="narrative-step-line">
                    <button
                      type="button"
                      className="narrative-step-trigger"
                      aria-expanded={canExpand ? isExpanded : undefined}
                      onClick={() => canExpand && toggleStep(tc.id)}
                    >
                      <span className={`narrative-icon is-${icon}${useFileIcon ? ' has-file-icon' : ''}`} aria-hidden="true">
                        {useFileIcon ? (
                          <>
                            <FileKindIcon path={cmd} className="narrative-file-icon" />
                            {icon === 'edit' && <span className="narrative-edit-dot" />}
                          </>
                        ) : (
                          <StepGlyph kind={icon} />
                        )}
                      </span>
                      <span className="narrative-step-copy">
                        <span className="narrative-step-prefix">{prefix}</span>
                        {splitFile ? (
                          <span className="narrative-file-label" title={cmd}>
                            {splitFile.dir && <span className="narrative-file-dir">{splitFile.dir}</span>}
                            <span className="narrative-file-name">{splitFile.name}</span>
                          </span>
                        ) : cmd ? (
                          <span className={`narrative-step-detail${icon === 'command' ? ' is-mono' : ''}`} title={cmd}>
                            {cmd}
                          </span>
                        ) : null}
                        {tc.status === 'failed' && <span className="narrative-step-detail">· 异常</span>}
                        {isRunning && <span className="narrative-running-dot" aria-hidden="true" />}
                      </span>
                      {canExpand && isExpanded && <ChevronDown className="narrative-step-chevron" aria-hidden="true" />}
                    </button>
                  </div>

                  {canExpand && isExpanded && (
                    <div className="narrative-step-body">
                      {cleanedOutput ? (
                        <pre className="tr-tool-output">{cleanedOutput}</pre>
                      ) : cmd ? (
                        <pre className="tr-tool-output">{cmd}</pre>
                      ) : null}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>

          {!isStreaming && toolCalls.length >= 4 && (
            <button
              type="button"
              className="narrative-collapse-foot"
              onClick={() => setGroupExpandedOverride(false)}
            >
              <ChevronUp aria-hidden="true" />
              <span>收起过程</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, CircleAlert } from 'lucide-react';
import { Markdown } from '../markdown/Markdown';
import { LiveIndicatorGlyph } from './LiveIndicatorGlyph';
import '../styles/tui-transcript.css';

export interface TuiToolStep {
  id: string;
  name: string;
  summary?: string;
  output?: string;
  status?: 'running' | 'completed' | 'failed';
}

export interface TuiTranscriptEntry {
  id: string;
  role: 'user' | 'assistant' | 'event';
  agentLabel?: string;
  modelLabel?: string;
  content: string;
  thinking?: string;
  toolCalls?: TuiToolStep[];
  error?: string;
  streaming?: boolean;
  durationLabel?: string;
  tokens?: number;
  eventLabel?: string;
  eventSeqNo?: number;
  eventDeleted?: boolean;
  eventTaskId?: string;
  onOpenTask?: (taskId: string) => void;
}

const URL_SPLIT_RE = /(https?:\/\/[^\s<>"')\]。，；！？]+)/g;
const URL_EXACT_RE = /^https?:\/\/[^\s<>"')\]。，；！？]+$/;

function cleanHarnessText(raw?: string): string {
  return String(raw || '').replace(/<\/?harness>/gi, '').trim();
}

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1)}K tok`;
  return `${tokens} tok`;
}

function renderLinkedErrorText(text: string): ReactNode {
  const parts = text.split(URL_SPLIT_RE);
  if (parts.length === 1) return text;
  return parts.map((part, idx) => {
    if (!URL_EXACT_RE.test(part)) return part;
    return (
      <a
        key={idx}
        href={part}
        className="tui-error-link"
        onClick={(e) => {
          e.preventDefault();
          void window.piApi?.openExternal?.(part);
        }}
      >
        {part}
      </a>
    );
  });
}

function TuiThoughtRow({
  thinking,
  streaming,
  durationLabel,
}: {
  thinking: string;
  streaming?: boolean;
  durationLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const label = streaming
    ? 'Thinking…'
    : durationLabel
      ? `Thought (${durationLabel})`
      : `Thought (${thinking.length} chars)`;
  return (
    <div className="tui-thought">
      <button
        type="button"
        className="tui-thought-trigger"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
        <span>{label}</span>
      </button>
      {open && <pre className="tui-thought-body">{thinking}</pre>}
    </div>
  );
}

function TuiToolRow({ tool, streaming }: { tool: TuiToolStep; streaming?: boolean }) {
  const [open, setOpen] = useState(false);
  const cleanedOut = cleanHarnessText(tool.output);
  const isRunning = Boolean(streaming && tool.status === 'running');
  const statusClass = isRunning ? 'is-running' : tool.status === 'failed' ? 'is-failed' : 'is-done';
  return (
    <div className={`tui-tool-item ${statusClass}`}>
      <button
        type="button"
        className={`tui-tool-trigger${cleanedOut ? ' is-expandable' : ''}`}
        disabled={!cleanedOut}
        aria-expanded={cleanedOut ? open : undefined}
        onClick={() => cleanedOut && setOpen((v) => !v)}
      >
        <span className="tui-tool-glyph" aria-hidden="true">
          {isRunning ? (
            <LiveIndicatorGlyph />
          ) : tool.status === 'failed' ? (
            '×'
          ) : !cleanedOut ? (
            '·'
          ) : open ? (
            <ChevronDown size={11} />
          ) : (
            <ChevronRight size={11} />
          )}
        </span>
        <span className="tui-tool-name">{tool.name}</span>
        {tool.summary && <span className="tui-tool-summary" title={tool.summary}>{tool.summary}</span>}
      </button>
      {open && cleanedOut && <pre className="tui-tool-out">{cleanedOut}</pre>}
    </div>
  );
}

/**
 * Reusable Pi-CLI-faithful Terminal UI renderer & dual-rule prompt bar.
 * Strips web pills/cards/file-icon badges in favor of pure monospace TUI rhythm
 * matching Pi Studio's built-in terminal appearance.
 */
export function TuiTranscriptView({
  entries,
  agentName,
  engineLabel,
  modelLabel,
  banner,
  statusLeft,
  statusRight,
  emptyHint,
  inputValue,
  inputPlaceholder,
  inputDisabled,
  onInputChange,
  onSubmit,
}: {
  entries: TuiTranscriptEntry[];
  agentName: string;
  engineLabel?: string;
  modelLabel?: string;
  banner?: ReactNode;
  statusLeft?: string;
  statusRight?: string;
  emptyHint?: string;
  inputValue?: string;
  inputPlaceholder?: string;
  inputDisabled?: boolean;
  onInputChange?: (next: string) => void;
  onSubmit?: (event: FormEvent) => void;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);
  const anyStreaming = entries.some((entry) => entry.streaming);

  const telemetry = useMemo(() => {
    let turns = 0;
    let totalTokens = 0;
    let lastDuration = '';
    for (const entry of entries) {
      if (entry.role === 'assistant') {
        turns += 1;
        if (entry.tokens && entry.tokens > 0) totalTokens += entry.tokens;
        if (entry.durationLabel) lastDuration = entry.durationLabel;
      }
    }
    return { turns, totalTokens, lastDuration };
  }, [entries]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onScroll = () => {
      stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 80;
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickToBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [entries]);

  const footerLeftParts = [
    statusLeft || (telemetry.turns > 0 ? `${telemetry.turns} 轮` : ''),
    telemetry.lastDuration,
    telemetry.totalTokens > 0 ? formatCompactTokens(telemetry.totalTokens) : '',
  ].filter(Boolean);
  const footerRightLabel = statusRight || modelLabel || engineLabel || agentName;

  return (
    <div className="tui-shell">
      {banner && <div className="tui-banner">{banner}</div>}

      <div className="tui-scroll" ref={scrollRef}>
        {entries.length === 0 ? (
          <div className="tui-empty">
            <span>{emptyHint || `等待 ${agentName} 输出…`}</span>
          </div>
        ) : (
          entries.map((entry) => {
            if (entry.role === 'user') {
              return (
                <div key={entry.id} className="tui-user-block">
                  {entry.content}
                </div>
              );
            }
            if (entry.role === 'event') {
              const clickable = Boolean(!entry.eventDeleted && entry.eventTaskId && entry.onOpenTask);
              const tagParts = [
                entry.eventLabel || '任务动态',
                typeof entry.eventSeqNo === 'number' ? `#${entry.eventSeqNo}` : '',
                entry.eventDeleted ? '已删除' : '',
              ].filter(Boolean);
              return (
                <div key={entry.id} className={`tui-event-row${entry.eventDeleted ? ' is-deleted' : ''}`}>
                  <div className="tui-event-head">
                    <span className="tui-event-tag">[{tagParts.join(' · ')}]</span>
                    {clickable && (
                      <button
                        type="button"
                        className="tui-event-open"
                        onClick={() => entry.onOpenTask!(entry.eventTaskId!)}
                      >
                        查看详情 ›
                      </button>
                    )}
                  </div>
                  {entry.content && <div className="tui-event-title">{entry.content}</div>}
                </div>
              );
            }
            const hasRealContent = Boolean(
              entry.content && entry.content.trim() !== '正在思考…' && entry.content !== entry.error,
            );
            const tools = entry.toolCalls || [];
            const metaParts = [
              entry.modelLabel || modelLabel || engineLabel,
              entry.durationLabel,
              entry.tokens && entry.tokens > 0 ? formatCompactTokens(entry.tokens) : '',
            ].filter(Boolean);

            return (
              <div key={entry.id} className="tui-assistant-turn">
                {entry.thinking && (
                  <TuiThoughtRow
                    thinking={entry.thinking}
                    streaming={entry.streaming}
                    durationLabel={entry.durationLabel}
                  />
                )}
                {tools.length > 0 && (
                  <div className="tui-tools">
                    {tools.map((tool) => (
                      <TuiToolRow key={tool.id} tool={tool} streaming={entry.streaming} />
                    ))}
                  </div>
                )}
                {hasRealContent && (
                  <div className="tui-markdown">
                    <Markdown codeChrome={false} streaming={entry.streaming}>{entry.content}</Markdown>
                  </div>
                )}
                {entry.streaming && !hasRealContent && !entry.thinking && tools.length === 0 && (
                  <div className="tui-waiting">
                    <LiveIndicatorGlyph />
                    <span>等待 {entry.agentLabel || agentName} 响应…</span>
                  </div>
                )}
                {entry.error && (
                  <div className="tui-error-block" role="alert">
                    <CircleAlert size={13} className="tui-error-icon" aria-hidden="true" />
                    <div className="tui-error-text">{renderLinkedErrorText(entry.error)}</div>
                  </div>
                )}
                {metaParts.length > 0 && (
                  <div className="tui-turn-meta">
                    <span>{metaParts.join(' · ')}</span>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {onSubmit && onInputChange && (
        <div className="tui-footer-wrap">
          <form className="tui-input-dock" onSubmit={onSubmit}>
            <input
              type="text"
              className="tui-prompt-input"
              value={inputValue || ''}
              onChange={(e) => onInputChange(e.target.value)}
              aria-label={inputPlaceholder || `向 ${agentName} 发送指令`}
              placeholder={inputPlaceholder || `向 ${agentName} 发送指令…`}
              disabled={inputDisabled}
            />
            {String(inputValue || '').trim() && (
              <button
                type="submit"
                className="tui-prompt-send"
                disabled={inputDisabled}
              >
                Enter ↵
              </button>
            )}
          </form>
          <div className="tui-status-bar">
            <div className="tui-status-left">
              {anyStreaming && <LiveIndicatorGlyph />}
              <span>{footerLeftParts.length > 0 ? footerLeftParts.join(' · ') : '就绪'}</span>
            </div>
            <div className="tui-status-right">
              <span>{footerRightLabel}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

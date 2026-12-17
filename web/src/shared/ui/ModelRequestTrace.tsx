import { useEffect, useMemo, useState } from 'react';
import { Check, ChevronDown, Copy, Image as ImageIcon, Search, Send, Wrench, X } from 'lucide-react';
import { LoadingState } from './LoadingState';
import { JsonViewer, tryParseJsonStructured } from './JsonViewer';
import type { RequestTrace, RequestTraceContentBlock, RequestTraceMessage } from '../../types/chat-types';
import type { StepDisplay } from '../lib/preferences';
import { InfoHint } from './InfoHint';
import {
  estimateMessageChars,
  extractSystemPromptSections,
  isToolOnlyContextMessage,
  messageToolCallNames,
  type SystemPromptSection,
} from './request-trace-sections';
import '../styles/request-trace.css';

function requestRoleLabel(role: string): string {
  if (role === 'system') return '系统提示词';
  if (role === 'user') return '用户消息';
  if (role === 'assistant') return '助手消息';
  if (role === 'toolResult' || role === 'tool') return '工具结果';
  if (role === 'trace') return '快照提示';
  return role || '消息';
}

function requestMessagePreview(message: RequestTraceMessage): string {
  let text = '';
  for (const block of message.content) {
    if (text.length >= 150) break;
    const part = (() => {
      if (block.type === 'text') return block.text;
      if (block.type === 'thinking') return block.thinking;
      if (block.type === 'toolCall') return block.name;
      if (block.type === 'image') return `[图片 ${block.mimeType}]`;
      return '';
    })();
    text += ' ' + (part || '').slice(0, 150);
  }
  return text.replace(/\s+/g, ' ').trim().slice(0, 150);
}

function requestBlockValue(block: RequestTraceContentBlock): string {
  if (block.type === 'text') return block.text;
  if (block.type === 'thinking') return block.thinking;
  if (block.type === 'toolCall') return JSON.stringify(block.arguments, null, 2);
  if ('value' in block) return JSON.stringify(block.value, null, 2);
  return '';
}

function CopyCodeButton({ text, label = '复制内容' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="request-copy-btn"
      aria-label={label}
      title={copied ? '已复制' : label}
      onClick={(event) => {
        event.stopPropagation();
        void navigator.clipboard?.writeText(text).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1600);
        }).catch(() => {});
      }}
    >
      {copied ? <><Check aria-hidden="true" /><span>已复制</span></> : <><Copy aria-hidden="true" /><span>复制</span></>}
    </button>
  );
}

function SystemSectionView({ section, defaultOpen = false }: { section: SystemPromptSection; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <details className="request-message is-system" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <span className="request-message-heading">
          <span className="request-meta-pill">{section.category}</span>
          <span className="request-message-role">{section.title}</span>
          <span className="request-msg-size">{formatRequestSize(section.chars)} 字</span>
          {section.truncated && <span className="request-message-truncated">已截断</span>}
        </span>
        {!open && section.preview && <span className="request-message-preview">{section.preview}</span>}
        <ChevronDown className="request-message-chevron" aria-hidden="true" />
      </summary>
      {open && (
        <div className="request-message-body">
          <div className="request-block-wrap">
            <div className="request-block-bar">
              <span>{section.title} · {formatRequestSize(section.chars)} 字符</span>
              <CopyCodeButton text={section.text} label={`复制 ${section.title}`} />
            </div>
            <pre className="request-block is-text">{section.text}</pre>
          </div>
        </div>
      )}
    </details>
  );
}

export function RequestTraceMessageView({
  message,
  sequenceNo,
  defaultOpen = false,
}: {
  message: RequestTraceMessage;
  sequenceNo?: number;
  defaultOpen?: boolean;
}) {
  const preview = requestMessagePreview(message);
  const [open, setOpen] = useState(defaultOpen);
  const toolCalls = useMemo(() => messageToolCallNames(message), [message]);
  const hasThinking = message.content.some((b) => b.type === 'thinking' && b.thinking.trim().length > 0);
  const chars = useMemo(() => estimateMessageChars(message), [message]);
  const isToolResult = message.role === 'toolResult' || message.role === 'tool';
  const toolSummary = toolCalls.length > 0
    ? (toolCalls.length <= 2 ? toolCalls.join(', ') : `${toolCalls.slice(0, 2).join(', ')} +${toolCalls.length - 2}`)
    : '';
  const displaySeq = sequenceNo ?? (Number.isFinite(message.index) ? message.index + 1 : undefined);

  return <details className={`request-message is-${message.role}`} open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>
      <span className="request-message-heading">
        {displaySeq !== undefined && <span className="request-msg-seq">#{displaySeq}</span>}
        <span className="request-message-role">{requestRoleLabel(message.role)}</span>
        {isToolResult && message.toolName && <span className="request-meta-pill is-mono">{message.toolName}</span>}
        {!isToolResult && toolSummary && <span className="request-meta-pill is-mono">调用 {toolSummary}</span>}
        {hasThinking && <span className="request-meta-pill">含思考</span>}
        {message.isError && <span className="request-meta-pill is-error">失败</span>}
        {chars > 0 && <span className="request-msg-size">{formatRequestSize(chars)} 字</span>}
        {message.truncated && <span className="request-message-truncated">已截断</span>}
      </span>
      {!open && preview && <span className="request-message-preview">{preview}</span>}
      <ChevronDown className="request-message-chevron" aria-hidden="true" />
    </summary>
    {open && <div className="request-message-body">
      {message.content.map((block, index) => {
        if (block.type === 'image') {
          return <div className="request-image-placeholder" key={index}>
            <ImageIcon />
            <span>{block.mimeType}</span>
            <span>{formatRequestSize(block.bytes)} B</span>
            <small>图片数据未复制到请求轨迹</small>
          </div>;
        }
        if (block.type === 'toolCall') {
          const code = requestBlockValue(block);
          return <div className="request-tool-call" key={index}>
            <div className="request-tool-call-head">
              <Wrench /><span>{block.name}</span>
              <CopyCodeButton text={code} label={`复制 ${block.name} 参数`} />
            </div>
            <JsonViewer value={block.arguments} embedded maxHeight={340} />
          </div>;
        }
        const value = requestBlockValue(block);
        const structuredJson = 'value' in block
          ? block.value
          : tryParseJsonStructured(value);
        const blockLabel = block.type === 'thinking'
          ? '思考内容'
          : structuredJson !== null
            ? 'JSON 内容'
            : isToolResult
              ? (message.toolName ? `工具输出 · ${message.toolName}` : '工具输出')
              : '正文内容';
        return value ? (
          <div className="request-block-wrap" key={index}>
            <div className="request-block-bar">
              <span>{blockLabel}</span>
              <CopyCodeButton text={value} label="复制段落内容" />
            </div>
            {structuredJson !== null ? (
              <JsonViewer value={structuredJson} embedded maxHeight={380} />
            ) : (
              <pre className={`request-block is-${block.type}`}>{value}</pre>
            )}
          </div>
        ) : null;
      })}
    </div>}
  </details>;
}

function formatRequestSize(chars: number): string {
  if (chars >= 1_000_000) return `${(chars / 1_000_000).toFixed(1)}M`;
  if (chars >= 1_000) return `${(chars / 1_000).toFixed(1)}K`;
  return String(chars);
}

const PAGE_SIZE = 16;
type InspectorTab = 'system' | 'context' | 'tools';
type ContextFilter = 'all' | 'dialogue' | 'tools';

export function RequestInspector({ trace, fillHeight = false }: { trace: RequestTrace; fillHeight?: boolean }) {
  const messages = trace.messages ?? [];
  const toolsAll = trace.tools ?? [];
  const [tab, setTab] = useState<InspectorTab>('context');
  const [contextFilter, setContextFilter] = useState<ContextFilter>('all');
  const [query, setQuery] = useState('');
  // null means the newest page. Older context remains accessible in chronological order.
  const [page, setPage] = useState<number | null>(null);
  const systemSections = useMemo(() => extractSystemPromptSections(messages), [messages]);
  const contextEntries = useMemo(
    () => messages
      .filter((message) => message.role !== 'system')
      .map((message, idx) => ({ message, seq: idx + 1, toolOnly: isToolOnlyContextMessage(message) })),
    [messages],
  );
  const dialogueCount = useMemo(() => contextEntries.filter((e) => !e.toolOnly).length, [contextEntries]);
  const toolCtxCount = contextEntries.length - dialogueCount;

  const filteredSystem = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    if (!needle) return systemSections;
    return systemSections.filter((sec) => (
      sec.title.toLocaleLowerCase().includes(needle)
      || sec.category.toLocaleLowerCase().includes(needle)
      || sec.text.toLocaleLowerCase().includes(needle)
    ));
  }, [systemSections, query]);

  const filteredContext = useMemo(() => {
    const scoped = contextFilter === 'dialogue'
      ? contextEntries.filter((e) => !e.toolOnly)
      : contextFilter === 'tools'
        ? contextEntries.filter((e) => e.toolOnly)
        : contextEntries;
    const needle = query.trim().toLocaleLowerCase();
    if (!needle) return scoped;
    return scoped.filter(({ message }) => (
      requestRoleLabel(message.role).includes(needle)
      || (message.toolName || '').toLocaleLowerCase().includes(needle)
      || message.content.some(block => `${block.type === 'toolCall' ? block.name : block.type === 'image' ? block.mimeType : ''} ${requestBlockValue(block)}`.toLocaleLowerCase().includes(needle))
    ));
  }, [contextEntries, contextFilter, query]);

  const tools = useMemo(() => toolsAll.filter(tool => `${tool.name} ${tool.description}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())), [trace.tools, query]);
  const total = tab === 'tools' ? tools.length : tab === 'system' ? filteredSystem.length : filteredContext.length;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const currentPage = Math.min(page ?? (tab === 'context' ? pages - 1 : 0), pages - 1);
  const start = currentPage * PAGE_SIZE;
  const changeTab = (value: InspectorTab) => { setTab(value); setQuery(''); setPage(null); };
  const counts = { system: systemSections.length, context: contextEntries.length, tools: toolsAll.length };

  return <div className={`request-inspector${fillHeight ? ' is-full-height' : ''}`}>
    <div className="request-inspector-top">
      <div className="request-inspector-toolbar">
        <div className="request-inspector-tabs" role="group" aria-label="请求内容">
          {([['system', '系统提示词'], ['context', '上下文'], ['tools', '工具定义']] as const).map(([value, label]) =>
            <button type="button" key={value} aria-pressed={tab === value} onClick={() => changeTab(value)}>
              {label}<span>{counts[value]}</span>
            </button>)}
        </div>
        <label className="request-inspector-search">
          <Search aria-hidden="true" />
          <input
            aria-label="搜索请求内容"
            placeholder="搜索内容"
            value={query}
            onChange={event => { setQuery(event.target.value); setPage(0); }}
          />
          {query && (
            <button
              type="button"
              className="request-search-clear"
              aria-label="清空搜索"
              onClick={() => { setQuery(''); setPage(0); }}
            >
              <X aria-hidden="true" />
            </button>
          )}
        </label>
      </div>
      <div className="request-inspector-note">
        <span className="request-inspector-note-main">
          请求快照 · 已脱敏 · {formatRequestSize(trace.stats.estimatedChars)} 字符
          <InfoHint label="助手消息是历史上下文；本次输出见后续轨迹与正文。" />
        </span>
        {tab === 'context' && toolCtxCount > 0 && (
          <div className="request-ctx-filters" role="group" aria-label="筛选上下文类型">
            {([
              ['all', `全部 ${contextEntries.length}`],
              ['dialogue', `仅对话 ${dialogueCount}`],
              ['tools', `工具调用 ${toolCtxCount}`],
            ] as const).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={contextFilter === value}
                onClick={() => { setContextFilter(value); setPage(null); }}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        {trace.truncated && <span className="is-warning">快照已截断，部分内容未保存</span>}
      </div>
    </div>
    <div className="request-inspector-list" key={`${tab}-${contextFilter}-${currentPage}-${query}`}>
      {tab === 'tools'
        ? tools.slice(start, start + PAGE_SIZE).map(tool => <RequestTool key={tool.name} tool={tool} />)
        : tab === 'system'
          ? filteredSystem.slice(start, start + PAGE_SIZE).map((sec, idx) => (
            <SystemSectionView key={sec.id} section={sec} defaultOpen={filteredSystem.length <= 2 && idx === 0} />
          ))
          : filteredContext.slice(start, start + PAGE_SIZE).map(({ message, seq }) => (
            <RequestTraceMessageView key={`${message.index}-${message.role}`} message={message} sequenceNo={seq}
              defaultOpen={fillHeight && filteredContext.length === 1} />
          ))}
      {total === 0 && <p className="request-inspector-empty">{query ? '没有匹配的内容' : '此快照没有记录这类内容'}</p>}
    </div>
    {(!fillHeight || pages > 1) && <div className="request-inspector-footer">
      <span>{total ? `${start + 1}–${Math.min(start + PAGE_SIZE, total)} / ${total}` : '0 条'}{tab === 'context' && currentPage === pages - 1 ? ' · 最近上下文' : ''}</span>
      {pages > 1 && <div className="request-inspector-pages">
        <button type="button" disabled={currentPage === 0} onClick={() => setPage(0)}>最早</button>
        <button type="button" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>上一页</button>
        <button type="button" disabled={currentPage === pages - 1} onClick={() => setPage(currentPage + 1)}>下一页</button>
        <button type="button" disabled={currentPage === pages - 1} onClick={() => setPage(pages - 1)}>最近</button>
      </div>}
    </div>}
  </div>;
}

function RequestTool({ tool }: { tool: NonNullable<RequestTrace['tools']>[number] }) {
  const [open, setOpen] = useState(false);
  const schemaJson = useMemo(
    () => (open && tool.parameters !== undefined ? JSON.stringify(tool.parameters, null, 2) : ''),
    [open, tool.parameters],
  );
  return <details className="request-tool" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>
      <span className="request-tool-name">{tool.name}</span>
      {tool.description && <span className="request-tool-desc">{tool.description}</span>}
      <ChevronDown aria-hidden="true" />
    </summary>
    {open && <div className="request-tool-content">
      {schemaJson ? (
        <div className="request-block-wrap">
          <div className="request-block-bar">
            <span>参数 Schema (JSON)</span>
            <CopyCodeButton text={schemaJson} label={`复制 ${tool.name} Schema`} />
          </div>
          <JsonViewer value={tool.parameters} embedded maxHeight={420} />
        </div>
      ) : (
        <p className="request-tool-empty">该工具无参数定义</p>
      )}
    </div>}
  </details>;
}

export function ActivityRequest({ trace, stepDisplay }: { trace: RequestTrace; stepDisplay: StepDisplay }) {
  const [open, setOpen] = useState(stepDisplay === 'detailed');
  const [detail, setDetail] = useState<RequestTrace | null>(null);
  const [detailError, setDetailError] = useState('');
  useEffect(() => { setOpen(stepDisplay === 'detailed'); }, [stepDisplay]);
  const deferred = trace.snapshot === 'deferred' || !Array.isArray(trace.messages);
  useEffect(() => {
    if (!open || !deferred || detail) return;
    let disposed = false;
    void window.piApi.conversationRequestTrace(trace.conversationId, trace.requestId)
      .then((full) => { if (!disposed && full) setDetail(full); })
      .catch(() => { if (!disposed) setDetailError('无法读取这次请求的快照'); });
    return () => { disposed = true; };
  }, [open, deferred, detail, trace.conversationId, trace.requestId]);
  const model = trace.model ? `${trace.model.provider}/${trace.model.modelId}` : '模型参数未记录';
  return <details className="activity-request activity-disclosure" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="activity-disclosure-summary">
      <span className="activity-request-icon activity-disclosure-icon"><Send /></span>
      <span className="activity-request-label activity-disclosure-title">模型调用</span>
      <span className="activity-request-model activity-disclosure-preview">{model}</span>
      <span className="activity-request-metrics activity-disclosure-meta">{trace.stats.messageCount} 条消息{trace.thinkingLevel ? ` · ${trace.thinkingLevel}` : ''}{trace.attempt > 1 ? ` · 重试 ${trace.attempt}` : ''}</span>
      <ChevronDown className="activity-request-chevron activity-disclosure-chevron" />
    </summary>
    {open && <div className="activity-request-body activity-disclosure-body">
      {detailError && <p className="request-inspector-empty" role="status">{detailError}</p>}
      {!detail && !detailError && deferred ? <LoadingState variant="section">正在读取请求快照…</LoadingState> : null}
      {(detail || !deferred) && <RequestInspector trace={detail ?? trace} />}
    </div>}
  </details>;
}

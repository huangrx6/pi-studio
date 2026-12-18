import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { Check, ChevronDown, Copy, Image as ImageIcon, Search, Send, Wrench, X } from 'lucide-react';
import { LoadingState } from './LoadingState';
import { JsonViewer, tryParseJsonStructured } from './JsonViewer';
import type { RequestTrace, RequestTraceContentBlock, RequestTraceMessage } from '../../types/chat-types';
import type { StepDisplay } from '../lib/preferences';
import { Select } from './Select';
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

function CopyCodeButton({ text, label = '复制内容' }: { text: string | (() => string); label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="request-copy-btn"
      aria-label={label}
      title={copied ? '已复制' : label}
      onClick={(event) => {
        event.stopPropagation();
        void navigator.clipboard?.writeText(typeof text === 'string' ? text : text()).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1600);
        }).catch(() => {});
      }}
    >
      {copied ? <><Check aria-hidden="true" /><span>已复制</span></> : <><Copy aria-hidden="true" /><span>复制</span></>}
    </button>
  );
}

function TraceEntry({ heading, preview, single, copy, children }: {
  heading: ReactNode;
  preview?: string;
  single: boolean;
  copy?: ReactNode;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const open = single || expanded;
  return (
    <article className="request-entry">
      <header className="request-entry-header">
        {single ? <h4 className="request-entry-title">{heading}</h4> : (
          <button type="button" className="request-entry-toggle" aria-expanded={open}
            onClick={() => setExpanded(!expanded)}>
            <span className="request-entry-title">{heading}</span>
            <ChevronDown aria-hidden="true" />
            {!open && preview && <span className="request-entry-preview">{preview}</span>}
          </button>
        )}
        {open && copy}
      </header>
      {open && <div className="request-entry-content">{children}</div>}
    </article>
  );
}

function SystemSectionView({ section, single }: { section: SystemPromptSection; single: boolean }) {
  const title = single && section.category === '系统段落' ? '系统提示词' : section.title;
  return (
    <TraceEntry single={single} preview={section.preview} heading={<>
      <strong>{title}</strong>
      <span>{formatRequestSize(section.chars)} 字</span>
      {section.truncated && <span className="is-warning">已截断</span>}
    </>} copy={<CopyCodeButton text={section.text} label={`复制 ${title}`} />}>
      <pre className="request-block is-text">{section.text}</pre>
    </TraceEntry>
  );
}

function RequestBlock({ block, multiple }: { block: RequestTraceContentBlock; multiple: boolean }) {
  if (block.type === 'image') {
    return <div className="request-image-placeholder">
      <ImageIcon aria-hidden="true" />{block.mimeType} · {formatRequestSize(block.bytes)} B · 未保存原图
    </div>;
  }
  const text = requestBlockValue(block);
  if (!text) return null;
  const json = block.type === 'toolCall' ? block.arguments : 'value' in block ? block.value : tryParseJsonStructured(text);
  const label = block.type === 'toolCall' ? block.name : block.type === 'thinking' ? '思考' : json != null ? 'JSON' : '正文';
  return (
    <div className="request-block-part">
      {multiple && <div className="request-block-label">
        {block.type === 'toolCall' && <Wrench aria-hidden="true" />}
        <span>{label}</span>
        <CopyCodeButton text={text} label={`复制${label}`} />
      </div>}
      {json != null ? <JsonViewer value={json} embedded /> : <pre className={`request-block is-${block.type}`}>{text}</pre>}
    </div>
  );
}

function RequestTraceMessageView({ message, sequenceNo, single }: {
  message: RequestTraceMessage;
  sequenceNo: number;
  single: boolean;
}) {
  const toolCalls = useMemo(() => messageToolCallNames(message), [message]);
  const chars = useMemo(() => estimateMessageChars(message), [message]);
  const block = message.content.length === 1 ? message.content[0] : undefined;
  const role = requestRoleLabel(message.role);
  const tool = message.toolName || (toolCalls.length ? `调用 ${toolCalls.slice(0, 2).join(', ')}${toolCalls.length > 2 ? '…' : ''}` : '');
  return (
    <TraceEntry single={single} preview={requestMessagePreview(message)} heading={<>
      {!single && <span>#{sequenceNo}</span>}
      <strong>{role}</strong>
      {tool && <span className="request-entry-name" title={tool}>{tool}</span>}
      {message.content.some(b => b.type === 'thinking' && b.thinking.trim()) && <span>含思考</span>}
      {message.isError && <span className="is-warning">失败</span>}
      {chars > 0 && <span>{formatRequestSize(chars)} 字</span>}
      {message.truncated && <span className="is-warning">已截断</span>}
    </>} copy={block && block.type !== 'image' && <CopyCodeButton
      text={() => requestBlockValue(block)} label={block.type === 'toolCall' ? `复制 ${block.name} 参数` : `复制${role}`} />}>
      {message.content.map((part, index) => <RequestBlock key={index} block={part} multiple={!block} />)}
    </TraceEntry>
  );
}

function RequestTool({ tool, single }: { tool: NonNullable<RequestTrace['tools']>[number]; single: boolean }) {
  const hasSchema = tool.parameters !== undefined;
  return (
    <TraceEntry single={single} preview={tool.description}
      heading={<strong className="request-entry-name">{tool.name}</strong>}
      copy={hasSchema && <CopyCodeButton text={() => JSON.stringify(tool.parameters, null, 2)} label={`复制 ${tool.name} 参数定义`} />}>
      {tool.description && <p>{tool.description}</p>}
      {hasSchema ? <JsonViewer value={tool.parameters} embedded /> : <p>无参数定义</p>}
    </TraceEntry>
  );
}

function formatRequestSize(chars: number): string {
  if (chars >= 1_000_000) return `${(chars / 1_000_000).toFixed(1)}M`;
  if (chars >= 1_000) return `${(chars / 1_000).toFixed(1)}K`;
  return String(chars);
}

const PAGE_SIZE = 16;

export function RequestInspector({ trace, fillHeight = false }: { trace: RequestTrace; fillHeight?: boolean }) {
  const messages = trace.messages ?? [];
  const toolsAll = trace.tools ?? [];
  const [scope, setScope] = useState(messages.some(message => message.role !== 'system') ? 'context' : messages.length ? 'system' : 'tools');
  const isContext = scope !== 'system' && scope !== 'tools';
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
    const scoped = scope === 'dialogue'
      ? contextEntries.filter((e) => !e.toolOnly)
      : scope === 'calls'
        ? contextEntries.filter((e) => e.toolOnly)
        : contextEntries;
    const needle = query.trim().toLocaleLowerCase();
    if (!needle || !isContext) return scoped;
    return scoped.filter(({ message }) => (
      requestRoleLabel(message.role).includes(needle)
      || (message.toolName || '').toLocaleLowerCase().includes(needle)
      || message.content.some(block => `${block.type === 'toolCall' ? block.name : block.type === 'image' ? block.mimeType : ''} ${requestBlockValue(block)}`.toLocaleLowerCase().includes(needle))
    ));
  }, [contextEntries, scope, query, isContext]);

  const tools = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    if (!needle || scope !== 'tools') return toolsAll;
    return toolsAll.filter(tool => `${tool.name} ${tool.description} ${JSON.stringify(tool.parameters) ?? ''}`.toLocaleLowerCase().includes(needle));
  }, [toolsAll, query, scope]);
  const total = scope === 'tools' ? tools.length : scope === 'system' ? filteredSystem.length : filteredContext.length;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const currentPage = Math.min(page ?? (isContext ? pages - 1 : 0), pages - 1);
  const start = currentPage * PAGE_SIZE;
  const scopes = [
    { value: 'context', label: `上下文 ${contextEntries.length}` },
    ...(toolCtxCount && dialogueCount ? [
      { value: 'dialogue', label: `仅对话 ${dialogueCount}` },
      { value: 'calls', label: `工具调用 ${toolCtxCount}` },
    ] : []),
    { value: 'system', label: `系统提示词 ${systemSections.length}` },
    { value: 'tools', label: `工具定义 ${toolsAll.length}` },
  ];
  const single = total === 1;
  return <div className={`request-inspector${fillHeight ? ' is-full-height' : ''}`}>
    <div className="request-inspector-top">
      <div className="request-inspector-toolbar">
        <Select label="载荷范围" value={scope} options={scopes} onChange={value => {
          setScope(value);
          setPage(null);
        }} />
        <div className="request-inspector-search">
          <Search aria-hidden="true" />
          <input
            aria-label="搜索请求内容"
            placeholder="搜索内容"
            value={query}
            onChange={event => { setQuery(event.target.value); setPage(null); }}
          />
          {query && (
            <button type="button" className="request-search-clear" aria-label="清空搜索"
              onClick={() => { setQuery(''); setPage(null); }}>
              <X aria-hidden="true" />
            </button>
          )}
        </div>
        <InfoHint align="end" label={`已脱敏 · ${formatRequestSize(trace.stats.estimatedChars)} 字符。助手消息来自历史上下文。`} />
      </div>
      {trace.truncated && <span className="is-warning">快照已截断</span>}
    </div>
    <div className="request-inspector-list" key={`${scope}-${currentPage}-${query}`}>
      {scope === 'tools'
        ? tools.slice(start, start + PAGE_SIZE).map(tool => <RequestTool key={tool.name} tool={tool} single={single} />)
        : scope === 'system'
          ? filteredSystem.slice(start, start + PAGE_SIZE).map(sec => (
            <SystemSectionView key={sec.id} section={sec} single={single} />
          ))
          : filteredContext.slice(start, start + PAGE_SIZE).map(({ message, seq }) => (
            <RequestTraceMessageView key={`${message.index}-${message.role}`} message={message} sequenceNo={seq} single={single} />
          ))}
      {total === 0 && <p className="request-inspector-empty">{query ? '没有匹配的内容' : '此快照没有记录这类内容'}</p>}
    </div>
    {pages > 1 && <div className="request-inspector-footer">
      <span>{total ? `${start + 1}–${Math.min(start + PAGE_SIZE, total)} / ${total}` : '0 条'}{isContext && currentPage === pages - 1 ? ' · 最近上下文' : ''}</span>
      <div className="request-inspector-pages">
        <button type="button" disabled={currentPage === 0} onClick={() => setPage(0)}>最早</button>
        <button type="button" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>上一页</button>
        <button type="button" disabled={currentPage === pages - 1} onClick={() => setPage(currentPage + 1)}>下一页</button>
        <button type="button" disabled={currentPage === pages - 1} onClick={() => setPage(pages - 1)}>最近</button>
      </div>
    </div>}
  </div>;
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

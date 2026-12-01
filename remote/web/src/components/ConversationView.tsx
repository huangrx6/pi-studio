import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  ArrowUp,
  Brain,
  ChevronDown,
  ChevronLeft,
  FolderKanban,
  Play,
  ShieldAlert,
  Square,
  Wrench,
} from 'lucide-react';
import { MarkdownContent } from './MarkdownContent.tsx';
import type {
  ConnectionPhase,
  ConversationMessage,
  ConversationSummary,
  MessageContentBlock,
  RemoteModelOption,
  RemoteScope,
} from '../types.ts';

interface ConversationViewProps {
  conversation: ConversationSummary;
  phase: ConnectionPhase;
  scopes: RemoteScope[];
  messages: ConversationMessage[];
  streamingText: string;
  streamingThinking: string;
  running: boolean;
  canContinue: boolean;
  loading: boolean;
  sending: boolean;
  sendError: string;
  models: RemoteModelOption[];
  selectedModelRef: string;
  selectedThinking: string;
  pendingApprovalCount: number;
  todoCount: number;
  diffFileCount: number;
  onBack: () => void;
  onReconnect: () => void;
  onSend: (text: string) => Promise<void>;
  onInterrupt: () => Promise<void>;
  onContinue: () => Promise<void>;
  onSelectModel: (modelRef: string) => Promise<void>;
  onSelectThinking: (level: string) => Promise<void>;
  onOpenApprovals: () => void;
  onOpenWorkDrawer: () => void;
}

const THINKING_LABELS: Record<string, string> = {
  auto: '思考：自动',
  off: '思考：关闭',
  minimal: '思考：极简',
  low: '思考：低',
  medium: '思考：中',
  high: '思考：高',
  xhigh: '思考：极高',
};

function summarizeToolArgs(block: MessageContentBlock): string {
  const raw = block.arguments ?? block.input;
  if (!raw) return '';
  if (typeof raw === 'string') return raw.slice(0, 140);
  try {
    const obj = raw as Record<string, unknown>;
    const first = obj.path || obj.filePath || obj.command || obj.CommandLine || obj.query || obj.url;
    if (typeof first === 'string' && first.trim()) return first.slice(0, 120);
    return JSON.stringify(raw).slice(0, 140);
  } catch {
    return '';
  }
}

function renderMessageBody(content: ConversationMessage['content'], isUser: boolean) {
  if (typeof content === 'string') {
    return isUser ? <p className="rc-msg-user-text">{content}</p> : <MarkdownContent text={content} />;
  }
  if (!Array.isArray(content)) return null;
  return content.map((block, idx) => {
    if (block.type === 'text' && typeof block.text === 'string') {
      if (!block.text.trim()) return null;
      return isUser ? (
        <p key={idx} className="rc-msg-user-text">
          {block.text}
        </p>
      ) : (
        <MarkdownContent key={idx} text={block.text} />
      );
    }
    if (block.type === 'thinking' && typeof block.thinking === 'string') {
      if (!block.thinking.trim()) return null;
      return (
        <details key={idx} className="rc-thinking-card">
          <summary className="rc-thinking-summary">
            <Brain size={14} />
            <span>思考过程</span>
            <ChevronDown size={14} className="rc-thinking-chevron" />
          </summary>
          <div className="rc-thinking-body">{block.thinking}</div>
        </details>
      );
    }
    if (block.type === 'toolCall' || block.type === 'tool_use') {
      const argSummary = summarizeToolArgs(block);
      return (
        <div key={idx} className="rc-tool-card">
          <div className="rc-tool-head">
            <Wrench size={13} />
            <span className="rc-tool-name">{String(block.name || 'tool')}</span>
          </div>
          {argSummary && <code className="rc-tool-args">{argSummary}</code>}
        </div>
      );
    }
    return null;
  });
}

export function ConversationView({
  conversation,
  phase,
  scopes,
  messages,
  streamingText,
  streamingThinking,
  running,
  canContinue,
  loading,
  sending,
  sendError,
  models,
  selectedModelRef,
  selectedThinking,
  pendingApprovalCount,
  todoCount,
  diffFileCount,
  onBack,
  onReconnect,
  onSend,
  onInterrupt,
  onContinue,
  onSelectModel,
  onSelectThinking,
  onOpenApprovals,
  onOpenWorkDrawer,
}: ConversationViewProps) {
  const [draft, setDraft] = useState('');
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const canWrite = scopes.includes('write');
  const activeModel = models.find((m) => m.ref === selectedModelRef);
  const thinkingOptions = activeModel?.thinkingLevels?.length
    ? activeModel.thinkingLevels
    : ['auto', 'off', 'low', 'medium', 'high'];

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, streamingText]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
  }, [draft]);

  async function submitDraft() {
    const text = draft.trim();
    if (!text || !canWrite || sending || phase !== 'online') return;
    setDraft('');
    await onSend(text);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    await submitDraft();
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submitDraft();
    }
  }

  const workBadge = todoCount + diffFileCount;

  return (
    <div className="rc-screen">
      <header className="rc-topbar">
        <button type="button" className="rc-icon-btn" onClick={onBack} aria-label="返回列表">
          <ChevronLeft size={20} />
        </button>

        <div className="rc-topbar-center">
          <div className="rc-topbar-title">
            <span className={`rc-status-dot rc-status-${phase}`} />
            <span className="rc-ellipsis">{conversation.title || '会话'}</span>
          </div>
          <div className="rc-topbar-sub">
            {running ? '正在生成…' : conversation.workspaceName || 'Pi Studio'}
          </div>
        </div>

        <div className="rc-topbar-actions">
          <button
            type="button"
            className="rc-icon-btn rc-badge-btn"
            onClick={onOpenWorkDrawer}
            aria-label="查看任务与变更"
          >
            <FolderKanban size={17} />
            {workBadge > 0 && <span className="rc-mini-badge">{workBadge}</span>}
          </button>
        </div>
      </header>

      {phase !== 'online' && (
        <div className="rc-banner rc-banner-warn">
          <span>连接已中断，恢复后将自动续传</span>
          <button type="button" className="rc-banner-btn" onClick={onReconnect}>
            重连
          </button>
        </div>
      )}

      {pendingApprovalCount > 0 && (
        <button type="button" className="rc-approval-banner" onClick={onOpenApprovals}>
          <div className="rc-banner-content">
            <ShieldAlert size={15} />
            <span>有 {pendingApprovalCount} 条工具权限等待确认</span>
          </div>
          <span className="rc-approval-banner-cta">去处理</span>
        </button>
      )}

      <main className="rc-chat-body">
        {loading && messages.length === 0 ? (
          <div className="rc-empty">
            <p className="rc-empty-desc">正在加载对话记录…</p>
          </div>
        ) : messages.length === 0 && !streamingText ? (
          <div className="rc-empty">
            <p className="rc-empty-title">{conversation.title || '新会话'}</p>
            <p className="rc-empty-desc">在下方输入指令，消息会经 Noise 端到端加密直达桌面端执行。</p>
          </div>
        ) : (
          <div className="rc-thread">
            {messages.map((msg, index) => {
              if (msg.role === 'toolResult') {
                return (
                  <div key={msg.id || `tr-${index}`} className="rc-tool-card">
                    <div className="rc-tool-head">
                      <Wrench size={13} />
                      <span className="rc-tool-name">{String(msg.toolName || '工具结果')}</span>
                    </div>
                  </div>
                );
              }
              const isUser = msg.role === 'user';
              return (
                <article
                  key={msg.id || `${msg.role}-${index}`}
                  className={`rc-msg ${isUser ? 'rc-msg-user' : 'rc-msg-assistant'}`}
                >
                  {isUser ? (
                    <div className="rc-user-bubble">{renderMessageBody(msg.content, true)}</div>
                  ) : (
                    <div className="rc-assistant-flow">
                      <div className="rc-assistant-label">Pi Studio</div>
                      <div className="rc-assistant-body">{renderMessageBody(msg.content, false)}</div>
                    </div>
                  )}
                </article>
              );
            })}

            {(running || streamingText || streamingThinking) && (
              <article className="rc-msg rc-msg-assistant">
                <div className="rc-assistant-flow">
                  <div className="rc-assistant-label">
                    <span>Pi Studio</span>
                    <span className="rc-streaming-indicator">
                      <span className="rc-running-dot" />
                      {streamingText ? '输出中' : '思考中'}
                    </span>
                  </div>
                  <div className="rc-assistant-body">
                    {streamingThinking && (
                      <details className="rc-thinking-card" open={!streamingText}>
                        <summary className="rc-thinking-summary">
                          <Brain size={14} />
                          <span>{streamingText ? '思考过程' : '正在深度思考…'}</span>
                          <ChevronDown size={14} className="rc-thinking-chevron" />
                        </summary>
                        <div className="rc-thinking-body">{streamingThinking}</div>
                      </details>
                    )}
                    {streamingText && <MarkdownContent text={streamingText} />}
                  </div>
                </div>
              </article>
            )}
          </div>
        )}
        <div ref={bottomRef} />
      </main>

      <div className="rc-composer-dock">
        {sendError && <div className="rc-alert rc-alert-error rc-composer-error">{sendError}</div>}

        {canContinue && !running && canWrite && phase === 'online' && (
          <button type="button" className="rc-continue-bar" onClick={() => void onContinue()}>
            <Play size={13} />
            <span>从上次断点继续执行</span>
          </button>
        )}

        {canWrite ? (
          <div className="rc-composer-card">
            {(models.length > 0 || thinkingOptions.length > 0) && (
              <div className="rc-composer-controls">
                {models.length > 0 && (
                  <select
                    className="rc-pill-select"
                    aria-label="切换模型"
                    value={selectedModelRef}
                    disabled={phase !== 'online'}
                    onChange={(e) => {
                      if (e.target.value) void onSelectModel(e.target.value);
                    }}
                  >
                    <option value="">默认模型</option>
                    {models.map((m) => (
                      <option key={m.ref} value={m.ref}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                )}

                <select
                  className="rc-pill-select"
                  aria-label="切换思考强度"
                  value={selectedThinking}
                  disabled={phase !== 'online'}
                  onChange={(e) => void onSelectThinking(e.target.value)}
                >
                  {thinkingOptions.map((lvl) => (
                    <option key={lvl} value={lvl}>
                      {THINKING_LABELS[lvl] || `思考：${lvl}`}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <form className="rc-composer-row" onSubmit={handleSubmit}>
              <textarea
                ref={textareaRef}
                rows={1}
                placeholder={running ? '输入追问并加入桌面队列…' : '给本机 Pi Studio 发消息…'}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={handleKeyDown}
                disabled={phase !== 'online'}
              />

              {running && !draft.trim() ? (
                <button
                  type="button"
                  className="rc-circle-btn rc-circle-stop"
                  onClick={() => void onInterrupt()}
                  aria-label="中断生成"
                >
                  <Square size={14} fill="currentColor" />
                </button>
              ) : (
                <button
                  type="submit"
                  className="rc-circle-btn rc-circle-send"
                  disabled={!draft.trim() || sending || phase !== 'online'}
                  aria-label="发送"
                >
                  <ArrowUp size={17} strokeWidth={2.2} />
                </button>
              )}
            </form>
          </div>
        ) : (
          <div className="rc-readonly-note">
            当前设备仅有只读权限，可在桌面端「已配对设备」中开启写入权限。
          </div>
        )}
      </div>
    </div>
  );
}

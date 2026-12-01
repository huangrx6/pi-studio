import { useEffect, useRef, useState, type FormEvent } from 'react';
import type {
  ConnectionPhase,
  ConversationMessage,
  ConversationSummary,
  RemoteModelOption,
  RemoteScope,
} from '../types.ts';

interface ConversationViewProps {
  conversation: ConversationSummary;
  phase: ConnectionPhase;
  scopes: RemoteScope[];
  messages: ConversationMessage[];
  streamingText: string;
  running: boolean;
  loading: boolean;
  sending: boolean;
  sendError: string;
  models: RemoteModelOption[];
  selectedModelRef: string;
  pendingApprovalCount: number;
  onBack: () => void;
  onReconnect: () => void;
  onSend: (text: string) => Promise<void>;
  onInterrupt: () => Promise<void>;
  onSelectModel: (modelRef: string) => Promise<void>;
  onOpenApprovals: () => void;
}

function renderMessageBody(content: ConversationMessage['content']) {
  if (typeof content === 'string') {
    return <p className="rc-msg-text">{content}</p>;
  }
  if (!Array.isArray(content)) return null;
  return content.map((block, idx) => {
    if (block.type === 'text' && typeof block.text === 'string') {
      return (
        <div key={idx} className="rc-msg-text">
          {block.text}
        </div>
      );
    }
    if (block.type === 'thinking' && typeof block.thinking === 'string') {
      return (
        <details key={idx} className="rc-thinking">
          <summary>思考过程</summary>
          <pre>{block.thinking}</pre>
        </details>
      );
    }
    if (block.type === 'toolCall' || block.type === 'tool_use') {
      return (
        <div key={idx} className="rc-tool-pill">
          工具调用：{String(block.name || 'tool')}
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
  running,
  loading,
  sending,
  sendError,
  models,
  selectedModelRef,
  pendingApprovalCount,
  onBack,
  onReconnect,
  onSend,
  onInterrupt,
  onSelectModel,
  onOpenApprovals,
}: ConversationViewProps) {
  const [draft, setDraft] = useState('');
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const canWrite = scopes.includes('write');

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, streamingText]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const text = draft.trim();
    if (!text || !canWrite || sending || phase !== 'online') return;
    setDraft('');
    await onSend(text);
  }

  return (
    <div className="rc-screen">
      <header className="rc-topbar">
        <button type="button" className="rc-btn-ghost" onClick={onBack}>
          ← 返回
        </button>
        <div className="rc-topbar-title">
          <span className="rc-ellipsis">{conversation.title || '会话'}</span>
          {running && <span className="rc-running-pill">运行中</span>}
        </div>
        <span className={`rc-status-dot rc-status-${phase}`} />
      </header>

      {phase !== 'online' && (
        <div className="rc-banner rc-banner-warn">
          <span>连接已中断，恢复后将自动续传最新内容</span>
          <button type="button" className="rc-banner-btn" onClick={onReconnect}>
            重连
          </button>
        </div>
      )}

      {pendingApprovalCount > 0 && (
        <div className="rc-banner rc-banner-warn">
          <span>有 {pendingApprovalCount} 条工具权限等待确认</span>
          <button type="button" className="rc-banner-btn" onClick={onOpenApprovals}>
            查看审批
          </button>
        </div>
      )}

      <main className="rc-chat-body">
        {loading && messages.length === 0 ? (
          <div className="rc-empty">正在加载对话记录…</div>
        ) : (
          <>
            {messages.map((msg, index) => {
              const isUser = msg.role === 'user';
              return (
                <article
                  key={msg.id || `${msg.role}-${index}`}
                  className={`rc-msg ${isUser ? 'rc-msg-user' : 'rc-msg-assistant'}`}
                >
                  <div className="rc-msg-role">{isUser ? '我' : 'Pi Studio'}</div>
                  <div className="rc-msg-bubble">{renderMessageBody(msg.content)}</div>
                </article>
              );
            })}

            {streamingText && (
              <article className="rc-msg rc-msg-assistant rc-msg-streaming">
                <div className="rc-msg-role">Pi Studio · 输出中</div>
                <div className="rc-msg-bubble">
                  <div className="rc-msg-text">{streamingText}</div>
                </div>
              </article>
            )}
          </>
        )}
        <div ref={bottomRef} />
      </main>

      <footer className="rc-composer-wrap">
        {sendError && <div className="rc-alert rc-alert-error rc-composer-error">{sendError}</div>}
        {canWrite && models.length > 0 && (
          <div className="rc-composer-toolbar">
            <select
              className="rc-model-select"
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
          </div>
        )}
        {!canWrite ? (
          <div className="rc-readonly-note">当前设备仅被授予只读权限（read），无法发送消息。</div>
        ) : (
          <form className="rc-composer" onSubmit={handleSubmit}>
            <textarea
              rows={1}
              placeholder={phase === 'online' ? '输入消息发送到本机 Pi Studio…' : '等待重新连接…'}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              disabled={phase !== 'online' || sending}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void handleSubmit(e);
                }
              }}
            />
            {running && (
              <button
                type="button"
                className="rc-btn-danger rc-stop-btn"
                disabled={phase !== 'online'}
                onClick={() => void onInterrupt()}
              >
                停止
              </button>
            )}
            <button
              type="submit"
              className="rc-send-btn"
              disabled={!draft.trim() || phase !== 'online' || sending}
            >
              {sending ? '发送中' : '发送'}
            </button>
          </form>
        )}
      </footer>
    </div>
  );
}

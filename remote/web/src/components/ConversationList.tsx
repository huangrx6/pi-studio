import { useMemo, useState } from 'react';
import type { ConnectionPhase, ConversationSummary, PairedHostRecord } from '../types.ts';

interface ConversationListProps {
  host: PairedHostRecord;
  phase: ConnectionPhase;
  phaseDetail?: string;
  items: ConversationSummary[];
  loading: boolean;
  onRefresh: () => void;
  onReconnect: () => void;
  onSelectConversation: (conv: ConversationSummary) => void;
  onOpenHostDrawer: () => void;
}

const PHASE_LABEL: Record<ConnectionPhase, string> = {
  idle: '未连接',
  connecting: '正在连接…',
  waiting_host: '桌面端离线',
  handshaking: '正在加密握手…',
  online: '已加密连接',
  reconnecting: '正在重连…',
  replaced: '已被其他会话接管',
  revoked: '授权已撤销',
  error: '连接异常',
};

function formatRelativeTime(ts: number): string {
  if (!ts) return '';
  const diff = Math.max(0, Date.now() - ts);
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return '刚刚';
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  return new Date(ts).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' });
}

export function ConversationList({
  host,
  phase,
  phaseDetail,
  items,
  loading,
  onRefresh,
  onReconnect,
  onSelectConversation,
  onOpenHostDrawer,
}: ConversationListProps) {
  const [query, setQuery] = useState('');

  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = q
      ? items.filter(
          (c) =>
            c.title.toLowerCase().includes(q) ||
            c.workspaceName.toLowerCase().includes(q)
        )
      : items;
    const map = new Map<string, ConversationSummary[]>();
    for (const item of filtered) {
      const key = item.workspaceName || item.cwd || '默认工作区';
      const list = map.get(key) || [];
      list.push(item);
      map.set(key, list);
    }
    return [...map.entries()];
  }, [items, query]);

  return (
    <div className="rc-screen">
      <header className="rc-topbar">
        <button type="button" className="rc-host-pill" onClick={onOpenHostDrawer}>
          <span className={`rc-status-dot rc-status-${phase}`} />
          <span className="rc-host-title">{host.hostName}</span>
          <span className="rc-chevron">▾</span>
        </button>

        <div className="rc-topbar-actions">
          <button
            type="button"
            className="rc-btn-ghost"
            onClick={phase === 'online' ? onRefresh : onReconnect}
            disabled={loading}
          >
            {phase === 'online' ? (loading ? '刷新中…' : '刷新') : '重连'}
          </button>
        </div>
      </header>

      {phase !== 'online' && (
        <div className={`rc-banner rc-banner-${phase === 'revoked' || phase === 'error' ? 'danger' : 'warn'}`}>
          <span>{PHASE_LABEL[phase]}{phaseDetail ? ` · ${phaseDetail}` : ''}</span>
          {(phase === 'replaced' || phase === 'error' || phase === 'reconnecting') && (
            <button type="button" className="rc-banner-btn" onClick={onReconnect}>
              立即重连
            </button>
          )}
        </div>
      )}

      <div className="rc-search-bar">
        <input
          type="search"
          placeholder="搜索会话或工作区…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>

      <main className="rc-list-body">
        {grouped.length === 0 ? (
          <div className="rc-empty">
            <p>{phase !== 'online' ? '等待桌面端 Pi Studio 在线…' : loading ? '正在加载会话…' : '暂无会话'}</p>
          </div>
        ) : (
          grouped.map(([workspace, list]) => (
            <section key={workspace} className="rc-workspace-group">
              <div className="rc-workspace-header">{workspace}</div>
              <div className="rc-conv-cards">
                {list.map((conv) => (
                  <button
                    key={conv.id}
                    type="button"
                    className="rc-conv-item"
                    onClick={() => onSelectConversation(conv)}
                  >
                    <div className="rc-conv-row">
                      <span className="rc-conv-title">
                        {conv.pinned ? '📌 ' : ''}
                        {conv.title || '未命名会话'}
                      </span>
                      <span className="rc-conv-time">{formatRelativeTime(conv.updatedAt)}</span>
                    </div>
                    {conv.running && (
                      <div className="rc-conv-running">
                        <span className="rc-running-dot" />
                        运行中
                      </div>
                    )}
                  </button>
                ))}
              </div>
            </section>
          ))
        )}
      </main>
    </div>
  );
}

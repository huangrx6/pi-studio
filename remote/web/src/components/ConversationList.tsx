import { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Folder,
  Pin,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  WifiOff,
  X,
} from 'lucide-react';
import type { ConnectionPhase, ConversationSummary, PairedHostRecord } from '../types.ts';

interface ConversationListProps {
  host: PairedHostRecord;
  phase: ConnectionPhase;
  phaseDetail?: string;
  items: ConversationSummary[];
  loading: boolean;
  canWrite: boolean;
  pendingApprovalCount: number;
  onRefresh: () => void;
  onReconnect: () => void;
  onSelectConversation: (conv: ConversationSummary) => void;
  onOpenNewConversation: () => void;
  onOpenHostDrawer: () => void;
  onOpenApprovals: () => void;
}

const PHASE_LABEL: Record<ConnectionPhase, string> = {
  idle: '未连接',
  connecting: '正在连接中继…',
  waiting_host: '桌面端当前离线',
  handshaking: '正在 Noise 端到端握手…',
  online: '已加密连接',
  reconnecting: '正在自动重连…',
  replaced: '连接已被另一端接管',
  revoked: '此设备授权已被撤销',
  error: '连接异常',
};

function formatRelativeTime(ts: number): string {
  if (!ts) return '';
  const diff = Math.max(0, Date.now() - ts);
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return '刚刚';
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  return new Date(ts).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
}

export function ConversationList({
  host,
  phase,
  phaseDetail,
  items,
  loading,
  canWrite,
  pendingApprovalCount,
  onRefresh,
  onReconnect,
  onSelectConversation,
  onOpenNewConversation,
  onOpenHostDrawer,
  onOpenApprovals,
}: ConversationListProps) {
  const [query, setQuery] = useState('');

  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = q
      ? items.filter(
          (c) =>
            (c.title || '').toLowerCase().includes(q) ||
            (c.workspaceName || '').toLowerCase().includes(q)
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
          <ChevronDown size={14} className="rc-muted-icon" />
        </button>

        <div className="rc-topbar-actions">
          {pendingApprovalCount > 0 && (
            <button
              type="button"
              className="rc-approval-chip"
              onClick={onOpenApprovals}
              aria-label="查看待审批请求"
            >
              <ShieldAlert size={14} />
              <span>{pendingApprovalCount}</span>
            </button>
          )}
          <button
            type="button"
            className="rc-icon-btn"
            onClick={phase === 'online' ? onRefresh : onReconnect}
            disabled={loading}
            aria-label={phase === 'online' ? '刷新会话' : '重新连接'}
          >
            <RefreshCw size={16} className={loading ? 'rc-spin' : ''} />
          </button>
          {canWrite && phase === 'online' && (
            <button
              type="button"
              className="rc-icon-btn rc-icon-btn-accent"
              onClick={onOpenNewConversation}
              aria-label="新建会话"
            >
              <Plus size={17} />
            </button>
          )}
        </div>
      </header>

      {phase !== 'online' && (
        <div className={`rc-banner rc-banner-${phase === 'revoked' || phase === 'error' ? 'danger' : 'warn'}`}>
          <div className="rc-banner-content">
            <WifiOff size={14} />
            <span>
              {PHASE_LABEL[phase]}
              {phaseDetail ? ` · ${phaseDetail}` : ''}
            </span>
          </div>
          {(phase === 'replaced' || phase === 'error' || phase === 'reconnecting' || phase === 'waiting_host') && (
            <button type="button" className="rc-banner-btn" onClick={onReconnect}>
              重试
            </button>
          )}
        </div>
      )}

      <div className="rc-search-wrap">
        <div className="rc-search-box">
          <Search size={15} className="rc-search-icon" />
          <input
            type="text"
            placeholder="搜索会话或工作区…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button
              type="button"
              className="rc-search-clear"
              onClick={() => setQuery('')}
              aria-label="清除搜索"
            >
              <X size={14} />
            </button>
          )}
        </div>
      </div>

      <main className="rc-list-body">
        {grouped.length === 0 ? (
          <div className="rc-empty">
            <div className="rc-empty-icon">
              <Sparkles size={22} />
            </div>
            <p className="rc-empty-title">
              {phase !== 'online'
                ? '等待桌面端上线'
                : loading
                  ? '正在同步会话列表…'
                  : query
                    ? '未找到匹配的会话'
                    : '还没有会话'}
            </p>
            <p className="rc-empty-desc">
              {phase !== 'online'
                ? '请保持电脑上的 Pi Studio 处于运行状态并开启远程控制。'
                : canWrite && !query
                  ? '点击右上角「+」即可在桌面工作区中发起新会话。'
                  : '下拉或点击右上角刷新按钮同步最新记录。'}
            </p>
          </div>
        ) : (
          grouped.map(([workspace, list]) => (
            <section key={workspace} className="rc-workspace-group">
              <div className="rc-workspace-header">
                <Folder size={13} />
                <span>{workspace}</span>
                <span className="rc-workspace-count">{list.length}</span>
              </div>
              <div className="rc-conv-group-card">
                {list.map((conv) => (
                  <button
                    key={conv.id}
                    type="button"
                    className="rc-conv-item"
                    onClick={() => onSelectConversation(conv)}
                  >
                    <div className="rc-conv-main">
                      <div className="rc-conv-row">
                        <span className="rc-conv-title">
                          {conv.pinned && <Pin size={12} className="rc-pin-icon" />}
                          <span>{conv.title || '未命名会话'}</span>
                        </span>
                        <span className="rc-conv-time">{formatRelativeTime(conv.updatedAt)}</span>
                      </div>
                      {conv.running && (
                        <div className="rc-conv-running">
                          <span className="rc-running-dot" />
                          <span>正在执行…</span>
                        </div>
                      )}
                    </div>
                    <ChevronRight size={15} className="rc-conv-arrow" />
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

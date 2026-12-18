import {
  AlertTriangle,
  ArrowRight,
  Bot,
  CheckCircle2,
  GitBranch,
  Inbox,
  Play,
  Plus,
  RefreshCw,
  Send,
  ShieldAlert,
  Sparkles,
  Workflow,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PiWorkspace } from '../../shell/layout/app-types';
import type {
  TeamAttentionNeedsYouItem,
  TeamAttentionReadyItem,
  TeamAttentionSnapshot,
  TeamPermissionDecision,
  TeamRoute,
} from '../../types/team';
import { LoadingState } from '../../shared/ui/LoadingState';
import { Select } from '../../shared/ui/Select';
import { useToast } from '../../shared/ui/Toast';
import { errorText } from '../../shared/lib/error-text';
import { TeamBotAvatar } from './TeamBotAvatar';
import { TeamEngineIcon } from './TeamEngineBadge';
import { formatRelativeTime, workspaceLabel } from './team-display';

export function TeamCommandInbox({
  workspaces,
  initialCwd,
  onNavigate,
}: {
  workspaces: PiWorkspace[];
  initialCwd?: string;
  onNavigate: (route: TeamRoute) => void;
}) {
  const toast = useToast();
  const [selectedCwd, setSelectedCwd] = useState<string>(initialCwd || '');
  const [snapshot, setSnapshot] = useState<TeamAttentionSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState('');
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const composingRef = useRef<Record<string, boolean>>({});

  useEffect(() => {
    if (initialCwd !== undefined) {
      setSelectedCwd(initialCwd);
    }
  }, [initialCwd]);

  const refresh = useCallback(async (silent = false) => {
    if (!window.piApi?.teamAttention) return;
    if (!silent) setLoading(true);
    try {
      const next = await window.piApi.teamAttention(selectedCwd || undefined);
      setSnapshot(next);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setLoading(false);
    }
  }, [selectedCwd, toast]);

  useEffect(() => {
    void refresh(false);
    const offState = window.piApi?.onTeamStateChanged?.(() => {
      void refresh(true);
    });
    const offBadge = window.piApi?.onAttentionBadgeChanged?.(() => {
      void refresh(true);
    });
    return () => {
      offState?.();
      offBadge?.();
    };
  }, [refresh]);

  async function handlePermission(item: TeamAttentionNeedsYouItem, decision: TeamPermissionDecision) {
    setBusyKey(item.id);
    try {
      await window.piApi.teamThreadResolvePermission(item.threadId, item.id, decision);
      await refresh(true);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusyKey('');
    }
  }

  async function handleApprovePlan(item: TeamAttentionNeedsYouItem) {
    setBusyKey(item.id);
    try {
      await window.piApi.teamThreadApprovePlan(item.threadId, item.id);
      toast.success('已批准方案并派发子线程');
      await refresh(true);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusyKey('');
    }
  }

  async function handleReplyEscalation(item: TeamAttentionNeedsYouItem, replyText: string) {
    const clean = replyText.trim();
    if (!clean) return;
    setBusyKey(item.id);
    try {
      await window.piApi.teamThreadReplyEscalation(item.threadId, item.id, { reply: clean, resume: true });
      setReplyDrafts((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
      toast.success('已回传决策，线程继续执行');
      await refresh(true);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusyKey('');
    }
  }

  async function handleRetryOrContinue(item: TeamAttentionNeedsYouItem) {
    setBusyKey(item.id);
    try {
      if (item.kind === 'relay_cap') {
        await window.piApi.teamThreadContinueRelay(item.threadId);
        toast.info('已重置自动接力计数并继续执行');
      } else {
        await window.piApi.teamThreadDispatch(item.threadId);
        toast.info('已重新启动线程');
      }
      await refresh(true);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusyKey('');
    }
  }

  const needsYou = snapshot?.needsYou ?? [];
  const readyForReview = snapshot?.readyForReview ?? [];
  const isEmpty = !loading && needsYou.length === 0 && readyForReview.length === 0;
  const defaultNewCwd = selectedCwd || workspaces[0]?.cwd;

  function renderNeedsYouCard(item: TeamAttentionNeedsYouItem) {
    const isBusy = busyKey === item.id;
    const payload = item.payload || {};
    const options = Array.isArray(payload.options)
      ? payload.options.map((v) => String(v)).filter(Boolean)
      : [];
    const proposedNodes = Array.isArray(payload.nodes)
      ? (payload.nodes as Array<{ title?: string; key?: string }>)
      : [];
    const draft = replyDrafts[item.id] ?? '';

    const kindMeta = (() => {
      switch (item.kind) {
        case 'permission_request':
          return { label: '权限审批', icon: <ShieldAlert size={14} />, tone: 'warning' };
        case 'plan_proposal':
          return { label: '方案待批', icon: <Workflow size={14} />, tone: 'accent' };
        case 'escalation':
          return { label: '遇阻待决', icon: <AlertTriangle size={14} />, tone: 'warning' };
        case 'relay_cap':
          return { label: '接力上限', icon: <Sparkles size={14} />, tone: 'warning' };
        case 'failed':
          return { label: '执行失败', icon: <XCircle size={14} />, tone: 'danger' };
        default:
          return { label: '运行中断', icon: <AlertTriangle size={14} />, tone: 'danger' };
      }
    })();

    return (
      <article key={item.id} className={`t2-inbox-card is-${kindMeta.tone}`}>
        <div className="t2-inbox-card-head">
          <div className="t2-inbox-card-who">
            {item.avatarId ? (
              <TeamBotAvatar id={item.avatarId} className="t2-avatar-sm" />
            ) : (
              <TeamEngineIcon engineId={item.engineId || 'pi-studio'} size={18} />
            )}
            <span className={`t2-badge is-${kindMeta.tone}`}>
              {kindMeta.icon}
              <span>{kindMeta.label}</span>
            </span>
            <button
              type="button"
              className="t2-inbox-title-link"
              onClick={() => onNavigate({ view: 'thread', cwd: item.workspace, threadId: item.threadId })}
            >
              <span className="t2-seq">#{item.threadSeqNo}</span>
              <span>{item.threadTitle}</span>
            </button>
          </div>
          <div className="t2-inbox-meta">
            <span>{workspaceLabel(item.workspace)}</span>
            {item.botName && <span>· {item.botName}</span>}
            <span>· {formatRelativeTime(item.createdAt)}</span>
          </div>
        </div>

        <div className="t2-inbox-card-body">
          <p className="t2-inbox-content">{item.content}</p>
          {item.kind === 'permission_request' && Boolean(payload.command || payload.toolName) && (
            <pre className="t2-code-snippet">
              {[payload.toolName, payload.command].filter(Boolean).join('  ')}
            </pre>
          )}
          {item.kind === 'plan_proposal' && proposedNodes.length > 0 && (
            <ul className="t2-inbox-plan-preview">
              {proposedNodes.slice(0, 5).map((node, idx) => (
                <li key={node.key || idx}>
                  <span className="t2-mono-tag">{node.key || `#${idx + 1}`}</span>
                  <span>{node.title || '子任务'}</span>
                </li>
              ))}
              {proposedNodes.length > 5 && (
                <li className="t2-muted">另有 {proposedNodes.length - 5} 个子线程…</li>
              )}
            </ul>
          )}
        </div>

        <div className="t2-inbox-card-actions">
          {item.kind === 'permission_request' && (
            <>
              <button
                type="button"
                className="primary-button t2-btn"
                disabled={isBusy}
                onClick={() => void handlePermission(item, 'allow_once')}
              >
                仅本次允许
              </button>
              <button
                type="button"
                className="secondary-button t2-btn"
                disabled={isBusy}
                onClick={() => void handlePermission(item, 'allow_turn')}
              >
                本轮允许
              </button>
              <button
                type="button"
                className="secondary-button t2-btn"
                disabled={isBusy}
                onClick={() => void handlePermission(item, 'allow_always')}
              >
                本线程总是允许
              </button>
              <button
                type="button"
                className="secondary-button t2-btn t2-btn-danger is-danger"
                disabled={isBusy}
                onClick={() => void handlePermission(item, 'deny')}
              >
                拒绝
              </button>
            </>
          )}

          {item.kind === 'plan_proposal' && (
            <>
              <button
                type="button"
                className="primary-button t2-btn"
                disabled={isBusy}
                onClick={() => void handleApprovePlan(item)}
              >
                <Play size={13} />
                <span>批准并派发 ({proposedNodes.length})</span>
              </button>
              <button
                type="button"
                className="secondary-button t2-btn"
                onClick={() => onNavigate({ view: 'thread', cwd: item.workspace, threadId: item.threadId })}
              >
                <span>进入查看详情</span>
                <ArrowRight size={13} />
              </button>
            </>
          )}

          {item.kind === 'escalation' && (
            <div className="t2-inbox-reply-box">
              {options.length > 0 && (
                <div className="t2-quick-chips">
                  {options.map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      className="t2-chip"
                      disabled={isBusy}
                      aria-pressed={draft === opt}
                      onClick={() => setReplyDrafts(prev => ({ ...prev, [item.id]: opt }))}
                    >
                      {opt}
                    </button>
                  ))}
                </div>
              )}
              <div className="t2-inbox-reply-row">
                <input
                  className="t2-input"
                  value={draft}
                  placeholder="选择选项或填写决定，确认后继续…"
                  disabled={isBusy}
                  onChange={(e) => setReplyDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))}
                  onCompositionStart={() => { composingRef.current[item.id] = true; }}
                  onCompositionEnd={() => { composingRef.current[item.id] = false; }}
                  onKeyDown={(e) => {
                    if (composingRef.current[item.id] || e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (e.key === 'Enter' && draft.trim()) {
                      e.preventDefault();
                      void handleReplyEscalation(item, draft);
                    }
                  }}
                />
                <button
                  type="button"
                  className="primary-button t2-btn"
                  disabled={isBusy || !draft.trim()}
                  onClick={() => void handleReplyEscalation(item, draft)}
                >
                  <Send size={13} />
                  <span>回复并继续</span>
                </button>
              </div>
            </div>
          )}

          {(item.kind === 'relay_cap' || item.kind === 'interrupted' || item.kind === 'failed') && (
            <>
              <button
                type="button"
                className="primary-button t2-btn"
                disabled={isBusy}
                onClick={() => void handleRetryOrContinue(item)}
              >
                <RefreshCw size={13} />
                <span>{item.kind === 'relay_cap' ? '继续自动接力' : '重新启动'}</span>
              </button>
              <button
                type="button"
                className="secondary-button t2-btn"
                onClick={() => onNavigate({ view: 'thread', cwd: item.workspace, threadId: item.threadId })}
              >
                <span>进入线程</span>
                <ArrowRight size={13} />
              </button>
            </>
          )}
        </div>
      </article>
    );
  }

  function renderReadyCard(item: TeamAttentionReadyItem) {
    return (
      <article
        key={item.threadId}
        className="t2-ready-card"
        role="button"
        tabIndex={0}
        onClick={() => onNavigate({ view: 'thread', cwd: item.workspace, threadId: item.threadId, tab: 'diff' })}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onNavigate({ view: 'thread', cwd: item.workspace, threadId: item.threadId, tab: 'diff' });
          }
        }}
      >
        <div className="t2-ready-main">
          <div className="t2-ready-head">
            {item.avatarId ? (
              <TeamBotAvatar id={item.avatarId} className="t2-avatar-sm" />
            ) : (
              <TeamEngineIcon engineId={item.engineId || 'pi-studio'} size={16} />
            )}
            <span className="t2-seq">#{item.seqNo}</span>
            <strong className="t2-ready-title">{item.title}</strong>
          </div>
          <div className="t2-ready-sub">
            <span>{workspaceLabel(item.workspace)}</span>
            {item.branchName && (
              <span className="t2-branch-pill">
                <GitBranch size={11} />
                <span>{item.branchName}</span>
              </span>
            )}
            {item.verifyStatus === 'passed' && (
              <span className="t2-badge is-success">
                <CheckCircle2 size={11} />
                <span>验证通过</span>
              </span>
            )}
            {item.verifyStatus === 'failed' && (
              <span className="t2-badge is-danger">
                <XCircle size={11} />
                <span>验证失败</span>
              </span>
            )}
            {item.reviewVerdict === 'approved' && (
              <span className="t2-badge is-success">AI 初审通过</span>
            )}
            {item.reviewVerdict === 'changes_requested' && (
              <span className="t2-badge is-warning">AI 建议修改</span>
            )}
            <span>{formatRelativeTime(item.updatedAt)}</span>
          </div>
        </div>
        <div className="t2-ready-right">
          {(item.addedLines > 0 || item.removedLines > 0 || item.changedFiles > 0) && (
            <span className="t2-diff-pill">
              <span className="t2-diff-add">+{item.addedLines}</span>
              <span className="t2-diff-del">-{item.removedLines}</span>
            </span>
          )}
          <span className="secondary-button t2-btn t2-btn-subtle">
            <span>验收变更</span>
            <ArrowRight size={13} />
          </span>
        </div>
      </article>
    );
  }

  return (
    <div className="t2-page t2-inbox-page">
      <header className="t2-page-header">
        <div className="t2-page-header-left">
          <Inbox size={18} />
          <h1>待处理</h1>
          {snapshot && snapshot.counts.total > 0 && (
            <span className="t2-count-pill">{snapshot.counts.total}</span>
          )}
        </div>
        <div className="t2-page-header-right">
          {workspaces.length > 1 && (
            <Select
              label="按项目筛选"
              value={selectedCwd}
              onChange={(val) => setSelectedCwd(val)}
              options={[
                { value: '', label: '全部项目' },
                ...workspaces.map((ws) => ({ value: ws.cwd, label: ws.name || workspaceLabel(ws.cwd) })),
              ]}
            />
          )}
          <button
            type="button"
            className="primary-button t2-btn"
            onClick={() => onNavigate({ view: 'new', ...(defaultNewCwd ? { cwd: defaultNewCwd } : {}) })}
          >
            <Plus size={14} />
            <span>新建协作线程</span>
          </button>
        </div>
      </header>

      <div className="t2-page-body">
        {loading && !snapshot ? (
          <LoadingState>正在加载待处理事项…</LoadingState>
        ) : isEmpty ? (
          <div className="t2-empty-state">
            <div className="t2-empty-icon">
              <CheckCircle2 size={28} />
            </div>
            <h2>全部已清空</h2>
            <p>当前没有待审批的权限、遇阻的线程或待验收的代码变更。</p>
            <div className="t2-empty-actions">
              <button
                type="button"
                className="primary-button t2-btn"
                onClick={() => onNavigate({ view: 'new', ...(defaultNewCwd ? { cwd: defaultNewCwd } : {}) })}
              >
                <Plus size={14} />
                <span>新建协作线程</span>
              </button>
              <button
                type="button"
                className="secondary-button t2-btn"
                onClick={() => onNavigate({ view: 'members' })}
              >
                <Bot size={14} />
                <span>管理 Bot 预设</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="t2-inbox-sections">
            {needsYou.length > 0 && (
              <section className="t2-inbox-section" aria-label="需我拍板">
                <div className="t2-section-title">
                  <h2>需我拍板</h2>
                  <span className="t2-section-count">{needsYou.length}</span>
                </div>
                <div className="t2-inbox-list">
                  {needsYou.map(renderNeedsYouCard)}
                </div>
              </section>
            )}

            {readyForReview.length > 0 && (
              <section className="t2-inbox-section" aria-label="待我验收">
                <div className="t2-section-title">
                  <h2>待我验收</h2>
                  <span className="t2-section-count">{readyForReview.length}</span>
                </div>
                <div className="t2-ready-list">
                  {readyForReview.map(renderReadyCard)}
                </div>
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

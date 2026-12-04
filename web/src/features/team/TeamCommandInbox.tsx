import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Columns3,
  GitBranch,
  Inbox,
  MessagesSquare,
  Play,
  RefreshCw,
  Send,
  Square,
  XCircle,
} from 'lucide-react';
import { errorText } from '../../shared/lib/error-text';
import { LoadingState } from '../../shared/ui/LoadingState';
import { Select } from '../../shared/ui/Select';
import { useToast } from '../../shared/ui/Toast';
import { TeamBotAvatar } from './TeamBotAvatar';
import type { PiWorkspace } from '../../shell/layout/app-types';
import type {
  TeamAttentionSnapshot,
  TeamDagProposalNode,
  TeamTask,
} from '../../types/team';
import { STATUS_LABEL, formatCostUsd } from './team-display';
import { TeamEngineBadge } from './TeamEngineBadge';
import { TeamDagApprovalPreview } from './TeamDagApprovalPreview';
import { describeEscalationDecision, TeamEscalationDecision } from './TeamEscalationDecision';
import { TeamHeroSculpture, TeamWorkspaceShell, type TeamOpsMetric } from './TeamStage';

function workspaceNameOf(cwd: string, workspaces: PiWorkspace[]): string {
  return workspaces.find((ws) => ws.cwd === cwd)?.name || cwd.split(/[/\\]/).filter(Boolean).pop() || cwd;
}

export function TeamCommandInbox({
  workspaces,
  selectedCwd,
  onSelectProject,
  onOpenTask,
  onOpenRoom,
  onOpenBoard,
  onOpenMembers,
}: {
  workspaces: PiWorkspace[];
  selectedCwd?: string;
  onSelectProject: (cwd: string) => void;
  onOpenTask: (cwd: string, taskId: string, openWorkbench?: boolean) => void;
  onOpenRoom: (cwd: string, roomId: string) => void;
  onOpenBoard?: () => void;
  onOpenMembers?: () => void;
}) {
  const toast = useToast();
  const [snapshot, setSnapshot] = useState<TeamAttentionSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState('');
  const requestSeqRef = useRef(0);

  const reload = useCallback(async (silent = false) => {
    const seq = ++requestSeqRef.current;
    if (!silent) setLoading(true);
    setError('');
    try {
      const next = await window.piApi.teamAttention(selectedCwd || undefined);
      if (requestSeqRef.current === seq) {
        setSnapshot(next);
      }
    } catch (cause) {
      if (requestSeqRef.current === seq) {
        setError(errorText(cause));
      }
    } finally {
      if (!silent && requestSeqRef.current === seq) setLoading(false);
    }
  }, [selectedCwd]);

  useEffect(() => {
    void reload(false);
  }, [reload]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsub = window.piApi?.onTeamStateChanged?.((event) => {
      if (event?.streaming) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void reload(true);
      }, 120);
    });
    return () => {
      if (timer) clearTimeout(timer);
      unsub?.();
    };
  }, [reload]);

  const botById = useMemo(
    () => new Map((snapshot?.bots || []).map((b) => [b.id, b])),
    [snapshot?.bots],
  );

  async function handleApproveDag(messageId: string) {
    setBusyId(messageId);
    try {
      const res = await window.piApi.teamApproveDag(messageId);
      toast.success(`已批准 DAG 计划并创建 ${res.tasks.length} 个任务`);
      await reload(true);
    } catch (cause) {
      toast.error(cause);
    } finally {
      setBusyId('');
    }
  }

  async function handleReplyEscalation(messageId: string, replyText: string) {
    const clean = replyText.trim();
    if (!clean) return;
    setBusyId(messageId);
    try {
      const result = await window.piApi.teamReplyEscalation(messageId, { reply: clean, resume: true });
      setReplyDrafts((prev) => ({ ...prev, [messageId]: '' }));
      const payload = result.escalation.payload;
      if (payload?.resumeState === 'failed') toast.error(describeEscalationDecision(payload));
      else toast.success(describeEscalationDecision(payload));
      await reload(true);
    } catch (cause) {
      toast.error(cause);
    } finally {
      setBusyId('');
    }
  }

  async function handleStopTask(task: TeamTask) {
    setBusyId(task.id);
    try {
      await window.piApi.teamStopTask(task.id);
      toast.info(`已停止任务 #${task.seqNo}`);
      await reload(true);
    } catch (cause) {
      toast.error(cause);
    } finally {
      setBusyId('');
    }
  }

  async function handleRetryTask(task: TeamTask) {
    setBusyId(task.id);
    try {
      await window.piApi.teamDispatchTask(task.id);
      toast.success(`已重新派发 #${task.seqNo}`);
      await reload(true);
    } catch (cause) {
      toast.error(cause);
    } finally {
      setBusyId('');
    }
  }

  const projectOptions = [
    { value: '', label: '全部项目' },
    ...workspaces.map((ws) => ({ value: ws.cwd, label: ws.name })),
  ];

  const decisionCount = snapshot?.counts.needsDecision ?? 0;
  const reviewCount = snapshot?.counts.inReview ?? 0;
  const activeCount = snapshot?.counts.active ?? 0;
  const queuedCount = snapshot?.counts.queued ?? 0;
  const totalAttention = decisionCount + reviewCount;
  const completelyIdle = Boolean(
    snapshot && decisionCount === 0 && reviewCount === 0 && activeCount === 0 && queuedCount === 0,
  );

  const opsMetrics: TeamOpsMetric[] = useMemo(() => {
    if (!snapshot) return [];
    const ratio = snapshot.counts.maxConcurrent > 0
      ? Math.round((snapshot.counts.active / snapshot.counts.maxConcurrent) * 100)
      : 0;
    return [
      {
        key: 'active',
        label: '活跃舰队',
        value: (
          <>
            {snapshot.counts.active}
            <small>/ {snapshot.counts.maxConcurrent}</small>
          </>
        ),
        badge: snapshot.counts.queued > 0 ? `排队 ${snapshot.counts.queued}` : '即时响应',
        badgeTone: snapshot.counts.active > 0 ? 'success' : 'neutral',
        progress: ratio,
        sub: snapshot.counts.active > 0 ? '多个官方 CLI 正在隔离 Worktree 并行开发' : '当前所有执行席位空闲待命',
      },
      {
        key: 'decision',
        label: '需我拍板',
        value: decisionCount,
        badge: decisionCount > 0 ? '待处理' : '已清零',
        badgeTone: decisionCount > 0 ? 'warning' : 'neutral',
        wash: decisionCount > 0 ? 'warning' : 'none',
        sub: `DAG 审批 ${snapshot.planApprovals.length} · 遇阻求助 ${snapshot.escalations.length + snapshot.blockedTasks.length}`,
      },
      {
        key: 'review',
        label: '待我验收',
        value: reviewCount,
        badge: reviewCount > 0 ? '可交付' : '无积压',
        badgeTone: reviewCount > 0 ? 'accent' : 'neutral',
        wash: reviewCount > 0 ? 'accent' : 'none',
        sub: `已累计交付完成 ${snapshot.counts.done} 个任务`,
      },
      {
        key: 'cost',
        label: '累计参考成本',
        value: formatCostUsd(snapshot.totalCostUsd),
        badge: `${snapshot.bots.length} 名成员`,
        badgeTone: 'neutral',
        sub: '跨异构 CLI 运行开销统一归集统计',
      },
    ];
  }, [snapshot, decisionCount, reviewCount]);

  return (
    <TeamWorkspaceShell
      art="inbox"
      count={totalAttention}
      opsMetrics={opsMetrics}
      opsAriaLabel="跨项目舰队态势"
      statusPill={
        snapshot ? (
          <span
            className="tm-status-pill"
            data-tone={decisionCount > 0 ? 'warning' : activeCount > 0 ? 'success' : 'neutral'}
          >
            <span className="tm-status-dot" aria-hidden="true" />
            {decisionCount > 0
              ? `${decisionCount} 项待拍板`
              : activeCount > 0
                ? `${activeCount} 个任务运行中`
                : '全舰队平稳待命'}
          </span>
        ) : undefined
      }
      headerExtra={
        <Select
          className="team-project-select"
          label="按项目筛选指挥台"
          value={selectedCwd || ''}
          options={projectOptions}
          onChange={(val) => onSelectProject(val)}
        />
      }
      actions={
        <button type="button" className="secondary-button" onClick={() => void reload(false)}>
          <RefreshCw size={14} aria-hidden="true" />
          刷新态势
        </button>
      }
    >
      {loading && !snapshot && <LoadingState variant="section">正在汇聚跨项目注意力收件箱…</LoadingState>}
      {error && (
        <div className="team-notice" role="alert">
          <span>{error}</span>
          <button type="button" className="secondary-button" onClick={() => void reload(false)}>重试</button>
        </div>
      )}

      {completelyIdle ? (
        <div className="tm-empty-stage">
          <TeamHeroSculpture art="inbox" />
          <h3>指挥台已全部清零，全舰队待命中</h3>
          <p>
            当前没有待审批的 DAG 编排计划、遇阻求助或待验收任务。你可以前往协作看板派发并行任务，或在 AI 成员页配置新的官方 CLI 引擎。
          </p>
          <div className="tm-empty-pillars">
            <div className="tm-empty-pillar">
              <strong>跨项目统一裁决</strong>
              <span>任何 Worktree 中的 CLI 遇阻求助或 Lead 拆解的 DAG 计划都会自动汇聚至此。</span>
            </div>
            <div className="tm-empty-pillar">
              <strong>多端实时同步</strong>
              <span>审批、唤醒与待验收计数同步驱动托盘菜单栏与已配对的手机端指挥台。</span>
            </div>
          </div>
          <div className="tm-empty-actions">
            {onOpenBoard && (
              <button type="button" className="primary-button" onClick={onOpenBoard}>
                <Columns3 size={14} aria-hidden="true" />
                前往协作看板派发任务
              </button>
            )}
            {onOpenMembers && (
              <button type="button" className="secondary-button" onClick={onOpenMembers}>
                管理 AI 成员与官方 CLI
              </button>
            )}
          </div>
        </div>
      ) : snapshot ? (
        <div className="team-inbox-sections">
          {/* Section 1: Needs Decision */}
          <section className="team-inbox-section">
            <header className="team-inbox-section-head">
              <h2>需我拍板</h2>
              <span className="team-column-count">{decisionCount}</span>
            </header>

            {decisionCount === 0 ? (
              <div className="team-inbox-empty">
                <Inbox size={18} aria-hidden="true" />
                <span>当前没有待审批的计划或遇阻求助。</span>
              </div>
            ) : (
              <div className="team-inbox-cards">
                {snapshot.planApprovals.map((item) => {
                  const bot = item.senderBotId ? botById.get(item.senderBotId) : undefined;
                  const nodes = (Array.isArray(item.payload?.nodes) ? item.payload.nodes : []) as TeamDagProposalNode[];
                  return (
                    <article key={item.id} className="team-inbox-card is-plan">
                      <div className="team-inbox-card-head">
                        <span className="team-badge-kind">计划待审批</span>
                        <span className="team-inbox-project">{workspaceNameOf(item.workspace, workspaces)} · {item.roomName}</span>
                        {bot && <span className="team-inbox-bot">{bot.name}</span>}
                        {bot && <TeamEngineBadge engineId={bot.engineId} />}
                      </div>
                      <p className="team-inbox-card-body">{item.content}</p>
                      <TeamDagApprovalPreview nodes={nodes} botById={botById} />
                      <div className="team-inbox-card-actions">
                        <button
                          type="button"
                          className="primary-button"
                          disabled={busyId === item.id}
                          onClick={() => void handleApproveDag(item.id)}
                        >
                          <CheckCircle2 size={14} aria-hidden="true" />
                          批准并创建 {nodes.length} 个任务
                        </button>
                        <button
                          type="button"
                          className="secondary-button"
                          onClick={() => onOpenRoom(item.workspace, item.roomId)}
                        >
                          <MessagesSquare size={14} aria-hidden="true" />
                          在群聊中查看
                        </button>
                      </div>
                    </article>
                  );
                })}

                {snapshot.escalations.map((item) => {
                  const bot = item.senderBotId ? botById.get(item.senderBotId) : undefined;
                  const options = Array.isArray(item.payload?.options)
                    ? item.payload.options.map((o) => String(o)).filter(Boolean)
                    : [];
                  const draft = replyDrafts[item.id] || '';
                  const savedReply = String(item.payload?.reply || '');
                  return (
                    <article key={item.id} className="team-inbox-card is-escalation">
                      <div className="team-inbox-card-head">
                        <span className="team-badge-kind is-warn">遇阻求助</span>
                        <span className="team-inbox-project">{workspaceNameOf(item.workspace, workspaces)} · {item.roomName}</span>
                        {bot && <span className="team-inbox-bot">{bot.name}</span>}
                        {bot && <TeamEngineBadge engineId={bot.engineId} />}
                      </div>
                      <p className="team-inbox-card-body">{item.content}</p>
                      {savedReply && (
                        <TeamEscalationDecision payload={item.payload} busy={busyId === item.id}
                          onRetry={() => void handleReplyEscalation(item.id, savedReply)} />
                      )}
                      {!savedReply && options.length > 0 && (
                        <div className="team-escalation-options">
                          {options.map((opt) => (
                            <button
                              key={opt}
                              type="button"
                              className="secondary-button"
                              disabled={busyId === item.id}
                              onClick={() => void handleReplyEscalation(item.id, opt)}
                            >
                              {opt}
                            </button>
                          ))}
                        </div>
                      )}
                      <div className="team-escalation-reply">
                        {!savedReply && <>
                        <input
                          value={draft}
                          placeholder="输入你的拍板决定，发送后将唤醒 AI 继续执行…"
                          onChange={(e) => setReplyDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && !e.shiftKey) {
                              e.preventDefault();
                              void handleReplyEscalation(item.id, draft);
                            }
                          }}
                        />
                        <button
                          type="button"
                          className="primary-button"
                          disabled={!draft.trim() || busyId === item.id}
                          onClick={() => void handleReplyEscalation(item.id, draft)}
                        >
                          <Send size={13} aria-hidden="true" />
                          回复并继续
                        </button>
                        </>}
                        {item.taskId && (
                          <button
                            type="button"
                            className="secondary-button"
                            onClick={() => onOpenTask(item.workspace, item.taskId, true)}
                          >
                            打开工作台
                          </button>
                        )}
                      </div>
                    </article>
                  );
                })}

                {snapshot.blockedTasks.map((task) => {
                  const bot = task.assigneeBotId ? botById.get(task.assigneeBotId) : undefined;
                  return (
                    <article key={task.id} className="team-inbox-card is-blocked">
                      <div className="team-inbox-card-head">
                        <span className="team-badge-kind is-warn">执行受阻</span>
                        <span className="team-inbox-project">{workspaceNameOf(task.workspace, workspaces)}</span>
                        <span className="team-task-seq">#{task.seqNo}</span>
                      </div>
                      <strong>{task.title}</strong>
                      {task.lastError && (
                        <p className="team-task-error">
                          <AlertCircle size={13} aria-hidden="true" />
                          <span>{task.lastError}</span>
                        </p>
                      )}
                      <div className="team-inbox-card-actions">
                        {bot && (
                          <span className="team-assignee-chip">
                            <TeamBotAvatar id={bot.avatarId} />
                            <span>{bot.name}</span>
                          </span>
                        )}
                        {bot && <TeamEngineBadge engineId={bot.engineId} />}
                        <button
                          type="button"
                          className="primary-button"
                          disabled={busyId === task.id || !task.assigneeBotId}
                          onClick={() => void handleRetryTask(task)}
                        >
                          <Play size={13} aria-hidden="true" />
                          重试派发
                        </button>
                        <button
                          type="button"
                          className="secondary-button"
                          onClick={() => onOpenTask(task.workspace, task.id, true)}
                        >
                          进入工作台
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          {/* Section 2: Ready for Review */}
          <section className="team-inbox-section">
            <header className="team-inbox-section-head">
              <h2>待我验收</h2>
              <span className="team-column-count">{snapshot.inReviewTasks.length}</span>
            </header>

            {snapshot.inReviewTasks.length === 0 ? (
              <div className="team-inbox-empty">
                <CheckCircle2 size={18} aria-hidden="true" />
                <span>暂无等待审阅交付的任务。</span>
              </div>
            ) : (
              <div className="team-inbox-cards">
                {snapshot.inReviewTasks.map((task) => {
                  const bot = task.assigneeBotId ? botById.get(task.assigneeBotId) : undefined;
                  return (
                    <article key={task.id} className="team-inbox-card is-review">
                      <div className="team-inbox-card-head">
                        <span className="team-task-seq">#{task.seqNo}</span>
                        <span className="team-inbox-project">{workspaceNameOf(task.workspace, workspaces)}</span>
                        {task.branchName && (
                          <span className="team-branch-pill">
                            <GitBranch size={11} aria-hidden="true" />
                            {task.branchName}
                          </span>
                        )}
                        {task.verifyStatus === 'passed' && (
                          <span className="team-verify-badge is-passed">
                            <CheckCircle2 size={11} aria-hidden="true" /> 验证通过
                          </span>
                        )}
                        {task.verifyStatus === 'failed' && (
                          <span className="team-verify-badge is-failed">
                            <XCircle size={11} aria-hidden="true" /> 验证失败
                          </span>
                        )}
                      </div>
                      <strong>{task.title}</strong>
                      {task.latestRun?.summary && (
                        <p className="team-inbox-card-body">{task.latestRun.summary}</p>
                      )}
                      <div className="team-inbox-card-actions">
                        {bot && (
                          <span className="team-assignee-chip">
                            <TeamBotAvatar id={bot.avatarId} />
                            <span>{bot.name}</span>
                          </span>
                        )}
                        {bot && <TeamEngineBadge engineId={bot.engineId} />}
                        {task.latestRun && (task.latestRun.addedLines > 0 || task.latestRun.removedLines > 0) && (
                          <span className="team-diff-stat">
                            +{task.latestRun.addedLines} -{task.latestRun.removedLines}
                          </span>
                        )}
                        <button
                          type="button"
                          className="primary-button"
                          onClick={() => onOpenTask(task.workspace, task.id, true)}
                        >
                          打开审阅工作台
                        </button>
                        <button
                          type="button"
                          className="secondary-button"
                          onClick={() => onOpenTask(task.workspace, task.id, false)}
                        >
                          <Columns3 size={13} aria-hidden="true" />
                          查看看板
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          {/* Section 3: Active Fleet */}
          <section className="team-inbox-section">
            <header className="team-inbox-section-head">
              <h2>活跃舰队实况</h2>
              <span className="team-column-count">{snapshot.activeTasks.length + snapshot.queuedTasks.length}</span>
            </header>

            {snapshot.activeTasks.length === 0 && snapshot.queuedTasks.length === 0 ? (
              <div className="team-inbox-empty">
                <span>当前所有 AI 成员空闲待命。</span>
              </div>
            ) : (
              <div className="team-inbox-fleet-grid">
                {[...snapshot.activeTasks, ...snapshot.queuedTasks].map((task) => {
                  const bot = task.assigneeBotId ? botById.get(task.assigneeBotId) : undefined;
                  return (
                    <article key={task.id} className="team-inbox-fleet-card">
                      <div className="team-inbox-card-head">
                        <span className="team-task-seq">#{task.seqNo}</span>
                        <span className={`team-status-pill is-${task.status}`}>{STATUS_LABEL[task.status]}</span>
                        <span className="team-inbox-project">{workspaceNameOf(task.workspace, workspaces)}</span>
                      </div>
                      <strong>{task.title}</strong>
                      <div className="team-inbox-card-actions">
                        {bot && (
                          <span className="team-assignee-chip">
                            <TeamBotAvatar id={bot.avatarId} />
                            <span>{bot.name}</span>
                          </span>
                        )}
                        {bot && <TeamEngineBadge engineId={bot.engineId} />}
                        <button
                          type="button"
                          className="secondary-button"
                          onClick={() => onOpenTask(task.workspace, task.id, true)}
                        >
                          实时追踪
                        </button>
                        {(task.status === 'in_progress' || task.status === 'auto_reviewing') && (
                          <button
                            type="button"
                            className="secondary-button"
                            disabled={busyId === task.id}
                            onClick={() => void handleStopTask(task)}
                          >
                            <Square size={12} aria-hidden="true" />
                            停止
                          </button>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      ) : null}
    </TeamWorkspaceShell>
  );
}

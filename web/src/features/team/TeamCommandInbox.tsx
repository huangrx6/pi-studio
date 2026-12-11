import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronRight,
  GitBranch,
  MessagesSquare,
  RefreshCw,
  RotateCw,
  Send,
  Square,
  Trash2,
  XCircle,
} from 'lucide-react';
import { errorText } from '../../shared/lib/error-text';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { LoadingState } from '../../shared/ui/LoadingState';
import { Select } from '../../shared/ui/Select';
import { useToast } from '../../shared/ui/Toast';
import { TeamBotAvatar } from './TeamBotAvatar';
import type { PiWorkspace } from '../../shell/layout/app-types';
import type {
  TeamAttentionSnapshot,
  TeamBot,
  TeamDagProposalNode,
  TeamTask,
} from '../../types/team';
import { STATUS_LABEL } from './team-display';
import { ENGINE_META, TeamEngineIcon } from './TeamEngineBadge';
import { TeamDagApprovalPreview } from './TeamDagApprovalPreview';
import { describeEscalationDecision, TeamEscalationDecision } from './TeamEscalationDecision';
import { TeamHeroSculpture, TeamWorkspaceShell } from './TeamStage';

function workspaceNameOf(cwd: string, workspaces: PiWorkspace[]): string {
  return workspaces.find((ws) => ws.cwd === cwd)?.name || cwd.split(/[/\\]/).filter(Boolean).pop() || cwd;
}

function InboxBotAvatar({ bot }: { bot?: TeamBot }) {
  const engineMeta = ENGINE_META[bot?.engineId || 'pi-studio'] || ENGINE_META['pi-studio'];
  return (
    <div className="team-inbox-avatar-stack">
      <TeamBotAvatar id={bot?.avatarId} />
      <span className="team-inbox-engine-crest" title={engineMeta.shortName}>
        <TeamEngineIcon engineId={bot?.engineId} size={10} />
      </span>
    </div>
  );
}

export function TeamCommandInbox({
  workspaces,
  selectedCwd,
  onSelectProject,
  onOpenTask,
  onOpenRoom,
  onOpenMembers,
}: {
  workspaces: PiWorkspace[];
  selectedCwd?: string;
  onSelectProject: (cwd: string) => void;
  onOpenTask: (cwd: string, taskId: string, openWorkbench?: boolean) => void;
  onOpenRoom: (cwd: string, roomId: string) => void;
  onOpenMembers?: () => void;
}) {
  const toast = useToast();
  const confirmation = useActionConfirmation();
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
      toast.success(`已批准计划并创建 ${res.tasks.length} 个任务`);
      await reload(true);
    } catch (cause) {
      toast.error(cause);
    } finally {
      setBusyId('');
    }
  }

  async function handleReplyEscalation(
    messageId: string,
    replyText: string,
    optionId?: string,
    extra?: { allowAllTurn?: boolean; persistPermissionMode?: TeamBot['enginePermissionMode'] },
  ) {
    const clean = replyText.trim();
    if (!clean) return;
    setBusyId(messageId);
    try {
      const result = await window.piApi.teamReplyEscalation(messageId, {
        reply: clean,
        resume: true,
        ...(optionId ? { optionId } : {}),
        ...(extra?.allowAllTurn ? { allowAllTurn: true } : {}),
        ...(extra?.persistPermissionMode ? { persistPermissionMode: extra.persistPermissionMode } : {}),
      });
      setReplyDrafts((prev) => ({ ...prev, [messageId]: '' }));
      const payload = result.escalation.payload;
      if (payload?.resumeState === 'failed') toast.error(describeEscalationDecision(payload));
      else if (extra?.persistPermissionMode) toast.success('已放行，并将该 Bot 切换为自动放行');
      else if (extra?.allowAllTurn) toast.success('已放行，本轮后续操作将自动允许');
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

  async function handleDeleteTask(task: TeamTask) {
    const confirmed = await confirmation.confirm({
      title: `删除任务 #${task.seqNo}？`,
      description: `将永久删除「${task.title}」及其隔离工作树与未合并改动，无法恢复。`,
      confirmLabel: '删除任务',
      tone: 'danger',
    });
    if (!confirmed) return;
    setBusyId(task.id);
    try {
      await window.piApi.teamDeleteTask(task.id);
      toast.success(`已删除任务 #${task.seqNo}`);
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
  const activeTasks = useMemo(
    () => (snapshot ? [...snapshot.activeTasks, ...snapshot.queuedTasks] : []),
    [snapshot],
  );
  const completelyIdle = Boolean(
    snapshot && decisionCount === 0 && reviewCount === 0 && activeTasks.length === 0,
  );

  return (
    <TeamWorkspaceShell
      art="inbox"
      headerExtra={
        <Select
          className="team-project-select"
          label="按项目筛选待处理"
          value={selectedCwd || ''}
          options={projectOptions}
          onChange={(val) => onSelectProject(val)}
        />
      }
      actions={
        <button type="button" className="secondary-button" onClick={() => void reload(false)}>
          <RefreshCw size={14} aria-hidden="true" />
          刷新
        </button>
      }
    >
      {loading && !snapshot && <LoadingState variant="section">正在加载待处理事项…</LoadingState>}
      {error && (
        <div className="team-notice" role="alert">
          <span>{error}</span>
          <button type="button" className="secondary-button" onClick={() => void reload(false)}>重试</button>
        </div>
      )}

      {completelyIdle ? (
        <div className="tm-empty-stage">
          <TeamHeroSculpture art="inbox" />
          <h3>暂无待处理事项</h3>
          <p>当前没有待审批、权限确认、提问或待验收的改动，点左侧任意项目即可直接开始协作。</p>
          <div className="tm-empty-actions">
            {(selectedCwd || workspaces[0]?.cwd) && (
              <button
                type="button"
                className="primary-button"
                onClick={() => onOpenRoom(selectedCwd || workspaces[0].cwd, '')}
              >
                <MessagesSquare size={14} aria-hidden="true" />
                进入项目协作
              </button>
            )}
            {onOpenMembers && (
              <button type="button" className="secondary-button" onClick={onOpenMembers}>
                Team Bots
              </button>
            )}
          </div>
        </div>
      ) : snapshot ? (
        <div className="team-inbox-sections">
          {decisionCount > 0 && (
            <section className="team-inbox-section">
              <header className="team-inbox-section-head">
                <h2>需我拍板</h2>
              </header>

              <div className="team-inbox-list">
                {snapshot.planApprovals.map((item) => {
                  const bot = item.senderBotId ? botById.get(item.senderBotId) : undefined;
                  const engineName = (ENGINE_META[bot?.engineId || 'pi-studio'] || ENGINE_META['pi-studio']).shortName;
                  const nodes = (Array.isArray(item.payload?.nodes) ? item.payload.nodes : []) as TeamDagProposalNode[];
                  return (
                    <article key={item.id} className="team-inbox-row is-rich">
                      <InboxBotAvatar bot={bot} />
                      <div className="team-inbox-row-main">
                        <div className="team-inbox-row-top">
                          <strong className="team-inbox-row-title">{item.content}</strong>
                          <span className="team-badge-kind">计划待审批</span>
                        </div>
                        <div className="team-inbox-row-sub">
                          <span>{workspaceNameOf(item.workspace, workspaces)} · {item.roomName}</span>
                          {bot && <span>· {bot.name} ({engineName})</span>}
                        </div>
                        <TeamDagApprovalPreview nodes={nodes} botById={botById} />
                        <div className="team-inbox-row-inline-actions">
                          <button
                            type="button"
                            className="secondary-button"
                            onClick={() => onOpenRoom(item.workspace, item.roomId)}
                          >
                            <MessagesSquare size={13} aria-hidden="true" />
                            去群聊查看
                          </button>
                          <button
                            type="button"
                            className="primary-button"
                            disabled={busyId === item.id}
                            onClick={() => void handleApproveDag(item.id)}
                          >
                            <CheckCircle2 size={13} aria-hidden="true" />
                            批准并创建 {nodes.length} 个任务
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}

                {snapshot.escalations.map((item) => {
                  const bot = item.senderBotId ? botById.get(item.senderBotId) : undefined;
                  const engineName = (ENGINE_META[bot?.engineId || 'pi-studio'] || ENGINE_META['pi-studio']).shortName;
                  const isAcpPermission = item.payload?.kind === 'acp_permission';
                  const acpOptions = Array.isArray(item.payload?.acpOptions)
                    ? (item.payload.acpOptions as Array<{ optionId: string; name: string; kind?: string }>)
                    : [];
                  const options = Array.isArray(item.payload?.options)
                    ? item.payload.options.map((o) => String(o)).filter(Boolean)
                    : [];
                  const draft = replyDrafts[item.id] || '';
                  const savedReply = String(item.payload?.reply || '');
                  return (
                    <article key={item.id} className="team-inbox-row is-rich">
                      <InboxBotAvatar bot={bot} />
                      <div className="team-inbox-row-main">
                        <div className="team-inbox-row-top">
                          <strong className="team-inbox-row-title">{item.content}</strong>
                          <span className="team-badge-kind is-warn">{isAcpPermission ? '权限确认' : '遇阻求助'}</span>
                        </div>
                        <div className="team-inbox-row-sub">
                          <span>{workspaceNameOf(item.workspace, workspaces)} · {item.roomName}</span>
                          {bot && <span>· {bot.name} ({engineName})</span>}
                        </div>
                        {savedReply && (
                          <TeamEscalationDecision
                            payload={item.payload}
                            busy={busyId === item.id}
                            onRetry={() => void handleReplyEscalation(item.id, savedReply)}
                          />
                        )}
                        {!savedReply && isAcpPermission && acpOptions.length > 0 && (
                          <div className="team-escalation-options">
                            {acpOptions.map((opt) => (
                              <button
                                key={opt.optionId}
                                type="button"
                                className={opt.kind?.startsWith('allow') ? 'primary-button' : 'secondary-button'}
                                disabled={busyId === item.id}
                                onClick={() => void handleReplyEscalation(item.id, opt.name, opt.optionId)}
                              >
                                {opt.name}
                              </button>
                            ))}
                            {(() => {
                              const allowOpt = acpOptions.find((o) => o.kind?.startsWith('allow')) || acpOptions[0];
                              if (!allowOpt) return null;
                              return (
                                <>
                                  <button
                                    type="button"
                                    className="secondary-button"
                                    disabled={busyId === item.id}
                                    onClick={() => void handleReplyEscalation(item.id, allowOpt.name, allowOpt.optionId, { allowAllTurn: true })}
                                  >
                                    本轮全部允许
                                  </button>
                                  <button
                                    type="button"
                                    className="secondary-button"
                                    disabled={busyId === item.id}
                                    onClick={() => void handleReplyEscalation(item.id, allowOpt.name, allowOpt.optionId, {
                                      allowAllTurn: true,
                                      persistPermissionMode: 'full_auto',
                                    })}
                                  >
                                    始终自动放行
                                  </button>
                                </>
                              );
                            })()}
                          </div>
                        )}
                        {!savedReply && !isAcpPermission && options.length > 0 && (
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
                          {!savedReply && !(isAcpPermission && acpOptions.length > 0) && (
                            <>
                              <input
                                value={draft}
                                placeholder="输入拍板决定，发送后继续执行…"
                                onChange={(e) => setReplyDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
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
                            </>
                          )}
                          {item.taskId && (
                            <button
                              type="button"
                              className="secondary-button"
                              onClick={() => onOpenTask(item.workspace, item.taskId, true)}
                            >
                              查看详情
                            </button>
                          )}
                        </div>
                      </div>
                    </article>
                  );
                })}

                {snapshot.blockedTasks.map((task) => {
                  const bot = task.assigneeBotId ? botById.get(task.assigneeBotId) : undefined;
                  const engineName = (ENGINE_META[bot?.engineId || 'pi-studio'] || ENGINE_META['pi-studio']).shortName;
                  return (
                    <article
                      key={task.id}
                      role="button"
                      tabIndex={0}
                      className="team-inbox-row is-clickable"
                      onClick={() => onOpenTask(task.workspace, task.id, true)}
                      onKeyDown={(e) => {
                        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                          e.preventDefault();
                          onOpenTask(task.workspace, task.id, true);
                        }
                      }}
                    >
                      <InboxBotAvatar bot={bot} />
                      <div className="team-inbox-row-main">
                        <div className="team-inbox-row-top">
                          <strong className="team-inbox-row-title">{task.title}</strong>
                          <span className="team-badge-kind is-warn">执行受阻</span>
                          <span className="team-inbox-row-origin">
                            {workspaceNameOf(task.workspace, workspaces)} · #{task.seqNo}
                          </span>
                        </div>
                        <div className="team-inbox-row-sub">
                          {task.lastError && (
                            <span className="team-inbox-row-error">
                              <AlertCircle size={13} aria-hidden="true" />
                              <span>{task.lastError}</span>
                            </span>
                          )}
                          {bot && (
                            <span className="team-inbox-row-actor">
                              {task.lastError ? '· ' : ''}{bot.name} · {engineName}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="team-inbox-row-actions">
                        <button
                          type="button"
                          className="team-inbox-action-btn"
                          disabled={busyId === task.id || !task.assigneeBotId}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleRetryTask(task);
                          }}
                        >
                          <RotateCw size={12} aria-hidden="true" />
                          <span>重试</span>
                        </button>
                        <button
                          type="button"
                          className="team-inbox-icon-btn is-danger"
                          disabled={busyId === task.id}
                          title="删除任务"
                          aria-label={`删除任务 #${task.seqNo}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleDeleteTask(task);
                          }}
                        >
                          <Trash2 size={13} aria-hidden="true" />
                        </button>
                        <ChevronRight size={15} className="team-inbox-row-chevron" aria-hidden="true" />
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          )}

          {reviewCount > 0 && (
            <section className="team-inbox-section">
              <header className="team-inbox-section-head">
                <h2>待我验收</h2>
              </header>

              <div className="team-inbox-list">
                {snapshot.inReviewTasks.map((task) => {
                  const bot = task.assigneeBotId ? botById.get(task.assigneeBotId) : undefined;
                  const engineName = (ENGINE_META[bot?.engineId || 'pi-studio'] || ENGINE_META['pi-studio']).shortName;
                  return (
                    <article
                      key={task.id}
                      role="button"
                      tabIndex={0}
                      className="team-inbox-row is-clickable"
                      onClick={() => onOpenTask(task.workspace, task.id, true)}
                      onKeyDown={(e) => {
                        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                          e.preventDefault();
                          onOpenTask(task.workspace, task.id, true);
                        }
                      }}
                    >
                      <InboxBotAvatar bot={bot} />
                      <div className="team-inbox-row-main">
                        <div className="team-inbox-row-top">
                          <strong className="team-inbox-row-title">{task.title}</strong>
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
                          <span className="team-inbox-row-origin">
                            {workspaceNameOf(task.workspace, workspaces)} · #{task.seqNo}
                          </span>
                        </div>
                        <div className="team-inbox-row-sub">
                          {bot && <span>{bot.name} · {engineName}</span>}
                          {task.branchName && (
                            <span className="team-inbox-row-branch">
                              <GitBranch size={11} aria-hidden="true" />
                              {task.branchName}
                            </span>
                          )}
                          {task.latestRun && (task.latestRun.addedLines > 0 || task.latestRun.removedLines > 0) && (
                            <span className="team-diff-stat">
                              +{task.latestRun.addedLines} -{task.latestRun.removedLines}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="team-inbox-row-actions">
                        <span className="team-inbox-action-label">去验收</span>
                        <button
                          type="button"
                          className="team-inbox-icon-btn is-danger"
                          disabled={busyId === task.id}
                          title="删除任务"
                          aria-label={`删除任务 #${task.seqNo}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleDeleteTask(task);
                          }}
                        >
                          <Trash2 size={13} aria-hidden="true" />
                        </button>
                        <ChevronRight size={15} className="team-inbox-row-chevron" aria-hidden="true" />
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          )}

          {activeTasks.length > 0 && (
            <section className="team-inbox-section">
              <header className="team-inbox-section-head">
                <h2>进行中</h2>
              </header>

              <div className="team-inbox-list">
                {activeTasks.map((task) => {
                  const bot = task.assigneeBotId ? botById.get(task.assigneeBotId) : undefined;
                  const engineName = (ENGINE_META[bot?.engineId || 'pi-studio'] || ENGINE_META['pi-studio']).shortName;
                  return (
                    <article
                      key={task.id}
                      role="button"
                      tabIndex={0}
                      className="team-inbox-row is-clickable"
                      onClick={() => onOpenTask(task.workspace, task.id, true)}
                      onKeyDown={(e) => {
                        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                          e.preventDefault();
                          onOpenTask(task.workspace, task.id, true);
                        }
                      }}
                    >
                      <InboxBotAvatar bot={bot} />
                      <div className="team-inbox-row-main">
                        <div className="team-inbox-row-top">
                          <strong className="team-inbox-row-title">{task.title}</strong>
                          <span className={`team-status-pill is-${task.status}`}>{STATUS_LABEL[task.status]}</span>
                          <span className="team-inbox-row-origin">
                            {workspaceNameOf(task.workspace, workspaces)} · #{task.seqNo}
                          </span>
                        </div>
                        <div className="team-inbox-row-sub">
                          {bot && <span>{bot.name} · {engineName}</span>}
                        </div>
                      </div>
                      <div className="team-inbox-row-actions">
                        {(task.status === 'in_progress' || task.status === 'auto_reviewing') && (
                          <button
                            type="button"
                            className="team-inbox-action-btn is-danger"
                            disabled={busyId === task.id}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleStopTask(task);
                            }}
                          >
                            <Square size={11} aria-hidden="true" />
                            <span>停止</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className="team-inbox-icon-btn is-danger"
                          disabled={busyId === task.id}
                          title="删除任务"
                          aria-label={`删除任务 #${task.seqNo}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleDeleteTask(task);
                          }}
                        >
                          <Trash2 size={13} aria-hidden="true" />
                        </button>
                        <ChevronRight size={15} className="team-inbox-row-chevron" aria-hidden="true" />
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      ) : null}
      {confirmation.dialog}
    </TeamWorkspaceShell>
  );
}

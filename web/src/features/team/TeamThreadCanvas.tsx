import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Database,
  FileCode2,
  GitBranch,
  GitMerge,
  MessageSquare,
  Mic,
  MicOff,
  MoreHorizontal,
  PanelRight,
  Pencil,
  Play,
  RefreshCw,
  Send,
  ShieldAlert,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Undo2,
  Workflow,
  XCircle,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import type {
  TeamBot,
  TeamDeliveryMode,
  TeamMergeConflictReport,
  TeamPermissionDecision,
  TeamRoute,
  TeamThread,
  TeamThreadDetail,
  TeamThreadDiff,
  TeamThreadEvent,
  TeamThreadTab,
  WorktreeSetupStatus,
} from '../../types/team';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { JumpToLatestButton } from '../../shared/ui/JumpToLatestButton';
import { LiveIndicatorGlyph } from '../../shared/ui/LiveIndicatorGlyph';
import { LoadingState } from '../../shared/ui/LoadingState';
import { useToast } from '../../shared/ui/Toast';
import { Markdown } from '../../shared/markdown/Markdown';
import { errorText } from '../../shared/lib/error-text';
import { useDictation } from '../speech/DictationProvider';
import { TeamBotAvatar } from './TeamBotAvatar';
import { ENGINE_META, TeamEngineIcon } from './TeamEngineBadge';
import { TeamMergeConflictModal } from './TeamMergeConflictModal';
import { TeamRaceCompareView } from './TeamRaceCompareView';
import { TeamThreadDiffView } from './TeamThreadDiffView';
import { TeamThreadInspector } from './TeamThreadInspector';
import { TeamThreadTerminal } from './TeamThreadTerminal';
import { TeamWorkstreamBlock, type RoomToolCallItem, type RoomTraceStep } from './TeamTraceBlocks';
import {
  copyTeamText,
  DELIVERY_LABEL,
  DISPLAY_STATE_LABEL,
  formatRelativeTime,
  SUBSTATE_LABEL,
} from './team-display';

type TraceToolItem = {
  id: string;
  name: string;
  summary: string;
  status?: 'running' | 'done' | 'error';
  output?: string;
};

export function TeamThreadCanvas({
  cwd,
  threadId,
  initialTab = 'chat',
  onNavigate,
}: {
  cwd: string;
  threadId: string;
  initialTab?: TeamThreadTab;
  onNavigate: (route: TeamRoute) => void;
}) {
  const toast = useToast();
  const dictation = useDictation();
  const confirmation = useActionConfirmation();

  const [detail, setDetail] = useState<TeamThreadDetail | null>(null);
  const [parentThread, setParentThread] = useState<TeamThread | null>(null);
  const [botsById, setBotsById] = useState<Record<string, TeamBot>>({});
  const [diff, setDiff] = useState<TeamThreadDiff | null>(null);
  const [worktreeSetup, setWorktreeSetup] = useState<WorktreeSetupStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [diffLoading, setDiffLoading] = useState(false);
  const [activeTab, setActiveTab] = useState<TeamThreadTab>(initialTab);
  const [selectedDiffFile, setSelectedDiffFile] = useState('');
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [deliveryMode, setDeliveryMode] = useState<TeamDeliveryMode>('merge');
  const [deliveryMenuOpen, setDeliveryMenuOpen] = useState(false);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');
  const [inputText, setInputText] = useState('');
  const [sending, setSending] = useState(false);
  const [busyAction, setBusyAction] = useState('');
  const [escalationDrafts, setEscalationDrafts] = useState<Record<string, string>>({});
  const [conflictReport, setConflictReport] = useState<TeamMergeConflictReport | null>(null);
  const [pinnedToBottom, setPinnedToBottom] = useState(true);

  const feedRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const inputComposingRef = useRef(false);
  const renameComposingRef = useRef(false);
  const escComposingRef = useRef<Record<string, boolean>>({});
  const deliveryRef = useRef<HTMLDivElement | null>(null);
  const overflowRef = useRef<HTMLDivElement | null>(null);
  const diffTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab, threadId]);

  const loadDetail = useCallback(async (silent = false) => {
    if (!window.piApi?.teamThreadGet) return;
    if (!silent) setLoading(true);
    try {
      const next = await window.piApi.teamThreadGet(threadId);
      setDetail(next);
      if (next?.defaultDelivery) {
        setDeliveryMode(next.defaultDelivery);
      }
      if (next?.thread?.parentThreadId) {
        const parentDetail = await window.piApi.teamThreadGet(next.thread.parentThreadId).catch(() => null);
        setParentThread(parentDetail?.thread || null);
      } else {
        setParentThread(null);
      }
    } catch (cause) {
      if (!silent) toast.error(errorText(cause));
    } finally {
      setLoading(false);
    }
  }, [threadId, toast]);

  const loadDiff = useCallback(async (silent = false) => {
    if (!window.piApi?.teamThreadDiff) return;
    if (!silent) setDiffLoading(true);
    try {
      const next = await window.piApi.teamThreadDiff(threadId);
      setDiff(next);
    } catch {
      // Keep previous diff on transient refresh failure.
    } finally {
      setDiffLoading(false);
    }
  }, [threadId]);

  const loadMetaResources = useCallback(async () => {
    try {
      const [bots, setup] = await Promise.all([
        window.piApi.teamBotsList ? window.piApi.teamBotsList() : Promise.resolve([]),
        window.piApi.teamWorktreeSetupStatus ? window.piApi.teamWorktreeSetupStatus(cwd) : Promise.resolve(null),
      ]);
      const map: Record<string, TeamBot> = {};
      for (const b of bots || []) map[b.id] = b;
      setBotsById(map);
      setWorktreeSetup(setup);
    } catch {
      // Ignore startup errors.
    }
  }, [cwd]);

  useEffect(() => {
    setDetail(null);
    setDiff(null);
    setSelectedDiffFile('');
    void loadDetail(false);
    void loadDiff(false);
    void loadMetaResources();
  }, [threadId, loadDetail, loadDiff, loadMetaResources]);

  // Live subscription to backend state changes
  useEffect(() => {
    const off = window.piApi?.onTeamStateChanged?.((event) => {
      const relevant = !event?.id
        || event.id === threadId
        || event.kind === 'blackboard'
        || event.workspace === cwd;
      if (!relevant) return;
      void loadDetail(true);
      if (!event?.streaming) {
        if (diffTimerRef.current) window.clearTimeout(diffTimerRef.current);
        diffTimerRef.current = window.setTimeout(() => {
          void loadDiff(true);
        }, 350);
      }
    });
    return () => {
      off?.();
      if (diffTimerRef.current) window.clearTimeout(diffTimerRef.current);
    };
  }, [threadId, cwd, loadDetail, loadDiff]);

  // Close menus on outside click
  useEffect(() => {
    if (!deliveryMenuOpen && !overflowOpen) return;
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (deliveryMenuOpen && deliveryRef.current && !deliveryRef.current.contains(target)) {
        setDeliveryMenuOpen(false);
      }
      if (overflowOpen && overflowRef.current && !overflowRef.current.contains(target)) {
        setOverflowOpen(false);
      }
    };
    window.addEventListener('pointerdown', onDown);
    return () => window.removeEventListener('pointerdown', onDown);
  }, [deliveryMenuOpen, overflowOpen]);

  const thread = detail?.thread || null;
  const events = detail?.events || [];
  const children = detail?.children || [];
  const blackboard = detail?.blackboard || [];

  // Auto-scroll chat feed when pinned to bottom
  const lastEventSig = events.length > 0
    ? `${events[events.length - 1].id}:${events[events.length - 1].content.length}`
    : '';
  useEffect(() => {
    if (activeTab !== 'chat' || !pinnedToBottom) return;
    const el = feedRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [activeTab, pinnedToBottom, lastEventSig]);

  function handleFeedScroll() {
    const el = feedRef.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    setPinnedToBottom(dist < 64);
  }

  function jumpToLatest() {
    const el = feedRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    setPinnedToBottom(true);
  }

  function switchTab(next: TeamThreadTab) {
    setActiveTab(next);
    if (next === 'diff') void loadDiff(true);
    onNavigate({ view: 'thread', cwd, threadId, tab: next });
  }

  async function handleCommitRename() {
    setRenaming(false);
    const nextTitle = renameDraft.trim();
    if (!thread || !nextTitle || nextTitle === thread.title) return;
    try {
      await window.piApi.teamThreadUpdate(thread.id, { title: nextTitle });
      await loadDetail(true);
    } catch (cause) {
      toast.error(errorText(cause));
    }
  }

  async function handleSendMessage() {
    const text = inputText.trim();
    if (!text || !thread || sending) return;
    setSending(true);
    try {
      await window.piApi.teamThreadSend(thread.id, { content: text });
      setInputText('');
      setPinnedToBottom(true);
      await loadDetail(true);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setSending(false);
    }
  }

  async function handleStop() {
    if (!thread) return;
    setBusyAction('stop');
    try {
      await window.piApi.teamThreadStop(thread.id);
      toast.info('已停止线程执行');
      await loadDetail(true);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusyAction('');
    }
  }

  async function handleVerify() {
    if (!thread || busyAction) return;
    setBusyAction('verify');
    try {
      const res = await window.piApi.teamThreadVerify(thread.id);
      if (res.ok) toast.success('验证命令执行通过');
      else toast.error(`验证失败（退出码 ${res.summary.exitCode}）`);
      await loadDetail(true);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusyAction('');
    }
  }

  async function handleAutoReview() {
    if (!thread || busyAction) return;
    setBusyAction('review');
    try {
      await window.piApi.teamThreadReview(thread.id);
      toast.success('AI 代码初审已完成');
      await loadDetail(true);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusyAction('');
    }
  }

  async function handleDeliver(mode: TeamDeliveryMode) {
    if (!thread || busyAction) return;
    setDeliveryMenuOpen(false);
    const ok = await confirmation.confirm({
      title: `确认执行「${DELIVERY_LABEL[mode]}」？`,
      description: mode === 'merge'
        ? `将分支 ${thread.branchName || ''} 的改动 Squash 合并到 ${thread.baseBranch || '当前主分支'}。`
        : mode === 'apply'
          ? '将当前 Worktree 的改动以未提交补丁形式应用到主工作目录。'
          : '将分支推送到远端并生成 Pull Request 说明。',
      confirmLabel: DELIVERY_LABEL[mode],
      kind: 'save',
    });
    if (!ok) return;

    setBusyAction('deliver');
    try {
      if (mode === 'merge' && thread.worktreeId) {
        const check = await window.piApi.teamThreadMergeConflicts(thread.id);
        if (check?.conflicts?.length) {
          setConflictReport(check);
          setBusyAction('');
          return;
        }
      }
      const res = await window.piApi.teamThreadDeliver(thread.id, { mode });
      toast.success(`已成功${DELIVERY_LABEL[res.mode]}（${res.changedFiles} 个文件）`);
      await Promise.all([loadDetail(true), loadDiff(true)]);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusyAction('');
    }
  }

  async function handleApplyConflictResolution(resolvedFiles: Record<string, string>) {
    if (!thread) return;
    setBusyAction('deliver');
    try {
      await window.piApi.teamThreadDeliver(thread.id, { mode: 'merge', resolvedFiles });
      setConflictReport(null);
      toast.success('已解决冲突并合并到主分支');
      await Promise.all([loadDetail(true), loadDiff(true)]);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusyAction('');
    }
  }

  async function handleDiscardWorktree() {
    if (!thread) return;
    setOverflowOpen(false);
    const ok = await confirmation.confirm({
      title: '放弃 Worktree 全部未交付改动？',
      description: '将删除当前线程的隔离 Worktree 与临时分支，未合并的代码修改将无法恢复。',
      confirmLabel: '放弃改动',
      tone: 'danger',
      kind: 'discard',
    });
    if (!ok) return;
    setBusyAction('discard');
    try {
      await window.piApi.teamThreadDiscardWorktree(thread.id);
      toast.info('已清理 Worktree');
      await Promise.all([loadDetail(true), loadDiff(true)]);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusyAction('');
    }
  }

  async function handleArchive() {
    if (!thread) return;
    setOverflowOpen(false);
    try {
      await window.piApi.teamThreadArchive(thread.id);
      toast.info('已归档此线程');
      await loadDetail(true);
    } catch (cause) {
      toast.error(errorText(cause));
    }
  }

  async function handleDelete() {
    if (!thread) return;
    setOverflowOpen(false);
    const ok = await confirmation.confirm({
      title: `永久删除线程「${thread.title}」？`,
      description: '将终止所有关联进程并删除线程记录、子线程、隔离 Worktree 及共享黑板产物。',
      confirmLabel: '确认删除',
      tone: 'danger',
      kind: 'delete',
    });
    if (!ok) return;
    try {
      await window.piApi.teamThreadDelete(thread.id);
      toast.success('已删除线程');
      onNavigate(parentThread
        ? { view: 'thread', cwd, threadId: parentThread.id }
        : { view: 'inbox' });
    } catch (cause) {
      toast.error(errorText(cause));
    }
  }

  async function handleResolvePermission(eventId: string, decision: TeamPermissionDecision) {
    if (!thread) return;
    setBusyAction(eventId);
    try {
      await window.piApi.teamThreadResolvePermission(thread.id, eventId, decision);
      await loadDetail(true);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusyAction('');
    }
  }

  async function handleApprovePlan(eventId: string) {
    if (!thread) return;
    setBusyAction(eventId);
    try {
      await window.piApi.teamThreadApprovePlan(thread.id, eventId);
      toast.success('已批准方案并派发子线程');
      await loadDetail(true);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusyAction('');
    }
  }

  async function handleReplyEscalation(eventId: string, replyText: string) {
    const clean = replyText.trim();
    if (!thread || !clean) return;
    setBusyAction(eventId);
    try {
      await window.piApi.teamThreadReplyEscalation(thread.id, eventId, { reply: clean, resume: true });
      setEscalationDrafts((prev) => {
        const next = { ...prev };
        delete next[eventId];
        return next;
      });
      await loadDetail(true);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusyAction('');
    }
  }

  const currentBot = thread?.botPresetId ? botsById[thread.botPresetId] : undefined;
  const isRunning = thread?.displayState === 'running';
  const totalAdded = diff?.totalAdded ?? thread?.addedLines ?? 0;
  const totalRemoved = diff?.totalRemoved ?? thread?.removedLines ?? 0;
  const hasDiffChanges = (diff?.changedFiles ?? thread?.changedFiles ?? 0) > 0 || totalAdded > 0 || totalRemoved > 0;
  const dictationBusy = Boolean(dictation?.isActive);

  const visibleEvents = useMemo(() => events.filter((ev) => {
    if (ev.kind === 'permission_request' && ev.resolved && ev.payload?.hiddenAfterAllow) {
      return false;
    }
    return true;
  }), [events]);

  function renderEvent(ev: TeamThreadEvent) {
    const payload = ev.payload || {};

    if (ev.kind === 'user_message') {
      return (
        <div key={ev.id} className="t2-msg t2-msg-user">
          <div className="t2-msg-user-bubble">
            <Markdown>{ev.content}</Markdown>
          </div>
          <span className="t2-msg-time">{formatRelativeTime(ev.createdAt)}</span>
        </div>
      );
    }

    if (ev.kind === 'agent_turn') {
      const streaming = Boolean(payload.streaming);
      const thinking = typeof payload.thinking === 'string' ? payload.thinking : '';
      const steps = Array.isArray(payload.steps) ? (payload.steps as RoomTraceStep[]) : undefined;
      const rawToolCalls = Array.isArray(payload.toolCalls) ? (payload.toolCalls as TraceToolItem[]) : [];
      const toolCalls: RoomToolCallItem[] = rawToolCalls.map((item) => ({
        id: item.id,
        name: item.name,
        summary: item.summary,
        output: item.output,
        status: item.status === 'done' ? 'completed' : item.status === 'error' ? 'failed' : 'running',
      }));
      const hasTrace = Boolean(thinking || toolCalls.length > 0 || (steps && steps.length > 0));
      const engineName = ENGINE_META[thread?.engineId || 'pi-studio']?.shortName || thread?.engineId || 'Agent';

      return (
        <div key={ev.id} className="t2-msg t2-msg-agent">
          <div className="t2-msg-agent-head">
            {currentBot?.avatarId ? (
              <TeamBotAvatar id={currentBot.avatarId} className="t2-avatar-sm" />
            ) : (
              <TeamEngineIcon engineId={thread?.engineId || 'pi-studio'} size={18} />
            )}
            <strong>{currentBot?.name || engineName}</strong>
            {streaming ? (
              <span className="t2-badge is-accent">
                <LiveIndicatorGlyph />
                <span>生成中</span>
              </span>
            ) : (
              <span className="t2-msg-time">{formatRelativeTime(ev.createdAt)}</span>
            )}
          </div>

          <div className="t2-msg-agent-body">
            {hasTrace && (
              <TeamWorkstreamBlock
                steps={steps}
                thinking={thinking}
                toolCalls={toolCalls}
                isStreaming={streaming}
                hasText={Boolean(ev.content.trim())}
                cwd={cwd}
              />
            )}
            {ev.content.trim() ? (
              <div className="t2-msg-markdown">
                <Markdown streaming={streaming}>{ev.content}</Markdown>
              </div>
            ) : streaming && !hasTrace ? (
              <div className="t2-msg-thinking-placeholder">正在思考并准备执行…</div>
            ) : null}
          </div>
        </div>
      );
    }

    if (ev.kind === 'plan_proposal') {
      const nodes = Array.isArray(payload.nodes)
        ? (payload.nodes as Array<{
          key?: string;
          title?: string;
          description?: string;
          engineId?: string;
          dependsOnKeys?: string[];
          inputKeys?: string[];
        }>)
        : [];
      return (
        <div key={ev.id} className={`t2-event-card is-accent${ev.resolved ? ' is-resolved' : ''}`}>
          <div className="t2-event-card-head">
            <Workflow size={14} />
            <strong>多子线程执行方案</strong>
            <span className="t2-count-pill">{nodes.length} 个子线程</span>
            {ev.resolved && <span className="t2-badge is-success">已批准派发</span>}
          </div>
          {ev.content && <p className="t2-event-card-desc">{ev.content}</p>}
          <ol className="t2-plan-nodes">
            {nodes.map((node, idx) => (
              <li key={node.key || idx} className="t2-plan-node">
                <div className="t2-plan-node-top">
                  <span className="t2-mono-tag">{node.key || `step-${idx + 1}`}</span>
                  <strong>{node.title || '子任务'}</strong>
                  {node.engineId && (
                    <span className="t2-muted">
                      {ENGINE_META[node.engineId]?.shortName || node.engineId}
                    </span>
                  )}
                </div>
                {node.description && <p className="t2-plan-node-desc">{node.description}</p>}
                {((node.dependsOnKeys && node.dependsOnKeys.length > 0) || (node.inputKeys && node.inputKeys.length > 0)) && (
                  <div className="t2-plan-node-meta">
                    {node.dependsOnKeys && node.dependsOnKeys.length > 0 && (
                      <span>依赖：{node.dependsOnKeys.join(', ')}</span>
                    )}
                    {node.inputKeys && node.inputKeys.length > 0 && (
                      <span>订阅黑板：{node.inputKeys.join(', ')}</span>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ol>
          {!ev.resolved && (
            <div className="t2-event-card-actions">
              <button
                type="button"
                className="t2-btn t2-btn-primary"
                disabled={busyAction === ev.id}
                onClick={() => void handleApprovePlan(ev.id)}
              >
                <Play size={13} />
                <span>批准并派发子线程</span>
              </button>
            </div>
          )}
        </div>
      );
    }

    if (ev.kind === 'permission_request') {
      const command = typeof payload.command === 'string' ? payload.command : '';
      const toolName = typeof payload.toolName === 'string' ? payload.toolName : '';
      return (
        <div key={ev.id} className={`t2-event-card is-warning${ev.resolved ? ' is-resolved' : ''}`}>
          <div className="t2-event-card-head">
            <ShieldAlert size={14} />
            <strong>需要执行授权</strong>
            {ev.resolved && (
              <span className="t2-badge is-neutral">
                {payload.decision === 'deny' ? '已拒绝' : '已放行'}
              </span>
            )}
          </div>
          {ev.content && <p className="t2-event-card-desc">{ev.content}</p>}
          {(toolName || command) && (
            <pre className="t2-code-snippet">{[toolName, command].filter(Boolean).join('  ')}</pre>
          )}
          {!ev.resolved && (
            <div className="t2-event-card-actions">
              <button
                type="button"
                className="t2-btn t2-btn-primary"
                disabled={busyAction === ev.id}
                onClick={() => void handleResolvePermission(ev.id, 'allow_once')}
              >
                仅本次允许
              </button>
              <button
                type="button"
                className="t2-btn"
                disabled={busyAction === ev.id}
                onClick={() => void handleResolvePermission(ev.id, 'allow_turn')}
              >
                本轮允许
              </button>
              <button
                type="button"
                className="t2-btn"
                disabled={busyAction === ev.id}
                onClick={() => void handleResolvePermission(ev.id, 'allow_always')}
              >
                本线程总是允许
              </button>
              <button
                type="button"
                className="t2-btn t2-btn-danger"
                disabled={busyAction === ev.id}
                onClick={() => void handleResolvePermission(ev.id, 'deny')}
              >
                拒绝
              </button>
            </div>
          )}
        </div>
      );
    }

    if (ev.kind === 'escalation') {
      const options = Array.isArray(payload.options)
        ? payload.options.map((v) => String(v)).filter(Boolean)
        : [];
      const draft = escalationDrafts[ev.id] ?? '';
      return (
        <div key={ev.id} className={`t2-event-card is-warning${ev.resolved ? ' is-resolved' : ''}`}>
          <div className="t2-event-card-head">
            <AlertTriangle size={14} />
            <strong>线程遇阻，需要你拍板</strong>
            {ev.resolved && <span className="t2-badge is-success">已回复</span>}
          </div>
          <p className="t2-event-card-desc">{ev.content}</p>
          {ev.resolved && typeof payload.reply === 'string' && (
            <div className="t2-event-reply-echo">
              <strong>你的决策：</strong>
              <span>{payload.reply}</span>
            </div>
          )}
          {!ev.resolved && (
            <div className="t2-inbox-reply-box">
              {options.length > 0 && (
                <div className="t2-quick-chips">
                  {options.map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      className="t2-chip"
                      disabled={busyAction === ev.id}
                      onClick={() => void handleReplyEscalation(ev.id, opt)}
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
                  placeholder="输入决策说明并立即恢复执行…"
                  disabled={busyAction === ev.id}
                  onChange={(e) => setEscalationDrafts((prev) => ({ ...prev, [ev.id]: e.target.value }))}
                  onCompositionStart={() => { escComposingRef.current[ev.id] = true; }}
                  onCompositionEnd={() => { escComposingRef.current[ev.id] = false; }}
                  onKeyDown={(e) => {
                    if (escComposingRef.current[ev.id] || e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (e.key === 'Enter' && draft.trim()) {
                      e.preventDefault();
                      void handleReplyEscalation(ev.id, draft);
                    }
                  }}
                />
                <button
                  type="button"
                  className="t2-btn t2-btn-primary"
                  disabled={busyAction === ev.id || !draft.trim()}
                  onClick={() => void handleReplyEscalation(ev.id, draft)}
                >
                  <Send size={13} />
                  <span>回复并继续</span>
                </button>
              </div>
            </div>
          )}
        </div>
      );
    }

    if (ev.kind === 'child_receipt') {
      const childId = typeof payload.childThreadId === 'string' ? payload.childThreadId : '';
      const childTitle = typeof payload.childTitle === 'string' ? payload.childTitle : '子线程回执';
      const blackboardKey = typeof payload.blackboardKey === 'string' ? payload.blackboardKey : '';
      const failed = payload.status === 'failed';
      return (
        <div key={ev.id} className={`t2-receipt-card${failed ? ' is-danger' : ''}`}>
          <div className="t2-receipt-head">
            {failed ? <XCircle size={13} /> : <CheckCircle2 size={13} />}
            <strong>{childTitle}</strong>
            {blackboardKey && <code className="t2-bb-key">{blackboardKey}</code>}
            <span className="t2-msg-time">{formatRelativeTime(ev.createdAt)}</span>
            {childId && (
              <button
                type="button"
                className="t2-link-btn"
                onClick={() => onNavigate({ view: 'thread', cwd, threadId: childId })}
              >
                进入子线程
              </button>
            )}
          </div>
          {ev.content && <p className="t2-receipt-body">{ev.content}</p>}
        </div>
      );
    }

    // system_notice
    return (
      <div key={ev.id} className="t2-system-notice">
        <span>{ev.content}</span>
        <time>{formatRelativeTime(ev.createdAt)}</time>
      </div>
    );
  }

  if (loading && !thread) {
    return (
      <div className="t2-page">
        <LoadingState>正在加载协作线程…</LoadingState>
      </div>
    );
  }

  if (!thread) {
    return (
      <div className="t2-page">
        <div className="t2-empty-state">
          <h2>未找到该协作线程</h2>
          <p>该线程可能已被删除，请从左侧列表重新选择或返回待处理收件箱。</p>
          <button type="button" className="t2-btn t2-btn-primary" onClick={() => onNavigate({ view: 'inbox' })}>
            返回待处理
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="t2-thread-page">
      {/* 44px Unified Single-Thread Header */}
      <header className="t2-thread-header">
        <div className="t2-thread-header-left">
          {parentThread && (
            <button
              type="button"
              className="t2-breadcrumb-btn"
              title={`返回父线程：${parentThread.title}`}
              onClick={() => onNavigate({ view: 'thread', cwd, threadId: parentThread.id })}
            >
              <ArrowLeft size={13} />
              <span>{parentThread.title}</span>
            </button>
          )}

          <span className={`t2-sb-dot is-${thread.displayState}`} title={SUBSTATE_LABEL[thread.internalSubstate] || DISPLAY_STATE_LABEL[thread.displayState]}>
            {isRunning ? <LiveIndicatorGlyph /> : <i />}
          </span>

          {renaming ? (
            <input
              className="t2-title-input"
              value={renameDraft}
              autoFocus
              onChange={(e) => setRenameDraft(e.target.value)}
              onCompositionStart={() => { renameComposingRef.current = true; }}
              onCompositionEnd={() => { renameComposingRef.current = false; }}
              onBlur={() => void handleCommitRename()}
              onKeyDown={(e) => {
                if (renameComposingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleCommitRename();
                } else if (e.key === 'Escape') {
                  setRenaming(false);
                }
              }}
            />
          ) : (
            <h1
              className="t2-thread-title"
              title="双击重命名线程"
              onDoubleClick={() => {
                setRenameDraft(thread.title);
                setRenaming(true);
              }}
            >
              <span className="t2-seq">#{thread.seqNo}</span>
              <span>{thread.title}</span>
            </h1>
          )}

          {thread.branchName && (
            <button
              type="button"
              className="t2-branch-pill is-clickable"
              title={`点击复制分支名：${thread.branchName}`}
              onClick={() => {
                void copyTeamText(thread.branchName).then((ok) => {
                  if (ok) toast.info(`已复制分支 ${thread.branchName}`);
                });
              }}
            >
              <GitBranch size={11} />
              <span>{thread.branchName}</span>
            </button>
          )}
        </div>

        {/* Center: Chat | Terminal | Diff segmented switcher (non-race threads) */}
        {thread.kind !== 'race_group' && (
          <div className="t2-thread-tabs" role="tablist" aria-label="线程视图切换">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'chat'}
              className={`t2-tab-btn${activeTab === 'chat' ? ' is-active' : ''}`}
              onClick={() => switchTab('chat')}
            >
              <MessageSquare size={12} />
              <span>对话</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'terminal'}
              className={`t2-tab-btn${activeTab === 'terminal' ? ' is-active' : ''}`}
              onClick={() => switchTab('terminal')}
            >
              <Terminal size={12} />
              <span>终端</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'diff'}
              className={`t2-tab-btn${activeTab === 'diff' ? ' is-active' : ''}`}
              onClick={() => switchTab('diff')}
            >
              <FileCode2 size={12} />
              <span>变更</span>
              {hasDiffChanges && (
                <span className="t2-tab-diff-count">
                  <span className="t2-diff-add">+{totalAdded}</span>
                  <span className="t2-diff-del">-{totalRemoved}</span>
                </span>
              )}
            </button>
          </div>
        )}

        {/* Right: Verify, AI Review, Delivery Split Button, Inspector, Overflow */}
        <div className="t2-thread-header-right">
          {thread.kind !== 'race_group' && (
            <>
              <button
                type="button"
                className={`t2-btn t2-btn-sm${thread.verifyStatus === 'passed' ? ' is-passed' : thread.verifyStatus === 'failed' ? ' is-failed' : ''}`}
                disabled={Boolean(busyAction)}
                title="在当前线程环境运行验证命令"
                onClick={() => void handleVerify()}
              >
                {thread.verifyStatus === 'passed' ? (
                  <CheckCircle2 size={12} />
                ) : thread.verifyStatus === 'failed' ? (
                  <XCircle size={12} />
                ) : (
                  <Play size={12} />
                )}
                <span>{busyAction === 'verify' ? '验证中…' : '验证'}</span>
              </button>

              <button
                type="button"
                className="t2-btn t2-btn-sm"
                disabled={Boolean(busyAction) || isRunning}
                title="使用审阅 Bot 对当前变更进行 AI 代码初审"
                onClick={() => void handleAutoReview()}
              >
                <Sparkles size={12} />
                <span>{busyAction === 'review' ? '审查中…' : 'AI 审查'}</span>
              </button>

              {thread.displayState !== 'settled' && (
                <div className="t2-split-btn" ref={deliveryRef}>
                  <button
                    type="button"
                    className="t2-btn t2-btn-sm t2-btn-primary t2-split-main"
                    disabled={Boolean(busyAction) || isRunning}
                    onClick={() => void handleDeliver(deliveryMode)}
                  >
                    <GitMerge size={12} />
                    <span>{busyAction === 'deliver' ? '交付中…' : DELIVERY_LABEL[deliveryMode]}</span>
                  </button>
                  <button
                    type="button"
                    className="t2-btn t2-btn-sm t2-btn-primary t2-split-caret"
                    aria-label="切换交付方式"
                    disabled={Boolean(busyAction) || isRunning}
                    onClick={() => setDeliveryMenuOpen((v) => !v)}
                  >
                    <ChevronDown size={12} />
                  </button>
                  {deliveryMenuOpen && (
                    <div className="t2-popover t2-delivery-popover">
                      {(['merge', 'apply', 'pr'] as const).map((m) => (
                        <button
                          key={m}
                          type="button"
                          className={`t2-pop-item${deliveryMode === m ? ' is-active' : ''}`}
                          onClick={() => {
                            setDeliveryMode(m);
                            setDeliveryMenuOpen(false);
                          }}
                        >
                          <span>{DELIVERY_LABEL[m]}</span>
                          {deliveryMode === m && <Check size={12} />}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          <button
            type="button"
            className={`t2-btn t2-btn-sm${inspectorOpen ? ' is-active' : ''}`}
            title="打开/收起共享黑板与检查器"
            onClick={() => setInspectorOpen((v) => !v)}
          >
            <PanelRight size={13} />
            {blackboard.length > 0 && (
              <span className="t2-insp-badge">
                <Database size={10} />
                {blackboard.length}
              </span>
            )}
          </button>

          <div className="t2-popover-anchor" ref={overflowRef}>
            <button
              type="button"
              className="t2-icon-btn"
              aria-label="更多线程操作"
              onClick={() => setOverflowOpen((v) => !v)}
            >
              <MoreHorizontal size={14} />
            </button>
            {overflowOpen && (
              <div className="t2-popover t2-overflow-popover">
                <button
                  type="button"
                  className="t2-pop-item"
                  onClick={() => {
                    setOverflowOpen(false);
                    setRenameDraft(thread.title);
                    setRenaming(true);
                  }}
                >
                  <Pencil size={13} />
                  <span>重命名</span>
                </button>
                {isRunning && (
                  <button type="button" className="t2-pop-item" onClick={() => { setOverflowOpen(false); void handleStop(); }}>
                    <Square size={13} />
                    <span>停止运行</span>
                  </button>
                )}
                {thread.branchName && (
                  <button
                    type="button"
                    className="t2-pop-item"
                    onClick={() => {
                      setOverflowOpen(false);
                      void copyTeamText(thread.branchName).then((ok) => {
                        if (ok) toast.info(`已复制分支 ${thread.branchName}`);
                      });
                    }}
                  >
                    <Copy size={13} />
                    <span>复制分支名</span>
                  </button>
                )}
                {thread.worktreeId && (
                  <button type="button" className="t2-pop-item" onClick={() => void handleDiscardWorktree()}>
                    <Undo2 size={13} />
                    <span>放弃 Worktree 改动</span>
                  </button>
                )}
                {thread.displayState !== 'settled' && (
                  <button type="button" className="t2-pop-item" onClick={() => void handleArchive()}>
                    <Archive size={13} />
                    <span>归档线程</span>
                  </button>
                )}
                <div className="t2-pop-divider" />
                <button type="button" className="t2-pop-item is-danger" onClick={() => void handleDelete()}>
                  <Trash2 size={13} />
                  <span>删除线程</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Main Content + Optional Right Inspector */}
      <div className="t2-thread-body">
        <div className="t2-thread-stage">
          {thread.kind === 'race_group' ? (
            <TeamRaceCompareView
              thread={thread}
              onNavigate={onNavigate}
              onRefreshThread={() => loadDetail(true)}
            />
          ) : activeTab === 'terminal' ? (
            <TeamThreadTerminal thread={thread} worktreeSetup={worktreeSetup} />
          ) : activeTab === 'diff' ? (
            <TeamThreadDiffView
              thread={thread}
              diff={diff}
              loading={diffLoading}
              selectedFilePath={selectedDiffFile}
              onSelectFilePath={setSelectedDiffFile}
              onRefreshDiff={() => loadDiff(true)}
              onSubmittedBatch={() => {
                void loadDetail(true);
                switchTab('chat');
              }}
            />
          ) : (
            <div className="t2-chat-shell">
              {/* Orchestrator live Worker Matrix */}
              {children.length > 0 && (
                <div className="t2-worker-matrix" aria-label="并行子线程进度">
                  <div className="t2-worker-matrix-head">
                    <Workflow size={13} />
                    <span>子线程协作矩阵</span>
                    <span className="t2-count-pill">
                      {children.filter((c) => c.displayState === 'ready' || c.displayState === 'settled').length}/{children.length}
                    </span>
                    {thread.internalSubstate === 'relay_cap' && (
                      <button
                        type="button"
                        className="t2-btn t2-btn-sm t2-btn-primary"
                        onClick={() => void window.piApi.teamThreadContinueRelay(thread.id).then(() => loadDetail(true))}
                      >
                        <RefreshCw size={11} />
                        <span>继续自动接力</span>
                      </button>
                    )}
                  </div>
                  <div className="t2-worker-matrix-grid">
                    {children.map((child) => {
                      const childBot = child.botPresetId ? botsById[child.botPresetId] : undefined;
                      return (
                        <button
                          key={child.id}
                          type="button"
                          className={`t2-worker-chip is-${child.displayState}`}
                          onClick={() => onNavigate({ view: 'thread', cwd, threadId: child.id })}
                        >
                          <span className={`t2-sb-dot is-${child.displayState}`}>
                            {child.displayState === 'running' ? <LiveIndicatorGlyph /> : <i />}
                          </span>
                          {childBot?.avatarId ? (
                            <TeamBotAvatar id={childBot.avatarId} className="t2-avatar-xs" />
                          ) : (
                            <TeamEngineIcon engineId={child.engineId || 'pi-studio'} size={13} />
                          )}
                          <span className="t2-worker-chip-title">{child.title}</span>
                          <span className="t2-worker-chip-state">
                            {child.displayState === 'ready' && (child.addedLines > 0 || child.removedLines > 0) ? (
                              <>
                                <span className="t2-diff-add">+{child.addedLines}</span>
                                <span className="t2-diff-del">-{child.removedLines}</span>
                              </>
                            ) : (
                              DISPLAY_STATE_LABEL[child.displayState]
                            )}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Failure / Interrupted Quick Banner */}
              {(thread.internalSubstate === 'interrupted' || thread.internalSubstate === 'failed') && (
                <div className="t2-inline-alert is-danger t2-thread-banner">
                  <AlertTriangle size={14} />
                  <span>
                    {thread.lastError || (thread.internalSubstate === 'interrupted'
                      ? '上次运行在应用重启时中断。'
                      : '上一轮执行遇到错误。')}
                  </span>
                  <button
                    type="button"
                    className="t2-btn t2-btn-sm t2-btn-primary"
                    onClick={() => void window.piApi.teamThreadDispatch(thread.id).then(() => loadDetail(true))}
                  >
                    <RefreshCw size={12} />
                    <span>重新启动</span>
                  </button>
                </div>
              )}

              {/* Unified Event Stream */}
              <div className="t2-chat-feed" ref={feedRef} onScroll={handleFeedScroll}>
                {visibleEvents.length === 0 ? (
                  <div className="t2-chat-empty">
                    <p>发送一条指令开始执行，或直接描述需要改动的文件与目标。</p>
                  </div>
                ) : (
                  visibleEvents.map(renderEvent)
                )}
              </div>

              {!pinnedToBottom && (
                <div className="t2-jump-latest">
                  <JumpToLatestButton onClick={jumpToLatest} />
                </div>
              )}

              {/* Bottom Direct Steering Composer */}
              <div className="t2-thread-composer">
                <textarea
                  ref={composerRef}
                  className="t2-thread-textarea"
                  rows={2}
                  value={inputText}
                  placeholder={
                    isRunning
                      ? '线程正在运行：输入补充要求可实时插队纠偏（Direct Steering）…'
                      : '继续对话、补充验收条件或要求修改代码… (Enter 发送，Shift+Enter 换行)'
                  }
                  disabled={sending}
                  onChange={(e) => setInputText(e.target.value)}
                  onCompositionStart={() => { inputComposingRef.current = true; }}
                  onCompositionEnd={() => { inputComposingRef.current = false; }}
                  onKeyDown={(e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
                    if (inputComposingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (e.key === 'Enter' && (!e.shiftKey || e.metaKey || e.ctrlKey)) {
                      e.preventDefault();
                      void handleSendMessage();
                    }
                  }}
                />
                <div className="t2-thread-composer-actions">
                  <div className="t2-thread-composer-meta">
                    <TeamEngineIcon engineId={thread.engineId || 'pi-studio'} size={13} />
                    <span>{currentBot?.name || ENGINE_META[thread.engineId || 'pi-studio']?.shortName || thread.engineId}</span>
                    {thread.model && <span className="t2-muted">· {thread.model.split('/').pop()}</span>}
                  </div>
                  <div className="t2-thread-composer-right">
                    {dictation && (
                      <button
                        type="button"
                        className={`t2-icon-btn${dictationBusy ? ' is-recording' : ''}`}
                        aria-label={dictationBusy ? '停止语音输入' : '语音输入'}
                        onClick={() => {
                          dictation.toggleFromButton({ preferElement: composerRef.current });
                        }}
                      >
                        {dictationBusy ? <MicOff size={14} /> : <Mic size={14} />}
                      </button>
                    )}
                    {isRunning && (
                      <button
                        type="button"
                        className="t2-btn t2-btn-sm t2-btn-danger"
                        disabled={busyAction === 'stop'}
                        onClick={() => void handleStop()}
                      >
                        <Square size={11} />
                        <span>停止</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="t2-send-btn"
                      disabled={sending || !inputText.trim()}
                      aria-label="发送消息"
                      onClick={() => void handleSendMessage()}
                    >
                      <ArrowUp size={15} />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {inspectorOpen && (
          <TeamThreadInspector
            thread={thread}
            children={children}
            blackboard={blackboard}
            diff={diff}
            worktreeSetup={worktreeSetup}
            onClose={() => setInspectorOpen(false)}
            onJumpToFile={(filePath) => {
              setSelectedDiffFile(filePath);
              switchTab('diff');
            }}
            onRefresh={() => Promise.all([loadDetail(true), loadDiff(true), loadMetaResources()]).then(() => undefined)}
            onVerify={handleVerify}
            verifying={busyAction === 'verify'}
          />
        )}
      </div>

      {conflictReport && (
        <TeamMergeConflictModal
          taskSeqNo={thread.seqNo}
          taskTitle={thread.title}
          report={conflictReport}
          busy={busyAction === 'deliver'}
          onClose={() => setConflictReport(null)}
          onDiscardWorktree={() => void handleDiscardWorktree()}
          onApplyResolved={handleApplyConflictResolution}
        />
      )}

      {confirmation.dialog}
    </div>
  );
}

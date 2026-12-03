import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  ArrowRight,
  ArrowUp,
  AtSign,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Columns3,
  Copy,
  ListPlus,
  Loader2,
  Mic,
  Network,
  Slash,
  Sparkles,
  Square,
  Terminal,
  UserPlus,
  Wrench,
  XCircle,
} from 'lucide-react';
import { errorText } from '../../shared/lib/error-text';
import { Markdown } from '../../shared/markdown/Markdown';
import { LoadingState } from '../../shared/ui/LoadingState';
import { useToast } from '../../shared/ui/Toast';
import { WelcomeBackdrop } from '../../shared/ui/WelcomeBackdrop';
import { WelcomeHero } from '../../shared/ui/WelcomeHero';
import type {
  TeamBot,
  TeamDagProposalNode,
  TeamRoom,
  TeamRoomMessage,
  TeamTask,
} from '../../types/team';
import { TeamBotAvatar } from './TeamBotAvatar';
import { useDictation } from '../speech/DictationProvider';
import { TeamEngineBadge } from './TeamEngineBadge';
import { STATUS_LABEL, formatDurationMs } from './team-display';
import {
  applyRoomComposerTrigger,
  detectRoomComposerTrigger,
  filterRoomMentionBots,
  filterRoomSlashCommands,
} from './team-room-mentions';

function formatClock(ts: number): string {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function renderHumanTextWithMentions(content: string, botNames: string[]) {
  const ordered = [...new Set(botNames.map((n) => n.trim()).filter(Boolean))]
    .sort((a, b) => b.length - a.length);
  if (!ordered.length || !content.includes('@')) {
    return content;
  }
  const pattern = new RegExp(`(@(?:${ordered.map(escapeRegExp).join('|')}))`, 'gi');
  const segments = content.split(pattern);
  if (segments.length <= 1) return content;
  return segments.map((part, idx) => (
    idx % 2 === 1
      ? <span key={idx} className="tr-inline-mention">{part}</span>
      : <Fragment key={idx}>{part}</Fragment>
  ));
}

interface RoomToolCallItem {
  id: string;
  name: string;
  summary?: string;
  status?: 'running' | 'completed' | 'failed';
}

function cleanToolCommandSummary(summary?: string): string {
  const raw = String(summary || '').trim();
  if (!raw) return '';
  const match = raw.match(/^(?:\/(?:usr\/)?bin\/(?:zsh|bash|sh)|zsh|bash|sh)\s+-(?:l?c)\s+([\s\S]+)$/);
  if (!match) return raw;
  let inner = match[1].trim();
  if ((inner.startsWith('"') && inner.endsWith('"')) || (inner.startsWith("'") && inner.endsWith("'"))) {
    inner = inner.slice(1, -1);
  }
  return inner.trim() || raw;
}

function formatToolDisplayName(name: string): string {
  switch (name) {
    case 'command_execution':
    case 'run_command':
    case 'bash':
    case 'shell':
      return '终端命令';
    case 'mcp_tool_call':
      return 'MCP 工具';
    case 'view_file':
    case 'read_file':
      return '读取文件';
    case 'grep_search':
    case 'find_by_name':
      return '代码检索';
    case 'write_file':
    case 'edit_file':
    case 'replace_file_content':
      return '编辑文件';
    default:
      return name;
  }
}

function isShellToolName(name: string): boolean {
  return name === 'command_execution' || name === 'run_command' || name === 'bash' || name === 'shell';
}

function RoomToolTracePanel({
  toolCalls,
  isStreaming,
  hasText,
}: {
  toolCalls: RoomToolCallItem[];
  isStreaming: boolean;
  hasText: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const latest = toolCalls[toolCalls.length - 1];
  const latestCmd = cleanToolCommandSummary(latest?.summary);
  const runningCount = toolCalls.filter((tc) => tc.status === 'running').length;
  const failedCount = toolCalls.filter((tc) => tc.status === 'failed').length;
  const liveActive = isStreaming && !hasText;
  const previewRows = liveActive && !expanded ? toolCalls.slice(-3) : [];

  return (
    <div className={`tr-activity-box${liveActive ? ' is-live' : ''}`}>
      <button
        type="button"
        className="tr-activity-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
      >
        <span className="tr-activity-chevron" aria-hidden="true">
          {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </span>
        <span className="tr-activity-icon" aria-hidden="true">
          {liveActive ? (
            <Loader2 size={13} className="spin" />
          ) : failedCount > 0 ? (
            <AlertCircle size={13} />
          ) : (
            <CheckCircle2 size={13} />
          )}
        </span>
        <span className="tr-activity-title">
          {liveActive
            ? `正在执行步骤（${toolCalls.length}${runningCount > 0 ? ' · 运行中' : ''}）`
            : `已完成 ${toolCalls.length} 个执行步骤${failedCount > 0 ? `（${failedCount} 项异常）` : ''}`}
        </span>
        {!expanded && latestCmd && (
          <code className="tr-activity-latest" title={latestCmd}>
            {latestCmd}
          </code>
        )}
        <span className="tr-activity-count">
          {expanded ? '收起' : '详情'}
        </span>
      </button>

      {!expanded && previewRows.length > 0 && (
        <div className="tr-activity-live-tail" aria-live="polite">
          {previewRows.map((tc, idx) => {
            const cmd = cleanToolCommandSummary(tc.summary);
            const stepNo = toolCalls.length - previewRows.length + idx + 1;
            const isRunning = tc.status === 'running' || (liveActive && idx === previewRows.length - 1);
            return (
              <div key={tc.id} className={`tr-activity-row${isRunning ? ' is-running' : ''}`}>
                <span className="tr-activity-step-no">#{stepNo}</span>
                <span className="tr-activity-step-badge">
                  {isShellToolName(tc.name) ? <Terminal size={11} aria-hidden="true" /> : <Wrench size={11} aria-hidden="true" />}
                  {formatToolDisplayName(tc.name)}
                </span>
                <code className="tr-activity-step-cmd" title={cmd || tc.name}>{cmd || tc.name}</code>
              </div>
            );
          })}
        </div>
      )}

      {expanded && (
        <div className="tr-activity-list" role="list" aria-label="工具调用步骤详情">
          {toolCalls.map((tc, idx) => {
            const cmd = cleanToolCommandSummary(tc.summary);
            const status = tc.status || 'completed';
            return (
              <div key={tc.id} role="listitem" className={`tr-activity-row is-${status}`}>
                <span className="tr-activity-status-icon" aria-hidden="true">
                  {status === 'running' ? (
                    <Loader2 size={11} className="spin" />
                  ) : status === 'failed' ? (
                    <XCircle size={11} />
                  ) : (
                    <Check size={11} />
                  )}
                </span>
                <span className="tr-activity-step-no">#{idx + 1}</span>
                <span className="tr-activity-step-badge">
                  {isShellToolName(tc.name) ? <Terminal size={11} aria-hidden="true" /> : <Wrench size={11} aria-hidden="true" />}
                  {formatToolDisplayName(tc.name)}
                </span>
                <code className="tr-activity-step-cmd" title={cmd || tc.name}>{cmd || tc.name}</code>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function RoomErrorCard({ content }: { content: string }) {
  const [showRaw, setShowRaw] = useState(false);
  const rawText = String(content || '').trim();
  const agyMarker = rawText.indexOf('AGY_ERROR:');
  let summary = rawText;
  let rawDetail = '';
  if (agyMarker !== -1) {
    summary = rawText.slice(0, agyMarker).trim();
    rawDetail = rawText.slice(agyMarker).trim();
  } else if (rawText.length > 260) {
    summary = `${rawText.slice(0, 240).trim()}…`;
    rawDetail = rawText;
  }

  return (
    <div className="tr-error-card" role="alert">
      <div className="tr-error-card-head">
        <AlertCircle size={15} className="tr-error-card-icon" aria-hidden="true" />
        <div className="tr-error-card-text">{summary}</div>
      </div>
      {rawDetail && (
        <div className="tr-error-card-detail">
          <button
            type="button"
            className="tr-error-detail-toggle"
            aria-expanded={showRaw}
            onClick={() => setShowRaw((v) => !v)}
          >
            {showRaw ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
            <span>{showRaw ? '收起原始错误日志' : '查看原始错误日志'}</span>
          </button>
          {showRaw && <pre className="tr-error-raw">{rawDetail}</pre>}
        </div>
      )}
    </div>
  );
}

function RoomThinkingPanel({
  thinking,
  isStreaming,
  hasText,
  elapsedSec,
}: {
  thinking: string;
  isStreaming: boolean;
  hasText: boolean;
  elapsedSec: number;
}) {
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null);
  const autoExpanded = isStreaming && !hasText;
  const open = userExpanded !== null ? userExpanded : autoExpanded;

  return (
    <div className={`tr-thinking-box${isStreaming && !hasText ? ' is-live' : ''}`}>
      <button
        type="button"
        className="tr-thinking-toggle"
        aria-expanded={open}
        onClick={() => setUserExpanded(!open)}
      >
        {open ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
        <Brain size={13} aria-hidden="true" />
        <span>
          {isStreaming && !hasText
            ? `正在深度思考${elapsedSec > 0 ? ` · ${elapsedSec}s` : '…'}`
            : `思考过程 · ${thinking.length} 字`}
        </span>
      </button>
      {open && (
        <div className="tr-thinking-body">{thinking}</div>
      )}
    </div>
  );
}

function PeerHandoffItem({
  msg,
  botById,
}: {
  msg: TeamRoomMessage;
  botById: Map<string, TeamBot>;
}) {
  const [expanded, setExpanded] = useState(false);
  const fromName = String(msg.payload?.fromName || botById.get(msg.senderBotId)?.name || '成员');
  const toName = String(msg.payload?.toName || botById.get(msg.targetBotId)?.name || '队友');
  const preview = msg.content.length > 72 ? `${msg.content.slice(0, 72)}…` : msg.content;

  return (
    <div className="team-peer-handoff">
      <button
        type="button"
        className="team-peer-handoff-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
      >
        {expanded ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
        <span className="team-peer-tag">协作消息</span>
        <strong>{fromName}</strong>
        <ArrowRight size={12} aria-hidden="true" />
        <strong>{toName}</strong>
        {!expanded && <span className="team-peer-preview">{preview}</span>}
        <time>{formatClock(msg.createdAt)}</time>
      </button>
      {expanded && <div className="team-peer-handoff-body">{msg.content}</div>}
    </div>
  );
}

export function TeamRoomView({
  projectCwd,
  projectName,
  room,
  bots,
  onManageMembers,
  onOpenBoard,
  onOpenTask,
}: {
  projectCwd: string;
  projectName: string;
  room: TeamRoom;
  bots: TeamBot[];
  onManageMembers: (room: TeamRoom) => void;
  onOpenBoard?: () => void;
  onOpenTask?: (cwd: string, taskId: string, openWorkbench?: boolean) => void;
}) {
  const toast = useToast();
  const dictation = useDictation();
  const [messages, setMessages] = useState<TeamRoomMessage[]>([]);
  const [activeRoomTasks, setActiveRoomTasks] = useState<TeamTask[]>([]);
  const [nowTs, setNowTs] = useState(() => Date.now());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState('');
  const [cursorPos, setCursorPos] = useState(0);
  const [dismissedTriggerKey, setDismissedTriggerKey] = useState('');
  const [activeOptionIndex, setActiveOptionIndex] = useState(0);
  const [createTaskMode, setCreateTaskMode] = useState(false);
  const [sending, setSending] = useState(false);
  const [busyMessageId, setBusyMessageId] = useState('');
  const [copiedId, setCopiedId] = useState('');
  const [escalationDrafts, setEscalationDrafts] = useState<Record<string, string>>({});
  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const pickerScrollRef = useRef<HTMLDivElement | null>(null);

  const botById = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);
  const allBotNames = useMemo(() => bots.map((b) => b.name), [bots]);
  const members = useMemo(() => bots.filter((b) => room.botIds.includes(b.id)), [bots, room.botIds]);
  const memberNames = useMemo(() => members.map((m) => m.name), [members]);

  const rawTrigger = useMemo(
    () => detectRoomComposerTrigger(draft, cursorPos, memberNames),
    [draft, cursorPos, memberNames],
  );
  const triggerKey = rawTrigger ? `${rawTrigger.kind}:${rawTrigger.start}` : '';
  const activeTrigger = rawTrigger && dismissedTriggerKey !== triggerKey ? rawTrigger : null;

  const mentionMatches = useMemo(
    () => (activeTrigger?.kind === 'mention' ? filterRoomMentionBots(members, activeTrigger.query) : []),
    [activeTrigger, members],
  );
  const commandMatches = useMemo(
    () => (activeTrigger?.kind === 'command' ? filterRoomSlashCommands(activeTrigger.query) : []),
    [activeTrigger],
  );

  const pickerOpen = Boolean(
    activeTrigger && (
      activeTrigger.kind === 'mention'
        ? (members.length === 0 || mentionMatches.length > 0)
        : commandMatches.length > 0
    ),
  );
  const pickerOptionCount = activeTrigger?.kind === 'mention' ? mentionMatches.length : commandMatches.length;

  useEffect(() => {
    setActiveOptionIndex(0);
  }, [triggerKey, activeTrigger?.query]);

  useEffect(() => {
    if (!rawTrigger && dismissedTriggerKey) {
      setDismissedTriggerKey('');
    }
  }, [rawTrigger, dismissedTriggerKey]);

  useEffect(() => {
    if (!pickerOpen) return;
    const activeEl = pickerScrollRef.current?.querySelector<HTMLElement>('.tr-mention-item.is-active');
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [activeOptionIndex, pickerOpen]);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(200, Math.max(52, el.scrollHeight))}px`;
  }, [draft]);

  useEffect(() => {
    if (!copiedId) return;
    const timer = setTimeout(() => setCopiedId(''), 1600);
    return () => clearTimeout(timer);
  }, [copiedId]);

  const mountedRef = useRef(true);
  const deletedRef = useRef(false);
  const reloadSeqRef = useRef(0);
  const stickToBottomRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    deletedRef.current = false;
    stickToBottomRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, [room.id]);

  const reload = useCallback(async (silent = false) => {
    if (deletedRef.current) return;
    const seq = ++reloadSeqRef.current;
    if (!silent) setLoading(true);
    setError('');
    try {
      const [rows, overview] = await Promise.all([
        window.piApi.teamRoomMessages(room.id, { limit: 150 }),
        window.piApi.teamOverview(projectCwd).catch(() => null),
      ]);
      if (!mountedRef.current || deletedRef.current || reloadSeqRef.current !== seq) return;
      setMessages(rows);
      if (overview?.tasks) {
        setActiveRoomTasks(
          overview.tasks.filter(
            (t) => t.roomId === room.id
              && (t.status === 'in_progress' || t.status === 'auto_reviewing' || t.status === 'queued'),
          ),
        );
      }
    } catch (cause) {
      if (!mountedRef.current || reloadSeqRef.current !== seq) return;
      const msg = errorText(cause);
      if (msg.includes('群聊频道不存在')) {
        deletedRef.current = true;
        return;
      }
      setError(msg);
    } finally {
      if (!silent && mountedRef.current && reloadSeqRef.current === seq) setLoading(false);
    }
  }, [room.id, projectCwd]);

  const hasStreamingMessage = useMemo(
    () => messages.some((m) => Boolean(m.payload?.streaming)),
    [messages],
  );

  useEffect(() => {
    if (!hasStreamingMessage && activeRoomTasks.length === 0) return undefined;
    const timer = setInterval(() => setNowTs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [hasStreamingMessage, activeRoomTasks.length]);

  useEffect(() => {
    void reload(false);
  }, [reload]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const scheduleReload = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void reload(true);
      }, 80);
    };
    const unsub = window.piApi?.onTeamStateChanged?.((event) => {
      if (event?.kind === 'room' && event.id === room.id && event.deleted) {
        deletedRef.current = true;
        return;
      }
      if (event?.kind === 'room') {
        if (event.id && event.id !== room.id) return;
        if (event.deleted) return;
        scheduleReload();
        return;
      }
      if (event?.kind === 'task') {
        if (event.streaming) return;
        if (event.workspace && event.workspace !== projectCwd) return;
        scheduleReload();
        return;
      }
      if (!event?.kind || event.kind === 'bot') {
        scheduleReload();
      }
    });
    return () => {
      if (timer) clearTimeout(timer);
      unsub?.();
    };
  }, [reload, room.id, projectCwd]);

  const lastMessageScrollKey = messages.length > 0
    ? `${messages[messages.length - 1].id}:${messages[messages.length - 1].content.length}:${String(messages[messages.length - 1].payload?.thinking || '').length}:${Array.isArray(messages[messages.length - 1].payload?.toolCalls) ? (messages[messages.length - 1].payload?.toolCalls as unknown[]).length : 0}`
    : '';

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const onScroll = () => {
      const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      stickToBottomRef.current = distanceFromBottom <= 120;
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [room.id]);

  useEffect(() => {
    const el = listRef.current;
    if (el && stickToBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages.length, lastMessageScrollKey]);

  async function handleSend() {
    const text = draft.trim();
    if (!text || sending) return;
    stickToBottomRef.current = true;
    setSending(true);
    try {
      const res = await window.piApi.teamSendRoomMessage(room.id, {
        content: text,
        createTask: createTaskMode,
      });
      setDraft('');
      setCursorPos(0);
      setDismissedTriggerKey('');
      if (res.createdTasks.length > 0) {
        toast.success(`已创建并分派 ${res.createdTasks.length} 个协作任务`);
      }
      await reload(true);
    } catch (cause) {
      toast.error(cause);
    } finally {
      setSending(false);
    }
  }

  async function handleApproveDag(messageId: string) {
    setBusyMessageId(messageId);
    try {
      const res = await window.piApi.teamApproveDag(messageId);
      toast.success(`已批准计划并创建 ${res.tasks.length} 个任务`);
      await reload(true);
    } catch (cause) {
      toast.error(cause);
    } finally {
      setBusyMessageId('');
    }
  }

  async function handleReplyEscalation(messageId: string, replyText: string) {
    const clean = replyText.trim();
    if (!clean) return;
    setBusyMessageId(messageId);
    try {
      await window.piApi.teamReplyEscalation(messageId, { reply: clean, resume: true });
      setEscalationDrafts((prev) => ({ ...prev, [messageId]: '' }));
      toast.success('已回复决策并继续任务');
      await reload(true);
    } catch (cause) {
      toast.error(cause);
    } finally {
      setBusyMessageId('');
    }
  }

  async function handlePromoteMessage(messageId: string) {
    setBusyMessageId(messageId);
    try {
      const res = await window.piApi.teamPromoteMessage(messageId);
      toast.success(`已转为看板任务 #${res.task.seqNo}`);
      await reload(true);
    } catch (cause) {
      toast.error(cause);
    } finally {
      setBusyMessageId('');
    }
  }

  function handleCopyMessage(msg: TeamRoomMessage) {
    void navigator.clipboard.writeText(msg.content).then(() => {
      setCopiedId(msg.id);
    }).catch(() => {});
  }

  function selectPickerInsertion(insertion: string) {
    if (!activeTrigger) return;
    const { nextText, nextCursor } = applyRoomComposerTrigger(draft, activeTrigger, insertion);
    setDraft(nextText);
    setCursorPos(nextCursor);
    setDismissedTriggerKey('');
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
      }
    });
  }

  function selectActivePickerOption(index: number) {
    if (!activeTrigger) return;
    if (activeTrigger.kind === 'mention') {
      const bot = mentionMatches[index];
      if (bot) selectPickerInsertion(`@${bot.name}`);
      return;
    }
    const cmd = commandMatches[index];
    if (cmd) selectPickerInsertion(cmd.command);
  }

  function focusAtPos(nextText: string, nextCursor: number) {
    setDraft(nextText);
    setCursorPos(nextCursor);
    setDismissedTriggerKey('');
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
      }
    });
  }

  function triggerSymbol(symbol: '@' | '/') {
    if (symbol === '/') {
      const clean = draft.replace(/^\/[^\s]*\s*/, '');
      focusAtPos(`/${clean}`, 1);
      return;
    }
    const el = inputRef.current;
    const pos = el ? (el.selectionStart ?? draft.length) : draft.length;
    const before = draft.slice(0, pos);
    const after = draft.slice(pos);
    const needsLeadingSpace = before.length > 0 && !/\s$/.test(before);
    const inserted = needsLeadingSpace ? ' @' : '@';
    focusAtPos(`${before}${inserted}${after}`, before.length + inserted.length);
  }

  const isEmptyState = !loading && !error && messages.length === 0;
  const memberTooltip = members.length > 0
    ? `频道成员：${members.map((m) => m.name).join('、')}（点击管理）`
    : '邀请 AI 成员加入此频道';

  return (
    <div className={'tr-chat-shell' + (isEmptyState ? ' is-empty' : '')}>
      {isEmptyState && <WelcomeBackdrop variant="conversation" />}

      <div className="tr-timeline-scroll" ref={listRef}>
        <div className="tr-timeline-inner">
          {loading && !messages.length && <LoadingState variant="section">正在读取频道消息…</LoadingState>}
          {error && (
            <div className="team-notice" role="alert">
              <span>{error}</span>
              <button type="button" className="secondary-button" onClick={() => void reload(false)}>重试</button>
            </div>
          )}

          {isEmptyState && (
            <WelcomeHero
              badge={`项目群聊 · ${projectName}`}
              title={members.length > 0 ? `在「${room.name}」开始协作。` : `为「${room.name}」邀请 AI 成员。`}
              subtitle={
                members.length > 0
                  ? `频道内已有 ${members.map((m) => m.name).join('、')}，输入 @ 呼叫成员，输入 / 拆解计划或建卡。`
                  : '点击输入框右下角邀请 AI 成员加入频道，即可在同一对话流里多智能体协同开发。'
              }
              headingLevel={2}
            />
          )}

          {!isEmptyState && messages.length > 0 && (
            <div className="tr-messages">
              {messages.map((msg) => {
                if (msg.messageKind === 'peer_handoff') {
                  return <PeerHandoffItem key={msg.id} msg={msg} botById={botById} />;
                }

                const senderBot = msg.senderBotId ? botById.get(msg.senderBotId) : undefined;
                const senderLabel = msg.senderType === 'human'
                  ? '我'
                  : msg.senderType === 'system'
                    ? '系统调度'
                    : senderBot?.name || 'AI 成员';

                if (msg.messageKind === 'plan_approval') {
                  const nodes = (Array.isArray(msg.payload?.nodes) ? msg.payload.nodes : []) as TeamDagProposalNode[];
                  return (
                    <article key={msg.id} className="team-room-card is-plan">
                      <header className="team-room-card-head">
                        <span className="team-badge-kind">DAG 计划审批</span>
                        <strong>{senderLabel}</strong>
                        {senderBot && <TeamEngineBadge engineId={senderBot.engineId} />}
                        <time>{formatClock(msg.createdAt)}</time>
                      </header>
                      <p className="team-room-msg-text">{msg.content}</p>
                      {nodes.length > 0 && (
                        <ul className="team-dag-preview-list">
                          {nodes.map((node) => (
                            <li key={node.key}>
                              <strong>{node.title}</strong>
                              {node.assigneeName && <span className="team-role-pill">{node.assigneeName}</span>}
                              {node.dependsOnKeys && node.dependsOnKeys.length > 0 && (
                                <small>依赖：{node.dependsOnKeys.join(', ')}</small>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                      <div className="team-room-card-actions">
                        {msg.resolved ? (
                          <span className="team-resolved-tag">
                            <CheckCircle2 size={13} aria-hidden="true" /> 已批准并派发
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="primary-button"
                            disabled={busyMessageId === msg.id}
                            onClick={() => void handleApproveDag(msg.id)}
                          >
                            <CheckCircle2 size={14} aria-hidden="true" />
                            批准并创建 {nodes.length} 个任务
                          </button>
                        )}
                      </div>
                    </article>
                  );
                }

                if (msg.messageKind === 'escalation') {
                  const options = Array.isArray(msg.payload?.options)
                    ? msg.payload.options.map((o) => String(o)).filter(Boolean)
                    : [];
                  const replyDraft = escalationDrafts[msg.id] || '';
                  const resolvedReply = typeof msg.payload?.reply === 'string' ? msg.payload.reply : '';
                  return (
                    <article key={msg.id} className="team-room-card is-escalation">
                      <header className="team-room-card-head">
                        <span className="team-badge-kind is-warn">遇阻求助</span>
                        <strong>{senderLabel}</strong>
                        {senderBot && <TeamEngineBadge engineId={senderBot.engineId} />}
                        <time>{formatClock(msg.createdAt)}</time>
                      </header>
                      <p className="team-room-msg-text">{msg.content}</p>
                      {msg.resolved ? (
                        <p className="team-resolved-tag">
                          <CheckCircle2 size={13} aria-hidden="true" />
                          已拍板：{resolvedReply || '已处理'}
                        </p>
                      ) : (
                        <>
                          {options.length > 0 && (
                            <div className="team-escalation-options">
                              {options.map((opt) => (
                                <button
                                  key={opt}
                                  type="button"
                                  className="secondary-button"
                                  disabled={busyMessageId === msg.id}
                                  onClick={() => void handleReplyEscalation(msg.id, opt)}
                                >
                                  {opt}
                                </button>
                              ))}
                            </div>
                          )}
                          <div className="team-escalation-reply">
                            <input
                              value={replyDraft}
                              placeholder="输入决策回复…"
                              onChange={(e) => setEscalationDrafts((prev) => ({ ...prev, [msg.id]: e.target.value }))}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' && !e.shiftKey) {
                                  e.preventDefault();
                                  void handleReplyEscalation(msg.id, replyDraft);
                                }
                              }}
                            />
                            <button
                              type="button"
                              className="primary-button"
                              disabled={!replyDraft.trim() || busyMessageId === msg.id}
                              onClick={() => void handleReplyEscalation(msg.id, replyDraft)}
                            >
                              回复并继续
                            </button>
                          </div>
                        </>
                      )}
                    </article>
                  );
                }

                if (msg.messageKind === 'review_ready' || msg.messageKind === 'task_card' || msg.messageKind === 'merge_receipt') {
                  return (
                    <article key={msg.id} className={`team-room-card is-${msg.messageKind}`}>
                      <header className="team-room-card-head">
                        <span className="team-badge-kind">
                          {msg.messageKind === 'review_ready' ? '待验收' : msg.messageKind === 'merge_receipt' ? '已交付' : '任务动态'}
                        </span>
                        <strong>{senderLabel}</strong>
                        {senderBot && <TeamEngineBadge engineId={senderBot.engineId} />}
                        <time>{formatClock(msg.createdAt)}</time>
                      </header>
                      <p className="team-room-msg-text">{msg.content}</p>
                      {msg.taskId && onOpenTask && (
                        <div className="team-room-card-actions">
                          <button
                            type="button"
                            className="secondary-button"
                            onClick={() => onOpenTask(projectCwd, msg.taskId, msg.messageKind === 'review_ready')}
                          >
                            <Columns3 size={13} aria-hidden="true" />
                            {msg.messageKind === 'review_ready' ? '打开审阅工作台' : '查看任务'}
                          </button>
                        </div>
                      )}
                    </article>
                  );
                }

                if (msg.senderType === 'human') {
                  return (
                    <div key={msg.id} className="tr-turn is-human">
                      <div className="tr-human-bubble">
                        {renderHumanTextWithMentions(msg.content, allBotNames)}
                      </div>
                      <div className="tr-turn-actions is-end">
                        <span className="tr-turn-time">{formatClock(msg.createdAt)}</span>
                        <button
                          type="button"
                          className={'tr-turn-action' + (copiedId === msg.id ? ' is-copied' : '')}
                          title="复制消息"
                          aria-label="复制消息"
                          onClick={() => handleCopyMessage(msg)}
                        >
                          {copiedId === msg.id ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                        </button>
                        <button
                          type="button"
                          className="tr-turn-action"
                          disabled={busyMessageId === msg.id}
                          title="转为看板任务"
                          aria-label="转为看板任务"
                          onClick={() => void handlePromoteMessage(msg.id)}
                        >
                          <ListPlus size={13} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  );
                }

                const isStreaming = Boolean(msg.payload?.streaming);
                const isError = Boolean(msg.payload?.error);
                const thinkingText = typeof msg.payload?.thinking === 'string' ? msg.payload.thinking.trim() : '';
                const toolCalls = Array.isArray(msg.payload?.toolCalls)
                  ? (msg.payload.toolCalls as RoomToolCallItem[]).filter((tc) => tc && typeof tc.name === 'string')
                  : [];
                const hasRealText = Boolean(msg.content.trim() && msg.content.trim() !== '正在思考…');
                const isThinkingPlaceholder = isStreaming && !hasRealText && !thinkingText && toolCalls.length === 0;
                const durationMs = Number(msg.payload?.durationMs || 0);
                const tokens = Number(msg.payload?.tokens || 0);
                const startedAt = Number(msg.payload?.startedAt || msg.createdAt || 0);
                const elapsedSec = isStreaming && startedAt > 0
                  ? Math.max(0, Math.floor((nowTs - startedAt) / 1000))
                  : 0;

                return (
                  <article key={msg.id} className={`tr-turn is-bot${isStreaming ? ' is-streaming' : ''}`}>
                    <header className="tr-bot-head">
                      {senderBot && <TeamBotAvatar id={senderBot.avatarId} />}
                      <strong>{senderLabel}</strong>
                      {senderBot && <TeamEngineBadge engineId={senderBot.engineId} />}
                      {isStreaming ? (
                        <span className="tr-stream-pill">
                          <span className="tr-stream-dot" aria-hidden="true" />
                          {elapsedSec > 0 ? `生成中 · ${elapsedSec}s` : '生成中…'}
                        </span>
                      ) : (
                        <time>{formatClock(msg.createdAt)}</time>
                      )}
                      {isStreaming && (
                        <button
                          type="button"
                          className="tr-stop-btn"
                          onClick={() => void window.piApi.teamStopRoomReply(msg.id)}
                        >
                          <Square size={10} aria-hidden="true" />
                          停止
                        </button>
                      )}
                    </header>

                    <div className="tr-bot-body">
                      {thinkingText && (
                        <RoomThinkingPanel
                          thinking={thinkingText}
                          isStreaming={isStreaming}
                          hasText={hasRealText}
                          elapsedSec={elapsedSec}
                        />
                      )}

                      {toolCalls.length > 0 && (
                        <RoomToolTracePanel
                          toolCalls={toolCalls}
                          isStreaming={isStreaming}
                          hasText={hasRealText}
                        />
                      )}

                      {isThinkingPlaceholder ? (
                        <div className="thinking" role="status" aria-live="polite">
                          <span /><span /><span />
                          正在思考{elapsedSec > 0 ? `（${elapsedSec}s）` : '…'}
                        </div>
                      ) : isError ? (
                        <RoomErrorCard content={msg.content} />
                      ) : hasRealText ? (
                        <div className="assistant-content">
                          <Markdown streaming={isStreaming}>{msg.content}</Markdown>
                        </div>
                      ) : null}
                    </div>

                    {!isStreaming && (
                      <div className="tr-turn-actions">
                        <button
                          type="button"
                          className={'tr-turn-action' + (copiedId === msg.id ? ' is-copied' : '')}
                          title="复制回复"
                          aria-label="复制回复"
                          onClick={() => handleCopyMessage(msg)}
                        >
                          {copiedId === msg.id ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                        </button>
                        <button
                          type="button"
                          className="tr-turn-action"
                          disabled={busyMessageId === msg.id}
                          title="转为看板任务"
                          aria-label="转为看板任务"
                          onClick={() => void handlePromoteMessage(msg.id)}
                        >
                          <ListPlus size={13} aria-hidden="true" />
                        </button>
                        {durationMs > 0 && (
                          <span className="tr-turn-time">{formatDurationMs(durationMs)}</span>
                        )}
                        {tokens > 0 && (
                          <span className="tr-turn-time">{tokens.toLocaleString()} tok</span>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Native Pi Studio Composer matching Conversation & Temporary Chat */}
      <footer className="tr-composer-dock">
        <div className="tr-composer-wrap">
          {activeRoomTasks.length > 0 && (
            <div className="tr-active-tasks" role="status" aria-live="polite">
              {activeRoomTasks.slice(0, 2).map((task) => {
                const assignee = task.assigneeBotId ? botById.get(task.assigneeBotId) : null;
                const taskStart = task.latestRun?.startedAt || task.updatedAt || task.createdAt;
                const taskElapsedSec = taskStart ? Math.max(0, Math.floor((nowTs - taskStart) / 1000)) : 0;
                return (
                  <div key={task.id} className="tr-active-task-row">
                    <span className="tr-stream-dot" aria-hidden="true" />
                    <Activity size={13} aria-hidden="true" />
                    <span className="tr-active-task-label">
                      <strong>{assignee?.name || 'AI 成员'}</strong>
                      <span>正在{STATUS_LABEL[task.status]} #{task.seqNo} {task.title}</span>
                    </span>
                    {taskElapsedSec > 0 && <span className="tr-active-task-time">{taskElapsedSec}s</span>}
                    {onOpenTask && (
                      <button
                        type="button"
                        className="tr-active-task-btn"
                        onClick={() => onOpenTask(projectCwd, task.id, true)}
                      >
                        查看实况
                      </button>
                    )}
                    <button
                      type="button"
                      className="tr-stop-btn"
                      onClick={() => void window.piApi.teamStopTask(task.id).then(() => reload(true))}
                    >
                      <Square size={10} aria-hidden="true" />
                      停止
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {pickerOpen && activeTrigger && (
            <div
              className="tr-mention-popover"
              role="listbox"
              aria-label={activeTrigger.kind === 'mention' ? '选择群内成员' : '选择群聊命令'}
            >
              <div className="tr-mention-head">
                <span>{activeTrigger.kind === 'mention' ? '频道成员' : '快捷命令'}</span>
                <span>
                  {activeTrigger.kind === 'mention'
                    ? `${mentionMatches.length} / ${members.length}`
                    : `${commandMatches.length}`}
                </span>
              </div>

              <div className="tr-mention-scroll" ref={pickerScrollRef}>
                {activeTrigger.kind === 'mention' ? (
                  members.length === 0 ? (
                    <div className="tr-mention-empty">
                      <span>当前频道尚未加入 AI 成员</span>
                      <button
                        type="button"
                        className="secondary-button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          setDismissedTriggerKey(triggerKey);
                          onManageMembers(room);
                        }}
                      >
                        <UserPlus size={13} aria-hidden="true" />
                        邀请成员
                      </button>
                    </div>
                  ) : (
                    mentionMatches.map((bot, idx) => (
                      <button
                        key={bot.id}
                        type="button"
                        role="option"
                        aria-selected={idx === activeOptionIndex}
                        className={'tr-mention-item' + (idx === activeOptionIndex ? ' is-active' : '')}
                        onMouseMove={() => setActiveOptionIndex(idx)}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => selectActivePickerOption(idx)}
                      >
                        <TeamBotAvatar id={bot.avatarId} />
                        <span className="tr-mention-item-copy">
                          <strong>{bot.name}</strong>
                          {bot.title && <small>{bot.title}</small>}
                        </span>
                        <TeamEngineBadge
                          engineId={bot.engineId}
                          engineModel={bot.engineId && bot.engineId !== 'pi-studio' ? bot.engineModel : bot.model}
                        />
                      </button>
                    ))
                  )
                ) : (
                  commandMatches.map((cmd, idx) => (
                    <button
                      key={cmd.command}
                      type="button"
                      role="option"
                      aria-selected={idx === activeOptionIndex}
                      className={'tr-mention-item' + (idx === activeOptionIndex ? ' is-active' : '')}
                      onMouseMove={() => setActiveOptionIndex(idx)}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => selectActivePickerOption(idx)}
                    >
                      <span className="tr-mention-cmd-icon" aria-hidden="true">
                        {cmd.command === '/plan' ? <Network size={14} /> : <ListPlus size={14} />}
                      </span>
                      <span className="tr-mention-item-copy">
                        <strong>{cmd.command} · {cmd.label}</strong>
                        <small>{cmd.description}</small>
                      </span>
                    </button>
                  ))
                )}
              </div>

              {pickerOptionCount > 0 && (
                <div className="tr-mention-foot" aria-hidden="true">
                  <span>↑↓ 选择</span>
                  <span>Enter / Tab 插入</span>
                  <span>Esc 关闭</span>
                </div>
              )}
            </div>
          )}

          <div className="composer tr-composer">
            <textarea
              ref={inputRef}
              className="tr-composer-input"
              rows={1}
              value={draft}
              aria-autocomplete="list"
              aria-expanded={pickerOpen}
              placeholder="输入消息，输入 @ 选择成员，输入 / 拆解计划或建卡…"
              onChange={(e) => {
                setDraft(e.target.value);
                setCursorPos(e.target.selectionStart ?? e.target.value.length);
              }}
              onClick={(e) => {
                setCursorPos(e.currentTarget.selectionStart ?? draft.length);
              }}
              onKeyUp={(e) => {
                if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'Enter' || e.key === 'Tab' || e.key === 'Escape') {
                  return;
                }
                setCursorPos(e.currentTarget.selectionStart ?? draft.length);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (pickerOpen && pickerOptionCount > 0) {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setActiveOptionIndex((prev) => (prev + 1) % pickerOptionCount);
                    return;
                  }
                  if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setActiveOptionIndex((prev) => (prev - 1 + pickerOptionCount) % pickerOptionCount);
                    return;
                  }
                  if (e.key === 'Enter' || e.key === 'Tab') {
                    e.preventDefault();
                    selectActivePickerOption(Math.min(activeOptionIndex, pickerOptionCount - 1));
                    return;
                  }
                }
                if (pickerOpen && e.key === 'Escape') {
                  e.preventDefault();
                  setDismissedTriggerKey(triggerKey);
                  return;
                }
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
            />

            <div className="tr-composer-bar">
              <div className="tr-composer-left">
                <button
                  type="button"
                  className="tr-tool-btn"
                  title="呼叫频道成员（输入 @）"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => triggerSymbol('@')}
                >
                  <AtSign size={14} aria-hidden="true" />
                  <span>成员</span>
                </button>
                <button
                  type="button"
                  className="tr-tool-btn"
                  title="使用快捷命令（/plan 或 /task）"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => triggerSymbol('/')}
                >
                  <Slash size={13} aria-hidden="true" />
                  <span>命令</span>
                </button>
                <button
                  type="button"
                  role="switch"
                  aria-checked={createTaskMode}
                  className={'tr-tool-btn' + (createTaskMode ? ' is-active' : '')}
                  title="开启后，发送消息的同时自动创建并派发看板任务"
                  onClick={() => setCreateTaskMode((v) => !v)}
                >
                  <Sparkles size={13} aria-hidden="true" />
                  <span>同时建卡</span>
                </button>
              </div>

              <div className="tr-composer-right">
                <button
                  type="button"
                  className={'tr-roster-trigger' + (members.length === 0 ? ' is-empty' : '')}
                  title={memberTooltip}
                  aria-label={members.length > 0 ? `管理频道成员（${members.length} 名成员）` : '邀请 AI 成员'}
                  onClick={() => onManageMembers(room)}
                >
                  {members.length > 0 ? (
                    <>
                      <span className="tr-avatar-stack" aria-hidden="true">
                        {members.slice(0, 4).map((m) => (
                          <TeamBotAvatar key={m.id} id={m.avatarId} />
                        ))}
                      </span>
                      <span className="tr-roster-count">{members.length} 名成员</span>
                      <ChevronDown size={12} className="tr-roster-caret" aria-hidden="true" />
                    </>
                  ) : (
                    <>
                      <UserPlus size={14} className="tr-roster-empty-icon" aria-hidden="true" />
                      <span>邀请成员</span>
                    </>
                  )}
                </button>
                {onOpenBoard && (
                  <button
                    type="button"
                    className="tr-tool-btn tr-board-btn"
                    title="打开本项目协作看板"
                    aria-label="打开协作看板"
                    onClick={onOpenBoard}
                  >
                    <Columns3 size={14} aria-hidden="true" />
                    <span>看板</span>
                  </button>
                )}
                <span className="tr-composer-sep" aria-hidden="true" />
                {dictation && (
                  <button
                    type="button"
                    className={`composer-mic-button ${dictation.isActive ? 'is-active' : ''}`}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => dictation.toggleFromButton({ preferElement: inputRef.current })}
                    aria-label={dictation.isActive ? '结束语音听写' : '语音听写'}
                    title={dictation.isActive
                      ? `点击结束听写 · ${dictation.shortcutLabel}`
                      : dictation.enabled && dictation.ready
                        ? `语音听写 · ${dictation.shortcutLabel}`
                        : '配置语音听写'}
                  >
                    <Mic size={16} aria-hidden="true" />
                  </button>
                )}
                <button
                  type="button"
                  className="send-button"
                  disabled={!draft.trim() || sending}
                  title="发送消息（Enter）"
                  aria-label="发送"
                  onClick={() => void handleSend()}
                >
                  <ArrowUp size={15} aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}

import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  ArrowRight,
  ArrowUp,
  AtSign,
  Brain,
  Check,
  CheckCheck,
  CheckCircle2,
  ClipboardCheck,
  ChevronDown,
  ChevronRight,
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
import type {
  TeamBot,
  TeamDagProposalNode,
  TeamRoom,
  TeamRoomMessage,
  TeamRoomActiveTask,
} from '../../types/team';
import type { useTeamRoomMessages } from './useTeamRoomMessages';
import { TeamBotAvatar } from './TeamBotAvatar';
import { useDictation } from '../speech/DictationProvider';
import { TeamEngineBadge } from './TeamEngineBadge';
import { TeamDagApprovalPreview } from './TeamDagApprovalPreview';
import { describeEscalationDecision, TeamEscalationDecision } from './TeamEscalationDecision';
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
  output?: string;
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
  const liveActive = isStreaming && runningCount > 0;
  const previewRows = isStreaming && (liveActive || !hasText) && !expanded ? toolCalls.slice(-3) : [];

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
            : `执行记录（${toolCalls.length}${failedCount > 0 ? ` · ${failedCount} 项异常` : ''}）`}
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
            const isRunning = tc.status === 'running';
            return (
              <div key={tc.id} className={`tr-activity-row${isRunning ? ' is-running' : ''}`}>
                <span className="tr-activity-step-no">#{stepNo}</span>
                <span className="tr-activity-step-badge">
                  {isShellToolName(tc.name) ? <Terminal size={11} aria-hidden="true" /> : <Wrench size={11} aria-hidden="true" />}
                  {formatToolDisplayName(tc.name)}
                </span>
                <code className="tr-activity-step-cmd" title={cmd || tc.name}>{cmd || tc.name}</code>
                {tc.output && <pre className="tr-tool-output">{tc.output}</pre>}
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
                <span className="tr-activity-status-icon" title={status === 'running' && !isStreaming ? '未收到结束状态' : undefined}>
                  {status === 'running' ? (
                    <Loader2 size={11} className={isStreaming ? 'spin' : undefined} />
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
                {tc.output && <pre className="tr-tool-output">{tc.output}</pre>}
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
            ? `思考摘要${elapsedSec > 0 ? ` · ${elapsedSec}s` : '…'}`
            : `思考摘要 · ${thinking.length} 字`}
        </span>
      </button>
      {open && (
        <div className="tr-thinking-body">{thinking}</div>
      )}
      {!open && isStreaming && userExpanded === null && <div className="tr-thinking-preview">{thinking.slice(-160)}</div>}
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
  visible,
  activity,
  room,
  bots,
  onManageMembers,
  onOpenTask,
}: {
  projectCwd: string;
  visible: boolean;
  activity: ReturnType<typeof useTeamRoomMessages>;
  room: TeamRoom;
  bots: TeamBot[];
  onManageMembers: (room: TeamRoom) => void;
  onOpenTask?: (cwd: string, taskId: string, openWorkbench?: boolean) => void;
}) {
  const toast = useToast();
  const dictation = useDictation();
  const { messages, loading, error, reload } = activity;
  const [activeRoomTasks, setActiveRoomTasks] = useState<TeamRoomActiveTask[]>([]);
  const [nowTs, setNowTs] = useState(() => Date.now());
  const [draft, setDraft] = useState('');
  const [cursorPos, setCursorPos] = useState(0);
  const [dismissedTriggerKey, setDismissedTriggerKey] = useState('');
  const [activeOptionIndex, setActiveOptionIndex] = useState(0);
  const [createTaskMode, setCreateTaskMode] = useState(false);
  const draftCommand = /^\/(plan|task)(?:\s|$)/i.exec(draft.trimStart())?.[1].toLowerCase();
  const sendLabel = draftCommand === 'plan' ? '派发规划任务' : createTaskMode || draftCommand ? '创建并派发任务' : '发送消息';
  const canSend = Boolean(draft.trim()) && !/^\/(plan|task)$/i.test(draft.trim());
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
  }, [draft, visible]);

  useEffect(() => {
    if (!copiedId) return;
    const timer = setTimeout(() => setCopiedId(''), 1600);
    return () => clearTimeout(timer);
  }, [copiedId]);

  const stickToBottomRef = useRef(true);
  const scrollTopRef = useRef(0);
  const hasStreamingMessage = useMemo(
    () => messages.some((m) => Boolean(m.payload?.streaming)),
    [messages],
  );

  useEffect(() => {
    if (!visible || (!hasStreamingMessage && activeRoomTasks.length === 0)) return;
    setNowTs(Date.now());
    const timer = setInterval(() => setNowTs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [visible, hasStreamingMessage, activeRoomTasks.length]);

  useEffect(() => {
    if (!visible) return;
    let generation = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      const request = ++generation;
      try {
        const rows = await window.piApi.teamRoomActiveTasks(room.id);
        if (request === generation) setActiveRoomTasks(rows);
      } catch {
        // Keep the last known task status until the next refresh.
      }
    };
    void refresh();
    const off = window.piApi?.onTeamStateChanged?.((event) => {
      if (event?.workspace && event.workspace !== projectCwd) return;
      if (event?.streaming) {
        if (event.kind === 'task' && event.roomId === room.id && typeof event.preview === 'string') {
          setActiveRoomTasks((rows) => {
            const index = rows.findIndex((row) => row.id === event.id && row.status === 'in_progress');
            if (index < 0 || rows[index].preview === event.preview) return rows;
            const next = [...rows];
            next[index] = { ...rows[index], preview: event.preview };
            return next;
          });
        }
        return;
      }
      if (event?.kind === 'room' && event.id && event.id !== room.id) return;
      if (event?.kind && event.kind !== 'task' && event.kind !== 'room') return;
      if (timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        void refresh();
      }, 80);
    });
    return () => {
      generation += 1;
      if (timer) clearTimeout(timer);
      off?.();
    };
  }, [visible, room.id, projectCwd]);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (!stickToBottomRef.current) el.scrollTop = scrollTopRef.current;
    const onScroll = () => {
      scrollTopRef.current = el.scrollTop;
      const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      stickToBottomRef.current = distanceFromBottom <= 120;
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [visible]);

  useEffect(() => {
    const el = listRef.current;
    if (el && stickToBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [visible, messages]);

  async function handleSend() {
    const text = draft.trim();
    if (!canSend || sending) return;
    stickToBottomRef.current = true;
    setSending(true);
    try {
      const res = await window.piApi.teamSendRoomMessage(room.id, {
        content: text,
        createTask: createTaskMode,
      });
      setDraft((current) => current === draft ? '' : current);
      setCreateTaskMode(false);
      setCursorPos(0);
      setDismissedTriggerKey('');
      if (res.createdTasks.length > 0) {
        toast.success(`已创建 ${res.createdTasks.length} 个协作任务`);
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
      const result = await window.piApi.teamReplyEscalation(messageId, { reply: clean, resume: true });
      setEscalationDrafts((prev) => ({ ...prev, [messageId]: '' }));
      const payload = result.escalation.payload;
      if (payload?.resumeState === 'failed') toast.error(describeEscalationDecision(payload));
      else toast.success(describeEscalationDecision(payload));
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

  if (!visible) return null;

  const isEmptyState = !loading && !error && messages.length === 0;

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
            <div className="tr-chat-intro">
              <h3>{members.length > 0 ? `在「${room.name}」开始协作` : '邀请 AI 成员开始协作'}</h3>
              <p>{
                members.length > 0
                  ? '用 @ 选择成员。要让成员开始工作，开启「派发任务」后发送要求。'
                  : '用上方的「邀请成员」选择参与者。加入后，就能在群聊里给他们分派工作。'
              }</p>
            </div>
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
                    <article key={msg.id} className={`team-room-card is-plan${msg.resolved ? '' : ' is-pending'}`}>
                      <header className="team-room-card-head">
                        <span className="tr-decision-kind"><Network size={15} aria-hidden="true" />{msg.resolved ? '协作计划' : '计划待审批'}</span>
                        <strong>{senderLabel}</strong>
                        {senderBot && <TeamEngineBadge engineId={senderBot.engineId} />}
                        <time>{formatClock(msg.createdAt)}</time>
                      </header>
                      <p className="team-room-msg-text">{msg.content}</p>
                      <TeamDagApprovalPreview nodes={nodes} botById={botById} />
                      <div className="team-room-card-actions">
                        {msg.resolved ? (
                          <span className="team-resolved-tag">
                            <CheckCircle2 size={13} aria-hidden="true" /> 已批准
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
                    <article key={msg.id} className={`team-room-card is-escalation${msg.resolved ? '' : ' is-pending'}`}>
                      <header className="team-room-card-head">
                        <span className="tr-decision-kind"><AlertCircle size={15} aria-hidden="true" />遇阻求助</span>
                        <strong>{senderLabel}</strong>
                        {senderBot && <TeamEngineBadge engineId={senderBot.engineId} />}
                        <time>{formatClock(msg.createdAt)}</time>
                      </header>
                      <p className="team-room-msg-text">{msg.content}</p>
                      {msg.resolved || resolvedReply ? (
                        <TeamEscalationDecision payload={msg.payload} busy={busyMessageId === msg.id}
                          onRetry={msg.resolved ? undefined : () => void handleReplyEscalation(msg.id, resolvedReply)} />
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
                  const review = msg.messageKind === 'review_ready';
                  const pending = review && !msg.resolved;
                  const delivered = msg.messageKind === 'merge_receipt';
                  const Icon = review ? (pending ? ClipboardCheck : CheckCircle2) : delivered ? CheckCheck : Activity;
                  const label = review ? (pending ? '待验收' : '已验收') : delivered ? '已交付' : '任务动态';
                  const payload = msg.payload;
                  const title = typeof payload?.title === 'string' ? payload.title : '';
                  const hasReviewNote = review && title && typeof payload?.reviewNote === 'string';
                  const activity = typeof payload?.activity === 'string' ? payload.activity : '';
                  const [firstLine, ...remainingLines] = msg.content.split('\n');
                  const headline = hasReviewNote ? title : activity || firstLine;
                  const detail = hasReviewNote ? String(payload.reviewNote) : remainingLines.join('\n');
                  return (
                    <article key={msg.id} className={`tr-task-event${pending ? ' is-pending' : ''}${delivered || (review && msg.resolved) ? ' is-complete' : ''}`}>
                      <span className="tr-event-mark"><Icon size={15} aria-hidden="true" /></span>
                      <div className="tr-event-body">
                        <header className="tr-event-head">
                          <strong>{label}</strong>
                          {(activity || hasReviewNote) && typeof payload.seqNo === 'number' && <span className="tr-event-seq">#{payload.seqNo}</span>}
                          {msg.senderType !== 'system' && <span>{senderLabel}</span>}
                          <time>{formatClock(msg.createdAt)}</time>
                        </header>
                        {msg.taskId && onOpenTask && !pending ? (
                          <button type="button" className="tr-event-title tr-event-task-link" title={title ? `打开任务：${title}` : '打开任务工作台'}
                            aria-label={title ? `${headline}，查看任务：${title}` : undefined}
                            onClick={() => onOpenTask(projectCwd, msg.taskId, true)}>
                            {headline} <ChevronRight size={13} aria-hidden="true" />
                          </button>
                        ) : <p className="tr-event-title">{headline}</p>}
                        {hasReviewNote && typeof payload.changedFiles === 'number' && (
                          <div className="tr-event-changes">
                            <span>{payload.changedFiles} 个变更文件</span>
                            {typeof payload.addedLines === 'number' && <span className="tr-lines-added" aria-label={`新增 ${payload.addedLines} 行`}>+{payload.addedLines}</span>}
                            {typeof payload.removedLines === 'number' && <span className="tr-lines-removed" aria-label={`删除 ${payload.removedLines} 行`}>−{payload.removedLines}</span>}
                          </div>
                        )}
                        {review && typeof payload.resultSummary === 'string' && payload.resultSummary && (
                          <p className="tr-event-detail">{payload.resultSummary}</p>
                        )}
                        {detail && <p className="tr-event-detail">{detail}</p>}
                        {pending && msg.taskId && onOpenTask && (
                          <button type="button" className="tr-event-open"
                            onClick={() => onOpenTask(projectCwd, msg.taskId, true)}>
                            查看变更并验收
                            <ArrowRight size={13} aria-hidden="true" />
                          </button>
                        )}
                      </div>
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
                const errorMessage = isError ? String(msg.payload?.errorMessage || msg.content) : '';
                const thinkingText = typeof msg.payload?.thinking === 'string' ? msg.payload.thinking.trim() : '';
                const toolCalls = Array.isArray(msg.payload?.toolCalls)
                  ? (msg.payload.toolCalls as RoomToolCallItem[]).filter((tc) => tc && typeof tc.name === 'string')
                  : [];
                const hasRealText = Boolean(msg.content.trim() && msg.content.trim() !== '正在思考…' && msg.content !== errorMessage);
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
                          <Square size={13} aria-hidden="true" />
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
                          等待成员返回内容{elapsedSec > 0 ? `（${elapsedSec}s）` : '…'}
                        </div>
                      ) : hasRealText ? (
                        <div className="assistant-content">
                          <Markdown streaming={isStreaming}>{msg.content}</Markdown>
                        </div>
                      ) : null}
                      {errorMessage && <RoomErrorCard content={errorMessage} />}
                      {msg.payload?.stopped === true && msg.content !== '回复已取消' && <small>回复已停止</small>}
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
              {activeRoomTasks.map((task) => {
                const assignee = task.assigneeBotId ? botById.get(task.assigneeBotId) : null;
                const taskStart = task.startedAt;
                const taskElapsedSec = taskStart ? Math.max(0, Math.floor((nowTs - taskStart) / 1000)) : 0;
                return (
                  <div key={task.id} className="tr-active-task-row">
                    <span className="tr-stream-dot" aria-hidden="true" />
                    <Activity size={13} aria-hidden="true" />
                    <div className="tr-active-task-copy">
                      <span className="tr-active-task-label">
                        <strong>{assignee?.name || 'AI 成员'}</strong>
                        <span>{STATUS_LABEL[task.status]} · #{task.seqNo} {task.title}</span>
                      </span>
                      {task.preview && <span className="tr-active-task-preview" aria-live="off">{task.preview}</span>}
                    </div>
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
                      <Square size={13} aria-hidden="true" />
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
              aria-label="群聊消息"
              aria-autocomplete="list"
              aria-expanded={pickerOpen}
              placeholder={members.length ? '输入消息，或使用 @成员 与命令…' : '输入消息，邀请成员后可分派任务…'}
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
                  <span>@成员</span>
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
                  title="将本条消息建为任务并派发给成员"
                  disabled={sending}
                  onClick={() => setCreateTaskMode((v) => !v)}
                >
                  <Sparkles size={13} aria-hidden="true" />
                  <span>派发任务</span>
                </button>
              </div>

              <div className="tr-composer-right">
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
                  disabled={!canSend || sending}
                  title={`${sendLabel}（Enter）`}
                  aria-label={sendLabel}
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

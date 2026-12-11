import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  ArrowRight,
  ArrowUp,
  Check,
  CheckCheck,
  CheckCircle2,
  ClipboardCheck,
  ClipboardPlus,
  ChevronDown,
  ChevronRight,
  Copy,
  GitBranch,
  ListPlus,
  MessagesSquare,
  Mic,
  Network,
  ShieldAlert,
  Sparkles,
  Square,
  Trash2,
  UserPlus,
  Zap,
} from 'lucide-react';
import { Markdown } from '../../shared/markdown/Markdown';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { LiveIndicatorGlyph } from '../../shared/ui/LiveIndicatorGlyph';
import { LoadingState } from '../../shared/ui/LoadingState';
import { Select } from '../../shared/ui/Select';
import { useToast } from '../../shared/ui/Toast';
import { WelcomeBackdrop } from '../../shared/ui/WelcomeBackdrop';
import { WelcomeHero } from '../../shared/ui/WelcomeHero';
import type { TodoDetails } from '../../types/chat-types';
import {
  ComposerAtmosphere,
  ComposerAtmosphereDismiss,
  useComposerAtmosphereStyle,
} from '../conversation/composer/ComposerAtmosphere';
import { TurnTaskChecklist } from '../conversation/tasks/TurnTaskChecklist';
import { NarrativeLiveStatus } from '../conversation/transcript/NarrativeWorkstream';
import type {
  TeamBot,
  TeamDagProposalNode,
  TeamRoom,
  TeamRoomMessage,
  TeamRoomActiveTask,
  TeamTask,
} from '../../types/team';
import type { useTeamRoomMessages } from './useTeamRoomMessages';
import { TeamBotAvatar } from './TeamBotAvatar';
import { TeamBotModelPopover } from './TeamBotModelPopover';
import { useDictation } from '../speech/DictationProvider';
import { ENGINE_META, TeamEngineBadge, TeamEngineIcon } from './TeamEngineBadge';
import { TeamDagApprovalPreview } from './TeamDagApprovalPreview';
import { describeEscalationDecision, TeamEscalationDecision } from './TeamEscalationDecision';
import { RUN_STAGE_META, STATUS_LABEL, formatDurationMs, groupRoomRuns, runStageOfStatus } from './team-display';
import {
  applyRoomComposerTrigger,
  detectRoomComposerTrigger,
  filterRoomMentionBots,
  filterRoomSlashCommands,
} from './team-room-mentions';
import {
  resolveRoomLiveLabel,
  TeamWorkstreamBlock,
  type RoomToolCallItem,
  type RoomTraceStep,
} from './TeamTraceBlocks';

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

function classifyRoomErrorTitle(text: string): string {
  const lower = text.toLowerCase();
  if (/model access|model_not_found|unsupported model|模型不可用|无权访问/.test(lower)) return '模型访问受限';
  if (/api key|unauthorized|forbidden|401|403|auth|登录|凭据|token/.test(lower)) return '认证或权限异常';
  if (/rate limit|too many requests|429|quota|insufficient|额度|限流/.test(lower)) return '请求限流或额度不足';
  if (/timeout|timed out|超时/.test(lower)) return '执行超时';
  if (/not found|enoent|未检测到|未安装/.test(lower)) return '引擎或环境异常';
  return '执行失败';
}

function renderErrorTextWithLinks(text: string) {
  const parts = text.split(/(https?:\/\/[^\s<>'"]+)/gi);
  if (parts.length <= 1) return text;
  return parts.map((part, idx) => {
    if (idx % 2 === 1) {
      const cleaned = part.replace(/[.,;:!?)]+$/, '');
      const trailing = part.slice(cleaned.length);
      return (
        <Fragment key={idx}>
          <a
            href={cleaned}
            className="tr-error-link"
            onClick={(event) => {
              event.preventDefault();
              void window.piApi.openLink(cleaned, 'external');
            }}
          >
            {cleaned}
          </a>
          {trailing}
        </Fragment>
      );
    }
    return <Fragment key={idx}>{part}</Fragment>;
  });
}

function formatRoomErrorSummary(cleanBody: string, actionUrl: string): { summary: string; hasExtraRaw: boolean } {
  let text = cleanBody
    .replace(/^(?:internal\s+error|api\s+error|rpc\s+error|error)[:：]\s*/i, '')
    .trim();
  let strippedUrl = false;
  if (actionUrl) {
    // Strip trailing boilerplate sentence that only points to the extracted URL.
    const withoutTail = text
      .replace(/\s*(?:change|manage|update|enable|configure|visit|see|check|open)\b[^.。\n]*https?:\/\/[^\s<>'"]+[.。]?\s*$/i, '')
      .replace(actionUrl, '')
      .replace(/\s+(?:at|in|via|on)\s*[.。]?\s*$/i, '')
      .trim();
    if (withoutTail && withoutTail !== text) {
      text = withoutTail;
      strippedUrl = true;
    }
  }
  text = text.replace(/[.。]+$/, '').trim();
  return { summary: text || cleanBody, hasExtraRaw: strippedUrl };
}

function RoomErrorCard({ content }: { content: string }) {
  const [showRaw, setShowRaw] = useState(false);
  const rawText = String(content || '').trim();
  const agyMarker = rawText.indexOf('AGY_ERROR:');
  let body = rawText;
  let rawDetail = '';
  if (agyMarker !== -1) {
    body = rawText.slice(0, agyMarker).trim();
    rawDetail = rawText.slice(agyMarker).trim();
  } else if (rawText.length > 260) {
    body = `${rawText.slice(0, 220).trim()}…`;
    rawDetail = rawText;
  }
  const cleanBody = body.replace(/^(?:回复失败|执行失败)[:：]\s*/, '').trim() || rawText;
  const title = classifyRoomErrorTitle(rawText);
  const urlMatch = cleanBody.match(/https?:\/\/[^\s<>'"]+/i);
  const actionUrl = urlMatch ? urlMatch[0].replace(/[.,;:!?)]+$/, '') : '';
  const { summary, hasExtraRaw } = formatRoomErrorSummary(cleanBody, actionUrl);
  const candidateDetail = rawDetail || (hasExtraRaw ? cleanBody : rawText);
  const detailText = candidateDetail && candidateDetail.trim() !== summary.trim() ? candidateDetail : '';

  return (
    <div className="tr-error-card" role="alert">
      <div className="tr-error-row">
        <AlertCircle size={14} className="tr-error-icon" aria-hidden="true" />
        <strong className="tr-error-title">{title}</strong>
        {detailText && (
          <button
            type="button"
            className="tr-error-detail-toggle"
            aria-expanded={showRaw}
            onClick={() => setShowRaw((v) => !v)}
          >
            <span>{showRaw ? '收起' : '详情'}</span>
            {showRaw ? <ChevronDown size={11} aria-hidden="true" /> : <ChevronRight size={11} aria-hidden="true" />}
          </button>
        )}
      </div>
      <p className="tr-error-summary">{summary}</p>
      {showRaw && detailText && (
        <div className="tr-error-raw">{renderErrorTextWithLinks(detailText)}</div>
      )}
    </div>
  );
}

function extractPermissionTarget(msg: TeamRoomMessage): string {
  const title = typeof msg.payload?.toolTitle === 'string' ? msg.payload.toolTitle.trim() : '';
  if (title) return title;
  return msg.content.replace(/^.+?请求权限确认[:：]\s*/, '').trim() || msg.content;
}

function isDeniedPermission(msg: TeamRoomMessage): boolean {
  if (msg.payload?.outcome === 'deny' || msg.payload?.resumeState === 'cancelled') return true;
  const reply = typeof msg.payload?.reply === 'string' ? msg.payload.reply : '';
  return /(?:不|勿|别)\s*(?:允许|同意)|拒绝|取消|\b(?:deny|reject|cancel|no)\b/i.test(reply);
}

function AcpPermissionLogGroup({
  items,
  botById,
}: {
  items: TeamRoomMessage[];
  botById: Map<string, TeamBot>;
}) {
  const [expanded, setExpanded] = useState(false);
  const first = items[0];
  const last = items[items.length - 1];
  const botName = (first.senderBotId ? botById.get(first.senderBotId)?.name : '')
    || (typeof first.payload?.botName === 'string' ? first.payload.botName : '')
    || 'Bot';

  if (items.length === 1) {
    const denied = isDeniedPermission(first);
    const target = extractPermissionTarget(first);
    const modeNote = first.payload?.persistPermissionMode
      ? ' · 已设为自动放行'
      : first.payload?.allowAllTurn
        ? ' · 本轮自动放行'
        : '';
    return (
      <div className={`tr-perm-resolved-line${denied ? ' is-denied' : ''}`}>
        <span className="tr-perm-resolved-mark" aria-hidden="true">{denied ? '×' : '✓'}</span>
        <span className="tr-perm-resolved-status">{denied ? '已拒绝' : '已放行'}</span>
        <code className="tr-perm-resolved-target" title={target}>{target}</code>
        {modeNote && <span className="tr-perm-resolved-note">{modeNote}</span>}
        <time className="tr-perm-resolved-time">{formatClock(first.createdAt)}</time>
      </div>
    );
  }

  const deniedCount = items.filter(isDeniedPermission).length;
  const allowedCount = items.length - deniedCount;
  const summaryText = deniedCount === 0
    ? `已放行 ${allowedCount} 项权限`
    : allowedCount === 0
      ? `已拒绝 ${deniedCount} 项权限`
      : `已处理 ${items.length} 项权限（${allowedCount} 放行 · ${deniedCount} 拒绝）`;

  return (
    <div className="tr-perm-group">
      <button
        type="button"
        className="tr-perm-group-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
      >
        <span className={`tr-perm-resolved-mark${deniedCount > 0 && allowedCount === 0 ? ' is-denied' : ''}`} aria-hidden="true">
          {deniedCount > 0 && allowedCount === 0 ? '×' : '✓'}
        </span>
        <span className="tr-perm-group-bot">{botName}</span>
        <span className="tr-perm-group-summary">{summaryText}</span>
        <time className="tr-perm-resolved-time">{formatClock(last.createdAt)}</time>
        {expanded ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
      </button>
      {expanded && (
        <div className="tr-perm-group-list">
          {items.map((item) => {
            const denied = isDeniedPermission(item);
            const target = extractPermissionTarget(item);
            return (
              <div key={item.id} className={`tr-perm-resolved-line is-nested${denied ? ' is-denied' : ''}`}>
                <span className="tr-perm-resolved-mark" aria-hidden="true">{denied ? '×' : '✓'}</span>
                <span className="tr-perm-resolved-status">{denied ? '拒绝' : '放行'}</span>
                <code className="tr-perm-resolved-target" title={target}>{target}</code>
                <time className="tr-perm-resolved-time">{formatClock(item.createdAt)}</time>
              </div>
            );
          })}
        </div>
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
  const confirmation = useActionConfirmation();
  const dictation = useDictation();
  const atmosphereStyle = useComposerAtmosphereStyle();
  const { messages, loading, error, reload } = activity;
  const [activeRoomTasks, setActiveRoomTasks] = useState<TeamRoomActiveTask[]>([]);
  const [roomRuns, setRoomRuns] = useState<TeamTask[]>([]);
  const [existingTaskIds, setExistingTaskIds] = useState<Set<string> | null>(null);
  const [runsExpanded, setRunsExpanded] = useState(false);
  const [nowTs, setNowTs] = useState(() => Date.now());
  const [draft, setDraft] = useState('');
  const [cursorPos, setCursorPos] = useState(0);
  const [dismissedTriggerKey, setDismissedTriggerKey] = useState('');
  const [activeOptionIndex, setActiveOptionIndex] = useState(0);
  const [createTaskMode, setCreateTaskMode] = useState(false);
  const [isolation, setIsolation] = useState<'worktree' | 'workspace'>('worktree');
  const [raceCount, setRaceCount] = useState(1);
  const draftCommand = /^\/(plan|task)(?:\s|$)/i.exec(draft.trimStart())?.[1].toLowerCase();
  const sendLabel = raceCount > 1
    ? `发起 ${raceCount} 路并行竞速`
    : draftCommand === 'plan'
      ? '派发规划任务'
      : createTaskMode || draftCommand
        ? '创建并派发任务'
        : '发送消息';
  const canSend = Boolean(draft.trim()) && !/^\/(plan|task)$/i.test(draft.trim());
  const [sending, setSending] = useState(false);
  const [busyMessageId, setBusyMessageId] = useState('');
  const [copiedId, setCopiedId] = useState('');
  const [escalationDrafts, setEscalationDrafts] = useState<Record<string, string>>({});
  const [modelPickerReq, setModelPickerReq] = useState<{ botId: string; token: number } | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const pickerScrollRef = useRef<HTMLDivElement | null>(null);

  const botById = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);
  const allBotNames = useMemo(() => bots.map((b) => b.name), [bots]);
  const members = useMemo(() => bots.filter((b) => room.botIds.includes(b.id)), [bots, room.botIds]);
  const memberNames = useMemo(() => members.map((m) => m.name), [members]);
  const preferredModelBotId = useMemo(() => {
    if (draft.includes('@') && members.length > 0) {
      const lowerDraft = draft.toLowerCase();
      const sorted = [...members].sort((a, b) => b.name.length - a.name.length);
      const mentioned = sorted.find((m) => lowerDraft.includes(`@${m.name.toLowerCase()}`));
      if (mentioned) return mentioned.id;
    }
    const lead = members.find((m) => m.id === room.leadBotId || m.roleKind === 'lead');
    return lead?.id || members[0]?.id || '';
  }, [draft, members, room.leadBotId]);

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
        const [rows, overview] = await Promise.all([
          window.piApi.teamRoomActiveTasks(room.id),
          window.piApi.teamOverview(projectCwd).catch(() => null),
        ]);
        if (request !== generation) return;
        setActiveRoomTasks(Array.isArray(rows) ? rows : []);
        if (overview && Array.isArray(overview.tasks)) {
          setRoomRuns(overview.tasks.filter((item) => item.roomId === room.id && item.status !== 'cancelled'));
          setExistingTaskIds(new Set(overview.tasks.map((item) => item.id)));
        }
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
      const effectiveRaceCount = members.length >= 2 ? Math.min(raceCount, members.length) : 1;
      const raceBotIds = effectiveRaceCount >= 2 ? members.slice(0, effectiveRaceCount).map((b) => b.id) : undefined;
      const res = await window.piApi.teamSendRoomMessage(room.id, {
        content: text,
        createTask: createTaskMode || Boolean(raceBotIds),
        isolation,
        ...(raceBotIds ? { raceBotIds } : {}),
      });
      setDraft((current) => current === draft ? '' : current);
      setCreateTaskMode(false);
      setRaceCount(1);
      setCursorPos(0);
      setDismissedTriggerKey('');
      if (raceBotIds && res.createdTasks.length > 0) {
        toast.success(`已发起 ${res.createdTasks.length} 路并行竞速`);
      } else if (res.createdTasks.length > 0) {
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

  async function handleReplyEscalation(
    messageId: string,
    replyText: string,
    optionId?: string,
    extra?: { allowAllTurn?: boolean; persistPermissionMode?: TeamBot['enginePermissionMode'] },
  ) {
    const clean = replyText.trim();
    if (!clean) return;
    setBusyMessageId(messageId);
    try {
      const result = await window.piApi.teamReplyEscalation(messageId, {
        reply: clean,
        resume: true,
        ...(optionId ? { optionId } : {}),
        ...(extra?.allowAllTurn ? { allowAllTurn: true } : {}),
        ...(extra?.persistPermissionMode ? { persistPermissionMode: extra.persistPermissionMode } : {}),
      });
      setEscalationDrafts((prev) => ({ ...prev, [messageId]: '' }));
      const payload = result.escalation.payload;
      if (payload?.resumeState === 'failed') {
        toast.error(describeEscalationDecision(payload));
      } else if (extra?.persistPermissionMode) {
        toast.success('已放行，并将该 Bot 切换为自动放行');
      } else if (extra?.allowAllTurn) {
        toast.success('已放行，本轮后续操作将自动允许');
      } else if (payload?.kind !== 'acp_permission') {
        toast.success(describeEscalationDecision(payload));
      }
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
      toast.success(`已转为协作任务 #${res.task.seqNo}`);
      await reload(true);
    } catch (cause) {
      toast.error(cause);
    } finally {
      setBusyMessageId('');
    }
  }

  async function handleQuickAcceptTask(taskId: string, messageId: string) {
    setBusyMessageId(messageId);
    try {
      await window.piApi.teamDeliverTask(taskId, { mode: 'apply' });
      toast.success('已验收完成');
      await reload(true);
    } catch (cause) {
      toast.error(cause);
    } finally {
      setBusyMessageId('');
    }
  }

  async function handleDeleteRun(task: TeamTask) {
    const confirmed = await confirmation.confirm({
      title: `删除任务 #${task.seqNo}？`,
      description: `将永久删除「${task.title}」及其隔离工作树与未合并改动，无法恢复。`,
      confirmLabel: '删除任务',
      tone: 'danger',
    });
    if (!confirmed) return;
    try {
      await window.piApi.teamDeleteTask(task.id);
      setRoomRuns((prev) => prev.filter((item) => item.id !== task.id));
      setExistingTaskIds((prev) => {
        if (!prev) return prev;
        const next = new Set(prev);
        next.delete(task.id);
        return next;
      });
      toast.success(`已删除任务 #${task.seqNo}`);
    } catch (cause) {
      toast.error(cause);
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

  const groupedRuns = useMemo(() => groupRoomRuns(roomRuns), [roomRuns]);
  const maxRaceCount = Math.min(members.length, 4);
  const effectiveRaceCount = raceCount > 1 && maxRaceCount >= 2 ? Math.min(raceCount, maxRaceCount) : 1;
  const composerModeValue = effectiveRaceCount > 1 ? `race:${effectiveRaceCount}` : createTaskMode ? 'task' : 'chat';
  const composerModeOptions = useMemo(() => {
    const opts: Array<{ value: string; label: string; description?: string }> = [
      { value: 'chat', label: '群聊讨论', description: '在频道内直接讨论或 @Bot 回复' },
      { value: 'task', label: '派发任务', description: '作为独立协作任务派发执行并追踪变更' },
    ];
    if (members.length >= 2) {
      const maxN = Math.min(members.length, 4);
      for (let n = 2; n <= maxN; n += 1) {
        opts.push({ value: `race:${n}`, label: `竞速 ×${n}`, description: `由 ${n} 位成员在独立 Worktree 并行实现对比` });
      }
    }
    return opts;
  }, [members.length]);

  const timelineEntries = useMemo(() => {
    type TimelineItem =
      | { kind: 'message'; msg: TeamRoomMessage }
      | { kind: 'perm_group'; key: string; items: TeamRoomMessage[] };
    const entries: TimelineItem[] = [];
    for (const msg of messages) {
      // Hide legacy duplicate human chat bubbles generated for ACP permission clicks.
      if (
        msg.messageKind === 'chat'
        && msg.senderType === 'human'
        && Boolean(msg.payload?.replyToMessageId)
        && /^权限审批[:：]/.test(msg.content)
      ) {
        continue;
      }
      const isResolvedAcpPerm = msg.messageKind === 'escalation'
        && msg.payload?.kind === 'acp_permission'
        && Boolean(msg.resolved || (typeof msg.payload?.reply === 'string' && msg.payload.reply));
      if (isResolvedAcpPerm) {
        const prev = entries[entries.length - 1];
        if (
          prev
          && prev.kind === 'perm_group'
          && prev.items[0].senderBotId === msg.senderBotId
        ) {
          prev.items.push(msg);
          continue;
        }
        entries.push({ kind: 'perm_group', key: `perm-group-${msg.id}`, items: [msg] });
        continue;
      }
      entries.push({ kind: 'message', msg });
    }
    return entries;
  }, [messages]);

  if (!visible) return null;

  const isEmptyState = !loading && !error && messages.length === 0;

  return (
    <div className={'tr-chat-shell' + (isEmptyState ? ' is-empty' : '')}>
      {isEmptyState && <WelcomeBackdrop variant="conversation" />}

      {groupedRuns.length > 0 && (
        <div className="tr-runs-bar" role="region" aria-label="本频道运行进度">
          <div className="tr-runs-inner">
            <button
              type="button"
              className="tr-runs-toggle"
              aria-expanded={runsExpanded}
              onClick={() => setRunsExpanded((prev) => !prev)}
            >
              <span className="tr-runs-toggle-left">
                {runsExpanded ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
                <span className="tr-runs-title">任务进度</span>
                <span className="tr-runs-pills">
                  {groupedRuns.map((group) => (
                    <span key={group.stage} className={`tr-run-pill is-${group.tone}`}>
                      {group.label} {group.tasks.length}
                    </span>
                  ))}
                </span>
              </span>
              <span className="tr-runs-total">{roomRuns.length} 项</span>
            </button>

            {runsExpanded && (
              <div className="tr-runs-list">
                {groupedRuns.flatMap((group) => group.tasks).map((task) => {
                  const assignee = task.assigneeBotId ? botById.get(task.assigneeBotId) : null;
                  const stage = runStageOfStatus(task.status);
                  const stageMeta = stage ? RUN_STAGE_META[stage] : null;
                  const latestRun = task.latestRun;
                  return (
                    <div key={task.id} className="tr-run-row-shell">
                      <button
                        type="button"
                        className="tr-run-row"
                        onClick={() => onOpenTask?.(projectCwd, task.id, true)}
                      >
                        <span className="tr-run-row-seq">#{task.seqNo}</span>
                        {assignee && <TeamBotAvatar id={assignee.avatarId} />}
                        <span className="tr-run-row-title">{task.title}</span>
                        {assignee && <TeamEngineBadge engineId={assignee.engineId} />}
                        {latestRun && (latestRun.addedLines > 0 || latestRun.removedLines > 0) && (
                          <span className="tr-run-row-diff">
                            {latestRun.addedLines > 0 && <em className="is-add">+{latestRun.addedLines}</em>}
                            {latestRun.removedLines > 0 && <em className="is-del">-{latestRun.removedLines}</em>}
                          </span>
                        )}
                        {stageMeta && (
                          <span className={`tr-run-pill is-${stageMeta.tone}`}>{stageMeta.label}</span>
                        )}
                        <ChevronRight size={13} className="tr-run-row-arrow" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="tr-run-delete-btn"
                        title={`删除任务 #${task.seqNo}`}
                        aria-label={`删除任务 #${task.seqNo}`}
                        onClick={() => void handleDeleteRun(task)}
                      >
                        <Trash2 size={12} aria-hidden="true" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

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
              badge="项目协作"
              title={`在「${room.name}」开始协作`}
              subtitle="直接发送需求由主控统筹，或用 @ 点名成员、开启派发与竞速。"
              headingLevel={2}
            />
          )}

          {!isEmptyState && timelineEntries.length > 0 && (
            <div className="tr-messages">
              {timelineEntries.map((entry) => {
                if (entry.kind === 'perm_group') {
                  return <AcpPermissionLogGroup key={entry.key} items={entry.items} botById={botById} />;
                }
                const msg = entry.msg;
                if (msg.messageKind === 'peer_handoff') {
                  return <PeerHandoffItem key={msg.id} msg={msg} botById={botById} />;
                }

                const senderBot = msg.senderBotId ? botById.get(msg.senderBotId) : undefined;
                const senderLabel = msg.senderType === 'human'
                  ? '我'
                  : msg.senderType === 'system'
                    ? '系统调度'
                    : senderBot?.name || 'Bot';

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
                  const isAcpPermission = msg.payload?.kind === 'acp_permission';
                  const acpOptions = Array.isArray(msg.payload?.acpOptions)
                    ? (msg.payload.acpOptions as Array<{ optionId: string; name: string; kind?: string }>)
                    : [];
                  const resolvedReply = typeof msg.payload?.reply === 'string' ? msg.payload.reply : '';

                  if (isAcpPermission && !msg.resolved && !resolvedReply) {
                    const target = extractPermissionTarget(msg);
                    const allowOpt = acpOptions.find((o) => o.kind?.startsWith('allow')) || acpOptions[0];
                    return (
                      <article key={msg.id} className="tr-perm-card is-pending">
                        <header className="tr-perm-card-head">
                          <span className="tr-perm-card-lead">
                            <ShieldAlert size={14} aria-hidden="true" />
                            <strong>{senderLabel}</strong>
                            <span>请求权限</span>
                          </span>
                          <span className="tr-perm-card-meta">
                            {senderBot && <span>{(ENGINE_META[senderBot.engineId || 'pi-studio'] || ENGINE_META['pi-studio']).shortName}</span>}
                            <time>{formatClock(msg.createdAt)}</time>
                          </span>
                        </header>
                        <code className="tr-perm-card-target">{target}</code>
                        <div className="tr-perm-card-actions">
                          {acpOptions.map((opt) => (
                            <button
                              key={opt.optionId}
                              type="button"
                              className={opt.kind?.startsWith('allow') ? 'primary-button tr-perm-btn' : 'secondary-button tr-perm-btn'}
                              disabled={busyMessageId === msg.id}
                              onClick={() => void handleReplyEscalation(msg.id, opt.name, opt.optionId)}
                            >
                              {opt.name}
                            </button>
                          ))}
                          {allowOpt && (
                            <>
                              <span className="tr-perm-actions-sep" aria-hidden="true" />
                              <button
                                type="button"
                                className="tr-perm-policy-btn"
                                disabled={busyMessageId === msg.id}
                                title="允许本次及本轮后续全部工具操作，不修改 Bot 默认策略"
                                onClick={() => void handleReplyEscalation(msg.id, allowOpt.name, allowOpt.optionId, { allowAllTurn: true })}
                              >
                                本轮全部允许
                              </button>
                              {senderBot && (
                                <button
                                  type="button"
                                  className="tr-perm-policy-btn"
                                  disabled={busyMessageId === msg.id}
                                  title={`将「${senderBot.name}」的权限策略切换为全自动，以后不再逐条弹窗`}
                                  onClick={() => void handleReplyEscalation(msg.id, allowOpt.name, allowOpt.optionId, {
                                    allowAllTurn: true,
                                    persistPermissionMode: 'full_auto',
                                  })}
                                >
                                  始终自动放行
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </article>
                    );
                  }

                  return (
                    <article key={msg.id} className={`team-room-card is-escalation${msg.resolved ? '' : ' is-pending'}`}>
                      <header className="team-room-card-head">
                        <span className="tr-decision-kind">
                          {isAcpPermission ? <ShieldAlert size={15} aria-hidden="true" /> : <AlertCircle size={15} aria-hidden="true" />}
                          {isAcpPermission ? '权限确认' : '遇阻求助'}
                        </span>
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
                          {isAcpPermission && acpOptions.length > 0 ? (
                            <div className="team-escalation-options">
                              {acpOptions.map((opt) => (
                                <button
                                  key={opt.optionId}
                                  type="button"
                                  className={opt.kind?.startsWith('allow') ? 'primary-button' : 'secondary-button'}
                                  disabled={busyMessageId === msg.id}
                                  onClick={() => void handleReplyEscalation(msg.id, opt.name, opt.optionId)}
                                >
                                  {opt.name}
                                </button>
                              ))}
                            </div>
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
                                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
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
                        </>
                      )}
                    </article>
                  );
                }

                if (msg.messageKind === 'review_ready' || msg.messageKind === 'task_card' || msg.messageKind === 'merge_receipt') {
                  const review = msg.messageKind === 'review_ready';
                  const payload = msg.payload;
                  const isTaskDeleted = Boolean(
                    payload?.taskDeleted
                    || (!msg.taskId && typeof payload?.seqNo === 'number')
                    || (msg.taskId && existingTaskIds !== null && !existingTaskIds.has(msg.taskId)),
                  );
                  const pending = review && !msg.resolved && !isTaskDeleted;
                  const delivered = msg.messageKind === 'merge_receipt';
                  const title = typeof payload?.title === 'string' ? payload.title : '';
                  const hasReviewNote = review && title && typeof payload?.reviewNote === 'string';
                  const activity = typeof payload?.activity === 'string' ? payload.activity : '';
                  const [firstLine, ...remainingLines] = msg.content.split('\n');
                  const isPromotedTask = !review && !delivered && !activity && Boolean(title)
                    && (Boolean(payload?.promoted) || /^已将消息转为(?:看板|协作)任务/.test(firstLine));
                  const Icon = review
                    ? (pending ? ClipboardCheck : CheckCircle2)
                    : delivered
                      ? CheckCheck
                      : isPromotedTask
                        ? ClipboardPlus
                        : Activity;
                  const label = review
                    ? (pending ? '待验收' : '已验收')
                    : delivered
                      ? '已交付'
                      : isPromotedTask
                        ? '已转为协作任务'
                        : '任务动态';
                  const headline = hasReviewNote
                    ? title
                    : isPromotedTask
                      ? title
                      : (activity || firstLine);
                  const detail = hasReviewNote ? String(payload.reviewNote) : remainingLines.join('\n');
                  const showSeq = typeof payload?.seqNo === 'number' && (activity || hasReviewNote || isPromotedTask);
                  const isClickableCard = Boolean(msg.taskId && onOpenTask && !pending && !isTaskDeleted);
                  return (
                    <article
                      key={msg.id}
                      className={`tr-task-event${pending ? ' is-pending' : ''}${delivered || (review && msg.resolved) ? ' is-complete' : ''}${isClickableCard ? ' is-clickable' : ''}${isTaskDeleted ? ' is-deleted' : ''}`}
                    >
                      <span className="tr-event-mark"><Icon size={14} aria-hidden="true" /></span>
                      <div className="tr-event-body">
                        <header className="tr-event-head">
                          <strong>{label}</strong>
                          {showSeq && <span className="tr-event-seq">#{String(payload.seqNo)}</span>}
                          {isTaskDeleted && <span className="tr-event-deleted-tag">已删除</span>}
                          {msg.senderType !== 'system' && <span>{senderLabel}</span>}
                          <time>{formatClock(msg.createdAt)}</time>
                        </header>
                        {isClickableCard ? (
                          <button
                            type="button"
                            className="tr-event-title tr-event-task-link"
                            title={title ? `打开任务：${title}` : '打开任务详情'}
                            aria-label={title ? `${headline}，查看任务：${title}` : undefined}
                            onClick={() => onOpenTask!(projectCwd, msg.taskId, true)}
                          >
                            <span className="tr-event-task-text">{headline}</span>
                            <span className="tr-event-task-cta">
                              查看详情
                              <ChevronRight size={13} aria-hidden="true" />
                            </span>
                          </button>
                        ) : <p className="tr-event-title">{headline}</p>}
                        {hasReviewNote && typeof payload.changedFiles === 'number' && (
                          <div className="tr-event-changes">
                            <span>{payload.changedFiles} 个变更文件</span>
                            {typeof payload.addedLines === 'number' && <span className="tr-lines-added" aria-label={`新增 ${payload.addedLines} 行`}>+{payload.addedLines}</span>}
                            {typeof payload.removedLines === 'number' && <span className="tr-lines-removed" aria-label={`删除 ${payload.removedLines} 行`}>−{payload.removedLines}</span>}
                          </div>
                        )}
                        {review && !payload.hasLiveMessage && typeof payload.resultSummary === 'string' && payload.resultSummary && (
                          <p className="tr-event-detail">{payload.resultSummary}</p>
                        )}
                        {detail && <p className="tr-event-detail">{detail}</p>}
                        {pending && msg.taskId && (
                          <div className="tr-event-actions">
                            {Number(payload.changedFiles || 0) === 0 ? (
                              <>
                                <button
                                  type="button"
                                  className="tr-event-open"
                                  disabled={busyMessageId === msg.id}
                                  onClick={() => void handleQuickAcceptTask(msg.taskId, msg.id)}
                                >
                                  <Check size={13} aria-hidden="true" />
                                  {busyMessageId === msg.id ? '处理中…' : '验收完成'}
                                </button>
                                {onOpenTask && (
                                  <button
                                    type="button"
                                    className="tr-event-secondary"
                                    onClick={() => onOpenTask(projectCwd, msg.taskId, true)}
                                  >
                                    任务详情
                                  </button>
                                )}
                              </>
                            ) : onOpenTask ? (
                              <button type="button" className="tr-event-open"
                                onClick={() => onOpenTask(projectCwd, msg.taskId, true)}>
                                查看变更并验收
                                <ArrowRight size={13} aria-hidden="true" />
                              </button>
                            ) : null}
                          </div>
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
                          title="转为协作任务"
                          aria-label="转为协作任务"
                          onClick={() => void handlePromoteMessage(msg.id)}
                        >
                          <ClipboardPlus size={13} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  );
                }

                const isStreaming = Boolean(msg.payload?.streaming);
                const isTaskRun = Boolean(msg.payload?.taskRun && msg.taskId);
                const taskSeqNo = typeof msg.payload?.seqNo === 'number' ? msg.payload.seqNo : 0;
                const changedFiles = Number(msg.payload?.changedFiles || 0);
                const addedLines = Number(msg.payload?.addedLines || 0);
                const removedLines = Number(msg.payload?.removedLines || 0);
                const isError = Boolean(msg.payload?.error);
                const errorMessage = isError ? String(msg.payload?.errorMessage || msg.content) : '';
                const thinkingText = typeof msg.payload?.thinking === 'string' ? msg.payload.thinking.trim() : '';
                const toolCalls = Array.isArray(msg.payload?.toolCalls)
                  ? (msg.payload.toolCalls as RoomToolCallItem[]).filter((tc) => tc && typeof tc.name === 'string')
                  : [];
                const traceSteps = Array.isArray(msg.payload?.steps)
                  ? (msg.payload.steps as RoomTraceStep[]).filter((step) => (
                      step && (step.kind === 'thinking' ? Boolean(step.text?.trim()) : Boolean(step.name))
                    ))
                  : [];
                const rawTodoDetails = msg.payload?.todoDetails as TodoDetails | undefined;
                const todoDetails = rawTodoDetails && Array.isArray(rawTodoDetails.tasks) && rawTodoDetails.tasks.length > 0
                  ? rawTodoDetails
                  : null;
                const hasRealText = Boolean(msg.content.trim() && msg.content.trim() !== '正在思考…' && msg.content !== errorMessage);
                const hasWorkstream = Boolean(traceSteps.length > 0 || thinkingText || toolCalls.length > 0);
                const liveStatusLabel = isStreaming
                  ? resolveRoomLiveLabel({
                      steps: traceSteps,
                      toolCalls,
                      thinking: thinkingText,
                      hasText: hasRealText,
                      todo: todoDetails,
                      cwd: projectCwd,
                    })
                  : '';
                const durationMs = Number(msg.payload?.durationMs || 0);
                const tokens = Number(msg.payload?.tokens || 0);
                const startedAt = Number(msg.payload?.startedAt || msg.createdAt || 0);

                const engineMeta = ENGINE_META[senderBot?.engineId || 'pi-studio'] || ENGINE_META['pi-studio'];
                const botModelLabel = senderBot
                  ? (senderBot.engineId && senderBot.engineId !== 'pi-studio' ? senderBot.engineModel : senderBot.model)
                  : '';

                return (
                  <article key={msg.id} className={`tr-turn is-bot${isStreaming ? ' is-streaming' : ''}`}>
                    <div className="tr-bot-layout">
                      <div className="tr-bot-rail">
                        <div className="tr-bot-avatar-stack">
                          {senderBot && <TeamBotAvatar id={senderBot.avatarId} />}
                          {senderBot && (
                            <span className="tr-bot-engine-crest" title={engineMeta.shortName}>
                              <TeamEngineIcon engineId={senderBot.engineId} size={10} />
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="tr-bot-column">
                        <header className="tr-bot-head">
                          <div className="tr-bot-identity">
                            <div className="tr-bot-name-row">
                              <strong>{senderLabel}</strong>
                              {isTaskRun && taskSeqNo > 0 && (
                                <span className="tr-task-seq-tag">#{taskSeqNo}</span>
                              )}
                            </div>
                            <div className="tr-bot-meta-row">
                              {senderBot && members.some((m) => m.id === senderBot.id) ? (
                                <button
                                  type="button"
                                  className="tr-bot-model-btn"
                                  title={`切换 ${senderBot.name} 的模型与推理强度`}
                                  onClick={() => setModelPickerReq({ botId: senderBot.id, token: Date.now() })}
                                >
                                  <span>{engineMeta.shortName}</span>
                                  {botModelLabel && (
                                    <>
                                      <span className="tr-meta-dot" aria-hidden="true">·</span>
                                      <span className="tr-bot-model">{botModelLabel}</span>
                                    </>
                                  )}
                                </button>
                              ) : (
                                <>
                                  <span>{engineMeta.shortName}</span>
                                  {botModelLabel && (
                                    <>
                                      <span className="tr-meta-dot" aria-hidden="true">·</span>
                                      <span className="tr-bot-model" title={botModelLabel}>{botModelLabel}</span>
                                    </>
                                  )}
                                </>
                              )}
                              {!isStreaming && (
                                <>
                                  <span className="tr-meta-dot" aria-hidden="true">·</span>
                                  <time>{formatClock(msg.createdAt)}</time>
                                </>
                              )}
                            </div>
                          </div>
                          {isStreaming && (
                            <button
                              type="button"
                              className="tr-stop-btn"
                              onClick={() => void (isTaskRun
                                ? window.piApi.teamStopTask(msg.taskId).then(() => reload(true))
                                : window.piApi.teamStopRoomReply(msg.id))}
                            >
                              <Square size={11} aria-hidden="true" />
                              停止
                            </button>
                          )}
                        </header>

                        <div className="tr-bot-body">
                          {hasWorkstream && (
                            <TeamWorkstreamBlock
                              steps={traceSteps}
                              thinking={thinkingText}
                              toolCalls={toolCalls}
                              isStreaming={isStreaming}
                              hasText={hasRealText}
                              cwd={projectCwd}
                            />
                          )}

                          {hasRealText && (
                            <div className="assistant-content">
                              <Markdown streaming={isStreaming} mentionNames={allBotNames}>{msg.content}</Markdown>
                            </div>
                          )}
                          {todoDetails && (
                            <TurnTaskChecklist details={todoDetails} live={isStreaming} />
                          )}
                          {errorMessage && <RoomErrorCard content={errorMessage} />}
                          {msg.payload?.stopped === true && msg.content !== '回复已取消' && <small>回复已停止</small>}
                          {isStreaming && (
                            <NarrativeLiveStatus startedAt={startedAt} label={liveStatusLabel} />
                          )}
                        </div>

                        {!isStreaming && (
                          <div className="tr-turn-actions">
                            <button
                              type="button"
                              className={'tr-turn-action' + (copiedId === msg.id ? ' is-copied' : '')}
                              title={isError ? '复制错误信息' : '复制回复'}
                              aria-label={isError ? '复制错误信息' : '复制回复'}
                              onClick={() => handleCopyMessage(msg)}
                            >
                              {copiedId === msg.id ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                            </button>
                            {(!isError || hasRealText) && (
                              <button
                                type="button"
                                className="tr-turn-action"
                                disabled={busyMessageId === msg.id}
                                title="转为协作任务"
                                aria-label="转为协作任务"
                                onClick={() => void handlePromoteMessage(msg.id)}
                              >
                                <ClipboardPlus size={13} aria-hidden="true" />
                              </button>
                            )}
                            {durationMs > 0 && (
                              <span className="tr-turn-time">{formatDurationMs(durationMs)}</span>
                            )}
                            {tokens > 0 && (
                              <span className="tr-turn-time">{tokens.toLocaleString()} tok</span>
                            )}
                            {isTaskRun && changedFiles > 0 && onOpenTask
                              && !(existingTaskIds !== null && !existingTaskIds.has(msg.taskId)) && (
                              <button
                                type="button"
                                className="tr-diff-inline-btn"
                                onClick={() => onOpenTask(projectCwd, msg.taskId, true)}
                              >
                                <span>{changedFiles} 文件</span>
                                {addedLines > 0 && <em className="is-add">+{addedLines}</em>}
                                {removedLines > 0 && <em className="is-del">-{removedLines}</em>}
                                <span>查看变更</span>
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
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
          {(() => {
            const liveTaskIds = new Set(
              messages
                .filter((m) => Boolean(m.payload?.streaming && m.payload?.taskRun && m.taskId))
                .map((m) => m.taskId),
            );
            const fallbackActiveTasks = activeRoomTasks.filter((task) => !liveTaskIds.has(task.id));
            if (fallbackActiveTasks.length === 0) return null;
            return (
            <div className="tr-active-tasks" role="status" aria-live="polite">
              {fallbackActiveTasks.map((task) => {
                const assignee = task.assigneeBotId ? botById.get(task.assigneeBotId) : null;
                const taskStart = task.startedAt;
                const taskElapsedSec = taskStart ? Math.max(0, Math.floor((nowTs - taskStart) / 1000)) : 0;
                return (
                  <div key={task.id} className="tr-active-task-row">
                    <LiveIndicatorGlyph />
                    <div className="tr-active-task-copy">
                      <span className="tr-active-task-label">
                        <strong>{assignee?.name || 'Bot'}</strong>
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
                        详情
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
            );
          })()}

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
                      <span>当前频道尚未加入 Bot</span>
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
                        选择 Bots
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

          <div className={`composer tr-composer${hasStreamingMessage || activeRoomTasks.length > 0 || sending ? ' is-working' : ''}`}>
            <ComposerAtmosphere style={atmosphereStyle} />
            <textarea
              ref={inputRef}
              className="tr-composer-input"
              rows={1}
              value={draft}
              aria-label="群聊消息"
              aria-autocomplete="list"
              aria-expanded={pickerOpen}
              placeholder="直接输入需求由主控统筹，或 @Bot / 开启派发与竞速…"
              onChange={(e) => {
                setDraft(e.target.value);
                setCursorPos(e.target.selectionStart ?? e.target.value.length);
              }}
              onClick={(e) => {
                setCursorPos(e.currentTarget.selectionStart ?? draft.length);
              }}
              onKeyUp={(e) => {
                if (e.nativeEvent.isComposing) return;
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

            <div className="composer-bar tr-composer-bar">
              <div className="composer-left tr-composer-left">
                <span className="composer-mode" title="选择本条消息的协作方式">
                  <Select
                    label="协作方式"
                    className="composer-mode-select"
                    value={composerModeValue}
                    disabled={sending}
                    options={composerModeOptions}
                    leadingIcon={
                      raceCount > 1
                        ? <Zap aria-hidden="true" />
                        : createTaskMode
                          ? <Sparkles aria-hidden="true" />
                          : <MessagesSquare aria-hidden="true" />
                    }
                    onChange={(val) => {
                      if (val === 'chat') {
                        setCreateTaskMode(false);
                        setRaceCount(1);
                      } else if (val === 'task') {
                        setCreateTaskMode(true);
                        setRaceCount(1);
                      } else if (val.startsWith('race:')) {
                        const n = Number(val.slice(5)) || 2;
                        setCreateTaskMode(false);
                        setRaceCount(n);
                      }
                    }}
                  />
                </span>
                {(createTaskMode || raceCount > 1) && (
                  <span className="composer-mode" title="任务执行目录策略">
                    <Select
                      label="工作区隔离"
                      className="composer-mode-select"
                      value={isolation}
                      disabled={sending}
                      options={[
                        { value: 'worktree', label: 'Worktree 隔离', description: '在独立 Git Worktree 中改动，不污染主目录' },
                        { value: 'workspace', label: '主目录', description: '直接在当前项目目录中修改文件' },
                      ]}
                      leadingIcon={<GitBranch aria-hidden="true" />}
                      onChange={(val) => setIsolation(val === 'workspace' ? 'workspace' : 'worktree')}
                    />
                  </span>
                )}
              </div>

              <div className="composer-right tr-composer-right">
                <ComposerAtmosphereDismiss style={atmosphereStyle} />
                {members.length > 0 && (
                  <TeamBotModelPopover
                    bots={members}
                    preferredBotId={preferredModelBotId}
                    openRequest={modelPickerReq}
                    disabled={sending}
                  />
                )}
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
      {confirmation.dialog}
    </div>
  );
}

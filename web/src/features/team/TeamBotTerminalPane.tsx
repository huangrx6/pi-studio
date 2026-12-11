import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AlertTriangle,
  ArrowRight,
  ExternalLink,
  GitBranch,
  Maximize2,
  Minimize2,
  Moon,
  Play,
  RotateCw,
  Share2,
  Square,
} from 'lucide-react';
import { FitAddon } from '@xterm/addon-fit';
import { SerializeAddon } from '@xterm/addon-serialize';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import type {
  TeamBot,
  TeamBotTerminalSlot,
  TeamRoomMessage,
  TeamTaskTranscript,
} from '../../types/team';
import { JumpToLatestButton } from '../../shared/ui/JumpToLatestButton';
import { TuiTranscriptView, type TuiTranscriptEntry, type TuiToolStep } from '../../shared/ui/TuiTranscriptView';
import { useToast } from '../../shared/ui/Toast';
import { LiveIndicatorGlyph } from '../../shared/ui/LiveIndicatorGlyph';
import { restoreTerminalReplay } from '../terminal/terminal-replay';
import { studioTerminalTheme } from '../terminal/terminal-themes';
import { TeamBotAvatar } from './TeamBotAvatar';
import { ENGINE_META, TeamEngineIcon } from './TeamEngineBadge';
import { formatDurationMs } from './team-display';
import { groupStructuredTranscript } from './TeamTraceBlocks';
import { teamTranscriptText } from './team-transcript';
import { teamWebglPool } from './team-webgl-pool';

const GRID_SCROLLBACK = 2000;
const ZOOMED_SCROLLBACK = 5000;

export type TeamBotTerminalPaneHandle = {
  write: (data: string) => void;
  applySlotReplay: (slot: TeamBotTerminalSlot, isCurrent: () => boolean) => Promise<boolean>;
  fit: () => void;
  focus: () => void;
  captureSnapshot: () => string;
  sendToChat: () => void;
};

function toTuiEntries(
  messages: TeamRoomMessage[],
  slot: TeamBotTerminalSlot,
  bot?: TeamBot,
  existingTaskIds?: Set<string> | null,
  onOpenTask?: (taskId: string) => void,
): TuiTranscriptEntry[] {
  return messages.map<TuiTranscriptEntry>((msg) => {
    const payload = msg.payload || {};
    if (msg.messageKind === 'task_card' || msg.messageKind === 'review_ready' || msg.messageKind === 'merge_receipt') {
      const review = msg.messageKind === 'review_ready';
      const delivered = msg.messageKind === 'merge_receipt';
      const title = typeof payload.title === 'string' ? payload.title : '';
      const activity = typeof payload.activity === 'string' ? payload.activity : '';
      const firstLine = msg.content.split('\n')[0] || '';
      const isPromotedTask = !review && !delivered && !activity && Boolean(title)
        && (Boolean(payload.promoted) || /^已将消息转为(?:看板|协作)任务/.test(firstLine));
      const eventDeleted = Boolean(
        payload.taskDeleted
        || (!msg.taskId && typeof payload.seqNo === 'number')
        || (msg.taskId && existingTaskIds && !existingTaskIds.has(msg.taskId)),
      );
      const eventLabel = review
        ? (msg.resolved || eventDeleted ? '已验收' : '待验收')
        : delivered
          ? '已交付'
          : isPromotedTask
            ? '已转为协作任务'
            : '任务动态';
      return {
        id: msg.id,
        role: 'event',
        content: isPromotedTask ? title : (title || activity || firstLine),
        eventLabel,
        eventSeqNo: typeof payload.seqNo === 'number' ? payload.seqNo : undefined,
        eventDeleted,
        eventTaskId: msg.taskId || undefined,
        onOpenTask,
      };
    }
    const isHuman = msg.senderType === 'human';
    const rawTools = Array.isArray(payload.toolCalls)
      ? (payload.toolCalls as TuiToolStep[]).filter((t) => t && typeof t.name === 'string')
      : [];
    const durationMs = Number(payload.durationMs || 0);
    const tokens = Number(payload.tokens || 0);
    return {
      id: msg.id,
      role: isHuman ? 'user' : 'assistant',
      agentLabel: slot.botName,
      modelLabel: bot?.engineModel || bot?.model || slot.engineName,
      content: msg.content,
      thinking: typeof payload.thinking === 'string' ? payload.thinking : '',
      toolCalls: rawTools,
      error: payload.error ? String(payload.errorMessage || msg.content) : '',
      streaming: Boolean(payload.streaming),
      durationLabel: durationMs > 0 ? formatDurationMs(durationMs) : '',
      tokens,
    };
  });
}

function readTerminalFontFamily(): string {
  try {
    const mono = getComputedStyle(document.documentElement).getPropertyValue('--mono').trim();
    return mono ? `"Studio Terminal Symbols", ${mono}` : '"Studio Terminal Symbols", monospace';
  } catch {
    return 'monospace';
  }
}

function statusMeta(slot: TeamBotTerminalSlot): { label: string; tone: string } {
  if (slot.kind === 'task_mirror') {
    return { label: '执行中', tone: 'running' };
  }
  if (slot.kind === 'durable_pane') {
    return { label: '内置', tone: 'durable' };
  }
  if (slot.awaitingInput || slot.status === 'awaiting_input') {
    return { label: '等待确认', tone: 'awaiting' };
  }
  switch (slot.status) {
    case 'running':
      return { label: '运行中', tone: 'running' };
    case 'starting':
      return { label: '启动中', tone: 'starting' };
    case 'hibernated':
      return { label: '已休眠', tone: 'hibernated' };
    case 'exited':
      return { label: slot.exitCode === 0 ? '已退出' : `退出 (${slot.exitCode ?? '?'})`, tone: 'exited' };
    case 'error':
      return { label: '异常', tone: 'error' };
    default:
      return { label: '待启动', tone: 'idle' };
  }
}

export const TeamBotTerminalPane = forwardRef<
  TeamBotTerminalPaneHandle,
  {
    slot: TeamBotTerminalSlot;
    bot?: TeamBot;
    roomMessages: TeamRoomMessage[];
    existingTaskIds?: Set<string> | null;
    starting: boolean;
    focused: boolean;
    compact: boolean;
    zoomed: boolean;
    hiddenByZoom: boolean;
    hideHeader?: boolean;
    hideInlineInput?: boolean;
    onFocus: () => void;
    onToggleZoom: () => void;
    onStart: (options?: { resume?: boolean; forceRestart?: boolean }) => void;
    onHibernate: (snapshot: string) => void;
    onStop: () => void;
    onWrite: (data: string) => void;
    onResize: (cols: number, rows: number) => void;
    onSendSummaryToChat: (text: string) => void;
    onOpenTask?: (taskId: string) => void;
    onSendDurablePrompt: (text: string) => Promise<void>;
    onSteerTask: (taskId: string, text: string, runId: string) => Promise<void>;
  }
>(function TeamBotTerminalPane(
  {
    slot,
    bot,
    roomMessages,
    existingTaskIds,
    starting,
    focused,
    compact,
    zoomed,
    hiddenByZoom,
    hideHeader,
    hideInlineInput,
    onFocus,
    onToggleZoom,
    onStart,
    onHibernate,
    onStop,
    onWrite,
    onResize,
    onSendSummaryToChat,
    onOpenTask,
    onSendDurablePrompt,
    onSteerTask,
  },
  ref,
) {
  const toast = useToast();
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const serializeRef = useRef<SerializeAddon | null>(null);
  const webglRef = useRef<WebglAddon | null>(null);
  const onWriteRef = useRef(onWrite);
  const onResizeRef = useRef(onResize);
  const onFocusRef = useRef(onFocus);
  onWriteRef.current = onWrite;
  onResizeRef.current = onResize;
  onFocusRef.current = onFocus;

  const [scrolledUp, setScrolledUp] = useState(false);
  const [mirrorTranscript, setMirrorTranscript] = useState<TeamTaskTranscript | null>(null);
  const [inlinePrompt, setInlinePrompt] = useState('');
  const [inlineSending, setInlineSending] = useState(false);

  const leaseKey = `${slot.roomId}:${slot.botId}`;
  const currentTranscript = mirrorTranscript?.taskId === slot.activeTaskId ? mirrorTranscript : null;
  const isPty = slot.kind === 'pty';
  const recentReview = useMemo(() => {
    if (!isPty || slot.status !== 'idle') return undefined;
    for (let i = roomMessages.length - 1; i >= 0; i--) {
      const message = roomMessages[i];
      if (message.messageKind !== 'review_ready' || message.senderBotId !== slot.botId || !message.taskId) continue;
      if (message.payload?.taskDeleted || (existingTaskIds && !existingTaskIds.has(message.taskId))) continue;
      return message;
    }
    return undefined;
  }, [existingTaskIds, isPty, slot.status, roomMessages, slot.botId]);
  const recentReply = useMemo(() => {
    if (!isPty || slot.status !== 'idle' || starting) return undefined;
    for (let i = roomMessages.length - 1; i >= 0; i--) {
      const message = roomMessages[i];
      if (message.senderType !== 'bot' || message.senderBotId !== slot.botId || message.messageKind !== 'chat') continue;
      if (message.payload.streaming || !recentReview || message.createdAt > recentReview.createdAt) return message;
      break;
    }
    return undefined;
  }, [isPty, slot.status, slot.botId, starting, roomMessages, recentReview]);
  const mirroring = slot.kind === 'task_mirror';
  const transcriptTaskId = mirroring ? slot.activeTaskId : (!recentReply ? recentReview?.taskId : undefined);
  const lastOutput = useMemo(() => {
    if (!recentReview || mirrorTranscript?.taskId !== recentReview.taskId) return '';
    for (let i = mirrorTranscript.messages.length - 1; i >= 0; i--) {
      const message = mirrorTranscript.messages[i];
      if (message.role !== 'assistant') continue;
      const output = teamTranscriptText(message.content, true).trim();
      if (output) return output.slice(-1200).split('\n').slice(-5).join('\n');
    }
    return '';
  }, [recentReview, mirrorTranscript]);
  const meta = starting ? { label: '启动中', tone: 'starting' }
    : recentReply?.payload.streaming ? { label: '回复中', tone: 'running' }
    : statusMeta(slot);
  const engineShort = ENGINE_META[slot.engineId]?.shortName || slot.engineName;
  const zoomLabel = compact ? '在终端墙中放大' : zoomed ? '还原终端大小' : '放大终端';

  const syncTerminalTheme = useCallback(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.theme = studioTerminalTheme();
    term.clearTextureAtlas();
  }, []);

  const detachWebgl = useCallback(() => {
    const addon = webglRef.current;
    if (!addon) return;
    webglRef.current = null;
    try {
      addon.dispose();
    } catch {
      // Ignore double-dispose.
    }
  }, []);

  const tryAcquireWebgl = useCallback(() => {
    const term = termRef.current;
    if (!term || !isPty || hiddenByZoom) return;
    if (webglRef.current) {
      teamWebglPool.acquire(leaseKey, { release: detachWebgl });
      return;
    }
    teamWebglPool.acquire(leaseKey, { release: detachWebgl });
    try {
      const addon = new WebglAddon();
      addon.onContextLoss(() => {
        detachWebgl();
        teamWebglPool.release(leaseKey);
      });
      term.loadAddon(addon);
      webglRef.current = addon;
    } catch {
      teamWebglPool.release(leaseKey);
    }
  }, [detachWebgl, hiddenByZoom, isPty, leaseKey]);

  // Mount xterm.js instance once for PTY panes.
  useEffect(() => {
    if (!isPty || !hostRef.current) return;
    const container = hostRef.current;

    const term = new Terminal({
      allowProposedApi: true,
      cursorBlink: true,
      fontFamily: readTerminalFontFamily(),
      fontSize: 12.5,
      lineHeight: 1.32,
      scrollback: GRID_SCROLLBACK,
      convertEol: false,
      theme: studioTerminalTheme(),
    });

    const fitAddon = new FitAddon();
    const serializeAddon = new SerializeAddon();
    const unicode11 = new Unicode11Addon();
    const webLinks = new WebLinksAddon((_ev, uri) => {
      void window.piApi?.openLink?.(uri, 'external');
    });

    term.loadAddon(fitAddon);
    term.loadAddon(serializeAddon);
    term.loadAddon(unicode11);
    term.loadAddon(webLinks);
    try {
      term.unicode.activeVersion = '11';
    } catch {
      // Ignore if unicode11 activation fails.
    }

    term.open(container);
    termRef.current = term;
    fitRef.current = fitAddon;
    serializeRef.current = serializeAddon;

    const dataSub = term.onData((data) => {
      onWriteRef.current(data);
    });

    const scrollSub = term.onScroll(() => {
      const buf = term.buffer.active;
      setScrolledUp(buf.baseY - buf.viewportY > 2);
    });

    const onDomFocus = () => onFocusRef.current();
    term.textarea?.addEventListener('focus', onDomFocus);

    // Sync xterm palette whenever app light/dark theme flips.
    const themeObserver = new MutationObserver(() => syncTerminalTheme());
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-palette'],
    });

    requestAnimationFrame(() => {
      try {
        fitAddon.fit();
        if (term.cols > 0 && term.rows > 0) {
          onResizeRef.current(term.cols, term.rows);
        }
      } catch {
        // Container may still be hidden.
      }
    });

    return () => {
      themeObserver.disconnect();
      term.textarea?.removeEventListener('focus', onDomFocus);
      dataSub.dispose();
      scrollSub.dispose();
      teamWebglPool.release(leaseKey);
      detachWebgl();
      fitRef.current = null;
      serializeRef.current = null;
      termRef.current = null;
      term.dispose();
    };
  }, [detachWebgl, isPty, leaseKey, syncTerminalTheme]);

  // Adjust scrollback budget between grid (2000) and zoomed (5000).
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.scrollback = zoomed ? ZOOMED_SCROLLBACK : GRID_SCROLLBACK;
  }, [zoomed]);

  // Acquire WebGL lease only when focused & visible; release when hidden by zoom.
  useEffect(() => {
    if (!isPty) return;
    if (hiddenByZoom) {
      teamWebglPool.release(leaseKey);
      return;
    }
    if (focused) {
      tryAcquireWebgl();
    }
  }, [focused, hiddenByZoom, isPty, leaseKey, tryAcquireWebgl]);

  // A completed task only needs one snapshot when its pane becomes visible.
  useEffect(() => {
    if (!transcriptTaskId || hiddenByZoom) {
      setMirrorTranscript(null);
      return;
    }
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const res = await window.piApi.teamTaskTranscript(transcriptTaskId, { limit: mirroring ? 60 : 8 });
        if (alive) setMirrorTranscript(res);
      } catch {
        // Keep last good snapshot.
      } finally {
        if (alive && mirroring) timer = setTimeout(load, 1500);
      }
    };
    void load();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [transcriptTaskId, mirroring, hiddenByZoom]);

  const botRoomMessages = useMemo(() => {
    if (slot.kind !== 'durable_pane' && !(isPty && slot.status === 'idle')) return [];
    return roomMessages
      .filter((m) => {
        if (m.messageKind === 'chat') {
          return (
            m.senderBotId === slot.botId
            || m.targetBotId === slot.botId
            || (m.senderType === 'human' && m.content.includes(`@${slot.botName}`))
          );
        }
        if (m.messageKind === 'task_card' || m.messageKind === 'review_ready' || m.messageKind === 'merge_receipt') {
          const assigneeId = typeof m.payload?.assigneeBotId === 'string' ? m.payload.assigneeBotId : '';
          if (m.senderBotId === slot.botId || m.targetBotId === slot.botId || assigneeId === slot.botId) return true;
          // Historical room-level system task cards without bot attribution still appear in the TUI stream.
          return m.senderType === 'system' && !m.senderBotId && !m.targetBotId && !assigneeId;
        }
        return false;
      })
      .slice(-28);
  }, [isPty, roomMessages, slot.botId, slot.botName, slot.kind, slot.status]);

  const captureSnapshot = useCallback((): string => {
    try {
      const raw = serializeRef.current?.serialize({ scrollback: 60 }) || '';
      return raw.slice(-32_000);
    } catch {
      return '';
    }
  }, []);

  const handleSendToChat = useCallback(() => {
    let summary = '';
    if (isPty) {
      const snap = captureSnapshot()
        .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
        .trim()
        .split('\n')
        .slice(-24)
        .join('\n');
      summary = snap
        ? `**[CLI 终端摘录 · ${slot.botName}]**\n\`\`\`text\n${snap}\n\`\`\``
        : `**[CLI 终端 · ${slot.botName}]** 当前屏幕暂无输出。`;
    } else if (slot.kind === 'task_mirror' && mirrorTranscript) {
      const last = mirrorTranscript.messages.at(-1);
      summary = `**[看板任务 #${slot.activeTaskSeqNo} · ${slot.botName}]**\n${(last ? teamTranscriptText(last.content) : '') || slot.activeTaskTitle}`;
    }
    if (summary) onSendSummaryToChat(summary);
  }, [captureSnapshot, isPty, mirrorTranscript, onSendSummaryToChat, slot.activeTaskSeqNo, slot.activeTaskTitle, slot.botName, slot.kind]);

  useImperativeHandle(ref, () => ({
    write(data: string) {
      if (!data || !termRef.current) return;
      termRef.current.write(data);
    },
    async applySlotReplay(nextSlot: TeamBotTerminalSlot, isCurrent: () => boolean) {
      const term = termRef.current;
      if (!term || !isCurrent()) return false;
      if (nextSlot.replayMode === 'delta' && typeof nextSlot.delta === 'string') {
        if (nextSlot.delta) term.write(nextSlot.delta);
        return true;
      }
      if (nextSlot.replay) {
        return restoreTerminalReplay(term, nextSlot.replay, () => isCurrent() && termRef.current === term);
      }
      return true;
    },
    fit() {
      const term = termRef.current;
      const fitAddon = fitRef.current;
      if (!term || !fitAddon || hiddenByZoom) return;
      try {
        fitAddon.fit();
        if (term.cols > 0 && term.rows > 0) {
          onResizeRef.current(term.cols, term.rows);
        }
      } catch {
        // Ignore fit error while transitioning layout.
      }
    },
    focus() {
      onFocusRef.current();
      termRef.current?.focus();
    },
    captureSnapshot,
    sendToChat: handleSendToChat,
  }), [captureSnapshot, handleSendToChat, hiddenByZoom]);

  const handleInlineSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const text = inlinePrompt.trim();
    if (!text || inlineSending) return;
    setInlineSending(true);
    try {
      if (slot.kind === 'task_mirror' && slot.activeTaskId) {
        if (!currentTranscript?.canSteer || !currentTranscript.activeRunId) return;
        await onSteerTask(slot.activeTaskId, text, currentTranscript.activeRunId);
      } else if (slot.kind === 'durable_pane' || (isPty && slot.status === 'idle')) {
        await onSendDurablePrompt(text);
      }
      setInlinePrompt('');
    } catch (cause) {
      toast.error(cause);
    } finally {
      setInlineSending(false);
    }
  };

  return (
    <section
      className={[
        'tm-wall-pane',
        focused ? 'is-focused' : '',
        zoomed ? 'is-zoomed' : '',
        slot.awaitingInput || slot.status === 'awaiting_input' ? 'is-awaiting' : '',
        hiddenByZoom ? 'is-hidden-by-zoom' : '',
      ].filter(Boolean).join(' ')}
      aria-label={`${slot.botName} CLI 终端`}
      onMouseDown={onFocus}
    >
      {!hideHeader && (
      <header
        className="tm-wall-pane-head"
        onDoubleClick={onToggleZoom}
        title={compact ? '双击在终端墙中放大' : '双击切回单屏（⌘⇧Z）'}
      >
        <div className="tm-wall-pane-ident">
          {!compact && <>
            <TeamBotAvatar id={bot?.avatarId || slot.avatarId} className="tm-wall-avatar-sm" />
            <span className="tm-wall-pane-name" title={slot.botName}>{slot.botName}</span>
          </>}
          <span className="tm-wall-pane-engine" title={slot.engineName}>
            <TeamEngineIcon engineId={slot.engineId} size={12} />
            <span>{engineShort}</span>
          </span>
          <span className={`tm-wall-pane-status is-${meta.tone}`}>
            <span className="tm-wall-pane-dot" aria-hidden="true" />
            <span>{meta.label}</span>
          </span>
          {slot.branchName ? (
            <span className="tm-wall-pane-branch" title={slot.cwd}>
              <GitBranch size={11} aria-hidden="true" />
              <span>{slot.branchName.replace(/^pi-team\//, '')}</span>
            </span>
          ) : isPty && slot.status !== 'idle' ? (
            <span className="tm-wall-pane-branch is-shared" title={slot.cwd}>
              <span>共享目录</span>
            </span>
          ) : null}
        </div>

        <div className="tm-wall-pane-actions" onMouseDown={(e) => e.stopPropagation()}>
          {isPty && slot.status === 'idle' && !starting && botRoomMessages.length > 0 && (
            <button
              type="button"
              className="tm-wall-head-cta"
              title={`启动独立的 ${slot.engineName} 交互式终端`}
              onClick={() => onStart({ resume: false })}
            >
              <Play size={11} aria-hidden="true" />
              <span>启动终端</span>
            </button>
          )}
          {isPty && (slot.status === 'running' || slot.status === 'awaiting_input') && (
            <>
              <button
                type="button"
                className="tm-wall-icon-btn"
                title="摘录当前屏幕发送到群聊"
                aria-label="发送到群聊"
                onClick={handleSendToChat}
              >
                <Share2 size={13} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="tm-wall-icon-btn"
                title="休眠终端释放内存（保留会话可一键恢复）"
                aria-label="休眠终端"
                onClick={() => onHibernate(captureSnapshot())}
              >
                <Moon size={13} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="tm-wall-icon-btn"
                title="停止当前 CLI 进程"
                aria-label="停止进程"
                onClick={onStop}
              >
                <Square size={12} aria-hidden="true" />
              </button>
            </>
          )}
          {isPty && starting && (
            <button type="button" className="tm-wall-icon-btn" title="取消启动" aria-label="取消启动" onClick={onStop}>
              <Square size={12} aria-hidden="true" />
            </button>
          )}
          {slot.kind === 'task_mirror' && slot.activeTaskId && onOpenTask && (
            <button
              type="button"
              className="tm-wall-icon-btn"
              title="查看任务详情"
              aria-label="查看任务详情"
              onClick={() => onOpenTask(slot.activeTaskId)}
            >
              <ExternalLink size={13} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            className="tm-wall-icon-btn"
            title={compact ? zoomLabel : `${zoomLabel}（⌘⇧Z）`}
            aria-label={zoomLabel}
            onClick={onToggleZoom}
          >
            {zoomed ? <Minimize2 size={13} aria-hidden="true" /> : <Maximize2 size={13} aria-hidden="true" />}
          </button>
        </div>
      </header>
      )}

      {isPty && (
        <div className="tm-wall-pane-body is-pty">
          <div ref={hostRef} className="tm-wall-xterm-host"
            aria-hidden={slot.status === 'idle' || slot.status === 'hibernated' || slot.status === 'error'} />

          {scrolledUp && (slot.status === 'running' || slot.status === 'awaiting_input') && (
            <JumpToLatestButton
              onClick={() => {
                termRef.current?.scrollToBottom();
                setScrolledUp(false);
              }}
            />
          )}

          {slot.status === 'idle' && (
            starting ? (
              <div className="tm-wall-overlay">
                <div className="tm-wall-overlay-card">
                  <span className="tm-wall-starting" role="status">
                    <LiveIndicatorGlyph /> 正在启动 {slot.engineName}…
                  </span>
                </div>
              </div>
            ) : botRoomMessages.length > 0 ? (
              <div className="tm-wall-overlay is-tui">
                <TuiTranscriptView
                  entries={toTuiEntries(botRoomMessages, slot, bot, existingTaskIds, onOpenTask)}
                  agentName={slot.botName}
                  engineLabel={slot.engineName}
                  modelLabel={bot?.engineModel || bot?.model || ''}
                  banner={
                    recentReview && onOpenTask ? (
                      <>
                        <span>
                          最近任务 · {recentReview.resolved ? '已验收' : '待验收'}：{String(recentReview.payload?.title || recentReview.content.split('\n')[0])}
                        </span>
                        <button
                          type="button"
                          className="tm-wall-banner-link"
                          onClick={() => onOpenTask(recentReview.taskId)}
                        >
                          <span>{recentReview.resolved ? '查看' : '验收'}</span>
                          <ArrowRight size={12} aria-hidden="true" />
                        </button>
                      </>
                    ) : undefined
                  }
                  inputValue={inlinePrompt}
                  inputPlaceholder={`向 ${slot.botName} 发送指令…`}
                  inputDisabled={inlineSending}
                  onInputChange={hideInlineInput ? undefined : setInlinePrompt}
                  onSubmit={hideInlineInput ? undefined : handleInlineSubmit}
                />
              </div>
            ) : (
              <div className="tm-wall-overlay">
                <div className="tm-wall-overlay-card">
                  <span className="tm-wall-idle-icon" aria-hidden="true">
                    <TeamEngineIcon engineId={slot.engineId} size={18} />
                  </span>
                  <h4>{recentReview
                    ? String(recentReview.payload?.title || recentReview.content.split('\n')[0])
                    : `${slot.botName} · ${engineShort}`}</h4>
                  <p>
                    {recentReview
                      ? (recentReview.resolved ? '最近任务已验收，可随时查看或启动交互终端。' : '最近任务已提交验收，可查看变更或启动交互终端。')
                      : '启动独立交互式终端，或在顶部发起群聊指令。'}
                  </p>
                  {lastOutput && (
                    <figure className="tm-session-output">
                      <figcaption>最后输出</figcaption>
                      <pre>{lastOutput}</pre>
                    </figure>
                  )}
                  <div className="tm-session-actions">
                    {recentReview && onOpenTask && (
                      <button
                        type="button"
                        className="secondary-button tm-wall-cta"
                        onClick={() => onOpenTask(recentReview.taskId)}
                      >
                        {recentReview.resolved ? '查看已验收任务' : '查看变更并验收'}
                        <ArrowRight size={13} aria-hidden="true" />
                      </button>
                    )}
                    <button
                      type="button"
                      className="secondary-button tm-wall-cta"
                      onClick={() => onStart({ resume: false })}
                    >
                      <Play size={12} aria-hidden="true" />
                      <span>启动终端</span>
                    </button>
                  </div>
                </div>
              </div>
            )
          )}

          {slot.status === 'hibernated' && (
            <div className="tm-wall-overlay is-hibernated">
              <div className="tm-wall-overlay-card">
                <Moon size={20} aria-hidden="true" />
                <h4>终端已休眠</h4>
                {slot.hibernatedSnapshot && (
                  <pre className="tm-wall-hibernate-preview">
                    {slot.hibernatedSnapshot
                      .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
                      .trim()
                      .split('\n')
                      .slice(-8)
                      .join('\n')}
                  </pre>
                )}
                <button
                  type="button"
                  className="primary-button tm-wall-cta"
                  disabled={starting}
                  onClick={() => onStart({ resume: true, forceRestart: true })}
                >
                  <Play size={13} aria-hidden="true" />
                  <span>{slot.supportsResume && slot.engineSessionId ? '恢复会话' : '唤醒终端'}</span>
                </button>
              </div>
            </div>
          )}

          {slot.status === 'error' && (
            <div className="tm-wall-overlay is-error">
              <div className="tm-wall-overlay-card">
                <AlertTriangle size={20} aria-hidden="true" />
                <h4>无法启动 {slot.engineName}</h4>
                <p>{slot.error || '请检查本机 CLI 安装路径与登录态。'}</p>
                <button
                  type="button"
                  className="secondary-button tm-wall-cta"
                  disabled={starting}
                  onClick={() => onStart({ resume: false, forceRestart: true })}
                >
                  <RotateCw size={13} aria-hidden="true" />
                  <span>重试启动</span>
                </button>
              </div>
            </div>
          )}

          {slot.status === 'exited' && (
            <div className="tm-wall-exited-bar">
              <span>进程已退出（exit {slot.exitCode ?? 0}）</span>
              <button
                type="button"
                className="secondary-button tm-wall-mini-btn"
                disabled={starting}
                onClick={() => onStart({ resume: Boolean(slot.engineSessionId), forceRestart: true })}
              >
                <RotateCw size={12} aria-hidden="true" />
                <span>重新启动</span>
              </button>
            </div>
          )}
        </div>
      )}

      {slot.kind === 'task_mirror' && (
        <div className="tm-wall-pane-body is-stream">
          <TuiTranscriptView
            entries={
              currentTranscript
                ? groupStructuredTranscript(currentTranscript.messages).map<TuiTranscriptEntry>((turn, idx, arr) => ({
                    id: `mirror-${idx}`,
                    role: turn.role,
                    agentLabel: slot.botName,
                    modelLabel: bot?.engineModel || bot?.model || slot.engineName,
                    content: turn.text,
                    thinking: turn.thinking,
                    toolCalls: turn.toolCalls,
                    streaming: turn.role === 'assistant' && idx === arr.length - 1,
                  }))
                : []
            }
            agentName={slot.botName}
            engineLabel={slot.engineName}
            modelLabel={bot?.engineModel || bot?.model || ''}
            statusLeft={`#${slot.activeTaskSeqNo} ${slot.activeTaskTitle || ''}`.trim()}
            statusRight={`${slot.engineName} · 执行中`}
            emptyHint="等待任务输出…"
            inputValue={inlinePrompt}
            inputPlaceholder={`给任务 #${slot.activeTaskSeqNo} 补充指令…`}
            inputDisabled={inlineSending}
            onInputChange={!hideInlineInput && currentTranscript?.canSteer ? setInlinePrompt : undefined}
            onSubmit={!hideInlineInput && currentTranscript?.canSteer ? handleInlineSubmit : undefined}
          />
        </div>
      )}

      {slot.kind === 'durable_pane' && (
        <div className="tm-wall-pane-body is-stream">
          <TuiTranscriptView
            entries={toTuiEntries(botRoomMessages, slot, bot, existingTaskIds, onOpenTask)}
            agentName={slot.botName}
            engineLabel={slot.engineName}
            modelLabel={bot?.engineModel || bot?.model || ''}
            emptyHint={`向 ${slot.botName} 发送指令开始协作`}
            inputValue={inlinePrompt}
            inputPlaceholder={`向 ${slot.botName} 发送指令…`}
            inputDisabled={inlineSending}
            onInputChange={hideInlineInput ? undefined : setInlinePrompt}
            onSubmit={hideInlineInput ? undefined : handleInlineSubmit}
          />
        </div>
      )}
    </section>
  );
});

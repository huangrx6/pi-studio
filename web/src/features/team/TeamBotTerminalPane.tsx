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
  ExternalLink,
  GitBranch,
  Maximize2,
  Minimize2,
  Moon,
  Play,
  RotateCw,
  Send,
  Share2,
  Square,
  Terminal as TerminalIcon,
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
import { restoreTerminalReplay } from '../terminal/terminal-replay';
import { terminalTheme as readStudioTerminalTheme } from '../terminal/terminal-themes';
import { TeamBotAvatar } from './TeamBotAvatar';
import { ENGINE_META, TeamEngineIcon } from './TeamEngineBadge';
import { teamWebglPool } from './team-webgl-pool';

const GRID_SCROLLBACK = 2000;
const ZOOMED_SCROLLBACK = 5000;

export type TeamBotTerminalPaneHandle = {
  write: (data: string) => void;
  applySlotReplay: (slot: TeamBotTerminalSlot) => void;
  fit: () => void;
  focus: () => void;
  captureSnapshot: () => string;
};

function extractMessagePlainText(msg: TeamTaskTranscript['messages'][number]): string {
  const content = (msg as { content?: unknown })?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object') {
          const rec = part as { type?: string; text?: string; thinking?: string; name?: string };
          if (rec.type === 'text' && rec.text) return rec.text;
          if (rec.type === 'thinking' && rec.thinking) return `[思考] ${rec.thinking}`;
          if (rec.type === 'toolCall' && rec.name) return `[工具] ${rec.name}`;
        }
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  return '';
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
    return { label: `任务 #${slot.activeTaskSeqNo || '运行中'}`, tone: 'mirror' };
  }
  if (slot.kind === 'durable_pane') {
    return { label: '内置 Durable', tone: 'durable' };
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
    focused: boolean;
    zoomed: boolean;
    hiddenByZoom: boolean;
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
    onSteerTask: (taskId: string, text: string) => Promise<void>;
  }
>(function TeamBotTerminalPane(
  {
    slot,
    bot,
    roomMessages,
    focused,
    zoomed,
    hiddenByZoom,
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
  const isPty = slot.kind === 'pty';
  const meta = statusMeta(slot);
  const engineShort = ENGINE_META[slot.engineId]?.shortName || slot.engineName;

  const syncTerminalTheme = useCallback(() => {
    const term = termRef.current;
    if (!term) return;
    try {
      const next = readStudioTerminalTheme('studio');
      if (next) term.options.theme = next;
    } catch {
      // Keep default xterm theme if styles aren't ready.
    }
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
      theme: (() => {
        try {
          return readStudioTerminalTheme('studio') ?? undefined;
        } catch {
          return undefined;
        }
      })(),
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
      attributeFilter: ['data-theme', 'data-terminal-theme', 'class'],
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

  // Poll live task transcript when in `task_mirror` state.
  useEffect(() => {
    if (slot.kind !== 'task_mirror' || !slot.activeTaskId) {
      setMirrorTranscript(null);
      return;
    }
    let alive = true;
    const load = async () => {
      try {
        const res = await window.piApi.teamTaskTranscript(slot.activeTaskId, { limit: 60 });
        if (alive) setMirrorTranscript(res);
      } catch {
        // Keep last good snapshot.
      }
    };
    void load();
    const timer = setInterval(() => void load(), 1500);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [slot.kind, slot.activeTaskId]);

  const botDurableMessages = useMemo(() => {
    if (slot.kind !== 'durable_pane') return [];
    return roomMessages
      .filter((m) => m.senderBotId === slot.botId || (m.senderType === 'human' && m.content.includes(`@${slot.botName}`)))
      .slice(-24);
  }, [roomMessages, slot.botId, slot.botName, slot.kind]);

  const captureSnapshot = useCallback((): string => {
    try {
      const raw = serializeRef.current?.serialize({ scrollback: 60 }) || '';
      return raw.slice(-32_000);
    } catch {
      return '';
    }
  }, []);

  useImperativeHandle(ref, () => ({
    write(data: string) {
      if (!data || !termRef.current) return;
      termRef.current.write(data);
    },
    applySlotReplay(nextSlot: TeamBotTerminalSlot) {
      const term = termRef.current;
      if (!term) return;
      if (nextSlot.replayMode === 'delta' && typeof nextSlot.delta === 'string') {
        if (nextSlot.delta) term.write(nextSlot.delta);
        return;
      }
      if (nextSlot.replay && Array.isArray(nextSlot.replay.steps) && nextSlot.replay.steps.length > 0) {
        void restoreTerminalReplay(term, nextSlot.replay, () => termRef.current === term);
      }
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
  }), [captureSnapshot, hiddenByZoom]);

  const handleSendToChat = () => {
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
      summary = `**[看板任务 #${slot.activeTaskSeqNo} · ${slot.botName}]**\n${(last ? extractMessagePlainText(last) : '') || slot.activeTaskTitle}`;
    }
    if (summary) onSendSummaryToChat(summary);
  };

  const handleInlineSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const text = inlinePrompt.trim();
    if (!text || inlineSending) return;
    setInlineSending(true);
    try {
      if (slot.kind === 'task_mirror' && slot.activeTaskId) {
        await onSteerTask(slot.activeTaskId, text);
      } else if (slot.kind === 'durable_pane') {
        await onSendDurablePrompt(text);
      }
      setInlinePrompt('');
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
      <header
        className="tm-wall-pane-head"
        onDoubleClick={onToggleZoom}
        title="双击顶栏可全屏放大 / 还原当前终端（⌘⇧Z）"
      >
        <div className="tm-wall-pane-ident">
          <TeamBotAvatar id={bot?.avatarId || slot.avatarId} className="tm-wall-avatar-sm" />
          <span className="tm-wall-pane-name">{slot.botName}</span>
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
          ) : isPty ? (
            <span className="tm-wall-pane-branch is-shared" title={slot.cwd}>
              <span>共享目录</span>
            </span>
          ) : null}
        </div>

        <div className="tm-wall-pane-actions" onMouseDown={(e) => e.stopPropagation()}>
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
          {isPty && (slot.status === 'hibernated' || slot.status === 'exited' || slot.status === 'error') && (
            <button
              type="button"
              className="tm-wall-icon-btn is-accent"
              title={slot.status === 'hibernated' && slot.supportsResume ? '恢复上次会话 (--resume)' : '重新启动 CLI'}
              aria-label="启动或恢复 CLI"
              onClick={() => onStart({ resume: slot.status === 'hibernated', forceRestart: true })}
            >
              <RotateCw size={13} aria-hidden="true" />
            </button>
          )}
          {slot.kind === 'task_mirror' && slot.activeTaskId && onOpenTask && (
            <button
              type="button"
              className="tm-wall-icon-btn"
              title="打开看板任务工作台"
              aria-label="打开任务工作台"
              onClick={() => onOpenTask(slot.activeTaskId)}
            >
              <ExternalLink size={13} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            className="tm-wall-icon-btn"
            title={zoomed ? '退出放大视图 (⌘⇧Z)' : '放大当前终端 (⌘⇧Z)'}
            aria-label={zoomed ? '还原终端大小' : '放大终端'}
            onClick={onToggleZoom}
          >
            {zoomed ? <Minimize2 size={13} aria-hidden="true" /> : <Maximize2 size={13} aria-hidden="true" />}
          </button>
        </div>
      </header>

      {isPty && (
        <div className="tm-wall-pane-body is-pty">
          <div ref={hostRef} className="tm-wall-xterm-host" />

          {scrolledUp && (slot.status === 'running' || slot.status === 'awaiting_input') && (
            <JumpToLatestButton
              onClick={() => {
                termRef.current?.scrollToBottom();
                setScrolledUp(false);
              }}
            />
          )}

          {slot.status === 'idle' && (
            <div className="tm-wall-overlay">
              <div className="tm-wall-overlay-card">
                <TeamEngineIcon engineId={slot.engineId} size={22} />
                <h4>{slot.botName} · {slot.engineName}</h4>
                <p>按需启动独立交互式终端，支持直接敲指令或从底部广播指挥条统一派发。</p>
                <button
                  type="button"
                  className="primary-button tm-wall-cta"
                  onClick={() => onStart({ resume: false })}
                >
                  <Play size={13} aria-hidden="true" />
                  <span>启动 {engineShort} 终端</span>
                </button>
              </div>
            </div>
          )}

          {slot.status === 'hibernated' && (
            <div className="tm-wall-overlay is-hibernated">
              <div className="tm-wall-overlay-card">
                <Moon size={20} aria-hidden="true" />
                <h4>终端已休眠（0 MB 后台内存）</h4>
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
                  onClick={() => onStart({ resume: true, forceRestart: true })}
                >
                  <Play size={13} aria-hidden="true" />
                  <span>{slot.supportsResume && slot.engineSessionId ? '一键恢复会话 (--resume)' : '重新唤醒终端'}</span>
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
          <div className="tm-wall-stream-banner">
            <span>正在执行看板任务 <strong>#{slot.activeTaskSeqNo}</strong>：{slot.activeTaskTitle}（已锁定镜像视图，避免双进程冲突）</span>
          </div>
          <div className="tm-wall-stream-log">
            {mirrorTranscript && mirrorTranscript.messages.length > 0 ? (
              mirrorTranscript.messages.map((msg, idx) => {
                const text = extractMessagePlainText(msg);
                if (!text) return null;
                return (
                  <div key={idx} className={`tm-wall-stream-line is-${msg.role}`}>
                    <span className="tm-wall-stream-role">[{msg.role}]</span>
                    <span className="tm-wall-stream-text">{text}</span>
                  </div>
                );
              })
            ) : (
              <div className="tm-wall-stream-empty">正在实时同步任务执行流…</div>
            )}
          </div>
          <form className="tm-wall-inline-form" onSubmit={handleInlineSubmit}>
            <input
              type="text"
              value={inlinePrompt}
              onChange={(e) => setInlinePrompt(e.target.value)}
              placeholder={`向正在执行的任务 #${slot.activeTaskSeqNo} 发送实时纠偏指令 (Steer)…`}
              disabled={inlineSending}
            />
            <button type="submit" className="secondary-button tm-wall-mini-btn" disabled={inlineSending || !inlinePrompt.trim()}>
              <Send size={12} aria-hidden="true" />
              <span>纠偏</span>
            </button>
          </form>
        </div>
      )}

      {slot.kind === 'durable_pane' && (
        <div className="tm-wall-pane-body is-stream">
          <div className="tm-wall-stream-banner is-durable">
            <TerminalIcon size={12} aria-hidden="true" />
            <span>Pi Studio 内置 Durable 引擎（流式对话终端视图，无需外部 CLI 进程）</span>
          </div>
          <div className="tm-wall-stream-log">
            {botDurableMessages.length > 0 ? (
              botDurableMessages.map((msg) => {
                const streaming = Boolean(msg.payload?.streaming);
                const thinking = typeof msg.payload?.thinking === 'string' ? msg.payload.thinking : '';
                return (
                  <div key={msg.id} className={`tm-wall-stream-line is-${msg.senderType}`}>
                    <span className="tm-wall-stream-role">
                      [{msg.senderType === 'human' ? '你' : slot.botName}{streaming ? ' · 流式输出中' : ''}]
                    </span>
                    {thinking && (
                      <div className="tm-wall-stream-thinking">{thinking.slice(-260)}</div>
                    )}
                    <div className="tm-wall-stream-text">{msg.content}</div>
                  </div>
                );
              })
            ) : (
              <div className="tm-wall-stream-empty">
                在下方输入框或底部广播指挥条向 @{slot.botName} 下达任务，实时输出将在此以终端流展示。
              </div>
            )}
          </div>
          <form className="tm-wall-inline-form" onSubmit={handleInlineSubmit}>
            <input
              type="text"
              value={inlinePrompt}
              onChange={(e) => setInlinePrompt(e.target.value)}
              placeholder={`直接向 ${slot.botName} 发送指令…`}
              disabled={inlineSending}
            />
            <button type="submit" className="secondary-button tm-wall-mini-btn" disabled={inlineSending || !inlinePrompt.trim()}>
              <Send size={12} aria-hidden="true" />
              <span>发送</span>
            </button>
          </form>
        </div>
      )}
    </section>
  );
});

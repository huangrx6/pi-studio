import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  GitBranch,
  Moon,
  Play,
  Send,
  TerminalSquare,
  UserPlus,
  Users,
} from 'lucide-react';
import type {
  TeamBot,
  TeamBotTerminalSlot,
  TeamRoom,
  TeamRoomMessage,
  TeamWallIsolationMode,
  TeamWallSnapshot,
} from '../../types/team';
import { errorText } from '../../shared/lib/error-text';
import { useToast } from '../../shared/ui/Toast';
import { TeamBotAvatar } from './TeamBotAvatar';
import {
  TeamBotTerminalPane,
  type TeamBotTerminalPaneHandle,
} from './TeamBotTerminalPane';
import {
  MAX_VISIBLE_WALL_PANES,
  resolveWallGridLayout,
  teamWebglPool,
} from './team-webgl-pool';

export function TeamCliWallView({
  projectName,
  room,
  bots,
  onManageMembers,
  onOpenTask,
}: {
  projectName: string;
  room: TeamRoom;
  bots: TeamBot[];
  onManageMembers: () => void;
  onOpenTask?: (taskId: string) => void;
}) {
  const toast = useToast();
  const gridContainerRef = useRef<HTMLDivElement>(null);
  const paneRefs = useRef<Map<string, TeamBotTerminalPaneHandle>>(new Map());
  const lastSequencesRef = useRef<Record<string, number>>({});

  const [snapshot, setSnapshot] = useState<TeamWallSnapshot | null>(null);
  const [roomMessages, setRoomMessages] = useState<TeamRoomMessage[]>([]);
  const [focusedBotId, setFocusedBotId] = useState<string>('');
  const [zoomedBotId, setZoomedBotId] = useState<string>('');
  const [visibleBotIds, setVisibleBotIds] = useState<string[]>([]);
  const [containerWidth, setContainerWidth] = useState<number>(1280);
  const [broadcastText, setBroadcastText] = useState('');
  const [broadcastAll, setBroadcastAll] = useState(true);
  const [selectedTargets, setSelectedTargets] = useState<string[]>([]);
  const [broadcasting, setBroadcasting] = useState(false);

  const botById = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);
  const slots = snapshot?.slots ?? [];

  const layout = useMemo(
    () => resolveWallGridLayout(slots.length, containerWidth, zoomedBotId),
    [slots.length, containerWidth, zoomedBotId],
  );

  // Keep visibleBotIds synchronized with room members and maxVisible cap.
  useEffect(() => {
    const validIds = room.botIds;
    setVisibleBotIds((prev) => {
      const kept = prev.filter((id) => validIds.includes(id));
      for (const id of validIds) {
        if (kept.length >= MAX_VISIBLE_WALL_PANES) break;
        if (!kept.includes(id)) kept.push(id);
      }
      if (kept.length === prev.length && kept.every((id, i) => id === prev[i])) return prev;
      return kept;
    });
    setFocusedBotId((prev) => (prev && validIds.includes(prev) ? prev : (validIds[0] || '')));
    setZoomedBotId((prev) => (prev && validIds.includes(prev) ? prev : ''));
  }, [room.id, room.botIds]);

  const effectiveVisibleIds = useMemo(() => {
    if (zoomedBotId && room.botIds.includes(zoomedBotId)) {
      return [zoomedBotId];
    }
    if (layout.isNarrow) {
      const target = focusedBotId && room.botIds.includes(focusedBotId) ? focusedBotId : room.botIds[0];
      return target ? [target] : [];
    }
    return visibleBotIds.slice(0, layout.maxVisible);
  }, [focusedBotId, layout.isNarrow, layout.maxVisible, room.botIds, visibleBotIds, zoomedBotId]);

  const visibleKey = effectiveVisibleIds.join(',');

  // Load room messages (for Pi Studio Durable panes + chat bridge).
  const refreshRoomMessages = useCallback(async () => {
    try {
      const msgs = await window.piApi.teamRoomMessages(room.id, { limit: 60 });
      setRoomMessages(msgs);
    } catch {
      // Ignore transient error.
    }
  }, [room.id]);

  useEffect(() => {
    void refreshRoomMessages();
    const unsub = window.piApi?.onTeamStateChanged?.((ev) => {
      if (ev?.kind === 'room' && (!ev.id || ev.id === room.id)) {
        void refreshRoomMessages();
      }
      if (ev?.kind === 'task') {
        void window.piApi.teamWallSnapshot(room.id).then((snap) => setSnapshot(snap)).catch(() => {});
      }
    });
    return () => unsub?.();
  }, [refreshRoomMessages, room.id]);

  // Attach / detach room terminal wall with main process (0 IPC when unmounted!).
  useEffect(() => {
    let active = true;
    const attach = async () => {
      try {
        const snap = await window.piApi.teamWallAttach(room.id, {
          visibleBotIds: visibleKey ? visibleKey.split(',') : [],
          focusedBotId,
          lastSequences: lastSequencesRef.current,
        });
        if (!active) return;
        setSnapshot(snap);
        for (const slot of snap.slots) {
          lastSequencesRef.current[slot.botId] = slot.sequence;
          requestAnimationFrame(() => {
            paneRefs.current.get(slot.botId)?.applySlotReplay(slot);
          });
        }
      } catch (cause) {
        if (active) toast.error(errorText(cause));
      }
    };
    void attach();
    return () => {
      active = false;
    };
  }, [focusedBotId, room.id, toast, visibleKey]);

  // Final detach & release WebGL contexts when leaving this room or switching to chat mode.
  useEffect(() => {
    return () => {
      teamWebglPool.releaseAll();
      void window.piApi.teamWallDetach(room.id).catch(() => {});
    };
  }, [room.id]);

  // Subscribe to wall events: route `data` directly to xterm bypassing React setState!
  useEffect(() => {
    const unsub = window.piApi?.onTeamWallEvent?.((event) => {
      if (!event || event.roomId !== room.id) return;
      if (event.type === 'data') {
        lastSequencesRef.current[event.botId] = event.sequence;
        paneRefs.current.get(event.botId)?.write(event.data);
        return;
      }
      if (event.type === 'slot' || event.type === 'exit') {
        const nextSlot = event.slot;
        lastSequencesRef.current[nextSlot.botId] = nextSlot.sequence;
        setSnapshot((prev) => {
          if (!prev) return prev;
          const exists = prev.slots.some((s) => s.botId === nextSlot.botId);
          const nextSlots = exists
            ? prev.slots.map((s) => (s.botId === nextSlot.botId ? nextSlot : s))
            : [...prev.slots, nextSlot];
          const activePtyCount = nextSlots.filter(
            (s) => s.kind === 'pty' && (s.status === 'running' || s.status === 'starting' || s.status === 'awaiting_input'),
          ).length;
          return { ...prev, activePtyCount, slots: nextSlots };
        });
      }
    });
    return () => unsub?.();
  }, [room.id]);

  // Single outer ResizeObserver with rAF + 80ms debounce to avoid ResizeObserver thrashing.
  useEffect(() => {
    const el = gridContainerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let rafId = 0;
    let debounceTimer: ReturnType<typeof setTimeout> | undefined;

    const triggerFit = () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        for (const handle of paneRefs.current.values()) {
          handle.fit();
        }
      });
    };

    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect?.width ?? 0;
      if (width > 0) setContainerWidth(Math.round(width));
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(triggerFit, 80);
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      if (rafId) cancelAnimationFrame(rafId);
      if (debounceTimer) clearTimeout(debounceTimer);
    };
  }, []);

  // Re-fit visible panes when zoom or visible set changes.
  useEffect(() => {
    const timer = setTimeout(() => {
      for (const id of effectiveVisibleIds) {
        paneRefs.current.get(id)?.fit();
      }
    }, 40);
    return () => clearTimeout(timer);
  }, [effectiveVisibleIds, zoomedBotId]);

  // Keyboard shortcut: Cmd/Ctrl + Shift + Z toggles zoom on focused pane.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        setZoomedBotId((prev) => (prev ? '' : (focusedBotId || effectiveVisibleIds[0] || '')));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [effectiveVisibleIds, focusedBotId]);

  const handleStartBot = useCallback(async (botId: string, options?: { resume?: boolean; forceRestart?: boolean }) => {
    try {
      const updated = await window.piApi.teamWallStart(room.id, botId, options);
      setSnapshot((prev) => prev && {
        ...prev,
        slots: prev.slots.map((s) => (s.botId === botId ? updated : s)),
      });
      requestAnimationFrame(() => {
        paneRefs.current.get(botId)?.fit();
        paneRefs.current.get(botId)?.focus();
      });
    } catch (cause) {
      toast.error(errorText(cause));
    }
  }, [room.id, toast]);

  const handleStartAll = async () => {
    const idlePtySlots = slots.filter(
      (s) => s.kind === 'pty' && (s.status === 'idle' || s.status === 'hibernated' || s.status === 'exited'),
    );
    if (!idlePtySlots.length) {
      toast.info('当前群聊所有外部 CLI 终端均已处于运行状态');
      return;
    }
    for (const slot of idlePtySlots.slice(0, MAX_VISIBLE_WALL_PANES)) {
      await handleStartBot(slot.botId, { resume: slot.status === 'hibernated' });
    }
  };

  const handleHibernateAll = async () => {
    const activePtySlots = slots.filter(
      (s) => s.kind === 'pty' && (s.status === 'running' || s.status === 'awaiting_input'),
    );
    if (!activePtySlots.length) return;
    for (const slot of activePtySlots) {
      const snap = paneRefs.current.get(slot.botId)?.captureSnapshot() || '';
      await window.piApi.teamWallHibernate(room.id, slot.botId, { screenSnapshot: snap }).catch(() => {});
    }
    toast.success(`已休眠 ${activePtySlots.length} 个 CLI 终端并释放内存`);
  };

  const handleToggleIsolation = async (nextIso: TeamWallIsolationMode) => {
    try {
      await window.piApi.teamSaveSettings({ cliWallIsolationMode: nextIso });
      setSnapshot((prev) => prev && { ...prev, cliWallIsolationMode: nextIso });
      toast.success(nextIso === 'worktree' ? '新建 CLI 终端将使用独立 Git Worktree' : '新建 CLI 终端将共享当前项目目录');
    } catch (cause) {
      toast.error(errorText(cause));
    }
  };

  const handleSwapVisibleBot = (botId: string) => {
    if (zoomedBotId) {
      setZoomedBotId(botId);
      setFocusedBotId(botId);
      return;
    }
    if (layout.isNarrow) {
      setFocusedBotId(botId);
      return;
    }
    if (visibleBotIds.includes(botId)) {
      setFocusedBotId(botId);
      paneRefs.current.get(botId)?.focus();
      return;
    }
    setVisibleBotIds((prev) => {
      const next = [...prev.slice(0, MAX_VISIBLE_WALL_PANES - 1), botId];
      return next;
    });
    setFocusedBotId(botId);
  };

  const handleBroadcastSubmit = async (event?: React.FormEvent) => {
    event?.preventDefault();
    const text = broadcastText.trim();
    if (!text || broadcasting) return;
    setBroadcasting(true);
    try {
      const res = await window.piApi.teamWallBroadcast(room.id, {
        text,
        all: broadcastAll,
        targetBotIds: broadcastAll ? undefined : selectedTargets,
        submit: true,
      });
      setBroadcastText('');
      const failed = res.results.filter((r) => !r.ok);
      if (failed.length > 0) {
        toast.error(`部分成员发送失败：${failed.map((f) => `${f.botName}(${f.error || '失败'})`).join('，')}`);
      }
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBroadcasting(false);
    }
  };

  const toggleBroadcastTarget = (botId: string) => {
    setBroadcastAll(false);
    setSelectedTargets((prev) => (
      prev.includes(botId) ? prev.filter((id) => id !== botId) : [...prev, botId]
    ));
  };

  if (room.botIds.length === 0) {
    return (
      <div className="tm-wall-empty">
        <div className="tm-wall-empty-card">
          <TerminalSquare size={28} aria-hidden="true" />
          <h3>为「{room.name}」邀请 AI 成员后即可开启 CLI 终端墙</h3>
          <p>
            支持同屏并排运行 Claude Code、Codex、OpenCode、Gemini、Antigravity 等官方 CLI 终端，
            每个成员可独立隔离 Worktree，并通过底部广播指挥条一键并行下发指令。
          </p>
          <button type="button" className="primary-button" onClick={onManageMembers}>
            <UserPlus size={14} aria-hidden="true" />
            <span>邀请 AI 成员</span>
          </button>
        </div>
      </div>
    );
  }

  const showRosterStrip = slots.length > layout.maxVisible || layout.isNarrow;
  const isoMode = snapshot?.cliWallIsolationMode ?? 'worktree';

  return (
    <div className="tm-wall-root" aria-label={`${projectName} · ${room.name} 多 Bot CLI 终端墙`}>
      <div className="tm-wall-toolbar">
        <div className="tm-wall-toolbar-left">
          <span className="tm-wall-metric-pill" title="全局活跃外部 CLI PTY 数 / 上限">
            <TerminalSquare size={13} aria-hidden="true" />
            <span>活跃终端 {snapshot?.activePtyCount ?? 0} / {snapshot?.maxActiveBotTerminals ?? 8}</span>
          </span>
          <div className="tm-wall-iso-switch" role="group" aria-label="终端目录隔离模式">
            <button
              type="button"
              className={`tm-wall-iso-btn${isoMode === 'worktree' ? ' is-active' : ''}`}
              onClick={() => void handleToggleIsolation('worktree')}
              title="每个 Bot 终端使用独立 Git Worktree，避免并行改文件冲突"
            >
              <GitBranch size={12} aria-hidden="true" />
              <span>独立 Worktree</span>
            </button>
            <button
              type="button"
              className={`tm-wall-iso-btn${isoMode === 'shared' ? ' is-active' : ''}`}
              onClick={() => void handleToggleIsolation('shared')}
              title="共享当前项目目录（适合查阅与联调）"
            >
              <span>共享目录</span>
            </button>
          </div>
        </div>

        <div className="tm-wall-toolbar-right">
          <button
            type="button"
            className="secondary-button tm-wall-tool-btn"
            onClick={() => void handleStartAll()}
          >
            <Play size={13} aria-hidden="true" />
            <span>全部启动</span>
          </button>
          <button
            type="button"
            className="secondary-button tm-wall-tool-btn"
            onClick={() => void handleHibernateAll()}
          >
            <Moon size={13} aria-hidden="true" />
            <span>全部休眠</span>
          </button>
          <button
            type="button"
            className="secondary-button tm-wall-tool-btn"
            onClick={onManageMembers}
          >
            <Users size={13} aria-hidden="true" />
            <span>成员 ({room.botIds.length})</span>
          </button>
        </div>
      </div>

      {showRosterStrip && (
        <div className="tm-wall-roster-strip" role="tablist" aria-label="群成员终端切换条">
          {slots.map((slot) => {
            const isShown = effectiveVisibleIds.includes(slot.botId);
            const isAwaiting = slot.awaitingInput || slot.status === 'awaiting_input';
            const isRunning = slot.status === 'running' || slot.status === 'starting';
            return (
              <button
                key={slot.botId}
                type="button"
                role="tab"
                aria-selected={isShown}
                className={`tm-wall-roster-chip${isShown ? ' is-visible' : ''}${isAwaiting ? ' is-awaiting' : ''}`}
                onClick={() => handleSwapVisibleBot(slot.botId)}
              >
                <TeamBotAvatar id={botById.get(slot.botId)?.avatarId || slot.avatarId} className="tm-wall-avatar-xs" />
                <span>{slot.botName}</span>
                {isAwaiting ? (
                  <span className="tm-room-tab-dot is-awaiting" />
                ) : isRunning ? (
                  <span className="tm-room-tab-dot is-running" />
                ) : null}
              </button>
            );
          })}
        </div>
      )}

      <div
        ref={gridContainerRef}
        className={`tm-wall-grid cols-${layout.columns} rows-${layout.rows}${zoomedBotId ? ' is-zoomed' : ''}`}
      >
        {slots
          .filter((slot) => effectiveVisibleIds.includes(slot.botId) || zoomedBotId !== '')
          .filter((slot) => visibleBotIds.includes(slot.botId) || slot.botId === zoomedBotId || layout.isNarrow && slot.botId === effectiveVisibleIds[0])
          .map((slot: TeamBotTerminalSlot) => {
            const isZoomed = zoomedBotId === slot.botId;
            const hiddenByZoom = Boolean(zoomedBotId && zoomedBotId !== slot.botId);
            return (
              <TeamBotTerminalPane
                key={slot.botId}
                ref={(handle) => {
                  if (handle) paneRefs.current.set(slot.botId, handle);
                  else paneRefs.current.delete(slot.botId);
                }}
                slot={slot}
                bot={botById.get(slot.botId)}
                roomMessages={roomMessages}
                focused={focusedBotId === slot.botId}
                zoomed={isZoomed}
                hiddenByZoom={hiddenByZoom}
                onFocus={() => setFocusedBotId(slot.botId)}
                onToggleZoom={() => setZoomedBotId((prev) => (prev === slot.botId ? '' : slot.botId))}
                onStart={(opts) => void handleStartBot(slot.botId, opts)}
                onHibernate={(screenSnapshot) => {
                  void window.piApi.teamWallHibernate(room.id, slot.botId, { screenSnapshot }).catch((e) => toast.error(errorText(e)));
                }}
                onStop={() => {
                  void window.piApi.teamWallStop(room.id, slot.botId).catch((e) => toast.error(errorText(e)));
                }}
                onWrite={(data) => {
                  void window.piApi.teamWallWrite(room.id, slot.botId, data);
                }}
                onResize={(cols, rows) => {
                  void window.piApi.teamWallResize(room.id, slot.botId, cols, rows);
                }}
                onSendSummaryToChat={(summaryText) => {
                  void window.piApi
                    .teamSendRoomMessage(room.id, { content: summaryText })
                    .then(() => toast.success('已将终端摘录同步到群聊记录'))
                    .catch((e) => toast.error(errorText(e)));
                }}
                onOpenTask={onOpenTask}
                onSendDurablePrompt={async (text) => {
                  await window.piApi.teamSendRoomMessage(room.id, {
                    content: `@${slot.botName} ${text}`,
                    mentionBotIds: [slot.botId],
                  });
                }}
                onSteerTask={async (taskId, text) => {
                  await window.piApi.teamSteerTask(taskId, text);
                  toast.success(`已向任务 #${slot.activeTaskSeqNo} 发送纠偏指令`);
                }}
              />
            );
          })}
      </div>

      <form className="tm-wall-broadcast" onSubmit={handleBroadcastSubmit}>
        <div className="tm-wall-broadcast-targets" role="group" aria-label="广播目标成员">
          <button
            type="button"
            className={`tm-wall-target-chip${broadcastAll ? ' is-selected' : ''}`}
            onClick={() => {
              setBroadcastAll(true);
              setSelectedTargets([]);
            }}
          >
            @全体成员 ({slots.length})
          </button>
          {slots.map((slot) => {
            const active = !broadcastAll && selectedTargets.includes(slot.botId);
            return (
              <button
                key={slot.botId}
                type="button"
                className={`tm-wall-target-chip${active ? ' is-selected' : ''}`}
                onClick={() => toggleBroadcastTarget(slot.botId)}
              >
                <TeamBotAvatar id={botById.get(slot.botId)?.avatarId || slot.avatarId} className="tm-wall-avatar-xs" />
                <span>@{slot.botName}</span>
              </button>
            );
          })}
        </div>

        <div className="tm-wall-broadcast-row">
          <textarea
            rows={1}
            className="tm-wall-broadcast-input"
            value={broadcastText}
            disabled={broadcasting}
            onChange={(e) => setBroadcastText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleBroadcastSubmit();
              }
            }}
            placeholder={
              broadcastAll
                ? '向全体成员广播指令（Enter 发送，Shift+Enter 换行；未启动的 CLI 将自动唤醒）…'
                : selectedTargets.length > 0
                  ? `向选中的 ${selectedTargets.length} 位成员下发指令…`
                  : '请先选择至少一位目标成员或点击 @全体成员…'
            }
          />
          <button
            type="submit"
            className="primary-button tm-wall-broadcast-send"
            disabled={broadcasting || !broadcastText.trim() || (!broadcastAll && selectedTargets.length === 0)}
          >
            <Send size={13} aria-hidden="true" />
            <span>{broadcasting ? '下发中…' : '广播执行'}</span>
          </button>
        </div>
      </form>
    </div>
  );
}

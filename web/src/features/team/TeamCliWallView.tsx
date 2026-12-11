import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  Columns2,
  Ellipsis,
  ExternalLink,
  Folder,
  GitBranch,
  Moon,
  Play,
  Radio,
  Share2,
  Square,
  TerminalSquare,
  UserPlus,
  X,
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
import { ActionMenu } from '../../shared/ui/ActionMenu';
import { TeamBotAvatar } from './TeamBotAvatar';
import { ENGINE_META, TeamEngineIcon } from './TeamEngineBadge';
import {
  TeamBotTerminalPane,
  type TeamBotTerminalPaneHandle,
} from './TeamBotTerminalPane';
import {
  MAX_VISIBLE_WALL_PANES,
  resolveWallGridLayout,
  teamWebglPool,
  type WallLayoutMode,
} from './team-webgl-pool';

export function TeamCliWallView({
  projectCwd,
  projectName,
  room,
  bots,
  compact,
  roomMessages,
  onExpandWall,
  onManageMembers,
  onOpenTask,
}: {
  projectCwd: string;
  projectName: string;
  room: TeamRoom;
  bots: TeamBot[];
  compact: boolean;
  roomMessages: TeamRoomMessage[];
  onExpandWall: () => void;
  onManageMembers: () => void;
  onOpenTask?: (taskId: string) => void;
}) {
  const toast = useToast();
  const gridContainerRef = useRef<HTMLDivElement>(null);
  const paneRefs = useRef<Map<string, TeamBotTerminalPaneHandle>>(new Map());
  const lastSequencesRef = useRef<Record<string, number>>({});
  const replayBuffersRef = useRef(new Map<string, Array<{ sequence: number; data: string }>>());

  const [snapshot, setSnapshot] = useState<TeamWallSnapshot | null>(null);
  const [focusedBotId, setFocusedBotId] = useState<string>('');
  const [layoutMode, setLayoutMode] = useState<WallLayoutMode>('single');
  const [visibleBotIds, setVisibleBotIds] = useState<string[]>([]);
  const [containerWidth, setContainerWidth] = useState<number>(1280);
  const [broadcastText, setBroadcastText] = useState('');
  const [broadcastAll, setBroadcastAll] = useState(true);
  const [selectedTargets, setSelectedTargets] = useState<string[]>([]);
  const [broadcasting, setBroadcasting] = useState(false);
  const [showBroadcast, setShowBroadcast] = useState(false);
  const [startingIds, setStartingIds] = useState<string[]>([]);
  const [menuAnchor, setMenuAnchor] = useState<HTMLButtonElement | null>(null);
  const [existingTaskIds, setExistingTaskIds] = useState<Set<string> | null>(null);

  const botById = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);
  const slots = snapshot?.slots ?? [];
  const hasMembers = room.botIds.length > 0;

  const layout = useMemo(
    () => resolveWallGridLayout(slots.length, compact ? 1 : containerWidth, compact ? 'single' : layoutMode),
    [slots.length, compact, containerWidth, layoutMode],
  );
  const isSplit = layout.columns > 1;
  const canSplit = !compact && slots.length >= 2 && !layout.isNarrow;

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
    if (validIds.length < 2) setLayoutMode('single');
  }, [room.id, room.botIds]);

  const effectiveVisibleIds = useMemo(() => {
    if (!isSplit) {
      const target = focusedBotId && room.botIds.includes(focusedBotId) ? focusedBotId : room.botIds[0];
      return target ? [target] : [];
    }
    return visibleBotIds.slice(0, layout.maxVisible);
  }, [focusedBotId, isSplit, layout.maxVisible, room.botIds, visibleBotIds]);

  const visibleKey = effectiveVisibleIds.join(',');
  const visibleKinds = effectiveVisibleIds.map((id) => slots.find((slot) => slot.botId === id)?.kind).join(',');

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refreshTasks = () => {
      void window.piApi.teamOverview(projectCwd).then((overview) => {
        if (active && overview && Array.isArray(overview.tasks)) {
          setExistingTaskIds(new Set(overview.tasks.map((t) => t.id)));
        }
      }).catch(() => {});
    };
    refreshTasks();
    const unsub = window.piApi?.onTeamStateChanged?.((ev) => {
      if (ev?.kind !== 'task' || ev.streaming || (ev.workspace && ev.workspace !== projectCwd)) return;
      if (timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        refreshTasks();
        void window.piApi.teamWallSnapshot(room.id).then((snap) => {
          if (active) setSnapshot(snap);
        }).catch(() => {});
      }, 80);
    });
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
      unsub?.();
    };
  }, [room.id, projectCwd]);

  // Attach / detach room terminal wall with main process (0 IPC when unmounted!).
  useEffect(() => {
    let active = true;
    const visibleIds = visibleKey ? visibleKey.split(',') : [];
    const kinds = visibleKinds.split(',');
    const ptyIds = new Set(visibleIds.filter((_, index) => kinds[index] === 'pty'));
    const sequences = lastSequencesRef.current;
    for (const id of Object.keys(sequences)) {
      if (!ptyIds.has(id)) delete sequences[id];
    }
    const buffers = new Map(visibleIds.map((id) => [id, [] as Array<{ sequence: number; data: string }>]));
    replayBuffersRef.current = buffers;
    let frame = 0;
    const attach = async () => {
      try {
        const snap = await window.piApi.teamWallAttach(room.id, {
          visibleBotIds: visibleIds,
          focusedBotId,
          lastSequences: sequences,
        });
        if (!active) return;
        setSnapshot(snap);
        frame = requestAnimationFrame(() => {
          for (const slot of snap.slots) {
            const buffer = buffers.get(slot.botId);
            const pane = paneRefs.current.get(slot.botId);
            if (!buffer || !pane || slot.kind !== 'pty') {
              buffers.delete(slot.botId);
              continue;
            }
            void pane.applySlotReplay(slot, () => active).then((restored) => {
              if (!active) return;
              buffers.delete(slot.botId);
              if (!restored) return;
              sequences[slot.botId] = slot.sequence;
              for (const chunk of buffer) {
                if (chunk.sequence <= sequences[slot.botId]) continue;
                pane.write(chunk.data);
                sequences[slot.botId] = chunk.sequence;
              }
            }).catch(() => {
              if (!active) return;
              buffers.delete(slot.botId);
              delete sequences[slot.botId];
            });
          }
        });
      } catch (cause) {
        if (active) {
          buffers.clear();
          toast.error(errorText(cause));
        }
      }
    };
    void attach();
    return () => {
      active = false;
      cancelAnimationFrame(frame);
      for (const id of buffers.keys()) delete sequences[id];
    };
  }, [focusedBotId, room.id, toast, visibleKey, visibleKinds]);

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
        const buffer = replayBuffersRef.current.get(event.botId);
        const pane = paneRefs.current.get(event.botId);
        if (buffer) buffer.push(event);
        else if (pane && event.sequence > (lastSequencesRef.current[event.botId] ?? -1)) {
          pane.write(event.data);
          lastSequencesRef.current[event.botId] = event.sequence;
        }
        return;
      }
      if (event.type === 'slot' || event.type === 'exit') {
        const nextSlot = event.slot;
        setSnapshot((prev) => {
          if (!prev) return prev;
          const exists = prev.slots.some((s) => s.botId === nextSlot.botId);
          const nextSlots = exists
            ? prev.slots.map((s) => (s.botId === nextSlot.botId ? nextSlot : s))
            : [...prev.slots, nextSlot];
          return { ...prev, slots: nextSlots };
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
      if (!compact && width > 0) setContainerWidth(Math.round(width));
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(triggerFit, 80);
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      if (rafId) cancelAnimationFrame(rafId);
      if (debounceTimer) clearTimeout(debounceTimer);
    };
  }, [compact, hasMembers]);

  // Re-fit visible panes when layout mode or visible set changes.
  useEffect(() => {
    const timer = setTimeout(() => {
      for (const id of effectiveVisibleIds) {
        paneRefs.current.get(id)?.fit();
      }
    }, 40);
    return () => clearTimeout(timer);
  }, [effectiveVisibleIds, layoutMode]);

  const toggleSplitMode = useCallback(() => {
    if (!canSplit) return;
    if (layoutMode === 'split') {
      setLayoutMode('single');
      return;
    }
    const primary = focusedBotId && room.botIds.includes(focusedBotId) ? focusedBotId : room.botIds[0];
    const secondary = room.botIds.find((id) => id !== primary);
    if (primary && secondary) setVisibleBotIds([primary, secondary]);
    setLayoutMode('split');
  }, [canSplit, focusedBotId, layoutMode, room.botIds]);

  // Keyboard shortcut: Cmd/Ctrl + Shift + Z toggles single / split mode.
  useEffect(() => {
    if (compact) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        toggleSplitMode();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [compact, toggleSplitMode]);

  const handleStartBot = useCallback(async (botId: string, options?: { resume?: boolean; forceRestart?: boolean }) => {
    setStartingIds((ids) => ids.includes(botId) ? ids : [...ids, botId]);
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
      if (!errorText(cause).includes('终端启动已取消')) toast.error(errorText(cause));
    } finally {
      setStartingIds((ids) => ids.filter((id) => id !== botId));
    }
  }, [room.id, toast]);

  const handleStartAll = async () => {
    const idlePtySlots = slots.filter(
      (s) => effectiveVisibleIds.includes(s.botId) && s.kind === 'pty'
        && ['idle', 'hibernated', 'exited', 'error'].includes(s.status),
    );
    if (!idlePtySlots.length) {
      toast.info('当前没有可启动的可见 CLI 终端');
      return;
    }
    for (const slot of idlePtySlots) {
      await handleStartBot(slot.botId, { resume: slot.status === 'hibernated' });
    }
  };

  const handleHibernateAll = async () => {
    const activePtySlots = slots.filter(
      (s) => s.kind === 'pty' && (s.status === 'running' || s.status === 'awaiting_input'),
    );
    if (!activePtySlots.length) return;
    let suspended = 0;
    for (const slot of activePtySlots) {
      const snap = paneRefs.current.get(slot.botId)?.captureSnapshot() || '';
      const outcome = await window.piApi.teamWallHibernate(room.id, slot.botId, { screenSnapshot: snap }).catch(() => null);
      if (outcome?.ok) suspended += 1;
    }
    if (suspended === activePtySlots.length) toast.success(`已休眠 ${suspended} 个 CLI 终端`);
    else toast.error(`已休眠 ${suspended} 个终端，${activePtySlots.length - suspended} 个未能休眠`);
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
    if (!isSplit) {
      setFocusedBotId(botId);
      requestAnimationFrame(() => paneRefs.current.get(botId)?.focus());
      return;
    }
    if (visibleBotIds.slice(0, MAX_VISIBLE_WALL_PANES).includes(botId)) {
      setFocusedBotId(botId);
      paneRefs.current.get(botId)?.focus();
      return;
    }
    setVisibleBotIds((prev) => {
      const pair = prev.slice(0, MAX_VISIBLE_WALL_PANES);
      const keep = focusedBotId && pair.includes(focusedBotId) ? focusedBotId : pair[0];
      return keep && keep !== botId ? [keep, botId] : [botId];
    });
    setFocusedBotId(botId);
  };

  const validTargets = selectedTargets.filter((id) => room.botIds.includes(id));
  const handleBroadcastSubmit = async (event?: React.FormEvent) => {
    event?.preventDefault();
    const text = broadcastText.trim();
    if (!text || broadcasting || (!broadcastAll && validTargets.length === 0)) return;
    setBroadcasting(true);
    try {
      const res = await window.piApi.teamWallBroadcast(room.id, {
        text,
        all: broadcastAll,
        targetBotIds: broadcastAll ? undefined : validTargets,
        submit: true,
      });
      const failed = res.results.filter((r) => !r.ok);
      if (failed.length > 0) {
        setBroadcastAll(false);
        setSelectedTargets(failed.map((result) => result.botId));
        toast.error(`发送失败：${failed.map((f) => `${f.botName}（${f.error || '失败'}）`).join('，')}`);
      } else {
        setBroadcastText('');
        toast.success(`已发送给 ${res.results.length} 位成员`);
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

  if (!hasMembers) {
    return (
      <div className="tm-wall-empty">
        <div className="tm-wall-empty-card">
          <TerminalSquare size={28} aria-hidden="true" />
          <h3>这里会显示成员的终端</h3>
          <p>加入成员后，从成员列表中选择一个终端。</p>
          <button type="button" className="primary-button" onClick={onManageMembers}>
            <UserPlus size={14} aria-hidden="true" />
            <span>邀请 Bot</span>
          </button>
        </div>
      </div>
    );
  }

  const isoMode = snapshot?.cliWallIsolationMode ?? 'worktree';
  const runningInRoom = slots.filter((slot) => slot.kind === 'pty'
    && (slot.status === 'running' || slot.status === 'awaiting_input')).length;
  const activeSlot = !isSplit
    ? slots.find((slot) => slot.botId === effectiveVisibleIds[0]) ?? null
    : null;
  const activeIsStarting = Boolean(activeSlot && startingIds.includes(activeSlot.botId));
  const activeHasRoomHistory = Boolean(
    activeSlot
    && roomMessages.some((m) => {
      if (m.messageKind === 'chat') {
        return (
          m.senderBotId === activeSlot.botId
          || m.targetBotId === activeSlot.botId
          || (m.senderType === 'human' && m.content.includes(`@${activeSlot.botName}`))
        );
      }
      if (m.messageKind === 'task_card' || m.messageKind === 'review_ready' || m.messageKind === 'merge_receipt') {
        const assigneeId = typeof m.payload?.assigneeBotId === 'string' ? m.payload.assigneeBotId : '';
        return m.senderBotId === activeSlot.botId
          || m.targetBotId === activeSlot.botId
          || assigneeId === activeSlot.botId
          || (m.senderType === 'system' && !m.senderBotId && !m.targetBotId && !assigneeId);
      }
      return false;
    }),
  );
  const activeEngineShort = activeSlot ? (ENGINE_META[activeSlot.engineId]?.shortName || activeSlot.engineName) : '';

  return (
    <section className={`tm-wall-root${compact ? ' is-compact' : ''}`} aria-label={`${projectName} · ${room.name} 成员终端`}>
      <div className="tm-wall-toolbar">
        <div className="tm-wall-roster-strip" role="tablist" aria-label="成员终端">
          {!snapshot && <span className="tm-wall-roster-loading" role="status">正在读取终端…</span>}
          {slots.map((slot) => {
            const isFocused = focusedBotId === slot.botId;
            const isInSplit = isSplit && effectiveVisibleIds.includes(slot.botId);
            const isAwaiting = slot.awaitingInput || slot.status === 'awaiting_input';
            const isRunning = slot.status === 'running' || slot.status === 'starting';
            return (
              <button
                key={slot.botId}
                type="button"
                role="tab"
                aria-selected={isFocused}
                title={isAwaiting ? `${slot.botName} · 等待输入` : isRunning ? `${slot.botName} · 运行中` : slot.botName}
                className={`tm-wall-roster-tab${isInSplit && !isFocused ? ' is-in-split' : ''}`}
                onClick={() => handleSwapVisibleBot(slot.botId)}
              >
                <TeamBotAvatar id={botById.get(slot.botId)?.avatarId || slot.avatarId} className="tm-wall-avatar-xs" />
                <span className="tm-wall-roster-name">{slot.botName}</span>
                {isAwaiting ? (
                  <span className="tm-room-tab-dot is-awaiting" aria-label="等待确认" />
                ) : isRunning ? (
                  <span className="tm-room-tab-dot is-running" aria-label="运行中" />
                ) : null}
              </button>
            );
          })}
        </div>
        <div className="tm-wall-toolbar-end">
          {!compact && activeSlot && (
            <div className="tm-wall-active-meta">
              <span className="tm-wall-pane-engine" title={activeSlot.engineName}>
                <TeamEngineIcon engineId={activeSlot.engineId} size={12} />
                <span>{activeEngineShort}</span>
              </span>
              {activeSlot.branchName && (
                <span className="tm-wall-pane-branch" title={activeSlot.cwd}>
                  <GitBranch size={11} aria-hidden="true" />
                  <span>{activeSlot.branchName.replace(/^pi-team\//, '')}</span>
                </span>
              )}
              {activeSlot.kind === 'pty' && activeSlot.status === 'idle' && !activeIsStarting && activeHasRoomHistory && (
                <button
                  type="button"
                  className="tm-wall-head-cta"
                  title={`启动独立的 ${activeSlot.engineName} 交互式终端`}
                  onClick={() => void handleStartBot(activeSlot.botId, { resume: false })}
                >
                  <Play size={11} aria-hidden="true" />
                  <span>启动终端</span>
                </button>
              )}
              {activeSlot.kind === 'pty' && (activeSlot.status === 'running' || activeSlot.status === 'awaiting_input') && (
                <>
                  <button
                    type="button"
                    className="tm-wall-icon-btn"
                    title="摘录当前屏幕发送到群聊"
                    aria-label="发送到群聊"
                    onClick={() => paneRefs.current.get(activeSlot.botId)?.sendToChat()}
                  >
                    <Share2 size={13} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="tm-wall-icon-btn"
                    title="休眠终端释放内存（保留会话可一键恢复）"
                    aria-label="休眠终端"
                    onClick={() => {
                      const snap = paneRefs.current.get(activeSlot.botId)?.captureSnapshot() || '';
                      void window.piApi.teamWallHibernate(room.id, activeSlot.botId, { screenSnapshot: snap }).catch((e) => toast.error(errorText(e)));
                    }}
                  >
                    <Moon size={13} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="tm-wall-icon-btn"
                    title="停止当前 CLI 进程"
                    aria-label="停止进程"
                    onClick={() => void window.piApi.teamWallStop(room.id, activeSlot.botId).catch((e) => toast.error(errorText(e)))}
                  >
                    <Square size={12} aria-hidden="true" />
                  </button>
                </>
              )}
              {activeSlot.kind === 'pty' && activeIsStarting && (
                <button
                  type="button"
                  className="tm-wall-icon-btn"
                  title="取消启动"
                  aria-label="取消启动"
                  onClick={() => void window.piApi.teamWallStop(room.id, activeSlot.botId).catch((e) => toast.error(errorText(e)))}
                >
                  <Square size={12} aria-hidden="true" />
                </button>
              )}
              {activeSlot.kind === 'task_mirror' && activeSlot.activeTaskId && onOpenTask && (
                <button
                  type="button"
                  className="tm-wall-icon-btn"
                  title="查看任务详情"
                  aria-label="查看任务详情"
                  onClick={() => onOpenTask(activeSlot.activeTaskId)}
                >
                  <ExternalLink size={13} aria-hidden="true" />
                </button>
              )}
              <span className="tm-wall-toolbar-sep" aria-hidden="true" />
            </div>
          )}
          {!compact && isSplit && runningInRoom > 0 && (
            <span className="tm-wall-running-count" title={`本群聊运行 ${runningInRoom} 个终端，系统上限 ${snapshot?.maxActiveBotTerminals ?? 0} 个`}>
              {runningInRoom} 运行中
            </span>
          )}
          {canSplit && (
            <button
              type="button"
              className={`tm-wall-tool-btn${isSplit ? ' is-active' : ''}`}
              aria-pressed={isSplit}
              title={isSplit ? '切回单屏模式（⌘⇧Z）' : '开启双栏分屏（⌘⇧Z）'}
              onClick={toggleSplitMode}
            >
              <Columns2 size={13} aria-hidden="true" />
              <span>{isSplit ? '单屏' : '分屏'}</span>
            </button>
          )}
          {!compact && slots.length > 0 && (
            <button
              type="button"
              className={`tm-wall-tool-btn${showBroadcast ? ' is-active' : ''}`}
              aria-pressed={showBroadcast}
              title="向多个成员同时广播指令"
              onClick={() => setShowBroadcast((prev) => !prev)}
            >
              <Radio size={13} aria-hidden="true" />
              <span>广播</span>
            </button>
          )}
          <button type="button" className="tm-wall-icon-btn" aria-haspopup="menu" aria-expanded={Boolean(menuAnchor)}
            aria-label="终端操作" title="终端操作" onClick={(event) => setMenuAnchor(menuAnchor ? null : event.currentTarget)}>
            <Ellipsis size={15} aria-hidden="true" />
          </button>
        </div>
        {menuAnchor && (
          <ActionMenu anchor={menuAnchor} placement="below" align="end" label="终端操作"
            onClose={() => setMenuAnchor(null)}
            items={[
              ...(!compact ? [
                { label: '启动可见终端', icon: Play, run: () => void handleStartAll() },
                { label: '休眠群聊终端', icon: Moon, run: () => void handleHibernateAll(), disabled: runningInRoom === 0 },
              ] : []),
              { label: '新终端使用独立 Worktree', icon: GitBranch, checked: isoMode === 'worktree', dividerBefore: !compact, run: () => void handleToggleIsolation('worktree') },
              { label: '新终端使用共享目录', icon: Folder, checked: isoMode === 'shared', run: () => void handleToggleIsolation('shared') },
            ]} />
        )}
      </div>

      <div
        ref={gridContainerRef}
        className={`tm-wall-grid cols-${layout.columns} rows-${layout.rows}`}
      >
        {slots
          .filter((slot) => effectiveVisibleIds.includes(slot.botId))
          .map((slot: TeamBotTerminalSlot) => {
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
                existingTaskIds={existingTaskIds}
                starting={startingIds.includes(slot.botId)}
                focused={focusedBotId === slot.botId}
                compact={compact}
                zoomed={!isSplit}
                hiddenByZoom={false}
                hideHeader={!compact && !isSplit}
                hideInlineInput={!compact && showBroadcast}
                onFocus={() => setFocusedBotId(slot.botId)}
                onToggleZoom={() => {
                  if (compact) {
                    onExpandWall();
                    return;
                  }
                  setFocusedBotId(slot.botId);
                  setLayoutMode('single');
                }}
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
                onSteerTask={async (taskId, text, runId) => {
                  const result = await window.piApi.teamSteerTask(taskId, text, runId);
                  if (result.mode === 'steered') toast.success('指令已提交到当前会话');
                  else if (result.task.status === 'queued') toast.success('指令已附加到新一轮任务，正在排队');
                  else toast.success('已附加指令并开始新一轮执行');
                }}
              />
            );
          })}
      </div>

      {!compact && showBroadcast && (
        <form className="tm-wall-broadcast-bar" onSubmit={handleBroadcastSubmit}>
          <div className="tm-wall-broadcast-head">
            <div className="tm-wall-broadcast-targets" role="group" aria-label="广播目标成员">
              <button
                type="button"
                className={`tm-wall-target-chip${broadcastAll ? ' is-selected' : ''}`}
                aria-pressed={broadcastAll}
                onClick={() => {
                  setBroadcastAll(true);
                  setSelectedTargets([]);
                }}
              >
                @全体 ({slots.length})
              </button>
              {slots.map((slot) => {
                const active = !broadcastAll && selectedTargets.includes(slot.botId);
                return (
                  <button
                    key={slot.botId}
                    type="button"
                    className={`tm-wall-target-chip${active ? ' is-selected' : ''}`}
                    aria-pressed={active}
                    onClick={() => toggleBroadcastTarget(slot.botId)}
                  >
                    <TeamBotAvatar id={botById.get(slot.botId)?.avatarId || slot.avatarId} className="tm-wall-avatar-xs" />
                    <span>{slot.botName}</span>
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              className="tm-wall-icon-btn"
              aria-label="关闭广播栏"
              title="收起广播栏"
              onClick={() => setShowBroadcast(false)}
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>

          <div className="tm-wall-broadcast-row">
            <span className="tm-wall-broadcast-caret" aria-hidden="true">›</span>
            <textarea
              rows={1}
              className="tm-wall-broadcast-input"
              aria-label="广播指令"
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
                  ? '向全体成员广播指令（Enter 发送，Shift+Enter 换行）…'
                  : validTargets.length > 0
                    ? `向选中的 ${validTargets.length} 位成员发送指令…`
                    : '请选择目标成员或点击 @全体…'
              }
            />
            <button
              type="submit"
              className="tui-prompt-send tm-wall-broadcast-send"
              aria-label={broadcasting ? '发送中' : '广播发送'}
              title="广播发送（Enter）"
              disabled={broadcasting || !broadcastText.trim() || (!broadcastAll && validTargets.length === 0)}
            >
              <ArrowUp size={13} aria-hidden="true" />
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

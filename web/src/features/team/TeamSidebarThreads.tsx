import {
  Archive,
  ChevronDown,
  ChevronRight,
  Copy,
  Folder,
  FolderOpen,
  FolderPlus,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Square,
  Swords,
  Trash2,
  Workflow,
  X,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { createPortal } from 'react-dom';
import type { PiWorkspace } from '../../shell/layout/app-types';
import type { TeamBot, TeamRoute, TeamThread } from '../../types/team';
import { HintButton } from '../../shared/ui/HintButton';
import { LiveIndicatorGlyph } from '../../shared/ui/LiveIndicatorGlyph';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { useToast } from '../../shared/ui/Toast';
import { errorText } from '../../shared/lib/error-text';
import { TeamBotAvatar } from './TeamBotAvatar';
import { TeamEngineIcon } from './TeamEngineBadge';
import { copyTeamText, resolveThreadSidebarMetric, workspaceLabel } from './team-display';

type SidebarFilter = 'all' | 'attention' | 'running';

type ThreadNode = {
  thread: TeamThread;
  children: TeamThread[];
};

function isAttentionState(thread: TeamThread): boolean {
  return thread.displayState === 'needs_you' || thread.displayState === 'ready';
}

function matchesFilter(node: ThreadNode, filter: SidebarFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'attention') {
    return isAttentionState(node.thread) || node.children.some(isAttentionState);
  }
  return node.thread.displayState === 'running' || node.children.some((c) => c.displayState === 'running');
}

export function buildProjectThreadTree(threads: readonly TeamThread[]): {
  active: ThreadNode[];
  archived: ThreadNode[];
} {
  const byParent = new Map<string, TeamThread[]>();
  const roots: TeamThread[] = [];
  for (const thread of threads) {
    if (thread.parentThreadId) {
      const list = byParent.get(thread.parentThreadId) || [];
      list.push(thread);
      byParent.set(thread.parentThreadId, list);
    } else {
      roots.push(thread);
    }
  }
  const sortOrder = (a: TeamThread, b: TeamThread) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt);
  roots.sort(sortOrder);
  const active: ThreadNode[] = [];
  const archived: ThreadNode[] = [];
  for (const root of roots) {
    const children = (byParent.get(root.id) || []).slice().sort((a, b) => a.seqNo - b.seqNo);
    const node: ThreadNode = { thread: root, children };
    if (root.displayState === 'settled') {
      archived.push(node);
    } else {
      active.push(node);
    }
  }
  // Orphaned children whose parent is missing still surface under active/archived safely
  const rootIds = new Set(roots.map((r) => r.id));
  for (const [parentId, list] of byParent.entries()) {
    if (rootIds.has(parentId)) continue;
    for (const orphan of list) {
      const node: ThreadNode = { thread: orphan, children: [] };
      if (orphan.displayState === 'settled') archived.push(node);
      else active.push(node);
    }
  }
  return { active, archived };
}

export function TeamSidebarThreads({
  workspaces,
  expanded,
  runningThreadIds,
  route,
  navigate,
  onAddProject,
  toggle,
}: {
  workspaces: PiWorkspace[];
  expanded: Set<string>;
  runningThreadIds: ReadonlySet<string>;
  route: TeamRoute;
  navigate: (route: TeamRoute) => void;
  onAddProject: () => void;
  toggle: (key: string, open: boolean) => void;
}) {
  const toast = useToast();
  const confirmation = useActionConfirmation();
  const [threadsByWorkspace, setThreadsByWorkspace] = useState<Record<string, TeamThread[]>>({});
  const [botsById, setBotsById] = useState<Record<string, TeamBot>>({});
  const [filter, setFilter] = useState<SidebarFilter>('all');
  const [archivedOpen, setArchivedOpen] = useState<Record<string, boolean>>({});
  const [collapsedParents, setCollapsedParents] = useState<Record<string, boolean>>({});
  const [menuState, setMenuState] = useState<{ thread: TeamThread; x: number; y: number } | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [quickSearchOpen, setQuickSearchOpen] = useState(false);
  const [quickQuery, setQuickQuery] = useState('');
  const [quickIndex, setQuickIndex] = useState(0);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const renameComposingRef = useRef(false);
  const quickComposingRef = useRef(false);
  const quickInputRef = useRef<HTMLInputElement | null>(null);

  const activeThreadId = route.view === 'thread' ? route.threadId : '';

  const loadAll = useCallback(async () => {
    if (!window.piApi?.teamThreadsList) return;
    try {
      const [allThreads, bots] = await Promise.all([
        window.piApi.teamThreadsList(undefined, { includeSettled: true }),
        window.piApi.teamBotsList ? window.piApi.teamBotsList() : Promise.resolve([]),
      ]);
      const grouped: Record<string, TeamThread[]> = {};
      for (const thread of allThreads || []) {
        const list = grouped[thread.workspace] || [];
        list.push(thread);
        grouped[thread.workspace] = list;
      }
      setThreadsByWorkspace(grouped);
      const map: Record<string, TeamBot> = {};
      for (const bot of bots || []) {
        map[bot.id] = bot;
      }
      setBotsById(map);
    } catch {
      // Ignore transient startup errors.
    }
  }, []);

  useEffect(() => {
    void loadAll();
    const off = window.piApi?.onTeamStateChanged?.(() => {
      void loadAll();
    });
    return () => { off?.(); };
  }, [loadAll]);

  // Refresh elapsed running timer every 30s only when something is running
  useEffect(() => {
    if (runningThreadIds.size === 0) return;
    const timer = window.setInterval(() => setNowTick(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [runningThreadIds.size]);

  // Close context menu on outside click / Esc
  useEffect(() => {
    if (!menuState) return;
    const onDown = () => setMenuState(null);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenuState(null); };
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [menuState]);

  const flatActiveThreads = useMemo(() => {
    const out: TeamThread[] = [];
    for (const ws of workspaces) {
      const tree = buildProjectThreadTree(threadsByWorkspace[ws.cwd] || []);
      for (const node of tree.active) {
        if (!matchesFilter(node, filter)) continue;
        out.push(node.thread);
        if (!collapsedParents[node.thread.id]) {
          for (const child of node.children) out.push(child);
        }
      }
    }
    return out;
  }, [workspaces, threadsByWorkspace, filter, collapsedParents]);

  const allThreadsFlat = useMemo(() => {
    const out: TeamThread[] = [];
    for (const list of Object.values(threadsByWorkspace)) {
      for (const thread of list) out.push(thread);
    }
    return out.sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt));
  }, [threadsByWorkspace]);

  // Cmd/Ctrl+K quick-switcher & Alt+ArrowUp/Down active thread switcher
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        const target = event.target as HTMLElement | null;
        if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
          return;
        }
        event.preventDefault();
        setQuickQuery('');
        setQuickIndex(0);
        setQuickSearchOpen((prev) => !prev);
        return;
      }
      if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown') && flatActiveThreads.length > 0) {
        event.preventDefault();
        const currentIdx = flatActiveThreads.findIndex((t) => t.id === activeThreadId);
        const delta = event.key === 'ArrowDown' ? 1 : -1;
        const nextIdx = currentIdx < 0
          ? 0
          : (currentIdx + delta + flatActiveThreads.length) % flatActiveThreads.length;
        const target = flatActiveThreads[nextIdx];
        if (target) {
          navigate({ view: 'thread', cwd: target.workspace, threadId: target.id });
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [flatActiveThreads, activeThreadId, navigate]);

  useEffect(() => {
    if (quickSearchOpen) {
      window.requestAnimationFrame(() => quickInputRef.current?.focus());
    }
  }, [quickSearchOpen]);

  const quickResults = useMemo(() => {
    const q = quickQuery.trim().toLowerCase();
    if (!q) return allThreadsFlat.slice(0, 20);
    return allThreadsFlat
      .filter((t) => {
        const hay = `${t.title} #${t.seqNo} ${t.branchName} ${workspaceLabel(t.workspace)} ${t.engineId}`.toLowerCase();
        return hay.includes(q);
      })
      .slice(0, 20);
  }, [allThreadsFlat, quickQuery]);

  async function commitRename(thread: TeamThread) {
    const nextTitle = renameDraft.trim();
    setRenamingId(null);
    if (!nextTitle || nextTitle === thread.title) return;
    try {
      await window.piApi.teamThreadUpdate(thread.id, { title: nextTitle });
    } catch (cause) {
      toast.error(errorText(cause));
    }
  }

  async function handleStopThread(thread: TeamThread) {
    setMenuState(null);
    try {
      await window.piApi.teamThreadStop(thread.id);
      toast.info(`已停止「${thread.title}」`);
    } catch (cause) {
      toast.error(errorText(cause));
    }
  }

  async function handleArchiveThread(thread: TeamThread) {
    setMenuState(null);
    try {
      await window.piApi.teamThreadArchive(thread.id);
      toast.info(`已归档「${thread.title}」`);
    } catch (cause) {
      toast.error(errorText(cause));
    }
  }

  async function handleDeleteThread(thread: TeamThread) {
    setMenuState(null);
    const hasWorktree = Boolean(thread.worktreeId || thread.isolation === 'worktree');
    const ok = await confirmation.confirm({
      title: `删除线程「${thread.title}」？`,
      description: hasWorktree
        ? '删除将同步终止运行中的进程、清理隔离 Worktree 与黑板产物，未交付的代码改动会丢失。'
        : '删除将同步清理线程记录、子线程与共享黑板产物，此操作不可撤销。',
      confirmLabel: '确认删除',
      tone: 'danger',
      kind: 'delete',
    });
    if (!ok) return;
    try {
      await window.piApi.teamThreadDelete(thread.id);
      if (activeThreadId === thread.id) {
        navigate({ view: 'inbox' });
      }
      toast.success('已删除线程');
    } catch (cause) {
      toast.error(errorText(cause));
    }
  }

  function openMenu(event: ReactMouseEvent, thread: TeamThread) {
    event.stopPropagation();
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    setMenuState({
      thread,
      x: Math.min(rect.right + 4, window.innerWidth - 176),
      y: Math.min(rect.bottom + 4, window.innerHeight - 210),
    });
  }

  function renderThreadRow(thread: TeamThread, children: TeamThread[], isChild: boolean) {
    const active = activeThreadId === thread.id;
    const isRunning = thread.displayState === 'running' || runningThreadIds.has(thread.id);
    const metric = resolveThreadSidebarMetric(thread, children, nowTick);
    const bot = thread.botPresetId ? botsById[thread.botPresetId] : undefined;
    const hasChildren = !isChild && children.length > 0;
    const childrenCollapsed = Boolean(collapsedParents[thread.id]);

    return (
      <div
        key={thread.id}
        className={`t2-sb-row${isChild ? ' is-child' : ''}${active ? ' is-active' : ''}${thread.displayState === 'settled' ? ' is-settled' : ''}`}
        role="button"
        tabIndex={0}
        onClick={() => navigate({ view: 'thread', cwd: thread.workspace, threadId: thread.id })}
        onKeyDown={(e: ReactKeyboardEvent) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            navigate({ view: 'thread', cwd: thread.workspace, threadId: thread.id });
          }
        }}
        title={`${thread.title}${thread.branchName ? ` · ${thread.branchName}` : ''}`}
      >
        {hasChildren && (
          <button
            type="button"
            className="t2-sb-caret"
            aria-label={childrenCollapsed ? '展开子线程' : '收起子线程'}
            onClick={(e) => {
              e.stopPropagation();
              setCollapsedParents((prev) => ({ ...prev, [thread.id]: !prev[thread.id] }));
            }}
          >
            {childrenCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
          </button>
        )}

        <span className={`t2-sb-dot is-${thread.displayState}`} aria-hidden="true">
          {isRunning ? <LiveIndicatorGlyph /> : <i />}
        </span>

        <span className="t2-sb-icon" aria-hidden="true">
          {thread.kind === 'race_group' ? (
            <Swords size={13} />
          ) : thread.kind === 'orchestrator' ? (
            <Workflow size={13} />
          ) : bot?.avatarId ? (
            <TeamBotAvatar id={bot.avatarId} className="t2-sb-avatar" />
          ) : (
            <TeamEngineIcon engineId={thread.engineId || 'pi-studio'} size={14} />
          )}
        </span>

        {renamingId === thread.id ? (
          <input
            className="t2-sb-rename"
            value={renameDraft}
            autoFocus
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => setRenameDraft(e.target.value)}
            onCompositionStart={() => { renameComposingRef.current = true; }}
            onCompositionEnd={() => { renameComposingRef.current = false; }}
            onBlur={() => void commitRename(thread)}
            onKeyDown={(e) => {
              if (renameComposingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === 'Enter') {
                e.preventDefault();
                void commitRename(thread);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                setRenamingId(null);
              }
            }}
          />
        ) : (
          <span className="t2-sb-title">{thread.title || `线程 #${thread.seqNo}`}</span>
        )}

        <span className={`t2-sb-metric is-${metric.tone}`}>
          {metric.diff ? (
            <>
              <span className="t2-diff-add">+{metric.diff.added}</span>
              <span className="t2-diff-del">-{metric.diff.removed}</span>
            </>
          ) : (
            metric.text
          )}
        </span>

        <button
          type="button"
          className="t2-sb-more"
          aria-label="线程操作"
          onClick={(e) => openMenu(e, thread)}
        >
          <MoreHorizontal size={13} />
        </button>
      </div>
    );
  }

  return (
    <div className="t2-sb">
      <div className="workspace-head t2-sb-head">
        <span>项目协作</span>
        <div className="t2-sb-head-actions">
          <HintButton
            className="icon-button"
            aria-label="快捷切换线程"
            hint="快捷搜索线程 (⌘K)"
            onClick={() => {
              setQuickQuery('');
              setQuickIndex(0);
              setQuickSearchOpen(true);
            }}
          >
            <Search size={13} />
          </HintButton>
          <HintButton
            className="icon-button"
            aria-label="添加项目"
            hint="添加本地项目"
            onClick={onAddProject}
          >
            <FolderPlus size={13} />
          </HintButton>
        </div>
      </div>

      <div className="t2-sb-filters" role="tablist" aria-label="线程状态筛选">
        {([
          { id: 'all', label: '全部' },
          { id: 'attention', label: '需关注' },
          { id: 'running', label: '运行中' },
        ] as const).map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={filter === item.id}
            className={`t2-sb-filter${filter === item.id ? ' is-active' : ''}`}
            onClick={() => setFilter(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div className="t2-sb-scroll">
        {workspaces.length === 0 ? (
          <div className="t2-sb-empty">
            <p>添加项目后即可发起并行协作线程。</p>
            <button type="button" className="t2-btn t2-btn-subtle" onClick={onAddProject}>
              <FolderPlus size={13} />
              <span>添加项目</span>
            </button>
          </div>
        ) : (
          workspaces.map((ws) => {
            const isOpen = expanded.has(ws.cwd);
            const rawThreads = threadsByWorkspace[ws.cwd] || [];
            const { active, archived } = buildProjectThreadTree(rawThreads);
            const visibleActive = active.filter((node) => matchesFilter(node, filter));
            const isArchivedExpanded = Boolean(archivedOpen[ws.cwd]);
            const newActive = route.view === 'new' && route.cwd === ws.cwd;

            return (
              <div key={ws.cwd} className="t2-sb-project">
                <div className={`t2-sb-project-row${newActive ? ' is-new-active' : ''}`}>
                  <button
                    type="button"
                    className="t2-sb-project-toggle"
                    aria-expanded={isOpen}
                    onClick={() => toggle(ws.cwd, !isOpen)}
                  >
                    {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                    {isOpen ? <FolderOpen size={13} className="t2-sb-folder" /> : <Folder size={13} className="t2-sb-folder" />}
                    <span className="t2-sb-project-name">{ws.name || workspaceLabel(ws.cwd)}</span>
                  </button>
                  <HintButton
                    className="t2-sb-new-btn"
                    aria-label={`在 ${ws.name || workspaceLabel(ws.cwd)} 中新建线程`}
                    hint="新建协作线程"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (!isOpen) toggle(ws.cwd, true);
                      navigate({ view: 'new', cwd: ws.cwd });
                    }}
                  >
                    <Plus size={13} />
                  </HintButton>
                </div>

                {isOpen && (
                  <div className="t2-sb-tree">
                    {visibleActive.length === 0 && archived.length === 0 ? (
                      <button
                        type="button"
                        className="t2-sb-empty-cta"
                        onClick={() => navigate({ view: 'new', cwd: ws.cwd })}
                      >
                        <Plus size={12} />
                        <span>新建第一条线程</span>
                      </button>
                    ) : (
                      <>
                        {visibleActive.map((node) => (
                          <div key={node.thread.id} className="t2-sb-branch">
                            {renderThreadRow(node.thread, node.children, false)}
                            {node.children.length > 0 && !collapsedParents[node.thread.id] && (
                              <div className="t2-sb-children">
                                {node.children.map((child) => renderThreadRow(child, [], true))}
                              </div>
                            )}
                          </div>
                        ))}
                        {archived.length > 0 && filter === 'all' && (
                          <div className="t2-sb-archived">
                            <button
                              type="button"
                              className="t2-sb-archived-toggle"
                              aria-expanded={isArchivedExpanded}
                              onClick={() => setArchivedOpen((prev) => ({ ...prev, [ws.cwd]: !prev[ws.cwd] }))}
                            >
                              {isArchivedExpanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                              <span>已归档 ({archived.length})</span>
                            </button>
                            {isArchivedExpanded && (
                              <div className="t2-sb-archived-list">
                                {archived.map((node) => (
                                  <div key={node.thread.id} className="t2-sb-branch">
                                    {renderThreadRow(node.thread, node.children, false)}
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {menuState && createPortal(
        <div
          className="t2-ctx-menu"
          style={{ left: menuState.x, top: menuState.y }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => {
              setRenameDraft(menuState.thread.title);
              setRenamingId(menuState.thread.id);
              setMenuState(null);
            }}
          >
            <Pencil size={13} />
            <span>重命名</span>
          </button>
          {menuState.thread.displayState === 'running' && (
            <button type="button" onClick={() => void handleStopThread(menuState.thread)}>
              <Square size={13} />
              <span>停止运行</span>
            </button>
          )}
          {menuState.thread.branchName && (
            <button
              type="button"
              onClick={() => {
                void copyTeamText(menuState.thread.branchName).then((ok) => {
                  if (ok) toast.info(`已复制分支 ${menuState.thread.branchName}`);
                });
                setMenuState(null);
              }}
            >
              <Copy size={13} />
              <span>复制分支名</span>
            </button>
          )}
          {menuState.thread.displayState !== 'settled' && (
            <button type="button" onClick={() => void handleArchiveThread(menuState.thread)}>
              <Archive size={13} />
              <span>归档线程</span>
            </button>
          )}
          <div className="t2-ctx-sep" />
          <button
            type="button"
            className="is-danger"
            onClick={() => void handleDeleteThread(menuState.thread)}
          >
            <Trash2 size={13} />
            <span>删除线程</span>
          </button>
        </div>,
        document.body,
      )}

      {quickSearchOpen && createPortal(
        <div
          className="t2-quick-backdrop"
          onPointerDown={() => setQuickSearchOpen(false)}
        >
          <div
            className="t2-quick-modal"
            role="dialog"
            aria-label="快捷切换协作线程"
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div className="t2-quick-search">
              <Search size={14} />
              <input
                ref={quickInputRef}
                value={quickQuery}
                placeholder="搜索线程标题、#编号、分支或项目…"
                onChange={(e) => {
                  setQuickQuery(e.target.value);
                  setQuickIndex(0);
                }}
                onCompositionStart={() => { quickComposingRef.current = true; }}
                onCompositionEnd={() => { quickComposingRef.current = false; }}
                onKeyDown={(e) => {
                  if (quickComposingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    setQuickSearchOpen(false);
                  } else if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setQuickIndex((i) => Math.min(i + 1, Math.max(0, quickResults.length - 1)));
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setQuickIndex((i) => Math.max(0, i - 1));
                  } else if (e.key === 'Enter' && quickResults[quickIndex]) {
                    e.preventDefault();
                    const picked = quickResults[quickIndex];
                    setQuickSearchOpen(false);
                    navigate({ view: 'thread', cwd: picked.workspace, threadId: picked.id });
                  }
                }}
              />
              <button
                type="button"
                className="icon-button"
                aria-label="关闭"
                onClick={() => setQuickSearchOpen(false)}
              >
                <X size={14} />
              </button>
            </div>
            <div className="t2-quick-list">
              {quickResults.length === 0 ? (
                <div className="t2-quick-empty">未找到匹配的协作线程</div>
              ) : (
                quickResults.map((thread, idx) => (
                  <button
                    key={thread.id}
                    type="button"
                    className={`t2-quick-item${idx === quickIndex ? ' is-selected' : ''}`}
                    onMouseEnter={() => setQuickIndex(idx)}
                    onClick={() => {
                      setQuickSearchOpen(false);
                      navigate({ view: 'thread', cwd: thread.workspace, threadId: thread.id });
                    }}
                  >
                    <span className={`t2-sb-dot is-${thread.displayState}`}><i /></span>
                    <TeamEngineIcon engineId={thread.engineId || 'pi-studio'} size={14} />
                    <span className="t2-quick-title">{thread.title}</span>
                    <span className="t2-quick-meta">
                      {workspaceLabel(thread.workspace)}
                      {thread.branchName ? ` · ${thread.branchName}` : ''}
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>,
        document.body,
      )}

      {confirmation.dialog}
    </div>
  );
}

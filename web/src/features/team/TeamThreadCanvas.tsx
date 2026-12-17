import { PageLoading } from '../../shared/ui/PageLoading';
import { isLocalBrowserUrl } from '../browser/browser-target';
import { gitChangedEvent } from '../git/useGitTools';
import { splitOpenUIAnswer } from './board-reading';
import { summarizeBoardError } from './thread-error';
import {
  Activity,
  AlertTriangle,
  Archive,
  ArrowLeft,
  CheckCircle2,
  Copy,
  FileCode2,
  FileDiff,
  FileText,
  Folder,
  FolderGit2,
  GitBranch,
  GitFork,
  GitMerge,
  GitPullRequest,
  ListTree,
  LoaderCircle,
  MoreHorizontal,
  PanelRight,
  Pencil,
  Play,
  Quote,
  RefreshCw,
  Send,
  ShieldAlert,
  Sparkles,
  Square,
  SquareCheck,
  Trash2,
  Undo2,
  Workflow,
  X,
  XCircle,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useMemo,
  useRef,
  useState,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import type { SettingsTab } from '../../shell/layout/app-shell-config';
import type {
  BoardAsset,
  BoardFileRef,
  TeamBot,
  TeamDeliveryMode,
  TeamMergeConflictReport,
  TeamPermissionDecision,
  TeamPlanNode,
  TeamReviewProgress,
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
import { useToast } from '../../shared/ui/Toast';
import { Markdown } from '../../shared/markdown/Markdown';
import { errorText } from '../../shared/lib/error-text';
import { ReferenceChip } from '../conversation/composer/ReferenceChip';
import { ContextUsageChip } from '../conversation/composer/ContextUsageChip';
import { readableComposerReferences, splitMessageText } from '../conversation/composer/references';
import { ConversationOutline } from '../conversation/outline/ConversationOutline';
import type { OutlineItem } from '../conversation/outline/outline-model';
import { ConversationImageGallery } from '../conversation/transcript/ConversationImageGallery';
import { NarrativeLiveStatus } from '../conversation/transcript/NarrativeWorkstream';
import { TurnTaskChecklist } from '../conversation/tasks/TurnTaskChecklist';
import { BoardView } from './BoardView';
import { branchLineageForEvent, summarizeThreadHeaderState } from './board';
import { BoardDrawToggle } from './BoardDrawToggle';
import { TeamRichComposer, type TeamComposerSubmitPayload, type TeamRichComposerHandle } from './TeamRichComposer';
import { MessageActions } from '../conversation/transcript/MessageActions';
import { TeamTurnRequestsDrawer, type TeamTurnRequestTarget } from './TeamTurnRequestsDialog';
import { ThreadRequestEventsDrawer } from '../usage/ThreadRequestEventsDrawer';
import { TeamBotAvatar } from './TeamBotAvatar';
import { ENGINE_META, TeamEngineIcon } from './TeamEngineBadge';
import { TeamMergeConflictModal } from './TeamMergeConflictModal';
import { TeamRaceCompareView } from './TeamRaceCompareView';
import { TeamThreadDiffView } from './TeamThreadDiffView';
import { TeamThreadInspector } from './TeamThreadInspector';
import { TeamThreadTodoDrawer } from './TeamThreadTodoDrawer';
import { TeamThreadTerminal } from './TeamThreadTerminal';
import { ThreadModelPicker } from './ThreadModelPicker';
import { progressTodosFromDetails, todoDetailsFromPayload } from './thread-todo';
import { useThreadContextControl } from './useThreadContextControl';
import { useThreadTodo } from './useThreadTodo';
import { partitionRoomTraceSteps, resolveRoomLiveLabel, TeamWorkstreamBlock, type RoomToolCallItem, type RoomTraceStep } from './TeamTraceBlocks';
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
  arguments?: Record<string, unknown>;
  patch?: string;
  status?: 'running' | 'done' | 'error';
  output?: string;
};

const USER_MESSAGE_COLLAPSE_MAX_HEIGHT = 136;
const USER_MESSAGE_COLLAPSE_HYSTERESIS = 16;

function ChatUserMessageBody({
  threadId,
  eventId,
  cwd,
  text,
  referencedFiles,
  imageAssets,
  onOpenFile,
}: {
  threadId: string;
  eventId: string;
  cwd: string;
  text: string;
  referencedFiles: BoardFileRef[];
  imageAssets: BoardAsset[];
  onOpenFile?: (path: string) => void;
}) {
  const [loadedImages, setLoadedImages] = useState<Array<{ src: string; alt: string }>>([]);
  const [expanded, setExpanded] = useState(false);
  const [overflow, setOverflow] = useState(false);
  const bubbleRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const imageKey = imageAssets.map(a => `${a.ownerEventId || eventId}:${a.assetId}`).join(',');

  useEffect(() => {
    if (!imageKey) {
      setLoadedImages([]);
      return;
    }
    let alive = true;
    void Promise.all(imageAssets.map(async asset => {
      const src = await window.piApi.teamBoardImage(threadId, {
        assetId: asset.assetId,
        answerEventId: asset.ownerEventId || eventId,
      }).catch(() => null);
      return src ? { src, alt: asset.alt } : null;
    })).then(list => {
      if (alive) setLoadedImages(list.filter((item): item is { src: string; alt: string } => Boolean(item)));
    });
    return () => { alive = false; };
  }, [threadId, eventId, imageKey]);

  const segments = useMemo(() => splitMessageText(text, { cwd }), [text, cwd]);
  const hasReferences = segments.some(seg => seg.kind === 'reference');
  const maybeLong = text.length > 140 || text.includes('\n');

  useLayoutEffect(() => {
    setExpanded(false);
    if (!maybeLong) {
      setOverflow(false);
      return;
    }
    const node = innerRef.current;
    if (!node) return;
    let raf = 0;
    const measure = () => {
      raf = 0;
      const fullHeight = node.getBoundingClientRect().height;
      setOverflow(fullHeight > USER_MESSAGE_COLLAPSE_MAX_HEIGHT + USER_MESSAGE_COLLAPSE_HYSTERESIS);
    };
    measure();
    const observer = new ResizeObserver(() => {
      if (!raf) raf = requestAnimationFrame(measure);
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [text, maybeLong]);

  const openFileRef = (file: BoardFileRef) => {
    if (file.isDirectory) {
      if (cwd && window.piApi?.revealFile) {
        void window.piApi.revealFile({ cwd, path: file.path, source: 'workspace' });
      }
      return;
    }
    if (file.kind === 'workspace' && onOpenFile) {
      onOpenFile(file.path);
    } else if (file.kind === 'attachment' && window.piApi?.openWith) {
      void window.piApi.openWith({ path: file.path, source: 'attachment' });
    }
  };

  const toggleExpand = () => {
    if (!overflow) return;
    if (expanded && bubbleRef.current && bubbleRef.current.getBoundingClientRect().top < 0) {
      bubbleRef.current.scrollIntoView({ block: 'start' });
    }
    setExpanded(prev => !prev);
  };

  const handleBubbleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!overflow) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('a, button, input, textarea, select, img, .t2-msg-user-files, .t2-msg-user-images')) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.toString().trim()) return;
    toggleExpand();
  };

  const handleBubbleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!overflow || event.target !== event.currentTarget) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      toggleExpand();
    }
  };

  const collapsed = overflow && !expanded;

  return (
    <div
      ref={bubbleRef}
      className={`t2-msg-user-bubble${overflow ? ' is-collapsible' : ''}${collapsed ? ' is-collapsed' : ''}`}
      role={overflow ? 'button' : undefined}
      tabIndex={overflow ? 0 : undefined}
      aria-expanded={overflow ? expanded : undefined}
      title={collapsed ? '点击展开完整内容' : undefined}
      onClick={overflow ? handleBubbleClick : undefined}
      onKeyDown={overflow ? handleBubbleKeyDown : undefined}
    >
      <div className="t2-msg-user-content">
        <div className={`t2-msg-user-text-viewport${collapsed ? ' is-collapsed' : ''}`}>
          <div ref={innerRef} className="t2-msg-user-text-inner">
            {hasReferences ? (
              <div className="t2-msg-user-rich">
                {segments.map((seg, idx) => (
                  seg.kind === 'reference'
                    ? <ReferenceChip key={idx} reference={seg.reference} />
                    : <span key={idx}>{seg.text}</span>
                ))}
              </div>
            ) : (
              <Markdown>{text}</Markdown>
            )}
          </div>
        </div>
        {referencedFiles.length > 0 && (
          <div className="t2-msg-user-files" role="list" aria-label="附加文件">
            {referencedFiles.map(file => (
              <button
                key={`${file.kind}:${file.path}`}
                type="button"
                className="t2-msg-user-file-chip"
                title={file.path}
                onClick={() => openFileRef(file)}
              >
                {file.isDirectory ? <Folder size={13} /> : file.kind === 'workspace' ? <FileCode2 size={13} /> : <FileText size={13} />}
                <span>{file.isDirectory ? `${file.name}/` : file.name}</span>
              </button>
            ))}
          </div>
        )}
        {loadedImages.length > 0 && (
          <div className="t2-msg-user-images">
            <ConversationImageGallery images={loadedImages} />
          </div>
        )}
      </div>
    </div>
  );
}

// Remember which parent tab the user entered a child thread from, so clicking
// back to the parent restores the exact originating tab instead of jumping to board.
const childReturnTabByThread = new Map<string, TeamThreadTab>();

export function TeamThreadCanvas({
  cwd,
  threadId,
  activeTab = 'board',
  fileTrigger,
  onOpenFile,
  onOpenSettings,
  onNavigate,
}: {
  cwd: string;
  threadId: string;
  activeTab?: TeamThreadTab;
  fileTrigger?: ReactNode;
  onOpenFile?: (path: string) => void;
  onOpenSettings?: (page?: SettingsTab) => void;
  onNavigate: (route: TeamRoute) => void;
}) {
  const toast = useToast();
  const confirmation = useActionConfirmation();

  const [detail, setDetail] = useState<TeamThreadDetail | null>(null);
  const [parentThread, setParentThread] = useState<TeamThread | null>(null);
  const [botsById, setBotsById] = useState<Record<string, TeamBot>>({});
  const [diff, setDiff] = useState<TeamThreadDiff | null>(null);
  const [worktreeSetup, setWorktreeSetup] = useState<WorktreeSetupStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [diffLoading, setDiffLoading] = useState(true);
  const [selectedDiffFile, setSelectedDiffFile] = useState('');
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [todoOpen, setTodoOpen] = useState(false);
  const [workersOpen, setWorkersOpen] = useState(false);
  const [deliveryMenuOpen, setDeliveryMenuOpen] = useState(false);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [requestEventsOpen, setRequestEventsOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');
  const [inputText, setInputText] = useState('');
  const [sending, setSending] = useState(false);
  const [busyAction, setBusyAction] = useState('');
  const [reviewProgress, setReviewProgress] = useState<TeamReviewProgress | null>(null);
  const [reviewResult, setReviewResult] = useState<{ verdict: string; summary: string; notesCount: number } | null>(null);
  const [escalationDrafts, setEscalationDrafts] = useState<Record<string, string>>({});
  const [conflictReport, setConflictReport] = useState<TeamMergeConflictReport | null>(null);
  const [traceOpenMap, setTraceOpenMap] = useState<Record<string, boolean>>({});
  const [requestTarget, setRequestTarget] = useState<TeamTurnRequestTarget | null>(null);
  const [boardFocusRequest, setBoardFocusRequest] = useState<{ id: string; seq: number } | null>(null);
  const [pinnedToBottom, setPinnedToBottom] = useState(true);
  const [chatOutlineActive, setChatOutlineActive] = useState(0);

  const stageRef = useRef<HTMLDivElement>(null);
  const feedRef = useRef<HTMLDivElement | null>(null);
  const feedInnerRef = useRef<HTMLDivElement | null>(null);
  const pinnedToBottomRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const programmaticScrollRef = useRef(false);
  const pendingChatTurn = useRef('');
  const enteredChatViaCardRef = useRef(false);
  const [chatBranchTargetId, setChatBranchTargetId] = useState('');
  const composerRef = useRef<TeamRichComposerHandle | null>(null);
  const renameComposingRef = useRef(false);
  const escComposingRef = useRef<Record<string, boolean>>({});
  const deliveryRef = useRef<HTMLDivElement | null>(null);
  const overflowRef = useRef<HTMLDivElement | null>(null);
  const diffTimerRef = useRef<number | null>(null);

  const previousTab = useRef(activeTab);
  // Streaming refreshes can complete out of order. Never replace a newer turn
  // with an older response or rewind an explicit delivery choice.
  const knownEvents = useRef(new Set<string>());
  const detailVersion = useRef({ requested: 0, applied: 0 });

  const loadDetail = useCallback(async (silent = false) => {
    if (!window.piApi?.teamThreadGet) return;
    const version = ++detailVersion.current.requested;
    if (!silent) setLoading(true);
    try {
      const next = await window.piApi.teamThreadGet(threadId);
      if (version < detailVersion.current.applied) return;
      const initial = detailVersion.current.applied === 0;
      detailVersion.current.applied = version;
      knownEvents.current = new Set(next?.events.map(e => e.id));
      setDetail(prev => {
        if (!next || !prev || prev.thread.id !== threadId) return next;
        const existing = new Map(prev.events.map(e => [e.id, e]));
        return { ...next, events: next.events.map(e => {
          const local = existing.get(e.id);
          return local && e.payload.streaming && (local.resolved || Number(local.payload.boardSeq) > Number(e.payload.boardSeq))
            ? { ...local, payload: { ...e.payload, ...local.payload, readingLog: e.payload.readingLog } } : e;
        }) };
      });
      if (next?.thread?.parentThreadId) {
        const parentDetail = await window.piApi.teamThreadGet(next.thread.parentThreadId).catch(() => null);
        if (version === detailVersion.current.applied) setParentThread(parentDetail?.thread || null);
      } else {
        setParentThread(null);
      }
    } catch (cause) {
      if (!silent && version >= detailVersion.current.applied) toast.error(errorText(cause));
    } finally {
      if (version >= detailVersion.current.applied) setLoading(false);
    }
  }, [threadId, toast]);

  const diffVersion = useRef(0);
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const loadDiff = useCallback(async (silent = false, options?: { fullPatch?: boolean }) => {
    if (!window.piApi?.teamThreadDiff) return;
    const version = ++diffVersion.current;
    const wantFullPatch = options?.fullPatch ?? (activeTabRef.current === 'diff');
    if (!silent) setDiffLoading(true);
    try {
      const next = await window.piApi.teamThreadDiff(threadId, wantFullPatch ? undefined : { summaryOnly: true });
      if (version === diffVersion.current) setDiff(next);
    } catch {
      // Keep previous diff on transient refresh failure.
    } finally {
      if (version === diffVersion.current) setDiffLoading(false);
    }
  }, [threadId]);

  useEffect(() => {
    if (activeTab === 'diff' && previousTab.current !== 'diff') {
      void loadDiff(Boolean(diff?.patch), { fullPatch: true });
    }
    previousTab.current = activeTab;
  }, [activeTab, diff?.patch, loadDiff]);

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
    setChatBranchTargetId('');
    setWorkersOpen(false);
    setTodoOpen(false);
    setRequestEventsOpen(false);
    pinnedToBottomRef.current = true;
    setPinnedToBottom(true);
    void loadDetail(false);
    void loadDiff(false);
    void loadMetaResources();
  }, [threadId, loadDetail, loadDiff, loadMetaResources]);

  useEffect(() => {
    if (activeTab === 'chat') {
      if (enteredChatViaCardRef.current) {
        enteredChatViaCardRef.current = false;
      } else {
        setChatBranchTargetId('');
      }
    }
  }, [activeTab]);

  useEffect(() => {
    setReviewProgress(null);
    setReviewResult(null);
  }, [threadId]);

  // Live subscription to backend state changes
  useEffect(() => {
    const off = window.piApi?.onTeamStateChanged?.((event) => {
      if (event?.kind === 'bot') { void loadMetaResources(); void loadDetail(true); return; }
      const relevant = !event?.id
        || event.id === threadId
        || event.kind === 'blackboard'
        || event.workspace === cwd;
      if (!relevant) return;
      if (event?.streaming && event.id !== threadId) {
        const delta = event.streamEvent;
        if (!delta) return;
        setDetail(prev => {
          const idx = prev?.children.findIndex(c => c.id === event.id && c.displayState === 'running') ?? -1;
          if (!prev || idx < 0) return prev;
          const child = prev.children[idx];
          const last = child.readingActivity;
          const seq = Number(delta.payload.boardSeq || 0);
          if (last && (last.id !== delta.id || (last.seq || 0) >= seq)) return prev;
          const tools = Array.isArray(delta.payload.toolCalls) ? delta.payload.toolCalls : [];
          const chars = delta.content.length;
          if (last && last.tools === tools.length && last.chars === chars) return prev;
          const children = prev.children.slice();
          children[idx] = { ...child, readingActivity: {
            id: delta.id, seq, tools: tools.length, name: tools.at(-1)?.name, chars,
          } };
          return { ...prev, children };
        });
        return;
      }
      if (event?.id === threadId && event?.streaming && event.streamEvent) {
        const patch = event.streamEvent;
        if (!knownEvents.current.has(patch.id)) { void loadDetail(true); return; }
        setDetail((prev) => {
          if (!prev) return prev;
          const idx = prev.events.findIndex((item) => item.id === patch.id);
          if (idx === -1) return prev;
          const target = prev.events[idx];
          // Never overwrite an already-settled event with a late streaming delta.
          if (target.resolved || Number(patch.payload?.boardSeq) <= Number(target.payload?.boardSeq)) return prev;
          const nextEvents = prev.events.slice();
          nextEvents[idx] = {
            ...target,
            content: patch.content,
            payload: { ...target.payload, ...patch.payload },
          };
          return { ...prev, events: nextEvents };
        });
        return;
      }
      if (event?.id === threadId && event?.reviewProgress) {
        setReviewProgress(event.reviewProgress.active ? event.reviewProgress : null);
        return;
      }
      if (event?.id === threadId && event?.drawingProgress?.answerEventId) {
        const progress = event.drawingProgress;
        setDetail((prev) => {
          if (!prev) return prev;
          const idx = prev.events.findIndex((item) => item.id === progress.answerEventId);
          if (idx === -1) return prev;
          const target = prev.events[idx];
          const existingDrawing = (target.payload?.boardDrawing && typeof target.payload.boardDrawing === 'object')
            ? (target.payload.boardDrawing as Record<string, unknown>)
            : { scene: null, revisionId: '' };
          const nextEvents = prev.events.slice();
          nextEvents[idx] = {
            ...target,
            payload: {
              ...target.payload,
              boardDrawing: {
                ...existingDrawing,
                drawingStatus: 'generating',
                drawingProgress: progress,
              },
            },
          };
          return { ...prev, events: nextEvents };
        });
        return;
      }
      void loadDetail(true);
      if (!event?.streaming && !event?.meta) {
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

  useEffect(() => {
    const onGitChanged = () => {
      void loadDetail(true);
    };
    window.addEventListener(gitChangedEvent, onGitChanged);
    return () => window.removeEventListener(gitChangedEvent, onGitChanged);
  }, [loadDetail]);

  // Close menus on outside click
  useEffect(() => {
    if (!deliveryMenuOpen && !overflowOpen && !workersOpen) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || document.querySelector('dialog[open]')) return;
      if (deliveryMenuOpen || overflowOpen) {
        (deliveryMenuOpen ? deliveryRef : overflowRef).current?.querySelector<HTMLButtonElement>('button[aria-expanded]')?.focus();
        setDeliveryMenuOpen(false);
        setOverflowOpen(false);
        return;
      }
      if (workersOpen) {
        setWorkersOpen(false);
      }
    };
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
    window.addEventListener('keydown', onEscape);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onEscape);
    };
  }, [deliveryMenuOpen, overflowOpen, workersOpen]);

  const thread = detail?.thread || null;
  const events = detail?.events || [];
  const eventsById = useMemo(() => new Map(events.map(event => [event.id, event])), [events]);
  const children = detail?.children || [];
  const blackboard = detail?.blackboard || [];
  const completedWorkers = children.filter((c) => c.displayState === 'ready' || c.displayState === 'settled').length;
  const hasRunningWorker = children.some((c) => c.displayState === 'running');

  // Translate the reading column once on a dock change. Live divider drags and
  // window resizes only update the baseline, without animating terminal geometry.
  const loaded = !!thread;
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!loaded || !stage) return;
    const docks = () => {
      const workspace = stage.closest('.spatial-workspace');
      const slot = !!workspace?.querySelector('.studio-panel-slot:not([data-floating]):not([data-closing])');
      return String(slot);
    };
    let previous = docks();
    let width = stage.clientWidth;
    let slides: Animation[] = [];
    const observer = new ResizeObserver(() => {
      const current = docks();
      const offset = (width - stage.clientWidth) / 2;
      width = stage.clientWidth;
      if (current === previous) return;
      previous = current;
      slides.forEach(animation => animation.cancel());
      if (!offset || document.documentElement.dataset.reducedMotion === 'true'
        || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      const content = stage.querySelectorAll('.t2-chat-shell');
      slides = Array.from(content, node => node.animate([{ translate: offset + 'px' }, { translate: '0px' }],
        { duration: 195, easing: 'cubic-bezier(.2,.78,.28,1)' }));
    });
    observer.observe(stage);
    return () => { observer.disconnect(); slides.forEach(animation => animation.cancel()); };
  }, [loaded]);

  // Failed answers without a trace are rendered once, in the error banner.
  function flashJumpTarget(node: HTMLElement) {
    node.classList.remove('is-jump-highlight');
    void node.offsetWidth;
    node.classList.add('is-jump-highlight');
    window.setTimeout(() => node.classList.remove('is-jump-highlight'), 1600);
  }

  function revealChatTurn(id: string, focusText?: string) {
    const feed = feedRef.current;
    const container = document.getElementById('turn-error-' + id) || document.getElementById('turn-' + id);
    if (!feed || !container || !feed.contains(container)) return false;
    let target: HTMLElement = container;
    const needle = focusText?.trim().toLowerCase();
    if (needle) {
      const candidates = Array.from(container.querySelectorAll<HTMLElement>('p, li, h1, h2, h3, h4, td, th, blockquote, pre'));
      const parts = needle.split(/\s*[·•|/]\s*/).map(s => s.trim()).filter(s => s.length >= 2);
      const exact = candidates.find(el => (el.textContent || '').toLowerCase().includes(needle));
      const partial = !exact && parts.length > 0
        ? candidates.find(el => {
          const text = (el.textContent || '').toLowerCase();
          return parts.some(part => text.includes(part));
        })
        : undefined;
      if (exact || partial) target = (exact || partial)!;
    }
    const reduced = document.documentElement.dataset.reducedMotion === 'true'
      || matchMedia('(prefers-reduced-motion: reduce)').matches;
    programmaticScrollRef.current = true;
    target.scrollIntoView({ block: 'center', behavior: reduced ? 'instant' : 'smooth' });
    flashJumpTarget(target);
    const nextPinned = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 64;
    pinnedToBottomRef.current = nextPinned;
    setPinnedToBottom(nextPinned);
    window.requestAnimationFrame(() => {
      programmaticScrollRef.current = false;
      if (feedRef.current) lastScrollTopRef.current = feedRef.current.scrollTop;
    });
    return true;
  }

  const setPinned = useCallback((next: boolean) => {
    if (pinnedToBottomRef.current !== next) {
      pinnedToBottomRef.current = next;
      setPinnedToBottom(next);
    }
  }, []);

  const scrollFeedToBottom = useCallback((smooth = false) => {
    const el = feedRef.current;
    if (!el) return;
    const targetTop = Math.max(0, el.scrollHeight - el.clientHeight);
    if (!smooth && Math.abs(el.scrollTop - targetTop) <= 0.5) {
      lastScrollTopRef.current = el.scrollTop;
      return;
    }
    programmaticScrollRef.current = true;
    const reduced = document.documentElement.dataset.reducedMotion === 'true'
      || matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (smooth && !reduced) {
      el.scrollTo({ top: targetTop, behavior: 'smooth' });
    } else {
      el.scrollTop = targetTop;
    }
    lastScrollTopRef.current = el.scrollTop;
    window.requestAnimationFrame(() => {
      programmaticScrollRef.current = false;
      if (feedRef.current) lastScrollTopRef.current = feedRef.current.scrollTop;
    });
  }, []);

  // Wait for the chat tab to mount before resolving a board source. Explicit
  // navigation wins over automatic scrolling while the response streams.
  const lastEventSig = useMemo(() => {
    const last = events[events.length - 1];
    if (!last) return '0';
    const payload = last.payload || {};
    const steps = Array.isArray(payload.steps) ? payload.steps : [];
    const stepsScore = steps.reduce((sum, step) => {
      if (!step || typeof step !== 'object') return sum;
      const item = step as Record<string, unknown>;
      return sum
        + (typeof item.text === 'string' ? item.text.length : 0)
        + (typeof item.output === 'string' ? item.output.length : 0)
        + (typeof item.status === 'string' ? item.status.length : 0);
    }, steps.length * 17);
    const tools = Array.isArray(payload.toolCalls) ? payload.toolCalls : [];
    const toolsSig = tools
      .map((item) => (item && typeof item === 'object' ? String((item as Record<string, unknown>).status || '') : ''))
      .join(',');
    return `${events.length}:${last.id}:${last.content.length}:${String(payload.thinking || '').length}:${stepsScore}:${toolsSig}:${String(payload.streaming ?? '')}`;
  }, [events]);

  useLayoutEffect(() => {
    if (activeTab !== 'chat') return;
    const el = feedRef.current;
    if (!el) return;
    const target = pendingChatTurn.current;
    pendingChatTurn.current = '';
    if (target && revealChatTurn(target)) return;
    if (pinnedToBottomRef.current) scrollFeedToBottom(false);
  }, [activeTab, pinnedToBottom, lastEventSig, thread?.lastError, scrollFeedToBottom]);

  // Keep the feed pinned to the bottom whenever streaming content grows or
  // thinking/trace sections collapse while the user hasn't scrolled away.
  useEffect(() => {
    if (activeTab !== 'chat') return;
    const inner = feedInnerRef.current;
    if (!inner || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (pinnedToBottomRef.current) {
        scrollFeedToBottom(false);
      }
    });
    observer.observe(inner);
    return () => observer.disconnect();
  }, [activeTab, loaded, scrollFeedToBottom]);

  function handleFeedWheel(event: ReactWheelEvent<HTMLDivElement>) {
    if (event.deltaY >= 0) return;
    const el = feedRef.current;
    if (!el) return;
    if (el.scrollHeight > el.clientHeight + 8) {
      setPinned(false);
    }
  }

  const syncChatOutlineFromScroll = useCallback((el: HTMLDivElement, nearBottom: boolean) => {
    const userNodes = el.querySelectorAll<HTMLElement>('[data-chat-outline-idx]');
    if (userNodes.length === 0) return;
    if (nearBottom) {
      setChatOutlineActive(userNodes.length - 1);
      return;
    }
    const anchorY = el.getBoundingClientRect().top + 96;
    let active = 0;
    for (let i = 0; i < userNodes.length; i += 1) {
      if (userNodes[i].getBoundingClientRect().top <= anchorY) {
        active = i;
      } else {
        break;
      }
    }
    setChatOutlineActive(active);
  }, []);

  function handleFeedScroll() {
    const el = feedRef.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    const prevTop = lastScrollTopRef.current;
    lastScrollTopRef.current = el.scrollTop;
    syncChatOutlineFromScroll(el, dist <= 32);
    if (programmaticScrollRef.current) return;
    if (dist <= 32) {
      setPinned(true);
      return;
    }
    // Only unpin when the user actually scrolls upward (e.g. scrollbar drag or
    // touch), not when streaming content grows or thinking collapses.
    if (el.scrollTop < prevTop - 4 && dist > 64) {
      setPinned(false);
    }
  }

  function jumpToLatest() {
    setPinned(true);
    scrollFeedToBottom(true);
  }

  function switchTab(next: TeamThreadTab) {
    onNavigate({ view: 'thread', cwd, threadId, tab: next });
  }

  function openChildThread(childId: string, preferredTab?: TeamThreadTab) {
    childReturnTabByThread.set(childId, activeTab);
    onNavigate({ view: 'thread', cwd, threadId: childId, tab: preferredTab || activeTab });
  }

  function returnToParent() {
    if (!parentThread) return;
    const returnTab = childReturnTabByThread.get(threadId) || activeTab;
    onNavigate({ view: 'thread', cwd, threadId: parentThread.id, tab: returnTab });
  }

  async function handleAutoTitle() {
    if (!thread || busyAction) return;
    setOverflowOpen(false);
    setBusyAction('auto-title');
    try {
      const res = await window.piApi.teamThreadAutoTitle(thread.id);
      if (res?.ok && res.title) {
        toast.success(`已更新名称：${res.title}`);
        await loadDetail(true);
      } else {
        toast.error(res?.error || '未能生成新名称');
      }
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusyAction('');
    }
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

  async function handleSendMessage(payload: TeamComposerSubmitPayload): Promise<boolean> {
    const text = payload.text.trim();
    if (!text || !thread || sending) return false;
    setSending(true);
    try {
      const branchTarget = activeChatBranch?.targetRound;
      const anchor = branchTarget?.turnId && branchTarget.continuation !== 'blocked'
        ? { roundId: branchTarget.id, answerEventId: branchTarget.turnId }
        : undefined;
      const result = await window.piApi.teamThreadSend(thread.id, {
        content: text,
        ...(anchor ? { from: anchor } : {}),
        ...(payload.referencedFiles.length > 0 ? { referencedFiles: payload.referencedFiles } : {}),
        ...(payload.images.length > 0 ? { images: payload.images } : {}),
      });
      if (activeChatBranch && result?.event?.id) {
        setChatBranchTargetId(result.event.id);
      }
      setInputText('');
      setPinned(true);
      await loadDetail(true);
      return true;
    } catch (cause) {
      toast.error(errorText(cause));
      return false;
    } finally {
      setSending(false);
    }
  }

  async function handleDeleteRound(input: {
    roundId?: string;
    answerEventId?: string;
    descendantCount?: number;
    descendantTitles?: string[];
  }): Promise<string[] | null> {
    if (!thread) return null;
    const descendants = Math.max(0, Number(input.descendantCount || 0));
    const previewTitles = (input.descendantTitles || [])
      .map(t => t.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .slice(0, 3)
      .map(t => `「${t.length > 24 ? `${t.slice(0, 24)}…` : t}」`);
    const previewSuffix = previewTitles.length > 0
      ? `（含 ${previewTitles.join('、')}${descendants > previewTitles.length ? ` 等 ${descendants} 轮` : ''}）`
      : '';
    const confirmed = await confirmation.confirm({
      title: descendants > 0 ? `删除本轮及下游 ${descendants} 轮分支？` : '删除本轮问答？',
      description: descendants > 0
        ? `该节点下方还有 ${descendants} 轮关联问答${previewSuffix}，前置节点移除后下游上下文将失效，因此共将永久删除 ${descendants + 1} 轮问答及其所有图解与附图；已记录的 Token 与费用统计不受影响。`
        : '将永久删除该轮提问、回答、图解与附图，无法恢复；已记录的 Token 与费用统计不受影响。',
      confirmLabel: descendants > 0 ? `确认删除 ${descendants + 1} 轮` : '确认删除',
      tone: 'danger',
      kind: 'delete',
    });
    if (!confirmed) return null;
    try {
      const res = await window.piApi.teamThreadDeleteRound(thread.id, {
        roundId: input.roundId,
        answerEventId: input.answerEventId,
      });
      const removedEvents = new Set([
        ...(res?.deletedEventIds || []),
        ...(res?.deletedRoundIds || []),
        ...(res?.deletedAnswerIds || []),
      ]);
      if (chatBranchTargetId && removedEvents.has(chatBranchTargetId)) {
        setChatBranchTargetId('');
      }
      await loadDetail(true);
      const total = res?.deletedCount || (descendants + 1);
      toast.info(total > 1 ? `已级联删除本轮及下游共 ${total} 轮问答` : '已删除该轮问答');
      return res?.deletedRoundIds || (input.roundId ? [input.roundId] : []);
    } catch (cause) {
      toast.error(errorText(cause));
      return null;
    }
  }

  async function handleStop(answerEventId?: string) {
    if (!thread) return;
    setBusyAction(answerEventId ? `stop:${answerEventId}` : 'stop');
    try {
      await window.piApi.teamThreadStop(thread.id, answerEventId ? { answerEventId } : undefined);
      toast.info(answerEventId ? '已暂停该分支执行' : '已停止线程执行');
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
    setReviewResult(null);
    setReviewProgress({
      active: true,
      stage: 'preparing',
      filesCount: diff?.files?.length || 0,
      detail: '正在整理代码变更…',
      startedAt: Date.now(),
    });
    try {
      const res = await window.piApi.teamThreadReview(thread.id);
      const verdictText = res.verdict === 'approved' ? '审查通过' : res.verdict === 'changes_requested' ? '建议修改' : '已批注';
      setReviewResult({ verdict: res.verdict, summary: res.summary, notesCount: res.notesCount });
      if (res.notesCount > 0) {
        toast.success(`AI 代码初审完成：${verdictText}（已写入 ${res.notesCount} 条批注）`);
      } else if (res.verdict === 'approved') {
        toast.success('AI 代码初审通过，未发现需要修改的问题');
      } else {
        toast.success(`AI 代码初审完成：${verdictText}`);
      }
      await loadDetail(true);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setReviewProgress(null);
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
      if (res.stashPopConflict) toast.warning('已合并，但本地改动未能自动恢复，请检查 Git stash。');
      else toast.success(`已成功${DELIVERY_LABEL[res.mode]}（${res.changedFiles} 个文件）`);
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
      const res = await window.piApi.teamThreadDeliver(thread.id, { mode: 'merge', resolvedFiles });
      setConflictReport(null);
      if (res.stashPopConflict) toast.warning('已合并，但本地改动未能自动恢复，请检查 Git stash。');
      else toast.success('已解决冲突并合并到主分支');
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
        ? { view: 'thread', cwd, threadId: parentThread.id, tab: childReturnTabByThread.get(thread.id) || activeTab }
        : { view: 'inbox', cwd });
    } catch (cause) {
      toast.error(errorText(cause));
    }
  }

  async function retryThread(target?: { userEventId?: string; answerEventId?: string }) {
    if (!thread || busyAction || sending) return;
    setBusyAction('retry');
    try {
      const targetAnswer = target?.answerEventId ? eventsById.get(target.answerEventId) : latestTurn;
      const targetPayload = targetAnswer?.kind === 'agent_turn' ? targetAnswer.payload : latestTurnPayload;
      const targetHasProgress = Boolean(
        hasDiffChanges
        || thread.durableConversationId
        || (Array.isArray(targetPayload?.steps) && targetPayload.steps.length > 0)
        || (Array.isArray(targetPayload?.toolCalls) && targetPayload.toolCalls.length > 0)
        || (typeof targetPayload?.thinking === 'string' && targetPayload.thinking.trim().length > 0),
      );
      const dispatchOptions = {
        ...(target?.userEventId ? { userEventId: target.userEventId } : {}),
        ...(targetHasProgress
          ? {
              trigger: 'resume',
              extraNote: '上一轮执行中途中断，请承接当前会话上下文与工作区已有修改继续完成剩余步骤，不要重复已完成的操作。',
            }
          : {}),
      };
      await window.piApi.teamThreadDispatch(
        thread.id,
        Object.keys(dispatchOptions).length > 0 ? dispatchOptions : undefined,
      );
      await loadDetail(true);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusyAction('');
    }
  }

  async function handleResolvePermission(eventId: string, decision: TeamPermissionDecision) {
    if (!thread || busyAction) return;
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

  async function handleApprovePlan(eventId: string, nodesOverride: TeamPlanNode[]) {
    if (!thread || busyAction || !nodesOverride.length) return;
    setBusyAction(eventId);
    try {
      await window.piApi.teamThreadApprovePlan(thread.id, eventId, { nodesOverride });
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
  const hasDiffChanges = (diff?.changedFiles ?? thread?.changedFiles ?? 0) > 0;
  const fallbackThreadLabel = thread?.displayState === 'ready' && thread.kind !== 'race_group'
    ? (hasDiffChanges ? '待审阅' : '已回复')
    : thread && (SUBSTATE_LABEL[thread.internalSubstate] || DISPLAY_STATE_LABEL[thread.displayState]);
  const headerState = useMemo(() => {
    if (!detail?.thread) return null;
    return summarizeThreadHeaderState(detail, {
      hasDiffChanges,
      fallbackLabel: fallbackThreadLabel || undefined,
    });
  }, [detail, hasDiffChanges, fallbackThreadLabel]);
  const threadLabel = headerState?.label || fallbackThreadLabel;

  function focusHeaderTarget() {
    if (!headerState?.clickable) return;
    if (activeTab === 'board' && headerState.focusRoundId) {
      setBoardFocusRequest({ id: headerState.focusRoundId, seq: Date.now() });
      return;
    }
    if (headerState.focusEventId) {
      if (activeTab === 'chat') {
        revealChatTurn(headerState.focusEventId);
      } else {
        pendingChatTurn.current = headerState.focusEventId;
        switchTab('chat');
      }
    }
  }

  const latestTurn = [...events].reverse().find(event => event.kind === 'agent_turn' || event.kind === 'user_message');
  const latestTurnIncomplete = Boolean(
    latestTurn?.kind === 'agent_turn'
    && !latestTurn.payload?.streaming
    && (latestTurn.payload?.error || latestTurn.payload?.interrupted || latestTurn.payload?.stopped),
  );
  const showFailure = !isRunning && (
    thread?.internalSubstate === 'interrupted'
    || thread?.internalSubstate === 'failed'
    || thread?.internalSubstate === 'stopped'
    || latestTurnIncomplete
  );
  const lastTurn = showFailure ? latestTurn : undefined;
  const inlineFailureTurnId = showFailure && latestTurnIncomplete && latestTurn
    ? latestTurn.id
    : null;
  const latestTurnPayload = latestTurn?.kind === 'agent_turn' ? latestTurn.payload : undefined;
  const canResumePartialProgress = Boolean(
    hasDiffChanges
    || thread?.durableConversationId
    || (Array.isArray(latestTurnPayload?.steps) && latestTurnPayload.steps.length > 0)
    || (Array.isArray(latestTurnPayload?.toolCalls) && latestTurnPayload.toolCalls.length > 0)
    || (typeof latestTurnPayload?.thinking === 'string' && latestTurnPayload.thinking.trim().length > 0),
  );
  const retryActionLabel = canResumePartialProgress ? '继续执行' : '重试';
  const retryBusyLabel = canResumePartialProgress ? '正在继续…' : '正在重试…';
  const chatBranch = useMemo(
    () => (chatBranchTargetId ? branchLineageForEvent(events, chatBranchTargetId) : null),
    [events, chatBranchTargetId],
  );
  const activeChatBranch = chatBranch && chatBranch.lineageRounds.length < chatBranch.totalRounds
    ? chatBranch
    : null;
  const visibleEvents = useMemo(() => events.filter((ev) => {
    if (ev.kind === 'permission_request' && ev.resolved && ev.payload?.hiddenAfterAllow) {
      return false;
    }
    if (activeChatBranch && !activeChatBranch.eventIds.has(ev.id)) {
      return false;
    }
    return true;
  }), [events, activeChatBranch]);

  const prevVisibleAnswerByUserEvent = useMemo(() => {
    const map = new Map<string, string>();
    let lastAnswerId = '';
    for (const ev of visibleEvents) {
      if (ev.kind === 'user_message') {
        map.set(ev.id, lastAnswerId);
      } else if (ev.kind === 'agent_turn') {
        lastAnswerId = ev.id;
      }
    }
    return map;
  }, [visibleEvents]);

  const { chatOutlineItems, chatOutlineEventIds, chatOutlineIndexById } = useMemo(() => {
    const items: OutlineItem[] = [];
    const ids: string[] = [];
    const indexById = new Map<string, number>();
    let msgIdx = 0;
    for (const ev of visibleEvents) {
      if (ev.kind === 'user_message') {
        const text = ev.content.trim();
        if (text) {
          indexById.set(ev.id, items.length);
          ids.push(ev.id);
          items.push({
            sourceIndex: msgIdx,
            text,
            timestamp: ev.createdAt,
          });
        }
      }
      msgIdx += 1;
    }
    return { chatOutlineItems: items, chatOutlineEventIds: ids, chatOutlineIndexById: indexById };
  }, [visibleEvents]);

  useEffect(() => {
    setChatOutlineActive((current) => {
      if (!chatOutlineItems.length) return 0;
      if (pinnedToBottomRef.current) return chatOutlineItems.length - 1;
      return Math.min(current, chatOutlineItems.length - 1);
    });
  }, [chatOutlineItems.length]);

  const jumpToChatOutlineIndex = useCallback((outlineIdx: number) => {
    const eventId = chatOutlineEventIds[outlineIdx];
    if (!eventId) return;
    setChatOutlineActive(outlineIdx);
    revealChatTurn(eventId);
  }, [chatOutlineEventIds]);

  const activeContextConversationId = useMemo(() => {
    if (!thread || thread.engineId !== 'pi-studio') return '';
    if (activeChatBranch?.targetRound?.turnId) {
      const turnEv = eventsById.get(activeChatBranch.targetRound.turnId);
      const branchSession = typeof turnEv?.payload?.engineSessionId === 'string'
        ? turnEv.payload.engineSessionId.trim()
        : '';
      if (branchSession) return branchSession;
    }
    if (thread.durableConversationId) return thread.durableConversationId;
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const ev = events[i];
      if (ev.kind !== 'agent_turn') continue;
      const sid = typeof ev.payload?.engineSessionId === 'string' ? ev.payload.engineSessionId.trim() : '';
      if (sid) return sid;
    }
    return events.some((ev) => ev.kind === 'agent_turn') ? `team-task-${thread.id}` : '';
  }, [thread, activeChatBranch, eventsById, events]);

  const threadContextControl = useThreadContextControl({
    enabled: Boolean(thread && thread.engineId === 'pi-studio'),
    conversationId: activeContextConversationId || undefined,
    modelRef: thread?.model || currentBot?.engineModel || '',
    running: isRunning,
  });

  const threadTodo = useThreadTodo({
    conversationId: thread?.engineId === 'pi-studio'
      ? (activeContextConversationId || thread?.durableConversationId || undefined)
      : undefined,
    events,
    isRunning,
    drawerOpen: todoOpen,
  });

  const liveBoardTodos = useMemo(
    () => progressTodosFromDetails(threadTodo.current),
    [threadTodo.current],
  );

  function renderEvent(ev: TeamThreadEvent) {
    const payload = ev.payload || {};

    if (ev.kind === 'user_message') {
      const anchor = (payload.from || payload.quoted) as { roundId?: string; answerEventId?: string } | undefined;
      const parentAnswerId = (anchor && typeof anchor.answerEventId === 'string' && anchor.answerEventId)
        || (typeof payload.parentAnswerEventId === 'string' ? payload.parentAnswerEventId : '');
      const answer = parentAnswerId ? eventsById.get(parentAnswerId) : undefined;
      const parentQuestionId = (anchor && typeof anchor.roundId === 'string' && anchor.roundId)
        || (typeof answer?.payload?.userEventId === 'string' ? answer.payload.userEventId : '');
      const question = parentQuestionId ? eventsById.get(parentQuestionId) : undefined;
      const focusText = typeof payload.focus === 'string' ? payload.focus.trim() : '';
      const prevVisibleAnswerId = prevVisibleAnswerByUserEvent.get(ev.id) || '';
      const isBranchJump = Boolean(answer?.kind === 'agent_turn' && answer.id !== prevVisibleAnswerId);
      const showSource = Boolean(answer?.kind === 'agent_turn' && (payload.quoted || focusText || isBranchJump));
      const source = readableComposerReferences(question?.kind === 'user_message' ? question.content : (thread?.title || ''));
      const badgeLabel = payload.quoted ? '引用原文' : focusText ? '引用内容' : '分支起点';
      const userReferencedFiles = Array.isArray(payload.referencedFiles) ? (payload.referencedFiles as BoardFileRef[]) : [];
      const userImageAssets = Array.isArray(payload.imageAssets) ? (payload.imageAssets as BoardAsset[]) : [];
      const jumpToSource = () => {
        if (!answer) return;
        const targetId = focusText ? answer.id : (question?.id || answer.id);
        if (!revealChatTurn(targetId, focusText || undefined) && activeChatBranch) {
          pendingChatTurn.current = targetId;
          setChatBranchTargetId('');
        }
      };
      const outlineIdx = chatOutlineIndexById.get(ev.id);
      return (
        <div
          key={ev.id}
          id={'turn-' + ev.id}
          data-chat-outline-idx={outlineIdx !== undefined ? outlineIdx : undefined}
          className="t2-msg t2-msg-user"
        >
          {showSource && (
            <button type="button" className="t2-msg-source"
              title={focusText ? `定位引用位置 · ${focusText}` : `定位${badgeLabel} · ${source || '本轮提问'}`}
              onClick={jumpToSource}>
              {payload.quoted || focusText ? <Quote size={13} /> : <GitFork size={13} />}
              <span>{badgeLabel}</span>
              <strong>{source}</strong>
              {focusText && <span>· {focusText}</span>}
            </button>
          )}
          <ChatUserMessageBody
            threadId={threadId}
            eventId={ev.id}
            cwd={cwd}
            text={ev.content}
            referencedFiles={userReferencedFiles}
            imageAssets={userImageAssets}
            onOpenFile={onOpenFile}
          />
          <MessageActions text={readableComposerReferences(ev.content)} time={ev.createdAt} label="复制消息" align="end" />
        </div>
      );
    }

    if (ev.kind === 'agent_turn') {
      const streaming = Boolean(payload.streaming);
      const thinking = typeof payload.thinking === 'string' ? payload.thinking : '';
      const rawSteps = Array.isArray(payload.steps) ? (payload.steps as RoomTraceStep[]) : undefined;
      const { processSteps: steps, trailingText } = partitionRoomTraceSteps(rawSteps, ev.content, { settled: !streaming });
      // Preserve full legacy messages if their stored text steps were clipped.
      const isErrorTurn = Boolean(payload.error || payload.stopped || payload.interrupted);
      const isSoftStop = Boolean(payload.stopped || payload.interrupted) && !payload.error;
      const answer = isErrorTurn || (rawSteps?.some(s => s.kind === 'text' && !s.id) && !streaming)
        ? ev.content : trailingText;
      const rawToolCalls = Array.isArray(payload.toolCalls) ? (payload.toolCalls as TraceToolItem[]) : [];
      const toolCalls: RoomToolCallItem[] = rawToolCalls.map((item) => {
        const rawStatus = String(item.status || '');
        return {
          id: item.id,
          name: item.name,
          summary: item.summary,
          arguments: item.arguments,
          patch: item.patch,
          output: item.output,
          status: rawStatus === 'done' || rawStatus === 'completed'
            ? 'completed'
            : rawStatus === 'error' || rawStatus === 'failed'
              ? 'failed'
              : 'running',
        };
      });
      const hasTrace = Boolean(thinking || toolCalls.length > 0 || (steps && steps.length > 0));
      const isInlineFailure = ev.id === inlineFailureTurnId;
      const rawErrorText = isInlineFailure ? (thread?.lastError || answer).trim() : answer.trim();
      const summaryErrorText = summarizeBoardError(rawErrorText);
      const showErrorDetails = Boolean(rawErrorText && rawErrorText !== summaryErrorText);
      const engineName = ENGINE_META[thread?.engineId || 'pi-studio']?.shortName || thread?.engineId || 'Agent';
      const turnStartedAt = typeof payload.startedAt === 'number' && payload.startedAt > 0
        ? payload.startedAt
        : ev.createdAt;
      const turnTodo = streaming
        ? (threadTodo.current || todoDetailsFromPayload(payload.todos))
        : todoDetailsFromPayload(payload.todos);
      const liveActivityLabel = streaming
        ? resolveRoomLiveLabel({
            steps,
            thinking,
            toolCalls,
            todo: turnTodo,
            hasText: Boolean(answer.trim()),
            cwd,
            idleLabel: '正在思考',
          })
        : '';

      return (
        <div key={ev.id} id={'turn-' + ev.id} className="t2-msg t2-msg-agent">
          <div className="t2-msg-agent-head">
            {currentBot?.avatarId ? (
              <TeamBotAvatar id={currentBot.avatarId} className="t2-avatar-sm" />
            ) : (
              <TeamEngineIcon engineId={thread?.engineId || 'pi-studio'} size={18} />
            )}
            <strong>{currentBot?.name || engineName}</strong>
            {!streaming && (
              <span className="t2-msg-time">{formatRelativeTime(ev.createdAt)}</span>
            )}
          </div>

          <div className="t2-msg-agent-body">
            {hasTrace && (
              <div id={'turn-trace-' + ev.id}>
                <TeamWorkstreamBlock
                  steps={steps}
                  thinking={thinking}
                  toolCalls={toolCalls}
                  isStreaming={streaming}
                  hasText={Boolean(answer.trim())}
                  cwd={cwd}
                  controlledOpen={ev.id in traceOpenMap ? traceOpenMap[ev.id] : null}
                  onOpenChange={(nextOpen) => setTraceOpenMap((prev) => ({ ...prev, [ev.id]: nextOpen }))}
                />
              </div>
            )}
            {turnTodo && (
              <TurnTaskChecklist details={turnTodo} live={streaming} />
            )}
            {isErrorTurn || isInlineFailure ? (
              <div
                className="t2-msg-error-card"
                data-tone={isSoftStop || ((thread?.internalSubstate === 'interrupted' || thread?.internalSubstate === 'stopped') && isInlineFailure) ? 'warning' : 'error'}
                data-compact={!isInlineFailure && !showErrorDetails ? 'true' : undefined}
                role="alert"
                id={isInlineFailure ? 'turn-error-' + ev.id : undefined}
              >
                <div className="t2-msg-error-head">
                  <AlertTriangle size={15} aria-hidden="true" />
                  <span className="t2-msg-error-summary">
                    {summaryErrorText || (thread?.internalSubstate === 'stopped' ? '执行已手动停止。' : thread?.internalSubstate === 'interrupted' ? '上次运行已中断。' : '执行失败。')}
                  </span>
                  {isInlineFailure && (
                    <button
                      type="button"
                      className="t2-btn t2-btn-sm t2-btn-primary"
                      disabled={!!busyAction || sending}
                      onClick={() => void retryThread()}
                    >
                      {canResumePartialProgress ? <Play size={12} /> : <RefreshCw size={12} />}
                      <span>{busyAction === 'retry' ? retryBusyLabel : retryActionLabel}</span>
                    </button>
                  )}
                </div>
                {showErrorDetails && (
                  <details className="t2-msg-error-details">
                    <summary>查看错误详情</summary>
                    <pre>{rawErrorText}</pre>
                  </details>
                )}
              </div>
            ) : answer.trim() ? (() => {
              const openuiSplit = splitOpenUIAnswer(answer, { streaming });
              const roundFocusId = (typeof payload.userEventId === 'string' && payload.userEventId) || ev.id;
              return (
              <>
                {(!openuiSplit.hasOpenUI || openuiSplit.prose) && (
                  <div className="t2-msg-markdown">
                    <Markdown streaming={streaming}>{openuiSplit.hasOpenUI ? openuiSplit.prose : answer}</Markdown>
                  </div>
                )}
                {openuiSplit.hasOpenUI && (
                  <div className="t2-openui-card" data-streaming={streaming && !openuiSplit.closed ? 'true' : undefined}>
                    <div className="t2-openui-card-row">
                      <span className="t2-openui-card-icon" aria-hidden="true">
                        {streaming && !openuiSplit.closed ? <LoaderCircle size={14} className="t2-spin" /> : <PanelRight size={14} />}
                      </span>
                      <span className="t2-openui-card-copy">
                        <strong>{openuiSplit.title}</strong>
                        <small>{streaming && !openuiSplit.closed ? '正在右侧画板流式生成交互视图…' : '交互画板已就绪，点击在画板中展开与追问'}</small>
                      </span>
                      <button
                        type="button"
                        className="t2-btn t2-btn-sm t2-openui-card-btn"
                        onClick={() => {
                          setBoardFocusRequest({ id: roundFocusId, seq: Date.now() });
                          switchTab('board');
                        }}
                      >
                        在画板查看
                      </button>
                    </div>
                    {openuiSplit.openuiCode && (
                      <details className="t2-openui-source">
                        <summary>查看 OpenUI 源码</summary>
                        <pre>{openuiSplit.openuiCode}</pre>
                      </details>
                    )}
                  </div>
                )}
                {!streaming && ev.resolved !== false && thread && (() => {
                  const startedAt = typeof payload.startedAt === 'number' ? payload.startedAt : undefined;
                  const durationMs = typeof payload.durationMs === 'number' ? payload.durationMs : undefined;
                  const tokens = typeof payload.tokens === 'number' ? payload.tokens : undefined;
                  const costUsd = typeof payload.costUsd === 'number' ? payload.costUsd : undefined;
                  const toAt = startedAt && durationMs ? startedAt + durationMs : ev.createdAt;
                  const traceOpen = ev.id in traceOpenMap ? traceOpenMap[ev.id] : false;
                  return (
                    <MessageActions text={answer} time={ev.createdAt} label="复制回答">
                      {hasTrace && (
                        <button
                          type="button"
                          className={`message-action${traceOpen ? ' is-active' : ''}`}
                          aria-label={traceOpen ? '收起执行轨迹' : '查看执行轨迹'}
                          title={traceOpen ? '收起本轮思考与工具轨迹' : '展开本轮思考与工具轨迹'}
                          aria-pressed={traceOpen}
                          onClick={() => {
                            const nextOpen = !traceOpen;
                            setTraceOpenMap((prev) => ({ ...prev, [ev.id]: nextOpen }));
                            if (nextOpen) {
                              requestAnimationFrame(() => {
                                document.getElementById('turn-trace-' + ev.id)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                              });
                            }
                          }}
                        >
                          <ListTree aria-hidden="true" />
                        </button>
                      )}
                      <button
                        type="button"
                        className="message-action"
                        aria-label="查看本轮网络与模型调用"
                        title="查看本轮网络请求、模型耗时与报文轨迹"
                        onClick={() => setRequestTarget({
                          eventId: ev.id,
                          conversationId: thread.durableConversationId || '',
                          engineId: typeof payload.engineId === 'string' ? payload.engineId : thread.engineId,
                          model: typeof payload.model === 'string' ? payload.model : thread.model,
                          fromAt: startedAt ?? ev.createdAt,
                          toAt,
                          durationMs,
                          tokens,
                          costUsd,
                        })}
                      >
                        <Activity aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="message-action t2-msg-draw-action"
                        aria-label="在画板中查看图解" title="在画板中查看图解" onClick={() => switchTab('board')}>
                        <Sparkles aria-hidden="true" />
                      </button>
                      {!isRunning && (
                        <button
                          type="button"
                          className="message-action is-danger"
                          aria-label="删除本轮问答"
                          title="删除本轮问答（不影响用量统计）"
                          onClick={() => void handleDeleteRound({
                            roundId: typeof payload.userEventId === 'string' ? payload.userEventId : undefined,
                            answerEventId: ev.id,
                          })}
                        >
                          <Trash2 aria-hidden="true" />
                        </button>
                      )}
                    </MessageActions>
                  );
                })()}
              </>
              );
            })() : null}
            {streaming && !isErrorTurn && !isInlineFailure && (
              <NarrativeLiveStatus startedAt={turnStartedAt} label={liveActivityLabel} />
            )}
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
          assigneeName?: string;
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
            {ev.resolved && <span className="t2-badge is-success">{payload.automation ? '已自动派发' : '已批准派发'}</span>}
          </div>
          {ev.content && <p className="t2-event-card-desc">{ev.content}</p>}
          <ol className="t2-plan-nodes">
            {nodes.map((node, idx) => (
              <li key={node.key || idx} className="t2-plan-node">
                <div className="t2-plan-node-top">
                  <span className="t2-mono-tag">{node.key || `step-${idx + 1}`}</span>
                  <strong>{node.title || '子任务'}</strong>
                  {node.assigneeName && <span className="t2-muted">{node.assigneeName}</span>}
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
                onClick={() => switchTab('board')}
              >
                <Play size={13} />
                <span>前往画板审阅</span>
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
          {(toolName || command || typeof payload.path === 'string') && (
            <pre className="t2-code-snippet">{[toolName, command, typeof payload.path === 'string' ? payload.path : ''].filter(Boolean).join('  ')}</pre>
          )}
          {!ev.resolved && (
            <div className="t2-event-card-actions">
              {payload.canAllowOnce === false ? <span>此引擎不支持单次授权，请在引擎中确认。</span> : (<>
                <button
                  type="button"
                  className="t2-btn t2-btn-primary"
                  disabled={!!busyAction}
                  onClick={() => void handleResolvePermission(ev.id, 'allow_once')}
                >
                  仅本次允许
                </button>
                <button
                  type="button"
                  className="t2-btn"
                  disabled={!!busyAction}
                  onClick={() => void handleResolvePermission(ev.id, 'allow_turn')}
                >
                  本轮允许
                </button>
                <button
                  type="button"
                  className="t2-btn"
                  disabled={!!busyAction}
                  onClick={() => void handleResolvePermission(ev.id, 'allow_always')}
                >
                  此画板始终允许
                </button>
              </>)}
              <button
                type="button"
                className="t2-btn t2-btn-danger"
                disabled={!!busyAction}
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
                      aria-pressed={draft === opt}
                      onClick={() => setEscalationDrafts(prev => ({ ...prev, [ev.id]: opt }))}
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
                  placeholder="选择选项或填写决定，确认后继续…"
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
      const failed = payload.failed === true || payload.status === 'failed';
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
                onClick={() => openChildThread(childId)}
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
    const reviewVerdict = typeof payload.reviewVerdict === 'string' ? payload.reviewVerdict : '';
    if (reviewVerdict) {
      const notesCount = typeof payload.notesCount === 'number' && Number.isFinite(payload.notesCount) ? payload.notesCount : 0;
      const legacyMatch = ev.content.match(/^\[AI 审查(?:\s*·\s*([^\]]+))?\]\s*[^：:]*[：:]\s*([\s\S]*)$/);
      const reviewerName = (typeof payload.reviewerName === 'string' && payload.reviewerName.trim())
        || legacyMatch?.[1]?.trim()
        || '';
      const reviewBody = (typeof payload.summary === 'string' && payload.summary.trim())
        || legacyMatch?.[2]?.trim()
        || ev.content;
      const verdictLabel = reviewVerdict === 'approved'
        ? '审查通过'
        : reviewVerdict === 'changes_requested'
          ? '建议修改'
          : '已批注';
      const verdictTone = reviewVerdict === 'approved'
        ? 'approved'
        : reviewVerdict === 'changes_requested'
          ? 'changes'
          : 'commented';
      return (
        <div key={ev.id} className={`t2-review-notice is-${verdictTone}`}>
          <div className="t2-review-notice-head">
            <span className="t2-review-notice-title">
              {reviewVerdict === 'approved'
                ? <CheckCircle2 size={14} aria-hidden="true" />
                : <Sparkles size={14} aria-hidden="true" />}
              <strong>AI 代码初审</strong>
              {reviewerName && <span className="t2-review-notice-reviewer">{reviewerName}</span>}
            </span>
            <span className={`t2-review-notice-badge is-${verdictTone}`}>{verdictLabel}</span>
            {notesCount > 0 && (
              <button
                type="button"
                className="t2-review-notice-link"
                onClick={() => switchTab('diff')}
              >
                {notesCount} 条批注
              </button>
            )}
            <time className="t2-review-notice-time">{formatRelativeTime(ev.createdAt)}</time>
          </div>
          {reviewBody && (
            <div className="t2-review-notice-body">
              <Markdown>{reviewBody}</Markdown>
            </div>
          )}
        </div>
      );
    }

    const isLongNotice = ev.content.length > 120 || ev.content.includes('\n');
    return (
      <div key={ev.id} className={`t2-system-notice${isLongNotice ? ' is-multiline' : ''}`}>
        <span className="t2-system-notice-text">{ev.content}</span>
        <time className="t2-system-notice-time">{formatRelativeTime(ev.createdAt)}</time>
      </div>
    );
  }

  if (loading && !thread) {
    return (
      <div className="t2-thread-page" aria-busy="true">
        <PageLoading onRetry={() => void loadDetail()}>正在打开画板…</PageLoading>
      </div>
    );
  }

  if (!thread) {
    return (
      <div className="t2-page">
        <div className="t2-empty-state">
          <h2>未找到该协作线程</h2>
          <p>画板可能已被删除。请返回项目选择其他画板。</p>
          <button type="button" className="t2-btn t2-btn-primary" onClick={() => onNavigate({ view: 'inbox', cwd })}>
            返回项目
          </button>
        </div>
      </div>
    );
  }

  const isTurnActive = isRunning || thread.internalSubstate === 'awaiting_permission';
  const modelPickerControl = <ThreadModelPicker locked cwd={cwd} label="切换模型"
    disabled={busyAction === 'discard'}
    deferredNotice={isTurnActive ? '当前回复不受影响，切换后从下一轮生效' : undefined}
    executors={[{ value: thread.engineId, engineId: thread.engineId,
      label: currentBot?.name || ENGINE_META[thread.engineId]?.shortName || thread.engineId,
      preset: currentBot?.engineModel, presetReasoning: currentBot?.engineReasoning, remote: !!thread.executionHostId && thread.executionHostId !== 'local' }]}
    value={{ actor: thread.engineId, model: thread.model || '', reasoning: thread.reasoning }}
    onChange={async next => {
      if (next.model === thread.model && next.reasoning === thread.reasoning) return;
      const updated = await window.piApi.teamThreadUpdate(thread.id, { model: next.model, reasoning: next.reasoning });
      setDetail(prev => prev ? { ...prev, thread: updated } : prev);
      if (isTurnActive) {
        toast.info('已切换模型，当前回复不受影响，将在下一轮生效');
      }
    }} />;
  const modelPicker = thread.engineId === 'pi-studio' ? (
    <div className="t2-composer-footer-tools">
      <ContextUsageChip
        compact
        align="right"
        sessionId={threadContextControl.sessionId}
        usage={threadContextControl.usage}
        policy={threadContextControl.policy}
        latestTrace={threadContextControl.latestTrace}
        compacting={threadContextControl.compacting}
        disabled={!threadContextControl.canCompact}
        onCompact={() => { void threadContextControl.compact(); }}
        onOpenPolicySettings={onOpenSettings ? () => onOpenSettings('harness') : undefined}
      />
      {modelPickerControl}
    </div>
  ) : modelPickerControl;
  return (
    <div className="t2-thread-page">
      <header className="t2-thread-header">
        <div className="t2-thread-header-left">
          {parentThread && (
            <button
              type="button"
              className="t2-breadcrumb-btn"
              title={`返回父线程：${parentThread.title}`}
              onClick={returnToParent}
            >
              <ArrowLeft size={13} />
              <span>{parentThread.title}</span>
            </button>
          )}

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
            <div className="t2-thread-identity">
              <span
                className="t2-seq t2-seq-rename"
                title="双击重命名线程"
                onDoubleClick={() => {
                  setRenameDraft(thread.title);
                  setRenaming(true);
                }}
              >
                #{thread.seqNo}
              </span>
              {headerState?.clickable ? (
                <button
                  type="button"
                  className="t2-thread-status-pill is-clickable"
                  data-tone={headerState.tone}
                  title={headerState.hint || threadLabel || undefined}
                  onClick={focusHeaderTarget}
                >
                  {headerState.tone === 'running' ? <LiveIndicatorGlyph /> : <span className="t2-status-pill-dot" aria-hidden="true" />}
                  <span>{threadLabel}</span>
                </button>
              ) : (
                <span
                  className="t2-thread-status-pill"
                  data-tone={headerState?.tone || 'pending'}
                  title={threadLabel || undefined}
                  onDoubleClick={() => {
                    setRenameDraft(thread.title);
                    setRenaming(true);
                  }}
                >
                  {headerState?.tone === 'running' ? <LiveIndicatorGlyph /> : <span className="t2-status-pill-dot" aria-hidden="true" />}
                  <span>{threadLabel}</span>
                </span>
              )}
            </div>
          )}

          {(() => {
            const loc = detail?.runtimeLocation;
            const kind = loc?.kind || (thread.branchName ? 'worktree' : null);
            if (!kind) return null;
            if (kind === 'worktree_pending') {
              const base = loc?.baseBranch || thread.baseBranch || '';
              const label = base ? `基于 ${base}` : '下轮自动创建';
              return (
                <span
                  className="t2-branch-pill is-pending"
                  title={base
                    ? `当前无活动工作树，下轮发言将基于主分支 ${base} 自动新建独立工作树（不改动主工作区）\n主目录：${loc?.cwd || cwd}`
                    : `当前无活动工作树，下轮发言将自动新建独立工作树`}
                >
                  <FolderGit2 size={11} />
                  <span className="t2-branch-pill-prefix">待建工作树</span>
                  <span className="t2-branch-pill-sep" aria-hidden="true">·</span>
                  <span className="t2-branch-pill-name">{label}</span>
                </span>
              );
            }
            const branchText = loc?.branch || thread.branchName || '';
            if (!branchText) return null;
            const isWorktree = kind === 'worktree';
            const prefix = isWorktree ? '线程工作树' : '主工作区';
            const pathHint = loc?.cwd ? `\n目录：${loc.cwd}` : '';
            return (
              <button
                type="button"
                className="t2-branch-pill is-clickable"
                title={`${prefix} · ${branchText}${pathHint}\n点击复制分支名`}
                onClick={() => {
                  void copyTeamText(branchText).then((ok) => {
                    if (ok) toast.info(`已复制分支 ${branchText}`);
                  });
                }}
              >
                {isWorktree ? <FolderGit2 size={11} /> : <GitBranch size={11} />}
                <span className="t2-branch-pill-prefix">{prefix}</span>
                <span className="t2-branch-pill-sep" aria-hidden="true">·</span>
                <span className="t2-branch-pill-name">{branchText}</span>
              </button>
            );
          })()}
        </div>

        {/* Right: Diff-only actions (Verify / AI Review / Delivery), Workers, Inspector, Files, Overflow */}
        <div className="t2-thread-header-right">
          {activeTab === 'diff' && thread.kind !== 'race_group' && hasDiffChanges && (
            <>
              <button
                type="button"
                className={`t2-icon-btn t2-corner-btn${thread.verifyStatus === 'passed' ? ' is-passed' : thread.verifyStatus === 'failed' ? ' is-failed' : ''}`}
                disabled={Boolean(busyAction)}
                aria-label={busyAction === 'verify' ? '正在验证' : '运行验证'}
                title={busyAction === 'verify'
                  ? '正在运行验证命令…'
                  : thread.verifyStatus === 'passed'
                    ? '验证已通过（点击重新验证）'
                    : thread.verifyStatus === 'failed'
                      ? '验证未通过（点击重新验证）'
                      : '在当前线程环境运行验证命令'}
                onClick={() => void handleVerify()}
              >
                {busyAction === 'verify' ? (
                  <LoaderCircle size={14} className="t2-spin" />
                ) : thread.verifyStatus === 'passed' ? (
                  <CheckCircle2 size={14} />
                ) : thread.verifyStatus === 'failed' ? (
                  <XCircle size={14} />
                ) : (
                  <Play size={14} />
                )}
              </button>

              <button
                type="button"
                className={`t2-icon-btn t2-corner-btn${busyAction === 'review' ? ' is-busy' : ''}`}
                disabled={Boolean(busyAction) || isRunning}
                aria-label={busyAction === 'review' ? '正在 AI 审查' : 'AI 审查'}
                title={busyAction === 'review' ? (reviewProgress?.detail || '正在进行 AI 代码初审…') : 'AI 代码初审'}
                onClick={() => void handleAutoReview()}
              >
                {busyAction === 'review' ? (
                  <LoaderCircle size={14} className="t2-spin" />
                ) : (
                  <Sparkles size={14} />
                )}
              </button>

              {thread.displayState !== 'settled' && (
                <div className="t2-delivery-wrap" ref={deliveryRef}>
                  <button
                    type="button"
                    className={`t2-icon-btn t2-corner-btn is-deliver${deliveryMenuOpen ? ' is-active' : ''}`}
                    aria-label="交付变更"
                    aria-expanded={deliveryMenuOpen}
                    title={busyAction === 'deliver' ? '正在交付变更…' : '交付变更'}
                    disabled={Boolean(busyAction) || isRunning}
                    onClick={() => setDeliveryMenuOpen((v) => !v)}
                  >
                    {busyAction === 'deliver' ? (
                      <LoaderCircle size={14} className="t2-spin" />
                    ) : (
                      <GitMerge size={14} />
                    )}
                  </button>
                  {deliveryMenuOpen && (
                    <div className="t2-popover t2-delivery-popover" role="menu" aria-label="交付方式">
                      {([
                        { mode: 'merge', Icon: GitMerge },
                        { mode: 'apply', Icon: FileDiff },
                        { mode: 'pr', Icon: GitPullRequest },
                      ] as const).map(({ mode, Icon }) => (
                        <button
                          key={mode}
                          type="button"
                          role="menuitem"
                          className="t2-pop-item"
                          onClick={() => void handleDeliver(mode)}
                        >
                          <Icon size={13} aria-hidden="true" />
                          <span>{DELIVERY_LABEL[mode]}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
              <span className="t2-header-sep" aria-hidden="true" />
            </>
          )}

          {children.length > 0 && thread.kind !== 'race_group' && (
            <button
              type="button"
              className={`t2-icon-btn t2-corner-btn${workersOpen ? ' is-active' : ''}${hasRunningWorker ? ' is-running' : ''}`}
              title={`子线程协作（${completedWorkers}/${children.length}）`}
              aria-label={`子线程协作（${completedWorkers}/${children.length}）`}
              aria-expanded={workersOpen}
              aria-controls="thread-workers-float"
              onClick={() => setWorkersOpen((v) => !v)}
            >
              <Workflow size={14} />
              <span className="t2-corner-badge" aria-hidden="true">
                {children.length}
              </span>
            </button>
          )}

          <button
            type="button"
            className={`t2-icon-btn t2-corner-btn${todoOpen ? ' is-active' : ''}`}
            title={threadTodo.badge.title}
            aria-label="任务清单"
            aria-expanded={todoOpen}
            aria-controls="thread-todo-drawer"
            onClick={() => {
              setTodoOpen((v) => {
                const next = !v;
                if (next) setInspectorOpen(false);
                return next;
              });
            }}
          >
            <SquareCheck size={14} />
          </button>

          <button
            type="button"
            className={`t2-icon-btn t2-corner-btn${inspectorOpen ? ' is-active' : ''}`}
            title={blackboard.length > 0 ? `线程检查器（共享黑板 ${blackboard.length} 项）` : '打开/收起线程检查器'}
            aria-label="检查器" aria-expanded={inspectorOpen} aria-controls="thread-inspector"
            onClick={() => {
              setInspectorOpen((v) => {
                const next = !v;
                if (next) setTodoOpen(false);
                return next;
              });
            }}
          >
            <PanelRight size={14} />
            {blackboard.length > 0 && (
              <span className="t2-corner-badge" aria-hidden="true">
                {blackboard.length}
              </span>
            )}
          </button>

          {fileTrigger}
          <div className="t2-popover-anchor" ref={overflowRef}>
            <button
              type="button"
              className="t2-icon-btn"
              aria-label="更多线程操作" aria-expanded={overflowOpen}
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
                <button
                  type="button"
                  className="t2-pop-item"
                  disabled={Boolean(busyAction)}
                  onClick={() => void handleAutoTitle()}
                >
                  {busyAction === 'auto-title' ? <LoaderCircle size={13} className="t2-spin" /> : <Sparkles size={13} />}
                  <span>AI 生成名称</span>
                </button>
                <button
                  type="button"
                  className="t2-pop-item"
                  onClick={() => {
                    setOverflowOpen(false);
                    setRequestEventsOpen(true);
                  }}
                >
                  <Activity size={13} />
                  <span>调用记录</span>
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
      <div className="t2-thread-body" data-view={activeTab}>
        <div ref={stageRef} className="t2-thread-stage">
          {workersOpen && children.length > 0 && thread.kind !== 'race_group' && (
            <aside
              id="thread-workers-float"
              className="t2-worker-float"
              aria-label="并行子线程进度"
            >
              <div className="t2-worker-float-head">
                <Workflow size={13} aria-hidden="true" />
                <span>子线程协作</span>
                <span className="t2-count-pill">
                  {completedWorkers}/{children.length}
                </span>
                <button
                  type="button"
                  className="t2-icon-btn"
                  aria-label="收起子线程浮窗"
                  onClick={() => setWorkersOpen(false)}
                >
                  <X size={13} />
                </button>
              </div>
              {thread.internalSubstate === 'relay_cap' && (
                <div className="t2-worker-float-relay">
                  <button
                    type="button"
                    className="t2-btn t2-btn-sm t2-btn-primary"
                    onClick={() => void window.piApi.teamThreadContinueRelay(thread.id).then(() => loadDetail(true))}
                  >
                    <RefreshCw size={11} />
                    <span>继续自动接力</span>
                  </button>
                </div>
              )}
              <div className="t2-worker-float-list">
                {children.map((child) => {
                  const childBot = child.botPresetId ? botsById[child.botPresetId] : undefined;
                  return (
                    <button
                      key={child.id}
                      type="button"
                      className={`t2-worker-row is-${child.displayState}`}
                      title={`进入子线程：${child.title}`}
                      onClick={() => openChildThread(child.id)}
                    >
                      <span className={`t2-sb-dot is-${child.displayState}`}>
                        {child.displayState === 'running' ? <LiveIndicatorGlyph /> : <i />}
                      </span>
                      {childBot?.avatarId ? (
                        <TeamBotAvatar id={childBot.avatarId} className="t2-avatar-xs" />
                      ) : (
                        <TeamEngineIcon engineId={child.engineId || 'pi-studio'} size={14} />
                      )}
                      <span className="t2-worker-row-title">{child.title}</span>
                      <span className="t2-worker-row-state">
                        {child.displayState === 'ready' && child.changedFiles > 0 ? (
                          <>
                            <span className="t2-diff-add">+{child.addedLines}</span>
                            <span className="t2-diff-del">-{child.removedLines}</span>
                          </>
                        ) : (
                          child.displayState === 'ready' ? '已回复' : SUBSTATE_LABEL[child.internalSubstate] || DISPLAY_STATE_LABEL[child.displayState]
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            </aside>
          )}

          {thread.kind !== 'race_group' && detail && (
            <div className="board-panel" hidden={activeTab !== 'board'}>
              <BoardView
                key={detail.thread.id}
                modelPicker={modelPicker}
                detail={detail}
                busy={!!busyAction || sending}
                liveTodos={liveBoardTodos}
                diff={diff}
                onOpenFile={onOpenFile}
                onOpenDiff={path => { setSelectedDiffFile(path ?? ''); switchTab('diff'); }}
                onOpenChat={(eventId) => {
                  pendingChatTurn.current = eventId || '';
                  enteredChatViaCardRef.current = Boolean(eventId);
                  setChatBranchTargetId(eventId || '');
                  switchTab('chat');
                }}
                onInspectRequests={(ev) => {
                  const p = ev.payload || {};
                  const startedAt = typeof p.startedAt === 'number' && Number.isFinite(p.startedAt) ? p.startedAt : undefined;
                  const durationMs = typeof p.durationMs === 'number' && Number.isFinite(p.durationMs) ? p.durationMs : undefined;
                  const toAt = startedAt && durationMs ? startedAt + durationMs : ev.createdAt + (durationMs || 60_000);
                  const tokens = typeof p.tokens === 'number' && Number.isFinite(p.tokens) ? p.tokens : undefined;
                  const costUsd = typeof p.costUsd === 'number' && Number.isFinite(p.costUsd) ? p.costUsd : undefined;
                  setRequestTarget({
                    eventId: ev.id,
                    conversationId: thread.durableConversationId || '',
                    engineId: typeof p.engineId === 'string' ? p.engineId : thread.engineId,
                    model: typeof p.model === 'string' ? p.model : thread.model,
                    fromAt: startedAt ?? ev.createdAt,
                    toAt,
                    durationMs,
                    tokens,
                    costUsd,
                  });
                }}
                onDecide={handleReplyEscalation}
                onOpenChildThread={childId => openChildThread(childId, 'board')}
                onApprovePlan={handleApprovePlan}
                onRetry={retryThread}
                retryLabel={retryActionLabel}
                focusRequest={boardFocusRequest}
                onStop={isRunning ? handleStop : undefined}
                onDeleteRound={handleDeleteRound}
                onResolvePermission={handleResolvePermission}
                onSendFeedback={async message => {
                  if (sending) return null;
                  setSending(true);
                  try {
                    const result = await window.piApi.teamThreadSend(thread.id, message);
                    await loadDetail(true);
                    return result.event.id;
                  } catch (cause) {
                    toast.error(errorText(cause));
                    return null;
                  } finally {
                    setSending(false);
                  }
                }}
              />
            </div>
          )}
          {thread.kind === 'race_group' ? (
            <TeamRaceCompareView
              thread={thread}
              onNavigate={onNavigate}
              onRefreshThread={() => loadDetail(true)}
            />
          ) : activeTab === 'board' ? null : activeTab === 'terminal' ? (
            <TeamThreadTerminal
              thread={thread}
              worktreeSetup={worktreeSetup}
              onOpenFile={onOpenFile}
              onOpenUrl={(url) => {
                void (async () => {
                  const raw = String(url || '').trim();
                  if (!raw) return;
                  try {
                    const settings = await window.piApi.browserAdvancedSettings?.();
                    const local = isLocalBrowserUrl(raw);
                    const target = (local ? settings?.localLinkOpenTarget : settings?.webLinkOpenTarget) === 'system'
                      ? 'system'
                      : 'workbench';
                    if (target === 'system') {
                      await (window.piApi.openLink?.(raw, 'external') ?? window.piApi.openExternal?.(raw));
                      return;
                    }
                    await window.piApi.openToolWindow?.({
                      kind: 'browser',
                      url: raw,
                      background: Boolean(settings?.openLinksInBackground),
                    });
                  } catch {
                    await window.piApi.openExternal?.(raw);
                  }
                })();
              }}
              onSendToChat={(text, submit) => {
                switchTab('chat');
                if (submit) {
                  void window.piApi.teamThreadSend(thread.id, { content: text })
                    .then(() => loadDetail(true))
                    .catch((cause) => toast.error(errorText(cause)));
                } else {
                  setInputText((prev) => (prev ? `${prev}\n\n${text}` : text));
                }
              }}
              onOpenSettings={onOpenSettings ? () => onOpenSettings('terminal') : undefined}
            />
          ) : activeTab === 'diff' ? (
            <TeamThreadDiffView
              thread={thread}
              diff={diff}
              loading={diffLoading}
              reviewProgress={reviewProgress}
              reviewResult={reviewResult}
              onDismissReviewResult={() => setReviewResult(null)}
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
              {activeChatBranch && (
                <div className="t2-chat-branch-bar" role="status">
                  <div className="t2-chat-branch-info">
                    <GitFork size={13} aria-hidden="true" />
                    <span>当前支路 · 仅显示 {activeChatBranch.lineageRounds.length}/{activeChatBranch.totalRounds} 轮</span>
                    {activeChatBranch.targetRound.prompt && (
                      <small title={activeChatBranch.targetRound.prompt}>
                        {activeChatBranch.targetRound.prompt.replace(/\s+/g, ' ').trim()}
                      </small>
                    )}
                  </div>
                  <button
                    type="button"
                    className="t2-chat-branch-all"
                    onClick={() => setChatBranchTargetId('')}
                  >
                    显示全部 {activeChatBranch.totalRounds} 轮
                  </button>
                </div>
              )}

              {/* Render the current failure once, following its turn. */}
              <div className="t2-chat-feed-wrap">
                {chatOutlineItems.length >= 2 && (
                  <ConversationOutline
                    items={chatOutlineItems}
                    activeIndex={chatOutlineActive}
                    onJump={jumpToChatOutlineIndex}
                  />
                )}
                <div className="t2-chat-feed" ref={feedRef} onScroll={handleFeedScroll} onWheel={handleFeedWheel}>
                  <div className="t2-chat-feed-inner" ref={feedInnerRef}>
                  {visibleEvents.length === 0 && !thread.lastError ? (
                    <div className="t2-chat-empty">
                      <p>发送一条指令开始执行，或直接描述需要改动的文件与目标。</p>
                    </div>
                  ) : (
                    visibleEvents.map(renderEvent)
                  )}
                  {showFailure && !inlineFailureTurnId && (
                    <div
                      className="t2-msg-error-card t2-thread-banner"
                      data-tone={thread.internalSubstate === 'interrupted' || thread.internalSubstate === 'stopped' ? 'warning' : 'error'}
                      role="alert"
                      id={lastTurn ? 'turn-error-' + lastTurn.id : undefined}
                    >
                      <div className="t2-msg-error-head">
                        <AlertTriangle size={15} aria-hidden="true" />
                        <span className="t2-msg-error-summary">
                          {thread.lastError
                            ? summarizeBoardError(thread.lastError)
                            : (thread.internalSubstate === 'stopped' ? '执行已手动停止。' : thread.internalSubstate === 'interrupted' ? '上次运行已中断。' : '执行失败。')}
                        </span>
                        <button
                          type="button"
                          className="t2-btn t2-btn-sm t2-btn-primary"
                          disabled={!!busyAction || sending}
                          onClick={() => void retryThread()}
                        >
                          {canResumePartialProgress ? <Play size={12} /> : <RefreshCw size={12} />}
                          <span>{busyAction === 'retry' ? retryBusyLabel : retryActionLabel}</span>
                        </button>
                      </div>
                      {thread.lastError && thread.lastError.trim() !== summarizeBoardError(thread.lastError) && (
                        <details className="t2-msg-error-details">
                          <summary>查看错误详情</summary>
                          <pre>{thread.lastError}</pre>
                        </details>
                      )}
                    </div>
                  )}
                  </div>
                </div>
              </div>

              {!pinnedToBottom && (
                <div className="t2-jump-latest">
                  <JumpToLatestButton onClick={jumpToLatest} />
                </div>
              )}

              {/* Bottom Unified Rich Composer */}
              <TeamRichComposer
                ref={composerRef}
                scope={`chat:${thread.id}`}
                cwd={cwd}
                value={inputText}
                onChange={setInputText}
                ariaLabel="继续对话"
                placeholder={
                  isRunning
                    ? '正在执行，可随时补充要求（@ 文件 · $ 技能/MCP/插件）'
                    : '继续对话（@ 文件 · $ 技能/MCP/插件 · Shift + Enter 换行）'
                }
                disabled={sending}
                submitting={sending}
                running={isRunning}
                showDictation
                variant="chat"
                tools={<BoardDrawToggle disabled={sending} />}
                footerExtra={modelPicker}
                onStop={isRunning ? handleStop : undefined}
                onSubmit={handleSendMessage}
              />
            </div>
          )}
        </div>

        {todoOpen && (
          <TeamThreadTodoDrawer
            threadTitle={thread.title}
            todoState={threadTodo}
            onClose={() => setTodoOpen(false)}
          />
        )}

        {inspectorOpen && (
          <TeamThreadInspector
            thread={thread}
            children={children}
            blackboard={blackboard}
            diff={diff}
            worktreeSetup={worktreeSetup}
            onClose={() => setInspectorOpen(false)}
            onJumpToFile={(filePath) => {
              setInspectorOpen(false);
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

      <TeamTurnRequestsDrawer
        target={requestTarget}
        onClose={() => setRequestTarget(null)}
      />

      {requestEventsOpen && (
        <ThreadRequestEventsDrawer
          threadId={thread.id}
          threadTitle={thread.title}
          onClose={() => setRequestEventsOpen(false)}
          onOpenSettings={onOpenSettings ? () => {
            setRequestEventsOpen(false);
            onOpenSettings('request-events');
          } : undefined}
        />
      )}

      {confirmation.dialog}
    </div>
  );
}

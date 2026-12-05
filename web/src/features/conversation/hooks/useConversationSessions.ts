import type { ComposerEditorHandle } from '../composer/ComposerEditor';
import { useRef, useState } from 'react';
import { useStableCallback } from '../../../shared/lib/use-stable-callback';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type {
  ChatMessage,
  RequestTrace,
} from '../../../types/chat-types';
import type {
  ConversationPage,
} from '../../../types/durable-types';
import type {
  ModelSelection,
} from '../../../types/model-types';
import {
  createEmptyModelSelection,
} from '../../../types/model-types';
import type {
  PiSessionSummary,
  PiWorkspace,
} from '../../../shell/layout/app-types';
import type {
  SubagentBudgetSnapshot,
  SubagentChild,
  SubagentTranscript,
} from '../../../types/subagent-types';
import type { OutlineData, OutlineItem } from '../outline/outline-model';
import {
  lastLoadedOutlineIndex,
  outlineFromMessages,
} from '../outline/outline-model';
import {
  clearComposerDraft,
  composerDraftKeyForNew,
  composerDraftKeyForSession,
  moveComposerDraft,
  type ComposerDraft,
} from '../composer/composer-drafts';
import { loadAdjacentPage, loadTranscriptWindow, mergeTranscriptPage, messageKey, TRANSCRIPT_WINDOW_TURNS } from '../transcript/transcript-load.ts';
import { messagesHaveMarkdownCode } from '../../../shared/markdown/markdown-code.ts';
import { preloadMarkdownHighlighter, preloadMarkdownRenderer } from '../../../shared/markdown/Markdown';
import { errorText } from '../../../shared/lib/error-text';
import type { ComposerMenuState } from '../composer/useComposerSuggestions';
import type { ModelPickerRequest } from '../../models/ModelPicker';
import type { SessionStateForPersistence } from './useMessageDelivery';

type Setter<T> = Dispatch<SetStateAction<T>>;
type SessionState = SessionStateForPersistence;
type TranscriptCacheEntry = {
  at: number;
  detail: ConversationPage;
  outline?: OutlineData;
  children: SubagentChild[];
};

type ConversationSessionsDependencies = {
  onNavigate: () => void;
  onPresent: (cwd: string, session: { id: string; title: string } | null, focus?: boolean) => void;
  session: SessionState;
  messages: ChatMessage[];
  sessionRef: MutableRefObject<SessionState>;
  sessionLoadRef: MutableRefObject<number>;
  workspace: string;
  workspaces: PiWorkspace[];
  settingsOpen: boolean;
  canLeaveSettings: () => Promise<boolean>;
  defaultModelSelection: ModelSelection;
  defaultModelWorkspaceRef: MutableRefObject<string>;
  modelRevisionRef: MutableRefObject<Map<string, number>>;
  modelWriteResultsRef: MutableRefObject<Map<string, { revision: number; selection: ModelSelection }>>;
  transcriptCacheRef: MutableRefObject<Map<string, TranscriptCacheEntry>>;
  /** 当前会话已载入窗口的分页游标，用于向上补页。 */
  transcriptPageRef: MutableRefObject<{ sessionId: string; page: { hasOlder?: boolean; hasNewer?: boolean; nextCursor?: string; olderCursor?: string } } | null>;
  prefetchedSessionsRef: MutableRefObject<Set<string>>;
  outlineRequestRef: MutableRefObject<number>;
  subagentRequestRef: MutableRefObject<number>;
  composerDraftKeyRef: MutableRefObject<string>;
  composerDraftsRef: MutableRefObject<Map<string, ComposerDraft>>;
  requestRef: MutableRefObject<string | null>;
  composerEditorRef: MutableRefObject<ComposerEditorHandle | null>;
  setSettingsOpen: Setter<boolean>;
  setSessionLoading: Setter<boolean>;
  setSession: Setter<SessionState>;
  setModelSelection: Setter<ModelSelection>;
  setDefaultModelSelection: Setter<ModelSelection>;
  setMessages: Setter<ChatMessage[]>;
  /** 窗口是否因为跳转被截掉了较新的一段（需要提供「回到最新」入口）。 */
  setTranscriptTruncated: Setter<boolean>;
  setRequestTraces: Setter<RequestTrace[]>;
  setSubagentChildren: Setter<SubagentChild[]>;
  setSubagentBudget: Setter<SubagentBudgetSnapshot | null>;
  setSubagentTranscript: Setter<SubagentTranscript | null>;
  setSubagentError: Setter<string | null>;
  setSubagentLoading: Setter<boolean>;
  setOutlineItems: Setter<OutlineItem[]>;
  setOutlineTotalMessages: Setter<number>;
  setOutlineActive: Setter<number>;
  setComposerMenu: Setter<ComposerMenuState | null>;
  setModelPickerRequest: Setter<ModelPickerRequest | null>;
  setBusy: Setter<boolean>;
  setCompaction: Setter<{ active: boolean; reason?: string }>;
  setRetryInfo: Setter<{ attempt: number; maxAttempts: number; errorMessage?: string } | null>;
  setError: Setter<string | null>;
  loadState: () => Promise<void>;
  loadModelCatalog: (cwd: string) => Promise<unknown>;
  changeWorkspace: (cwd: string) => void;
  expandWorkspace: (cwd: string) => void;
  checkpointComposerDraft: () => void;
  installComposerDraft: (key: string, restore?: boolean) => void;
  currentComposerDraft: () => ComposerDraft;
};

export function useConversationSessions({
  onNavigate, onPresent,
  session,
  messages,
  sessionRef,
  sessionLoadRef,
  workspace,
  workspaces,
  settingsOpen,
  canLeaveSettings,
  defaultModelSelection,
  defaultModelWorkspaceRef,
  modelRevisionRef,
  modelWriteResultsRef,
  transcriptCacheRef,
  transcriptPageRef,
  prefetchedSessionsRef,
  outlineRequestRef,
  subagentRequestRef,
  composerDraftKeyRef,
  composerDraftsRef,
  requestRef,
  composerEditorRef,
  setSettingsOpen,
  setSessionLoading,
  setSession,
  setModelSelection,
  setDefaultModelSelection,
  setMessages,
  setTranscriptTruncated,
  setRequestTraces,
  setSubagentChildren,
  setSubagentBudget,
  setSubagentTranscript,
  setSubagentError,
  setSubagentLoading,
  setOutlineItems,
  setOutlineTotalMessages,
  setOutlineActive,
  setComposerMenu,
  setModelPickerRequest,
  setBusy,
  setCompaction,
  setRetryInfo,
  setError,
  loadState,
  loadModelCatalog,
  changeWorkspace,
  expandWorkspace,
  checkpointComposerDraft,
  installComposerDraft,
  currentComposerDraft,
}: ConversationSessionsDependencies) {
  // 向上补页的并发保护：滚动哨兵会连续触发，不能同时发两页请求。
  const olderLoadingRef = useRef(false);
  const pendingPreloads = useRef(new Map<string, ReturnType<typeof loadTranscriptWindow>>());
  const [pendingDraftModel, setPendingDraftModel] = useState<number>();

  function restoreDraftModel(cwd: string) {
    const defaultsKnown = defaultModelWorkspaceRef.current === cwd;
    const selection = defaultsKnown ? defaultModelSelection : createEmptyModelSelection();
    setModelSelection(selection);
    if (!defaultsKnown) setDefaultModelSelection(selection);
    if (defaultsKnown && selection.modelRef) return;
    const generation = sessionLoadRef.current;
    setPendingDraftModel(generation);
    void loadModelCatalog(cwd).catch(() => {}).finally(() => {
      setPendingDraftModel(current => current === generation ? undefined : current);
    });
  }

  async function startSession(
    cwd = session?.cwd || workspace,
    options: { restoreDraft?: boolean; checkpoint?: boolean; focusTab?: boolean; keepError?: boolean } = {},
  ) {
    if (settingsOpen) {
      if (!await canLeaveSettings()) return;
      setSettingsOpen(false);
    }
    onNavigate();
    onPresent(cwd, null, options.focusTab);
    if (options.checkpoint !== false) checkpointComposerDraft();
    ++sessionLoadRef.current;
    ++outlineRequestRef.current;
    ++subagentRequestRef.current;
    requestRef.current = '';
    setSessionLoading(false);
    sessionRef.current = null;
    setSession(null);
    setMessages([]);
    setRequestTraces([]);
    setSubagentChildren([]);
    setSubagentBudget(null);
    setSubagentTranscript(null);
    setSubagentError(null);
    setSubagentLoading(false);
    setOutlineItems([]);
    setOutlineTotalMessages(0);
    setOutlineActive(0);
    // openWorktree 走「上次会话已不存在 → 新建」时，openSession 刚写入的提示不能被这里清掉。
    if (!options.keepError) setError(null);
    changeWorkspace(cwd);
    const nextKey = composerDraftKeyForNew(cwd);
    const restoreDraft = options.restoreDraft !== false;
    if (!restoreDraft) clearComposerDraft(composerDraftsRef.current, nextKey);
    installComposerDraft(nextKey, restoreDraft);
    if (cwd) expandWorkspace(cwd);
    setComposerMenu(null);
    setModelPickerRequest(null);
    restoreDraftModel(cwd);
    setBusy(false);
    setRetryInfo(null);
    requestAnimationFrame(() => composerEditorRef.current?.focus());
  }

  function selectDraftWorkspace(cwd: string, focusTab = true) {
    onPresent(cwd, null, focusTab);
    const previousKey = composerDraftKeyRef.current;
    const pending = currentComposerDraft();
    const hasPending = Boolean(pending.text.trim()) || pending.attachments.length > 0;
    checkpointComposerDraft();
    ++sessionLoadRef.current;
    ++outlineRequestRef.current;
    ++subagentRequestRef.current;
    setSessionLoading(false);
    sessionRef.current = null;
    setSession(null);
    setSubagentChildren([]);
    setSubagentBudget(null);
    setSubagentTranscript(null);
    setSubagentError(null);
    setSubagentLoading(false);
    setOutlineItems([]);
    setOutlineTotalMessages(0);
    setOutlineActive(0);
    changeWorkspace(cwd);
    const nextKey = composerDraftKeyForNew(cwd);
    if (hasPending) {
      moveComposerDraft(composerDraftsRef.current, previousKey, nextKey, pending);
    }
    installComposerDraft(nextKey);
    setComposerMenu(null);
    setModelPickerRequest(null);
    restoreDraftModel(cwd);
    setError(null);
    if (cwd) expandWorkspace(cwd);
  }

  function prefetchSession(id: string) {
    if (prefetchedSessionsRef.current.has(id)) return;
    prefetchedSessionsRef.current.add(id);
    void preloadMarkdownRenderer().catch(() => { /* optional renderer remains on plain-text fallback */ });
    const read = loadTranscriptWindow(window.piApi.conversationPage, id);
    pendingPreloads.current.set(id, read);
    void read
      .then((page) => {
        if (page?.messages && messagesHaveMarkdownCode(page.messages)) {
          void preloadMarkdownHighlighter().catch(() => { /* code remains readable without highlighting */ });
        }
      })
      .catch(() => {
        prefetchedSessionsRef.current.delete(id);
      })
      .finally(() => pendingPreloads.current.delete(id));
  }

  function applyOutline(data: OutlineData | undefined, loadedMessages: ChatMessage[], fallbackStart = 0) {
    const next = data ?? outlineFromMessages(loadedMessages, fallbackStart);
    setOutlineItems(next.items);
    setOutlineTotalMessages(next.totalMessages);
    setOutlineActive(lastLoadedOutlineIndex(next, loadedMessages));
  }

  async function refreshOutline(sessionId: string, generation = sessionLoadRef.current): Promise<OutlineData | undefined> {
    const request = ++outlineRequestRef.current;
    try {
      const data = await window.piApi.conversationOutline(sessionId);
      if (request !== outlineRequestRef.current || generation !== sessionLoadRef.current) return undefined;
      if (!data) return undefined;
      return { items: data.items, totalMessages: data.totalMessages };
    } catch {
      return undefined;
    }
  }

  async function openSession(item: Pick<PiSessionSummary, 'id'>, reportError = true, focusTab = true): Promise<boolean> {
    if (settingsOpen) {
      if (!await canLeaveSettings()) return false;
      setSettingsOpen(false);
    }
    onNavigate();
    checkpointComposerDraft();
    void preloadMarkdownRenderer().catch(() => { /* Markdown renders as readable plain text */ });
    const load = ++sessionLoadRef.current;
    const modelScope = `session:${item.id}`;
    const modelRevision = modelRevisionRef.current.get(modelScope) ?? 0;
    const outlineRequest = ++outlineRequestRef.current;
    const cached = transcriptCacheRef.current.get(item.id);
    const summary = workspaces.find(row => row.sessions.some(s => s.id === item.id))?.sessions.find(s => s.id === item.id);
    const cacheFresh = cached && !summary?.running && (!summary || summary.updatedAt <= cached.detail.updatedAt)
      && Date.now() - cached.at < 60_000;
    setSessionLoading(!cacheFresh);
    try {
      const [detail, outline, children] = cacheFresh
        ? [cached.detail, cached.outline, cached.children]
        : await Promise.all([
          pendingPreloads.current.get(item.id) ?? loadTranscriptWindow(window.piApi.conversationPage, item.id),
          window.piApi.conversationOutline(item.id).catch(() => undefined),
          window.piApi.sessionSubagents(item.id).catch(() => [] as SubagentChild[]),
        ]);
      if (load !== sessionLoadRef.current) return false;
      if (!detail) {
        if (reportError) setError('这个会话已经不存在，列表已刷新。');
        void loadState().catch(() => { /* 列表刷新失败时保留错误提示 */ });
        return false;
      }
      const nextSession = {
        id: detail.id,
        cwd: detail.cwd,
        title: detail.title,
        longTask: detail.longTask,
        canContinue: Boolean(detail.canContinue),
        continueReason: detail.continueReason,
        runStartedAt: detail.running ? detail.runStartedAt : undefined,
        turnDiffs: detail.turnDiffs,
        totalMessages: outline?.totalMessages,
      };
      onPresent(detail.cwd, nextSession, focusTab);
      sessionRef.current = nextSession;
      setSession(nextSession);
      const lastWrite = modelWriteResultsRef.current.get(modelScope);
      const configuredModel = lastWrite && lastWrite.revision >= modelRevision
        ? lastWrite.selection : undefined;
      setModelSelection(configuredModel
        ? { ...configuredModel, pending: Boolean(detail.running) }
        : detail.model ?? createEmptyModelSelection());
      setMessages(detail.running
        ? detail.messages
        : detail.messages.map((message) => (message.streaming ? { ...message, streaming: false } : message)));
      setTranscriptTruncated(Boolean(detail.page?.hasNewer));
      transcriptPageRef.current = { sessionId: detail.id, page: detail.page ?? { hasOlder: false } };
      setRequestTraces(Array.isArray(detail.requestTraces) ? detail.requestTraces : []);
      setSubagentChildren(Array.isArray(children) ? children : []);
      setSubagentTranscript(null);
      setSubagentError(null);
      setSubagentLoading(false);
      if (outlineRequest === outlineRequestRef.current) {
        applyOutline(outline ? { items: outline.items, totalMessages: outline.totalMessages } : undefined, detail.messages, detail.messageStart);
      }
      changeWorkspace(detail.cwd);
      installComposerDraft(composerDraftKeyForSession(detail.id));
      setComposerMenu(null);
      expandWorkspace(detail.cwd);
      setModelPickerRequest(null);
      setError(null);
      requestRef.current = detail.requestId || '';
      setBusy(Boolean(detail.running));
      setCompaction({ active: Boolean(detail.compacting) });
      setRetryInfo(null);
      if (!detail.running) {
        transcriptCacheRef.current.delete(item.id);
        transcriptCacheRef.current.set(item.id, {
          at: Date.now(),
          detail: configuredModel ? { ...detail, model: configuredModel } : detail,
          outline,
          children,
        });
        while (transcriptCacheRef.current.size > 8) {
          transcriptCacheRef.current.delete(transcriptCacheRef.current.keys().next().value as string);
        }
      }
      return true;
    } catch (error) {
      if (load === sessionLoadRef.current) {
        if (reportError) setError(errorText(error));
        void loadState().catch(() => { /* 列表刷新失败时保留错误提示 */ });
      }
      return false;
    } finally {
      if (load === sessionLoadRef.current) setSessionLoading(false);
    }
  }

  async function loadAdjacentMessages(direction: 'older' | 'newer', beforeApply: () => number[]): Promise<boolean> {
    const sessionId = sessionRef.current?.id;
    const cursor = transcriptPageRef.current;
    const generation = sessionLoadRef.current;
    if (!sessionId || !cursor || cursor.sessionId !== sessionId || olderLoadingRef.current) return false;
    if (direction === 'older' ? !cursor.page.hasOlder : !cursor.page.hasNewer) return false;
    olderLoadingRef.current = true;
    try {
      const incoming = await loadAdjacentPage(window.piApi.conversationPage, sessionId, messages, cursor.page, direction);
      if (!incoming || sessionRef.current?.id !== sessionId || generation !== sessionLoadRef.current
        || transcriptPageRef.current !== cursor) return false;
      const protectedSources = beforeApply();
      const merged = mergeTranscriptPage(messages, incoming.messages, direction, protectedSources);
      const removedOlder = messages.length > 0 && !merged.some(message => messageKey(message) === messageKey(messages[0]));
      const removedNewer = messages.length > 0 && !merged.some(message => messageKey(message) === messageKey(messages[messages.length - 1]));
      const page = {
        hasOlder: direction === 'older' ? (Boolean(incoming.page?.hasOlder) || (incoming.messages.length > 0 && messageKey(merged[0]) !== messageKey(incoming.messages[0]))) : removedOlder || Boolean(cursor.page.hasOlder),
        hasNewer: direction === 'newer' ? (Boolean(incoming.page?.hasNewer) || (incoming.messages.length > 0 && messageKey(merged[merged.length - 1]) !== messageKey(incoming.messages[incoming.messages.length - 1]))) : removedNewer || Boolean(cursor.page.hasNewer),
      };
      transcriptPageRef.current = { sessionId, page };
      setTranscriptTruncated(page.hasNewer);
      if (!incoming.messages.length) return false;
      setMessages(merged);
      return true;
    } catch {
      return false;
    } finally {
      olderLoadingRef.current = false;
    }
  }

  function loadOlderMessages(beforeApply: () => number[]): Promise<boolean> { return loadAdjacentMessages('older', beforeApply); }
  function loadNewerMessages(beforeApply: () => number[]): Promise<boolean> { return loadAdjacentMessages('newer', beforeApply); }

  async function resetToLatest(): Promise<void> {
    const sessionId = sessionRef.current?.id;
    if (!sessionId) return;
    const request = { sessionId, page: transcriptPageRef.current?.page ?? {} };
    transcriptPageRef.current = request;
    try {
      const loaded = await loadTranscriptWindow(window.piApi.conversationPage, sessionId);
      if (!loaded || sessionRef.current?.id !== sessionId || transcriptPageRef.current !== request) return;
      transcriptPageRef.current = { sessionId, page: loaded.page ?? { hasOlder: false } };
      setMessages(loaded.messages);
      setTranscriptTruncated(false);
    } catch { /* keep current window */ }
  }

  /** Load a bounded window around a stable Durable entry id. */
  async function loadMessageWindow(around: number): Promise<boolean> {
    const sessionId = sessionRef.current?.id;
    const generation = sessionLoadRef.current;
    if (!sessionId || !Number.isSafeInteger(around) || around <= 0) return false;
    const request = { sessionId, page: transcriptPageRef.current?.page ?? {} };
    transcriptPageRef.current = request;
    try {
      const detail = await window.piApi.conversationPage({ id: sessionId, turnLimit: TRANSCRIPT_WINDOW_TURNS, around });
      if (!detail || generation !== sessionLoadRef.current || sessionRef.current?.id !== sessionId || transcriptPageRef.current !== request) return false;
      if (!detail.messages.some(message => message.sourceIndex === around)) return false;
      transcriptPageRef.current = { sessionId, page: detail.page ?? { hasOlder: false } };
      setMessages(detail.running
        ? detail.messages
        : detail.messages.map((message) => (message.streaming ? { ...message, streaming: false } : message)));
      setTranscriptTruncated(Boolean(detail.page?.hasNewer));
      return true;
    } catch { return false; }
  }

  const stableStartSession = useStableCallback(startSession);
  const stableSelectDraftWorkspace = useStableCallback(selectDraftWorkspace);
  const stablePrefetchSession = useStableCallback(prefetchSession);
  const stableOpenSession = useStableCallback(openSession);

  return {
    draftModelLoading: pendingDraftModel === sessionLoadRef.current,
    startSession: stableStartSession,
    selectDraftWorkspace: stableSelectDraftWorkspace,
    prefetchSession: stablePrefetchSession,
    applyOutline,
    refreshOutline,
    openSession: stableOpenSession,
    loadOlderMessages,
    loadNewerMessages,
    loadMessageWindow,
    resetToLatest,
  };
}

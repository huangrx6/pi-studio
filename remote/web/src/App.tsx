import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApprovalSheet } from './components/ApprovalSheet.tsx';
import { ConversationList } from './components/ConversationList.tsx';
import { ConversationView } from './components/ConversationView.tsx';
import { HostDrawer } from './components/HostDrawer.tsx';
import { NewConversationSheet } from './components/NewConversationSheet.tsx';
import { PairingView } from './components/PairingView.tsx';
import { WorkDrawer } from './components/WorkDrawer.tsx';
import { RemoteHostClient } from './noise-client.ts';
import { extractAndScrubPairingFragment, type ExtractedPairingFragment } from './pairing-url.ts';
import { createBrowserRemoteStorage } from './storage.ts';
import type {
  ConnectionPhase,
  ConversationMessage,
  ConversationSnapshotPayload,
  ConversationSummary,
  HostStatusSnapshot,
  PairedHostRecord,
  RemoteApprovalItem,
  RemoteConversationEvent,
  RemoteModelOption,
  RemoteTodoItem,
  RemoteTurnDiff,
  ThemePreference,
  WorkspaceSummary,
} from './types.ts';

const THEME_STORAGE_KEY = 'pi_remote_theme_pref';

function loadThemePreference(): ThemePreference {
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
  } catch {
    // ignore storage restriction
  }
  return 'system';
}

function newClientRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function resolveEventConvId(evt: RemoteConversationEvent): string {
  if (typeof evt.convId === 'string' && evt.convId) return evt.convId;
  if (typeof evt.stream === 'string' && evt.stream.startsWith('conv:')) {
    return evt.stream.slice(5);
  }
  return '';
}

export function App() {
  const storage = useMemo(() => createBrowserRemoteStorage(), []);
  const [theme, setTheme] = useState<ThemePreference>(() => loadThemePreference());
  const [booted, setBooted] = useState(false);
  const [hosts, setHosts] = useState<PairedHostRecord[]>([]);
  const [activeHostId, setActiveHostId] = useState<string>('');
  const [showPairing, setShowPairing] = useState(false);
  const [initialPair, setInitialPair] = useState<ExtractedPairingFragment | null>(null);

  const [phase, setPhase] = useState<ConnectionPhase>('idle');
  const [phaseDetail, setPhaseDetail] = useState<string>('');
  const [status, setStatus] = useState<HostStatusSnapshot | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [newConvOpen, setNewConvOpen] = useState(false);
  const [workDrawerOpen, setWorkDrawerOpen] = useState(false);
  const [keepAwakeEnabled, setKeepAwakeEnabled] = useState(true);

  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [selectedConv, setSelectedConv] = useState<ConversationSummary | null>(null);
  const [messages, setMessages] = useState<ConversationMessage[]>([]);
  const [streamingText, setStreamingText] = useState('');
  const [streamingThinking, setStreamingThinking] = useState('');
  const [convRunning, setConvRunning] = useState(false);
  const [canContinue, setCanContinue] = useState(false);
  const [loadingConv, setLoadingConv] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [models, setModels] = useState<RemoteModelOption[]>([]);
  const [selectedModelRef, setSelectedModelRef] = useState('');
  const [selectedThinking, setSelectedThinking] = useState('auto');
  const [approvals, setApprovals] = useState<RemoteApprovalItem[]>([]);
  const [approvalsOpen, setApprovalsOpen] = useState(false);
  const [todos, setTodos] = useState<RemoteTodoItem[]>([]);
  const [turnDiffs, setTurnDiffs] = useState<RemoteTurnDiff[]>([]);
  const [loadingWork, setLoadingWork] = useState(false);

  const clientRef = useRef<RemoteHostClient | null>(null);
  const selectedConvRef = useRef<ConversationSummary | null>(null);
  const subCursorRef = useRef<{ convId: string; epochId: string; rev: number } | null>(null);

  selectedConvRef.current = selectedConv;

  // Apply theme attribute to document root
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'system') {
      root.removeAttribute('data-theme');
    } else {
      root.setAttribute('data-theme', theme);
    }
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore
    }
  }, [theme]);

  // Boot: immediately scrub any QR fragment from URL bar/history & load saved hosts.
  useEffect(() => {
    const extracted = extractAndScrubPairingFragment(window.location.href, (cleanUrl) => {
      window.history.replaceState(null, '', cleanUrl);
    });
    if (extracted) {
      setInitialPair(extracted);
      setShowPairing(true);
    }
    void storage.listHosts().then((list) => {
      setHosts(list);
      if (list.length > 0) {
        setActiveHostId(list[0].hostId);
      } else {
        setShowPairing(true);
      }
      setBooted(true);
    });
  }, [storage]);

  const activeHost = useMemo(
    () => hosts.find((h) => h.hostId === activeHostId) || hosts[0] || null,
    [hosts, activeHostId]
  );

  const activeScopes = status?.scopes || activeHost?.scopes || ['read'];
  const canWrite = activeScopes.includes('write');
  const canControl = activeScopes.includes('control');

  const refreshConversations = useCallback(async () => {
    const client = clientRef.current;
    if (!client || client.getPhase() !== 'online') return;
    setLoadingList(true);
    try {
      const [convRes, wsRes] = await Promise.all([
        client.rpc<{ items?: ConversationSummary[] }>('conversation.list', { limit: 80 }),
        client.rpc<{ workspaces?: WorkspaceSummary[] }>('workspace.list', {}).catch(() => ({ workspaces: [] })),
      ]);
      setConversations(Array.isArray(convRes.items) ? convRes.items : []);
      if (Array.isArray(wsRes.workspaces)) setWorkspaces(wsRes.workspaces);
    } catch {
      // keep previous list
    } finally {
      setLoadingList(false);
    }
  }, []);

  const refreshWorkDetails = useCallback(async (convId: string) => {
    const client = clientRef.current;
    if (!client || client.getPhase() !== 'online' || !convId) return;
    setLoadingWork(true);
    try {
      const [todoRes, diffRes] = await Promise.all([
        client.rpc<{ items?: RemoteTodoItem[] }>('todos.get', { convId }).catch(() => ({ items: [] })),
        client.rpc<{ turnDiffs?: RemoteTurnDiff[] }>('changes.summary', { convId }).catch(() => ({ turnDiffs: [] })),
      ]);
      setTodos(Array.isArray(todoRes.items) ? todoRes.items : []);
      setTurnDiffs(Array.isArray(diffRes.turnDiffs) ? diffRes.turnDiffs : []);
    } finally {
      setLoadingWork(false);
    }
  }, []);

  const loadSnapshotAndSubscribe = useCallback(
    async (conv: ConversationSummary, resumeOnly = false, forceSnapshot = false) => {
      const client = clientRef.current;
      if (!client || client.getPhase() !== 'online') return;
      if (!resumeOnly && !forceSnapshot) setLoadingConv(true);
      try {
        const prev = subCursorRef.current?.convId === conv.id ? subCursorRef.current : null;
        const sub = await client.rpc<{ mode: string; epochId: string; latestRev: number }>(
          'conversation.subscribe',
          prev
            ? { convId: conv.id, epochId: prev.epochId, fromRev: prev.rev }
            : { convId: conv.id }
        );
        subCursorRef.current = { convId: conv.id, epochId: sub.epochId, rev: sub.latestRev };
        if (forceSnapshot || sub.mode === 'snapshot_required' || !resumeOnly) {
          const snap = await client.rpc<ConversationSnapshotPayload>('conversation.snapshot', {
            convId: conv.id,
            limit: 60,
          });
          const state = snap.state || snap;
          if (Array.isArray(state.messages)) setMessages(state.messages);
          const isRunning = Boolean(state.running);
          setConvRunning(isRunning);
          setCanContinue(Boolean(state.canContinue));
          if (!isRunning) {
            setStreamingText('');
            setStreamingThinking('');
          }
        }
        void refreshWorkDetails(conv.id);
      } catch {
        // handled on next reconnect
      } finally {
        setLoadingConv(false);
      }
    },
    [refreshWorkDetails]
  );

  const refreshApprovalsAndModels = useCallback(async () => {
    const client = clientRef.current;
    if (!client || client.getPhase() !== 'online') return;
    try {
      const [permRes, modelRes] = await Promise.all([
        client.rpc<{ items?: RemoteApprovalItem[] }>('permission.list', {}).catch(() => ({ items: [] })),
        client.rpc<{ models?: RemoteModelOption[] }>('models.list', {}).catch(() => ({ models: [] })),
      ]);
      if (Array.isArray(permRes.items)) setApprovals(permRes.items);
      if (Array.isArray(modelRes.models)) setModels(modelRes.models);
    } catch {
      // ignore
    }
  }, []);

  const handleConversationEvent = useCallback(
    (evt: RemoteConversationEvent) => {
      if (evt.type === 'permission.requested') {
        const item = evt.data as unknown as RemoteApprovalItem;
        if (item?.requestId) {
          setApprovals((prev) => [item, ...prev.filter((p) => p.requestId !== item.requestId)]);
          setApprovalsOpen(true);
        }
        return;
      }
      if (evt.type === 'permission.resolved') {
        const reqId = typeof evt.data?.requestId === 'string' ? evt.data.requestId : '';
        if (reqId) {
          setApprovals((prev) => prev.filter((p) => p.requestId !== reqId));
        }
        return;
      }

      const active = selectedConvRef.current;
      const evtConvId = resolveEventConvId(evt);
      if (!active || evtConvId !== active.id) return;
      if (subCursorRef.current && subCursorRef.current.convId === evtConvId) {
        subCursorRef.current.epochId = evt.epochId;
        subCursorRef.current.rev = Math.max(subCursorRef.current.rev, evt.rev);
      }

      if (evt.type === 'assistant.delta') {
        const text = typeof evt.data?.text === 'string' ? evt.data.text : '';
        const thinking = typeof evt.data?.thinking === 'string' ? evt.data.thinking : '';
        setStreamingText(text);
        if (thinking) setStreamingThinking(thinking);
        setConvRunning(true);
      } else if (
        evt.type === 'turn.done' ||
        evt.type === 'turn.aborted' ||
        evt.type === 'turn.error' ||
        evt.type === 'run.completed' ||
        evt.type === 'run.failed' ||
        evt.type === 'assistant.completed'
      ) {
        void loadSnapshotAndSubscribe(active, true, true);
      } else if (evt.type === 'turn.started' || evt.type === 'run.started') {
        setConvRunning(true);
      } else if (evt.type === 'todo.changed' || evt.type === 'turn.diff') {
        void refreshWorkDetails(active.id);
      }
    },
    [loadSnapshotAndSubscribe, refreshWorkDetails]
  );

  // Manage Noise_IK client lifecycle for the active paired host
  useEffect(() => {
    if (!activeHost || showPairing) {
      clientRef.current?.stop();
      clientRef.current = null;
      return;
    }

    const client = new RemoteHostClient({
      host: activeHost,
      storage,
      onPhaseChange: (nextPhase, detail) => {
        setPhase(nextPhase);
        setPhaseDetail(detail || '');
        if (nextPhase === 'online') {
          void refreshConversations();
          void refreshApprovalsAndModels();
          if (selectedConvRef.current) {
            void loadSnapshotAndSubscribe(selectedConvRef.current, true);
          }
        }
      },
      onStatus: (st) => {
        setStatus(st);
        setKeepAwakeEnabled(Boolean(st.autoKeepAwake));
        setHosts((prev) =>
          prev.map((h) =>
            h.hostId === activeHost.hostId
              ? { ...h, hostName: st.hostName || h.hostName, scopes: st.scopes || h.scopes }
              : h
          )
        );
      },
      onEvent: handleConversationEvent,
      onRevoked: () => {
        setHosts((prev) => {
          const next = prev.filter((h) => h.hostId !== activeHost.hostId);
          if (next.length === 0) setShowPairing(true);
          else setActiveHostId(next[0].hostId);
          return next;
        });
        setSelectedConv(null);
      },
    });
    clientRef.current = client;
    void client.start();

    const onWake = () => {
      if (document.visibilityState === 'visible' && client.getPhase() !== 'online' && client.getPhase() !== 'replaced') {
        client.reconnectNow();
      }
    };
    window.addEventListener('online', onWake);
    document.addEventListener('visibilitychange', onWake);

    return () => {
      window.removeEventListener('online', onWake);
      document.removeEventListener('visibilitychange', onWake);
      client.stop();
      if (clientRef.current === client) clientRef.current = null;
    };
  }, [activeHost?.hostId, showPairing, storage, refreshConversations, refreshApprovalsAndModels, loadSnapshotAndSubscribe, handleConversationEvent]);

  const handleSelectConversation = useCallback(
    async (conv: ConversationSummary) => {
      const prev = selectedConvRef.current;
      if (prev && prev.id !== conv.id && clientRef.current?.getPhase() === 'online') {
        void clientRef.current.rpc('conversation.unsubscribe', { convId: prev.id }).catch(() => {});
      }
      subCursorRef.current = null;
      setSelectedConv(conv);
      setMessages([]);
      setStreamingText('');
      setSendError('');
      setTodos([]);
      setTurnDiffs([]);
      await loadSnapshotAndSubscribe(conv, false);
    },
    [loadSnapshotAndSubscribe]
  );

  const handleCreateConversation = useCallback(
    async (cwd: string, title: string) => {
      const client = clientRef.current;
      if (!client) throw new Error('尚未连接桌面端');
      const created = await client.rpc<{ id: string; cwd: string; title: string }>('conversation.create', {
        cwd,
        title: title || undefined,
      });
      const wsName = workspaces.find((w) => w.cwd === cwd)?.name || cwd.split('/').pop() || '工作区';
      const summary: ConversationSummary = {
        id: created.id,
        cwd: created.cwd || cwd,
        workspaceName: wsName,
        title: created.title || title || '新会话',
        running: false,
        updatedAt: Date.now(),
        pinned: false,
      };
      setConversations((prev) => [summary, ...prev]);
      await handleSelectConversation(summary);
    },
    [workspaces, handleSelectConversation]
  );

  const handleBackToList = useCallback(() => {
    const cur = selectedConvRef.current;
    if (cur && clientRef.current?.getPhase() === 'online') {
      void clientRef.current.rpc('conversation.unsubscribe', { convId: cur.id }).catch(() => {});
    }
    subCursorRef.current = null;
    setSelectedConv(null);
    setMessages([]);
    setStreamingText('');
    setSendError('');
    setWorkDrawerOpen(false);
    void refreshConversations();
  }, [refreshConversations]);

  const handleSend = useCallback(async (text: string) => {
    const conv = selectedConvRef.current;
    const client = clientRef.current;
    if (!conv || !client) return;
    setSending(true);
    setSendError('');
    const clientRequestId = newClientRequestId();
    setMessages((prev) => [
      ...prev,
      { id: clientRequestId, role: 'user', content: [{ type: 'text', text }], timestamp: Date.now() },
    ]);
    try {
      await client.rpc('conversation.submit', {
        convId: conv.id,
        clientRequestId,
        text,
      });
      setConvRunning(true);
      setCanContinue(false);
    } catch (err) {
      setSendError(err instanceof Error ? err.message : '发送失败');
    } finally {
      setSending(false);
    }
  }, []);

  const handleInterrupt = useCallback(async () => {
    const conv = selectedConvRef.current;
    const client = clientRef.current;
    if (!conv || !client) return;
    try {
      await client.rpc('conversation.interrupt', { convId: conv.id });
      setConvRunning(false);
    } catch (err) {
      setSendError(err instanceof Error ? err.message : '中断失败');
    }
  }, []);

  const handleContinue = useCallback(async () => {
    const conv = selectedConvRef.current;
    const client = clientRef.current;
    if (!conv || !client) return;
    setSendError('');
    try {
      await client.rpc('conversation.continue', { convId: conv.id });
      setConvRunning(true);
      setCanContinue(false);
    } catch (err) {
      setSendError(err instanceof Error ? err.message : '继续执行失败');
    }
  }, []);

  const handleSelectModel = useCallback(async (modelRef: string) => {
    const conv = selectedConvRef.current;
    const client = clientRef.current;
    if (!conv || !client) return;
    setSelectedModelRef(modelRef);
    try {
      await client.rpc('conversation.setModel', { convId: conv.id, modelRef, cwd: conv.cwd });
    } catch (err) {
      setSendError(err instanceof Error ? err.message : '切换模型失败');
    }
  }, []);

  const handleSelectThinking = useCallback(async (thinkingLevel: string) => {
    const conv = selectedConvRef.current;
    const client = clientRef.current;
    if (!conv || !client) return;
    setSelectedThinking(thinkingLevel);
    try {
      await client.rpc('conversation.setThinking', { convId: conv.id, thinkingLevel });
    } catch (err) {
      setSendError(err instanceof Error ? err.message : '切换思考强度失败');
    }
  }, []);

  const handleToggleKeepAwake = useCallback(async (enabled: boolean) => {
    const client = clientRef.current;
    if (!client) return;
    setKeepAwakeEnabled(enabled);
    try {
      await client.rpc('keepAwake.set', { enabled });
    } catch {
      setKeepAwakeEnabled(!enabled);
    }
  }, []);

  const handleApprovalRespond = useCallback(async (requestId: string, decision: 'allow_once' | 'deny') => {
    const client = clientRef.current;
    if (!client) return;
    await client.rpc('permission.respond', { requestId, decision });
    setApprovals((prev) => prev.filter((a) => a.requestId !== requestId));
  }, []);

  const handleRevokeSelf = useCallback(async () => {
    if (!activeHost) return;
    const client = clientRef.current;
    try {
      if (client && client.getPhase() === 'online') {
        await client.rpc('device.revokeSelf', {});
      }
    } catch {
      // proceed with local deletion regardless
    }
    client?.stop();
    await storage.deleteHost(activeHost.hostId);
    setDrawerOpen(false);
    setSelectedConv(null);
    setHosts((prev) => {
      const next = prev.filter((h) => h.hostId !== activeHost.hostId);
      if (next.length === 0) setShowPairing(true);
      else setActiveHostId(next[0].hostId);
      return next;
    });
  }, [activeHost, storage]);

  if (!booted) {
    return (
      <div className="rc-screen rc-empty">
        <p className="rc-empty-desc">正在初始化安全环境…</p>
      </div>
    );
  }

  if (showPairing || !activeHost) {
    return (
      <PairingView
        storage={storage}
        initialRelayOrigin={initialPair?.relayOrigin}
        initialManualCode={initialPair?.manualCode}
        hasExistingHosts={hosts.length > 0}
        onPaired={(record) => {
          setInitialPair(null);
          setShowPairing(false);
          setHosts((prev) => [record, ...prev.filter((h) => h.hostId !== record.hostId)]);
          setActiveHostId(record.hostId);
        }}
        onCancel={() => {
          setInitialPair(null);
          setShowPairing(false);
        }}
      />
    );
  }

  const diffFileCount = turnDiffs.reduce((sum, t) => sum + (Array.isArray(t.files) ? t.files.length : 0), 0);

  return (
    <>
      {selectedConv ? (
        <ConversationView
          conversation={selectedConv}
          phase={phase}
          scopes={activeScopes}
          messages={messages}
          streamingText={streamingText}
          streamingThinking={streamingThinking}
          running={convRunning}
          canContinue={canContinue}
          loading={loadingConv}
          sending={sending}
          sendError={sendError}
          models={models}
          selectedModelRef={selectedModelRef}
          selectedThinking={selectedThinking}
          pendingApprovalCount={approvals.length}
          todoCount={todos.length}
          diffFileCount={diffFileCount}
          onBack={handleBackToList}
          onReconnect={() => clientRef.current?.reconnectNow()}
          onSend={handleSend}
          onInterrupt={handleInterrupt}
          onContinue={handleContinue}
          onSelectModel={handleSelectModel}
          onSelectThinking={handleSelectThinking}
          onOpenApprovals={() => setApprovalsOpen(true)}
          onOpenWorkDrawer={() => {
            setWorkDrawerOpen(true);
            void refreshWorkDetails(selectedConv.id);
          }}
        />
      ) : (
        <ConversationList
          host={activeHost}
          phase={phase}
          phaseDetail={phaseDetail}
          items={conversations}
          loading={loadingList}
          canWrite={canWrite}
          pendingApprovalCount={approvals.length}
          onRefresh={() => void refreshConversations()}
          onReconnect={() => clientRef.current?.reconnectNow()}
          onSelectConversation={(conv) => void handleSelectConversation(conv)}
          onOpenNewConversation={() => setNewConvOpen(true)}
          onOpenHostDrawer={() => setDrawerOpen(true)}
          onOpenApprovals={() => setApprovalsOpen(true)}
        />
      )}

      {drawerOpen && (
        <HostDrawer
          hosts={hosts}
          activeHost={activeHost}
          status={status}
          theme={theme}
          keepAwakeEnabled={keepAwakeEnabled}
          canControl={canControl}
          onChangeTheme={setTheme}
          onToggleKeepAwake={handleToggleKeepAwake}
          onSelectHost={(host) => {
            setSelectedConv(null);
            setActiveHostId(host.hostId);
          }}
          onAddHost={() => {
            setDrawerOpen(false);
            setShowPairing(true);
          }}
          onRevokeSelf={() => void handleRevokeSelf()}
          onClose={() => setDrawerOpen(false)}
        />
      )}

      {newConvOpen && (
        <NewConversationSheet
          workspaces={workspaces}
          onCreate={handleCreateConversation}
          onClose={() => setNewConvOpen(false)}
        />
      )}

      {workDrawerOpen && selectedConv && (
        <WorkDrawer
          todos={todos}
          turnDiffs={turnDiffs}
          loading={loadingWork}
          onRefresh={() => void refreshWorkDetails(selectedConv.id)}
          onClose={() => setWorkDrawerOpen(false)}
        />
      )}

      {approvalsOpen && approvals.length > 0 && (
        <ApprovalSheet
          items={approvals}
          onRespond={handleApprovalRespond}
          onClose={() => setApprovalsOpen(false)}
        />
      )}
    </>
  );
}

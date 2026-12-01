import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import * as Linking from 'expo-linking';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import {
  ApprovalSheet,
  HostSheet,
  NewConversationSheet,
  OptionPickerSheet,
  WorkSheet,
} from './components/BottomSheets';
import { ConversationListScreen } from './components/ConversationListScreen';
import { ConversationScreen } from './components/ConversationScreen';
import { PairingScreen } from './components/PairingScreen';
import { ThemeGallerySheet } from './components/ThemeGallerySheet';
import {
  extractQrPairingPayload,
  generateUuidV4,
  NativeRemoteHostClient,
} from './noise-client';
import { createNativeRemoteStorage } from './storage';
import { resolveThemePack, type ThemePackId } from './theme';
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
  WorkspaceSummary,
} from './types';

function resolveEventConvId(evt: RemoteConversationEvent): string {
  if (typeof evt.convId === 'string' && evt.convId) return evt.convId;
  if (typeof evt.stream === 'string' && evt.stream.startsWith('conv:')) {
    return evt.stream.slice(5);
  }
  return '';
}

const THINKING_LABEL_MAP: Record<string, string> = {
  auto: '自动（推荐）',
  off: '关闭思考',
  minimal: '极简思考',
  low: '轻度思考',
  medium: '标准思考',
  high: '深度思考',
  xhigh: '极限思考',
};

function RemoteAppRoot() {
  const storage = useMemo(() => createNativeRemoteStorage(), []);
  const [themePackId, setThemePackId] = useState<ThemePackId>('paper-pop');
  const theme = useMemo(() => resolveThemePack(themePackId), [themePackId]);

  const [booted, setBooted] = useState(false);
  const [hosts, setHosts] = useState<PairedHostRecord[]>([]);
  const [activeHostId, setActiveHostId] = useState('');
  const [showPairing, setShowPairing] = useState(false);
  const [initialPair, setInitialPair] = useState<{ relayOrigin: string; manualCode: string } | null>(null);

  const [phase, setPhase] = useState<ConnectionPhase>('idle');
  const [phaseDetail, setPhaseDetail] = useState('');
  const [status, setStatus] = useState<HostStatusSnapshot | null>(null);
  const [keepAwakeEnabled, setKeepAwakeEnabled] = useState(true);

  const [hostSheetOpen, setHostSheetOpen] = useState(false);
  const [themeGalleryOpen, setThemeGalleryOpen] = useState(false);
  const [newConvOpen, setNewConvOpen] = useState(false);
  const [workSheetOpen, setWorkSheetOpen] = useState(false);
  const [approvalsOpen, setApprovalsOpen] = useState(false);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [thinkingPickerOpen, setThinkingPickerOpen] = useState(false);

  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [selectedConv, setSelectedConv] = useState<ConversationSummary | null>(null);
  const [messages, setMessages] = useState<ConversationMessage[]>([]);
  const [streamingText, setStreamingText] = useState('');
  const [streamingThinking, setStreamingThinking] = useState('');
  const [streamingTools, setStreamingTools] = useState<Array<{ id: string; name: string }>>([]);
  const [convRunning, setConvRunning] = useState(false);
  const [canContinue, setCanContinue] = useState(false);
  const [loadingConv, setLoadingConv] = useState(false);
  const [convLoadError, setConvLoadError] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [models, setModels] = useState<RemoteModelOption[]>([]);
  const [selectedModelRef, setSelectedModelRef] = useState('');
  const [selectedThinking, setSelectedThinking] = useState('auto');
  const [approvals, setApprovals] = useState<RemoteApprovalItem[]>([]);
  const [todos, setTodos] = useState<RemoteTodoItem[]>([]);
  const [turnDiffs, setTurnDiffs] = useState<RemoteTurnDiff[]>([]);

  const clientRef = useRef<NativeRemoteHostClient | null>(null);
  const selectedConvRef = useRef<ConversationSummary | null>(null);
  const subCursorRef = useRef<{ convId: string; epochId: string; rev: number } | null>(null);
  const deltaSeqRef = useRef(0);
  selectedConvRef.current = selectedConv;

  const handleIncomingUrl = useCallback((url: string | null) => {
    if (!url) return;
    const payload = extractQrPairingPayload(url);
    if (payload) {
      setInitialPair(payload);
      setShowPairing(true);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void Promise.all([
      storage.listHosts(),
      storage.getThemePackId(),
      Linking.getInitialURL(),
    ]).then(([savedHosts, savedPack, initialUrl]) => {
      if (!active) return;
      setThemePackId(savedPack);
      setHosts(savedHosts);
      if (savedHosts.length > 0) {
        setActiveHostId(savedHosts[0].hostId);
      } else {
        setShowPairing(true);
      }
      handleIncomingUrl(initialUrl);
      setBooted(true);
    });

    const sub = Linking.addEventListener('url', ({ url }) => handleIncomingUrl(url));
    return () => {
      active = false;
      sub.remove();
    };
  }, [storage, handleIncomingUrl]);

  const handleThemePackChange = useCallback(
    (next: ThemePackId) => {
      setThemePackId(next);
      void storage.setThemePackId(next);
    },
    [storage]
  );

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
    const [todoRes, diffRes] = await Promise.all([
      client.rpc<{ items?: RemoteTodoItem[] }>('todos.get', { convId }).catch(() => ({ items: [] })),
      client.rpc<{ turnDiffs?: RemoteTurnDiff[] }>('changes.summary', { convId }).catch(() => ({ turnDiffs: [] })),
    ]);
    setTodos(Array.isArray(todoRes.items) ? todoRes.items : []);
    setTurnDiffs(Array.isArray(diffRes.turnDiffs) ? diffRes.turnDiffs : []);
  }, []);

  const loadSnapshotAndSubscribe = useCallback(
    async (conv: ConversationSummary, opts: { resumeOnly?: boolean; forceSnapshot?: boolean } = {}) => {
      const { resumeOnly = false, forceSnapshot = false } = opts;
      const client = clientRef.current;
      if (!client || client.getPhase() !== 'online') {
        setLoadingConv(false);
        return;
      }
      if (!resumeOnly) {
        setLoadingConv(true);
        setConvLoadError('');
      }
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
          const seqBeforeSnap = deltaSeqRef.current;
          const snap = await client.rpc<ConversationSnapshotPayload>('conversation.snapshot', {
            convId: conv.id,
            limit: 40,
          });
          const state = snap.state || snap;
          if (Array.isArray(state.messages)) {
            setMessages(state.messages);
          }
          const isRunning = Boolean(state.running);
          setConvRunning(isRunning);
          setCanContinue(Boolean(state.canContinue));
          setConvLoadError('');
          // Clear live streaming buffer once snapshot absorbs the step, unless newer delta tokens arrived in-flight.
          if (!isRunning || deltaSeqRef.current === seqBeforeSnap) {
            setStreamingText('');
            setStreamingThinking('');
            setStreamingTools([]);
          }
        }
        void refreshWorkDetails(conv.id);
      } catch (err) {
        if (!resumeOnly) {
          setConvLoadError(err instanceof Error ? err.message : '同步对话记录失败，请点击重试');
        }
      } finally {
        setLoadingConv(false);
      }
    },
    [refreshWorkDetails]
  );

  const refreshApprovalsAndModels = useCallback(async () => {
    const client = clientRef.current;
    if (!client || client.getPhase() !== 'online') return;
    const [permRes, modelRes] = await Promise.all([
      client.rpc<{ items?: RemoteApprovalItem[] }>('permission.list', {}).catch(() => ({ items: [] })),
      client.rpc<{ models?: RemoteModelOption[] }>('models.list', {}).catch(() => ({ models: [] })),
    ]);
    if (Array.isArray(permRes.items)) setApprovals(permRes.items);
    if (Array.isArray(modelRes.models)) setModels(modelRes.models);
  }, []);

  const handleConversationEvent = useCallback(
    (evt: RemoteConversationEvent) => {
      if (evt.type === 'permission.requested') {
        const item = evt.data as unknown as RemoteApprovalItem;
        if (item?.requestId) {
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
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
        deltaSeqRef.current += 1;
        const text = typeof evt.data?.text === 'string' ? evt.data.text : '';
        const thinking = typeof evt.data?.thinking === 'string' ? evt.data.thinking : '';
        const toolCalls = Array.isArray(evt.data?.toolCalls)
          ? (evt.data.toolCalls as Array<{ id?: string; name?: string }>).map((t) => ({
              id: String(t?.id || ''),
              name: String(t?.name || 'tool'),
            }))
          : [];
        setStreamingText(text);
        setStreamingThinking(thinking);
        setStreamingTools(toolCalls);
        setConvRunning(true);
      } else if (evt.type === 'tool.execution.started') {
        const name = String(evt.data?.toolName || evt.data?.name || 'tool');
        const id = String(evt.data?.callId || evt.data?.id || name);
        setStreamingTools((prev) => [...prev.filter((t) => t.id !== id), { id, name }]);
        setConvRunning(true);
      } else if (evt.type === 'tool.execution.completed') {
        const id = String(evt.data?.callId || evt.data?.id || '');
        if (id) setStreamingTools((prev) => prev.filter((t) => t.id !== id));
        void loadSnapshotAndSubscribe(active, { resumeOnly: true, forceSnapshot: true });
      } else if (
        evt.type === 'turn.done' ||
        evt.type === 'turn.aborted' ||
        evt.type === 'turn.error' ||
        evt.type === 'run.completed' ||
        evt.type === 'run.failed' ||
        evt.type === 'assistant.completed'
      ) {
        // Keep streaming buffer visible until snapshot arrives so there is zero blank flash
        void loadSnapshotAndSubscribe(active, { resumeOnly: true, forceSnapshot: true });
      } else if (evt.type === 'turn.started' || evt.type === 'run.started') {
        setConvRunning(true);
      } else if (evt.type === 'todo.changed' || evt.type === 'turn.diff') {
        void refreshWorkDetails(active.id);
      }
    },
    [loadSnapshotAndSubscribe, refreshWorkDetails]
  );

  useEffect(() => {
    if (!activeHost || showPairing) {
      clientRef.current?.stop();
      clientRef.current = null;
      return;
    }

    const client = new NativeRemoteHostClient({
      host: activeHost,
      storage,
      onPhaseChange: (nextPhase, detail) => {
        setPhase(nextPhase);
        setPhaseDetail(detail || '');
        if (nextPhase === 'online') {
          void refreshConversations();
          void refreshApprovalsAndModels();
          if (selectedConvRef.current) {
            void loadSnapshotAndSubscribe(selectedConvRef.current, { resumeOnly: true, forceSnapshot: true });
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

    const appSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active' && client.getPhase() !== 'online' && client.getPhase() !== 'replaced') {
        client.reconnectNow();
      }
    });

    return () => {
      appSub.remove();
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
      setLoadingConv(true);
      setConvLoadError('');
      setMessages([]);
      setStreamingText('');
      setStreamingThinking('');
      setStreamingTools([]);
      setSendError('');
      setTodos([]);
      setTurnDiffs([]);
      setWorkSheetOpen(false);
      await loadSnapshotAndSubscribe(conv, { resumeOnly: false, forceSnapshot: true });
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

  const handleBack = useCallback(() => {
    const cur = selectedConvRef.current;
    if (cur && clientRef.current?.getPhase() === 'online') {
      void clientRef.current.rpc('conversation.unsubscribe', { convId: cur.id }).catch(() => {});
    }
    subCursorRef.current = null;
    setSelectedConv(null);
    setWorkSheetOpen(false);
    setConvLoadError('');
    setMessages([]);
    setStreamingText('');
    setStreamingThinking('');
    setStreamingTools([]);
    setSendError('');
    void refreshConversations();
  }, [refreshConversations]);

  const handleSend = useCallback(async (text: string) => {
    const conv = selectedConvRef.current;
    const client = clientRef.current;
    if (!conv || !client) return;
    setSending(true);
    setSendError('');
    setStreamingText('');
    setStreamingThinking('');
    setStreamingTools([]);
    const clientRequestId = generateUuidV4();
    setMessages((prev) => [
      ...prev,
      { id: clientRequestId, role: 'user', content: [{ type: 'text', text }], timestamp: Date.now() },
    ]);
    try {
      await client.rpc('conversation.submit', { convId: conv.id, clientRequestId, text });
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
      await loadSnapshotAndSubscribe(conv, { resumeOnly: true, forceSnapshot: true });
    } catch (err) {
      setSendError(err instanceof Error ? err.message : '中断失败');
    }
  }, [loadSnapshotAndSubscribe]);

  const handleContinue = useCallback(async () => {
    const conv = selectedConvRef.current;
    const client = clientRef.current;
    if (!conv || !client) return;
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
      // proceed with local deletion
    }
    client?.stop();
    await storage.deleteHost(activeHost.hostId);
    setHostSheetOpen(false);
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
      <View style={[styles.bootScreen, { backgroundColor: theme.canvas }]}>
        <StatusBar style={theme.isDark ? 'light' : 'dark'} />
        <ActivityIndicator size="small" color={theme.text3} />
        <Text style={[styles.bootText, { color: theme.text3 }]}>正在初始化安全密钥库…</Text>
      </View>
    );
  }

  const diffFileCount = turnDiffs.reduce((sum, t) => sum + (Array.isArray(t.files) ? t.files.length : 0), 0);
  const activeModel = models.find((m) => m.ref === selectedModelRef);
  const thinkingLevels = activeModel?.thinkingLevels?.length
    ? activeModel.thinkingLevels
    : ['auto', 'off', 'low', 'medium', 'high'];

  return (
    <View style={[styles.root, { backgroundColor: theme.canvas }]}>
      <StatusBar style={theme.isDark ? 'light' : 'dark'} />

      {showPairing || !activeHost ? (
        <PairingScreen
          theme={theme}
          storage={storage}
          initialRelayOrigin={initialPair?.relayOrigin}
          initialManualCode={initialPair?.manualCode}
          hasExistingHosts={hosts.length > 0}
          onOpenThemeGallery={() => setThemeGalleryOpen(true)}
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
      ) : selectedConv ? (
        <ConversationScreen
          key={`conv-${selectedConv.id}`}
          theme={theme}
          conversation={selectedConv}
          phase={phase}
          scopes={activeScopes}
          messages={messages}
          streamingText={streamingText}
          streamingThinking={streamingThinking}
          streamingTools={streamingTools}
          running={convRunning}
          canContinue={canContinue}
          loading={loadingConv}
          loadError={convLoadError}
          sending={sending}
          sendError={sendError}
          models={models}
          selectedModelRef={selectedModelRef}
          selectedThinking={selectedThinking}
          pendingApprovalCount={approvals.length}
          todoCount={todos.length}
          diffFileCount={diffFileCount}
          onBack={handleBack}
          onReconnect={() => clientRef.current?.reconnectNow()}
          onRetryLoad={() => void loadSnapshotAndSubscribe(selectedConv, { resumeOnly: false, forceSnapshot: true })}
          onSend={handleSend}
          onInterrupt={handleInterrupt}
          onContinue={handleContinue}
          onOpenModelPicker={() => setModelPickerOpen(true)}
          onOpenThinkingPicker={() => setThinkingPickerOpen(true)}
          onOpenApprovals={() => setApprovalsOpen(true)}
          onOpenWorkSheet={() => {
            setWorkSheetOpen(true);
            void refreshWorkDetails(selectedConv.id);
          }}
        />
      ) : (
        <ConversationListScreen
          key="conv-list"
          theme={theme}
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
          onOpenHostSheet={() => setHostSheetOpen(true)}
          onOpenThemeGallery={() => setThemeGalleryOpen(true)}
          onOpenApprovals={() => setApprovalsOpen(true)}
        />
      )}

      {activeHost && (
        <HostSheet
          visible={hostSheetOpen}
          theme={theme}
          hosts={hosts}
          activeHost={activeHost}
          status={status}
          keepAwakeEnabled={keepAwakeEnabled}
          canControl={canControl}
          onOpenThemeGallery={() => setThemeGalleryOpen(true)}
          onToggleKeepAwake={handleToggleKeepAwake}
          onSelectHost={(h) => {
            setSelectedConv(null);
            setActiveHostId(h.hostId);
          }}
          onAddHost={() => {
            setHostSheetOpen(false);
            setShowPairing(true);
          }}
          onRevokeSelf={() => void handleRevokeSelf()}
          onClose={() => setHostSheetOpen(false)}
        />
      )}

      <NewConversationSheet
        visible={newConvOpen}
        theme={theme}
        workspaces={workspaces}
        onCreate={handleCreateConversation}
        onClose={() => setNewConvOpen(false)}
      />

      <WorkSheet
        visible={workSheetOpen && Boolean(selectedConv)}
        theme={theme}
        todos={todos}
        turnDiffs={turnDiffs}
        onRefresh={() => selectedConv && void refreshWorkDetails(selectedConv.id)}
        onClose={() => setWorkSheetOpen(false)}
      />

      <ApprovalSheet
        visible={approvalsOpen}
        theme={theme}
        items={approvals}
        onRespond={handleApprovalRespond}
        onClose={() => setApprovalsOpen(false)}
      />

      <OptionPickerSheet
        visible={modelPickerOpen}
        title="切换模型"
        theme={theme}
        selectedValue={selectedModelRef}
        options={models.map((m) => ({ value: m.ref, label: m.name, sub: m.provider }))}
        onSelect={(val) => void handleSelectModel(val)}
        onClose={() => setModelPickerOpen(false)}
      />

      <OptionPickerSheet
        visible={thinkingPickerOpen}
        title="思考强度"
        theme={theme}
        selectedValue={selectedThinking}
        options={thinkingLevels.map((lvl) => ({ value: lvl, label: THINKING_LABEL_MAP[lvl] || lvl }))}
        onSelect={(val) => void handleSelectThinking(val)}
        onClose={() => setThinkingPickerOpen(false)}
      />

      <ThemeGallerySheet
        visible={themeGalleryOpen}
        theme={theme}
        activePackId={themePackId}
        onSelectPack={handleThemePackChange}
        onClose={() => setThemeGalleryOpen(false)}
      />
    </View>
  );
}

export function App() {
  return (
    <SafeAreaProvider>
      <RemoteAppRoot />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  bootScreen: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10 },
  bootText: { fontSize: 13.5 },
});

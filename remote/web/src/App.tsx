import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApprovalSheet } from './components/ApprovalSheet.tsx';
import { ConversationList } from './components/ConversationList.tsx';
import { ConversationView } from './components/ConversationView.tsx';
import { HostDrawer } from './components/HostDrawer.tsx';
import { PairingView } from './components/PairingView.tsx';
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
} from './types.ts';

function newClientRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `req_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function App() {
  const storage = useMemo(() => createBrowserRemoteStorage(), []);
  const [booted, setBooted] = useState(false);
  const [hosts, setHosts] = useState<PairedHostRecord[]>([]);
  const [activeHostId, setActiveHostId] = useState<string>('');
  const [showPairing, setShowPairing] = useState(false);
  const [initialPair, setInitialPair] = useState<ExtractedPairingFragment | null>(null);

  const [phase, setPhase] = useState<ConnectionPhase>('idle');
  const [phaseDetail, setPhaseDetail] = useState<string>('');
  const [status, setStatus] = useState<HostStatusSnapshot | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [selectedConv, setSelectedConv] = useState<ConversationSummary | null>(null);
  const [messages, setMessages] = useState<ConversationMessage[]>([]);
  const [streamingText, setStreamingText] = useState('');
  const [convRunning, setConvRunning] = useState(false);
  const [loadingConv, setLoadingConv] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [models, setModels] = useState<RemoteModelOption[]>([]);
  const [selectedModelRef, setSelectedModelRef] = useState('');
  const [approvals, setApprovals] = useState<RemoteApprovalItem[]>([]);
  const [approvalsOpen, setApprovalsOpen] = useState(false);

  const clientRef = useRef<RemoteHostClient | null>(null);
  const selectedConvRef = useRef<ConversationSummary | null>(null);
  const subCursorRef = useRef<{ convId: string; epochId: string; rev: number } | null>(null);

  selectedConvRef.current = selectedConv;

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

  const refreshConversations = useCallback(async () => {
    const client = clientRef.current;
    if (!client || client.getPhase() !== 'online') return;
    setLoadingList(true);
    try {
      const res = await client.rpc<{ items?: ConversationSummary[] }>('conversation.list', {
        limit: 80,
      });
      setConversations(Array.isArray(res.items) ? res.items : []);
    } catch {
      // keep previous list
    } finally {
      setLoadingList(false);
    }
  }, []);

  const loadSnapshotAndSubscribe = useCallback(async (conv: ConversationSummary, resumeOnly = false) => {
    const client = clientRef.current;
    if (!client || client.getPhase() !== 'online') return;
    if (!resumeOnly) setLoadingConv(true);
    try {
      const prev = subCursorRef.current?.convId === conv.id ? subCursorRef.current : null;
      const sub = await client.rpc<{ mode: string; epochId: string; latestRev: number }>(
        'conversation.subscribe',
        prev
          ? { convId: conv.id, epochId: prev.epochId, fromRev: prev.rev }
          : { convId: conv.id }
      );
      subCursorRef.current = { convId: conv.id, epochId: sub.epochId, rev: sub.latestRev };
      if (sub.mode === 'snapshot_required' || !resumeOnly) {
        const snap = await client.rpc<ConversationSnapshotPayload>('conversation.snapshot', {
          convId: conv.id,
          limit: 60,
        });
        setMessages(Array.isArray(snap.messages) ? snap.messages : []);
        setConvRunning(Boolean(snap.running));
        setStreamingText('');
      }
    } catch {
      // handled on next reconnect
    } finally {
      setLoadingConv(false);
    }
  }, []);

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
      if (!active || evt.convId !== active.id) return;
      if (subCursorRef.current && subCursorRef.current.convId === evt.convId) {
        subCursorRef.current.epochId = evt.epochId;
        subCursorRef.current.rev = Math.max(subCursorRef.current.rev, evt.rev);
      }

      if (evt.type === 'assistant.delta') {
        const text = typeof evt.data?.text === 'string' ? evt.data.text : '';
        setStreamingText(text);
        setConvRunning(true);
      } else if (evt.type === 'turn.done' || evt.type === 'turn.aborted' || evt.type === 'turn.error') {
        setConvRunning(false);
        setStreamingText('');
        void loadSnapshotAndSubscribe(active, true);
      } else if (evt.type === 'turn.started') {
        setConvRunning(true);
      }
    },
    [loadSnapshotAndSubscribe]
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
      await loadSnapshotAndSubscribe(conv, false);
    },
    [loadSnapshotAndSubscribe]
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
    void refreshConversations();
  }, [refreshConversations]);

  const handleSend = useCallback(async (text: string) => {
    const conv = selectedConvRef.current;
    const client = clientRef.current;
    if (!conv || !client) return;
    setSending(true);
    setSendError('');
    const clientRequestId = newClientRequestId();
    // Optimistic local user message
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
    return <div className="rc-screen rc-empty">正在初始化安全环境…</div>;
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

  return (
    <>
      {selectedConv ? (
        <ConversationView
          conversation={selectedConv}
          phase={phase}
          scopes={status?.scopes || activeHost.scopes}
          messages={messages}
          streamingText={streamingText}
          running={convRunning}
          loading={loadingConv}
          sending={sending}
          sendError={sendError}
          models={models}
          selectedModelRef={selectedModelRef}
          pendingApprovalCount={approvals.length}
          onBack={handleBackToList}
          onReconnect={() => clientRef.current?.reconnectNow()}
          onSend={handleSend}
          onInterrupt={handleInterrupt}
          onSelectModel={handleSelectModel}
          onOpenApprovals={() => setApprovalsOpen(true)}
        />
      ) : (
        <ConversationList
          host={activeHost}
          phase={phase}
          phaseDetail={phaseDetail}
          items={conversations}
          loading={loadingList}
          onRefresh={() => void refreshConversations()}
          onReconnect={() => clientRef.current?.reconnectNow()}
          onSelectConversation={(conv) => void handleSelectConversation(conv)}
          onOpenHostDrawer={() => setDrawerOpen(true)}
        />
      )}

      {drawerOpen && (
        <HostDrawer
          hosts={hosts}
          activeHost={activeHost}
          status={status}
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

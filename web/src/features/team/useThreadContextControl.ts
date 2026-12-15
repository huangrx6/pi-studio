import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RequestTrace } from '../../types/chat-types';
import type { ContextPolicy, ContextUsage } from '../conversation/composer/context-usage';
import { useSessionMetrics } from '../usage/use-session-metrics';
import { errorText } from '../../shared/lib/error-text';
import { useToast } from '../../shared/ui/Toast';

export function useThreadContextControl({
  enabled,
  conversationId,
  modelRef,
  running,
}: {
  enabled: boolean;
  conversationId?: string;
  modelRef?: string;
  running: boolean;
}) {
  const toast = useToast();
  const [policy, setPolicy] = useState<ContextPolicy | null>(null);
  const [compacting, setCompacting] = useState(false);
  const policyReqRef = useRef(0);

  const effectiveId = enabled && conversationId ? conversationId : undefined;
  const { summary, refresh } = useSessionMetrics(effectiveId, {
    active: Boolean(effectiveId),
    pollLive: true,
    turnActive: running,
  });

  const resolvedModelRef = useMemo(() => {
    const explicit = (modelRef || '').trim();
    if (explicit) return explicit;
    if (summary?.recentProvider && summary?.recentModel) {
      return `${summary.recentProvider}/${summary.recentModel}`;
    }
    return '';
  }, [modelRef, summary?.recentProvider, summary?.recentModel]);

  const loadPolicy = useCallback(() => {
    if (!enabled || !window.piApi?.contextPolicy) {
      setPolicy(null);
      return;
    }
    const seq = ++policyReqRef.current;
    void window.piApi.contextPolicy(resolvedModelRef ? { modelRef: resolvedModelRef } : {})
      .then((next) => {
        if (seq === policyReqRef.current) setPolicy(next ?? null);
      })
      .catch(() => {
        if (seq === policyReqRef.current) setPolicy(null);
      });
  }, [enabled, resolvedModelRef]);

  useEffect(() => {
    loadPolicy();
    if (!enabled) return;
    const onFocus = () => loadPolicy();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [enabled, loadPolicy]);

  const usage = useMemo<ContextUsage | null>(() => {
    if (!enabled || !summary) return null;
    const used = Math.max(0, Number(summary.latestContextTokens) || 0);
    if (used <= 0) return null;
    const contextWindow = Math.max(0, Number(policy?.contextWindow) || 0);
    return {
      usedTokens: used,
      contextWindow,
      percent: contextWindow > 0 ? Math.min(100, Math.round((used / contextWindow) * 100)) : 0,
      ...(summary.latestContextAt ? { at: summary.latestContextAt } : {}),
    };
  }, [enabled, summary, policy?.contextWindow]);

  const latestTrace = useMemo<Pick<RequestTrace, 'stats'> | undefined>(() => {
    if (!summary?.latestTraceStats) return undefined;
    return { stats: summary.latestTraceStats };
  }, [summary?.latestTraceStats]);

  const compact = useCallback(async () => {
    if (!effectiveId || compacting || !window.piApi?.conversationCompact) return;
    setCompacting(true);
    try {
      await window.piApi.conversationCompact({ id: effectiveId });
      toast.success(running ? '已加入压缩队列，将在当前步骤完成后生效' : '上下文已压缩');
      await refresh(true);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setCompacting(false);
    }
  }, [effectiveId, compacting, running, refresh, toast]);

  return {
    sessionId: effectiveId,
    usage,
    policy,
    latestTrace,
    compacting,
    canCompact: Boolean(effectiveId) && !compacting && Boolean(usage),
    compact,
  };
}

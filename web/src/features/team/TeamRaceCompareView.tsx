import { ArrowRight, FileCode2, RefreshCw, Swords, Trophy } from 'lucide-react';
import { Select } from '../../shared/ui/Select';
import { BoardDock } from './BoardDock';
import { BoardGraph, type GraphItem } from './BoardGraph';
import { raceBranch } from './board';
import { useCallback, useEffect, useState } from 'react';
import type {
  TeamDeliveryMode,
  TeamMergeConflictReport,
  TeamRaceComparison,
  TeamRaceVariantDetail,
  TeamRoute,
  TeamThread,
} from '../../types/team';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { LoadingState } from '../../shared/ui/LoadingState';
import { useToast } from '../../shared/ui/Toast';
import { errorText } from '../../shared/lib/error-text';
import { TeamBotAvatar } from './TeamBotAvatar';
import { ENGINE_META, TeamEngineIcon } from './TeamEngineBadge';
import { TeamMergeConflictModal } from './TeamMergeConflictModal';
import {
  DISPLAY_STATE_LABEL,
  formatCostUsd,
  formatDurationMs,
} from './team-display';

export function TeamRaceCompareView({
  thread,
  onNavigate,
  onRefreshThread,
}: {
  thread: TeamThread;
  onNavigate: (route: TeamRoute) => void;
  onRefreshThread: () => Promise<void> | void;
}) {
  const toast = useToast();
  const confirmation = useActionConfirmation();
  const [comparison, setComparison] = useState<TeamRaceComparison | null>(null);
  const [loading, setLoading] = useState(true);
  const [deliveryMode, setDeliveryMode] = useState<TeamDeliveryMode>('merge');
  const [target, setTarget] = useState('');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [selectingId, setSelectingId] = useState('');
  const [conflictModal, setConflictModal] = useState<{
    variant: TeamRaceVariantDetail;
    report: TeamMergeConflictReport;
  } | null>(null);

  const loadComparison = useCallback(async (silent = false) => {
    if (!window.piApi?.teamRaceInspect) return;
    if (!silent) setLoading(true);
    try {
      const next = await window.piApi.teamRaceInspect(thread.id);
      setComparison(next);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setLoading(false);
    }
  }, [thread.id, toast]);

  useEffect(() => {
    void loadComparison(false);
    let timer = 0;
    const off = window.piApi?.onTeamStateChanged?.(event => {
      if (event?.workspace && event.workspace !== thread.workspace) return;
      if (timer) return;
      timer = window.setTimeout(() => { timer = 0; void loadComparison(true); }, 400);
    });
    return () => { off?.(); window.clearTimeout(timer); };
  }, [loadComparison, thread.workspace]);

  async function handleSelectWinner(variant: TeamRaceVariantDetail) {
    if (selectingId) return;
    const mode = variant.metrics.changedFiles > 0 ? deliveryMode : 'none';
    const loserCount = Math.max(0, (comparison?.variants.length || 1) - 1);
    const ok = await confirmation.confirm({
      title: `选定「${variant.thread.title}」为胜出方案？`,
      description: mode === 'none' ? '将采纳该方案并清理其余 ' + loserCount + ' 个方案的工作树。' : `将按「${deliveryMode === 'merge' ? '合并到主分支' : deliveryMode === 'apply' ? '应用到工作区' : '推送并生成 PR'}」交付胜出改动，并自动清理其余 ${loserCount} 个淘汰方案的 Worktree。`,
      confirmLabel: mode === 'none' ? '确认采纳' : '确认胜出并交付',
      kind: 'save',
    });
    if (!ok) return;

    setSelectingId(variant.thread.id);
    try {
      if (mode === 'merge' && variant.thread.worktreeId) {
        const conflictCheck = await window.piApi.teamThreadMergeConflicts(variant.thread.id);
        if (conflictCheck?.conflicts?.length) {
          setConflictModal({ variant, report: conflictCheck });
          setSelectingId('');
          return;
        }
      }
      const { delivery } = await window.piApi.teamRaceSelectWinner(thread.id, variant.thread.id, { deliverMode: mode });
      if (delivery?.stashPopConflict) toast.warning('已采纳，但本地改动未能自动恢复，请检查 Git stash。');
      else toast.success(`已采纳「${variant.thread.title}」并清理 ${loserCount} 个淘汰分支`);
      await Promise.all([loadComparison(true), onRefreshThread()]);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setSelectingId('');
    }
  }

  async function handleApplyResolvedConflicts(resolvedFiles: Record<string, string>) {
    if (!conflictModal) return;
    setSelectingId(conflictModal.variant.thread.id);
    try {
      const delivery = await window.piApi.teamThreadDeliver(conflictModal.variant.thread.id, { mode: 'merge', resolvedFiles });
      await window.piApi.teamRaceSelectWinner(thread.id, conflictModal.variant.thread.id, { deliverMode: 'none' });
      setConflictModal(null);
      if (delivery?.stashPopConflict) toast.warning('已采纳，但本地改动未能自动恢复，请检查 Git stash。');
      else toast.success('已解决冲突并采纳胜出方案');
      await Promise.all([loadComparison(true), onRefreshThread()]);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setSelectingId('');
    }
  }

  if (loading && !comparison) {
    return <LoadingState>正在聚合竞速候选方案…</LoadingState>;
  }

  const variants = comparison?.variants || [];
  const targets = variants.filter(v => v.thread.displayState === 'running' || v.thread.displayState === 'ready')
    .map(({ thread }) => ({ value: thread.id, label: thread.title }));
  const winnerId = comparison?.winnerThreadId || thread.winnerThreadId;

  const title = thread.description || thread.title;
  const items: GraphItem[] = [{
    id: 'race', parents: [], title, kind: 'goal', width: 320,
    body: <>
      <div className="board-kicker"><Swords />{winnerId ? '已选定方案' : variants.length + ' 个候选方案'}</div>
      <strong className="board-copy" data-scroll>{title}</strong>
      {!winnerId && variants.some(v => v.metrics.changedFiles > 0) && <Select
        label="胜出交付方式" value={deliveryMode} onChange={value => setDeliveryMode(value as TeamDeliveryMode)}
        options={[{ value: 'merge', label: '合并到分支' }, { value: 'apply', label: '应用到工作区' }, { value: 'pr', label: '推送 PR' }]} />}
    </>,
  }];
  variants.forEach(({ thread: child, metrics, bot }, i) => {
    const winner = winnerId === child.id;
    const name = child.title;
    const summary = metrics.summary;
    const engineName = ENGINE_META[child.engineId || 'pi-studio']?.shortName || child.engineId;
    const open = (tab: 'chat' | 'diff') => onNavigate({ view: 'thread', cwd: child.workspace, threadId: child.id, tab });
    const state = child.displayState === 'ready' && !metrics.changedFiles ? '已回复' : DISPLAY_STATE_LABEL[child.displayState];
    items.push({
      id: 'variant-' + i, parents: ['race'], title: name, width: 304, kind: 'variant',
      variant: raceBranch(child.id, winnerId),
      body: <>
        <div className="board-kicker">
          {bot?.avatarId ? <TeamBotAvatar id={bot.avatarId} className="t2-avatar-sm" />
            : <TeamEngineIcon engineId={child.engineId || 'pi-studio'} size={16} />}
          {bot?.name || engineName} · {winner ? <><Trophy />已采用</> : winnerId ? '备选方案' : state}
        </div>
        <button className="board-headline" onClick={() => open('chat')}>{name}</button>
        {summary && <p className="board-copy" data-scroll>{summary}</p>}
        <small>{formatDurationMs(metrics.durationMs)} · {formatCostUsd(metrics.costUsd)}</small>
        {metrics.changedFiles > 0 && <div className="board-files">
          <button title={child.branchName} onClick={() => open('diff')}><FileCode2 />
            {metrics.changedFiles} 文件 · +{metrics.totalAdded} −{metrics.totalRemoved}
            {metrics.verifyStatus === 'passed' ? ' · 已验证' : metrics.verifyStatus === 'failed' ? ' · 验证失败' : ''}
          </button>
        </div>}
        <div className="board-tools">
          {!winnerId && <button className="board-action" disabled={sending || !!selectingId || child.displayState !== 'ready'}
            onClick={() => void handleSelectWinner(variants[i])}>{selectingId === child.id ? '正在采纳…' : '采纳此方案'}</button>}
          <button onClick={() => open('chat')}>查看原文 <ArrowRight /></button>
        </div>
      </>,
    });
  });

  return (
    <div className="t2-race-view">
      <BoardGraph items={items} label="方案竞速" comparison live={variants.some(v => v.thread.displayState === 'running')}
        navigation={<button aria-label="刷新方案" onClick={() => void loadComparison(false)}><RefreshCw /></button>} />
      {!winnerId && targets.length > 0 && <BoardDock scope={`race:${thread.id}`} cwd={thread.workspace} draft={draft} onDraft={setDraft} busy={sending || !!selectingId}
        ready={targets.some(t => t.value === target)} onSend={async payload => {
          setSending(true);
          try {
            await window.piApi.teamThreadSend(target, {
              content: payload.text,
              ...(payload.referencedFiles.length > 0 ? { referencedFiles: payload.referencedFiles } : {}),
              ...(payload.images.length > 0 ? { images: payload.images } : {}),
            });
            await loadComparison(true);
            return true;
          } catch (cause) {
            toast.error(errorText(cause));
            return false;
          } finally {
            setSending(false);
          }
        }}>
        <Select className="board-variant-picker" label="选择追问方案" placeholder="选择方案" value={target}
          onChange={setTarget} disabled={sending || !!selectingId} options={targets} />
      </BoardDock>}
      {conflictModal && (
        <TeamMergeConflictModal
          taskSeqNo={conflictModal.variant.thread.seqNo}
          taskTitle={conflictModal.variant.thread.title}
          report={conflictModal.report}
          busy={Boolean(selectingId)}
          onClose={() => setConflictModal(null)}
          onApplyResolved={handleApplyResolvedConflicts}
        />
      )}

      {confirmation.dialog}
    </div>
  );
}

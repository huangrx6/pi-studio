import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Coins,
  FileCode2,
  GitBranch,
  RefreshCw,
  Swords,
  Trophy,
  XCircle,
} from 'lucide-react';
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
  const [selectingId, setSelectingId] = useState('');
  const [expandedPatches, setExpandedPatches] = useState<Record<string, boolean>>({});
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
    const off = window.piApi?.onTeamStateChanged?.(() => {
      void loadComparison(true);
    });
    return () => { off?.(); };
  }, [loadComparison]);

  async function handleSelectWinner(variant: TeamRaceVariantDetail) {
    if (selectingId) return;
    const loserCount = Math.max(0, (comparison?.variants.length || 1) - 1);
    const ok = await confirmation.confirm({
      title: `选定「${variant.thread.title}」为胜出方案？`,
      description: `将按「${deliveryMode === 'merge' ? '合并到主分支' : deliveryMode === 'apply' ? '应用到工作区' : '推送并生成 PR'}」交付胜出改动，并自动清理其余 ${loserCount} 个淘汰方案的 Worktree。`,
      confirmLabel: '确认胜出并交付',
      kind: 'save',
    });
    if (!ok) return;

    setSelectingId(variant.thread.id);
    try {
      if (deliveryMode === 'merge' && variant.thread.worktreeId) {
        const conflictCheck = await window.piApi.teamThreadMergeConflicts(variant.thread.id);
        if (conflictCheck?.conflicts?.length) {
          setConflictModal({ variant, report: conflictCheck });
          setSelectingId('');
          return;
        }
      }
      await window.piApi.teamRaceSelectWinner(thread.id, variant.thread.id, { deliverMode: deliveryMode });
      toast.success(`已采纳「${variant.thread.title}」并清理 ${loserCount} 个淘汰分支`);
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
      await window.piApi.teamThreadDeliver(conflictModal.variant.thread.id, { mode: 'merge', resolvedFiles });
      await window.piApi.teamRaceSelectWinner(thread.id, conflictModal.variant.thread.id, { deliverMode: 'none' });
      setConflictModal(null);
      toast.success('已解决冲突并采纳胜出方案');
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
  const winnerId = comparison?.winnerThreadId || thread.winnerThreadId;

  return (
    <div className="t2-race-view">
      <div className="t2-race-toolbar">
        <div className="t2-race-toolbar-left">
          <Swords size={15} />
          <span>共 {variants.length} 个候选方案并行竞速</span>
          {winnerId && (
            <span className="t2-badge is-success">
              <Trophy size={12} />
              <span>已选定胜出方案</span>
            </span>
          )}
        </div>
        <div className="t2-race-toolbar-right">
          {!winnerId && (
            <div className="t2-seg-row" role="group" aria-label="胜出交付方式">
              {([
                { id: 'merge', label: '合并到分支' },
                { id: 'apply', label: '应用到工作区' },
                { id: 'pr', label: '推送 PR' },
              ] as const).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={`t2-seg-pill${deliveryMode === m.id ? ' is-active' : ''}`}
                  onClick={() => setDeliveryMode(m.id)}
                >
                  {m.label}
                </button>
              ))}
            </div>
          )}
          <button
            type="button"
            className="t2-btn t2-btn-sm"
            onClick={() => void loadComparison(false)}
          >
            <RefreshCw size={12} />
            <span>刷新对比</span>
          </button>
        </div>
      </div>

      <div className={`t2-race-grid cols-${Math.min(Math.max(variants.length, 2), 4)}`}>
        {variants.map((variant) => {
          const isWinner = winnerId === variant.thread.id;
          const isLoser = Boolean(winnerId && !isWinner);
          const patchOpen = Boolean(expandedPatches[variant.thread.id]);
          const engineName = ENGINE_META[variant.thread.engineId || 'pi-studio']?.shortName || variant.thread.engineId;

          return (
            <article
              key={variant.thread.id}
              className={`t2-race-card${isWinner ? ' is-winner' : ''}${isLoser ? ' is-loser' : ''}`}
            >
              <header className="t2-race-card-head">
                <div className="t2-race-who">
                  {variant.bot?.avatarId ? (
                    <TeamBotAvatar id={variant.bot.avatarId} className="t2-avatar-sm" />
                  ) : (
                    <TeamEngineIcon engineId={variant.thread.engineId || 'pi-studio'} size={18} />
                  )}
                  <div>
                    <h3>{variant.thread.title}</h3>
                    <span className="t2-muted">{variant.bot?.name || engineName}</span>
                  </div>
                </div>
                <span className={`t2-badge is-${isWinner ? 'success' : variant.thread.displayState === 'running' ? 'accent' : variant.thread.displayState === 'needs_you' ? 'warning' : 'neutral'}`}>
                  {isWinner ? '胜出' : DISPLAY_STATE_LABEL[variant.thread.displayState]}
                </span>
              </header>

              <div className="t2-race-metrics">
                <div className="t2-race-metric">
                  <span>验证</span>
                  <strong>
                    {variant.metrics.verifyStatus === 'passed' ? (
                      <span className="t2-text-success"><CheckCircle2 size={12} /> 通过</span>
                    ) : variant.metrics.verifyStatus === 'failed' ? (
                      <span className="t2-text-danger"><XCircle size={12} /> 失败</span>
                    ) : (
                      <span className="t2-muted">未运行</span>
                    )}
                  </strong>
                </div>
                <div className="t2-race-metric">
                  <span>代码改动</span>
                  <strong>
                    <FileCode2 size={11} /> {variant.metrics.changedFiles} 文件
                    {' '}
                    <span className="t2-diff-add">+{variant.metrics.totalAdded}</span>
                    {' '}
                    <span className="t2-diff-del">-{variant.metrics.totalRemoved}</span>
                  </strong>
                </div>
                <div className="t2-race-metric">
                  <span>耗时 / 成本</span>
                  <strong>
                    <Clock size={11} /> {formatDurationMs(variant.metrics.durationMs)}
                    {' · '}
                    <Coins size={11} /> {formatCostUsd(variant.metrics.costUsd)}
                  </strong>
                </div>
              </div>

              {variant.thread.branchName && (
                <div className="t2-race-branch">
                  <GitBranch size={11} />
                  <code>{variant.thread.branchName}</code>
                </div>
              )}

              {variant.metrics.summary && (
                <p className="t2-race-summary">{variant.metrics.summary}</p>
              )}

              {variant.diff?.patch && (
                <div className="t2-race-patch-box">
                  <button
                    type="button"
                    className="t2-race-patch-toggle"
                    onClick={() => setExpandedPatches((prev) => ({
                      ...prev,
                      [variant.thread.id]: !prev[variant.thread.id],
                    }))}
                  >
                    {patchOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    <span>{patchOpen ? '收起 Patch 预览' : '展开 Patch 预览'}</span>
                  </button>
                  {patchOpen && (
                    <pre className="t2-race-patch-pre">{variant.diff.patch.slice(0, 8000)}</pre>
                  )}
                </div>
              )}

              <footer className="t2-race-card-actions">
                <button
                  type="button"
                  className="t2-btn t2-btn-sm"
                  onClick={() => onNavigate({ view: 'thread', cwd: variant.thread.workspace, threadId: variant.thread.id })}
                >
                  <span>进入子线程</span>
                  <ArrowRight size={12} />
                </button>
                {!winnerId && (
                  <button
                    type="button"
                    className="t2-btn t2-btn-sm t2-btn-primary"
                    disabled={Boolean(selectingId) || variant.thread.displayState === 'running'}
                    onClick={() => void handleSelectWinner(variant)}
                  >
                    <Trophy size={12} />
                    <span>{selectingId === variant.thread.id ? '正在交付…' : '选为胜出方案'}</span>
                  </button>
                )}
              </footer>
            </article>
          );
        })}
      </div>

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

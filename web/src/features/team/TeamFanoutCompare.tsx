import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  GitBranch,
  Maximize2,
  Plus,
  RefreshCw,
  Swords,
  Trophy,
  XCircle,
} from 'lucide-react';
import { errorText } from '../../shared/lib/error-text';
import { LoadingState } from '../../shared/ui/LoadingState';
import { Select } from '../../shared/ui/Select';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import { useToast } from '../../shared/ui/Toast';
import { TeamBotAvatar } from './TeamBotAvatar';
import type {
  TeamBot,
  TeamDeliveryMode,
  TeamFanoutBatchInput,
  TeamFanoutComparison,
  TeamFanoutGroupSummary,
  TeamRoom,
  TeamTaskPriority,
} from '../../types/team';
import { PRIORITY_LABEL, STATUS_LABEL, formatCostUsd } from './team-display';
import { TeamEngineBadge } from './TeamEngineBadge';
import { TeamHeroSculpture } from './TeamStage';

export function CreateFanoutDialog({
  bots,
  rooms,
  onCreate,
  onClose,
}: {
  bots: TeamBot[];
  rooms: TeamRoom[];
  onCreate: (input: TeamFanoutBatchInput) => Promise<void>;
  onClose: () => void;
}) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [acceptanceCriteria, setAcceptanceCriteria] = useState('');
  const [priority, setPriority] = useState<TeamTaskPriority>('high');
  const [roomId, setRoomId] = useState(rooms[0]?.id || '');
  const [selectedBotIds, setSelectedBotIds] = useState<string[]>(() => bots.slice(0, 2).map((b) => b.id));
  const [autoDispatch, setAutoDispatch] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function toggleBot(id: string) {
    setSelectedBotIds((prev) => {
      if (prev.includes(id)) return prev.filter((item) => item !== id);
      if (prev.length >= 6) return prev;
      return [...prev, id];
    });
  }

  return (
    <SettingsDialog
      title="发起 Best-of-N 方案竞速"
      description="将同一需求并行派发给 2～6 名异构官方 CLI 成员（各自在独立 Git Worktree 中实现），完成后并排对比 Diff、验证与成本并一键选定胜出方案。"
      action={autoDispatch ? `发起并派发 ${selectedBotIds.length} 路方案` : `创建 ${selectedBotIds.length} 路竞速任务`}
      busy={busy}
      loading={false}
      error={error}
      unavailable={!title.trim() || selectedBotIds.length < 2}
      onClose={onClose}
      onSubmit={async (dismiss) => {
        setBusy(true);
        setError(null);
        try {
          await onCreate({
            title: title.trim(),
            description: description.trim(),
            acceptanceCriteria: acceptanceCriteria.trim(),
            priority,
            roomId: roomId || undefined,
            autoDispatch,
            variants: selectedBotIds.map((botId, idx) => {
              const bot = bots.find((b) => b.id === botId);
              return {
                botId,
                label: bot ? `${bot.name} 方案` : `方案 ${String.fromCharCode(65 + idx)}`,
              };
            }),
          });
          await dismiss(onClose);
        } catch (cause) {
          setBusy(false);
          setError(errorText(cause));
        }
      }}
    >
      <div className="team-bot-form">
        <label className="settings-field">
          <span>竞速需求标题 *</span>
          <input
            autoFocus
            value={title}
            maxLength={180}
            placeholder="例如：为 Markdown 表格增加虚拟滚动与列宽拖拽"
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>

        <div className="settings-field">
          <span>选择参赛 AI 成员（至少 2 名，最多 6 名，已选 {selectedBotIds.length} 名）</span>
          <div className="team-dep-list">
            {bots.map((bot) => {
              const checked = selectedBotIds.includes(bot.id);
              return (
                <label key={bot.id} className="team-dep-item">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleBot(bot.id)}
                  />
                  <TeamBotAvatar id={bot.avatarId} />
                  <span>{bot.name}</span>
                  <TeamEngineBadge
                    engineId={bot.engineId}
                    engineModel={bot.engineId && bot.engineId !== 'pi-studio' ? bot.engineModel : bot.model}
                  />
                </label>
              );
            })}
          </div>
          {bots.length < 2 && (
            <small>至少需要 2 名 AI 成员才能发起多方案竞速，请先在「AI 成员」页创建成员。</small>
          )}
        </div>

        <div className="team-form-grid">
          <div className="settings-field">
            <span>优先级</span>
            <Select
              label="优先级"
              value={priority}
              options={(['urgent', 'high', 'medium', 'low'] as TeamTaskPriority[]).map((p) => ({
                value: p,
                label: PRIORITY_LABEL[p],
              }))}
              onChange={(v) => setPriority(v as TeamTaskPriority)}
            />
          </div>
          <div className="settings-field">
            <span>关联频道（可选）</span>
            <Select
              label="关联频道"
              value={roomId}
              options={[
                { value: '', label: '不关联频道' },
                ...rooms.map((r) => ({ value: r.id, label: r.name })),
              ]}
              onChange={setRoomId}
            />
          </div>
        </div>

        <label className="settings-field">
          <span>需求说明</span>
          <textarea
            rows={4}
            value={description}
            placeholder="写清楚上下文、接口边界和期望效果，所有参赛成员将获得完全一致的输入…"
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>

        <label className="settings-field">
          <span>验收标准</span>
          <textarea
            rows={2}
            value={acceptanceCriteria}
            placeholder="例如：单测全通过、性能无回退、代码简洁无冗余…"
            onChange={(e) => setAcceptanceCriteria(e.target.value)}
          />
        </label>

        <label className="team-checkbox-row">
          <input
            type="checkbox"
            checked={autoDispatch}
            onChange={(e) => setAutoDispatch(e.target.checked)}
          />
          <span>创建后立即在各自隔离 Worktree 中并行开跑</span>
        </label>
      </div>
    </SettingsDialog>
  );
}

export function TeamFanoutCompare({
  cwd,
  defaultDelivery,
  bots,
  onOpenCreate,
  onOpenWorkbench,
  onChanged,
}: {
  cwd: string;
  defaultDelivery: TeamDeliveryMode;
  bots: TeamBot[];
  onOpenCreate: () => void;
  onOpenWorkbench: (taskId: string) => void;
  onChanged: () => Promise<void>;
}) {
  const toast = useToast();
  const [groups, setGroups] = useState<TeamFanoutGroupSummary[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState('');
  const [comparison, setComparison] = useState<TeamFanoutComparison | null>(null);
  const [loadingGroups, setLoadingGroups] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [deliverMode, setDeliverMode] = useState<TeamDeliveryMode | 'none'>(defaultDelivery || 'merge');
  const [expandedPatchId, setExpandedPatchId] = useState('');
  const [pickingId, setPickingId] = useState('');

  const loadGroups = useCallback(async (silent = false) => {
    if (!silent) setLoadingGroups(true);
    try {
      const list = await window.piApi.teamListFanoutGroups(cwd);
      setGroups(list);
      setSelectedGroupId((prev) => (prev && list.some((g) => g.fanoutGroupId === prev) ? prev : (list[0]?.fanoutGroupId || '')));
    } catch (cause) {
      toast.error(cause);
    } finally {
      if (!silent) setLoadingGroups(false);
    }
  }, [cwd, toast]);

  const loadComparison = useCallback(async (groupId: string) => {
    if (!groupId) {
      setComparison(null);
      return;
    }
    setLoadingDetail(true);
    try {
      const detail = await window.piApi.teamInspectFanout(groupId);
      setComparison(detail);
    } catch (cause) {
      toast.error(cause);
    } finally {
      setLoadingDetail(false);
    }
  }, [toast]);

  useEffect(() => {
    void loadGroups(false);
  }, [loadGroups]);

  useEffect(() => {
    void loadComparison(selectedGroupId);
  }, [selectedGroupId, loadComparison]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsub = window.piApi?.onTeamStateChanged?.((event) => {
      // Avoid running git diff across all N worktrees on every mid-token streaming tick.
      if (event?.streaming) return;
      if (event?.kind === 'room' || event?.kind === 'settings' || event?.kind === 'template') return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void loadGroups(true);
        if (selectedGroupId) void loadComparison(selectedGroupId);
      }, 250);
    });
    return () => {
      if (timer) clearTimeout(timer);
      unsub?.();
    };
  }, [loadGroups, loadComparison, selectedGroupId]);

  const groupOptions = useMemo(
    () => groups.map((g) => ({
      value: g.fanoutGroupId,
      label: `${g.title}（${g.totalVariants} 路${g.winnerTaskId ? ' · 已决胜' : ''}）`,
    })),
    [groups],
  );

  async function handleSelectWinner(taskId: string) {
    if (!comparison) return;
    setPickingId(taskId);
    try {
      const result = await window.piApi.teamSelectFanoutWinner(comparison.fanoutGroupId, taskId, {
        deliverMode,
        discardLosers: true,
      });
      toast.success(
        deliverMode === 'none'
          ? `已选定胜出方案，并清理其余 ${result.discardedIds.length} 路 Worktree`
          : `已选定胜出方案并执行交付（${deliverMode.toUpperCase()}），清理 ${result.discardedIds.length} 路落选分支`,
      );
      await Promise.all([loadGroups(true), loadComparison(comparison.fanoutGroupId), onChanged()]);
    } catch (cause) {
      toast.error(cause);
    } finally {
      setPickingId('');
    }
  }

  if (loadingGroups && !groups.length) {
    return <LoadingState variant="section">正在读取 Best-of-N 方案竞速记录…</LoadingState>;
  }

  if (!groups.length) {
    return (
      <div className="tm-empty-stage">
        <TeamHeroSculpture art="board" />
        <h3>还没有发起过 Best-of-N 方案竞速</h3>
        <p>
          把同一个复杂需求同时交给不同官方 CLI 成员（如 Claude Code、Codex、OpenCode 等）在隔离 Worktree 中并行实现，
          跑完后并排对比 Diff、单测结果与 Token 成本，一键选出最优解交付。
        </p>
        <div className="tm-empty-actions">
          <button
            type="button"
            className="primary-button"
            disabled={bots.length < 2}
            onClick={onOpenCreate}
          >
            <Swords size={14} aria-hidden="true" />
            发起第一场方案竞速
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="team-fanout-wrap">
      <div className="tm-fanout-bar">
        <div className="team-board-project-row">
          <Select
            label="选择竞速批次"
            value={selectedGroupId}
            options={groupOptions}
            onChange={setSelectedGroupId}
          />
          <Select
            label="选定胜出后的交付方式"
            value={deliverMode}
            options={[
              { value: 'merge', label: '胜出后自动 Merge 到主分支' },
              { value: 'apply', label: '胜出后 Apply 补丁到工作区' },
              { value: 'pr', label: '胜出后生成 PR 草稿' },
              { value: 'none', label: '仅标记胜出并清理落选分支' },
            ]}
            onChange={(v) => setDeliverMode(v as TeamDeliveryMode | 'none')}
          />
        </div>
        <div className="team-header-actions">
          <button
            type="button"
            className="secondary-button"
            onClick={() => {
              void loadGroups(false);
              if (selectedGroupId) void loadComparison(selectedGroupId);
            }}
          >
            <RefreshCw size={14} aria-hidden="true" />
            刷新对比
          </button>
          <button
            type="button"
            className="primary-button"
            disabled={bots.length < 2}
            onClick={onOpenCreate}
          >
            <Plus size={14} aria-hidden="true" />
            发起新竞速
          </button>
        </div>
      </div>

      {loadingDetail && !comparison ? (
        <LoadingState variant="section">正在读取各方案 Worktree Diff 与指标…</LoadingState>
      ) : comparison ? (
        <div className="tm-fanout-grid">
          {comparison.variants.map((variant) => {
            const isWinner = comparison.winnerTaskId === variant.task.id;
            const patchOpen = expandedPatchId === variant.task.id;
            const canPick = !comparison.winnerTaskId && variant.task.status !== 'cancelled';
            return (
              <article key={variant.task.id} className={'tm-fanout-card' + (isWinner ? ' is-winner' : '')}>
                <div className="team-inbox-card-head">
                  <span className="team-task-seq">#{variant.task.seqNo}</span>
                  <strong>{variant.task.fanoutLabel || variant.bot?.name || '候选方案'}</strong>
                  <span className={`team-status-pill is-${variant.task.status}`}>
                    {STATUS_LABEL[variant.task.status]}
                  </span>
                  {isWinner && (
                    <span className="team-verify-badge is-passed">
                      <Trophy size={11} aria-hidden="true" /> 胜出方案
                    </span>
                  )}
                </div>

                <div className="team-inbox-card-head">
                  {variant.bot && (
                    <span className="team-assignee-chip">
                      <TeamBotAvatar id={variant.bot.avatarId} />
                      <span>{variant.bot.name}</span>
                    </span>
                  )}
                  <TeamEngineBadge
                    engineId={variant.bot?.engineId}
                    engineModel={variant.bot?.engineModel}
                  />
                </div>

                <div className="tm-fanout-metrics">
                  {variant.metrics.verifyStatus === 'passed' && (
                    <span className="team-verify-badge is-passed">
                      <CheckCircle2 size={11} aria-hidden="true" /> 验证通过
                    </span>
                  )}
                  {variant.metrics.verifyStatus === 'failed' && (
                    <span className="team-verify-badge is-failed">
                      <XCircle size={11} aria-hidden="true" /> 验证失败
                    </span>
                  )}
                  <span>{variant.metrics.changedFiles} 文件</span>
                  <span className="team-diff-stat">
                    +{variant.metrics.totalAdded} -{variant.metrics.totalRemoved}
                  </span>
                  <span>{variant.metrics.tokens.toLocaleString()} tok</span>
                  <span>{formatCostUsd(variant.metrics.costUsd)}</span>
                </div>

                {variant.task.branchName && (
                  <div className="team-inbox-card-head">
                    <span className="team-branch-pill">
                      <GitBranch size={11} aria-hidden="true" />
                      {variant.task.branchName}
                    </span>
                  </div>
                )}

                {variant.metrics.summary && (
                  <p className="team-inbox-card-body">{variant.metrics.summary}</p>
                )}

                {patchOpen && variant.diff.patch && (
                  <pre className="tm-fanout-patch">{variant.diff.patch.slice(0, 12000)}</pre>
                )}

                <div className="team-inbox-card-actions">
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => onOpenWorkbench(variant.task.id)}
                  >
                    <Maximize2 size={13} aria-hidden="true" />
                    进入审阅台
                  </button>
                  {variant.diff.patch && (
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => setExpandedPatchId(patchOpen ? '' : variant.task.id)}
                    >
                      {patchOpen ? '收起 Patch' : '预览 Patch'}
                    </button>
                  )}
                  {canPick && (
                    <button
                      type="button"
                      className="primary-button"
                      disabled={pickingId === variant.task.id}
                      onClick={() => void handleSelectWinner(variant.task.id)}
                    >
                      <Trophy size={13} aria-hidden="true" />
                      {pickingId === variant.task.id ? '交付中…' : '选为胜出方案'}
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

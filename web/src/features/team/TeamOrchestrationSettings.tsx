import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  GitBranch,
  GitMerge,
  MessagesSquare,
  Network,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { errorText } from '../../shared/lib/error-text';
import { PreferenceGroup, PreferenceRow } from '../../shared/settings/PreferenceGroup';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import { LoadingState } from '../../shared/ui/LoadingState';
import { Select } from '../../shared/ui/Select';
import { useToast } from '../../shared/ui/Toast';
import type {
  TeamBot,
  TeamEngineInfo,
  TeamIsolationMode,
  TeamRoomViewMode,
  TeamSettings,
  TeamWallIsolationMode,
} from '../../types/team';
import { ENGINE_META, TeamEngineIcon } from './TeamEngineBadge';
import './styles/team-settings.css';

const TEAM_CONCURRENCY_OPTIONS = [1, 2, 3, 4, 5, 6, 8].map((n) => ({
  value: String(n),
  label: `${n} 个任务并行`,
}));

const GLOBAL_CAP_OPTIONS = [
  { value: '4', label: '最多 4 活跃' },
  { value: '6', label: '最多 6 活跃' },
  { value: '8', label: '最多 8 活跃（推荐）' },
  { value: '12', label: '最多 12 活跃' },
  { value: '16', label: '最多 16 活跃' },
  { value: '0', label: '不限制' },
];

const RELAY_DEPTH_OPTIONS = [
  { value: '0', label: '关闭自动接力' },
  { value: '1', label: '最多 1 轮' },
  { value: '2', label: '最多 2 轮（推荐）' },
  { value: '3', label: '最多 3 轮' },
  { value: '5', label: '最多 5 轮' },
];

const ISOLATION_OPTIONS: Array<{ value: TeamIsolationMode; label: string }> = [
  { value: 'worktree', label: '独立 Git Worktree（推荐）' },
  { value: 'workspace', label: '共享当前工作区' },
];

const ROOM_VIEW_MODE_OPTIONS: Array<{ value: TeamRoomViewMode; label: string }> = [
  { value: 'chat', label: '群聊模式（默认）' },
  { value: 'split', label: '群聊与终端并排' },
  { value: 'cli-wall', label: '多 Bot CLI 终端墙' },
];

const CLI_WALL_ISOLATION_OPTIONS: Array<{ value: TeamWallIsolationMode; label: string }> = [
  { value: 'worktree', label: '每成员独立 Worktree（推荐）' },
  { value: 'shared', label: '共享当前项目目录' },
];

const MAX_ACTIVE_TERMINALS_OPTIONS = [
  { value: '4', label: '最多 4 个活跃终端' },
  { value: '6', label: '最多 6 个活跃终端' },
  { value: '8', label: '最多 8 个活跃终端（推荐）' },
  { value: '12', label: '最多 12 个活跃终端' },
  { value: '16', label: '最多 16 个活跃终端' },
];

const HIBERNATE_IDLE_OPTIONS = [
  { value: '0', label: '关闭自动休眠' },
  { value: '10', label: '空闲 10 分钟后休眠' },
  { value: '15', label: '空闲 15 分钟后休眠（推荐）' },
  { value: '30', label: '空闲 30 分钟后休眠' },
  { value: '60', label: '空闲 60 分钟后休眠' },
];

export function TeamOrchestrationSettings({
  onOpenEngines,
}: {
  onOpenEngines?: () => void;
}) {
  const toast = useToast();
  const [settings, setSettings] = useState<TeamSettings | null>(null);
  const [engines, setEngines] = useState<TeamEngineInfo[]>([]);
  const [bots, setBots] = useState<TeamBot[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const loadAll = useCallback(async ({ forceRefresh = false, silent = false }: { forceRefresh?: boolean; silent?: boolean } = {}) => {
    if (forceRefresh) setRefreshing(true);
    else if (!silent) setLoading(true);
    try {
      const [overview, engineList] = await Promise.all([
        window.piApi.teamOverview(),
        window.piApi.teamEngines({ forceRefresh }),
      ]);
      setSettings(overview.settings);
      setBots(overview.bots || []);
      setEngines(engineList);
    } catch (cause) {
      if (!silent) toast.error(errorText(cause));
    } finally {
      if (!silent) setLoading(false);
      setRefreshing(false);
    }
  }, [toast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    const unsub = window.piApi?.onTeamStateChanged?.((event) => {
      if (event?.kind === 'bot' || event?.kind === 'settings') {
        void loadAll({ silent: true });
      }
    });
    return () => unsub?.();
  }, [loadAll]);

  const installedEngines = useMemo(
    () => engines.filter((e) => e.available && e.group !== 'custom'),
    [engines],
  );

  const reviewerOptions = useMemo(() => {
    const reviewers = bots.filter((b) => b.roleKind === 'reviewer');
    const others = bots.filter((b) => b.roleKind !== 'reviewer');
    return [
      { value: '', label: '自动匹配（优先审阅官角色）' },
      ...reviewers.map((b) => ({ value: b.id, label: `${b.name}（审阅官）` })),
      ...others.map((b) => ({ value: b.id, label: b.name })),
    ];
  }, [bots]);

  async function patchSettings(patch: Partial<TeamSettings>, notice?: string) {
    try {
      const next = await window.piApi.teamSaveSettings(patch);
      setSettings(next);
      if (notice) toast.success(notice);
    } catch (cause) {
      toast.error(errorText(cause));
    }
  }

  return (
    <div className="team-settings-page">
      <SettingsPageHeader
        title="团队编排"
        iconName="subagents"
        iconPosition="end"
        meta={
          <>
            统一配置 Team MCP 协作桥接、多智能体并发安全阀、群聊 Bot 接力深度与审阅交付策略。引擎启停与自检请前往
            {onOpenEngines ? (
              <>
                {' '}
                <button
                  type="button"
                  className="team-settings-inline-link"
                  onClick={onOpenEngines}
                >
                  外部 CLI 引擎
                </button>
                。
              </>
            ) : '「外部 CLI 引擎」。'}
          </>
        }
      />

      {loading || !settings ? (
        <LoadingState variant="section">正在读取团队编排配置…</LoadingState>
      ) : (
        <>
          <PreferenceGroup
            title="协作桥接与代理覆盖"
            description="Pi Studio 内置 Team MCP 环回协作桥接，任务派发时自动以一次性 Bearer 令牌注入支持 MCP 的官方 CLI。"
            actions={
              <button
                type="button"
                className="secondary-button team-settings-group-btn"
                disabled={refreshing}
                onClick={() => void loadAll({ forceRefresh: true })}
              >
                <RefreshCw size={13} className={refreshing ? 'spin' : undefined} aria-hidden="true" />
                <span>{refreshing ? '检测中…' : '重新检查覆盖'}</span>
              </button>
            }
          >
            <div className="team-orch-bridge-banner">
              <div className="team-orch-bridge-copy">
                <span className="team-orch-bridge-icon" aria-hidden="true">
                  <Sparkles size={17} />
                </span>
                <div>
                  <h3>
                    <span>Team MCP 协作桥接</span>
                    <span className="team-engine-tag is-ok">内置就绪</span>
                  </h3>
                  <p>
                    使 Claude、Codex、OpenCode、Gemini 等外部 CLI 能直接读写团队上下文、发起求助升级与提交审阅结论，任务结束后自动撤销临时令牌。
                  </p>
                </div>
              </div>
            </div>
            <div className="team-orch-coverage">
              <div className="team-orch-coverage-head">
                <span>已安装引擎覆盖范围（{installedEngines.length}）</span>
                {onOpenEngines && (
                  <button
                    type="button"
                    className="team-settings-inline-link"
                    onClick={onOpenEngines}
                  >
                    管理外部 CLI 引擎
                  </button>
                )}
              </div>
              <div className="team-orch-coverage-chips">
                {installedEngines.map((engine) => {
                  const isNative = engine.id === 'pi-studio';
                  const mcpOk = isNative || Boolean(engine.mcpInjection && engine.mcpInjection !== 'prompt_only');
                  return (
                    <span
                      key={engine.id}
                      className={`team-orch-cov-chip ${mcpOk ? 'is-ready' : 'is-limited'}`}
                    >
                      <TeamEngineIcon engineId={engine.id} size={13} />
                      <span>{ENGINE_META[engine.id]?.shortName || engine.name}</span>
                      <small>{isNative ? '原生内置' : mcpOk ? 'MCP 就绪' : '仅基础 CLI'}</small>
                    </span>
                  );
                })}
              </div>
            </div>
          </PreferenceGroup>

          <PreferenceGroup
            title="并发配额与群聊接力"
            description="团队任务配额与单聊子智能体互相隔离，外层安全阀防止多 CLI 同时跑满本机资源。"
          >
            <PreferenceRow
              title="团队并行任务上限"
              description="同一时间在独立 Worktree 中并行执行的团队看板任务数（不影响前台单聊）。"
              control={
                <div className="team-settings-select">
                  <Select
                    label="团队并行任务上限"
                    value={String(settings.maxConcurrentTasks)}
                    onChange={(val) => void patchSettings({ maxConcurrentTasks: Number(val) }, '已更新团队并行上限')}
                    options={TEAM_CONCURRENCY_OPTIONS}
                  />
                </div>
              }
            />
            <PreferenceRow
              title="全局并发安全阀"
              description="团队任务与单聊子智能体合计的最高并发保护上限，触达后新任务自动排队等待。"
              control={
                <div className="team-settings-select">
                  <Select
                    label="全局并发安全阀"
                    value={String(settings.globalConcurrencyCap)}
                    onChange={(val) => void patchSettings({ globalConcurrencyCap: Number(val) }, '已更新全局安全阀')}
                    options={GLOBAL_CAP_OPTIONS}
                  />
                </div>
              }
            />
            <PreferenceRow
              title="群聊 Bot 互 @ 接力最大轮数"
              description="当一位成员在项目群聊回复中 @ 另一位成员时，允许自动接力讨论的最大跳数（到达上限后强制收口）。"
              control={
                <div className="team-settings-select">
                  <Select
                    label="群聊 Bot 接力最大轮数"
                    value={String(settings.maxRoomRelayDepth ?? 2)}
                    onChange={(val) => void patchSettings({ maxRoomRelayDepth: Number(val) }, '已更新群聊接力深度')}
                    options={RELAY_DEPTH_OPTIONS}
                  />
                </div>
              }
            />
            <PreferenceRow
              title="DAG 计划批准后自动派发"
              description="在群聊中批准 /plan 拆解出的依赖图后，立即将无前置依赖的根节点任务投入执行队列。"
              control={
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.autoDispatchDag !== false}
                  aria-label="DAG 计划批准后自动派发"
                  className={`switch ${settings.autoDispatchDag !== false ? 'is-on' : ''}`}
                  onClick={() => void patchSettings({ autoDispatchDag: settings.autoDispatchDag === false })}
                >
                  <span />
                </button>
              }
            />
          </PreferenceGroup>

          <PreferenceGroup
            title="审阅、隔离与交付策略"
            description="控制新任务默认工作区隔离方式、自动 AI 审阅行为以及合并交付后的工作树回收。"
          >
            <PreferenceRow
              title="任务完成后自动触发 AI 审查"
              description="开发任务完成后，自动由独立审阅官以只读上下文审查代码 Diff 并写入行级批注。"
              control={
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(settings.autoReviewOnComplete)}
                  aria-label="任务完成后自动触发 AI 审查"
                  className={`switch ${settings.autoReviewOnComplete ? 'is-on' : ''}`}
                  onClick={() => void patchSettings({ autoReviewOnComplete: !settings.autoReviewOnComplete })}
                >
                  <span />
                </button>
              }
            />
            <PreferenceRow
              title="默认自动审阅官"
              description="当任务未单独指定审阅官时，自动或手动触发「AI 自动审查」默认调用的成员。"
              control={
                <div className="team-settings-select">
                  <Select
                    label="默认自动审阅官"
                    value={settings.defaultReviewerBotId || ''}
                    onChange={(val) => void patchSettings({ defaultReviewerBotId: val }, '已更新默认审阅官')}
                    options={reviewerOptions}
                  />
                </div>
              }
            />
            <PreferenceRow
              title="合并交付后自动清理工作树"
              description="代码成功合并到目标分支后，自动移除临时 Git Worktree 与特性分支保持仓库整洁。"
              control={
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.autoCleanupWorktreeOnDelivery !== false}
                  aria-label="合并交付后自动清理工作树"
                  className={`switch ${settings.autoCleanupWorktreeOnDelivery !== false ? 'is-on' : ''}`}
                  onClick={() => void patchSettings({ autoCleanupWorktreeOnDelivery: settings.autoCleanupWorktreeOnDelivery === false })}
                >
                  <span />
                </button>
              }
            />
            <PreferenceRow
              title="默认工作区隔离方式"
              description="新建成员或直接派发开发任务时默认采用的 Git 隔离模式。"
              control={
                <div className="team-settings-select">
                  <Select
                    label="默认工作区隔离方式"
                    value={settings.defaultIsolation || 'worktree'}
                    onChange={(val) => void patchSettings({ defaultIsolation: val as TeamIsolationMode }, '已更新默认隔离方式')}
                    options={ISOLATION_OPTIONS}
                  />
                </div>
              }
            />
          </PreferenceGroup>

          <PreferenceGroup
            title="多群聊与 CLI 终端墙"
            description="控制进入项目群聊时的默认视图、多 Bot 交互式 CLI 终端墙的目录隔离策略、全局 PTY 并发保护上限与空闲自动休眠。"
          >
            <PreferenceRow
              title="群聊默认打开视图"
              description="首次打开项目群聊时默认展示群聊对话流，还是直接进入多 Bot 并排 CLI 终端墙（每个群聊也可在顶栏随时独立切换）。"
              control={
                <div className="team-settings-select">
                  <Select
                    label="群聊默认打开视图"
                    value={settings.defaultRoomViewMode || 'chat'}
                    onChange={(val) => void patchSettings({ defaultRoomViewMode: val as TeamRoomViewMode }, '已更新群聊默认视图')}
                    options={ROOM_VIEW_MODE_OPTIONS}
                  />
                </div>
              }
            />
            <PreferenceRow
              title="CLI 终端墙目录隔离策略"
              description="独立 Worktree 避免多个交互式 CLI 同时改同一文件冲突；共享目录适合轻量查阅与本地联调。"
              control={
                <div className="team-settings-select">
                  <Select
                    label="CLI 终端墙目录隔离策略"
                    value={settings.cliWallIsolationMode || 'worktree'}
                    onChange={(val) => void patchSettings({ cliWallIsolationMode: val as TeamWallIsolationMode }, '已更新终端墙隔离策略')}
                    options={CLI_WALL_ISOLATION_OPTIONS}
                  />
                </div>
              }
            />
            <PreferenceRow
              title="全局活跃 Bot 终端上限"
              description="跨所有项目群聊同时保持运行态的最大交互式 CLI 进程数；超出后将自动休眠最久未操作的后台终端以节省内存。"
              control={
                <div className="team-settings-select">
                  <Select
                    label="全局活跃 Bot 终端上限"
                    value={String(settings.maxActiveBotTerminals ?? 8)}
                    onChange={(val) => void patchSettings({ maxActiveBotTerminals: Number(val) }, '已更新终端上限')}
                    options={MAX_ACTIVE_TERMINALS_OPTIONS}
                  />
                </div>
              }
            />
            <PreferenceRow
              title="空闲终端自动休眠"
              description="交互式 CLI 长时间无输入输出时自动保存末屏快照并回收子进程内存，再次点击一键 --resume 恢复会话。"
              control={
                <div className="team-settings-select">
                  <Select
                    label="空闲终端自动休眠"
                    value={String(settings.idleTerminalHibernateMinutes ?? 15)}
                    onChange={(val) => void patchSettings({ idleTerminalHibernateMinutes: Number(val) }, '已更新自动休眠时长')}
                    options={HIBERNATE_IDLE_OPTIONS}
                  />
                </div>
              }
            />
          </PreferenceGroup>

          <PreferenceGroup
            title="协作模式速览"
            description="团队工作台支持按任务复杂度在群聊讨论、DAG 拆解与隔离并行开发之间自由切换。"
          >
            <div className="team-orch-guide-grid">
              <div className="team-orch-guide-card">
                <span className="team-orch-guide-icon" aria-hidden="true"><MessagesSquare size={15} /></span>
                <div>
                  <h4>群聊 @ 接力协作</h4>
                  <p>在项目群聊同时 @ 多位成员对齐方案，支持流式思考过程展示、引擎会话复用与受控互相接力。</p>
                </div>
              </div>
              <div className="team-orch-guide-card">
                <span className="team-orch-guide-icon" aria-hidden="true"><Network size={15} /></span>
                <div>
                  <h4>/plan 只读拆解 DAG</h4>
                  <p>先以只读模式调研代码并生成依赖计划审批卡，不污染分支；批准后自动按拓扑解锁子任务。</p>
                </div>
              </div>
              <div className="team-orch-guide-card">
                <span className="team-orch-guide-icon" aria-hidden="true"><GitBranch size={15} /></span>
                <div>
                  <h4>隔离 Worktree 并行开发</h4>
                  <p>每个编码任务独占命名分支与 Worktree，多个外部 CLI 同时改代码互不干扰，可随时中止或清理。</p>
                </div>
              </div>
              <div className="team-orch-guide-card">
                <span className="team-orch-guide-icon" aria-hidden="true"><GitMerge size={15} /></span>
                <div>
                  <h4>独立审查与三栏冲突合并</h4>
                  <p>由另一引擎审阅官独立复核 Diff 并写入行级批注；合并遇冲突时直接打开三栏可视化合并弹框。</p>
                </div>
              </div>
            </div>
          </PreferenceGroup>
        </>
      )}
    </div>
  );
}

import { PageLoading } from '../../shared/ui/PageLoading';
import { FeatureEmptyState } from '../../shared/ui/StudioArtwork';
import { LiveIndicatorGlyph } from '../../shared/ui/LiveIndicatorGlyph';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  BookmarkPlus,
  Check,
  ChevronDown,
  Copy,
  Edit3,
  FolderGit2,
  Layers,
  LayoutTemplate,
  MessagesSquare,
  Plus,
  Server,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { Select } from '../../shared/ui/Select';
import { nextAvatar } from '../subagents/role-avatars';
import { SubagentProfileEditor } from '../subagents/SubagentProfileEditor';
import type { SubagentProfile } from '../../types/subagent-types';
import { useToast } from '../../shared/ui/Toast';
import type { SettingsTab } from '../../shell/layout/app-shell-config';
import type { PiWorkspace } from '../../shell/layout/app-types';
import type {
  TeamBot,
  TeamBotInput,
  TeamBotResources,
  TeamBotRoleKind,
  TeamBotTemplateInput,
  TeamBotTemplateRecord,
  TeamCapabilityMode,
  TeamEngineInfo,
  TeamEngineLaunchMode,
  TeamEnginePermissionMode,
  TeamEngineReasoning,
  TeamExecutionHost,
  TeamIsolationMode,
  TeamSettings,
} from '../../types/team';
import { ROLE_KIND_LABEL, copyTeamText, resolveEngineInstallAction } from './team-display';
import { botToTemplateDraft } from './team-bot-templates';
import { ROLE_WATERMARK_TEXT, resolveBotCardTone } from './team-card-tones';
import { TeamBotAvatar } from './TeamBotAvatar';
import { TeamBotTemplateEditorModal } from './TeamBotTemplateEditorModal';
import { TeamBotDetailDrawer } from './TeamPresetDrawer';
import { ENGINE_META, TeamEngineBadge, TeamEngineIcon } from './TeamEngineBadge';
import { TeamWorkspaceShell } from './TeamStage';
import { useTeamPresets } from './useTeamPresets';

const ROLE_OPTIONS: { value: TeamBotRoleKind; label: string }[] = [
  { value: 'lead', label: '团队负责人（Lead）' },
  { value: 'worker', label: '执行成员（Worker）' },
  { value: 'reviewer', label: '独立审阅官（Reviewer）' },
  { value: 'researcher', label: '研究员（Researcher）' },
];

const PERMISSION_OPTIONS: { value: TeamEnginePermissionMode; label: string }[] = [
  { value: 'cli_default', label: '按需确认（沿用 CLI 默认）' },
  { value: 'workspace_auto', label: '工作区自动放行' },
  { value: 'full_auto', label: '全自动（免逐条确认）' },
];

const BUILTIN_PERMISSION_OPTIONS: { value: TeamEnginePermissionMode; label: string }[] = [
  { value: 'cli_default', label: '跟随 Studio 权限设置' },
  { value: 'workspace_auto', label: '工作区自动放行' },
  { value: 'full_auto', label: '全自动（除系统安全边界外）' },
];

import { ThreadModelPicker } from './ThreadModelPicker';

export function BotEditorDialog({
  agents = [],
  cwd,
  bot,
  template,
  initialEngineId,
  resources,
  engines,
  hosts,
  teamSettings,
  onSave,
  onClose,
}: {
  agents?: readonly TeamBot[];
  bot: TeamBot | null;
  cwd: string;
  template?: TeamBotTemplateRecord | null;
  initialEngineId?: string;
  resources: TeamBotResources | null;
  engines: TeamEngineInfo[];
  hosts: TeamExecutionHost[];
  teamSettings?: TeamSettings | null;
  onSave: (input: TeamBotInput) => Promise<void>;
  onClose: () => void;
}) {
  const initialResolvedEngineId = bot?.engineId || template?.engineId || initialEngineId || 'pi-studio';
  const initialEnginePref = teamSettings?.engines?.[initialResolvedEngineId];
  const [initialRole] = useState<SubagentProfile>(() => ({
    id: bot?.id ?? '', revision: bot?.revision ?? 0,
    name: bot?.name ?? template?.name ?? '',
    description: bot?.description ?? template?.description ?? '',
    instructions: bot?.instructions ?? template?.instructions ?? '',
    avatarId: bot?.avatarId || template?.avatarId || nextAvatar(agents),
    model: bot?.model ?? (template?.engineId === 'pi-studio' ? template.engineModel : '') ?? '',
    mcpServers: bot?.mcpServers ?? null, skills: bot?.skills ?? null,
    toolProfileId: bot?.toolProfileId ?? '', permissionProfileId: bot?.permissionProfileId ?? '',
    harnessId: bot?.harnessId ?? '', runtimeOverrides: bot?.runtimeOverrides ?? {},
  }));
  const [title, setTitle] = useState(bot?.title || template?.title || '');
  const [roleKind, setRoleKind] = useState<TeamBotRoleKind>(bot?.roleKind || template?.roleKind || 'worker');
  const [engineId, setEngineId] = useState(initialResolvedEngineId);
  const [engineModel, setEngineModel] = useState(
    bot?.engineModel
      ?? (initialResolvedEngineId !== 'pi-studio' ? (template?.engineModel || initialEnginePref?.defaultModel || '') : ''),
  );
  const [engineReasoning, setEngineReasoning] = useState<TeamEngineReasoning>(
    bot?.engineReasoning || template?.engineReasoning || initialEnginePref?.defaultReasoning || 'default',
  );
  const [enginePermissionMode, setEnginePermissionMode] = useState<TeamEnginePermissionMode>(
    bot?.enginePermissionMode || template?.enginePermissionMode || initialEnginePref?.defaultPermissionMode || 'cli_default',
  );
  const [engineLaunchMode, setEngineLaunchMode] = useState<TeamEngineLaunchMode>(
    bot?.engineLaunchMode || template?.engineLaunchMode || 'chat',
  );
  const [executionHostId, setExecutionHostId] = useState(
    bot?.executionHostId || template?.executionHostId || 'local',
  );
  const [capabilityMode, setCapabilityMode] = useState<TeamCapabilityMode>(
    bot?.capabilityMode || template?.capabilityMode || 'cli_native',
  );
  const [enableTeamMcp, setEnableTeamMcp] = useState(
    bot ? bot.enableTeamMcp !== false : template?.enableTeamMcp !== false,
  );
  const [customBinaryPath, setCustomBinaryPath] = useState(bot?.customEngine?.binaryPath || '');
  const [customArgsText, setCustomArgsText] = useState((bot?.customEngine?.args || []).join(' '));
  const [defaultIsolation, setDefaultIsolation] = useState<TeamIsolationMode>(
    bot?.defaultIsolation || template?.defaultIsolation || teamSettings?.defaultIsolation || 'worktree',
  );
  const [copiedHint, setCopiedHint] = useState(false);
  const copiedHintTimerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (copiedHintTimerRef.current !== null) {
      window.clearTimeout(copiedHintTimerRef.current);
      copiedHintTimerRef.current = null;
    }
  }, []);

  const selectedEngine = useMemo(
    () => engines.find((e) => e.id === engineId) || engines[0] || null,
    [engines, engineId],
  );
  const selectedInstallAction = useMemo(
    () => resolveEngineInstallAction(selectedEngine),
    [selectedEngine],
  );
  const isBuiltinEngine = engineId === 'pi-studio';
  const remote = !isBuiltinEngine && executionHostId !== 'local';
  const supportsRemote = selectedEngine?.protocol === 'stream-json' && engineLaunchMode === 'chat';
  const isCustomEngine = engineId === 'custom-acp' || engineId === 'custom-cli';

  const hostOptions = useMemo(() => {
    if (!hosts.length) {
      return [{ value: 'local', label: '本地电脑' }];
    }
    return hosts.map((h) => ({
      value: h.id,
      label: h.kind === 'local' ? `${h.name}（本机）` : `${h.name} · ${h.host || 'SSH'}`,
    }));
  }, [hosts]);

  async function handleCopyInstallCommand(command: string) {
    const ok = await copyTeamText(command);
    if (!ok) return;
    setCopiedHint(true);
    if (copiedHintTimerRef.current !== null) {
      window.clearTimeout(copiedHintTimerRef.current);
    }
    copiedHintTimerRef.current = window.setTimeout(() => {
      copiedHintTimerRef.current = null;
      setCopiedHint(false);
    }, 1800);
  }

  const binding = {
    engineId, engineModel: isBuiltinEngine ? '' : engineModel.trim(), roleKind, title: title.trim(),
    engineReasoning, enginePermissionMode,
    engineLaunchMode, executionHostId: isBuiltinEngine ? 'local' : executionHostId, defaultIsolation,
    capabilityMode: remote ? 'cli_native' as const : capabilityMode, enableTeamMcp: !remote && enableTeamMcp,
    customEngine: isCustomEngine
      ? { ...bot?.customEngine, binaryPath: customBinaryPath.trim(), args: customArgsText.trim() ? customArgsText.trim().split(/\s+/) : [] }
      : undefined,
  };
  const initialBinding = useRef(JSON.stringify(binding));
  const changed = initialBinding.current !== JSON.stringify(binding);
  const [reset, setReset] = useState(false);
  const hasBinding = !reset && Boolean(bot?.hasExecutionBinding || template || !isBuiltinEngine || changed);

  return (
    <SubagentProfileEditor initial={initialRole} cwd={cwd} onClose={onClose} resources={resources}
      executionDirty={changed || reset}
      invalidBinding={!reset && ((isCustomEngine && !customBinaryPath.trim())
        || (remote && (!supportsRemote || defaultIsolation !== 'workspace')))}
      confirmAutomatic={hasBinding && enginePermissionMode === 'full_auto' && bot?.enginePermissionMode !== 'full_auto'}
      onSave={profile => onSave({ ...profile, ...binding, hasExecutionBinding: hasBinding })}>
      <details className="tm-bot-advanced team-bot-form">
        <summary className="tm-bot-advanced-trigger">
          <span className="tm-bot-advanced-lead">
            <SlidersHorizontal size={14} className="tm-bot-advanced-icon" aria-hidden="true" />
            <span className="tm-bot-advanced-title">执行方式</span>
            <span className="tm-bot-advanced-hint">{hasBinding
              ? [isBuiltinEngine ? 'Weave' : selectedEngine?.name || engineId, binding.executionHostId === 'local' ? '本机' : '远程'].join(' · ')
              : '默认使用 Weave'}</span>
          </span>
          <ChevronDown size={15} className="tm-bot-advanced-chevron" aria-hidden="true" />
        </summary>
        <div className="tm-bot-advanced-body studio-form-sections">
          <section className="studio-form-section">
            <div className="studio-form-section-head">
              <span>只影响选择此智能体执行任务时的运行环境。# 引用使用上方的角色配置。</span>
              {(hasBinding || reset) && <button type="button" className="settings-text-button" onClick={() => setReset(value => !value)}>
                {reset ? '撤销重置' : '恢复默认'}
              </button>}
            </div>
            {!reset && <div className="team-form-grid">
              <div className="settings-field">
                <span>岗位类型</span>
                <Select label="岗位类型" value={roleKind} options={ROLE_OPTIONS} onChange={value => setRoleKind(value as TeamBotRoleKind)} />
              </div>
              <label className="settings-field">
                <span>岗位头衔</span>
                <input value={title} maxLength={60} placeholder="可选" onChange={event => setTitle(event.target.value)} />
              </label>
            </div>}
          </section>
          {!reset && <>
            <section className="studio-form-section">
              <div className="studio-form-section-head">
                <h3>执行引擎与权限</h3>
                <span>优先保持常驻连接（响应更快），不可用时自动切换普通模式</span>
              </div>
              <div className="settings-field">
                <div className="tm-engine-picker-grid" role="radiogroup" aria-label="选择官方 CLI 引擎">
                  {engines.map((engine) => {
                    const meta = ENGINE_META[engine.id];
                    const selected = engineId === engine.id;
                    return (
                      <button
                        key={engine.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        className={'tm-engine-option' + (selected ? ' is-selected' : '')}
                        onClick={() => {
                          const prevEngineId = engineId;
                          setEngineId(engine.id);
                          setCopiedHint(false);
                          if (engine.id !== prevEngineId) {
                            setExecutionHostId('local');
                            const nextPref = teamSettings?.engines?.[engine.id];
                            if (engine.id === 'pi-studio') {
                              setEngineModel('');
                              setEngineReasoning('default');
                              setEnginePermissionMode('cli_default');
                            } else {
                              setEngineModel(nextPref?.defaultModel || '');
                              setEngineReasoning(nextPref?.defaultReasoning || 'default');
                              setEnginePermissionMode(nextPref?.defaultPermissionMode || 'cli_default');
                            }
                          }
                          if (!engine.supportsChat && engine.supportsTerminal) {
                            setEngineLaunchMode('terminal');
                          } else if (engine.supportsChat) {
                            setEngineLaunchMode('chat');
                          }
                        }}
                      >
                        <div className="tm-engine-option-top">
                          <span className="tm-engine-pill">
                            <TeamEngineIcon engineId={engine.id} size={12} />
                            <span>{meta?.shortName || engine.name}</span>
                          </span>
                          <span
                            className={`tm-engine-dot ${engine.available ? 'is-online' : 'is-missing'}`}
                            title={engine.available ? '本机已就绪' : '本机未检测到命令'}
                          />
                        </div>
                        <span className="tm-engine-option-sub">
                          {engine.acpAvailable
                            ? 'ACP 就绪'
                            : engine.available
                              ? (engine.version || meta?.badge || engine.vendor)
                              : (meta?.badge || engine.vendor)}
                        </span>
                      </button>
                    );
                  })}
                </div>
                {selectedEngine && (
                  <div className="tm-engine-banner">
                    {selectedEngine.available ? (
                      <span>
                        已就绪 · {selectedEngine.name}
                        {selectedEngine.version ? ` (${selectedEngine.version})` : ''}
                        {selectedEngine.acpAvailable ? ' · ACP 长连接' : ` · ${selectedEngine.protocol}`}
                      </span>
                    ) : selectedInstallAction.kind === 'command' ? (
                      <span className="tm-engine-install-row">
                        <span>未在本机 PATH 检测到 {selectedEngine.name}，安装命令：</span>
                        <code>{selectedInstallAction.command}</code>
                        <button
                          type="button"
                          className={`tm-engine-copy-btn${copiedHint ? ' is-copied' : ''}`}
                          onClick={() => void handleCopyInstallCommand(selectedInstallAction.command)}
                        >
                          {copiedHint ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                          <span>{copiedHint ? '已复制' : '复制命令'}</span>
                        </button>
                      </span>
                    ) : (
                      <span className="tm-engine-install-row">
                        <span>
                          未在本机 PATH 检测到 {selectedEngine.name}
                          {selectedInstallAction.kind === 'note'
                            ? `，${/^(通过|在|请)/.test(selectedInstallAction.hint) ? `请${selectedInstallAction.hint.replace(/^请/, '')}` : `安装参考：${selectedInstallAction.hint}`}`
                            : ''}
                        </span>
                      </span>
                    )}
                    <span>支持：{selectedEngine.locationSupport.includes('remote_ssh') ? '本机 + 远程 SSH' : '仅本机'}</span>
                  </div>
                )}
              </div>

              {isCustomEngine && (
                <div className="team-form-grid">
                  <label className="settings-field">
                    <span>可执行命令路径 *</span>
                    <input
                      value={customBinaryPath}
                      placeholder="/usr/local/bin/my-agent-cli"
                      onChange={(e) => setCustomBinaryPath(e.target.value)}
                    />
                  </label>
                  <label className="settings-field">
                    <span>附加启动参数（空格分隔）</span>
                    <input
                      value={customArgsText}
                      placeholder="例如：--acp 或 run"
                      onChange={(e) => setCustomArgsText(e.target.value)}
                    />
                  </label>
                </div>
              )}

              {!isBuiltinEngine && <div className="settings-field">
                <span>外部模型与思考强度</span>
                <ThreadModelPicker locked cwd={cwd} label="绑定模型"
                  executors={[{ value: engineId, engineId, label: selectedEngine?.name || engineId,
                    remote: executionHostId !== 'local' }]}
                  value={{ actor: engineId, model: engineModel, reasoning: engineReasoning }}
                  onChange={next => { setEngineModel(next.model); setEngineReasoning(next.reasoning ?? 'default'); }} />
              </div>}
              <div className="settings-field">
                <span>权限预设</span>
                <Select
                  label="权限预设"
                  value={enginePermissionMode}
                  options={isBuiltinEngine ? BUILTIN_PERMISSION_OPTIONS : PERMISSION_OPTIONS}
                  onChange={(value) => setEnginePermissionMode(value as TeamEnginePermissionMode)}
                />
              </div>
            </section>

            <section className="studio-form-section">
              <div className="team-form-grid">
                <div className="settings-field">
                  <span>执行位置（本机 / 远程 SSH）</span>
                  <Select
                    label="执行位置" disabled={!supportsRemote && !remote}
                    value={binding.executionHostId}
                    options={hostOptions}
                    onChange={setExecutionHostId}
                  />
                </div>
                <div className="settings-field">
                  <span>代码修改方式</span>
                  <Select
                    label="代码修改方式"
                    value={defaultIsolation}
                    options={[
                      { value: 'worktree', label: '独立分支副本（推荐）' },
                      { value: 'workspace', label: remote ? '直接改远程目录' : '直接改当前目录' },
                    ]}
                    onChange={(value) => setDefaultIsolation(value as TeamIsolationMode)}
                  />
                </div>
              </div>
            </section>
            {remote && <p className="settings-hint">
              {!supportsRemote ? '当前引擎不支持远程执行，请选择本机。'
                : '请选用共享远程工作目录。任务在主机默认目录或唯一工作区运行，使用远端 CLI 配置，不挂载本机技能及 MCP。'}
            </p>}
            {!isBuiltinEngine && !remote && <section className="studio-form-section">
              <div className="tm-engine-banner">
                <div className="tm-segmented" role="radiogroup" aria-label="能力托管模式">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={capabilityMode === 'cli_native'}
                    className={capabilityMode === 'cli_native' ? 'is-active' : ''}
                    onClick={() => setCapabilityMode('cli_native')}
                  >
                    使用工具自身配置
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={capabilityMode === 'overlay_studio'}
                    className={capabilityMode === 'overlay_studio' ? 'is-active' : ''}
                    onClick={() => setCapabilityMode('overlay_studio')}
                  >
                    启用 Weave 扩展能力
                  </button>
                </div>
                <span>
                  {capabilityMode === 'cli_native'
                    ? '沿用该命令行工具自带的技能、插件和登录状态'
                    : '把这里勾选的技能与工具接入当前任务。'}
                </span>
              </div>

              <label className="team-checkbox-row">
                <input
                  type="checkbox"
                  checked={enableTeamMcp}
                  onChange={(e) => setEnableTeamMcp(e.target.checked)}
                />
                <span>允许跨角色协作（支持拆解任务、求助与交接结果）</span>
              </label>
            </section>}
          </>}
        </div>
      </details>
    </SubagentProfileEditor>
  );
}

export function TeamMembersView({
  workspaces,
  onOpenTemplates,
  onOpenSettings,
  embedded = false,
  tabsSlot,
}: {
  workspaces: PiWorkspace[];
  onOpenTemplates?: () => void;
  onOpenSettings?: (page?: SettingsTab) => void;
  embedded?: boolean;
  tabsSlot?: ReactNode;
}) {
  const toast = useToast();
  const confirmation = useActionConfirmation();
  const { data: overview, error, reload } = useTeamPresets();
  const [resources, setResources] = useState<TeamBotResources | null>(null);
  const [engines, setEngines] = useState<TeamEngineInfo[]>([]);
  const [hosts, setHosts] = useState<TeamExecutionHost[]>([]);
  const [editingBot, setEditingBot] = useState<TeamBot | null | undefined>(undefined);
  const [inspectingBotId, setInspectingBotId] = useState<string | null>(null);
  const [preselectedEngineId, setPreselectedEngineId] = useState<string | undefined>(undefined);
  const [savingTemplateBot, setSavingTemplateBot] = useState<TeamBot | null>(null);

  const loadResources = useCallback(async () => {
    try {
      const res = await window.piApi.teamBotResources(workspaces[0]?.cwd);
      setResources(res);
      if (Array.isArray(res.engines)) setEngines(res.engines);
      if (Array.isArray(res.hosts)) setHosts(res.hosts);
    } catch {
      // ignore initial auxiliary resource failures
    }
  }, [workspaces]);

  useEffect(() => {
    void loadResources();
  }, [loadResources]);

  useEffect(() => {
    const unsub = window.piApi?.onTeamStateChanged?.((event) => {
      if (event?.kind === 'settings') {
        void loadResources();
      }
    });
    return () => unsub?.();
  }, [loadResources]);

  const engineById = useMemo(
    () => new Map(engines.map((e) => [e.id, e])),
    [engines],
  );
  const hostById = useMemo(
    () => new Map(hosts.map((h) => [h.id, h])),
    [hosts],
  );

  const enginePrefs = overview?.settings?.engines || {};
  const officialEngines = useMemo(() => engines.filter((e) => e.group !== 'custom'), [engines]);
  const availableOfficialEngines = useMemo(
    () => officialEngines.filter((e) => e.available && (e.id === 'pi-studio' || enginePrefs[e.id]?.enabled !== false)),
    [officialEngines, enginePrefs],
  );
  const pickerEngines = useMemo(() => {
    const boundEngineId = editingBot?.engineId;
    return engines.filter((e) => (
      e.id === 'pi-studio'
      || e.id === boundEngineId
      || enginePrefs[e.id]?.enabled !== false
    ));
  }, [engines, enginePrefs, editingBot?.engineId]);

  const activeTaskByBotId = useMemo(() => {
    const map = new Map<string, { seqNo: number; title: string; status: string }>();
    for (const thread of overview?.threads || []) {
      if (thread.botPresetId && thread.displayState === 'running') {
        if (!map.has(thread.botPresetId)) {
          map.set(thread.botPresetId, { seqNo: thread.seqNo, title: thread.title, status: thread.displayState });
        }
      }
    }
    return map;
  }, [overview?.threads]);

  const roomCountByBotId = useMemo(() => {
    const map = new Map<string, number>();
    for (const thread of overview?.threads || []) {
      if (thread.botPresetId) {
        map.set(thread.botPresetId, (map.get(thread.botPresetId) || 0) + 1);
      }
    }
    return map;
  }, [overview?.threads]);

  const inspectingBot = useMemo(
    () => (inspectingBotId && overview ? overview.bots.find((b) => b.id === inspectingBotId) || null : null),
    [inspectingBotId, overview],
  );

  if (error) {
    const errNode = (
      <div role="alert" className="team-notice">
        <span>{error}</span>
        <button className="secondary-button" onClick={() => void reload()}>重试</button>
      </div>
    );
    return embedded ? (
      <div className="agents-roles-pane">
        {tabsSlot && <div className="agents-roles-toolbar"><div className="agents-roles-toolbar-left">{tabsSlot}</div></div>}
        {errNode}
      </div>
    ) : (
      <TeamWorkspaceShell art="members">{errNode}</TeamWorkspaceShell>
    );
  }
  if (!overview) {
    return (
      <div className={embedded ? 'agents-roles-pane' : undefined}>
        {embedded && tabsSlot && <div className="agents-roles-toolbar"><div className="agents-roles-toolbar-left">{tabsSlot}</div></div>}
        <PageLoading onRetry={() => void reload()}>正在读取智能体与引擎…</PageLoading>
      </div>
    );
  }

  async function handleSaveBot(input: TeamBotInput) {
    await window.piApi.teamSaveBot(input);
    await reload(true);
    toast.success(input.id ? '已更新智能体配置' : '已创建智能体');
  }

  async function handleDeleteBot(bot: TeamBot) {
    const activeTask = activeTaskByBotId.get(bot.id);
    const accepted = await confirmation.confirm({
      title: `删除智能体「${bot.name}」？`,
      description: activeTask
        ? `该智能体正在执行任务 #${activeTask.seqNo}。删除后将同步从 # 面板与执行者列表中移除，历史任务记录不受影响，无法恢复。`
        : '删除后将永久移除该智能体的角色指令与引擎绑定配置，并同步从 # 面板与执行者列表中移除，无法恢复。',
      confirmLabel: '删除智能体',
      tone: 'danger',
    });
    if (!accepted) return;
    try {
      await window.piApi.teamDeleteBot(bot.id, bot.revision);
      if (inspectingBotId === bot.id) setInspectingBotId(null);
      await reload(true);
      toast.success(`已删除「${bot.name}」`);
    } catch (cause) {
      toast.error(cause);
    }
  }

  function openCreateBlank(engineId?: string) {
    setPreselectedEngineId(engineId);
    setEditingBot(null);
  }

  async function handleSaveBotAsTemplate(input: TeamBotTemplateInput) {
    await window.piApi.teamSaveBotTemplate(input);
    toast.success(`已保存模板「${input.name}」，可在「模板库」随时复用`);
  }

  const statusPill = (
    <span className="tm-status-pill" data-tone="success">
      <span className="tm-status-dot" aria-hidden="true" />
      {availableOfficialEngines.length} 个引擎已就绪
    </span>
  );

  const actions = (
    <>
      {!embedded && onOpenSettings && (
        <button
          type="button"
          className="secondary-button"
          onClick={() => onOpenSettings('team-engines')}
        >
          <SlidersHorizontal size={14} aria-hidden="true" />
          引擎与协作设置
        </button>
      )}
      <button
        type="button"
        className="primary-button"
        onClick={() => openCreateBlank(undefined)}
      >
        <Plus size={14} aria-hidden="true" />
        新建智能体
      </button>
    </>
  );

  const content = (
    <>
      {/* AI Members Grid or Empty Stage */}
      <section className="team-section" aria-label="Team Bots 列表">
        {overview.bots.length ? (
          <div className="tm-char-grid">
            {overview.bots.map((bot) => {
              const eId = bot.engineId || 'pi-studio';
              const engineInfo = engineById.get(eId);
              const hostInfo = hostById.get(bot.executionHostId || 'local');
              const shownModel = eId === 'pi-studio' ? (bot.model || '') : (bot.engineModel || '');
              const role = bot.roleKind || 'worker';
              const tone = resolveBotCardTone(role);
              const isRemoteHost = hostInfo?.kind === 'remote_ssh';
              const isOnline = isRemoteHost || (engineInfo ? engineInfo.available : eId === 'pi-studio');
              const activeTask = activeTaskByBotId.get(bot.id);
              const roomCount = roomCountByBotId.get(bot.id) || 0;
              return (
                <article
                  key={bot.id}
                  className="tm-char-card is-clickable"
                  data-tone={tone}
                  tabIndex={0}
                  aria-label={`查看 ${bot.name} 详情`}
                  onClick={() => setInspectingBotId(bot.id)}
                  onKeyDown={(e) => {
                    if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                      e.preventDefault();
                      setInspectingBotId(bot.id);
                    }
                  }}
                >
                  <div className="tm-char-stage">
                    <span className="tm-char-watermark" aria-hidden="true">
                      {ROLE_WATERMARK_TEXT[role]}
                    </span>
                    <div className="tm-char-stage-top">
                      <span className="tm-char-role-pill">
                        {activeTask ? (
                          <LiveIndicatorGlyph />
                        ) : (
                          <span
                            className={'tm-char-status-dot' + (isOnline ? ' is-online' : '')}
                            aria-hidden="true"
                          />
                        )}
                        {activeTask ? `执行中 #${activeTask.seqNo}` : ROLE_KIND_LABEL[role]}
                      </span>
                      <div className="tm-char-actions" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          className="tm-char-action-btn"
                          title="保存为模板"
                          aria-label={`将 ${bot.name} 保存为模板`}
                          onClick={() => setSavingTemplateBot(bot)}
                        >
                          <BookmarkPlus size={13} />
                        </button>
                        <button
                          type="button"
                          className="tm-char-action-btn"
                          title="编辑智能体"
                          aria-label={`编辑 ${bot.name}`}
                          onClick={() => {
                            setPreselectedEngineId(undefined);
                            setEditingBot(bot);
                          }}
                        >
                          <Edit3 size={13} />
                        </button>
                        <button
                          type="button"
                          className="tm-char-action-btn is-danger"
                          title="删除智能体"
                          aria-label={`删除 ${bot.name}`}
                          onClick={() => void handleDeleteBot(bot)}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                    <div className="tm-char-halo" aria-hidden="true" />
                    <div className="tm-char-portrait">
                      <TeamBotAvatar id={bot.avatarId} />
                    </div>
                  </div>

                  <div className="tm-char-body">
                    <div className="tm-char-identity">
                      <h3 className="tm-char-name">{bot.name}</h3>
                      {bot.title && <span className="tm-char-title">{bot.title}</span>}
                    </div>
                    <p className="tm-char-bio">{bot.description || '尚未填写职责说明'}</p>

                    <div className="tm-char-footer">
                      <TeamEngineBadge
                        engineId={eId}
                        engineModel={shownModel || undefined}
                        available={isOnline}
                      />
                      <span className="tm-char-spec">
                        {roomCount > 0 ? (
                          <>
                            <MessagesSquare size={12} aria-hidden="true" />
                            {roomCount} 个任务
                          </>
                        ) : hostInfo && hostInfo.kind === 'remote_ssh' ? (
                          <>
                            <Server size={12} aria-hidden="true" />
                            {hostInfo.name}
                          </>
                        ) : bot.capabilityMode === 'overlay_studio' && eId !== 'pi-studio' ? (
                          <>
                            <Layers size={12} aria-hidden="true" />
                            Weave 扩展
                          </>
                        ) : (
                          <>
                            <FolderGit2 size={12} aria-hidden="true" />
                            {bot.defaultIsolation === 'workspace' ? '直接改当前目录' : '独立分支副本'}
                          </>
                        )}
                      </span>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <FeatureEmptyState scene="bots" heading="h3" title="备好顺手的搭档，随时并肩">
            {onOpenTemplates && (
              <button
                type="button"
                className="secondary-button"
                onClick={onOpenTemplates}
              >
                <LayoutTemplate size={14} aria-hidden="true" />
                从模板库创建
              </button>
            )}
          </FeatureEmptyState>
        )}
      </section>

      {inspectingBot && (
        <TeamBotDetailDrawer
          bot={inspectingBot}
          engine={engineById.get(inspectingBot.engineId || 'pi-studio')}
          host={hostById.get(inspectingBot.executionHostId || 'local')}
          onClose={() => setInspectingBotId(null)}
          onEdit={() => {
            const target = inspectingBot;
            setPreselectedEngineId(undefined);
            setEditingBot(target);
          }}
          onSaveAsTemplate={() => {
            const target = inspectingBot;
            setSavingTemplateBot(target);
          }}
          onDelete={() => void handleDeleteBot(inspectingBot)}
        />
      )}

      {editingBot !== undefined && (
        <BotEditorDialog
          cwd={workspaces[0]?.cwd || ''}
          agents={overview.bots}
          bot={editingBot}
          initialEngineId={preselectedEngineId}
          resources={resources}
          engines={pickerEngines}
          hosts={hosts}
          teamSettings={overview.settings}
          onSave={handleSaveBot}
          onClose={() => {
            setEditingBot(undefined);
            setPreselectedEngineId(undefined);
          }}
        />
      )}

      {savingTemplateBot && (
        <TeamBotTemplateEditorModal
          mode="from_bot"
          initial={botToTemplateDraft(savingTemplateBot)}
          engines={engines}
          onSave={handleSaveBotAsTemplate}
          onClose={() => setSavingTemplateBot(null)}
        />
      )}
      {confirmation.dialog}
    </>
  );

  if (embedded) {
    return (
      <div className="agents-roles-pane">
        <div className="agents-roles-toolbar">
          <div className="agents-roles-toolbar-left">
            {tabsSlot}
            <span className="tm-count-pill">{overview.bots.length}</span>
            {statusPill}
          </div>
          <div className="agents-roles-toolbar-actions">{actions}</div>
        </div>
        {content}
      </div>
    );
  }

  return (
    <TeamWorkspaceShell
      art="members"
      count={overview.bots.length}
      statusPill={statusPill}
      actions={actions}
    >
      {content}
    </TeamWorkspaceShell>
  );
}

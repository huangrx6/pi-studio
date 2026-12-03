import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  BookmarkPlus,
  Check,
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
import { errorText } from '../../shared/lib/error-text';
import { LoadingState } from '../../shared/ui/LoadingState';
import { Select } from '../../shared/ui/Select';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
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
import { TeamAvatarPicker, TeamBotAvatar } from './TeamBotAvatar';
import { TeamBotTemplateEditorModal } from './TeamBotTemplateEditorModal';
import { TeamBotDetailDrawer } from './TeamDetailDrawers';
import { ENGINE_META, TeamEngineBadge, TeamEngineIcon } from './TeamEngineBadge';
import { TeamHeroSculpture, TeamWorkspaceShell, type TeamOpsMetric } from './TeamStage';
import { useTeamWorkspace } from './useTeamWorkspace';

const ROLE_OPTIONS: { value: TeamBotRoleKind; label: string }[] = [
  { value: 'lead', label: '团队负责人（Lead）' },
  { value: 'worker', label: '执行成员（Worker）' },
  { value: 'reviewer', label: '独立审阅官（Reviewer）' },
  { value: 'researcher', label: '研究员（Researcher）' },
];

const PERMISSION_OPTIONS: { value: TeamEnginePermissionMode; label: string }[] = [
  { value: 'cli_default', label: '沿用 CLI 默认权限' },
  { value: 'workspace_auto', label: '工作区自动编辑' },
  { value: 'full_auto', label: 'Worktree 全自动（免逐条确认）' },
];

const REASONING_LABEL: Record<TeamEngineReasoning, string> = {
  default: '默认',
  off: '关闭',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  max: 'Max',
};

const MODEL_PLACEHOLDER: Record<string, string> = {
  'claude-code': '例如：claude-sonnet-4-6 或 claude-opus-4-6（留空用 CLI 默认）',
  codex: '例如：gpt-5.3-codex 或 o3（留空用 CLI 默认）',
  'gemini-cli': '例如：gemini-2.5-pro（留空用 CLI 默认）',
  'antigravity-cli': '例如：gemini-2.5-pro（留空用 CLI 默认）',
  opencode: '例如：opencode-go/deepseek-v4.1-flash（留空用 CLI 默认）',
  'qwen-code': '例如：qwen3-coder-plus（留空用 CLI 默认）',
  'kimi-cli': '例如：kimi-k2（留空用 CLI 默认）',
  'codebuddy-cli': '留空沿用 CodeBuddy 当前默认模型',
  'pi-cli': '留空沿用本机 Pi CLI 默认模型',
};

export function BotEditorDialog({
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
  bot: TeamBot | null;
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
  const [name, setName] = useState(bot?.name || template?.name || '');
  const [title, setTitle] = useState(bot?.title || template?.title || '');
  const [avatarId, setAvatarId] = useState(
    bot?.avatarId || template?.avatarId || resources?.avatars[0] || 'bot-cobalt-visor',
  );
  const [roleKind, setRoleKind] = useState<TeamBotRoleKind>(bot?.roleKind || template?.roleKind || 'worker');
  const [engineId, setEngineId] = useState(initialResolvedEngineId);
  const [model, setModel] = useState(
    bot?.model || (initialResolvedEngineId === 'pi-studio' ? (template?.engineModel || '') : ''),
  );
  const [engineModel, setEngineModel] = useState(
    bot?.engineModel
      || (initialResolvedEngineId !== 'pi-studio' ? (template?.engineModel || initialEnginePref?.defaultModel || '') : ''),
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
  const [selectedSkills, setSelectedSkills] = useState<string[]>(Array.isArray(bot?.skills) ? bot.skills : []);
  const [selectedMcps, setSelectedMcps] = useState<string[]>(Array.isArray(bot?.mcpServers) ? bot.mcpServers : []);
  const [customBinaryPath, setCustomBinaryPath] = useState(bot?.customEngine?.binaryPath || '');
  const [customArgsText, setCustomArgsText] = useState((bot?.customEngine?.args || []).join(' '));
  const [defaultIsolation, setDefaultIsolation] = useState<TeamIsolationMode>(
    bot?.defaultIsolation || template?.defaultIsolation || teamSettings?.defaultIsolation || 'worktree',
  );
  const [maxConcurrent, setMaxConcurrent] = useState(String(bot?.runtimeOverrides?.maxConcurrent ?? 1));
  const [description, setDescription] = useState(bot?.description || template?.description || '');
  const [instructions, setInstructions] = useState(bot?.instructions || template?.instructions || '');
  const [harnessId, setHarnessId] = useState(bot?.harnessId || '');
  const [toolProfileId, setToolProfileId] = useState(bot?.toolProfileId || '');
  const [permissionProfileId, setPermissionProfileId] = useState(bot?.permissionProfileId || '');
  const [copiedHint, setCopiedHint] = useState(false);
  const copiedHintTimerRef = useRef<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => () => {
    if (copiedHintTimerRef.current !== null) {
      window.clearTimeout(copiedHintTimerRef.current);
      copiedHintTimerRef.current = null;
    }
  }, []);

  const avatars = (resources?.avatars || []).slice(0, 18);
  const selectedEngine = useMemo(
    () => engines.find((e) => e.id === engineId) || engines[0] || null,
    [engines, engineId],
  );
  const selectedInstallAction = useMemo(
    () => resolveEngineInstallAction(selectedEngine),
    [selectedEngine],
  );
  const isBuiltinEngine = engineId === 'pi-studio';
  const isCustomEngine = engineId === 'custom-acp' || engineId === 'custom-cli';
  const reasoningChoices: TeamEngineReasoning[] = selectedEngine?.reasoningLevels?.length
    ? selectedEngine.reasoningLevels
    : ['default', 'low', 'medium', 'high'];

  const hostOptions = useMemo(() => {
    if (!hosts.length) {
      return [{ value: 'local', label: '本地电脑' }];
    }
    return hosts.map((h) => ({
      value: h.id,
      label: h.kind === 'local' ? `${h.name}（本机）` : `${h.name} · ${h.host || 'SSH'}`,
    }));
  }, [hosts]);

  function toggleSelection(list: string[], value: string, setter: (next: string[]) => void) {
    setter(list.includes(value) ? list.filter((item) => item !== value) : [...list, value]);
  }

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

  return (
    <SettingsDialog
      title={bot ? `编辑 AI 成员 · ${bot.name}` : template ? `从模板创建 · ${template.name}` : '新建 AI 成员'}
      description="每个 AI 成员均可绑定任意官方 Coding Agent CLI、模型、执行主机与按需隔离的 Skill / MCP 能力。"
      action={bot ? '保存修改' : '创建成员'}
      busy={busy}
      loading={false}
      error={error}
      unavailable={!name.trim() || (isCustomEngine && !customBinaryPath.trim())}
      onClose={onClose}
      onSubmit={async (dismiss) => {
        setBusy(true);
        setError(null);
        try {
          const parsedMax = Math.max(1, Math.min(8, Math.floor(Number(maxConcurrent) || 1)));
          const parsedArgs = customArgsText.trim() ? customArgsText.trim().split(/\s+/) : [];
          await onSave({
            ...(bot ? { id: bot.id } : {}),
            name: name.trim(),
            title: title.trim(),
            avatarId,
            roleKind,
            engineId,
            engineModel: isBuiltinEngine ? '' : engineModel.trim(),
            engineReasoning,
            enginePermissionMode,
            engineLaunchMode,
            executionHostId: executionHostId || 'local',
            capabilityMode: isBuiltinEngine ? 'overlay_studio' : capabilityMode,
            enableTeamMcp,
            customEngine: isCustomEngine
              ? { binaryPath: customBinaryPath.trim(), args: parsedArgs }
              : undefined,
            model: isBuiltinEngine ? model : '',
            skills: (isBuiltinEngine || capabilityMode === 'overlay_studio') && selectedSkills.length
              ? selectedSkills
              : null,
            mcpServers: (isBuiltinEngine || capabilityMode === 'overlay_studio') && selectedMcps.length
              ? selectedMcps
              : null,
            defaultIsolation,
            description: description.trim(),
            instructions: instructions.trim(),
            harnessId: isBuiltinEngine ? harnessId : '',
            toolProfileId: isBuiltinEngine ? toolProfileId : '',
            permissionProfileId: isBuiltinEngine ? permissionProfileId : '',
            runtimeOverrides: {
              ...(bot?.runtimeOverrides || {}),
              maxConcurrent: parsedMax,
            },
          });
          await dismiss(onClose);
        } catch (cause) {
          setBusy(false);
          setError(errorText(cause));
        }
      }}
    >
      <div className="team-bot-form">
        <div className="team-form-grid">
          <label className="settings-field">
            <span>成员名称 *</span>
            <input value={name} maxLength={100} placeholder="例如：前端工程师 / 审阅官" onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="settings-field">
            <span>岗位头衔</span>
            <input value={title} maxLength={60} placeholder="例如：UI 与架构实现" onChange={(e) => setTitle(e.target.value)} />
          </label>
        </div>

        {/* Official Coding Agent CLI Picker */}
        <div className="settings-field">
          <span>官方 CLI 引擎（同一 CLI 可被多个成员复用）</span>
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
                    setEngineId(engine.id);
                    setCopiedHint(false);
                    if (!bot) {
                      const nextPref = teamSettings?.engines?.[engine.id];
                      if (nextPref && engine.id !== 'pi-studio') {
                        setEngineModel(nextPref.defaultModel || '');
                        setEngineReasoning(nextPref.defaultReasoning || 'default');
                        setEnginePermissionMode(nextPref.defaultPermissionMode || 'cli_default');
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
                    {engine.available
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
                  {selectedEngine.version ? ` (${selectedEngine.version})` : ''} · 协议：{selectedEngine.protocol}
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

        {/* Model & Reasoning */}
        <div className="team-form-grid">
          {isBuiltinEngine ? (
            <div className="settings-field">
              <span>绑定模型</span>
              <Select
                label="绑定模型"
                value={model}
                options={[
                  { value: '', label: '跟随项目默认模型' },
                  ...(resources?.models || []).map((item) => ({ value: item.id, label: item.name })),
                ]}
                onChange={setModel}
              />
            </div>
          ) : (
            <label className="settings-field">
              <span>引擎模型标识（可选）</span>
              <input
                value={engineModel}
                maxLength={140}
                placeholder={MODEL_PLACEHOLDER[engineId] || '留空沿用该 CLI 当前默认模型'}
                onChange={(e) => setEngineModel(e.target.value)}
              />
            </label>
          )}
          <div className="settings-field">
            <span>推理强度</span>
            <div className="tm-segmented" role="radiogroup" aria-label="选择推理强度">
              {reasoningChoices.map((level) => (
                <button
                  key={level}
                  type="button"
                  role="radio"
                  aria-checked={engineReasoning === level}
                  className={engineReasoning === level ? 'is-active' : ''}
                  onClick={() => setEngineReasoning(level)}
                >
                  {REASONING_LABEL[level]}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Execution Host, Launch Mode, Permission Mode */}
        <div className="team-form-grid team-form-grid-3">
          <div className="settings-field">
            <span>执行位置（本机 / 远程 SSH）</span>
            <Select
              label="执行位置"
              value={executionHostId}
              options={hostOptions}
              onChange={setExecutionHostId}
            />
          </div>
          <div className="settings-field">
            <span>执行权限策略</span>
            <Select
              label="执行权限策略"
              value={enginePermissionMode}
              options={PERMISSION_OPTIONS}
              onChange={(value) => setEnginePermissionMode(value as TeamEnginePermissionMode)}
            />
          </div>
          <div className="settings-field">
            <span>启动方式</span>
            <div className="tm-segmented" role="radiogroup" aria-label="选择启动方式">
              <button
                type="button"
                role="radio"
                aria-checked={engineLaunchMode === 'chat'}
                disabled={selectedEngine ? !selectedEngine.supportsChat : false}
                className={engineLaunchMode === 'chat' ? 'is-active' : ''}
                onClick={() => setEngineLaunchMode('chat')}
              >
                聊天流
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={engineLaunchMode === 'terminal'}
                disabled={selectedEngine ? !selectedEngine.supportsTerminal : false}
                className={engineLaunchMode === 'terminal' ? 'is-active' : ''}
                onClick={() => setEngineLaunchMode('terminal')}
              >
                终端 PTY
              </button>
            </div>
          </div>
        </div>

        {/* Role, Isolation, Concurrency */}
        <div className="team-form-grid team-form-grid-3">
          <div className="settings-field">
            <span>岗位类型</span>
            <Select
              label="岗位类型"
              value={roleKind}
              options={ROLE_OPTIONS}
              onChange={(value) => setRoleKind(value as TeamBotRoleKind)}
            />
          </div>
          <div className="settings-field">
            <span>默认工作区隔离</span>
            <Select
              label="默认工作区隔离"
              value={defaultIsolation}
              options={[
                { value: 'worktree', label: '独立 Git Worktree（推荐）' },
                { value: 'workspace', label: '共享当前工作区' },
              ]}
              onChange={(value) => setDefaultIsolation(value as TeamIsolationMode)}
            />
          </div>
          <label className="settings-field">
            <span>单成员并发上限</span>
            <input
              type="number"
              min={1}
              max={8}
              value={maxConcurrent}
              onChange={(e) => setMaxConcurrent(e.target.value)}
            />
          </label>
        </div>

        {/* Clean Skill & MCP Capability Injection */}
        <div className="settings-field">
          <span>Skill 与 MCP 能力托管</span>
          {!isBuiltinEngine && (
            <div className="tm-engine-banner">
              <div className="tm-segmented" role="radiogroup" aria-label="能力托管模式">
                <button
                  type="button"
                  role="radio"
                  aria-checked={capabilityMode === 'cli_native'}
                  className={capabilityMode === 'cli_native' ? 'is-active' : ''}
                  onClick={() => setCapabilityMode('cli_native')}
                >
                  沿用 CLI 原生配置
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={capabilityMode === 'overlay_studio'}
                  className={capabilityMode === 'overlay_studio' ? 'is-active' : ''}
                  onClick={() => setCapabilityMode('overlay_studio')}
                >
                  叠加 Pi Studio 能力
                </button>
              </div>
              <span>
                {capabilityMode === 'cli_native'
                  ? '零侵入：直接沿用该 CLI 自身的 Skill、MCP 与鉴权'
                  : '仅在任务隔离 Worktree 软链投影 Skill（.git/info/exclude 隐藏）并按次注入 MCP'}
              </span>
            </div>
          )}

          <label className="team-checkbox-row">
            <input
              type="checkbox"
              checked={enableTeamMcp}
              onChange={(e) => setEnableTeamMcp(e.target.checked)}
            />
            <span>启用本地 Team MCP 协作桥接（允许该成员向指挥台发起求助、提交 DAG 计划与跨成员交接）</span>
          </label>

          {(isBuiltinEngine || capabilityMode === 'overlay_studio') && (
            <div className="team-form-grid">
              {(resources?.skills?.length ?? 0) > 0 && (
                <div className="settings-field">
                  <span>叠加 Skill（留空表示不额外挂载）</span>
                  <div className="team-dep-list">
                    {(resources?.skills || []).slice(0, 16).map((skill) => (
                      <label key={skill.id} className="team-dep-item">
                        <input
                          type="checkbox"
                          checked={selectedSkills.includes(skill.name) || selectedSkills.includes(skill.id)}
                          onChange={() => toggleSelection(selectedSkills, skill.name, setSelectedSkills)}
                        />
                        <span>{skill.name}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}
              {(resources?.mcpServers?.length ?? 0) > 0 && (
                <div className="settings-field">
                  <span>叠加 MCP Server（留空表示仅按需桥接）</span>
                  <div className="team-dep-list">
                    {(resources?.mcpServers || []).slice(0, 16).map((mcpName) => (
                      <label key={mcpName} className="team-dep-item">
                        <input
                          type="checkbox"
                          checked={selectedMcps.includes(mcpName)}
                          onChange={() => toggleSelection(selectedMcps, mcpName, setSelectedMcps)}
                        />
                        <span>{mcpName}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {avatars.length > 0 && (
          <div className="settings-field">
            <span>3D 头像</span>
            <TeamAvatarPicker
              avatars={avatars}
              value={avatarId}
              onChange={setAvatarId}
              ariaLabel="选择成员头像"
            />
          </div>
        )}

        <label className="settings-field">
          <span>职责说明</span>
          <input
            value={description}
            maxLength={400}
            placeholder="一句话说明该成员擅长负责什么任务"
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>

        <label className="settings-field">
          <span>专属工作指令</span>
          <textarea
            rows={4}
            maxLength={16_000}
            value={instructions}
            placeholder="约束编码风格、验证习惯或审阅标准…"
            onChange={(e) => setInstructions(e.target.value)}
          />
        </label>

        {isBuiltinEngine && (
          <div className="team-form-grid team-form-grid-3">
            <div className="settings-field">
              <span>Harness 方案</span>
              <Select
                label="Harness 方案"
                value={harnessId}
                options={[
                  { value: '', label: '跟随项目默认' },
                  ...(resources?.harnesses || []).map((h) => ({ value: h.id, label: h.name })),
                ]}
                onChange={setHarnessId}
              />
            </div>
            <div className="settings-field">
              <span>工具方案</span>
              <Select
                label="工具方案"
                value={toolProfileId}
                options={[
                  { value: '', label: '跟随项目默认' },
                  ...(resources?.toolProfiles || []).map((t) => ({ value: t.id, label: t.name })),
                ]}
                onChange={setToolProfileId}
              />
            </div>
            <div className="settings-field">
              <span>权限方案</span>
              <Select
                label="权限方案"
                value={permissionProfileId}
                options={[
                  { value: '', label: '跟随项目默认' },
                  ...(resources?.permissionProfiles || []).map((p) => ({ value: p.id, label: p.name })),
                ]}
                onChange={setPermissionProfileId}
              />
            </div>
          </div>
        )}
      </div>
    </SettingsDialog>
  );
}

export function TeamMembersView({
  workspaces,
  onOpenTemplates,
  onOpenSettings,
}: {
  workspaces: PiWorkspace[];
  onOpenTemplates?: () => void;
  onOpenSettings?: (page?: SettingsTab) => void;
}) {
  const toast = useToast();
  const { overview, loading, error, reload } = useTeamWorkspace();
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
    for (const task of overview?.tasks || []) {
      if (task.assigneeBotId && (task.status === 'in_progress' || task.status === 'auto_reviewing')) {
        if (!map.has(task.assigneeBotId)) {
          map.set(task.assigneeBotId, { seqNo: task.seqNo, title: task.title, status: task.status });
        }
      }
    }
    return map;
  }, [overview?.tasks]);

  const roomCountByBotId = useMemo(() => {
    const map = new Map<string, number>();
    for (const room of overview?.rooms || []) {
      for (const botId of room.botIds || []) {
        map.set(botId, (map.get(botId) || 0) + 1);
      }
    }
    return map;
  }, [overview?.rooms]);

  const opsMetrics: TeamOpsMetric[] = useMemo(() => {
    if (!overview) return [];
    const externalBotCount = overview.bots.filter((b) => b.engineId && b.engineId !== 'pi-studio').length;
    const readyOfficialCount = availableOfficialEngines.length;
    const readyRatio = officialEngines.length ? Math.round((readyOfficialCount / officialEngines.length) * 100) : 0;
    const remoteHostCount = hosts.filter((h) => h.kind === 'remote_ssh').length;
    return [
      {
        key: 'bots',
        label: '已建档 AI 成员',
        value: (
          <>
            {overview.bots.length}
            <small>名</small>
          </>
        ),
        badge: externalBotCount > 0 ? `${externalBotCount} 外部 CLI` : '随时扩编',
        badgeTone: externalBotCount > 0 ? 'accent' : 'neutral',
        sub: overview.bots.length
          ? `内置 ${overview.bots.length - externalBotCount} 名 · 异构官方 CLI ${externalBotCount} 名`
          : '可自由绑定任意已安装官方 CLI 或从下方模板快速创建',
      },
      {
        key: 'engines',
        label: '官方 CLI 探测',
        value: (
          <>
            {readyOfficialCount}
            <small>/ {officialEngines.length || 15}</small>
          </>
        ),
        badge: readyOfficialCount > 1 ? '多引擎就绪' : '内置就绪',
        badgeTone: 'success',
        progress: readyRatio,
        sub: availableOfficialEngines.map((e) => ENGINE_META[e.id]?.shortName || e.name).join(' · ') || 'Pi Studio 内置引擎',
      },
      {
        key: 'quota',
        label: '并行配额与执行位置',
        value: (
          <>
            {overview.settings.maxConcurrentTasks}
            <small>并发</small>
          </>
        ),
        badge: remoteHostCount > 0 ? `本机 + ${remoteHostCount} SSH` : '本机执行',
        badgeTone: 'neutral',
        sub: overview.settings.globalConcurrencyCap
          ? `全局安全阀最多 ${overview.settings.globalConcurrencyCap} 活跃`
          : '团队并行配额完全独立管理',
      },
    ];
  }, [overview, officialEngines, availableOfficialEngines, hosts]);

  const inspectingBot = useMemo(
    () => (inspectingBotId && overview ? overview.bots.find((b) => b.id === inspectingBotId) || null : null),
    [inspectingBotId, overview],
  );

  if (error) {
    return (
      <TeamWorkspaceShell art="members">
        <div role="alert" className="team-notice">
          <span>{error}</span>
          <button className="secondary-button" onClick={() => void reload()}>重试</button>
        </div>
      </TeamWorkspaceShell>
    );
  }
  if (loading || !overview) {
    return (
      <TeamWorkspaceShell art="members">
        <LoadingState variant="section">正在读取 AI 成员与官方 CLI 引擎…</LoadingState>
      </TeamWorkspaceShell>
    );
  }

  async function handleSaveBot(input: TeamBotInput) {
    await window.piApi.teamSaveBot(input);
    await reload(true);
    toast.success(input.id ? '已更新 AI 成员配置' : '已创建 AI 成员');
  }

  async function handleDeleteBot(bot: TeamBot) {
    try {
      await window.piApi.teamDeleteBot(bot.id);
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

  return (
    <TeamWorkspaceShell
      art="members"
      count={overview.bots.length}
      opsMetrics={opsMetrics}
      opsColumns={3}
      opsAriaLabel="AI 成员与协作概览"
      statusPill={
        <span className="tm-status-pill" data-tone="success">
          <span className="tm-status-dot" aria-hidden="true" />
          {availableOfficialEngines.length} 个引擎已就绪
        </span>
      }
      actions={
        <>
          {onOpenSettings && (
            <button
              type="button"
              className="secondary-button"
              onClick={() => onOpenSettings('team-engines')}
            >
              <SlidersHorizontal size={14} aria-hidden="true" />
              引擎与编排设置
            </button>
          )}
          <button
            type="button"
            className="primary-button"
            onClick={() => openCreateBlank(undefined)}
          >
            <Plus size={14} aria-hidden="true" />
            新建 AI 成员
          </button>
        </>
      }
    >
      {/* AI Members Grid or Flagship 3D Empty Stage */}
      <section className="team-section" aria-label="AI 成员列表">
        <div className="team-section-head">
          <h2>AI 成员 ({overview.bots.length})</h2>
          <div className="tm-roster-head-links">
            {onOpenSettings ? (
              <>
                <button
                  type="button"
                  className="tm-roster-setting-link"
                  onClick={() => onOpenSettings('team-engines')}
                >
                  <span>管理外部 CLI 引擎</span>
                  <ArrowUpRight size={13} aria-hidden="true" />
                </button>
                <span className="tm-roster-link-sep" aria-hidden="true">·</span>
                <button
                  type="button"
                  className="tm-roster-setting-link"
                  onClick={() => onOpenSettings('team-orchestration')}
                >
                  <span>编排与并发配额</span>
                  <ArrowUpRight size={13} aria-hidden="true" />
                </button>
              </>
            ) : (
              <span>每个成员独立建档，可加入多个项目群聊并承接看板任务</span>
            )}
          </div>
        </div>
        {overview.bots.length ? (
          <div className="tm-char-grid">
            {overview.bots.map((bot) => {
              const eId = bot.engineId || 'pi-studio';
              const engineInfo = engineById.get(eId);
              const hostInfo = hostById.get(bot.executionHostId || 'local');
              const shownModel = eId === 'pi-studio' ? (bot.model || '') : (bot.engineModel || '');
              const role = bot.roleKind || 'worker';
              const tone = resolveBotCardTone(bot.avatarId, role);
              const isOnline = engineInfo ? engineInfo.available : eId === 'pi-studio';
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
                    if (e.key === 'Enter' || e.key === ' ') {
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
                        <span
                          className={'tm-char-status-dot' + (isOnline ? ' is-online' : '')}
                          aria-hidden="true"
                        />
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
                          title="编辑成员"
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
                          title="删除成员"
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
                        available={engineInfo?.available}
                      />
                      <span className="tm-char-spec">
                        {roomCount > 0 ? (
                          <>
                            <MessagesSquare size={12} aria-hidden="true" />
                            {roomCount} 个群聊
                          </>
                        ) : hostInfo && hostInfo.kind === 'remote_ssh' ? (
                          <>
                            <Server size={12} aria-hidden="true" />
                            {hostInfo.name}
                          </>
                        ) : bot.capabilityMode === 'overlay_studio' && eId !== 'pi-studio' ? (
                          <>
                            <Layers size={12} aria-hidden="true" />
                            叠加 Studio
                          </>
                        ) : (
                          <>
                            <FolderGit2 size={12} aria-hidden="true" />
                            {bot.defaultIsolation === 'workspace' ? '共享工作区' : '隔离 Worktree'}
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
          <div className="tm-empty-stage">
            <TeamHeroSculpture art="members" />
            <h3>组建你的异构官方 CLI 研发团队</h3>
            <p>
              为不同岗位绑定 Claude Code、Codex、Gemini CLI、Antigravity、OpenCode、Qwen、Kimi 或 Pi Studio 内置引擎，
              同一 CLI 也能按不同模型与权限档位复用于多个角色。
            </p>
            <div className="tm-empty-pillars">
              <div className="tm-empty-pillar">
                <strong>零侵入原生配置</strong>
                <span>外部官方 CLI 默认直接沿用其本地鉴权、Skill 与 MCP，不改动宿主配置目录。</span>
              </div>
              <div className="tm-empty-pillar">
                <strong>Worktree 隔离叠加</strong>
                <span>需要共享 Studio Skill 时，仅在隔离 Worktree 内软链注入并通过 .git/info/exclude 隐藏。</span>
              </div>
            </div>
            <div className="tm-empty-actions">
              <button
                type="button"
                className="primary-button"
                onClick={() => openCreateBlank(undefined)}
              >
                <Plus size={14} aria-hidden="true" />
                创建第一位 AI 成员
              </button>
              {onOpenTemplates && (
                <button
                  type="button"
                  className="secondary-button"
                  onClick={onOpenTemplates}
                >
                  <LayoutTemplate size={14} aria-hidden="true" />
                  前往模板库挑选
                </button>
              )}
            </div>
          </div>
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
            setInspectingBotId(null);
            setPreselectedEngineId(undefined);
            setEditingBot(target);
          }}
          onSaveAsTemplate={() => {
            const target = inspectingBot;
            setInspectingBotId(null);
            setSavingTemplateBot(target);
          }}
          onDelete={() => void handleDeleteBot(inspectingBot)}
        />
      )}

      {editingBot !== undefined && (
        <BotEditorDialog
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
          resources={resources}
          engines={engines}
          onSave={handleSaveBotAsTemplate}
          onClose={() => setSavingTemplateBot(null)}
        />
      )}
    </TeamWorkspaceShell>
  );
}

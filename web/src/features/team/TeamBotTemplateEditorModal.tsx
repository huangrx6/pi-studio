import { useMemo, useState } from 'react';
import { errorText } from '../../shared/lib/error-text';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import { Select } from '../../shared/ui/Select';
import type {
  TeamBotRoleKind,
  TeamBotTemplateCategoryId,
  TeamBotTemplateInput,
  TeamCapabilityMode,
  TeamEngineInfo,
  TeamEnginePermissionMode,
  TeamIsolationMode,
} from '../../types/team';
import { AgentAvatarGrid } from '../subagents/AgentAvatarGrid';
import { avatarId as resolveAvatar } from '../subagents/role-avatars';
import { ENGINE_META } from './TeamEngineBadge';

const CATEGORY_OPTIONS: { value: TeamBotTemplateCategoryId; label: string }[] = [
  { value: 'lead', label: '统筹调度' },
  { value: 'engineering', label: '代码实现' },
  { value: 'quality', label: '质量审阅' },
  { value: 'research', label: '调研分析' },
  { value: 'custom', label: '自定义' },
];

const ROLE_OPTIONS: { value: TeamBotRoleKind; label: string }[] = [
  { value: 'lead', label: '团队负责人（Lead）' },
  { value: 'worker', label: '执行成员（Worker）' },
  { value: 'reviewer', label: '独立审阅官（Reviewer）' },
  { value: 'researcher', label: '研究员（Researcher）' },
];

const PERMISSION_OPTIONS: { value: TeamEnginePermissionMode; label: string }[] = [
  { value: 'cli_default', label: '按需确认（沿用默认权限）' },
  { value: 'workspace_auto', label: '工作区自动放行' },
  { value: 'full_auto', label: '全自动（免逐条确认）' },
];

export function TeamBotTemplateEditorModal({
  initial,
  mode,
  engines,
  onSave,
  onClose,
}: {
  initial?: Partial<TeamBotTemplateInput> | null;
  mode: 'create' | 'edit' | 'from_bot' | 'clone';
  engines: TeamEngineInfo[];
  onSave: (input: TeamBotTemplateInput) => Promise<void>;
  onClose: () => void;
}) {
  const [compact, setCompact] = useState(mode === 'from_bot');
  const [name, setName] = useState(initial?.name || '');
  const [title, setTitle] = useState(initial?.title || '');
  const [category, setCategory] = useState<TeamBotTemplateCategoryId>(initial?.category || 'engineering');
  const [avatarId, setAvatarId] = useState(
    resolveAvatar(initial?.avatarId),
  );
  const [roleKind, setRoleKind] = useState<TeamBotRoleKind>(initial?.roleKind || 'worker');
  const [engineId, setEngineId] = useState(initial?.engineId || '');
  const [engineModel, setEngineModel] = useState(initial?.engineModel || '');
  const [enginePermissionMode, setEnginePermissionMode] = useState<TeamEnginePermissionMode>(
    initial?.enginePermissionMode || 'cli_default',
  );
  const [capabilityMode, setCapabilityMode] = useState<TeamCapabilityMode>(
    initial?.capabilityMode || 'cli_native',
  );
  const [defaultIsolation, setDefaultIsolation] = useState<TeamIsolationMode>(
    initial?.defaultIsolation || 'worktree',
  );
  const [enableTeamMcp, setEnableTeamMcp] = useState(initial?.enableTeamMcp !== false);
  const [tagsText, setTagsText] = useState((initial?.tags || []).join('，'));
  const [description, setDescription] = useState(initial?.description || '');
  const [instructions, setInstructions] = useState(initial?.instructions || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const engineOptions = useMemo(() => {
    const base = [{ value: '', label: '通用（创建智能体时自动推荐本机可用 CLI）' }];
    for (const e of engines) {
      const label = ENGINE_META[e.id]?.shortName || e.name;
      base.push({
        value: e.id,
        label: e.available ? `${label}（已就绪）` : label,
      });
    }
    return base;
  }, [engines]);

  const dialogTitle = mode === 'edit'
    ? `编辑模板 · ${initial?.name || ''}`
    : mode === 'from_bot'
      ? '保存为智能体模板'
      : mode === 'clone'
        ? '复制定制模板'
        : '新建模板';

  const dialogDesc = mode === 'from_bot'
    ? '已提取该智能体的头像、引擎、权限与角色指令，保存后可在模板库中随时复用。'
    : '配置可复用的角色蓝图，之后可在模板库一键基于此模板创建新的智能体。';

  return (
    <SettingsDialog layout={compact ? 'dialog' : 'page'}
      footerHint={compact && <button type="button" className="settings-outline" disabled={busy}
        onClick={() => setCompact(false)}>完整编辑</button>}
      title={dialogTitle}
      description={dialogDesc}
      action={mode === 'edit' ? '保存修改' : '保存模板'}
      busy={busy}
      loading={false}
      error={error}
      unavailable={!name.trim()}
      onClose={onClose}
      onSubmit={async (dismiss) => {
        setBusy(true);
        setError(null);
        try {
          const parsedTags = tagsText
            .split(/[,，、\s]+/)
            .map((t) => t.trim())
            .filter(Boolean)
            .slice(0, 8);
          await onSave({
            ...(mode === 'edit' && initial?.id ? { id: initial.id } : {}),
            name: name.trim(),
            title: title.trim(),
            category,
            avatarId,
            roleKind,
            engineId,
            engineModel: engineModel.trim(),
            engineReasoning: initial?.engineReasoning,
            enginePermissionMode,
            engineLaunchMode: initial?.engineLaunchMode,
            executionHostId: initial?.executionHostId,
            capabilityMode,
            defaultIsolation,
            enableTeamMcp,
            tags: parsedTags,
            description: description.trim(),
            instructions: instructions.trim(),
          });
          await dismiss(onClose);
        } catch (cause) {
          setBusy(false);
          setError(errorText(cause));
        }
      }}
    >
      <div className="team-bot-form studio-form-sections">
        {compact ? (
          <label className="settings-field">
            <span>模板名称 *</span>
            <input
              value={name}
              maxLength={100}
              placeholder="例如：Rust 性能专家 / OpenCode 全栈模板"
              onChange={(e) => setName(e.target.value)}
            />
          </label>
        ) : <>
          <section className="studio-form-section">
            <div className="studio-form-section-head">
              <h3>基础信息与分类</h3>
            </div>
            <div className="team-form-grid">
              <label className="settings-field">
                <span>模板名称 *</span>
                <input
                  value={name}
                  maxLength={100}
                  placeholder="例如：Rust 性能专家 / OpenCode 全栈模板"
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <label className="settings-field">
                <span>岗位头衔</span>
                <input
                  value={title}
                  maxLength={80}
                  placeholder="例如：高并发后端与基准压测"
                  onChange={(e) => setTitle(e.target.value)}
                />
              </label>
            </div>

            <div className="team-form-grid">
              <div className="settings-field">
                <span>模板分类</span>
                <Select
                  label="模板分类"
                  value={category}
                  options={CATEGORY_OPTIONS}
                  onChange={(value) => setCategory(value as TeamBotTemplateCategoryId)}
                />
              </div>
              <div className="settings-field">
                <span>角色定位</span>
                <Select
                  label="角色定位"
                  value={roleKind}
                  options={ROLE_OPTIONS}
                  onChange={(value) => setRoleKind(value as TeamBotRoleKind)}
                />
              </div>
            </div>

            <label className="settings-field">
              <span>标签（逗号或空格分隔）</span>
              <input
                value={tagsText}
                maxLength={120}
                placeholder="例如：Worktree 隔离，闭环验证，React"
                onChange={(e) => setTagsText(e.target.value)}
              />
            </label>
          </section>

          <section className="studio-form-section">
            <div className="studio-form-section-head">
              <h3>引擎与默认策略</h3>
            </div>
            <div className="team-form-grid">
              <div className="settings-field">
                <span>预设官方 CLI 引擎</span>
                <Select
                  label="预设官方 CLI 引擎"
                  value={engineId}
                  options={engineOptions}
                  onChange={(value) => setEngineId(value)}
                />
              </div>
              <label className="settings-field">
                <span>预设模型（可选）</span>
                <input
                  value={engineModel}
                  maxLength={160}
                  placeholder="例如：opencode-go/deepseek-v4.1-flash 或留空"
                  onChange={(e) => setEngineModel(e.target.value)}
                />
              </label>
            </div>

            <div className="team-form-grid">
              <div className="settings-field">
                <span>默认权限模式</span>
                <Select
                  label="默认权限模式"
                  value={enginePermissionMode}
                  options={PERMISSION_OPTIONS}
                  onChange={(value) => setEnginePermissionMode(value as TeamEnginePermissionMode)}
                />
              </div>
              <div className="settings-field">
                <span>默认工作区隔离</span>
                <Select
                  label="默认工作区隔离"
                  value={defaultIsolation}
                  options={[
                    { value: 'worktree', label: '独立 Git Worktree（推荐）' },
                    { value: 'workspace', label: '共享当前项目工作区' },
                  ]}
                  onChange={(value) => setDefaultIsolation(value as TeamIsolationMode)}
                />
              </div>
            </div>

            <div className="settings-field">
              <span>能力叠加策略</span>
              <Select
                label="能力叠加策略"
                value={capabilityMode}
                options={[
                  { value: 'cli_native', label: '沿用外部 CLI 原生配置' },
                  { value: 'overlay_studio', label: '叠加 Studio 托管 Skill / MCP' },
                ]}
                onChange={(value) => setCapabilityMode(value as TeamCapabilityMode)}
              />
            </div>

            <label className="team-checkbox-row">
              <input
                type="checkbox"
                checked={enableTeamMcp}
                onChange={(e) => setEnableTeamMcp(e.target.checked)}
              />
              <span>默认启用本地 Team MCP 协作桥接（允许智能体求助、提交 DAG 计划与交接）</span>
            </label>
          </section>

          <section className="studio-form-section">
            <div className="studio-form-section-head"><h3>默认头像</h3></div>
            <AgentAvatarGrid label="选择模板默认头像" value={avatarId} onChange={setAvatarId} />
          </section>

          <section className="studio-form-section">
            <div className="studio-form-section-head">
              <h3>简介与角色指令</h3>
            </div>
            <label className="settings-field">
              <span>模板简介</span>
              <textarea
                rows={2}
                value={description}
                maxLength={600}
                placeholder="一句话说明这个岗位模板擅长什么任务与交付标准…"
                onChange={(e) => setDescription(e.target.value)}
              />
            </label>

            <label className="settings-field">
              <span>默认角色指令（System Prompt）</span>
              <textarea
                rows={4}
                value={instructions}
                maxLength={12000}
                placeholder="填写编码规范、审阅清单、验证习惯或协作要求…"
                onChange={(e) => setInstructions(e.target.value)}
              />
            </label>
          </section>
        </>}
      </div>
    </SettingsDialog>
  );
}

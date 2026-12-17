import { type ReactNode, memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { avatars } from './role-avatars';
import { AgentAvatarGrid } from './AgentAvatarGrid';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import { isComposingKey } from '../../shared/lib/keyboard-navigation';
import { Select, type SelectOption } from '../../shared/ui/Select';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { useSettingsDraftGuard } from '../../shared/settings/SettingsDraftGuard';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { errorText } from '../../shared/lib/error-text';
import type { ModalDismiss } from '../../shared/ui/useModalDialog';
import type { SubagentProfile, SubagentProfileResources, SubagentRuntimeOverrides } from '../../types/subagent-types';
import { roleThinkingError, RoleRuntimeFields, RoleThinkingField, RoleToolAccess, usesFileTools } from './RoleRuntimeFields';
import { SubagentAvatar } from './SubagentAvatar';
import './styles/subagent-settings.css';
import './styles/subagent-profiles.css';

type Option = { id: string; name: string };
type SelectionMode = 'inherit' | 'picked' | 'none';
function selectionMode(value: string[] | null): SelectionMode {
  return value === null ? 'inherit' : value.length ? 'picked' : 'none';
}

function profileSignature(role: SubagentProfile) {
  const overrides = Object.entries(role.runtimeOverrides).sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify({
    ...role,
    toolProfileId: role.toolProfileId || '',
    permissionProfileId: role.permissionProfileId || '',
    runtimeOverrides: overrides,
  });
}

const RoleIdentity = memo(function RoleIdentity({ value, name, onChange, onNameChange }: {
  value: string; name: string; onChange: (id: string) => void; onNameChange: (name: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const picker = useRef<HTMLDivElement>(null);
  const pickerId = useId();
  useEffect(() => {
    if (open) picker.current?.querySelector<HTMLInputElement>('input:checked')?.focus({ preventScroll: true });
  }, [open]);

  function closePicker() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }
  return <div className="role-identity" onKeyDown={event => {
    if (open && event.key === 'Escape' && !isComposingKey(event.nativeEvent)) {
      event.preventDefault();
      event.stopPropagation();
      closePicker();
    }
  }}>
    <label className="role-field">角色名称<input required maxLength={100} value={name} placeholder="例如，代码审阅"
      onChange={event => onNameChange(event.target.value)} /></label>
    <div className="role-avatar-field">
      <span className="role-field-label">头像</span>
      <button ref={trigger} type="button" className="role-avatar-trigger" aria-expanded={open} aria-describedby={`${pickerId}-current`}
        aria-controls={open ? pickerId : undefined} title={avatars[value]}
        onClick={() => setOpen(prev => !prev)}>
        <SubagentAvatar id={value} /><span>更换头像</span><ChevronDown aria-hidden="true" />
      </button>
      <span id={`${pickerId}-current`} className="sr-only">当前头像：{avatars[value] || '默认头像'}</span>
    </div>
    {open && <div className="role-avatar-picker" id={pickerId} ref={picker}>
      <AgentAvatarGrid label="内置头像" value={value} onChange={onChange} onConfirm={closePicker} />
    </div>}
  </div>;
});
function selectOptions(options: Option[], current: string, inheritedLabel: string): SelectOption[] {
  return [
    { value: '', label: inheritedLabel },
    ...(current && !options.some(row => row.id === current)
      ? [{ value: current, label: current + '（当前不可用）', disabled: true }] : []),
    ...options.map(row => ({ value: row.id, label: row.name })),
  ];
}

function ResourceField({ title, description, mode, value, options, onMode, onChange, disabled = false }: {
  title: string; description?: string; mode: SelectionMode; value: string[] | null; options: Option[];
  onMode: (mode: SelectionMode) => void; onChange: (values: string[]) => void; disabled?: boolean;
}) {
  const [search, setSearch] = useState('');
  const selected = value ?? [];
  const available = new Set(options.map(row => row.id));
  const rows = [...selected.filter(id => !available.has(id)).map(id => ({
    id, name: (id.split('#')[0] || id) + '（当前不可用）',
  })), ...options];
  const filtered = rows.filter(row => row.name.toLowerCase().includes(search.trim().toLowerCase()));
  return <section className="role-editor-block">
    <div className="role-editor-row"><h3>{title}</h3>
      <Select label={title + '范围'} value={disabled ? 'restricted' : mode} disabled={disabled} onChange={next => onMode(next as SelectionMode)}
        options={disabled ? [{ value: 'restricted', label: '限于文件工具' }] : [{ value: 'inherit', label: '继承' }, { value: 'picked', label: '仅使用所选' }, { value: 'none', label: '不使用' }]} />
    </div>
    {description && <p>{description}</p>}
    {!disabled && mode === 'picked' && <div className="role-resource-choices">
      {rows.length > 8 && <input aria-label={'搜索' + title} type="search" placeholder={'搜索' + title} value={search} onChange={event => setSearch(event.target.value)} />}
      <div className="role-resource-list">
        {filtered.map(row => <label key={row.id}><input type="checkbox" checked={selected.includes(row.id)}
          onChange={event => onChange(event.target.checked ? [...selected, row.id] : selected.filter(id => id !== row.id))} />
          <span>{row.name}</span></label>)}
        {!filtered.length && <p>{search ? '没有匹配项' : '当前工作区没有可选资源'}</p>}
      </div>
    </div>}
  </section>;
}

export function SubagentProfileEditor({
  initial,
  cwd,
  onClose,
  onSave,
  identityExtra,
  engineSection,
  externalModelSection,
  executionOptionsSection,
  capabilitySection,
  isBuiltinEngine = true,
  showMcpAndSkills = true,
  mcpSkillsNote,
  executionDirty,
  confirmAutomatic,
  invalidBinding,
  validationError,
  resources: provided,
}: {
  initial: SubagentProfile;
  cwd: string;
  onClose: () => void;
  onSave: (profile: SubagentProfile) => Promise<void>;
  identityExtra?: ReactNode;
  engineSection?: ReactNode;
  externalModelSection?: ReactNode;
  executionOptionsSection?: ReactNode;
  capabilitySection?: ReactNode;
  isBuiltinEngine?: boolean;
  showMcpAndSkills?: boolean;
  mcpSkillsNote?: ReactNode;
  executionDirty?: boolean;
  confirmAutomatic?: boolean;
  invalidBinding?: boolean;
  validationError?: string;
  resources?: SubagentProfileResources | null;
}) {
  const showToast = useSettingsToast();
  const [draft, setDraft] = useState(initial);
  const [mcpMode, setMcpMode] = useState(() => selectionMode(initial.mcpServers));
  const [skillMode, setSkillMode] = useState(() => selectionMode(initial.skills));
  const [loaded, setResources] = useState<SubagentProfileResources | null>(null);
  const resources = provided ?? loaded;
  const [loadError, setLoadError] = useState('');
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const modelFields = useRef<HTMLElement>(null);
  const confirmation = useActionConfirmation('subagent-confirm');
  const fileOnly = isBuiltinEngine && usesFileTools(draft.runtimeOverrides.allowedTools);
  const profile = {
    ...draft,
    mcpServers: mcpMode === 'inherit' ? null : mcpMode === 'none' ? [] : draft.mcpServers,
    skills: skillMode === 'inherit' ? null : skillMode === 'none' ? [] : draft.skills,
  };
  const supportedThinking = resources?.models.find(model => model.id === (draft.model || resources.defaults.defaultModel))?.thinkingLevels;
  const defaultModel = resources?.models.find(model => model.id === resources.defaults.defaultModel)?.name || resources?.defaults.defaultModel;
  const harnessMissing = Boolean(draft.harnessId && resources && !resources.harnesses.some(row => row.id === draft.harnessId));
  const showToolProfiles = isBuiltinEngine && Boolean((resources?.toolProfiles?.length ?? 0) > 0 || draft.toolProfileId);
  const showPermissionProfiles = isBuiltinEngine && Boolean((resources?.permissionProfiles?.length ?? 0) > 0 || draft.permissionProfileId);
  const advancedCustomCount = Number(Boolean(draft.harnessId))
    + (isBuiltinEngine ? Number(Boolean(draft.toolProfileId)) + Number(Boolean(draft.permissionProfileId)) : 0);
  const initialSignature = useMemo(() => profileSignature(initial), [initial]);
  const initialMcpMode = useMemo(() => selectionMode(initial.mcpServers), [initial]);
  const initialSkillMode = useMemo(() => selectionMode(initial.skills), [initial]);
  const dirty = Boolean(executionDirty) || profileSignature(profile) !== initialSignature
    || mcpMode !== initialMcpMode || skillMode !== initialSkillMode;
  useSettingsDraftGuard({ label: '子智能体角色', dirty });
  useEffect(() => {
    if (provided) return;
    let current = true;
    setLoadError('');
    setResources(null);
    window.piApi.subagentProfileResources(cwd).then(result => { if (current) setResources(result); })
      .catch(cause => { if (current) setLoadError(errorText(cause)); });
    return () => { current = false; };
  }, [cwd, retry, provided]);

  const update = useCallback(<K extends keyof SubagentProfile>(field: K, value: SubagentProfile[K]) => {
    setDraft(previous => ({ ...previous, [field]: value }));
  }, []);
  const handleAvatarChange = useCallback((id: string) => update('avatarId', id), [update]);
  const handleNameChange = useCallback((nextName: string) => update('name', nextName), [update]);

  function changeOverride<K extends keyof SubagentRuntimeOverrides>(key: K, value: SubagentRuntimeOverrides[K]) {
    setDraft(previous => {
      const runtimeOverrides = { ...previous.runtimeOverrides };
      if (value === undefined) delete runtimeOverrides[key];
      else runtimeOverrides[key] = value;
      return { ...previous, runtimeOverrides };
    });
    if (key === 'allowedTools' && (value === 'read-only' || value === 'read-write') && mcpMode === 'picked' && !draft.mcpServers?.length) {
      setMcpMode(selectionMode(draft.mcpServers));
    }
  }

  async function persist(dismiss: ModalDismiss) {
    if (busy) return;
    if (!(draft.name.trim() && draft.description.trim())) { showToast('请填写角色名称和职责描述。', 'error'); return; }
    if (validationError) { showToast(validationError, 'error'); return; }
    if (isBuiltinEngine && roleThinkingError(draft.runtimeOverrides, supportedThinking)) {
      modelFields.current?.querySelector<HTMLButtonElement>('.role-thinking-field .pi-select-trigger')?.focus();
      return;
    }
    if (showMcpAndSkills && ((mcpMode === 'picked' && !draft.mcpServers?.length) || (skillMode === 'picked' && !draft.skills?.length))) {
      showToast('请勾选至少一个资源，或将范围设为“不使用”。', 'error'); return;
    }
    setBusy(true);
    try {
      await onSave({ ...profile, toolProfileId: profile.toolProfileId || '', permissionProfileId: profile.permissionProfileId || '' });
      await dismiss(onClose);
    } catch (cause) {
      showToast(errorText(cause), 'error');
      setBusy(false);
    }
  }

  return <><SettingsDialog layout="page" wide className="subagent-form-dialog" title={initial.id ? '编辑智能体' : '新建智能体'} action="保存"
    confirmSave={confirmAutomatic && {
      title: '启用全自动权限？', description: `「${draft.name.trim()}」执行任务时将减少逐项授权。请核对工作区与可用工具。`,
      confirmLabel: '启用并保存',
    }} busy={busy}
    loading={!resources && !loadError} unavailable={!resources || (Boolean(invalidBinding) && !validationError)} error={resources ? null : loadError || null}
    onClose={onClose} onSubmit={dismiss => void persist(dismiss)}
    onRequestClose={async dismiss => {
      if (!dirty || await confirmation.confirm({ title: '放弃未保存的角色更改？', description: '这次编辑还没有保存。', confirmLabel: '放弃更改', tone: 'danger' })) void dismiss(onClose);
    }}
    >
    {!resources && loadError && <button type="button" className="settings-outline" onClick={() => setRetry(value => value + 1)}>重新读取资源</button>}
    {resources && <div className="subagent-form role-editor">
      <section className="role-identity-section" aria-label="身份与职责">
        <RoleIdentity value={draft.avatarId} name={draft.name} onChange={handleAvatarChange}
          onNameChange={handleNameChange} />
        {identityExtra}
        <label className="role-field">职责描述<input required maxLength={500} value={draft.description} placeholder="描述适合交给这个角色的任务"
          onChange={event => update('description', event.target.value)} /></label>
        <label className="role-field">角色指令<textarea rows={3} maxLength={16000} value={draft.instructions} placeholder="说明工作方式和期望的输出"
          onChange={event => update('instructions', event.target.value)} /></label>
      </section>

      <section ref={modelFields} className="role-execution-section" aria-label="执行引擎与模型">
        {engineSection}
        {isBuiltinEngine ? (
          <div className="role-model-row">
            <div className="role-field"><span>模型</span><Select label="角色模型" value={draft.model}
              options={selectOptions([{ id: 'parent', name: '跟随父智能体' }, ...resources.models], draft.model,
                defaultModel ? '跟随运行默认值 · ' + defaultModel : '跟随运行默认值')} onChange={value => update('model', value)} /></div>
            <RoleThinkingField overrides={draft.runtimeOverrides} defaults={resources.defaults} supportedThinking={supportedThinking} onChange={changeOverride} />
          </div>
        ) : (
          <div className="role-external-model-wrap">
            {externalModelSection}
            <p className="role-scope-note">在对话内通过 # 委派为子智能体时，自动使用 Weave 默认模型与推理配置。</p>
          </div>
        )}
      </section>

      <section className="role-resources" aria-label="权限与能力">
        {executionOptionsSection && <div className="role-resources-top">{executionOptionsSection}</div>}
        {capabilitySection && <div className="role-resources-top">{capabilitySection}</div>}
        {isBuiltinEngine && (
          <RoleToolAccess access={draft.runtimeOverrides.allowedTools} common={resources.defaults.allowedTools} tools={resources.tools}
            onChange={value => changeOverride('allowedTools', value)} />
        )}
        {showMcpAndSkills ? (
          <>
            <ResourceField title="MCP 服务" disabled={fileOnly} description={fileOnly ? '文件工具模式下暂停 MCP。' : undefined}
              mode={mcpMode} value={draft.mcpServers} options={resources.mcpServers.map(name => ({ id: name, name }))}
              onMode={setMcpMode} onChange={value => update('mcpServers', value)} />
            <ResourceField title="技能"
              mode={skillMode} value={draft.skills} options={resources.skills} onMode={setSkillMode} onChange={value => update('skills', value)} />
          </>
        ) : mcpSkillsNote ? (
          <p className="role-resources-note">{mcpSkillsNote}</p>
        ) : null}
      </section>

      <RoleRuntimeFields
        overrides={draft.runtimeOverrides}
        defaults={resources.defaults}
        onChange={changeOverride}
        isBuiltinEngine={isBuiltinEngine}
        customCount={advancedCustomCount}
      >
        <div className="role-editor-row role-runtime-wide-field">
          <span>提示词方案</span>
          <Select label="角色提示词方案" value={draft.harnessId}
            options={selectOptions(resources.harnesses, draft.harnessId, '跟随当前工作区')}
            onChange={value => update('harnessId', value)} />
          {harnessMissing && (
            <div className="role-missing-hint">
              <span>原方案已不存在，建议切回默认。</span>
              <button type="button" className="settings-text-button" onClick={() => update('harnessId', '')}>恢复跟随当前工作区</button>
            </div>
          )}
          {!isBuiltinEngine && !harnessMissing && (
            <p>外部引擎仅在所选方案包含「附加指令」时将其注入到任务提示词中。</p>
          )}
        </div>
        {showToolProfiles && (
          <div className="role-editor-row role-runtime-wide-field">
            <span>工具方案（仅 Weave）</span>
            <Select label="角色工具方案" value={draft.toolProfileId || ''}
              options={selectOptions(resources.toolProfiles || [], draft.toolProfileId || '', '跟随父智能体')}
              onChange={value => update('toolProfileId', value || undefined)} />
          </div>
        )}
        {showPermissionProfiles && (
          <div className="role-editor-row role-runtime-wide-field">
            <span>权限方案（仅 Weave）</span>
            <Select label="角色权限方案" value={draft.permissionProfileId || ''}
              options={selectOptions(resources.permissionProfiles || [], draft.permissionProfileId || '', '跟随当前工作区')}
              onChange={value => update('permissionProfileId', value || undefined)} />
            <p>用于精细命令/工具策略；当上方权限预设为「全自动」时将优先自动放行。</p>
          </div>
        )}
      </RoleRuntimeFields>
    </div>}
  </SettingsDialog>{confirmation.dialog}</>;
}

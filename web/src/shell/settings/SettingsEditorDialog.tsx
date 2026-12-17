import { useEffect, useRef, useState, type ComponentProps, type Dispatch, type SetStateAction } from 'react';
import { Check, Folder, Image as ImageIcon, Sparkles } from 'lucide-react';
import type { ConcreteThinkingLevel } from '../../types/model-types';
import { concreteThinkingLevels, thinkingLabels } from '../../types/model-types';
import { emptyCustomModelConfig, type MediaModelCandidate } from '../../features/models/model-settings-types';
import { ModelPricingFields } from '../../features/models/ModelPricingFields';
import { ProviderEditorFields } from '../../features/models/ProviderEditorFields';
import { McpEditorFields, type McpEditorOAuth } from '../../features/mcp/McpEditorFields';
import { Select, type SelectOption } from '../../shared/ui/Select';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import type { ModalDismiss } from '../../shared/ui/useModalDialog';
import { InfoHint } from '../../shared/ui/InfoHint';
import {
  tokenInputAsInteger,
  tokenUnitOptions,
  type TokenField,
  type TokenUnit,
} from '../../shared/lib/token-units';
import type { McpTestResult, SettingsEditor, SettingsSnapshot } from '../layout/app-types';

type ProviderDraft = ComponentProps<typeof ProviderEditorFields>['draft'];
type McpDraft = ComponentProps<typeof McpEditorFields>['draft'];
type TokenUnits = Record<TokenField, TokenUnit>;
type CustomModelDraft = ReturnType<typeof emptyCustomModelConfig>;

function ThinkingDiscovery({ draft, update }: {
  draft: CustomModelDraft;
  update: Dispatch<SetStateAction<CustomModelDraft>>;
}) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const { modelId, providerId, thinkingSource, thinkingLevels } = draft;
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  async function identify() {
    setBusy(true);
    setNotice('');
    try {
      const result = await window.piApi.discoverProviderModels(providerId);
      if (!active.current) return;
      const item = result.models.find(m => m.id === modelId.trim());
      if (!item || item.thinkingSource === 'unknown') {
        setNotice('接口未返回档位，保存时将匹配模型目录。');
        return;
      }
      update(current => ({
        ...current,
        reasoning: item.reasoning,
        thinkingSource: item.thinkingSource ?? 'auto',
        thinkingLevels: item.thinkingLevels,
      }));
    } catch {
      if (active.current) setNotice('暂时无法读取来源，原有选择已保留。');
    } finally {
      if (active.current) setBusy(false);
    }
  }

  const source = thinkingSource === 'provider' ? '来源接口' : thinkingSource === 'catalog' ? '模型目录'
    : thinkingSource === 'imported' ? '已导入' : '自动识别';
  return <div className="model-thinking-levels-head" role="status">
    <span>{notice || (thinkingLevels.length
      ? source + ' · ' + thinkingLevels.map(level => thinkingLabels[level]).join(' / ')
      : thinkingSource === 'provider' || thinkingSource === 'catalog' ? source + ' · 不支持调节'
      : '保存时匹配模型目录，未声明档位时使用模型默认值。')}</span>
    <button type="button" className="settings-text-button" disabled={busy || !modelId.trim()} onClick={() => void identify()}>
      {busy ? '识别中…' : '从来源识别'}
    </button>
  </div>;
}

type SettingsEditorDialogProps = {
  editor: SettingsEditor;
  editorError: string | null;
  editorLoading: boolean;
  editorSaving: boolean;
  editorCommitted: boolean;
  editorUnavailable: boolean;
  editorRequestId: number;
  settingsData: SettingsSnapshot | null;
  mediaCandidates: MediaModelCandidate[];
  providerDraft: ProviderDraft;
  setProviderDraft: Dispatch<SetStateAction<ProviderDraft>>;
  apiTypeOptions: SelectOption[];
  customModel: CustomModelDraft;
  setCustomModel: Dispatch<SetStateAction<CustomModelDraft>>;
  tokenUnits: TokenUnits;
  changeTokenUnit: (field: TokenField, unit: TokenUnit) => void;
  toggleModelReasoning: (enabled: boolean) => void;
  toggleModelThinkingLevel: (level: ConcreteThinkingLevel) => void;
  mcpDraft: McpDraft;
  setMcpDraft: Dispatch<SetStateAction<McpDraft>>;
  mcpTesting: boolean;
  mcpTestResult: McpTestResult | null;
  testCurrentMcp: () => Promise<void>;
  mcpOAuth?: McpEditorOAuth | null;
  resourceScope: 'user' | 'project';
  setResourceScope: (scope: 'user' | 'project') => void;
  skillWorkspace: string;
  setSkillWorkspace: (workspace: string) => void;
  workspaces: Array<{ cwd: string; name: string }>;
  skillWorkspaceOptions: Array<{ value: string; label: string; description?: string; title?: string }>;
  onClose: (dismiss?: ModalDismiss) => void;
  onRetryLoad: () => void;
  onSubmit: (dismiss: ModalDismiss) => void;
};

export function SettingsEditorDialog({
  editor,
  editorError,
  editorLoading,
  editorSaving,
  editorCommitted,
  editorUnavailable,
  editorRequestId,
  settingsData,
  providerDraft,
  mediaCandidates,
  setProviderDraft,
  apiTypeOptions,
  customModel,
  setCustomModel,
  tokenUnits,
  changeTokenUnit,
  toggleModelReasoning,
  toggleModelThinkingLevel,
  mcpDraft,
  setMcpDraft,
  mcpTesting,
  mcpTestResult,
  testCurrentMcp,
  mcpOAuth,
  resourceScope,
  setResourceScope,
  skillWorkspace,
  setSkillWorkspace,
  workspaces,
  skillWorkspaceOptions,
  onClose,
  onRetryLoad,
  onSubmit,
}: SettingsEditorDialogProps) {
  const showToast = useSettingsToast();
  const modelSource = settingsData?.providers.find(provider => provider.id === customModel.providerId);
  const automatic = customModel.thinkingSource !== 'manual';
  const manualDraft = useRef<{ requestId: number; modelId: string; reasoning: boolean; levels: CustomModelDraft['thinkingLevels'] } | null>(null);
  function toggleAutomatic(enabled: boolean) {
    const { modelId, reasoning, thinkingLevels } = customModel;
    if (enabled) {
      manualDraft.current = { requestId: editorRequestId, modelId, reasoning, levels: thinkingLevels };
      setCustomModel({ ...customModel, thinkingSource: 'auto', reasoning: false, thinkingLevels: [] });
    } else {
      const saved = manualDraft.current;
      setCustomModel({
        ...customModel, thinkingSource: 'manual',
        ...(saved?.requestId === editorRequestId && saved.modelId === modelId
          ? { reasoning: saved.reasoning, thinkingLevels: saved.levels } : {}),
      });
    }
  }
  useEffect(() => {
    if (editorError && !editorUnavailable) showToast(editorError, 'error');
  }, [editorError, editorUnavailable, showToast]);
  const [advancedRequest, setAdvancedRequest] = useState<typeof editorRequestId | null>(null);
  const quick = editor.kind === 'provider' && !editor.editId && advancedRequest !== editorRequestId;
  const isPluginResourceForm = editor.kind === 'mcp' || editor.kind === 'skill';
  const stdio = mcpDraft.transport === 'stdio';
  const connection = editor.kind === 'provider'
    ? JSON.stringify([providerDraft.api, providerDraft.baseUrl, providerDraft.modelsUrl])
    : editor.kind === 'mcp'
      ? JSON.stringify([mcpDraft.transport, ...(stdio ? [mcpDraft.command, mcpDraft.args, mcpDraft.cwd] : [mcpDraft.url]),
          mcpDraft.exposure, mcpDraft.toolExposure])
      : '';
  const initialConnection = useRef<{ request: number; value: string } | null>(null);
  useEffect(() => {
    if (editorLoading || editorUnavailable) initialConnection.current = null;
    else if (initialConnection.current?.request !== editorRequestId) {
      initialConnection.current = { request: editorRequestId, value: connection };
    }
  }, [editorRequestId, editorLoading, editorUnavailable, connection]);
  const changedConnection = !!editor.editId && initialConnection.current?.request === editorRequestId
    && initialConnection.current.value !== connection;
  const clearCredentials = stdio ? mcpDraft.clearEnv : mcpDraft.clearHeaders;
  const replaceCredentials = !!editor.editId && /^[^=\n]+=[ \t]*\S/m.test(stdio ? mcpDraft.env : mcpDraft.headers);
  const confirmSave = () => {
    if (editorCommitted || editorUnavailable) return false;
    if (editor.kind === 'provider' && editor.editId && (changedConnection || providerDraft.apiKey)) {
      return { title: '更改模型连接？', description: '此来源的模型将使用新的连接配置，请核对服务地址和凭据。', confirmLabel: '更新连接' };
    }
    if (editor.kind !== 'mcp') return false;
    const name = mcpDraft.name.trim() || '外部工具';
    if (editor.editId && clearCredentials) {
      return { title: '清除已保存的连接信息？', description: '将移除「' + name + '」的全部' + (stdio ? '环境变量' : '请求头') + '，之后可能需要重新配置。', confirmLabel: '清除并保存' };
    }
    if (changedConnection || replaceCredentials || (!editor.editId && stdio)) {
      return { title: '应用「' + name + '」的连接配置？', description: stdio
        ? '连接时将在本机运行指定的命令。请核对命令、环境变量和工具访问范围。'
        : '连接时将使用配置的地址和请求头。请核对目标服务和工具访问范围。', confirmLabel: '应用配置' };
    }
    return false;
  };
  return <SettingsDialog
    layout={editor.kind === 'skill' || quick ? 'dialog' : 'page'}
    autoFocusFirstField={!(editor.kind === 'provider' && !editor.editId)}
    focusOnExpand='details[aria-label="来源计费"] > summary'
    footerHint={quick && <button type="button" className="settings-outline" disabled={editorSaving || editorCommitted}
      onClick={() => setAdvancedRequest(editorRequestId)}>计费、额度与高级设置</button>}
    wide={editor.kind === 'model' || editor.kind === 'mcp' || (editor.kind === 'provider' && !editor.editId)}
    className={isPluginResourceForm ? 'plugin-form-dialog' : ''}
    title={editor.kind === 'provider' ? editor.editId ? '编辑模型来源' : '添加模型来源' : editor.kind === 'model' ? editor.editId ? (customModel.origin === 'builtin' ? '调整内置模型' : '编辑模型') : '添加模型' : editor.kind === 'mcp' ? editor.editId ? '编辑外部工具' : '添加外部工具' : '添加技能'}
    action={editorCommitted ? '重试刷新' : editor.editId && editorUnavailable ? '重新读取' : editor.kind === 'skill' ? '选择文件夹并添加' : editor.editId ? '保存更改' : '添加'}
    closeLabel={editorCommitted ? '关闭' : '取消'}
    busy={editorSaving}
    busyAction={editorCommitted ? '正在刷新…' : '正在保存…'}
    fieldsDisabled={editorCommitted || Boolean(editor.editId && editorUnavailable)}
    loading={editorLoading}
    unavailable={Boolean(!editor.editId && editorUnavailable)}
    error={editorUnavailable ? editorError : null}
    confirmSave={confirmSave()}
    onClose={onClose}
    onRequestClose={onClose}
    onSubmit={dismiss => {
      if (editor.editId && editorUnavailable) onRetryLoad();
      else onSubmit(dismiss);
    }}
  >
    {editor.kind === 'provider' && <ProviderEditorFields
      key={editorRequestId}
      quick={quick}
      draft={providerDraft}
      mediaCandidates={mediaCandidates}
      existingProviderIds={(settingsData?.providers ?? []).map((provider) => provider.id)}
      setDraft={setProviderDraft}
      editing={Boolean(editor.editId)}
      apiTypeOptions={apiTypeOptions}
      settingsBusy={editorSaving || editorCommitted || editorUnavailable}
    />}
    {editor.kind === 'model' && <div className="settings-form-sections model-editor-form">
      <section className="settings-form-section" aria-label="模型信息">
        <h3>模型信息</h3>
        <div className="settings-form-grid">
          <div className="settings-field field-wide">
            <span className="settings-field-heading"><span>模型来源</span>{customModel.origin === 'builtin' && <InfoHint label="这是 Pi 内置模型。保存会为当前来源建立参数覆盖，不会替换同一来源的其他内置模型。" />}</span>
            <Select label="模型来源" disabled value={customModel.providerId} onChange={() => {}} options={(settingsData?.providers ?? []).filter((provider) => provider.id === customModel.providerId).map((provider) => ({ value: provider.id, label: `${provider.name} · ${provider.id}` }))} />
          </div>
          <label>模型 ID<input autoFocus required disabled={Boolean(editor.editId)} value={customModel.modelId} onChange={(event) => setCustomModel({ ...customModel, modelId: event.target.value, ...(automatic ? { thinkingSource: 'auto', reasoning: false, thinkingLevels: [] } : {}) })} placeholder="model-id" /></label>
          <label>显示名称<input value={customModel.name} onChange={(event) => setCustomModel({ ...customModel, name: event.target.value })} placeholder="可选，默认使用模型 ID" /></label>
        </div>
      </section>
      <section className="settings-form-section" aria-label="容量限制">
        <h3>容量限制</h3>
        <div className="settings-form-grid">
          <div className="model-token-field">
            <label htmlFor="model-context-window">上下文长度</label>
            <div className="model-token-input">
              <input
                id="model-context-window"
                aria-label="上下文长度"
                type="number"
                inputMode="decimal"
                min={tokenUnits.contextWindow === 'tokens' ? '1' : '0.000001'}
                step={tokenUnits.contextWindow === 'tokens' ? '1' : 'any'}
                value={customModel.contextWindow}
                onChange={(event) => setCustomModel({ ...customModel, contextWindow: event.target.value })}
                placeholder="接口与模型目录未提供"
              />
              <Select
                label="上下文长度单位"
                value={tokenUnits.contextWindow}
                onChange={(value) => changeTokenUnit('contextWindow', value as TokenUnit)}
                options={tokenUnitOptions}
              />
            </div>
            {tokenInputAsInteger(String(customModel.contextWindow), tokenUnits.contextWindow)
              ? <small className="model-token-exact">{tokenInputAsInteger(String(customModel.contextWindow), tokenUnits.contextWindow)?.toLocaleString()} tokens</small>
              : null}
          </div>
          <div className="model-token-field">
            <label htmlFor="model-max-tokens">最大输出</label>
            <div className="model-token-input">
              <input
                id="model-max-tokens"
                aria-label="最大输出"
                type="number"
                inputMode="decimal"
                min={tokenUnits.maxTokens === 'tokens' ? '1' : '0.000001'}
                step={tokenUnits.maxTokens === 'tokens' ? '1' : 'any'}
                value={customModel.maxTokens}
                onChange={(event) => setCustomModel({ ...customModel, maxTokens: event.target.value })}
                placeholder="接口与模型目录未提供"
              />
              <Select
                label="最大输出单位"
                value={tokenUnits.maxTokens}
                onChange={(value) => changeTokenUnit('maxTokens', value as TokenUnit)}
                options={tokenUnitOptions}
              />
            </div>
            {tokenInputAsInteger(String(customModel.maxTokens), tokenUnits.maxTokens)
              ? <small className="model-token-exact">{tokenInputAsInteger(String(customModel.maxTokens), tokenUnits.maxTokens)?.toLocaleString()} tokens</small>
              : null}
          </div>
        </div>
      </section>
      <section className="settings-form-section" aria-label="输入与推理">
        <h3>输入与推理</h3>
        <div className="model-capability-options" role="group" aria-label="模型能力">
          <label className={customModel.supportsImages ? 'is-selected' : ''}><input type="checkbox" checked={customModel.supportsImages} onChange={(event) => setCustomModel({ ...customModel, supportsImages: event.target.checked })} /><span><strong>图片输入</strong></span><ImageIcon /></label>
          <label className={automatic ? 'is-selected' : ''}>
            <input type="checkbox" checked={automatic} onChange={event => toggleAutomatic(event.target.checked)} />
            <span><strong>自动识别思考档位</strong></span><Sparkles />
          </label>
        </div>
        {automatic ? <ThinkingDiscovery key={editorRequestId + customModel.modelId} draft={customModel} update={setCustomModel} />
          : <label className="model-reasoning-toggle"><input type="checkbox" checked={customModel.reasoning}
              onChange={event => toggleModelReasoning(event.target.checked)} />支持调节思考强度</label>}
        {!automatic && customModel.reasoning && <div className="model-thinking-levels field-wide">
          <div className="model-thinking-levels-head">
            <div><strong>可用推理等级 <InfoHint label="手动设置会覆盖自动识别的档位。请只勾选模型实际接受的强度。" /></strong></div>
            <small>{customModel.thinkingLevels.length} / {concreteThinkingLevels.length}</small>
          </div>
          <div className="model-thinking-level-options" role="group" aria-label="可用推理等级">
            {concreteThinkingLevels.map((level) => {
              const selected = customModel.thinkingLevels.includes(level);
              return <button
                type="button"
                key={level}
                className={selected ? 'is-selected' : ''}
                role="checkbox"
                aria-checked={selected}
                onClick={() => toggleModelThinkingLevel(level)}
              >
                <span>{selected && <Check aria-hidden="true" />}</span>
                {thinkingLabels[level]}
              </button>;
            })}
          </div>
        </div>}
      </section>
      <section className="settings-form-section" aria-label="计费单价">
        <h3>模型计费</h3>
        <div className="settings-form-grid">
          <ModelPricingFields draft={customModel.pricing}
            sourceMode={modelSource?.billingMode} sourceMultiplier={modelSource?.pricingMultiplier}
            disabled={editorSaving || editorCommitted || editorUnavailable}
            onChange={change => setCustomModel(current => ({ ...current, pricing: { ...current.pricing, ...change } }))} />
        </div>
      </section>
    </div>}
    {editor.kind === 'mcp' && <McpEditorFields
      key={editorRequestId}
      draft={mcpDraft}
      setDraft={setMcpDraft}
      editing={Boolean(editor.editId)}
      mcpTesting={mcpTesting}
      settingsBusy={editorSaving || editorCommitted || editorUnavailable}
      testCurrentMcp={testCurrentMcp}
      testResult={mcpTestResult}
      oauth={mcpOAuth}
    />}
    {editor.kind === 'skill' && <div className="plugin-flat-form skill-import-form">
      <div className="skill-import-scope-row">
        <div className="skill-import-scope-copy">
          <span className="field-label-row">
            <span className="skill-import-label">生效范围</span>
            <InfoHint label={`全局技能写入 Weave 应用数据目录；项目技能写入所选工作区的 ${window.piApi.projectDataDir || '.weave'}/skills。待导入目录必须直接包含 SKILL.md。`} />
          </span>
          <p>{resourceScope === 'user' ? '所有工作区共享，安装后立即可用。' : '仅在所选工作区生效，安装后需信任。'}</p>
        </div>
        <div className="settings-segments skill-import-segments" role="radiogroup" aria-label="技能生效范围">
          <label>
            <input type="radio" name="scope" checked={resourceScope === 'user'} onChange={() => setResourceScope('user')} />
            全局
          </label>
          <label>
            <input
              type="radio"
              name="scope"
              disabled={workspaces.length === 0}
              checked={resourceScope === 'project'}
              onChange={() => {
                setResourceScope('project');
                if (!skillWorkspace) setSkillWorkspace(workspaces[0]?.cwd || '');
              }}
            />
            项目
          </label>
        </div>
      </div>
      {resourceScope === 'project' && <div className="plugin-flat-section skill-import-workspace">
        <span className="skill-import-label">目标工作区</span>
        <Select
          label="项目技能工作区"
          value={skillWorkspace}
          options={skillWorkspaceOptions}
          placeholder={workspaces.length > 0 ? '选择工作区' : '还没有工作区'}
          disabled={workspaces.length === 0}
          leadingIcon={<Folder />}
          onChange={setSkillWorkspace}
        />
      </div>}
    </div>}
  </SettingsDialog>;
}

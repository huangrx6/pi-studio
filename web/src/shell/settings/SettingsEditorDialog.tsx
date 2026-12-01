import { useEffect, type ComponentProps, type Dispatch, type SetStateAction } from 'react';
import { Check, Folder, Image as ImageIcon, Sparkles } from 'lucide-react';
import type { ConcreteThinkingLevel } from '../../types/model-types';
import { concreteThinkingLevels, thinkingLabels } from '../../types/model-types';
import { emptyCustomModelConfig, type MediaModelCandidate } from '../../features/models/model-settings-types';
import { quotaExtensionAvailable } from '../../types/provider-quota';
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
  useEffect(() => {
    if (editorError && !editorUnavailable) showToast(editorError, 'error');
  }, [editorError, editorUnavailable, showToast]);
  const isPluginResourceForm = editor.kind === 'mcp' || editor.kind === 'skill';
  return <SettingsDialog
    wide={editor.kind === 'mcp' || (editor.kind === 'provider' && !editor.editId)}
    className={isPluginResourceForm ? 'plugin-form-dialog' : ''}
    title={editor.kind === 'provider' ? editor.editId ? '编辑模型来源' : '添加模型来源' : editor.kind === 'model' ? editor.editId ? (customModel.origin === 'builtin' ? '调整内置模型' : '编辑模型') : '添加模型' : editor.kind === 'mcp' ? editor.editId ? '编辑 MCP 服务器' : '添加 MCP 服务器' : '添加技能'}
    action={editorCommitted ? '重试刷新' : editor.editId && editorUnavailable ? '重新读取' : editor.kind === 'skill' ? '选择文件夹并添加' : editor.editId ? '保存更改' : '添加'}
    closeLabel={editorCommitted ? '关闭' : '取消'}
    busy={editorSaving}
    busyAction={editorCommitted ? '正在刷新…' : '正在保存…'}
    fieldsDisabled={editorCommitted || Boolean(editor.editId && editorUnavailable)}
    loading={editorLoading}
    unavailable={Boolean(!editor.editId && editorUnavailable)}
    error={editorUnavailable ? editorError : null}
    confirmSave={editorCommitted || Boolean(editor.editId && editorUnavailable) || editor.kind === 'skill' ? false : undefined}
    onClose={onClose}
    onRequestClose={onClose}
    onSubmit={dismiss => {
      if (editor.editId && editorUnavailable) onRetryLoad();
      else onSubmit(dismiss);
    }}
  >
    {editor.kind === 'provider' && <ProviderEditorFields
      key={editorRequestId}
      quotaAvailable={quotaExtensionAvailable(settingsData?.extensions)}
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
          <label>模型 ID<input autoFocus required disabled={Boolean(editor.editId)} value={customModel.modelId} onChange={(event) => setCustomModel({ ...customModel, modelId: event.target.value })} placeholder="model-id" /></label>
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
          <label className={customModel.reasoning ? 'is-selected' : ''}><input type="checkbox" checked={customModel.reasoning} onChange={(event) => toggleModelReasoning(event.target.checked)} /><span><strong>推理模型</strong></span><Sparkles /></label>
        </div>
        {customModel.reasoning && <div className="model-thinking-levels field-wide">
          <div className="model-thinking-levels-head">
            <div><strong>可用推理等级 <InfoHint label="只勾选模型实际接受的强度；请求参数由对应的 Pi Provider 适配。模型目录没有声明时会尝试 models.dev、Pi 官方目录，最后回退到 Off–High。" /></strong></div>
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
        <h3>计费单价 <InfoHint label="留空或选择「继承来源/目录」时自动使用官方目录、models.dev 或供应商倍率；国内或私有模型可按 USD 或 CNY 填写每百万 Token 单价。" /></h3>
        <div className="settings-form-grid">
          <div className="settings-field">
            <span>计费模式</span>
            <Select
              label="模型计费模式"
              value={customModel.pricingMode}
              onChange={(value) => setCustomModel({ ...customModel, pricingMode: value as typeof customModel.pricingMode })}
              options={[
                { value: 'inherit', label: '继承来源 / 目录自动匹配' },
                { value: 'auto', label: '自定义按量单价' },
                { value: 'plan', label: '套餐 / 订阅内' },
                { value: 'free', label: '免费 / 本地' },
              ]}
            />
          </div>
          {customModel.pricingMode === 'auto' && (
            <div className="settings-field">
              <span>单价币种（每百万 Token）</span>
              <Select
                label="模型单价币种"
                value={customModel.pricingCurrency}
                onChange={(value) => setCustomModel({ ...customModel, pricingCurrency: value as 'USD' | 'CNY' })}
                options={[
                  { value: 'USD', label: '美元 ($ / 1M)' },
                  { value: 'CNY', label: '人民币 (¥ / 1M)' },
                ]}
              />
            </div>
          )}
          {customModel.pricingMode === 'auto' && <>
            <label>输入单价<input type="number" step="any" min="0" placeholder="0" value={customModel.pricingInput} onChange={(e) => setCustomModel({ ...customModel, pricingInput: e.target.value })} /></label>
            <label>输出单价<input type="number" step="any" min="0" placeholder="0" value={customModel.pricingOutput} onChange={(e) => setCustomModel({ ...customModel, pricingOutput: e.target.value })} /></label>
            <label>缓存读取单价<input type="number" step="any" min="0" placeholder="0" value={customModel.pricingCacheRead} onChange={(e) => setCustomModel({ ...customModel, pricingCacheRead: e.target.value })} /></label>
            <label>缓存写入单价<input type="number" step="any" min="0" placeholder="0" value={customModel.pricingCacheWrite} onChange={(e) => setCustomModel({ ...customModel, pricingCacheWrite: e.target.value })} /></label>
          </>}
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
            <InfoHint label="全局技能写入 Studio 应用数据目录；项目技能写入所选工作区的 .pi-studio/skills。待导入目录必须直接包含 SKILL.md。" />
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

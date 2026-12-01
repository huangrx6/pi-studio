import { Accordion } from '../../shared/ui/Accordion';
import { useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { Search } from 'lucide-react';
import { InfoHint } from '../../shared/ui/InfoHint';
import { Select, type SelectOption } from '../../shared/ui/Select';
import { ProviderIcon } from './ProviderIcon';
import { ProviderQuotaFields } from './ProviderQuotaFields';
import { ProviderMediaFields } from './ProviderMediaFields';
import {
  PROVIDER_PRESETS,
  PROVIDER_PRESET_GROUPS,
  findProviderPreset,
  isLocalProviderBaseUrl,
  nextAvailableProviderId,
  type ProviderPreset,
  type ProviderPresetGroup,
} from './provider-presets';
import type { MediaModelCandidate, ProviderMediaModels } from './model-settings-types';
import type { ProviderQuotaConfig } from '../../types/provider-quota';
import type { BillingMode, UsageCurrency } from '../../types/usage-types';
import './styles/provider-editor.css';

export type ProviderEditorDraft = {
  providerId: string;
  name: string;
  baseUrl: string;
  api: string;
  apiKey: string;
  icon: string;
  modelsUrl: string;
  quota: ProviderQuotaConfig;
  mediaModels: ProviderMediaModels;
  billingMode: BillingMode;
  pricingMultiplier: string;
  pricingCurrency: UsageCurrency | '';
  allowInferredPricing: boolean;
};

const BILLING_MODE_OPTIONS: SelectOption[] = [
  { value: 'auto', label: '按量计费（自动匹配目录价）' },
  { value: 'plan', label: '套餐 / 订阅制（计入额度）' },
  { value: 'free', label: '免费 / 本地部署' },
];

const CURRENCY_OPTIONS: SelectOption[] = [
  { value: '', label: '自动识别' },
  { value: 'USD', label: '美元 (USD)' },
  { value: 'CNY', label: '人民币 (CNY)' },
];

function presetBadge(preset: ProviderPreset): string {
  if (preset.billingMode === 'free') return '本地 / 免费';
  if (preset.billingMode === 'plan') return '套餐制';
  if (preset.pricingCurrency === 'CNY') return 'CNY';
  if (preset.pricingCurrency === 'USD') return 'USD';
  return '自定义';
}

export function ProviderEditorFields({
  draft,
  setDraft,
  editing,
  quotaAvailable,
  apiTypeOptions,
  mediaCandidates,
  existingProviderIds = [],
  inline = false,
  includeQuota = true,
  settingsBusy = false,
}: {
  draft: ProviderEditorDraft;
  setDraft: Dispatch<SetStateAction<ProviderEditorDraft>>;
  editing: boolean;
  quotaAvailable: boolean;
  apiTypeOptions: SelectOption[];
  mediaCandidates: MediaModelCandidate[];
  existingProviderIds?: string[];
  inline?: boolean;
  includeQuota?: boolean;
  settingsBusy?: boolean;
}) {
  const configured = Boolean(draft.modelsUrl || draft.icon);
  const billingConfigured = Boolean(
    draft.billingMode !== 'auto'
    || (draft.pricingMultiplier && draft.pricingMultiplier !== '1')
    || draft.pricingCurrency
    || !draft.allowInferredPricing,
  );
  const [advancedOpen, setAdvancedOpen] = useState(configured);
  const [billingOpen, setBillingOpen] = useState(billingConfigured || inline);
  const [selectedPresetId, setSelectedPresetId] = useState<string>('');
  const [presetGroup, setPresetGroup] = useState<'all' | ProviderPresetGroup>('all');
  const [presetQuery, setPresetQuery] = useState('');
  const apiKeyInputRef = useRef<HTMLInputElement>(null);
  const baseUrlInputRef = useRef<HTMLInputElement>(null);

  const presetsList: readonly ProviderPreset[] = Array.isArray(PROVIDER_PRESETS) ? PROVIDER_PRESETS : [];
  const presetGroupsList = Array.isArray(PROVIDER_PRESET_GROUPS) ? PROVIDER_PRESET_GROUPS : [];
  const activePreset: ProviderPreset | undefined = selectedPresetId
    ? presetsList.find((preset) => preset.id === selectedPresetId)
    : (typeof findProviderPreset === 'function' ? findProviderPreset(draft.providerId) : undefined);

  const needle = presetQuery.trim().toLocaleLowerCase();
  const filteredPresets = presetsList.filter((preset) => {
    if (presetGroup !== 'all' && preset.group !== presetGroup) return false;
    if (!needle) return true;
    const haystack = [
      preset.id,
      preset.name,
      preset.shortName || '',
      preset.description,
      ...(preset.keywords || []),
    ].join(' ').toLocaleLowerCase();
    return haystack.includes(needle);
  });

  const update = (key: 'providerId' | 'name' | 'baseUrl' | 'api' | 'apiKey' | 'icon' | 'modelsUrl' | 'pricingMultiplier', value: string) =>
    setDraft(current => ({ ...current, [key]: value }));

  const options = apiTypeOptions.some(option => option.value === draft.api)
    ? apiTypeOptions : [...apiTypeOptions, { value: draft.api, label: draft.api }];

  function applyPreset(preset: ProviderPreset) {
    const primaryProtocol = preset.protocols.find((variant) => variant.api === preset.defaultApi) || preset.protocols[0];
    const nextId = nextAvailableProviderId(preset.id, existingProviderIds);
    setSelectedPresetId(preset.id);
    setDraft((current) => ({
      ...current,
      providerId: nextId,
      name: preset.id === 'custom' ? '' : preset.name,
      api: primaryProtocol?.api || preset.defaultApi,
      baseUrl: primaryProtocol?.baseUrl || '',
      modelsUrl: primaryProtocol?.modelsUrl || '',
      billingMode: preset.billingMode,
      pricingCurrency: preset.pricingCurrency,
      pricingMultiplier: String(preset.pricingMultiplier ?? 1),
      allowInferredPricing: preset.allowInferredPricing ?? true,
    }));
    if (preset.billingMode !== 'auto' || preset.pricingCurrency || preset.id === 'new-api') {
      setBillingOpen(true);
    }
    window.requestAnimationFrame(() => {
      if (primaryProtocol?.baseUrl) {
        apiKeyInputRef.current?.focus();
      } else {
        baseUrlInputRef.current?.focus();
      }
    });
  }

  function applyProtocolVariant(api: string) {
    const variant = activePreset?.protocols.find((item) => item.api === api);
    setDraft((current) => {
      if (!variant) return { ...current, api };
      const knownUrls = new Set((activePreset?.protocols || []).map((item) => item.baseUrl).filter(Boolean));
      const knownModelsUrls = new Set((activePreset?.protocols || []).map((item) => item.modelsUrl || '').filter(Boolean));
      const canReplaceBaseUrl = !current.baseUrl || knownUrls.has(current.baseUrl);
      const canReplaceModelsUrl = !current.modelsUrl || knownModelsUrls.has(current.modelsUrl);
      return {
        ...current,
        api: variant.api,
        baseUrl: canReplaceBaseUrl && variant.baseUrl ? variant.baseUrl : current.baseUrl,
        modelsUrl: canReplaceModelsUrl ? (variant.modelsUrl || '') : current.modelsUrl,
      };
    });
  }

  const isLocal = (typeof isLocalProviderBaseUrl === 'function' && isLocalProviderBaseUrl(draft.baseUrl)) || activePreset?.requiresKey === false;

  const billingFields = (
    <div className="settings-form-grid">
      <div className="settings-field">
        <span className="settings-field-heading"><span>计费模式</span><InfoHint label="包月/订阅或国内 Coding Plan 可选「套餐 / 订阅制」，请求事件将标为套餐内而不计入按量账单。" /></span>
        <Select label="计费模式" disabled={settingsBusy} value={draft.billingMode}
          onChange={value => setDraft(current => ({ ...current, billingMode: value as BillingMode }))}
          options={BILLING_MODE_OPTIONS} />
      </div>
      <div className="settings-field">
        <span className="settings-field-heading"><span>结算币种</span><InfoHint label="按量计费时优先记录此币种；人民币来源选 CNY 可在人民币视图下零汇率误差展示。" /></span>
        <Select label="结算币种" disabled={settingsBusy || draft.billingMode !== 'auto'} value={draft.pricingCurrency}
          onChange={value => setDraft(current => ({ ...current, pricingCurrency: value as UsageCurrency | '' }))}
          options={CURRENCY_OPTIONS} />
      </div>
      {draft.billingMode === 'auto' && <>
        <div className="settings-field">
          <span className="settings-field-heading"><label htmlFor="provider-pricing-multiplier">价格倍率</label><InfoHint label="适用于第三方中转站：例如半价渠道填 0.5，原价渠道保持 1。该来源下未单独覆写单价的模型会自动乘以此倍率。" /></span>
          <input id="provider-pricing-multiplier" type="number" step="0.01" min="0.001" max="1000"
            disabled={settingsBusy} value={draft.pricingMultiplier}
            onChange={event => update('pricingMultiplier', event.target.value)} placeholder="1" />
        </div>
        <label className="settings-field provider-billing-checkbox-field">
          <span className="provider-billing-checkbox-label">
            <input type="checkbox" disabled={settingsBusy} checked={draft.allowInferredPricing}
              onChange={event => setDraft(current => ({ ...current, allowInferredPricing: event.target.checked }))} />
            <span>允许按基准模型参考估算</span>
          </span>
          <small className="provider-editor-note">中转模型名（如 anthropic/claude-sonnet-4-6）自动匹配基准目录单价。</small>
        </label>
      </>}
    </div>
  );

  return <div className={`settings-form-sections provider-editor-fields${inline ? ' is-inline' : ''}`}>
    {!inline && <p className="provider-editor-note">全局模型来源 · 所有工作区共享连接配置与凭据。选择预设后仍可手动调整任意项。</p>}

    {!editing && (
      <section className="settings-form-section provider-preset-section" aria-label="快速选择内置预设">
        <div className="provider-preset-head">
          <h3>内置官方与热门预设</h3>
          <label className="model-list-search provider-preset-search">
            <Search aria-hidden="true" />
            <input
              type="search"
              aria-label="搜索预设来源"
              placeholder="搜索 OpenAI、DeepSeek、智谱…"
              value={presetQuery}
              onChange={(event) => setPresetQuery(event.target.value)}
            />
          </label>
        </div>
        <div className="provider-preset-groups" role="tablist" aria-label="预设分类">
          <button
            type="button"
            role="tab"
            aria-selected={presetGroup === 'all'}
            className={`provider-preset-group-pill${presetGroup === 'all' ? ' is-active' : ''}`}
            onClick={() => setPresetGroup('all')}
          >
            全部
          </button>
          {presetGroupsList.map((group) => (
            <button
              key={group.id}
              type="button"
              role="tab"
              aria-selected={presetGroup === group.id}
              className={`provider-preset-group-pill${presetGroup === group.id ? ' is-active' : ''}`}
              onClick={() => setPresetGroup(group.id)}
            >
              {group.label}
            </button>
          ))}
        </div>
        <div className="provider-preset-grid" role="list" aria-label="模型来源预设列表">
          {filteredPresets.map((preset) => {
            const active = selectedPresetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                role="listitem"
                className={`provider-preset-tile${active ? ' is-selected' : ''}`}
                disabled={settingsBusy}
                onClick={() => applyPreset(preset)}
                title={preset.description}
              >
                <ProviderIcon provider={preset.id} name={preset.name} size={24} />
                <span className="provider-preset-tile-copy">
                  <strong>{preset.shortName || preset.name}</strong>
                  <small>{presetBadge(preset)}</small>
                </span>
              </button>
            );
          })}
          {filteredPresets.length === 0 && (
            <p className="provider-editor-note provider-preset-empty">没有匹配的预设，可直接在下方手动填写或选择「自定义来源」。</p>
          )}
        </div>
      </section>
    )}

    <section className="settings-form-section provider-editor-section" aria-label="基本信息">
      <h3>基本信息</h3>
      <div className="settings-form-grid">
        <div className="settings-field">
          <span className="settings-field-heading"><label htmlFor="provider-id">来源 ID</label><InfoHint label="用于区分模型来源和凭据，创建后不能修改。" /></span>
          <input id="provider-id" autoFocus={!editing && !selectedPresetId} required disabled={editing || settingsBusy} value={draft.providerId} onChange={event => update('providerId', event.target.value)} placeholder="例如 openai / deepseek / my-gateway" />
        </div>
        <label>显示名称<input required disabled={settingsBusy} value={draft.name} onChange={event => update('name', event.target.value)} placeholder="例如 OpenAI / DeepSeek" /></label>
      </div>
    </section>

    <section className="settings-form-section provider-editor-section" aria-label="连接配置">
      <h3>连接配置</h3>
      {activePreset && activePreset.protocols.length > 1 && (
        <div className="provider-protocol-bar" role="group" aria-label="常用接口规范切换">
          <span className="provider-protocol-label">接口规范预设</span>
          <div className="provider-protocol-pills">
            {activePreset.protocols.map((variant) => (
              <button
                key={variant.api}
                type="button"
                disabled={settingsBusy}
                aria-pressed={draft.api === variant.api}
                className={`provider-protocol-pill${draft.api === variant.api ? ' is-active' : ''}`}
                title={variant.note || variant.baseUrl || variant.label}
                onClick={() => applyProtocolVariant(variant.api)}
              >
                {variant.label}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="settings-form-grid">
        <div className="settings-field"><span>API 类型</span><Select label="API 类型" disabled={settingsBusy} value={draft.api} onChange={value => applyProtocolVariant(value)} options={options} /></div>
        <label>服务地址<input ref={baseUrlInputRef} autoFocus={editing && !inline} required disabled={settingsBusy} type="url" value={draft.baseUrl} onChange={event => update('baseUrl', event.target.value)} placeholder="https://api.example.com/v1" /></label>
        <div className="settings-field field-wide">
          <span className="settings-field-heading">
            <label htmlFor="provider-api-key">API Key{isLocal ? '（本地服务可留空）' : ''}</label>
            <InfoHint label="只填写密钥值。Studio 使用自己的加密凭据库，并把环境变量名、shell 命令等按普通文本处理。" />
          </span>
          <input
            ref={apiKeyInputRef}
            id="provider-api-key"
            aria-describedby={editing ? 'provider-api-key-note' : undefined}
            type="password"
            autoComplete="new-password"
            disabled={settingsBusy}
            value={draft.apiKey}
            onChange={event => update('apiKey', event.target.value)}
            placeholder={editing ? '输入新 API Key（留空保持不变）' : isLocal ? '本地服务通常无需填写' : '粘贴 API Key'}
          />
          {editing && <small id="provider-api-key-note" className="provider-editor-note">留空保留已保存的 API Key，不会清除凭据。</small>}
        </div>
      </div>
    </section>

    <Accordion
      compact
      className="settings-form-section provider-editor-section"
      aria-label="高级选项"
      open={advancedOpen}
      onToggle={event => setAdvancedOpen(event.currentTarget.open)}
      onInvalidCapture={event => {
        event.currentTarget.open = true;
        setAdvancedOpen(true);
      }}
      summary="高级选项"
      badge={configured ? '已配置' : undefined}
    >
      <div className="settings-form-grid">
        <div className="settings-field">
          <span className="settings-field-heading"><label htmlFor="provider-models-url">模型列表地址</label><InfoHint label="支持常见的 OpenAI /models、Anthropic /v1/models 与 Gemini 列表响应。保存来源后可一键获取并预览模型。" /></span>
          <input id="provider-models-url" type="url" disabled={settingsBusy} value={draft.modelsUrl} onChange={event => update('modelsUrl', event.target.value)} placeholder="默认自动推导 /models" />
        </div>
        <label>图标 URL<input disabled={settingsBusy} value={draft.icon} onChange={event => update('icon', event.target.value)} placeholder="可选，留空自动使用内置品牌图标" /></label>
      </div>
    </Accordion>

    {inline ? (
      <section className="settings-form-section provider-editor-section" aria-label="计费与倍率">
        <h3>计费与倍率</h3>
        {billingFields}
      </section>
    ) : (
      <Accordion
        compact
        className="settings-form-section provider-editor-section"
        aria-label="计费与倍率"
        open={billingOpen}
        onToggle={event => setBillingOpen(event.currentTarget.open)}
        summary="计费与倍率"
        badge={billingConfigured ? '已自定义' : undefined}
      >
        {billingFields}
      </Accordion>
    )}

    <ProviderMediaFields models={draft.mediaModels} catalog={mediaCandidates}
      onChange={mediaModels => setDraft(current => ({ ...current, mediaModels }))} />
    {includeQuota && quotaAvailable && <ProviderQuotaFields config={draft.quota} providerId={draft.providerId} apiKey={draft.apiKey}
      onChange={quota => setDraft(current => ({ ...current, quota }))} />}
  </div>;
}

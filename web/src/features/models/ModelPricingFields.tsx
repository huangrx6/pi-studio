import { Select } from '../../shared/ui/Select';
import type { BillingMode, UsageCurrency } from '../../types/usage-types';
import type { ModelPricingDraft } from './model-pricing-draft';
import './styles/model-pricing-fields.css';

const priceFields = [
  ['input', '输入单价'], ['output', '输出单价'], ['cacheRead', '缓存读取'], ['cacheWrite', '缓存写入'],
] as const;

export function ModelPricingFields({ draft, onChange, disabled, sourceMode = 'auto', sourceMultiplier = 1, unpriced, preview, unitScale = 1 }: {
  draft: ModelPricingDraft;
  onChange: (change: Partial<ModelPricingDraft>) => void;
  disabled?: boolean;
  sourceMode?: BillingMode;
  sourceMultiplier?: number;
  unpriced?: boolean;
  preview?: string;
  unitScale?: number;
}) {
  const metered = sourceMode === 'auto';
  const sourceLabel = sourceMode === 'plan' ? '套餐' : '免费';
  const showRates = draft.mode === 'auto';
  const byFactor = draft.mode === 'multiplier';
  const inherited = metered ? `跟随来源 · ×${sourceMultiplier}` : `跟随来源 · ${sourceLabel}`;
  return <>
    <div className="settings-field">
      <span>模型计费方式</span>
      <Select label="模型计费方式" value={draft.mode} disabled={disabled}
        onChange={mode => onChange({ mode: mode as ModelPricingDraft['mode'] })}
        options={[
          { value: 'inherit', label: inherited },
          { value: 'multiplier', label: '单独设置倍率', disabled: !metered },
          { value: 'auto', label: '手填最终单价', disabled: !metered },
          { value: 'plan', label: '套餐 / 订阅' },
          { value: 'free', label: '免费 / 本地' },
        ]} />
    </div>
    {metered && byFactor && <label className="settings-field">
      <span>模型倍率</span>
      <input type="number" min="0.0001" max="1000" step="0.0001" required disabled={disabled}
        value={draft.multiplier} onChange={event => onChange({ multiplier: event.target.value })} />
    </label>}
    {metered && showRates && <>
      <div className="settings-field">
        <span>{unitScale === 1000 ? '每千 Token' : '每百万 Token'}</span>
        <Select label="单价币种" value={draft.currency} disabled={disabled}
          options={[{ value: 'USD', label: '美元 (USD)' }, { value: 'CNY', label: '人民币 (CNY)' }]}
          onChange={currency => onChange({ currency: currency as UsageCurrency })} />
      </div>
      {priceFields.map(([key, label]) => <label key={key} className="settings-field">
        <span>{label}</span>
        <input type="number" min="0" step="any" placeholder="0" disabled={disabled}
          value={draft[key]} onChange={event => onChange({ [key]: event.target.value })} />
      </label>)}
    </>}
    {(byFactor || showRates) && <p className="model-pricing-fields-note">
      {!metered ? `当前来源为${sourceLabel}，保留的按量设置暂不生效。`
        : showRates ? '按最终单价估算，空白项按 0 计算，不再乘倍率。'
          : `此倍率替代来源默认倍率 ×${sourceMultiplier}。${unpriced ? '当前未匹配到目录价，可改为手填最终单价。' : preview || '估算随目录价更新。'}`}
    </p>}
  </>;
}

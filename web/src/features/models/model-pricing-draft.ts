import type { BillingMode, EffectiveModelPricing, ModelPricingConfig, ModelPricingTier, UsageCurrency } from '../../types/usage-types';

export type ModelPricingDraft = {
  mode: 'inherit' | 'multiplier' | BillingMode;
  multiplier: string;
  currency: UsageCurrency;
  input: string;
  output: string;
  cacheRead: string;
  cacheWrite: string;
  cacheWrite1h?: number;
  tiers?: ModelPricingTier[];
};

export function modelPricingDraft(
  pricing?: ModelPricingConfig | null,
  effective?: EffectiveModelPricing,
  sourceMultiplier = 1,
  fallbackCurrency: UsageCurrency = 'USD',
): ModelPricingDraft {
  const manual = pricing?.billingMode === 'auto' && pricing.pricingMultiplier === undefined ? pricing : null;
  const rates = manual ?? effective?.rates;
  return {
    mode: pricing?.pricingMultiplier !== undefined ? 'multiplier' : pricing?.billingMode ?? 'inherit',
    multiplier: String(pricing?.pricingMultiplier ?? sourceMultiplier),
    currency: manual?.currency ?? effective?.currency ?? fallbackCurrency,
    input: String(rates?.input ?? ''),
    output: String(rates?.output ?? ''),
    cacheRead: String(rates?.cacheRead ?? ''),
    cacheWrite: String(rates?.cacheWrite ?? ''),
    ...(manual?.cacheWrite1h !== undefined ? { cacheWrite1h: manual.cacheWrite1h } : {}),
    ...(manual?.tiers?.length ? { tiers: manual.tiers } : {}),
  };
}

export function parsePricingMultiplier(raw: string) {
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0.0001 || value > 1000 || Number(value.toFixed(4)) !== value) {
    throw new Error('倍率须在 0.0001 到 1000 之间，最多保留四位小数。');
  }
  return value;
}

export function modelPricingPayload(draft: ModelPricingDraft, unitScale = 1): ModelPricingConfig | null {
  if (draft.mode === 'inherit') return null;
  if (draft.mode === 'multiplier') return { billingMode: 'auto', pricingMultiplier: parsePricingMultiplier(draft.multiplier) };
  const { mode: billingMode, currency } = draft;
  if (billingMode !== 'auto') return { billingMode, currency, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

  const rate = (raw: string) => {
    const value = Number(raw) * unitScale;
    if (!Number.isFinite(value) || value < 0) throw new Error('单价必须是非负数字。');
    return value;
  };
  const rates = {
    input: rate(draft.input),
    output: rate(draft.output),
    cacheRead: rate(draft.cacheRead),
    cacheWrite: rate(draft.cacheWrite),
  };
  if (!Object.values(rates).some(value => value > 0) && !draft.tiers?.length && !draft.cacheWrite1h) {
    throw new Error('请至少填写一项正数单价，零费用模型请选择「免费 / 本地」。');
  }
  return {
    billingMode, currency, ...rates,
    ...(draft.cacheWrite1h !== undefined ? { cacheWrite1h: draft.cacheWrite1h } : {}),
    ...(draft.tiers?.length ? { tiers: draft.tiers } : {}),
  };
}

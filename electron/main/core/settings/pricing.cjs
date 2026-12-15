// 模型和供应商的持久化计费字段。价格匹配、推断和结算由 usage 负责。
const DEFAULT_USD_TO_CNY_RATE = 7.2;
const BILLING_MODES = Object.freeze(['auto', 'plan', 'free']);
const CURRENCIES = Object.freeze(['USD', 'CNY']);
const PRICING_STATUSES = Object.freeze([
  'provider_reported',
  'user_override',
  'catalog_exact',
  'catalog_inferred',
  'plan',
  'free',
  'unpriced',
]);

function nonNegativeNumber(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function positiveNumber(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function normalizeCurrency(value, fallback = 'USD') {
  const upper = typeof value === 'string' ? value.trim().toUpperCase() : '';
  return CURRENCIES.includes(upper) ? upper : fallback;
}

function normalizeFxRate(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 1_000) {
    return DEFAULT_USD_TO_CNY_RATE;
  }
  return Math.round(parsed * 10_000) / 10_000;
}

function normalizeBillingMode(value, fallback = 'auto') {
  const mode = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return BILLING_MODES.includes(mode) ? mode : fallback;
}

function normalizeMultiplier(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0.0001 && number <= 1_000
    ? Math.round(number * 10_000) / 10_000
    : undefined;
}

function normalizeProviderBillingConfig(raw = {}) {
  const billingMode = normalizeBillingMode(raw.billingMode ?? raw.billing_mode, 'auto');
  const pricingMultiplier = normalizeMultiplier(raw.pricingMultiplier ?? raw.pricing_multiplier) ?? 1;
  const currencyRaw = typeof (raw.pricingCurrency ?? raw.pricing_currency) === 'string'
    ? String(raw.pricingCurrency ?? raw.pricing_currency).trim().toUpperCase()
    : '';
  const pricingCurrency = CURRENCIES.includes(currencyRaw) ? currencyRaw : '';
  const allowInferredRaw = raw.allowInferredPricing ?? raw.allow_inferred_pricing;
  const allowInferredPricing = allowInferredRaw === undefined
    ? true
    : Boolean(allowInferredRaw);
  return {
    billingMode,
    pricingMultiplier,
    pricingCurrency,
    allowInferredPricing,
  };
}

function normalizeCostTier(tier) {
  if (!tier || typeof tier !== 'object') return null;
  const inputTokensAbove = positiveNumber(tier.inputTokensAbove ?? tier.input_tokens_above);
  if (!inputTokensAbove) return null;
  return {
    inputTokensAbove: Math.floor(inputTokensAbove),
    input: nonNegativeNumber(tier.input, 0),
    output: nonNegativeNumber(tier.output, 0),
    cacheRead: nonNegativeNumber(tier.cacheRead ?? tier.cache_read, 0),
    cacheWrite: nonNegativeNumber(tier.cacheWrite ?? tier.cache_write, 0),
    ...(positiveNumber(tier.cacheWrite1h ?? tier.cache_write_1h) !== undefined
      ? { cacheWrite1h: nonNegativeNumber(tier.cacheWrite1h ?? tier.cache_write_1h, 0) }
      : {}),
  };
}

/**
 * Normalize a user-saved model pricing override (stored as JSON in model_catalog.pricing_json).
 * Returns null when no custom billing override is set.
 */
function normalizeModelPricingConfig(raw) {
  if (!raw) return null;
  const parsed = typeof raw === 'string'
    ? (() => {
        try { return JSON.parse(raw); } catch { return null; }
      })()
    : raw;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const billingMode = normalizeBillingMode(parsed.billingMode, 'auto');
  const currency = normalizeCurrency(parsed.currency, 'USD');
  const hasRates = parsed.input !== undefined
    || parsed.output !== undefined
    || parsed.cacheRead !== undefined
    || parsed.cacheWrite !== undefined
    || parsed.cacheWrite1h !== undefined;
  const tiers = Array.isArray(parsed.tiers)
    ? parsed.tiers.map(normalizeCostTier).filter(Boolean).sort((a, b) => a.inputTokensAbove - b.inputTokensAbove)
    : [];
  // A factor follows the live catalog. Keep ×1 distinct from inheriting the source.
  if (billingMode === 'auto' && !hasRates && tiers.length === 0) {
    const pricingMultiplier = normalizeMultiplier(parsed.pricingMultiplier);
    return pricingMultiplier === undefined ? null : { billingMode, pricingMultiplier };
  }
  const config = {
    billingMode,
    currency,
    input: nonNegativeNumber(parsed.input, 0),
    output: nonNegativeNumber(parsed.output, 0),
    cacheRead: nonNegativeNumber(parsed.cacheRead, 0),
    cacheWrite: nonNegativeNumber(parsed.cacheWrite, 0),
  };
  if (parsed.cacheWrite1h !== undefined && parsed.cacheWrite1h !== null && parsed.cacheWrite1h !== '') {
    config.cacheWrite1h = nonNegativeNumber(parsed.cacheWrite1h, 0);
  }
  if (tiers.length > 0) config.tiers = tiers;
  return config;
}

module.exports = {
  BILLING_MODES,
  CURRENCIES,
  DEFAULT_USD_TO_CNY_RATE,
  PRICING_STATUSES,
  nonNegativeNumber,
  normalizeBillingMode,
  normalizeCostTier,
  normalizeCurrency,
  normalizeFxRate,
  normalizeModelPricingConfig,
  normalizeProviderBillingConfig,
};

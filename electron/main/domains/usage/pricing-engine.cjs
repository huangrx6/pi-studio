/**
 * Unified multi-provider, multi-currency, multi-protocol pricing engine.
 *
 * Resolves model rates and settles per-request costs across:
 * - Provider-reported costs (e.g. OpenRouter / billing-aware gateways)
 * - Subscription / token plans (OAuth Codex, Copilot, Qwen/GLM/Kimi/Xiaomi plans)
 * - Local / free models (Ollama, LM Studio, vLLM, :free)
 * - User overrides (per-model USD/CNY rates & per-provider relay multipliers)
 * - Official pi-ai catalog (including long-context tiers & CN/Global URL splits)
 * - models.dev catalog
 * - Normalized base-model inference for relays / OpenAI-compatible gateways
 *
 * Every settled request records both a normalized USD amount (for consistent
 * cross-model aggregation) and the frozen native currency + exchange rate.
 */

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

const KNOWN_PLAN_PROVIDER_PATTERNS = [
  /token-plan/i,
  /coding-plan/i,
  /^zai-coding/i,
  /^kimi-coding$/i,
  /^openai-codex$/i,
  /^github-copilot$/i,
  /^opencode-go$/i,
];

const KNOWN_PLAN_HOST_PATTERNS = [
  /(?:^|\.)chatgpt\.com$/i,
  /token-plan\..*\.aliyuncs\.com$/i,
  /api\.githubcopilot\.com$/i,
];

const DOMESTIC_HOST_PATTERNS = [
  /\.cn$/i,
  /aliyuncs\.com$/i,
  /volces\.com$/i,
  /bigmodel\.cn$/i,
  /siliconflow\.cn$/i,
  /moonshot\.cn$/i,
  /minimaxi\.com$/i,
  /deepseek\.com$/i,
  /baidubce\.com$/i,
  /tencent\.com$/i,
  /xf-yun\.com$/i,
  /ling\.antgroup\.com$/i,
];

const INFERENCE_PREFIXES = [
  'openai/',
  'anthropic/',
  'google/',
  'deepseek/',
  'meta-llama/',
  'meta/',
  'qwen/',
  'moonshotai/',
  'moonshot/',
  'minimax/',
  'x-ai/',
  'xai/',
  'zai/',
  'zhipu/',
  'mistralai/',
  'mistral/',
  'cohere/',
  'amazon/',
  'us.anthropic.',
  'eu.anthropic.',
  'ap.anthropic.',
  'global.anthropic.',
  'anthropic.',
  'us.amazon.',
  'eu.amazon.',
  'global.amazon.',
  'us.meta.',
  'eu.meta.',
];

const INFERENCE_SUFFIXES = [
  ':thinking',
  ':extended',
  ':exacto',
  ':nitro',
  ':floor',
  ':online',
  '-v1:0',
  '-v2:0',
  '-v3:0',
  ':0',
];

function nonNegativeNumber(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function positiveNumber(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function roundMoney(value, places = 8) {
  const amount = nonNegativeNumber(value, 0);
  const factor = 10 ** places;
  return Math.round(amount * factor) / factor;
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

function normalizeProviderBillingConfig(raw = {}) {
  const billingMode = normalizeBillingMode(raw.billingMode ?? raw.billing_mode, 'auto');
  const multiplierRaw = Number(raw.pricingMultiplier ?? raw.pricing_multiplier);
  const pricingMultiplier = Number.isFinite(multiplierRaw) && multiplierRaw > 0 && multiplierRaw <= 1_000
    ? Math.round(multiplierRaw * 10_000) / 10_000
    : 1;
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

function hasPositiveRate(cost) {
  if (!cost || typeof cost !== 'object') return false;
  if (
    nonNegativeNumber(cost.input) > 0
    || nonNegativeNumber(cost.output) > 0
    || nonNegativeNumber(cost.cacheRead) > 0
    || nonNegativeNumber(cost.cacheWrite) > 0
  ) {
    return true;
  }
  return Array.isArray(cost.tiers) && cost.tiers.some((tier) => (
    nonNegativeNumber(tier?.input) > 0
    || nonNegativeNumber(tier?.output) > 0
    || nonNegativeNumber(tier?.cacheRead) > 0
    || nonNegativeNumber(tier?.cacheWrite) > 0
  ));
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
    || parsed.cacheWrite !== undefined;
  const tiers = Array.isArray(parsed.tiers)
    ? parsed.tiers.map(normalizeCostTier).filter(Boolean).sort((a, b) => a.inputTokensAbove - b.inputTokensAbove)
    : [];
  if (billingMode === 'auto' && !hasRates && tiers.length === 0) return null;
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

/**
 * Extract normalized USD-per-1M cost structure from a pi-ai or models.dev catalog entry.
 */
function extractCatalogCost(source) {
  const raw = source?.cost;
  if (!raw || typeof raw !== 'object') return null;
  const input = nonNegativeNumber(raw.input, 0);
  const output = nonNegativeNumber(raw.output, 0);
  const cacheRead = nonNegativeNumber(raw.cacheRead ?? raw.cache_read, 0);
  const cacheWrite = nonNegativeNumber(raw.cacheWrite ?? raw.cache_write, 0);
  const tiers = [];
  if (Array.isArray(raw.tiers)) {
    for (const tier of raw.tiers) {
      const normalized = normalizeCostTier(tier);
      if (normalized) tiers.push(normalized);
    }
  }
  if (raw.context_over_200k && typeof raw.context_over_200k === 'object') {
    const over200k = normalizeCostTier({
      inputTokensAbove: 200_000,
      input: raw.context_over_200k.input,
      output: raw.context_over_200k.output,
      cacheRead: raw.context_over_200k.cacheRead ?? raw.context_over_200k.cache_read,
      cacheWrite: raw.context_over_200k.cacheWrite ?? raw.context_over_200k.cache_write,
    });
    if (over200k && !tiers.some((t) => t.inputTokensAbove === 200_000)) {
      tiers.push(over200k);
    }
  }
  tiers.sort((a, b) => a.inputTokensAbove - b.inputTokensAbove);
  const cost = {
    input,
    output,
    cacheRead,
    cacheWrite,
    ...(tiers.length > 0 ? { tiers } : {}),
  };
  return {
    cost,
    hasPositiveRates: hasPositiveRate(cost),
  };
}

function parseUrlHost(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  try {
    return new URL(value.trim()).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function isLocalBaseUrl(baseUrl) {
  const host = parseUrlHost(baseUrl);
  if (!host) return false;
  return host === 'localhost'
    || host === '127.0.0.1'
    || host === '0.0.0.0'
    || host === '::1'
    || host === '[::1]'
    || host.endsWith('.local')
    || /^127\.\d+\.\d+\.\d+$/.test(host);
}

function isKnownPlanProvider(providerId, baseUrl) {
  const id = String(providerId || '').trim();
  if (id && KNOWN_PLAN_PROVIDER_PATTERNS.some((pattern) => pattern.test(id))) return true;
  const host = parseUrlHost(baseUrl);
  if (host && KNOWN_PLAN_HOST_PATTERNS.some((pattern) => pattern.test(host))) return true;
  return false;
}

function isDomesticProviderHint(providerId, baseUrl) {
  const id = String(providerId || '').trim().toLowerCase();
  if (
    id.endsWith('-cn')
    || id.includes('deepseek')
    || id.includes('moonshot')
    || id.includes('kimi')
    || id.includes('qwen')
    || id.includes('dashscope')
    || id.includes('bailian')
    || id.includes('zhipu')
    || id.includes('glm')
    || id.includes('minimax')
    || id.includes('volc')
    || id.includes('ark')
    || id.includes('doubao')
    || id.includes('siliconflow')
    || id.includes('hunyuan')
    || id.includes('baidu')
    || id.includes('qianfan')
  ) {
    return true;
  }
  const host = parseUrlHost(baseUrl);
  return Boolean(host && DOMESTIC_HOST_PATTERNS.some((pattern) => pattern.test(host)));
}

function isKnownFreeModelId(modelId) {
  const id = String(modelId || '').trim().toLowerCase();
  return id.endsWith(':free') || id.startsWith('gemma-');
}

function normalizeModelIdForInference(modelId) {
  let value = String(modelId || '').trim().toLowerCase();
  if (!value) return '';
  let changed = true;
  while (changed) {
    changed = false;
    for (const prefix of INFERENCE_PREFIXES) {
      if (value.startsWith(prefix)) {
        value = value.slice(prefix.length);
        changed = true;
      }
    }
    for (const suffix of INFERENCE_SUFFIXES) {
      if (value.endsWith(suffix)) {
        value = value.slice(0, -suffix.length);
        changed = true;
      }
    }
  }
  return value.trim();
}

function findInferredCatalogModel(catalogs, modelId) {
  const canonical = normalizeModelIdForInference(modelId);
  if (!canonical) return null;
  const slashTail = canonical.includes('/') ? canonical.split('/').at(-1) : canonical;
  const candidates = new Set([canonical, slashTail].filter(Boolean));
  // Match dot vs hyphen minor versions (e.g. claude-sonnet-4.6 vs claude-sonnet-4-6)
  for (const item of [...candidates]) {
    candidates.add(item.replace(/(\d)\.(\d)/g, '$1-$2'));
    candidates.add(item.replace(/(\d)-(\d)/g, '$1.$2'));
  }

  for (const catalogOrProvider of Array.isArray(catalogs) ? catalogs : []) {
    const providers = Array.isArray(catalogOrProvider)
      ? catalogOrProvider
      : (catalogOrProvider && Array.isArray(catalogOrProvider.models) ? [catalogOrProvider] : []);
    for (const provider of providers) {
      for (const model of provider?.models || []) {
        const extracted = extractCatalogCost(model);
        if (!extracted?.hasPositiveRates) continue;
        const id = String(model.id || '').trim().toLowerCase();
        if (candidates.has(id) || candidates.has(normalizeModelIdForInference(id))) {
          return {
            providerId: provider.id,
            modelId: model.id,
            cost: extracted.cost,
          };
        }
      }
    }
  }
  return null;
}

function convertRatesToUsd(rates, currency, fxRate) {
  const rate = currency === 'CNY' ? normalizeFxRate(fxRate) : 1;
  const scale = (v) => roundMoney(nonNegativeNumber(v, 0) / rate, 8);
  const converted = {
    input: scale(rates.input),
    output: scale(rates.output),
    cacheRead: scale(rates.cacheRead),
    cacheWrite: scale(rates.cacheWrite),
  };
  if (Array.isArray(rates.tiers) && rates.tiers.length > 0) {
    converted.tiers = rates.tiers.map((tier) => ({
      inputTokensAbove: tier.inputTokensAbove,
      input: scale(tier.input),
      output: scale(tier.output),
      cacheRead: scale(tier.cacheRead),
      cacheWrite: scale(tier.cacheWrite),
    }));
  }
  return converted;
}

function scaleCostRates(cost, multiplier) {
  const factor = Number.isFinite(multiplier) && multiplier > 0 ? multiplier : 1;
  if (factor === 1) return cost;
  const scale = (v) => roundMoney(nonNegativeNumber(v, 0) * factor, 8);
  return {
    input: scale(cost.input),
    output: scale(cost.output),
    cacheRead: scale(cost.cacheRead),
    cacheWrite: scale(cost.cacheWrite),
    ...(Array.isArray(cost.tiers) && cost.tiers.length > 0
      ? {
          tiers: cost.tiers.map((tier) => ({
            inputTokensAbove: tier.inputTokensAbove,
            input: scale(tier.input),
            output: scale(tier.output),
            cacheRead: scale(tier.cacheRead),
            cacheWrite: scale(tier.cacheWrite),
          })),
        }
      : {}),
  };
}

/**
 * Resolve effective pricing rules for a configured provider + model (P1 -> P6).
 *
 * Returns:
 * - pricingStatus: 'plan' | 'free' | 'user_override' | 'catalog_exact' | 'catalog_inferred' | 'unpriced'
 * - currency: 'USD' | 'CNY'
 * - rates: per-1M rates in `currency` (null when plan/free/unpriced)
 * - usdCost: pi-ai compatible USD per-1M cost object (always safe to attach to runtime model)
 * - providerMultiplier: applied relay multiplier (1 when unused)
 * - matchedRef: catalog reference matched (for transparency in detail drawer)
 * - referenceCostUsdRates: optional market reference rates for plan models
 */
function resolveModelPricing({
  provider,
  modelId,
  modelRow,
  exactCatalogSources = [],
  allCatalogs = [],
  credentialType = '',
  fxRate = DEFAULT_USD_TO_CNY_RATE,
} = {}) {
  const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const effectiveModelId = modelId || modelRow?.modelId || '';
  const providerId = provider?.id || modelRow?.providerId || '';
  const baseUrl = provider?.baseUrl || '';
  const providerBilling = normalizeProviderBillingConfig(provider);
  const modelPricing = normalizeModelPricingConfig(modelRow?.pricing ?? modelRow?.pricingJson ?? modelRow?.pricing_json);
  const normalizedFx = normalizeFxRate(fxRate);

  // Find catalog reference rates first so even plan models can optionally display equivalent reference value.
  let exactCatalogMatch = null;
  for (const source of Array.isArray(exactCatalogSources) ? exactCatalogSources : []) {
    const extracted = extractCatalogCost(source);
    if (extracted) {
      exactCatalogMatch = { ...extracted, modelId: source?.id || effectiveModelId };
      if (extracted.hasPositiveRates) break;
    }
  }

  // P1: Plan / Free / Local detection
  const isOAuthPlan = credentialType === 'oauth' && (
    providerId === 'openai-codex'
    || providerId === 'github-copilot'
    || providerId === 'anthropic'
  );
  if (
    modelPricing?.billingMode === 'plan'
    || (modelPricing?.billingMode !== 'free' && (
      providerBilling.billingMode === 'plan'
      || isKnownPlanProvider(providerId, baseUrl)
      || isOAuthPlan
    ))
  ) {
    const refRates = exactCatalogMatch?.hasPositiveRates
      ? exactCatalogMatch.cost
      : findInferredCatalogModel(allCatalogs, effectiveModelId)?.cost || null;
    return {
      pricingStatus: 'plan',
      currency: providerBilling.pricingCurrency || (isDomesticProviderHint(providerId, baseUrl) ? 'CNY' : 'USD'),
      rates: null,
      usdCost: zeroCost,
      providerMultiplier: 1,
      matchedRef: exactCatalogMatch?.modelId || '',
      referenceUsdRates: refRates,
    };
  }

  if (
    modelPricing?.billingMode === 'free'
    || providerBilling.billingMode === 'free'
    || (isLocalBaseUrl(baseUrl) && !modelPricing)
    || (isKnownFreeModelId(effectiveModelId) && !modelPricing)
  ) {
    return {
      pricingStatus: 'free',
      currency: providerBilling.pricingCurrency || 'USD',
      rates: zeroCost,
      usdCost: zeroCost,
      providerMultiplier: 1,
      matchedRef: '',
      referenceUsdRates: null,
    };
  }

  // P2: Explicit per-model user override (supports USD or CNY, bypasses provider multiplier)
  if (modelPricing && hasPositiveRate(modelPricing)) {
    const nativeRates = {
      input: modelPricing.input,
      output: modelPricing.output,
      cacheRead: modelPricing.cacheRead,
      cacheWrite: modelPricing.cacheWrite,
      ...(modelPricing.cacheWrite1h !== undefined ? { cacheWrite1h: modelPricing.cacheWrite1h } : {}),
      ...(modelPricing.tiers?.length ? { tiers: modelPricing.tiers } : {}),
    };
    return {
      pricingStatus: 'user_override',
      currency: modelPricing.currency,
      rates: nativeRates,
      usdCost: convertRatesToUsd(nativeRates, modelPricing.currency, normalizedFx),
      providerMultiplier: 1,
      matchedRef: `${providerId}/${effectiveModelId}`,
      referenceUsdRates: null,
    };
  }

  // P3 / P4: Exact match in official pi-ai catalog or models.dev
  if (exactCatalogMatch?.hasPositiveRates) {
    const multiplier = providerBilling.pricingMultiplier;
    const scaledUsd = scaleCostRates(exactCatalogMatch.cost, multiplier);
    const currency = providerBilling.pricingCurrency || 'USD';
    const rates = currency === 'CNY'
      ? scaleCostRates(scaledUsd, normalizedFx)
      : scaledUsd;
    return {
      pricingStatus: multiplier !== 1 ? 'user_override' : 'catalog_exact',
      currency,
      rates,
      usdCost: scaledUsd,
      providerMultiplier: multiplier,
      matchedRef: `${providerId}/${exactCatalogMatch.modelId}`,
      referenceUsdRates: null,
    };
  }

  // Known zero-priced catalog model (e.g. Gemma free tier in google catalog)
  if (exactCatalogMatch && !exactCatalogMatch.hasPositiveRates && provider?.builtin) {
    return {
      pricingStatus: isKnownPlanProvider(providerId, baseUrl) ? 'plan' : 'free',
      currency: 'USD',
      rates: zeroCost,
      usdCost: zeroCost,
      providerMultiplier: 1,
      matchedRef: `${providerId}/${exactCatalogMatch.modelId}`,
      referenceUsdRates: null,
    };
  }

  // P5: Normalized base-model reference inference for relays / OpenAI-compatible gateways
  if (providerBilling.allowInferredPricing) {
    const inferred = findInferredCatalogModel(allCatalogs, effectiveModelId);
    if (inferred) {
      const multiplier = providerBilling.pricingMultiplier;
      const scaledUsd = scaleCostRates(inferred.cost, multiplier);
      const currency = providerBilling.pricingCurrency || 'USD';
      const rates = currency === 'CNY'
        ? scaleCostRates(scaledUsd, normalizedFx)
        : scaledUsd;
      return {
        pricingStatus: multiplier !== 1 ? 'user_override' : 'catalog_inferred',
        currency,
        rates,
        usdCost: scaledUsd,
        providerMultiplier: multiplier,
        matchedRef: `${inferred.providerId}/${inferred.modelId}`,
        referenceUsdRates: null,
      };
    }
  }

  // P6: Unpriced
  return {
    pricingStatus: 'unpriced',
    currency: providerBilling.pricingCurrency || (isDomesticProviderHint(providerId, baseUrl) ? 'CNY' : 'USD'),
    rates: null,
    usdCost: zeroCost,
    providerMultiplier: providerBilling.pricingMultiplier,
    matchedRef: '',
    referenceUsdRates: null,
  };
}

function getServiceTierMultiplier(api, modelId, serviceTier) {
  if (!serviceTier) return 1;
  if (api !== 'openai-responses' && api !== 'openai-codex-responses' && api !== 'azure-openai-responses') {
    return 1;
  }
  switch (String(serviceTier).toLowerCase()) {
    case 'flex':
      return 0.5;
    case 'priority':
    case 'fast':
      return String(modelId || '').toLowerCase() === 'gpt-5.5' ? 2.5 : 2;
    default:
      return 1;
  }
}

/**
 * Compute detailed token cost breakdown from per-1M rates (already in `currency`).
 */
function computeCostFromRates({
  rates,
  currency = 'USD',
  fxRate = DEFAULT_USD_TO_CNY_RATE,
  usage = {},
  api = '',
  modelId = '',
  serviceTier = '',
  providerMultiplier = 1,
  matchedRef = '',
  pricingStatus = 'catalog_exact',
} = {}) {
  const input = nonNegativeNumber(usage.input, 0);
  const output = nonNegativeNumber(usage.output, 0);
  const cacheRead = nonNegativeNumber(usage.cacheRead, 0);
  const cacheWrite = nonNegativeNumber(usage.cacheWrite, 0);
  const cacheWrite1h = Math.min(cacheWrite, nonNegativeNumber(usage.cacheWrite1h, 0));
  const cacheWrite5m = Math.max(0, cacheWrite - cacheWrite1h);
  const totalInput = input + cacheRead + cacheWrite;

  const normalizedFx = normalizeFxRate(fxRate);
  if (!rates) {
    return {
      costUsd: 0,
      costNative: 0,
      costCurrency: normalizeCurrency(currency, 'USD'),
      fxRateToUsd: currency === 'CNY' ? normalizedFx : 1,
      breakdown: {
        pricingStatus,
        currency: normalizeCurrency(currency, 'USD'),
        providerMultiplier,
        ...(matchedRef ? { matchedRef } : {}),
      },
    };
  }

  let activeRates = rates;
  let matchedTierAbove = null;
  for (const tier of Array.isArray(rates.tiers) ? rates.tiers : []) {
    if (totalInput > tier.inputTokensAbove && (matchedTierAbove === null || tier.inputTokensAbove > matchedTierAbove)) {
      activeRates = tier;
      matchedTierAbove = tier.inputTokensAbove;
    }
  }

  const tierMultiplier = getServiceTierMultiplier(api, modelId, serviceTier);
  const cacheWrite1hRate = activeRates.cacheWrite1h !== undefined
    ? nonNegativeNumber(activeRates.cacheWrite1h, 0)
    : nonNegativeNumber(activeRates.input, 0) * 2;

  const inputCost = ((nonNegativeNumber(activeRates.input, 0) / 1_000_000) * input) * tierMultiplier;
  const outputCost = ((nonNegativeNumber(activeRates.output, 0) / 1_000_000) * output) * tierMultiplier;
  const cacheReadCost = ((nonNegativeNumber(activeRates.cacheRead, 0) / 1_000_000) * cacheRead) * tierMultiplier;
  const cacheWriteCost = (((nonNegativeNumber(activeRates.cacheWrite, 0) * cacheWrite5m)
    + (cacheWrite1hRate * cacheWrite1h)) / 1_000_000) * tierMultiplier;

  const costNative = roundMoney(inputCost + outputCost + cacheReadCost + cacheWriteCost, 8);
  const normalizedCurrency = normalizeCurrency(currency, 'USD');
  const effectiveFx = normalizedCurrency === 'CNY' ? normalizedFx : 1;
  const costUsd = normalizedCurrency === 'CNY'
    ? roundMoney(costNative / effectiveFx, 8)
    : costNative;

  return {
    costUsd,
    costNative,
    costCurrency: normalizedCurrency,
    fxRateToUsd: effectiveFx,
    breakdown: {
      pricingStatus,
      currency: normalizedCurrency,
      rates: {
        input: roundMoney(activeRates.input, 6),
        output: roundMoney(activeRates.output, 6),
        cacheRead: roundMoney(activeRates.cacheRead, 6),
        cacheWrite: roundMoney(activeRates.cacheWrite, 6),
        ...(cacheWrite1h > 0 ? { cacheWrite1h: roundMoney(cacheWrite1hRate, 6) } : {}),
      },
      parts: {
        input: roundMoney(inputCost, 8),
        output: roundMoney(outputCost, 8),
        cacheRead: roundMoney(cacheReadCost, 8),
        cacheWrite: roundMoney(cacheWriteCost, 8),
      },
      ...(matchedTierAbove !== null ? { tierAbove: matchedTierAbove } : {}),
      ...(tierMultiplier !== 1 ? { serviceTierMultiplier: tierMultiplier, serviceTier } : {}),
      ...(providerMultiplier !== 1 ? { providerMultiplier } : {}),
      ...(matchedRef ? { matchedRef } : {}),
    },
  };
}

/**
 * Settle the final cost & pricing metadata for one completed model request (P0 -> P6).
 */
function settleRequestEventCost(request = {}, context = {}) {
  const input = nonNegativeNumber(request.input, 0);
  const output = nonNegativeNumber(request.output, 0);
  const cacheRead = nonNegativeNumber(request.cacheRead, 0);
  const cacheWrite = nonNegativeNumber(request.cacheWrite, 0);
  const cacheWrite1h = nonNegativeNumber(request.cacheWrite1h, 0);
  const totalTokens = input + output + cacheRead + cacheWrite;
  const fxRate = normalizeFxRate(context.fxRate);

  const usageIncomplete = Boolean(
    request.usageIncomplete
    || (request.status !== 'failed'
      && totalTokens === 0
      && (nonNegativeNumber(request.outputChars) > 0 || nonNegativeNumber(request.streamedChars) > 0)),
  );

  // P0: Provider-reported billed cost (e.g. OpenRouter)
  const reportedCost = nonNegativeNumber(request.cost, 0);
  const providerReported = request.costFromProvider === true
    || (request.providerId === 'openrouter' && reportedCost > 0 && !context.modelRow?.pricing && context.provider?.billingMode !== 'plan' && context.provider?.billingMode !== 'free');
  if (providerReported && reportedCost >= 0 && !usageIncomplete) {
    return {
      usageIncomplete: false,
      costUsd: roundMoney(reportedCost, 8),
      costNative: roundMoney(reportedCost, 8),
      costCurrency: 'USD',
      fxRateToUsd: 1,
      pricingStatus: 'provider_reported',
      costBreakdown: {
        pricingStatus: 'provider_reported',
        currency: 'USD',
        reportedTotal: roundMoney(reportedCost, 8),
      },
    };
  }

  const resolved = resolveModelPricing({
    provider: context.provider,
    modelId: request.modelId,
    modelRow: context.modelRow,
    exactCatalogSources: context.exactCatalogSources,
    allCatalogs: context.allCatalogs,
    credentialType: context.credentialType,
    fxRate,
  });

  if (usageIncomplete) {
    return {
      usageIncomplete: true,
      costUsd: 0,
      costNative: 0,
      costCurrency: resolved.currency,
      fxRateToUsd: resolved.currency === 'CNY' ? fxRate : 1,
      pricingStatus: resolved.pricingStatus === 'plan' || resolved.pricingStatus === 'free'
        ? resolved.pricingStatus
        : 'unpriced',
      costBreakdown: {
        pricingStatus: resolved.pricingStatus === 'plan' || resolved.pricingStatus === 'free'
          ? resolved.pricingStatus
          : 'unpriced',
        currency: resolved.currency,
        usageIncomplete: true,
      },
    };
  }

  if (resolved.pricingStatus === 'plan') {
    const ref = resolved.referenceUsdRates
      ? computeCostFromRates({
          rates: resolved.referenceUsdRates,
          currency: 'USD',
          fxRate,
          usage: { input, output, cacheRead, cacheWrite, cacheWrite1h },
          api: request.api,
          modelId: request.modelId,
          serviceTier: request.serviceTier,
          pricingStatus: 'catalog_exact',
        })
      : null;
    return {
      usageIncomplete: false,
      costUsd: 0,
      costNative: 0,
      costCurrency: resolved.currency,
      fxRateToUsd: resolved.currency === 'CNY' ? fxRate : 1,
      pricingStatus: 'plan',
      costBreakdown: {
        pricingStatus: 'plan',
        currency: resolved.currency,
        ...(ref && ref.costUsd > 0 ? { referenceCostUsd: ref.costUsd } : {}),
        ...(resolved.matchedRef ? { matchedRef: resolved.matchedRef } : {}),
      },
    };
  }

  if (resolved.pricingStatus === 'free') {
    return {
      usageIncomplete: false,
      costUsd: 0,
      costNative: 0,
      costCurrency: resolved.currency,
      fxRateToUsd: resolved.currency === 'CNY' ? fxRate : 1,
      pricingStatus: 'free',
      costBreakdown: {
        pricingStatus: 'free',
        currency: resolved.currency,
      },
    };
  }

  if (resolved.rates) {
    const computed = computeCostFromRates({
      rates: resolved.rates,
      currency: resolved.currency,
      fxRate,
      usage: { input, output, cacheRead, cacheWrite, cacheWrite1h },
      api: request.api,
      modelId: request.modelId,
      serviceTier: request.serviceTier,
      providerMultiplier: resolved.providerMultiplier,
      matchedRef: resolved.matchedRef,
      pricingStatus: resolved.pricingStatus,
    });
    return {
      usageIncomplete: false,
      costUsd: computed.costUsd,
      costNative: computed.costNative,
      costCurrency: computed.costCurrency,
      fxRateToUsd: computed.fxRateToUsd,
      pricingStatus: resolved.pricingStatus,
      costBreakdown: computed.breakdown,
    };
  }

  // Fallback: if pi-ai itself computed a positive cost (e.g. a built-in provider
  // model not present in Studio SQLite), preserve that cost rather than zeroing it.
  if (reportedCost > 0) {
    return {
      usageIncomplete: false,
      costUsd: roundMoney(reportedCost, 8),
      costNative: roundMoney(reportedCost, 8),
      costCurrency: 'USD',
      fxRateToUsd: 1,
      pricingStatus: 'catalog_exact',
      costBreakdown: {
        pricingStatus: 'catalog_exact',
        currency: 'USD',
        reportedTotal: roundMoney(reportedCost, 8),
      },
    };
  }

  return {
    usageIncomplete: false,
    costUsd: 0,
    costNative: 0,
    costCurrency: resolved.currency,
    fxRateToUsd: resolved.currency === 'CNY' ? fxRate : 1,
    pricingStatus: 'unpriced',
    costBreakdown: {
      pricingStatus: 'unpriced',
      currency: resolved.currency,
    },
  };
}

module.exports = {
  BILLING_MODES,
  CURRENCIES,
  DEFAULT_USD_TO_CNY_RATE,
  PRICING_STATUSES,
  computeCostFromRates,
  extractCatalogCost,
  findInferredCatalogModel,
  getServiceTierMultiplier,
  hasPositiveRate,
  isDomesticProviderHint,
  isKnownFreeModelId,
  isKnownPlanProvider,
  isLocalBaseUrl,
  normalizeBillingMode,
  normalizeCurrency,
  normalizeFxRate,
  normalizeModelIdForInference,
  normalizeModelPricingConfig,
  normalizeProviderBillingConfig,
  resolveModelPricing,
  roundMoney,
  settleRequestEventCost,
};

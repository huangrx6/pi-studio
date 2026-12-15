const test = require('node:test');
const assert = require('node:assert/strict');
const {
  computeCostFromRates,
  extractCatalogCost,
  normalizeModelIdForInference,
  normalizeModelPricingConfig,
  resolveModelPricing,
  settleRequestEventCost,
} = require('../../electron/main/domains/usage/pricing-engine.cjs');

const SAMPLE_OFFICIAL_CATALOG = [
  {
    id: 'anthropic',
    name: 'Anthropic',
    baseUrl: 'https://api.anthropic.com',
    models: [
      {
        id: 'claude-sonnet-4-6',
        name: 'Claude Sonnet 4.6',
        cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
      },
    ],
  },
  {
    id: 'google',
    name: 'Google',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    models: [
      {
        id: 'gemini-3.1-pro-preview',
        name: 'Gemini 3.1 Pro Preview',
        cost: {
          input: 2,
          output: 12,
          cacheRead: 0.2,
          cacheWrite: 0,
          tiers: [{ inputTokensAbove: 200_000, input: 4, output: 18, cacheRead: 0.4, cacheWrite: 0 }],
        },
      },
    ],
  },
];

test('P0: provider-reported cost takes top priority', () => {
  const settled = settleRequestEventCost({
    providerId: 'openrouter',
    modelId: 'anthropic/claude-sonnet-4-6',
    status: 'done',
    input: 1000,
    output: 500,
    cost: 0.012345,
    costFromProvider: true,
  }, { allCatalogs: SAMPLE_OFFICIAL_CATALOG });

  assert.equal(settled.pricingStatus, 'provider_reported');
  assert.equal(settled.costUsd, 0.012345);
  assert.equal(settled.costCurrency, 'USD');
});

test('P1: plan providers and local/free endpoints never report pay-as-you-go charges', () => {
  const planSettled = settleRequestEventCost({
    providerId: 'qwen-token-plan-cn',
    modelId: 'qwen3.8-max',
    status: 'done',
    input: 10_000,
    output: 2_000,
    cost: 0,
  }, {
    provider: { id: 'qwen-token-plan-cn', baseUrl: 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1' },
    allCatalogs: SAMPLE_OFFICIAL_CATALOG,
  });
  assert.equal(planSettled.pricingStatus, 'plan');
  assert.equal(planSettled.costUsd, 0);

  const localSettled = settleRequestEventCost({
    providerId: 'ollama',
    modelId: 'qwen3:32b',
    status: 'done',
    input: 5_000,
    output: 1_000,
    cost: 0,
  }, {
    provider: { id: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1' },
    allCatalogs: SAMPLE_OFFICIAL_CATALOG,
  });
  assert.equal(localSettled.pricingStatus, 'free');
  assert.equal(localSettled.costUsd, 0);

  const oauthPlan = settleRequestEventCost({
    providerId: 'openai-codex',
    modelId: 'gpt-5.4',
    status: 'done',
    input: 10_000,
    output: 1_000,
    cost: 0,
  }, {
    provider: { id: 'openai-codex', baseUrl: 'https://chatgpt.com/backend-api' },
    credentialType: 'oauth',
    allCatalogs: SAMPLE_OFFICIAL_CATALOG,
  });
  assert.equal(oauthPlan.pricingStatus, 'plan');
});

test('P2: user CNY model pricing freezes native CNY amount and converts USD accurately', () => {
  const settled = settleRequestEventCost({
    providerId: 'bailian',
    modelId: 'qwen-max-custom',
    status: 'done',
    input: 500_000,
    output: 250_000,
    cacheRead: 500_000,
    cacheWrite: 0,
  }, {
    provider: { id: 'bailian', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', pricingMultiplier: 0.5 },
    modelRow: {
      providerId: 'bailian',
      modelId: 'qwen-max-custom',
      pricing: {
        billingMode: 'auto',
        currency: 'CNY',
        input: 4,
        output: 12,
        cacheRead: 0.4,
        cacheWrite: 0,
      },
    },
    fxRate: 7.2,
  });

  // 0.5M * 4 + 0.25M * 12 + 0.5M * 0.4 = 2 + 3 + 0.2 = 5.2 CNY (user override bypasses provider multiplier)
  assert.equal(settled.pricingStatus, 'user_override');
  assert.equal(settled.costCurrency, 'CNY');
  assert.equal(settled.fxRateToUsd, 7.2);
  assert.equal(settled.costNative, 5.2);
  assert.ok(Math.abs(settled.costUsd - (5.2 / 7.2)) < 1e-6);
});

test('model factor follows live prices, scales every tier once and replaces the source default', () => {
  const provider = { id: 'example', pricingMultiplier: 0.5, pricingCurrency: 'CNY' };
  const cost = { input: 2, output: 10, cacheRead: 0.8, cacheWrite: 2.5, cacheWrite1h: 4,
    tiers: [{ inputTokensAbove: 200_000, input: 4, output: 15, cacheRead: 1, cacheWrite: 3, cacheWrite1h: 8 }] };
  const context = { provider, modelId: 'm', exactCatalogSources: [{ id: 'm', cost }], fxRate: 7 };
  const pricing = { billingMode: 'auto', pricingMultiplier: 0.25 };
  const modelRow = { pricing };
  assert.deepEqual(normalizeModelPricingConfig(JSON.stringify(pricing)), pricing);
  assert.equal(resolveModelPricing(context).usdCost.input, 1);
  const resolved = resolveModelPricing({ ...context, modelRow });
  assert.equal(resolved.modelMultiplier, 0.25);
  assert.equal(resolved.providerMultiplier, 1);
  assert.equal(resolved.usdCost.cacheWrite1h, 1);
  assert.equal(resolved.rates.input, 3.5);
  assert.deepEqual(resolved.usdCost.tiers[0], { inputTokensAbove: 200_000, input: 1, output: 3.75, cacheRead: 0.25, cacheWrite: 0.75, cacheWrite1h: 2 });
  const bill = settleRequestEventCost({ modelId: 'm', input: 500_000, cacheWrite: 500_000, cacheWrite1h: 500_000 }, { ...context, modelRow });
  assert.equal(bill.costNative, 10.5);
  assert.equal(bill.costUsd, 1.5);
  assert.equal(bill.costBreakdown.modelMultiplier, 0.25);
  assert.equal(bill.costBreakdown.providerMultiplier, undefined);
  cost.input = 4;
  assert.equal(resolveModelPricing({ ...context, modelRow }).usdCost.input, 1);
  assert.equal(resolveModelPricing({ ...context, modelRow: { pricing: { pricingMultiplier: 1 } } }).usdCost.input, 4);
  assert.equal(resolveModelPricing({ ...context, modelRow: { pricing: { input: 8, pricingMultiplier: 0.1 } } }).usdCost.input, 8);
});

test('model multiplier cannot invent prices or discount provider bills, subscriptions or free models', () => {
  const context = { provider: { id: 'gateway', pricingMultiplier: 0.5 },
    modelId: 'anthropic/claude-sonnet-4-6', allCatalogs: SAMPLE_OFFICIAL_CATALOG,
    modelRow: { pricing: { pricingMultiplier: 0.25 } } };
  const request = { providerId: 'gateway', modelId: context.modelId, input: 1_000_000 };
  const estimate = settleRequestEventCost(request, context);
  assert.equal(estimate.costUsd, 0.75);
  assert.equal(estimate.pricingStatus, 'catalog_inferred');
  assert.equal(estimate.costBreakdown.pricingStatus, 'catalog_inferred');
  assert.equal(estimate.costBreakdown.modelMultiplier, 0.25);
  const actual = settleRequestEventCost({ ...request, costFromProvider: true, cost: 5 }, context);
  assert.equal(actual.costUsd, 5);
  assert.equal(actual.pricingStatus, 'provider_reported');
  assert.equal(resolveModelPricing({ ...context, allCatalogs: [] }).pricingStatus, 'unpriced');
  assert.equal(resolveModelPricing({ ...context, provider: { allowInferredPricing: false } }).pricingStatus, 'unpriced');
  for (const billingMode of ['free', 'plan']) {
    const result = settleRequestEventCost(request, { ...context, provider: { billingMode } });
    assert.equal(result.pricingStatus, billingMode);
    assert.equal(result.costUsd, 0);
  }
  for (const value of [0, -1, 0.00001, 'bad', 1001]) {
    assert.equal(normalizeModelPricingConfig({ pricingMultiplier: value }), null);
  }
});

test('P3/P4: tiered long-context pricing, 1h cache write, and OpenAI service_tier multipliers', () => {
  // Gemini > 200k input jumps to tier 2 (input=4, output=18, cacheRead=0.4)
  const over200k = settleRequestEventCost({
    providerId: 'google',
    modelId: 'gemini-3.1-pro-preview',
    status: 'done',
    input: 50_000,
    cacheRead: 200_000,
    output: 10_000,
  }, {
    provider: { id: 'google', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', builtin: true },
    exactCatalogSources: [SAMPLE_OFFICIAL_CATALOG[1].models[0]],
    allCatalogs: SAMPLE_OFFICIAL_CATALOG,
  });
  // Total input 250k > 200k => 0.05*4 + 0.2*0.4 + 0.01*18 = 0.2 + 0.08 + 0.18 = 0.46
  assert.equal(over200k.pricingStatus, 'catalog_exact');
  assert.equal(over200k.costUsd, 0.46);
  assert.equal(over200k.costBreakdown.tierAbove, 200_000);

  // Anthropic 1h cache write charges 2x base input while 5m uses cacheWrite rate
  const anthropicCache = computeCostFromRates({
    rates: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
    currency: 'USD',
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 1_000_000, cacheWrite1h: 500_000 },
  });
  // 0.5M * 3.75 + 0.5M * 6 = 1.875 + 3 = 4.875
  assert.equal(anthropicCache.costUsd, 4.875);

  // OpenAI Responses priority tier = 2x
  const priority = computeCostFromRates({
    rates: { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 0 },
    currency: 'USD',
    api: 'openai-responses',
    modelId: 'gpt-5.4',
    serviceTier: 'priority',
    usage: { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 },
  });
  assert.equal(priority.costUsd, 4);
  assert.equal(priority.breakdown.serviceTierMultiplier, 2);
});

test('a vendor-qualified ID prefers its own reference over earlier relay quotes', () => {
  const relay = { id: 'other', models: [{ id: 'claude-sonnet-4-6', cost: { input: 10 } }] };
  const ref = resolveModelPricing({
    provider: { id: 'example' }, modelId: 'anthropic/claude-sonnet-4-6:thinking',
    allCatalogs: [[relay], SAMPLE_OFFICIAL_CATALOG],
  });
  assert.equal(ref.matchedRef, 'anthropic/claude-sonnet-4-6');
  assert.equal(ref.rates.input, 3);
  const exact = resolveModelPricing({
    provider: { id: 'example' }, modelId: 'anthropic/claude-sonnet-4-6:thinking',
    allCatalogs: [[relay], SAMPLE_OFFICIAL_CATALOG], exactCatalogSources: relay.models,
  });
  assert.equal(exact.rates.input, 10);
});

test('P5: relay base-model inference normalizes prefixes and applies provider multiplier', () => {
  assert.equal(normalizeModelIdForInference('us.anthropic.claude-sonnet-4-6-v1:0'), 'claude-sonnet-4-6');
  assert.equal(normalizeModelIdForInference('anthropic/claude-sonnet-4-6:thinking'), 'claude-sonnet-4-6');

  const inferred = resolveModelPricing({
    provider: { id: 'my-relay', baseUrl: 'https://relay.example.com/v1', pricingMultiplier: 0.5, allowInferredPricing: true },
    modelId: 'anthropic/claude-sonnet-4-6',
    allCatalogs: SAMPLE_OFFICIAL_CATALOG,
  });
  assert.equal(inferred.pricingStatus, 'user_override');
  assert.equal(inferred.usdCost.input, 1.5);
  assert.equal(inferred.usdCost.output, 7.5);
  assert.equal(inferred.matchedRef, 'anthropic/claude-sonnet-4-6');

  const disabledInference = resolveModelPricing({
    provider: { id: 'my-relay', baseUrl: 'https://relay.example.com/v1', allowInferredPricing: false },
    modelId: 'anthropic/claude-sonnet-4-6',
    allCatalogs: SAMPLE_OFFICIAL_CATALOG,
  });
  assert.equal(disabledInference.pricingStatus, 'unpriced');
});

test('P6: streaming missing usage is flagged as usageIncomplete and unpriced', () => {
  const incomplete = settleRequestEventCost({
    providerId: 'anthropic',
    modelId: 'claude-sonnet-4-6',
    status: 'done',
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    outputChars: 420,
  }, {
    provider: { id: 'anthropic', baseUrl: 'https://api.anthropic.com', builtin: true },
    exactCatalogSources: [SAMPLE_OFFICIAL_CATALOG[0].models[0]],
    allCatalogs: SAMPLE_OFFICIAL_CATALOG,
  });
  assert.equal(incomplete.usageIncomplete, true);
  assert.equal(incomplete.pricingStatus, 'unpriced');
  assert.equal(incomplete.costUsd, 0);
});

test('extractCatalogCost parses models.dev snake_case fields and context_over_200k tier', () => {
  const extracted = extractCatalogCost({
    cost: {
      input: 1.25,
      output: 10,
      cache_read: 0.125,
      cache_write: 0,
      context_over_200k: { input: 2.5, output: 15, cache_read: 0.25 },
    },
  });
  assert.equal(extracted.hasPositiveRates, true);
  assert.equal(extracted.cost.cacheRead, 0.125);
  assert.equal(extracted.cost.tiers.length, 1);
  assert.equal(extracted.cost.tiers[0].inputTokensAbove, 200_000);
  assert.equal(extracted.cost.tiers[0].input, 2.5);
});

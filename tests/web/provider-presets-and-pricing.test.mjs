import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PROVIDER_PRESETS,
  apiSpecShortLabel,
  findProviderPreset,
  isLocalProviderBaseUrl,
  nextAvailableProviderId,
} from '../../web/src/features/models/provider-presets.ts';
import {
  formatCompactRateGlance,
  formatPricingStatusText,
  formatUnitRate,
  reasoningLevelPills,
} from '../../web/src/features/models/model-pricing-presentation.ts';

test('provider presets cover major international, China, gateway, and local sources with valid protocols', () => {
  const ids = new Set();
  const validApis = new Set(['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai']);
  for (const preset of PROVIDER_PRESETS) {
    assert.ok(!ids.has(preset.id), `duplicate preset id: ${preset.id}`);
    ids.add(preset.id);
    assert.ok(preset.protocols.length > 0, `preset ${preset.id} has protocols`);
    assert.ok(validApis.has(preset.defaultApi), `preset ${preset.id} has valid defaultApi`);
    for (const protocol of preset.protocols) {
      assert.ok(validApis.has(protocol.api), `preset ${preset.id} protocol ${protocol.api} valid`);
    }
  }
  const deepseek = findProviderPreset('deepseek-2');
  assert.equal(deepseek?.id, 'deepseek');
  assert.ok(deepseek?.protocols.some((p) => p.api === 'anthropic-messages'));
  assert.ok(deepseek?.protocols.some((p) => p.api === 'openai-completions'));
  assert.equal(findProviderPreset('zai-coding-cn')?.id, 'zhipu-coding');
  assert.equal(nextAvailableProviderId('openai', ['openai', 'openai-2']), 'openai-3');
  assert.equal(nextAvailableProviderId('custom', ['openai']), '');
  assert.equal(isLocalProviderBaseUrl('http://127.0.0.1:11434/v1'), true);
  assert.equal(isLocalProviderBaseUrl('http://localhost:1234/v1'), true);
  assert.equal(isLocalProviderBaseUrl('https://api.openai.com/v1'), false);
  assert.equal(apiSpecShortLabel('anthropic-messages'), 'Anthropic');
  assert.equal(apiSpecShortLabel('openai-responses'), 'OpenAI Responses');
});

test('model pricing presentation converts currencies, formats compact rates, and builds level pills', () => {
  assert.equal(formatUnitRate(4, 'USD', 'USD', 7.2), '$4');
  assert.equal(formatUnitRate(0.2, 'USD', 'USD', 7.2), '$0.2');
  assert.equal(formatUnitRate(0, 'USD', 'USD', 7.2, { zeroAsDash: true }), '-');
  assert.equal(formatUnitRate(2, 'USD', 'CNY', 7.2), '¥14.4');
  assert.equal(formatUnitRate(7.2, 'CNY', 'USD', 7.2), '$1');
  assert.deepEqual(reasoningLevelPills(['off', 'low', 'medium', 'high', 'xhigh']), ['Low', 'Medium', 'High', 'XHigh']);

  const glanceBilled = formatCompactRateGlance({
    pricingStatus: 'catalog_exact',
    currency: 'USD',
    rates: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
    providerMultiplier: 0.5,
    matchedRef: 'anthropic/claude-sonnet',
  }, 'USD', 7.2);
  assert.equal(glanceBilled.tone, 'billed');
  assert.equal(glanceBilled.text, '$3 / $15');

  const glancePlan = formatCompactRateGlance({
    pricingStatus: 'plan',
    currency: 'CNY',
    rates: null,
    providerMultiplier: 1,
    matchedRef: '',
  }, 'CNY', 7.2);
  assert.equal(glancePlan.tone, 'plan');
  assert.equal(glancePlan.text, '套餐内');

  assert.equal(formatPricingStatusText({
    pricingStatus: 'unpriced',
    currency: 'USD',
    rates: null,
    providerMultiplier: 1,
    matchedRef: '',
  }), '未匹配目录价 · 点击设置');
});

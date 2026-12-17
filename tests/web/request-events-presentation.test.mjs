import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildEventDiagnostics,
  buildPaginationItems,
  formatCacheHitRate,
  formatCompactTokens,
  formatEventCost,
  formatLatency,
  formatModelHeading,
  formatModelSubline,
  formatSpeed,
} from '../../web/src/features/usage/request-events-presentation.ts';

test('compact token, latency, speed, and cache hit formatting match specification', () => {
  assert.equal(formatCompactTokens(495), '495');
  assert.equal(formatCompactTokens(3_680), '3.68K');
  assert.equal(formatCompactTokens(270_000), '270K');
  assert.equal(formatCompactTokens(273_330), '273.33K');
  assert.equal(formatCompactTokens(1_240_000), '1.24M');
  assert.equal(formatCompactTokens(0, true), '—');

  assert.equal(formatLatency(420), '420ms');
  assert.equal(formatLatency(13_900), '13.9s');
  assert.equal(formatLatency(72_000), '1m 12s');

  assert.equal(formatSpeed(329.52, 495), '329.5 tok/s');
  assert.equal(formatSpeed(100, 0), '—');
  assert.equal(formatSpeed(100, 50, true), '—');

  assert.deepEqual(formatCacheHitRate(0.987), { label: '98.7%', tone: 'good' });
  assert.deepEqual(formatCacheHitRate(0.55), { label: '55.0%', tone: 'normal' });
  assert.deepEqual(formatCacheHitRate(0.22), { label: '22.0%', tone: 'warn' });
  assert.deepEqual(formatCacheHitRate(null), { label: '—', tone: 'none' });
});

test('multi-currency and multi-status event cost formatting is lossless for native CNY', () => {
  const nativeCnyEvent = {
    pricingStatus: 'user_override',
    costUsd: 5.2 / 7.2,
    costNative: 5.2,
    costCurrency: 'CNY',
    fxRateToUsd: 7.2,
    costBreakdown: null,
    usageIncomplete: false,
  };
  // Even if display FX changes to 7.5, native CNY stays exact 5.20
  assert.equal(formatEventCost(nativeCnyEvent, 'CNY', 7.5).label, '¥5.20');
  assert.equal(formatEventCost(nativeCnyEvent, 'USD', 7.5).label, '$0.72');

  const planEvent = { ...nativeCnyEvent, pricingStatus: 'plan', costUsd: 0, costNative: 0 };
  assert.equal(formatEventCost(planEvent, 'USD', 7.2).label, '套餐内');

  const freeEvent = { ...nativeCnyEvent, pricingStatus: 'free', costUsd: 0, costNative: 0 };
  assert.equal(formatEventCost(freeEvent, 'USD', 7.2).label, '免费');

  const unpricedEvent = { ...nativeCnyEvent, pricingStatus: 'unpriced', costUsd: 0, costNative: 0 };
  assert.equal(formatEventCost(unpricedEvent, 'USD', 7.2).label, '—');

  const inferredEvent = { ...nativeCnyEvent, pricingStatus: 'catalog_inferred', costCurrency: 'USD', costUsd: 0.06, costNative: 0.06 };
  assert.equal(formatEventCost(inferredEvent, 'USD', 7.2).label, '~$0.06');
});

test('model heading, adaptive subline, and diagnostics', () => {
  assert.equal(formatModelHeading({ displayName: 'Gemini 4 Neon', reasoning: 'high' }), 'Gemini 4 Neon (High)');
  assert.equal(formatModelHeading({ displayName: 'GPT-5', reasoning: 'off' }), 'GPT-5');

  const convEvent = { sourceKind: 'conversation', conversationTitle: '排查白屏', attempt: 1 };
  assert.equal(formatModelSubline(convEvent, false), '排查白屏');
  assert.equal(formatModelSubline(convEvent, true), '');
  const redraw = { ...convEvent, sourceKind: 'diagram' };
  assert.equal(formatModelSubline(redraw, false), '画板图解 · 排查白屏');
  assert.equal(formatModelSubline(redraw, true), '画板图解');

  const subagentRetry = { sourceKind: 'subagent', conversationTitle: '代码审查', attempt: 2 };
  assert.equal(formatModelSubline(subagentRetry, false), '子智能体 · 代码审查 · 重试 #2');
  assert.equal(formatModelSubline(subagentRetry, true), '子智能体 · 重试 #2');

  const diagnostics = buildEventDiagnostics({
    usageIncomplete: false,
    outcome: 'length',
    attempt: 2,
    cacheHitRatio: 0.2,
    ttftMs: 12_000,
    costBreakdown: { tierAbove: 200_000, providerMultiplier: 0.5 },
  });
  assert.equal(diagnostics.length, 6);
  assert.match(diagnostics.at(-1).text, /来源默认倍率 ×0.5/);
  const modelRate = buildEventDiagnostics({ costBreakdown: { modelMultiplier: 1 } });
  assert.match(modelRate[0].text, /模型倍率 ×1/);
});

test('buildPaginationItems produces compact page sequences with ellipsis', () => {
  assert.deepEqual(buildPaginationItems(1, 1), [1]);
  assert.deepEqual(buildPaginationItems(3, 6), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(buildPaginationItems(2, 12), [1, 2, 3, 4, 'ellipsis', 12]);
  assert.deepEqual(buildPaginationItems(6, 12), [1, 'ellipsis', 5, 6, 7, 'ellipsis', 12]);
  assert.deepEqual(buildPaginationItems(11, 12), [1, 'ellipsis', 9, 10, 11, 12]);
});

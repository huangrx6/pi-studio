import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildContextBreakdown,
  compactTokens,
  contextCacheUsage,
  contextUsage,
  usageTokens,
} from '../../web/src/features/conversation/composer/context-usage.ts';

test('a request\'s context size adds input, cache and output', () => {
  assert.equal(usageTokens({ input: 1_000, output: 200, cacheRead: 3_000, cacheWrite: 50 }), 4_250);
  assert.equal(usageTokens({ input: 900, output: 100 }), 1_000);
  // Providers that only report a total still produce a reading.
  assert.equal(usageTokens({ totalTokens: 12_345 }), 12_345);
  assert.equal(usageTokens(undefined), 0);
  assert.equal(usageTokens({ input: 'x', output: -5 }), 0);
});

test('the newest usage reading wins and becomes a percentage of the window', () => {
  const messages = [
    { role: 'user', timestamp: 1 },
    { role: 'assistant', timestamp: 2, usage: { input: 20_000, output: 1_000, cacheRead: 4_000, cacheWrite: 0 } },
    { role: 'user', timestamp: 3 },
    { role: 'assistant', timestamp: 4, usage: { input: 60_000, output: 2_000, cacheRead: 10_000, cacheWrite: 0 } },
  ];
  assert.deepEqual(contextUsage(messages, 128_000), {
    usedTokens: 72_000,
    contextWindow: 128_000,
    percent: 56,
    at: 4,
  });
  // No window means no percentage, but the reading is still reported.
  assert.deepEqual(contextUsage(messages, 0), {
    usedTokens: 72_000,
    contextWindow: 0,
    percent: 0,
    at: 4,
  });
  assert.equal(contextUsage([], 128_000), null);
  assert.equal(contextUsage([{ role: 'user', timestamp: 1 }], 128_000), null);
  // A compaction leaves a smaller reading behind, so the gauge drops with it.
  assert.deepEqual(
    contextUsage([
      { role: 'assistant', timestamp: 4, usage: { input: 60_000, output: 2_000, cacheRead: 10_000, cacheWrite: 0 } },
      { role: 'assistant', timestamp: 5, usage: { input: 6_400, output: 300, cacheRead: 0, cacheWrite: 0 } },
    ], 128_000).percent,
    5,
  );
});

test('percent is capped at 100 when a reading exceeds the window', () => {
  const usage = contextUsage([{ role: 'assistant', usage: { input: 300_000 } }], 128_000);
  assert.equal(usage.percent, 100);
});

test('token labels stay compact across magnitudes', () => {
  assert.equal(compactTokens(940), '940');
  assert.equal(compactTokens(12_400), '12.4k');
  assert.equal(compactTokens(108_800), '109k');
  assert.equal(compactTokens(1_048_576), '1.0M');
  assert.equal(compactTokens(12_000_000), '12M');
  assert.equal(compactTokens(undefined), '0');
});

test('contextCacheUsage splits reused cache from new step input', () => {
  const split = contextCacheUsage([
    { role: 'assistant', usage: { input: 3_000, cacheRead: 95_000, cacheWrite: 2_000, output: 500 } },
  ]);
  assert.deepEqual(split, {
    inputTokens: 3_000,
    cacheReadTokens: 95_000,
    cacheWriteTokens: 2_000,
    outputTokens: 500,
    newInputTokens: 5_000,
    promptTokens: 100_000,
    cacheReusePercent: 95,
    newInputPercent: 5,
  });
  assert.equal(contextCacheUsage([{ role: 'user' }]), null);
});

test('buildContextBreakdown scales real trace sections to used tokens and remaining space', () => {
  const rows = buildContextBreakdown(100_000, 200_000, {
    userChars: 10_000,
    assistantChars: 40_000,
    toolResultChars: 10_000,
    systemChars: 20_000,
    toolDefinitionCount: 15,
    estimatedChars: 100_000,
    breakdown: {
      systemPromptChars: 8_000,
      rulesChars: 6_000,
      skillsChars: 4_000,
      subagentsChars: 2_000,
      systemToolsChars: 12_000,
      systemToolCount: 10,
      mcpToolsChars: 5_000,
      mcpToolCount: 3,
      extensionToolsChars: 3_000,
      extensionToolCount: 2,
      otherOverheadChars: 0,
    },
  });
  const byKey = new Map(rows.map((row) => [row.key, row]));
  assert.equal(byKey.get('messages')?.tokens, 60_000);
  assert.equal(byKey.get('systemPrompt')?.tokens, 8_000);
  assert.equal(byKey.get('rules')?.tokens, 6_000);
  assert.equal(byKey.get('skills')?.tokens, 4_000);
  assert.equal(byKey.get('subagents')?.tokens, 2_000);
  assert.equal(byKey.get('systemTools')?.count, 10);
  assert.equal(byKey.get('mcpTools')?.count, 3);
  assert.equal(byKey.get('plugins')?.count, 2);
  assert.equal(byKey.get('remaining')?.tokens, 100_000);
  assert.equal(byKey.get('remaining')?.percent, 50);
});

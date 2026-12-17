/** Exercise request details in the desktop shell with synthetic IPC results. Build first. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const output = fileURLToPath(new URL('../../.qa/request-detail/', import.meta.url));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
const workspace = path.join(profile, 'demo');
await mkdir(workspace);
const plan = {
  requestId: 'req-001', providerId: 'example', providerName: '示例来源', modelId: 'deepseek-v4.1-flash',
  displayName: 'DeepSeek V4.1 Flash', reasoning: 'max', api: 'openai-completions',
  startedAt: new Date('2026-12-16T23:20:26').getTime(), durationMs: 5300, ttftMs: 3300, tps: 48,
  status: 'done', outcome: 'done', stopReason: 'stop', attempt: 1, errorMessage: '',
  sourceKind: 'conversation', conversationExists: true, conversationPublicId: 'example-001',
  conversationTitle: '整理项目笔记', hasTrace: true, inputTokens: 13368, outputTokens: 96,
  cacheReadTokens: 0, cacheWriteTokens: 0, cacheWrite1hTokens: 0, cacheHitRatio: null,
  costUsd: 0, costNative: 0, costCurrency: 'USD', pricingStatus: 'plan',
  costBreakdown: { matchedRef: 'deepseek-v4.1-flash', referenceCostUsd: 0.0021 },
};
const metered = {
  ...plan, requestId: 'req-002', displayName: 'Weave demo model with a long name',
  pricingStatus: 'catalog_exact', cacheReadTokens: 98765, cacheWriteTokens: 2400, cacheWrite1hTokens: 1200,
  cacheHitRatio: 0.86, costUsd: 0.03930025, costNative: 0.03930025, hasTrace: false,
  costBreakdown: {
    matchedRef: 'model-'.repeat(16), currency: 'USD',
    rates: { input: 2, output: 5, cacheRead: 0.05, cacheWrite: 3 },
    parts: { input: 0.026736, output: 0.00048, cacheRead: 0.00493825, cacheWrite: 0.0072 },
  },
};
const failed = { ...plan, requestId: 'req-003', displayName: 'Demo', outcome: 'failed', status: 'failed',
  pricingStatus: 'unpriced', costBreakdown: null, usageIncomplete: true, stopReason: 'error',
  errorMessage: '连接超时，请稍后重试。', ttftMs: null, hasTrace: false, inputTokens: 0, outputTokens: 0 };

let app;
try {
  const desktop = await launchTestDesktop(workspace, profile, 1396, 872);
  app = desktop.app;
  const { page } = desktop;
  await app.evaluate(({ ipcMain }, items) => {
    const set = (channel, handler) => {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (_, payload) => handler(payload));
    };
    const text = '请整理项目笔记，归纳本周已完成的工作。\n\n把待确认的事项放到最后，注明需要补充的材料。';
    const system = '你是一名项目助手。请使用简体中文回复。';
    const trace = {
      messages: [system, text].map((text, index) => ({ index, role: index ? 'user' : 'system', content: [{ type: 'text', text }] })),
      tools: Array.from({ length: 18 }, (_, i) => ({ name: 'demo_' + i, description: '示例工具', parameters: {} })),
      stats: { estimatedChars: text.length + system.length + 1024 },
    };
    set('pi:usage-request-events', () => ({
      items, totalCount: items.length, nextCursor: null, collectionEnabled: true, displayCurrency: 'USD', usdToCnyRate: 7.2,
      summary: { totalRequests: 3, successCount: 2, failedCount: 1, planCount: 1, unpricedCount: 1,
        avgCacheHitRatio: null, medianDurationMs: 5300, totalCostUsd: items[1].costUsd, totalNativeUsd: items[1].costUsd, totalNativeCny: 0 },
    }));
    set('pi:usage-request-event-detail', ({ requestId }) => requestId === items[0].requestId ? { trace } : { traceUnavailableReason: 'not_captured' });
    set('pi:provider-models', () => ({ billingMode: 'auto', pricingMultiplier: 1, models: [] }));
  }, [plan, metered, failed]);

  const drawer = page.locator('.req-detail-drawer');
  const capture = async (name, target = drawer) => {
    await page.mouse.move(0, 0);
    await target.screenshot({ path: path.join(output, name + '.png'), scale: 'css', animations: 'disabled' });
    const overflow = await drawer.evaluate(el => [...el.querySelectorAll('.req-detail-scroll, .req-cost-table, .request-inspector-top, .request-inspector-list, .req-detail-header, .req-pricing-editor')]
      .filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.className));
    assert.deepEqual(overflow, [], name + ' should fit without horizontal scrolling');
  };
  async function press(target) {
    await target.hover();
    await page.waitForTimeout(220);
    const before = await target.boundingBox();
    const feedback = () => target.evaluate(el => {
      const style = getComputedStyle(el);
      return [style.backgroundColor, style.opacity];
    });
    const idle = await feedback();
    await page.mouse.down();
    await page.waitForTimeout(60);
    assert.deepEqual(await target.boundingBox(), before);
    await page.waitForTimeout(100);
    assert.notDeepEqual(await feedback(), idle, 'press should have a visible response');
    assert.deepEqual(await target.boundingBox(), before);
    assert.equal(await target.evaluate(el => getComputedStyle(el).scale), 'none');
    await page.mouse.up();
  }
  async function open(theme) {
    await page.locator('.spatial-shell').waitFor();
    await page.evaluate(theme => {
      localStorage.setItem('pi-studio:preferences', JSON.stringify({ theme }));
      localStorage.setItem('studio.detail.md', '320');
    }, theme);
    await page.reload();
    await page.locator('.spatial-shell').waitFor();
    await page.locator('.launch-screen').waitFor({ state: 'hidden' });
    await page.keyboard.press('ControlOrMeta+Backslash');
    await page.locator('.spatial-drawer-links').getByText('系统设置', { exact: true }).click();
    await press(page.locator('.settings-nav-row').filter({ hasText: '调用记录' }));
    await press(page.locator('.req-event-row').first());
    await drawer.waitFor();
    await page.waitForTimeout(400);
  }
  const tab = name => drawer.getByRole('tab', { name });
  const button = name => drawer.getByRole('button', { name, exact: true });
  await open('dark');
  await capture('docked', page);
  await capture('compact');
  await tab('发送载荷').click();
  await drawer.locator('.request-message[open]').waitFor();
  assert.equal(await drawer.locator('.request-inspector-footer').count(), 0);
  await capture('compact-payload');
  const measure = selector => drawer.locator(selector).boundingBox();
  const segments = await measure('.request-inspector-tabs');
  const field = await measure('.request-inspector-search');
  assert.equal(segments.x, field.x);
  assert.equal(segments.width, field.width);
  await press(button('放大面板'));
  await page.waitForTimeout(400);
  await capture('payload');
  const search = drawer.getByLabel('搜索请求内容');
  await search.fill('不存在的测试消息');
  await drawer.getByText('没有匹配的内容').waitFor();
  await button('清空搜索').click();
  await drawer.getByRole('button', { name: /工具定义/ }).click();
  await button('下一页').click();
  await drawer.getByText('demo_17', { exact: true }).waitFor();
  await tab('发送载荷').press('ArrowLeft');
  await drawer.locator('.req-detail-topbar strong').click();
  const timing = drawer.locator('.req-timing-legend');
  await timing.waitFor();
  await capture('overview');
  const bounds = await timing.boundingBox();
  await button('调整计费').click();
  await button('模型计费方式').waitFor();
  await capture('pricing');
  assert.deepEqual(await timing.boundingBox(), bounds);
  await button('取消').click();
  await button('下一条').click();
  await capture('metered');
  await button('还原面板').click();
  await page.waitForTimeout(400);
  await capture('compact-metered');
  const selected = page.locator('.req-event-row.is-selected');
  assert.match(await selected.innerText(), /long name/);
  assert.equal(await page.locator('.req-event-row').first().evaluate(el => getComputedStyle(el).boxShadow), 'none');
  await button('调整计费').click();
  await button('模型计费方式').waitFor();
  await page.waitForTimeout(420);
  await button('模型计费方式').click();
  await page.getByText('手填最终单价', { exact: true }).last().click();
  await drawer.locator('.req-pricing-grid input').last().scrollIntoViewIfNeeded();
  await capture('compact-editor');
  await button('下一条').click();
  await capture('failed');
  await tab('发送载荷').click();
  await drawer.locator('.req-detail-payload-empty').waitFor();
  assert.equal(await drawer.locator('.request-message').count(), 0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open('light');
  await capture('light');
  assert.equal(await drawer.evaluate(el => getComputedStyle(el).getPropertyValue('--motion-press').trim()), '0ms');
  await button('放大面板').click();
  await page.waitForTimeout(400);
  await capture('light-overview');
  console.log('Request list, press geometry, detail sizes, pricing, payload, pagination and navigation passed.');
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}

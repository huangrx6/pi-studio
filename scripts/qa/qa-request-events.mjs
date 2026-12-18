/** Exercise request details in the desktop shell with synthetic IPC results. Build first. */
import assert from 'node:assert/strict';
import { checkPanelEdges } from './fixtures/panel-edges.mjs';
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
  requestId: 'req-12345678-abcd-4567-89ab-987654321000.14', providerId: 'example', providerName: '示例来源', modelId: 'deepseek-v4.1-flash',
  providerResponseId: 'response_' + '0123456789abcdef'.repeat(4), durableTaskId: '27',
  workspace: '/Users/example/Documents/projects/long-workspace-path/learning-scout',
  displayName: 'DeepSeek V4.1 Flash', reasoning: 'max', api: 'openai-completions',
  startedAt: new Date('2026-12-16T23:20:26').getTime(), durationMs: 5300, ttftMs: 3300, tps: 48,
  status: 'done', outcome: 'done', stopReason: 'stop', attempt: 1, errorMessage: '',
  sourceKind: 'conversation', conversationExists: true, conversationPublicId: 'example-001',
  conversationTitle: '整理项目笔记', hasTrace: true, inputTokens: 13368, outputTokens: 96,
  cacheReadTokens: 0, cacheWriteTokens: 0, cacheWrite1hTokens: 0, cacheHitRatio: null,
  costUsd: 0, costNative: 0, costCurrency: 'USD', pricingStatus: 'plan',
  costBreakdown: { matchedRef: 'example/deepseek-v4.1-flash-2026-12-16', referenceCostUsd: 0.0021 },
};
const metered = {
  ...plan, requestId: 'req-002', displayName: 'Weave demo model with a long name',
  startedAt: plan.startedAt - 65000, durationMs: 4200, ttftMs: 870,
  pricingStatus: 'catalog_exact', cacheReadTokens: 98765, cacheWriteTokens: 2400, cacheWrite1hTokens: 1200,
  cacheHitRatio: 0.86, costUsd: 0.03935425, costNative: 0.03935425, hasTrace: true,
  costBreakdown: {
    matchedRef: 'model-'.repeat(16), currency: 'USD',
    rates: { input: 2, output: 5, cacheRead: 0.05, cacheWrite: 3 },
    parts: { input: 0.026736, output: 0.00048, cacheRead: 0.00493825, cacheWrite: 0.0072 },
  },
};
const failed = { ...plan, requestId: 'req-003', displayName: 'Demo', outcome: 'failed', status: 'failed',
  startedAt: plan.startedAt - 146000, durationMs: 10400,
  pricingStatus: 'unpriced', costBreakdown: null, usageIncomplete: true, stopReason: 'error',
  errorMessage: '连接超时，请稍后重试。', ttftMs: null, hasTrace: false, inputTokens: 0, outputTokens: 0 };

const earlier = [3400, 1500, 5900, 5300, 7200, 3100, 2500, 8600, 4700, 6700, 3200, 5000, 2200, 3900, 1900, 6700, 4400]
  .map((durationMs, index) => ({
    ...plan, requestId: 'earlier-' + index, startedAt: plan.startedAt - (index + 3) * 71000,
    durationMs, ttftMs: Math.round(durationMs / 4), tps: Math.round(96000 / (durationMs * .75)), hasTrace: false,
  }));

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
      tools: Array.from({ length: 18 }, (_, i) => ({ name: 'demo_' + i, description: '示例工具',
        parameters: i ? {} : { type: 'object', properties: { workspacePath: { type: 'string' } } } })),
      stats: { estimatedChars: text.length + system.length + 1024 },
    };
    set('pi:usage-request-event-filters', () => ({
      models: [{ ...items[1], enabled: true }], projects: [], displayCurrency: 'USD', usdToCnyRate: 7.2,
      conversations: [items[0].conversationTitle, '这是一条很长的会话标题，用来确认菜单里的长文本会省略且不会撑宽筛选框'].map((title, i) => ({
        id: 'demo-' + i, title, workspaceName: '示例项目', requests: 4, exists: true, archived: !i,
      })),
    }));
    set('pi:usage-request-events', () => ({
      items, totalCount: items.length, nextCursor: null, collectionEnabled: true, displayCurrency: 'USD', usdToCnyRate: 7.2,
      summary: { totalRequests: items.length, successCount: items.length - 1, failedCount: 1, planCount: items.length - 2, unpricedCount: 1,
        avgCacheHitRatio: null, medianDurationMs: 4550, totalCostUsd: items[1].costUsd, totalNativeUsd: items[1].costUsd, totalNativeCny: 0 },
    }));
    const conversation = { ...trace, messages: [
      ...trace.messages,
      { index: 2, role: 'assistant', content: [
        { type: 'text', text: '先查阅项目记录。' },
        { type: 'toolCall', name: 'read', arguments: { path: 'notes.md' } },
      ] },
      { index: 3, role: 'toolResult', toolName: 'read', content: [{ type: 'text', text: '本周记录\n'.repeat(200) }] },
    ] };
    set('pi:usage-request-event-detail', ({ requestId }) => {
      if (requestId === items[0].requestId) return { trace };
      if (requestId === items[1].requestId) return { trace: conversation };
      return { traceUnavailableReason: 'not_captured' };
    });
    set('pi:provider-models', () => ({ billingMode: 'auto', pricingMultiplier: 1, models: [] }));
  }, [plan, metered, failed, ...earlier]);

  const drawer = page.locator('.req-detail-drawer');
  const pageTitle = page.locator('.request-events-toolbar-top h1');
  const barTitle = page.locator('.spatial-header .studio-panel-source-title');
  const capture = async (name, target = drawer) => {
    await page.mouse.move(0, 0);
    await target.screenshot({ path: path.join(output, name + '.png'), scale: 'css', animations: 'disabled' });
    const overflow = await drawer.evaluate(el => [...el.querySelectorAll('.req-detail-scroll, .req-cost-table, .request-inspector-top, .request-inspector-list, .studio-panel-heading, .req-pricing-editor')]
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
  async function checkFilters(theme) {
    const toolbar = page.locator('.request-events-toolbar');
    assert.doesNotMatch(await toolbar.innerText(), /USD|CNY/);
    for (const label of ['按模型筛选', '按结果筛选', '按会话筛选']) {
      const trigger = toolbar.getByRole('button', { name: label });
      const menu = page.getByRole('listbox', { name: label });
      await trigger.click();
      await menu.waitFor();
      await page.mouse.move(0, 0);
      await page.waitForTimeout(220);
      const a = await trigger.boundingBox();
      const b = await menu.boundingBox();
      assert.ok(Math.abs(a.x - b.x) < 0.5 && Math.abs(a.width - b.width) < 0.5, label + ' aligns with its trigger');
      assert.ok(await menu.evaluate(el => el.scrollWidth <= el.clientWidth));
      if (label === '按会话筛选') {
        const options = menu.getByRole('option');
        assert.equal(await options.count(), 3);
        assert.ok(await options.evaluateAll(nodes => nodes.every(n => n.offsetHeight === nodes[0].offsetHeight)));
        await options.nth(1).click();
        await trigger.click();
        await page.mouse.move(0, 0);
        await page.waitForTimeout(250);
        assert.equal(await menu.locator('[aria-selected=true]').innerText(), plan.conversationTitle);
        const top = await toolbar.boundingBox();
        await page.screenshot({ path: path.join(output, 'filters-' + theme + '.png'), scale: 'css',
          clip: { ...top, height: b.y + b.height - top.y + 12 } });
        await options.first().click();
      } else {
        await page.keyboard.press('Escape');
      }
    }
  }
  async function open(theme) {
    await page.locator('.spatial-shell').waitFor();
    await page.evaluate(theme => {
      localStorage.setItem('pi-studio:preferences', JSON.stringify({ theme }));
      localStorage.setItem('studio.detail.md', '340');
    }, theme);
    await page.reload();
    await page.locator('.spatial-shell').waitFor();
    await page.locator('.launch-screen').waitFor({ state: 'hidden' });
    await page.keyboard.press('ControlOrMeta+Backslash');
    await page.locator('.spatial-drawer-links').getByText('系统设置', { exact: true }).click();
    await press(page.locator('.settings-nav-row').filter({ hasText: '调用记录' }));
    await page.locator('.req-event-row').first().waitFor();
    const list = page.locator('.request-events-list');
    assert.equal(await page.locator('.request-events-kpi-strip, .request-events-page .duration-chart').count(), 0);
    assert.doesNotMatch(await list.innerText(), /tok\/s|缓存|套餐内/);
    assert.match(await list.innerText(), /失败/);
    const listWidth = (await list.boundingBox()).width;
    assert.ok(listWidth >= 856 && listWidth <= 860);
    assert.ok((await list.locator('.req-event-row').first().boundingBox()).height <= 48);
    assert.match(await page.locator('.settings-nav-row.is-active').innerText(), /调用记录/);
    await checkFilters(theme);
    const originalBounds = await list.boundingBox();
    await press(page.locator('.req-event-row').first());
    await drawer.waitFor();
    await page.waitForTimeout(400);
    const split = await list.boundingBox();
    assert.ok(split.width < originalBounds.width && split.x + split.width <= (await drawer.boundingBox()).x);
  }
  const tab = name => drawer.getByRole('tab', { name });
  const button = name => drawer.getByRole('button', { name, exact: true });
  async function checkPreviews() {
    const previews = drawer.locator('.request-entry-preview');
    await previews.first().waitFor();
    assert.ok(await previews.evaluateAll(nodes => nodes.every(preview => {
      const title = preview.parentElement.querySelector('.request-entry-title').getBoundingClientRect();
      const body = preview.getBoundingClientRect();
      return title.width > 160 && title.bottom <= body.y && title.x === body.x;
    })), 'each preview sits under its own title');
  }
  async function checkSplit() {
    assert.equal(await barTitle.innerText(), '调用记录');
    assert.ok(await barTitle.isVisible() && await pageTitle.isHidden());
    await page.locator('.request-events-page').evaluate(el => {
      el.closest('.settings-content').scrollTop = 0;
    });
    await checkPanelEdges(drawer, false);
    const title = await drawer.locator('.studio-panel-heading strong').boundingBox();
    const card = await drawer.locator('.req-metrics-grid').boundingBox();
    const tabs = await drawer.locator('.req-detail-tabs').boundingBox();
    const pager = await drawer.locator('.req-detail-nav').boundingBox();
    assert.ok(title.x < card.x + 8 && title.y < card.y);
    assert.equal(tabs.x, card.x);
    assert.ok(pager.x >= tabs.x + tabs.width && pager.y >= tabs.y && pager.y < tabs.y + tabs.height);
  }
  async function checkTechnicalInfo(theme) {
    const tech = drawer.locator('.req-detail-tech');
    const scroll = drawer.locator('.req-detail-scroll');
    assert.ok(await tech.evaluate(el => el.open));
    assert.equal(await scroll.evaluate(el => el.scrollTop), 0, 'initial expansion preserves the overview');
    await scroll.evaluate(el => el.scrollTo({ top: el.scrollHeight, behavior: 'instant' }));
    assert.ok(await tech.locator('dd').evaluateAll(rows => rows.every(el =>
      el.offsetHeight <= Math.ceil(parseFloat(getComputedStyle(el.previousElementSibling).lineHeight)) && el.scrollWidth <= el.clientWidth)));
    await capture('technical-' + theme, tech);
    for (const value of [plan.costBreakdown.matchedRef, plan.requestId, plan.providerResponseId, plan.workspace]) {
      const row = tech.locator('dd').filter({ hasText: value });
      assert.equal(await row.textContent(), value);
      assert.ok(await row.evaluate(el => el.firstElementChild.scrollWidth > el.firstElementChild.clientWidth));
      await row.hover();
      const tip = page.locator('.title-hint');
      await tip.waitFor();
      assert.equal(await tip.textContent(), value);
      await row.click();
      assert.equal(await page.evaluate(() => window.getSelection().toString()), value);
      await page.mouse.move(0, 0);
      await tip.waitFor({ state: 'hidden' });
    }
    await tech.locator('summary').click();
    await tech.locator('dl').waitFor({ state: 'hidden' });
    await tech.locator('summary').click();
    await tech.locator('dl').waitFor();
  }
  await open('dark');
  await checkSplit();
  await capture('split-compact', page);
  await capture('compact');
  assert.equal(await drawer.locator('.response-track').count(), 1);
  assert.equal(await button('费用占比').count(), 0);
  assert.equal(await drawer.locator('.token-wheel').count(), 1);
  assert.equal(await page.locator('.req-event-row').count(), 20);
  await checkTechnicalInfo('dark');
  await tab('发送载荷').click();
  const scope = async name => {
    await button('载荷范围').click();
    await page.getByRole('option', { name }).click();
  };
  await drawer.locator('.request-block.is-text').waitFor();
  assert.equal(await drawer.locator('.request-entry-toggle').count(), 0);
  assert.equal(await button('复制用户消息').count(), 1);
  assert.equal(await drawer.locator('.request-inspector-footer').count(), 0);
  await capture('compact-payload');
  const measure = selector => drawer.locator(selector).boundingBox();
  const segments = await measure('.request-inspector-toolbar .pi-select-trigger');
  const field = await measure('.request-inspector-search');
  assert.equal(segments.y, field.y);
  assert.equal(segments.height, field.height);
  await scope(/系统提示词/);
  await drawer.getByText('你是一名项目助手。请使用简体中文回复。', { exact: true }).waitFor();
  await scope(/上下文/);
  await press(button('放大面板'));
  await page.waitForTimeout(400);
  await capture('payload');
  const search = drawer.getByLabel('搜索请求内容');
  await search.fill('不存在的测试消息');
  await drawer.getByText('没有匹配的内容').waitFor();
  await button('清空搜索').click();
  await search.fill('workspacePath');
  await scope(/工具定义/);
  await drawer.locator('.pi-json-viewer').waitFor();
  assert.equal(await drawer.locator('.request-entry').count(), 1);
  await capture('tool-definition');
  await button('清空搜索').click();
  await checkPreviews();
  await button('下一页').click();
  await drawer.getByText('demo_17', { exact: true }).waitFor();
  await tab('发送载荷').press('ArrowLeft');
  await drawer.locator('.studio-panel-heading strong').click();
  const timing = drawer.locator('.req-timing-legend');
  await timing.waitFor();
  assert.ok(await drawer.locator('.req-detail-tech').evaluate(el => el.open));
  assert.ok(await drawer.locator('.req-tech-facts dd > *').evaluateAll(parts =>
    parts.every(el => el.scrollWidth <= el.clientWidth)), 'wide view shows complete technical values');
  await capture('overview');
  await capture('expanded', page);
  await checkPanelEdges(drawer, true);
  const heading = await measure('.studio-panel-heading');
  const meta = await measure('.req-detail-meta');
  assert.equal(heading.height, (await page.locator('.spatial-header').evaluate(el => el.offsetHeight)));
  assert.ok(meta.y >= heading.y + heading.height);
  const source = drawer.locator('.studio-panel-tab.is-source');
  assert.equal(await source.innerText(), '调用记录');
  await source.click();
  assert.ok(await pageTitle.isHidden());
  await page.locator('.studio-sidebar-toggle').click();
  await page.waitForTimeout(420);
  const sourceAction = page.locator('.studio-source-actions .spatial-inbox-btn');
  await sourceAction.click({ trial: true });
  assert.ok((await sourceAction.boundingBox()).x > (await page.locator('.request-events-list').boundingBox()).x + 860);
  await capture('collapsed', page);
  await drawer.locator('.studio-panel-tab:not(.is-source)').click();
  await page.locator('.studio-sidebar-toggle').click();
  await page.waitForTimeout(420);
  await checkPanelEdges(drawer, true);
  const tools = await measure('.req-detail-tools');
  assert.ok((await measure('.req-metrics-grid')).y >= tools.y + tools.height + 16);
  assert.equal((await drawer.locator('.req-metrics-grid').boundingBox()).width, 960);
  assert.equal(await drawer.locator('.req-detail-note').count(), 0);
  const bounds = await timing.boundingBox();
  await button('调整计费').click();
  await button('模型计费方式').waitFor();
  await capture('pricing');
  assert.deepEqual(await timing.boundingBox(), bounds);
  await button('取消').click();
  await button('下一条').click();
  await capture('metered');
  await tab('发送载荷').click();
  await drawer.locator('.request-entry-toggle').nth(1).click();
  await drawer.locator('.pi-json-viewer').waitFor();
  await checkPreviews();
  await capture('payload-mixed');
  await scope(/工具调用/);
  await drawer.locator('.request-block.is-text').waitFor();
  assert.equal(await drawer.locator('.request-entry-toggle').count(), 0);
  assert.ok(await drawer.locator('.request-inspector-list').evaluate(el => el.scrollHeight > el.clientHeight));
  await tab('概览').click();
  const cache = drawer.locator('button[data-part=cacheRead]');
  await cache.click();
  await page.mouse.move(0, 0);
  const wheel = drawer.locator('.token-wheel');
  assert.match(await wheel.innerText(), /86\.16%/);
  await button('费用占比').click();
  assert.match(await wheel.innerText(), /12\.55%/);
  await capture('cost-share');
  await cache.click();
  await button('用量占比').click();
  await button('退出全屏视图').click();
  await page.waitForTimeout(400);
  await capture('compact-metered');
  await tab('发送载荷').click();
  await checkPreviews();
  await capture('compact-mixed');
  await tab('概览').click();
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
  assert.equal(await drawer.locator('.token-wheel, .response-track').count(), 0);
  await tab('发送载荷').click();
  await drawer.locator('.req-detail-payload-empty').waitFor();
  assert.equal(await drawer.locator('.request-entry').count(), 0);
  const rows = page.locator('.req-event-row');
  await rows.nth(1).focus();
  await page.keyboard.press('Enter');
  await drawer.locator('.token-wheel').waitFor();
  assert.match(await selected.innerText(), /long name/);
  const divider = page.getByRole('separator', { name: '调整详情宽度' });
  await divider.dblclick();
  await checkSplit();
  await capture('split', page);
  const box = await divider.boundingBox();
  const defaultWidth = Math.round(await page.locator('.spatial-stage').evaluate(el => el.clientWidth) * .46);
  assert.equal((await drawer.boundingBox()).width, defaultWidth);
  await page.mouse.move(box.x + box.width / 2, box.y + 150);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 40, box.y + 150, { steps: 5 });
  await page.mouse.up();
  await page.waitForFunction(width => localStorage.getItem('studio.detail.md') === String(width), defaultWidth + 40);
  await button('关闭请求详情').click();
  await drawer.waitFor({ state: 'detached' });
  assert.ok(await barTitle.isHidden() && await pageTitle.isVisible());
  await pageTitle.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
  assert.equal(await pageTitle.evaluate(el => getComputedStyle(el).opacity), '1');
  await rows.first().click();
  await drawer.waitFor();
  await page.waitForFunction(width => document.querySelector('.req-detail-drawer').getBoundingClientRect().width === width, defaultWidth + 40);
  assert.match(await selected.innerText(), /DeepSeek/);
  await rows.nth(1).click({ position: { x: 60, y: 18 } });
  await drawer.locator('.studio-panel-heading strong').filter({ hasText: 'long name' }).waitFor();
  await page.locator('.request-events-search input').click();
  assert.ok(await drawer.isVisible());
  await button('关闭请求详情').click();
  await drawer.waitFor({ state: 'detached' });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open('light');
  await checkSplit();
  await capture('light');
  await checkTechnicalInfo('light');
  await tab('发送载荷').click();
  await drawer.locator('.request-block.is-text').waitFor();
  await capture('payload-light');
  await tab('概览').click();
  assert.equal(await drawer.evaluate(el => getComputedStyle(el).getPropertyValue('--motion-press').trim()), '0ms');
  await button('放大面板').click();
  await page.waitForTimeout(400);
  await capture('light-overview');
  console.log('Request list, press geometry, detail sizes, pricing, payload, pagination and navigation passed.');
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}

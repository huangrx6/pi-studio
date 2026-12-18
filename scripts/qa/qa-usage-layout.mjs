/** Check sparse and busy usage dashboards in the built, isolated desktop. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';
import { dayFromToday } from '../../web/src/features/usage/usage-presentation.ts';

const output = fileURLToPath(new URL('../../.qa/usage-layout/', import.meta.url));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
const workspace = path.join(profile, 'demo');
const generatedAt = new Date(2026, 11, 18, 12).getTime();
const date = offset => dayFromToday(offset, generatedAt);
const model = (providerId, providerName, modelId, displayName, totalTokens, requests, cost = 0) =>
  ({ providerId, providerName, modelId, displayName, totalTokens, requests, cost });
const main = model('opencode-go', 'OpenCode', 'deepseek-v4.1-flash', 'DeepSeek V4.1 Flash', 82000, 4);
const others = [
  model('zhipu', '智谱', 'glm-5.4', 'GLM-5.4', 38000, 17, 0.48),
  model('studio', 'Studio', 'studio-code-long-context-preview', 'Studio Code Long Context Preview', 5000, 2),
];
function fixture(multiple) {
  const models = multiple ? [main, ...others] : [main];
  const values = multiple ? [3, 6, 11, 4, 7, 8, 6, 12, 3, 7, 10, 8, 18, 5, 4, 13] : [13, 69];
  const daily = values.map((n, i) => ({ day: date(i - values.length), totalTokens: n * 1000, requests: i ? 1 : 3 }));
  const totalTokens = models.reduce((n, m) => n + m.totalTokens, 0);
  const totals = { totalTokens, requests: models.reduce((n, m) => n + m.requests, 0), cost: multiple ? 0.48 : 0,
    input: totalTokens - 45300, output: 1633, cacheRead: 43667, cacheWrite: 0, activeDays: values.length };
  return {
    summary: { generatedAt, days: 365, sinceDay: date(-364), projects: [], collection: { enabled: true },
      daily, dailyModels: [], filterModels: models, range: totals,
      allTime: { ...totals, currentStreak: values.length, longestStreak: values.length } },
    mix: { generatedAt, window: { all: true }, totals, models },
  };
}

let app, page;
try {
  await mkdir(workspace);
  ({ app, page } = await launchTestDesktop(workspace, profile, 1396, 900));
  await page.locator('.spatial-shell').waitFor({ timeout: 25000 });
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '切换空间' }).click();
  await page.getByRole('menuitemradio', { name: '系统设置' }).click();
  const usage = page.locator('.usage-settings');
  const card = usage.locator('.usage-models-card');
  const rows = card.locator('.usage-model-row');
  const checkRows = async () => {
    assert(await rows.evaluateAll(nodes => nodes.every(row => {
      const labels = [...row.querySelectorAll('strong, .usage-model-tokens, .usage-model-requests, .usage-model-share, .provider-icon, :scope > svg')];
      const centers = labels.filter(el => el.clientWidth).map(el => {
        const bounds = el.getBoundingClientRect();
        return bounds.y + bounds.height / 2;
      });
      return row.scrollWidth <= row.clientWidth + 1 && Math.max(...centers) - Math.min(...centers) <= 1;
    })), 'model identity, counts and arrow stay on a single line');
  };
  const capture = async (locator, file) => {
    await locator.scrollIntoViewIfNeeded();
    await locator.screenshot({ path: path.join(output, file + '.png'), scale: 'css', animations: 'disabled' });
  };
  for (const multiple of [false, true]) {
    const data = fixture(multiple);
    await app.evaluate(({ ipcMain }, { summary, mix }) => {
      ipcMain.removeHandler('pi:usage-summary');
      ipcMain.removeHandler('pi:usage-models');
      ipcMain.handle('pi:usage-summary', () => summary);
      ipcMain.handle('pi:usage-models', () => mix);
    }, data);
    if (multiple) await usage.getByRole('button', { name: '刷新', exact: true }).click();
    else await page.locator('[data-settings-page="usage"]').click();
    await rows.last().waitFor();
    await rows.nth(data.mix.models.length - 1).waitFor();
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
    assert.equal(await rows.count(), data.mix.models.length);
    assert.equal(await usage.locator('.usage-sparkline').count(), Number(multiple));
    assert.doesNotMatch(await usage.innerText(), /更新于|累计|当前连续|最长连续|\d+ 个模型|deepseek-v4\.1-flash/);
    await checkRows();
    const widths = await card.locator('.usage-model-track i').evaluateAll(nodes => nodes.map(n => parseFloat(n.style.width)));
    assert.equal(widths.length, multiple ? 3 : 0);
    widths.forEach((width, i) => assert(Math.abs(width - data.mix.models[i].totalTokens / data.mix.totals.totalTokens * 100) < 0.001));
    const state = multiple ? 'many' : 'single';
    await page.mouse.move(5, 5);
    for (const theme of ['dark', 'light']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      await capture(usage.locator('.usage-project-filter'), state + '-' + theme + '-filter');
      await capture(usage.locator('.usage-summary-section'), state + '-' + theme + '-summary');
      await capture(card, state + '-' + theme + '-models');
    }
    for (const width of [520, 340]) {
      await usage.evaluate((el, width) => { el.style.width = width + 'px'; }, width);
      await capture(card, state + '-' + width);
      await checkRows();
    }
    await usage.evaluate(el => el.style.removeProperty('width'));
  }
  await rows.first().locator('strong').hover();
  await page.locator('.title-hint').filter({ hasText: main.modelId }).waitFor();
  assert.match(await page.locator('.title-hint').innerText(), /OpenCode/);
  await rows.first().click();
  await page.locator('.request-events-page').waitFor();
  await rm(path.join(output, 'failure.png'), { force: true });
  console.log('Usage dashboard checks passed.');
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'failure.png'), scale: 'css' }).catch(() => {});
  throw error;
} finally {
  await app?.close();
  await rm(profile, { force: true, recursive: true });
}

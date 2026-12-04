import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { installPerformanceFixture } from './fixtures/performance.mjs';
import { installSettingsResourcesFixture } from './fixtures/settings-resources.mjs';
import { installSettingsExecutionFixture } from './fixtures/settings-execution.mjs';
import { serveProductionRenderer } from './fixtures/production-renderer-server.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const output = path.join(root, '.qa/resource-refresh');
await mkdir(output, { recursive: true });
const server = await serveProductionRenderer(root);
let browser;
let page;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true,
  });
  page = await browser.newPage({ viewport: { width: 980, height: 640 } });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => route.request().url().startsWith(`${server.origin}/`) ? route.continue() : route.abort());
  await page.addInitScript({ content: `
    (${installPerformanceFixture.toString()})({ sessionCount: 2, turnCount: 8 });
    const performanceApi = window.piApi;
    (${installSettingsExecutionFixture.toString()})();
    const executionApi = window.piApi;
    window.piApi = performanceApi;
    (${installSettingsResourcesFixture.toString()})();
    const base = window.piApi;
    const calls = window.__settingsResourcesQa.calls;
    window.piApi = new Proxy({
      settings: async cwd => {
        const [snapshot, { harness, agentTools }] = await Promise.all([base.settings(cwd), executionApi.settings(cwd)]);
        return { ...snapshot, harness, agentTools };
      },
      harnessSettings: executionApi.harnessSettings,
      agentToolCatalog: executionApi.agentToolCatalog,
      pluginMarket: async request => {
        calls.push({ method: 'pluginMarket', ...request });
        return { plugins: [], sources: [], catalogs: [], expiresAt: Date.now() + 60_000 };
      },
      toolProfiles: async cwd => {
        calls.push({ method: 'toolProfiles', cwd });
        return { profiles: [], diagnostics: [] };
      },
    }, { get: (target, key) => key in target ? target[key] : base[key] });
  ` });
  const callCount = method => page.evaluate(
    method => window.__settingsResourcesQa.calls.filter(call => call.method === method).length, method,
  );
  const reply = (method, snapshot) => page.evaluate(([method, snapshot]) =>
    window.__settingsResourcesQa.reply(method, snapshot), [method, snapshot]);
  const workspace = page.getByRole('main', { name: '插件与生态' });
  const pluginMenu = page.getByRole('navigation', { name: '插件菜单' });
  await page.goto(server.origin);
  await page.locator('.session-row').filter({ hasText: '性能会话 0000' }).click();
  await page.locator('.assistant-response').first().waitFor();
  await page.locator('[data-sidebar-section="plugins"]').click();
  await pluginMenu.getByRole('button', { name: '技能', exact: true }).click();

  const installed = workspace.getByRole('region', { name: '已安装技能', exact: true });
  const shared = installed.getByRole('region', { name: '共享技能', exact: true });
  await shared.locator('summary').click();
  const refreshSkills = installed.getByRole('button', { name: '刷新已安装技能', exact: true });
  const changedSkills = await page.evaluate(() => {
    const snapshot = window.__settingsResourcesQa.mcpProjection();
    snapshot.skills = [{
      ...snapshot.skills.find(skill => skill.origin === 'agents' && skill.scope === 'user'),
      name: 'Finder 外部共享技能', finderAliasPath: '/qa/user/agents/linked-skill',
    }];
    return snapshot;
  });
  await reply('refreshSkills', changedSkills);
  await page.evaluate(() => window.__settingsResourcesQa.hold('refreshSkills'));
  await refreshSkills.click();
  assert.equal(await installed.getByRole('button', { name: '正在刷新…', exact: true }).isDisabled(), true);
  await page.evaluate(() => window.__settingsResourcesQa.release('refreshSkills'));
  const alias = shared.getByRole('button', { name: '查看技能 Finder 外部共享技能', exact: true });
  await alias.waitFor();
  assert.equal(await installed.getByRole('button', { name: '删除技能 Finder 外部共享技能', exact: true }).count(), 0);
  await page.screenshot({ path: path.join(output, 'shared-skills.png') });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await alias.waitFor({ state: 'detached' });

  await pluginMenu.getByRole('button', { name: '外部工具 (MCP)', exact: true }).click();
  const emptyMcp = await page.evaluate(() => ({ ...window.__settingsResourcesQa.mcpProjection(), mcp: [] }));
  await reply('refreshMcp', emptyMcp);
  const refreshMcp = workspace.getByRole('button', { name: '刷新 MCP 服务器状态', exact: true });
  await refreshMcp.click();
  await workspace.getByRole('heading', { name: '还没有添加外部工具' }).waitFor();
  await refreshMcp.click();
  await workspace.getByRole('button', { name: '查看 MCP 等待连接服务 详情', exact: true }).waitFor();

  await pluginMenu.getByRole('button', { name: '插件目录', exact: true }).click();
  const refreshPlugins = workspace.getByRole('button', { name: '刷新插件与目录', exact: true });
  await refreshPlugins.and(page.locator(':enabled')).waitFor();
  const catalogReads = await callCount('pluginMarket');
  const resourceReads = await callCount('settings');
  await refreshPlugins.click();
  assert.equal(await callCount('pluginMarket'), catalogReads + 1);
  assert.equal(await callCount('settings'), resourceReads + 1);

  const navigation = page.locator('.settings-navigation');
  await page.locator('.sidebar-bottom button[aria-label="设置"]').click();
  await navigation.getByRole('button', { name: '智能体工具', exact: true }).click();
  const refreshTools = page.getByRole('button', { name: '刷新方案', exact: true });
  await refreshTools.and(page.locator(':enabled')).waitFor();
  const toolReads = await callCount('toolProfiles');
  await refreshTools.click();
  assert.equal(await callCount('toolProfiles'), toolReads + 1);
  await navigation.getByRole('button', { name: '提示词与运行', exact: true }).click();
  const refreshHarness = page.getByRole('button', { name: '刷新配置', exact: true });
  await refreshHarness.and(page.locator(':enabled')).waitFor();
  const harnessReads = () => page.evaluate(() =>
    window.__settingsExecutionQa.calls.filter(({ method }) => method === 'harnessSettings').length);
  const beforeHarness = await harnessReads();
  await refreshHarness.click();
  assert.equal(await harnessReads(), beforeHarness + 1);
  assert.deepEqual(errors, []);
  await page.screenshot({ path: path.join(output, 'harness.png') });
  console.log('Skill, MCP, plugin, tool-profile and Harness refresh checks passed.');
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  await server.close();
}

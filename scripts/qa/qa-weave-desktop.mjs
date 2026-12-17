import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const output = fileURLToPath(new URL('../../.qa/weave-desktop/', import.meta.url));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
const projects = ['文析', '智能语音服务平台', '知识问答', 'maas', 'AgentOS', '人人一个智能体', 'weave', 'weave-plugins', 'agent-skills', '开发者工具', '一个很长很长的项目名称用于测试窄窗口下文件名和路径的显示效果'];
const workspaces = projects.map(name => ({ name, cwd: path.join(profile, 'workspace', name) }));
await Promise.all(workspaces.map(({ cwd }) => mkdir(cwd, { recursive: true })));
let app, page;
try {
  ({ app, page } = await launchTestDesktop(workspaces[0].cwd, profile, 1360, 850));
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('.spatial-shell').waitFor({ timeout: 25000 });
  await app.evaluate(({ app }, entries) => {
    const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const studio = require('./electron/main/core/studio-db.cjs').getStudioDatabase();
    for (const ws of entries) studio.upsertWorkspace(ws);
  }, workspaces);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  const menu = async name => {
    const stripBtn = page.locator('.spatial-space-strip').getByRole('button', { name });
    if (await stripBtn.count()) {
      await stripBtn.click();
    } else {
      await page.getByRole('button', { name: /^切换空间/ }).click();
      await page.locator('.studio-sidebar-menu').getByRole('menuitemradio', { name }).click();
    }
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
  };
  const shot = async (name, theme = 'dark') => {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(output, name + '.png'), scale: 'css' });
  };
  if (!await page.locator('.spatial-folder-open').count()) await menu('项目空间');
  await page.locator('.spatial-desk-tools .spatial-folder-add').waitFor();
  const rows = page.locator('.spatial-folder-card');
  assert.equal(await rows.count(), projects.length);
  await shot('projects');
  const search = page.getByRole('searchbox', { name: '搜索项目或路径' });
  await search.fill(path.join('WORKSPACE', 'WEAVE'));
  assert.equal(await rows.count(), 2);
  await search.fill('unmatched-branch');
  await page.locator('.spatial-desk-no-match').waitFor();
  await search.fill('');
  await menu('系统设置');
  const nav = page.locator('.spatial-settings-nav [data-settings-page]');
  const pages = await nav.evaluateAll(items => items.map(item => item.dataset.settingsPage));
  for (const id of pages.filter(id => id !== 'about')) {
    await page.locator(`.spatial-settings-nav [data-settings-page="${id}"]`).click();
    await page.waitForTimeout(200);
    const overflow = await page.locator('.settings-preference-groups, .settings-preference-card').evaluateAll(cards =>
      cards.filter(card => card.scrollWidth > card.clientWidth + 1).map(card => card.className));
    assert.deepEqual(overflow, [], id);
  }
  console.log('Settings pages', pages.length);
  await page.locator('.spatial-settings-nav [data-settings-page=about]').click();
  await page.locator('.about-versions').waitFor();
  await shot('about');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 760));
  await shot('about-light', 'light');
  await menu('项目空间');
  await shot('projects-light', 'light');
  assert.deepEqual((await page.locator('.spatial-folder-open').evaluateAll(buttons =>
    buttons.map(button => button.title))).sort(), workspaces.map(ws => ws.cwd).sort());
  assert.ok(await page.locator('.spatial-folder-title-row').evaluateAll(titles =>
    titles.every(el => el.scrollWidth <= el.clientWidth + 1)));
  assert.deepEqual(errors, []);
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}

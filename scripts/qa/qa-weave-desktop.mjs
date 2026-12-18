import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const output = fileURLToPath(new URL('../../.qa/weave-desktop/', import.meta.url));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
const projects = ['learning-scout', '智能运维大赛', '知识问答', 'maas', 'AgentOS', '人人一个智能体', 'AI网关', 'weave-plugins', 'agent-skills', '开发者工具', '一个很长很长的项目名称用于测试窄窗口下文件名和路径的显示效果'];
const workspaces = projects.map(name => ({ name, cwd: path.join(profile, 'workspace', name) }));
workspaces.push({ name: 'AgentOS', cwd: path.join(profile, 'examples', 'AgentOS') });
await Promise.all(workspaces.map(({ cwd }) => mkdir(cwd, { recursive: true })));
let app, page;
try {
  ({ app, page } = await launchTestDesktop(workspaces[0].cwd, profile, 1396, 874));
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('.spatial-shell').waitFor({ timeout: 25000 });
  const seed = entries => app.evaluate(({ app }, entries) => {
    const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const studio = require('./electron/main/core/studio-db.cjs').getStudioDatabase();
    for (const ws of entries) studio.upsertWorkspace(ws);
  }, entries);
  await seed([workspaces[0], workspaces[1], workspaces[6]]);
  await page.evaluate(() => localStorage.setItem('pi-studio:spatial-nav:v2', JSON.stringify({ level: 'desktop' })));
  const db = new DatabaseSync(path.join(profile, 'studio.sqlite'));
  const board = db.prepare(`INSERT INTO weave_team_threads(id,workspace,seq_no,title,description,display_state,internal_substate,kind,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,'standalone',?,?)`);
  const now = Date.now();
  board.run('initial', workspaces[0].cwd, 1, '整理项目学习路线', '', 'settled', 'archived', now - 90000000, now - 86400000);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.project-recent button').waitFor();
  const rail = page.locator('.studio-sidebar[data-rail=projects]');
  const filter = name => rail.getByRole('button', { name, exact: true }).click();
  const covers = () => page.locator('.project-cover img').evaluateAll(async images => {
    await Promise.all(images.map(img => img.decode()));
    return images.map(img => img.src);
  });
  await shot('desk-light', 'light');
  await shot('desk-dark');
  const initial = await covers();
  assert.equal(new Set(initial).size, 3);
  assert.ok(initial.every(Boolean));
  await filter('待处理');
  await page.getByText('暂无待处理项目').waitFor();
  await shot('empty-filter');
  await filter('运行中');
  await page.getByText('暂无运行中的项目').waitFor();
  await shot('empty-running', 'light');
  await filter('全部项目');
  await page.locator('.project-recent button').click();
  await page.locator('.spatial-workspace[data-page=board]').waitFor();
  await page.getByRole('button', { name: '后退', exact: true }).first().click();
  await page.locator('.project-desk').waitFor();
  board.run('review', workspaces[1].cwd, 1, '优化服务监控告警', '', 'needs_you', 'awaiting_answer', now, now - 3600000);
  board.run('task', workspaces[6].cwd, 2, '整理工作区', '', 'running', 'working', now, now - 120000);
  db.close();
  await page.evaluate(cwd => localStorage.setItem('pi-studio:spatial-last-board:v1',
    JSON.stringify({ level: 'board', cwd, threadId: 'review', tab: 'board' })), workspaces[1].cwd);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  const menu = async name => {
    await page.getByRole('button', { name: /^切换空间/ }).click();
    await page.locator('.studio-sidebar-space-menu').getByRole('menuitemradio', { name }).click();
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
  };
  async function shot(name, theme = 'dark') {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(output, name + '.png'), scale: 'css' });
  }
  if (!await page.locator('.spatial-folder-open').count()) await menu('项目空间');
  const pending = page.locator('.spatial-folder-footer [data-state=needs_you]');
  await pending.waitFor();
  const rows = page.locator('.spatial-folder-card');
  assert.equal(await rows.count(), 3);
  await page.mouse.move(600, 20);
  await shot('projects-three-light', 'light');
  await shot('projects-three');
  assert.deepEqual(await covers(), initial);
  assert.equal(await page.locator('.project-recent-title').first().innerText(), '整理工作区');
  await filter('运行中');
  assert.deepEqual(await page.locator('.project-recent-title').allTextContents(), ['整理工作区']);
  await filter('全部项目');
  await seed(workspaces);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await pending.waitFor();
  assert.equal(await rows.count(), workspaces.length);
  assert.equal(await rail.locator('.project-nav section[aria-label="项目列表"] > button').count(), workspaces.length);
  assert.equal(await page.locator('.project-desk h1').innerText(), '项目空间');
  await rail.getByRole('button', { name: '添加项目' }).waitFor();
  await shot('projects');
  for (const selector of ['.project-nav small', '.spatial-folder-title small']) {
    assert.deepEqual((await page.locator(selector).allTextContents()).sort(), ['examples', 'workspace']);
  }
  const allCovers = await covers();
  assert.ok(allCovers.every(Boolean));
  assert.equal(new Set(allCovers).size, workspaces.length);
  const trigger = rail.getByRole('button', { name: /^切换空间/ });
  await trigger.click();
  await page.locator('.studio-sidebar-space-menu[role=menu]').waitFor();
  await shot('projects-menu');
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.locator(':focus').innerText(), '临时对话');
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.locator(':focus').innerText(), '能力中心');
  await page.keyboard.press('Escape');
  assert.ok(await trigger.evaluate(el => el === document.activeElement));
  await filter('待处理');
  assert.equal(await rows.count(), 1);
  assert.equal(await rows.locator('strong').innerText(), projects[1]);
  await filter('运行中');
  assert.equal(await rows.count(), 1);
  assert.equal(await rows.locator('strong').innerText(), projects[6]);
  await filter('全部项目');
  await rail.locator('.studio-sidebar-toggle').click();
  await shot('projects-collapsed');
  assert.equal((await rail.boundingBox()).width, 0);
  assert.equal((await page.locator('.project-desk').boundingBox()).width, 960);
  await rail.locator('.studio-sidebar-toggle').click();
  await filter('待处理');
  await rows.first().locator('.spatial-folder-open').click();
  await page.locator('.gallery-project-chip').waitFor();
  assert.equal(await page.locator('.gallery-project-chip h1').innerText(), projects[1]);
  await filter(projects[0]);
  await page.locator('.gallery-project-chip h1').filter({ hasText: projects[0] }).waitFor();
  assert.equal(await rail.locator('.project-nav button[aria-current]').innerText(), projects[0]);
  await shot('project-direct');
  await page.getByRole('button', { name: '项目文件', exact: true }).click();
  await page.locator('#spatial-files').waitFor();
  await shot('project-files', 'light');
  await rail.getByRole('button', { name: /^智能运维大赛.*待处理/ }).click();
  await page.locator(`#spatial-files strong[title="${workspaces[1].cwd}"]`).waitFor();
  await page.getByRole('button', { name: '放大面板', exact: true }).click();
  await page.locator('.spatial-files-preview-empty img').waitFor();
  await shot('project-files-expanded', 'light');
  await page.getByRole('button', { name: '退出全屏视图', exact: true }).click();
  await page.getByRole('button', { name: '项目文件', exact: true }).click();
  await filter('全部项目');
  await page.locator('.spatial-folder-open').first().waitFor();
  await filter('搜索项目');
  const search = page.getByRole('combobox', { name: '切换项目' });
  await search.fill(path.join('WORKSPACE', 'AGENT'));
  assert.equal(await page.locator('#spatial-results [role=option]').count(), 2);
  await search.fill('unmatched-branch');
  await page.locator('#spatial-results [role=status]').waitFor();
  await page.keyboard.press('Escape');
  await search.waitFor({ state: 'hidden' });
  if (!process.argv.includes('--projects-only')) {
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
  } else {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(980, 760));
  }
  await page.mouse.move(600, 20);
  await shot('projects-light', 'light');
  // TitleHints moves a hovered card's path into its accessible description.
  assert.deepEqual((await page.locator('.spatial-folder-open').evaluateAll(buttons =>
    buttons.map(button => button.title || button.getAttribute('aria-description')))).sort(), workspaces.map(ws => ws.cwd).sort());
  assert.ok(await rows.evaluateAll(titles =>
    titles.every(el => el.scrollWidth <= el.clientWidth + 1)));
  const list = page.locator('.spatial-folder-list');
  assert.ok(await list.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await rail.locator('.studio-sidebar-grip').press('ArrowRight');
  await rows.first().hover();
  await rows.first().locator('.spatial-folder-delete').click();
  const dialog = page.getByRole('alertdialog');
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await rows.count(), workspaces.length);

  // Exercise a full cover cycle, including the first project that has to reuse art.
  const art = await readdir(new URL('../../web/src/shell/spatial/assets/covers/', import.meta.url));
  const count = art.filter(file => file.endsWith('.webp')).length;
  const extra = Array.from({ length: count + 1 - workspaces.length }, (_, i) => {
    const name = 'Project-' + i;
    return { name, cwd: path.join(profile, 'workspace', name) };
  });
  await Promise.all(extra.map(ws => mkdir(ws.cwd)));
  await seed(extra);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await rows.nth(count).waitFor({ state: 'attached' });
  const cycle = await covers();
  assert.equal(cycle.length, count + 1);
  assert.equal(new Set(cycle.slice(0, count)).size, count);
  assert.equal(new Set(cycle.slice(1)).size, count);
  assert.deepEqual(errors, []);
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}

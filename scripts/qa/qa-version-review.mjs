// Isolated visual fixtures. No real checks, downloads, installation or restart.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const out = fileURLToPath(new URL('../../.qa/version-review/', import.meta.url));
await mkdir(out, { recursive: true });
const profile = await mkdtemp(path.join(out, 'profile-'));
const workspace = path.join(profile, 'learning-scout');
await mkdir(workspace);
let app, page;
const errors = [];
try {
  ({ app, page } = await launchTestDesktop(workspace, profile, 1396, 872));
  page.on('pageerror', e => errors.push(e.message));
  const initial = { currentVersion: '0.0.24', state: 'idle', currentBuildId: '20261217.0412' };
  const available = { ...initial, state: 'available', latestVersion: '0.0.25', packageSize: 142606336, publishedAt: '2026-12-18',
    releaseNotes: '## 工作区与导航\n- 侧栏收放时保持列表位置，减少切换页面时的跳动。\n- 增加返回更新面板的快捷入口。\n## 开发体验\n- Git 工作区选择和仓库状态分开显示。\n- 改进窄窗口下的文件预览与分栏布局。' };
  const base = await page.evaluate(() => window.piApi.state());
  await app.evaluate(({ ipcMain }, { initial, base, workspace }) => {
    const replace = (key, fn) => { ipcMain.removeHandler('pi:' + key); ipcMain.handle('pi:' + key, fn); };
    replace('state', () => ({ ...base, cwd: workspace, workspaces: [workspace, workspace + '-second'].map((cwd, i) =>
      ({ cwd, name: i ? 'project-notes' : 'learning-scout', sessions: [] })) }));
    replace('git-repositories', () => []);
    replace('git-workspace-status', () => ({ available: false, reason: 'not-a-repository' }));
    replace('update-state', () => initial);
    replace('check-for-updates', () => ({ ...initial, state: 'checking' }));
    replace('download-update', () => ({ ...initial, state: 'downloading', latestVersion: '0.0.25' }));
    replace('install-update', () => { globalThis.qaInstallRequested = true; });
  }, { initial, base, workspace });
  const session = await page.context().newCDPSession(page);
  const resize = async width => {
    await session.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false });
    await page.waitForTimeout(120);
  };
  const send = data => app.evaluate(({ BrowserWindow }, data) => BrowserWindow.getAllWindows()[0].webContents.send('pi:update-state', data), data);
  const select = id => page.locator('[data-settings-page="' + id + '"]').click();
  const button = name => page.getByRole('button', { name, exact: true });
  const capture = async name => {
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
    await page.mouse.move(0, 0);
    await page.waitForTimeout(340);
    const overflow = await page.locator('.git-workspace-card,.about-intro,.about-versions,.update-summary,.update-body,.update-footer')
      .evaluateAll(rows => rows.filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.className));
    assert.deepEqual(overflow, [], name);
    await page.screenshot({ path: path.join(out, name + '.png'), scale: 'css' });
    console.log(name);
  };
  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate(theme => localStorage.setItem('pi-studio:preferences', JSON.stringify({ theme })), theme);
    await page.reload();
    await page.locator('.launch-screen').waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: /^切换空间/ }).click();
    await page.getByRole('menuitemradio', { name: '系统设置' }).click();
    await select('git');
    await page.getByText('未检测到 Git 仓库', { exact: true }).waitFor();
    await capture(theme + '-git');
    const centers = await page.locator('.git-workspace-toolbar :is(.pi-select-trigger,.settings-outline,.icon-button)').evaluateAll(nodes =>
      nodes.map(n => n.getBoundingClientRect().y + n.getBoundingClientRect().height / 2));
    assert.ok(centers.length >= 3 && Math.max(...centers) - Math.min(...centers) < 1, JSON.stringify(centers));
    await select('about');
    await page.locator('.about-versions').waitFor();
    await capture(theme + '-about');
    await page.emulateMedia({ reducedMotion: theme === 'dark' ? 'reduce' : 'no-preference' });
    await button('检查更新').click();
    const panel = page.locator('.detail-dialog.update-dialog');
    const shot = async (data, name) => {
      await send(data);
      await page.locator('.detail-dialog.update-dialog.is-' + data.state).waitFor();
      await capture(theme + '-' + name);
    };
    await panel.getByText('正在检查更新', { exact: true }).waitFor();
    await capture(theme + '-checking');
    await button('复制版本信息').waitFor();
    const moving = await panel.locator('.update-satellite').evaluate(el => el.getAnimations().length > 0);
    assert.equal(moving, theme === 'light');
    await shot({ ...initial, state: 'up-to-date', checkedAt: Date.now() }, 'latest');
    await shot({ ...initial, state: 'error', error: '暂时无法连接更新服务，请检查网络连接。' }, 'error');
    await button('重新检查').click();
    await panel.getByText('正在检查更新', { exact: true }).waitFor();
    await shot({ ...available, updateKind: 'same-version', latestVersion: initial.currentVersion,
      currentBuildId: 'current'.repeat(10), latestBuildId: 'latest'.repeat(10),
      releaseNotes: available.releaseNotes.repeat(6) }, 'same-build');
    await button('展开全部').click();
    await button('收起').click();
    await shot(available, 'available');
    await button('下载更新').click();
    await panel.getByText('正在获取进度').waitFor();
    const download = { ...available, state: 'downloading', progress: 62, transferred: 14302822, total: 23069067, bytesPerSecond: 3370000 };
    await shot(download, 'download');
    await button('关闭更新窗口').click();
    await panel.waitFor({ state: 'detached' });
    await capture(theme + '-background');
    await page.locator('.update-entry').click();
    await panel.waitFor();
    assert.equal(await panel.getByRole('progressbar').getAttribute('aria-valuenow'), '62');
    await resize(1060);
    await capture(theme + '-narrow');
    await select('git');
    await page.locator('.git-workspace-card').waitFor();
    await capture(theme + '-git-narrow');
    await select('about');
    await session.send('Emulation.clearDeviceMetricsOverride');
    await shot({ ...download, progress: 100 }, 'verify');
    await shot({ ...available, state: 'downloaded' }, 'ready');
    await button('放大面板').click();
    await capture(theme + '-full');
    await button('立即重启并更新').click();
    await button('重启并更新').waitFor();
    await capture(theme + '-confirm');
    await button('稍后').click();
    await page.locator('dialog:modal').waitFor({ state: 'hidden' });
    assert.ok(!await app.evaluate(() => globalThis.qaInstallRequested));
    await button('稍后安装').click();
    await panel.waitFor({ state: 'detached' });
  }
  assert.deepEqual(errors, []);
} catch (error) {
  await page?.screenshot({ path: path.join(out, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}

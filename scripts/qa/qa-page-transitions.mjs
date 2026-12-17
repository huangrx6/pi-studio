/** Real menu navigation with controlled cold, slow, failed and out-of-order reads. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

const root = fileURLToPath(new URL('../..', import.meta.url));
const output = path.join(root, '.qa/page-motion');
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(tmpdir(), 'pi-studio-page-motion-'));
const env = { ...process.env, PI_STUDIO_USER_DATA: profile, PI_STUDIO_DB: path.join(profile, 'studio.sqlite'), CODEX_HOME: path.join(profile, 'codex') };
delete env.ELECTRON_RUN_AS_NODE;
delete env.PI_STUDIO_DEV;
let app;
try {
  app = await _electron.launch({ args: [root], env });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.waitForSelector('.spatial-shell', { timeout: 20000 });
  page.setDefaultTimeout(9500);
  await app.evaluate(({ ipcMain, BrowserWindow }) => {
    BrowserWindow.getAllWindows().find(win => win.webContents.getURL().includes('index.html'))?.setContentSize(1280, 800);
    let count = 0;
    ipcMain.removeHandler('pi:plan-list');
    ipcMain.handle('pi:plan-list', async () => {
      if (count++ === 0) {
        await new Promise(resolve => { globalThis.finishFirstPlanRead = resolve; });
        throw new Error('superseded plan request');
      }
      return [];
    });
    ipcMain.removeHandler('pi:network-settings');
    ipcMain.handle('pi:network-settings', async () => {
      await new Promise(resolve => { globalThis.finishNetworkRead = resolve; });
      return { mode: 'system', proxyUrl: '', bypassRules: '' };
    });
    let failed = false;
    ipcMain.removeHandler('pi:remote-hosts-list');
    ipcMain.handle('pi:remote-hosts-list', () => {
      if (!failed) {
        failed = true;
        throw new Error('测试主机读取失败');
      }
      return { hosts: [] };
    });
  });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await page.evaluate(() => {
    Object.assign(document.documentElement.dataset, { theme: 'dark', reducedMotion: 'false' });
    window.pageChanges = [];
    document.addEventListener('animationend', e => {
      if (e.animationName === 'studio-page-arrive') window.pageChanges.push(e.pseudoElement);
    });
  });
  const shot = name => page.screenshot({ path: path.join(output, name + '.png'), scale: 'css' });
  const menu = async name => {
    const stripBtn = page.locator('.spatial-space-strip').getByRole('button', { name });
    if (await stripBtn.count()) {
      await stripBtn.click();
    } else {
      await page.getByRole('button', { name: /^切换空间/ }).click();
      await page.locator('.studio-sidebar-menu').getByRole('menuitemradio', { name }).click();
    }
  };
  const idle = () => page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
  const sub = name => page.locator('.spatial-subnav').getByRole('button', { name, exact: true }).click();
  await menu('临时对话');
  await page.locator('.temporary-chat').waitFor();
  await idle();
  await menu('能力中心');
  await page.locator('.spatial-subnav').waitFor();
  await page.waitForTimeout(55);
  await shot('arrival');
  await page.locator('.plugin-settings-page').waitFor();
  await idle();
  console.log('main navigation', await page.evaluate(() => window.pageChanges));
  assert.ok(await page.evaluate(() => window.pageChanges.length >= 2));
  await sub('全部计划');
  const placeholder = page.locator('.spatial-cap-content .page-mask[data-loading=true]').filter({ hasText: '正在读取计划' });
  await placeholder.waitFor();
  await idle();
  const preview = placeholder.locator('.page-mask-orbit');
  assert.ok(await preview.evaluate(el => el.offsetHeight >= 48 && el.offsetWidth >= 48 && +getComputedStyle(el).opacity > .35));
  const box = await placeholder.boundingBox();
  const pane = await page.locator('.spatial-cap-content').boundingBox();
  assert.ok(Math.abs(box.width - pane.width) < 3 && Math.abs(box.x - pane.x) < 2);
  assert.ok(await preview.locator('.studio-weave').evaluate(el => getComputedStyle(el).animationName === 'page-gleam'));
  await shot('slow-plans');
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await page.waitForTimeout(300);
  await shot('slow-light');
  const retry = placeholder.getByRole('button', { name: '重新读取' });
  await retry.waitFor();
  await shot('slow-retry');
  await retry.click();
  await page.getByText('把规律的事，交给时间').waitFor();
  await app.evaluate(() => globalThis.finishFirstPlanRead());
  await page.waitForTimeout(390);
  assert.equal(await page.locator('.plans-notice[role=alert]').count(), 0);
  await shot('plans-ready');
  await sub('远程文件');
  await page.locator('.remote-load-error').filter({ hasText: '测试主机读取失败' }).waitFor();
  await page.locator('.remote-load-error button').click();
  await page.locator('.spatial-cap-content .rh-stage').waitFor();
  await idle();
  console.log('slow, superseded and failed reads passed');
  await menu('系统设置');
  await page.locator('.settings-page-frame').waitFor();
  await idle();
  await page.locator('.settings-nav-row[data-settings-page="network"]').click();
  const settingsMask = page.locator('.settings-overlay .page-mask[data-loading=true]');
  await settingsMask.filter({ hasText: '正在读取代理设置' }).waitFor();
  await idle();
  await shot('slow-settings');
  await page.locator('.settings-nav-row[data-settings-page="appearance"]').click();
  await page.locator('.settings-nav-row[data-settings-page="appearance"].is-active').waitFor();
  await idle();
  await app.evaluate(() => globalThis.finishNetworkRead());
  assert.equal(await settingsMask.count(), 0);
  await menu('项目空间');
  await page.locator('.spatial-workspace[data-page=desktop]').waitFor();
  await idle();
  await menu('能力中心');
  await page.locator('.spatial-subnav').waitFor();
  await idle();
  await page.evaluate(() => {
    for (const name of ['主机管理', '执行日程', '全部计划']) {
      document.querySelector('.spatial-subnav button[aria-label="' + name + '"]').click();
    }
  });
  await page.locator('.spatial-subnav button[aria-label="全部计划"][aria-current=page]').waitFor();
  await idle();
  await page.getByText('把规律的事，交给时间').waitFor();
  const count = await page.evaluate(() => window.pageChanges.length);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await menu('系统设置');
  await page.locator('.spatial-settings-page').waitFor();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(() => { document.documentElement.dataset.reducedMotion = 'true'; });
  await menu('能力中心');
  await page.locator('.spatial-subnav').waitFor();
  await idle();
  assert.equal(await page.evaluate(() => window.pageChanges.length), count);
  assert.deepEqual(errors, []);
  console.log('settings, rapid clicks and both reduced motion modes passed');
} catch (cause) {
  if (app) await (await app.firstWindow()).screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  throw cause;
} finally {
  if (app) await app.close().catch(() => {});
  await rm(profile, { recursive: true, force: true });
}

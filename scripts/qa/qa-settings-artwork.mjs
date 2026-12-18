/** Audit settings, secondary panels and narrow first-run layouts in a clean Electron profile. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const output = fileURLToPath(new URL('../../.qa/settings-review/', import.meta.url));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
const workspace = path.join(profile, 'demo');
await mkdir(workspace);
const scenes = ['models', 'usage', 'request-events', 'secrets', 'archives'];
const results = [], errors = [];
let app, page;

async function capture(theme, id, subject) {
  if (subject) {
    const art = page.locator(subject + ' img.settings-illustration');
    await art.waitFor({ timeout: 5000 });
    await art.evaluate(image => image.decode());
  }
  await page.mouse.move(0, 0);
  await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(output, theme + '-' + id + '.png'), scale: 'css', animations: 'disabled' });
}

try {
  ({ app, page } = await launchTestDesktop(workspace, profile, 1396, 872));
  page.on('pageerror', error => errors.push(error.message));
  const content = page.locator('.settings-content').first();
  for (const theme of ['dark', 'light']) {
    await page.evaluate(theme => localStorage.setItem('pi-studio:preferences', JSON.stringify({ theme })), theme);
    await page.reload();
    await page.locator('.launch-screen').waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: /^切换空间/ }).click();
    await page.getByRole('menuitemradio', { name: '系统设置' }).click();
    const nav = page.locator('[data-settings-page]');
    await nav.first().waitFor();
    for (const button of await nav.all()) {
      const [id, label] = await button.evaluate(el => [el.dataset.settingsPage, el.ariaLabel]);
      await button.click();
      await content.locator('h1').first().waitFor();
      await capture(theme, id, scenes.includes(id) ? '.settings-content' : null);
      const data = await content.evaluate(el => {
        const scenes = [...el.querySelectorAll('.studio-artwork')].map(n => n.dataset.scene);
        const overflow = [...el.querySelectorAll('h1,h2,h3,button,.settings-preference-card,.settings-row')]
          .filter(n => n.clientWidth && n.scrollWidth > n.clientWidth + 2).map(n => n.textContent.slice(0, 30));
        return { scenes, overflow, heading: el.querySelector('h1')?.textContent };
      });
      results.push({ id, label, theme, ...data });
      console.log(theme, label, data.scenes, data.overflow);
      assert.equal(await content.locator('.studio-artwork-paper').count(), 0);
      if (id === 'browser') {
        for (const [name, view] of [['管理浏览历史', 'history'], ['管理下载历史', 'downloads']]) {
          await page.getByRole('button', { name }).click();
          await capture(theme, view, '.browser-library-dialog');
          await page.getByRole('button', { name: '关闭窗口', exact: true }).last().click();
          await page.locator('.browser-library-dialog').waitFor({ state: 'hidden' });
        }
      }
      if (id === 'secrets') {
        await page.getByRole('button', { name: '迁移已有密钥' }).click();
        await capture(theme, 'migration', '.credential-migration');
        await page.locator('.credential-migration [aria-label="关闭弹框"]').click();
      }
      if (id === 'storage') {
        await page.getByRole('button', { name: '查看日志' }).click();
        await page.getByPlaceholder('搜索事件或关键词…').fill('no-matches');
        await page.getByText('暂无匹配日志', { exact: true }).waitFor();
        await capture(theme, 'logs', '.log-viewer-dialog');
        await page.getByRole('button', { name: '关闭日志查看器' }).click();
      }
    }
    await page.locator('.spatial-inbox-btn').click();
    const separator = page.getByRole('separator', { name: '调整详情宽度' });
    await separator.press('ArrowLeft');
    await separator.press('ArrowLeft');
    for (const id of scenes) {
      await page.locator('[data-settings-page="' + id + '"]').click();
      await capture(theme, id + '-split', '.settings-content');
      assert.ok(await content.evaluate(el => el.scrollWidth <= el.clientWidth + 1), id + ' overflows');
    }
    await separator.press('Enter');
  }
  await writeFile(path.join(output,'routes.json'), JSON.stringify(results, null, 2));
  assert.deepEqual(results.filter(row => row.overflow.length), []);
  assert.deepEqual(errors, []);
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}

/** Check shared selects, including portaled menus, with an isolated renderer. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const output = fileURLToPath(new URL('../../.qa/select/', import.meta.url));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
const workspace = path.join(profile, 'demo');
const model = 'Example/short-name-with-a-very-long-suffix-**literal**-2026-12';
let app, page;
try {
  await mkdir(workspace);
  ({ app, page } = await launchTestDesktop(workspace, profile, 1360, 860));
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await app.evaluate(({ ipcMain, BrowserWindow }, modelRef) => {
    // Keep desktop pointer movement out of this isolated window. Playwright drives Chromium directly.
    BrowserWindow.getAllWindows()[0].setIgnoreMouseEvents(true);
    ipcMain.removeHandler('pi:conversation-title-settings');
    ipcMain.handle('pi:conversation-title-settings', () => ({ enabled: true, modelRef, customPrompt: '' }));
  }, model);
  await page.locator('.spatial-shell').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await page.waitForTimeout(800);
  await page.getByRole('button', { name: '切换空间' }).click();
  await page.getByRole('menuitemradio', { name: '系统设置' }).click();
  await page.locator('[data-settings-page=general]').click();
  const hint = page.locator('.title-hint:popover-open');
  const picker = label => page.getByRole('button', { name: label, exact: true });
  const button = picker('会话命名模型');
  await button.getByText(model, { exact: false }).waitFor();
  await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
  const menu = page.getByRole('listbox', { name: '会话命名模型' });
  const checkWidth = async (trigger, list) => {
    await list.waitFor();
    await page.waitForTimeout(250);
    const a = await trigger.boundingBox(), b = await list.boundingBox();
    console.log('trigger', a.width, 'menu', b.width);
    assert.ok(b.x >= 7 && b.x + b.width <= await page.evaluate(() => innerWidth - 7));
    assert.ok(b.width >= 144 && b.width <= 360);
    assert.ok(b.x < a.x + a.width && b.x + b.width > a.x);
    if (a.width < 144) assert.ok(b.width > a.width);
    assert.ok(await list.evaluate(node => node.scrollWidth <= node.clientWidth));
    assert.ok(await list.locator('.pi-select-option-text').evaluateAll(nodes => nodes.length > 0 &&
      nodes.every(node => getComputedStyle(node).whiteSpace === 'nowrap' && node.scrollHeight <= node.clientHeight + 1)));
  };
  for (const theme of ['light', 'dark']) {
    await page.evaluate(mode => { document.documentElement.dataset.theme = mode; }, theme);
    await page.waitForTimeout(300);
    await button.hover();
    await hint.waitFor();
    assert.equal(await hint.textContent(), model + '（不可用）');
    await button.click();
    await checkWidth(button, menu);
    const first = menu.getByRole('option').first();
    await first.hover();
    if (await first.locator('.pi-select-option-text').evaluate(node => node.scrollWidth > node.clientWidth)) {
      await hint.waitFor();
      assert.equal(await hint.textContent(), await first.innerText());
    }
    const rect = await button.boundingBox();
    await page.screenshot({ path: path.join(output, theme + '.png'), scale: 'css', animations: 'disabled',
      clip: { x: rect.x - 76, y: rect.y - 18, width: rect.width + 152, height: 182 } });
    await menu.getByRole('option', { selected: true }).hover();
    await page.waitForTimeout(600);
    assert.ok((await hint.textContent()).includes(model));
    await page.mouse.move(0, 0);
    await button.evaluate(node => { node.style.width = '126.5px'; });
    await checkWidth(button, menu);
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    assert.ok(await button.evaluate(node => document.activeElement === node));
    await button.evaluate(node => node.style.removeProperty('width'));

    const short = picker('工作步骤收起时机');
    await short.click();
    const list = page.getByRole('listbox', { name: '工作步骤收起时机' });
    await checkWidth(short, list);
    await list.getByRole('option').first().hover();
    await page.waitForTimeout(500);
    assert.equal(await hint.count(), 0);
    await page.keyboard.press('Escape');
  }
  assert.deepEqual(errors, []);
  await rm(path.join(output, 'failure.png'), { force: true });
  console.log('Select sizing, hover hints, single-line options and focus restoration passed.');
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'failure.png'), scale: 'css' }).catch(() => {});
  throw error;
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}

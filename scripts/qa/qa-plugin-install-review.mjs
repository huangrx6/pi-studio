/** Exercise the real plugin catalog install and update approvals in Electron. Build first. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';
import { openPluginCatalog } from './fixtures/tool-panel.mjs';

const output = fileURLToPath(new URL('../../.qa/workspace-surfaces/', import.meta.url));
const root = await realpath(await mkdtemp(path.join(tmpdir(), 'pi-plugin-review-')));
const source = path.join(root, 'sample-plugin');
const extension = path.join(source, 'extension');
const id = 'qa.review-plugin';
const name = '安装预览验收插件';
let app;
try {
  await mkdir(extension, { recursive: true });
  await mkdir(output, { recursive: true });
  const writePlugin = version => writeFile(path.join(source, 'pi-studio.plugin.json'), JSON.stringify({
    format: 1, kind: 'plugin', id, name, version, publisher: 'Pi Studio QA',
    description: '验证本地插件的安装、更新与内容信任。', provides: { extension: { path: 'extension' } },
  }));
  await writePlugin('1.0.0');
  await writeFile(path.join(extension, 'pi-studio.extension.json'), JSON.stringify({
    format: 1, id: 'qa.review-extension', name: '验收扩展', version: '1.0.0', publisher: 'Pi Studio QA',
    license: 'MIT', permissions: ['ui.commands'], runtime: { durableEntry: 'extension.mjs' },
    contributes: { commands: [{ id: 'hello', title: 'Hello' }] },
  }));
  const writeCode = text => writeFile(path.join(extension, 'extension.mjs'),
    `export function activate() { return { commands: { hello: () => ${JSON.stringify(text)} } }; }\n`);
  await writeCode('one');
  const desktop = await launchTestDesktop(root, path.join(root, 'profile'), 1120, 760);
  app = desktop.app;
  const main = desktop.page;
  await openPluginCatalog(main);
  await app.evaluate(({ dialog }, source) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [source] });
    dialog.showMessageBoxSync = () => { throw new Error('Unexpected system trust message box'); };
  }, source);

  const install = async () => {
    await main.getByRole('button', { name: '添加插件', exact: true }).click();
    await main.getByRole('menuitem', { name: '选择插件目录…', exact: true }).click();
  };
  const getPlugin = () => main.evaluate(async id => (await window.piApi.listPlugins()).find(item => item.id === id), id);
  const startReview = async (theme, title) => {
    await app.evaluate(({ nativeTheme }, theme) => { nativeTheme.themeSource = theme; }, theme);
    const [page] = await Promise.all([app.waitForEvent('window', { timeout: 10_000 }), install()]);
    page.setDefaultTimeout(10_000);
    await page.waitForURL(/plugin-review\.html$/);
    const dialog = page.getByRole('dialog', { name: title, exact: true });
    await dialog.waitFor();
    assert.equal(await main.getByRole('dialog', { name: title, exact: true }).count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme);
    await dialog.getByText('此插件会在电脑上运行代码', { exact: true }).waitFor();
    assert.notEqual(await dialog.evaluate(element => getComputedStyle(element).backgroundColor), 'rgba(0, 0, 0, 0)');
    return { page, dialog };
  };
  const closed = async ({ page, dialog }, action) => {
    await Promise.all([page.waitForEvent('close'), dialog.getByRole('button', { name: action, exact: true }).click()]);
  };
  const inspectInstalled = async () => {
    await main.getByRole('button', { name: '查看插件 ' + name, exact: true }).click();
    await main.locator('.plugin-detail-drawer').getByRole('heading', { name, exact: true }).waitFor();
    await main.screenshot({ path: path.join(output, 'after-plugin-detail.png'), animations: 'disabled', scale: 'css' });
    const close = main.getByRole('button', { name: '关闭插件详情', exact: true });
    await close.click();
    await close.waitFor({ state: 'detached' });
  };

  const light = await startReview('light', '安装预览');
  await light.page.screenshot({ path: path.join(output, 'trust-light.png'), animations: 'disabled', scale: 'css' });
  await light.dialog.locator('summary').filter({ hasText: '查看扩展授权详情' }).click();
  await light.dialog.getByText('内容摘要', { exact: true }).waitFor();
  await closed(light, '取消');
  assert.equal(await getPlugin(), undefined);

  const dark = await startReview('dark', '安装预览');
  await dark.page.screenshot({ path: path.join(output, 'trust-dark.png'), animations: 'disabled', scale: 'css' });
  await closed(dark, '安装并信任');
  await main.waitForFunction(async id => (await window.piApi.listPlugins()).some(item => item.id === id), id);
  await inspectInstalled();

  await writePlugin('2.0.0');
  let extraReviews = 0;
  const count = () => { extraReviews++; };
  app.on('window', count);
  await install();
  await main.getByRole('dialog', { name: '更新预览', exact: true }).getByRole('button', { name: '更新到 v2.0.0', exact: true }).click();
  await main.waitForFunction(async id => (await window.piApi.listPlugins()).some(item => item.id === id && item.version === '2.0.0'), id);
  app.off('window', count);
  assert.equal(extraReviews, 0, 'an identical extension with an existing trust grant skips the extra approval');
  await inspectInstalled();

  await writePlugin('3.0.0');
  await writeCode('changed');
  const updated = await startReview('dark', '更新预览');
  await closed(updated, '取消');
  assert.equal((await getPlugin()).version, '2.0.0');
  const accepted = await startReview('dark', '更新预览');
  await closed(accepted, '更新并信任');
  await main.waitForFunction(async id => (await window.piApi.listPlugins()).some(item => item.id === id && item.version === '3.0.0'), id);
  console.log('One themed review for executable installs and changed updates. Cancel preserves the installed version. Identical trusted code updates without a trust dialog.');
} finally {
  await app?.close();
  await rm(root, { recursive: true, force: true });
}

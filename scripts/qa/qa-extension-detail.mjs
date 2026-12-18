/** Exercise the application inspector with synthetic manifests and an in-page clipboard. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPanelEdges, columnInset } from './fixtures/panel-edges.mjs';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';
import { openPluginCatalog, resizeToolHost } from './fixtures/tool-panel.mjs';

const output = fileURLToPath(new URL('../../.qa/extension-detail/', import.meta.url));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
const workspace = path.join(profile, 'demo');
await mkdir(workspace);
const name = '防止电脑休眠';
const id = 'studio.keep-awake';
const source = '/demo/plugins/' + id + '/1.1.1/extension/pi-studio.extension.json';
const installedAt = new Date(2026,11,17,4,7).getTime();
const sample = {
  id: 'user:' + id, name, source, version: '1.1.1', scope: 'user', tier: 'user',
  enabled: true, trusted: true, trustSource: 'install', trustedAt: installedAt, available: true, canDisable: true,
  installedAt, updatedAt: installedAt, runtimeNames: ['studio-extension:user:' + id],
  contentHash: '1471de188977728f4fa2f845ffa046cbe4a90069d93b81ffb86ab2dd23e3c461',
  origin: 'plugin', ownerPluginId: id, managed: true, canRemove: false,
  removeBlockedReason: '由插件「studio.keep-awake」托管，请在「插件」页卸载',
  manifest: { id, name, publisher: 'Weave', description: '从底部状态栏一键开启或关闭防休眠，也可选择时长或结束时刻。',
    permissions: ['ui.panels', 'ui.data', 'ui.commands'], runtime: { durableEntry: 'extension.mjs' },
    contributes: {
      panels: [{ id: 'summary', title: name, slot: 'composer.below', icon: 'coffee' },
        { id: 'details', title: name, slot: 'status.detail', icon: 'coffee' }],
      commands: [{ id: 'keepawake', title: '打开防休眠控制', description: '在底部状态栏展开防休眠控制面板。' }],
      dataSources: [{ id: 'summary', title: '防休眠状态摘要' }, { id: 'state', title: '全局防休眠控制' }],
    } },
};
const other = {
  ...sample, id: 'project:sample', name: '工作区搜索', managed: false, ownerPluginId: '', origin: 'user',
  scope: 'project', tier: 'project', canRemove: true, trusted: false, trustSource: null, available: false,
  runtimeNames: ['studio-extension:project:' + 'search_'.repeat(14)],
  installation: { sourceKind: 'local-directory', source, sha256: sample.contentHash, canRollback: true,
    versions: ['1.1.1','1.1.0'].map((version,i) => ({ version, sourceKind: 'local-directory', active: !i, activatedAt: installedAt-i*86400000 })) },
  manifest: { id: 'sample', name: '工作区搜索', permissions: ['agent.tools','ui.commands','ui.panels','ui.data','network'],
    contributes: { tools: [{ name: 'find_files', description: '查找当前工作区的文件。' },
      { name: 'get_' + 'document_'.repeat(9), description: '获取选中文件的文档内容。' }] } },
};
let app, page;
try {
  ({ app, page } = await launchTestDesktop(workspace, profile, 1396, 872));
  const base = await page.evaluate(cwd => window.piApi.settings(cwd), workspace);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await app.evaluate(({ ipcMain }, settings) => {
    ipcMain.removeHandler('pi:settings');
    ipcMain.handle('pi:settings', () => settings);
  }, { ...base, extensions: [sample, other, ...base.extensions] });
  const panel = page.locator('.pi-side-drawer');
  const body = panel.locator('.extension-detail-body');
  const sections = body.locator('.extension-detail-disclosures');
  const click = name => page.getByRole('button', { name, exact: true }).last().click();
  const settle = async () => {
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
    await sections.evaluate(async el => {
      await document.fonts.ready;
      await new Promise(requestAnimationFrame);
      await Promise.allSettled(el.getAnimations({subtree:true}).map(a => a.finished));
    });
  };
  async function shot(key, expanded = false) {
    await page.locator('.pi-toast-close').evaluateAll(buttons => buttons.forEach(btn => btn.click()));
    await page.locator('.pi-toast-close').first().waitFor({state:'hidden'});
    await page.mouse.move(0, 0);
    await settle();
    await checkPanelEdges(panel, expanded);
    const bounds = await body.evaluate(el => ({
      width: el.clientWidth, inset: parseFloat(getComputedStyle(el).paddingLeft),
      overflow: [...el.querySelectorAll('.extension-detail-disclosures, dl, dt, dd, .extension-detail-value, .extension-capability-name')]
        .filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.outerHTML.slice(0, 90)),
    }));
    assert.ok(Math.abs(bounds.inset - columnInset(bounds.width, 'list')) < 1.2);
    assert.deepEqual(bounds.overflow, []);
    const offsets = await sections.locator('.extension-detail-value:visible').evaluateAll(values => values.map(el => {
      const code = el.querySelector('code');
      const lineCenter = code.getBoundingClientRect().top + parseFloat(getComputedStyle(code).lineHeight) / 2;
      const icon = el.querySelector('svg').getBoundingClientRect();
      return Math.abs(lineCenter - icon.top - icon.height / 2);
    }));
    assert.ok(offsets.every(offset => offset < 1.5), 'Copy buttons must align with the first line ' + offsets);
    await page.screenshot({ path: path.join(output, key + '.png'), scale: 'css', animations: 'disabled' });
    for (const part of ['capabilities', 'source', 'technical']) {
      await sections.locator('.extension-detail-' + part).screenshot({
        path: path.join(output, key + '-' + part + '.png'), scale: 'css', animations: 'disabled',
      });
    }
    console.log(key, bounds.width);
  }
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => localStorage.setItem('pi-studio:preferences',JSON.stringify({theme})), theme);
    await page.reload();
    await openPluginCatalog(page);
    await page.locator('.spatial-subnav').getByRole('button',{name:'扩展管理',exact:true}).click();
    await click('打开 ' + name + ' 设置');
    await sections.waitFor();
    await shot('closed-' + theme);
    for (const summary of await sections.locator('summary').all()) {
      await summary.click();
      await settle();
    }
    await body.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await shot('split-' + theme);
    await click('放大面板');
    await body.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await shot('full-' + theme, true);
    await click('退出全屏视图');
    await settle();
    await resizeToolHost(app, page, 1060, 790);
    await shot('narrow-' + theme);
    await page.evaluate(() => Object.defineProperty(navigator,'clipboard',{value:{writeText:async text => {window.testCopy = text;}}}));
    for (const [label, value] of [['安装来源',source],['内容哈希',sample.contentHash]]) {
      await click('复制' + label);
      assert.equal(await page.evaluate(() => window.testCopy), value);
    }
    await click('打开 工作区搜索 设置');
    await body.locator('.extension-detail-source[open]').waitFor();
    assert.equal(await sections.locator('details[open]').count(), 1);
    for (const summary of [sections.locator('.extension-detail-capabilities > summary'), sections.locator('.extension-detail-technical > summary')]) {
      await summary.click();
      await settle();
    }
    await shot('versions-' + theme);
    await resizeToolHost(app, page, 1396, 872);
  }
  assert.deepEqual(errors, []);
} catch (error) {
  await page?.screenshot({ path: path.join(output,'failure.png'), scale:'css' }).catch(()=>{});
  throw error;
} finally {
  await app?.close();
  await rm(profile,{ recursive:true, force:true });
}

import ExcelJS from 'exceljs';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';
import { seedSpatialPages } from './fixtures/spatial-pages.mjs';

const output = path.resolve('.qa/studio-pages');
const profile = await mkdtemp(path.join(os.tmpdir(), 'studio-pages-'));
const workspace = path.join(profile, 'pi-studio-demo');
const other = path.join(profile, 'agent-workbench');
const errors = [];
const captures = [];
let app;
try {
  for (const directory of [output, workspace, other]) await mkdir(directory, { recursive: true });
  await writeFile(path.join(workspace, 'README.md'), '# Project');
  const book = new ExcelJS.Workbook();
  book.addWorksheet('概览').addRows([['名称', '数量'], ['测试样本', 123]]);
  book.addWorksheet('明细').addRow(['第二页']);
  await book.xlsx.writeFile(path.join(workspace, 'data.xlsx'));
  const desktop = await launchTestDesktop(workspace, profile, 1440, 900);
  app = desktop.app;
  const { page } = desktop;
  page.setDefaultTimeout(6500);
  page.on('pageerror', e => errors.push(e.message));
  await page.locator('.spatial-shell').waitFor();
  await seedSpatialPages(page, path.join(profile, 'studio.sqlite'), workspace, other);
  const menu = async name => {
    await page.locator('.spatial-brand-btn').click();
    await page.locator('.spatial-drawer-links').getByRole('button', { name, exact: true }).click();
  };
  for (const [theme, width, height] of [['light', 1440, 900], ['dark', 1024, 700]]) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()
      .find(win => win.webContents.getURL().includes('index.html')).setContentSize(...size), [width, height]);
    await page.reload();
    await page.locator('.spatial-brand-btn').waitFor();
    await page.locator('.launch-screen').waitFor({ state: 'hidden' });
    await menu('系统设置');
    await page.locator('.settings-nav-row[data-settings-page="appearance"]').click();
    await page.locator('.theme-choice').filter({ hasText: theme === 'dark' ? '深色' : '浅色' }).click();
    await page.waitForFunction(value => document.documentElement.dataset.theme === value, theme);
    const shot = async name => {
      await page.waitForTimeout(370);
      await page.locator('.spatial-workspace .page-mask[data-loading=true]').first().waitFor({ state: 'hidden', timeout: 15_000 });
      const result = await page.evaluate(() => {
        const problems = [];
        const shell = document.querySelector('.spatial-workspace');
        if (!shell?.innerText.trim()) problems.push('blank page');
        if (document.documentElement.scrollWidth > innerWidth) problems.push('viewport overflow');
        for (const el of document.querySelectorAll('.spatial-workspace button, .spatial-workspace input')) {
          if (!el.getClientRects().length || el.closest('[inert], [aria-hidden=true]')) continue;
          const rect = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          if (style.visibility !== 'visible' || !rect.width || rect.y > innerHeight || rect.bottom < 0) continue;
          if (rect.right > innerWidth + 1 || rect.left < -1) {
            let parent = el.parentElement;
            while (parent && !['scroll','auto'].includes(getComputedStyle(parent).overflowX)) parent = parent.parentElement;
            if (!parent || parent.scrollWidth <= parent.clientWidth) problems.push('offscreen ' + el.outerHTML.slice(0, 90));
          }
        }
        return { width: innerWidth, height: innerHeight, problems: [...new Set(problems)] };
      });
      const file = theme + '-' + name.replace(/[^\p{L}\p{N}-]/gu, '-') + '.png';
      await page.screenshot({ path: path.join(output, file), scale: 'css' });
      console.log(file, result.problems);
      captures.push({ file, ...result });
    };
    const visit = async (prefix, selector) => {
      const rows = page.locator(selector);
      await rows.first().waitFor();
      const labels = await rows.evaluateAll(list => list.map(el => el.getAttribute('aria-label') || el.innerText.trim()));
      assert.ok(labels.length > 5);
      for (const [index, label] of labels.entries()) {
        const row = rows.nth(index);
        await row.click();
        await page.waitForFunction(([css, i]) => document.querySelectorAll(css)[i]?.getAttribute('aria-current') === 'page', [selector, index]);
        assert.equal(await row.getAttribute('aria-current'), 'page', label);
        await shot(prefix + '-' + index + '-' + label);
        if (label === '浏览器') {
          const group = page.getByRole('region', { name: '密码与自动填充', exact: true });
          await group.getByRole('button', { name: '添加' }).click();
          const dialog = page.getByRole('dialog', { name: '添加保存的密码' });
          await dialog.waitFor();
          await shot('password-dialog');
          await page.keyboard.press('Escape');
          await dialog.waitFor({ state: 'hidden' });
          const extensions = page.getByRole('switch', { name: '启用浏览器扩展程序' });
          await extensions.scrollIntoViewIfNeeded();
          await shot('browser-extensions');
        }
        if (label === '角色模板') {
          const search = page.locator('.spatial-cap-content input').first();
          const cards = page.locator('.tm-char-card.is-template');
          const last = cards.last();
          await last.scrollIntoViewIfNeeded();
          assert.ok(await last.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight), 'last template is reachable');
          await search.fill('Team Leader');
          await page.waitForFunction(() => document.querySelectorAll('.tm-char-card.is-template').length === 1);
          await shot('template-filter');
          await search.clear();
        }
      }
    };
    await menu('项目空间');
    await page.locator('.spatial-folder-card').first().waitFor();
    await shot('desktop');
    await page.keyboard.press('ControlOrMeta+k');
    await page.getByRole('combobox', { name: '搜索项目或画板' }).fill('项目');
    await shot('search');
    await page.keyboard.press('Escape');
    await page.locator('.spatial-folder-open').filter({ hasText: 'pi-studio-demo' }).click();
    await page.locator('.spatial-board-card').first().waitFor();
    await shot('project');
    await page.locator('[aria-controls="spatial-files"]').click();
    const files = page.locator('#spatial-files');
    await files.getByRole('button', { name: '放大项目文件' }).click();
    await files.getByText('README.md', { exact: true }).first().click();
    await files.getByRole('button', { name: '查看文件源码' }).click();
    await files.locator('.monaco-editor .view-line').first().waitFor();
    await shot('source');
    await files.getByText('data.xlsx', { exact: true }).first().click();
    await files.getByRole('table', { name: '概览 数据表' }).waitFor();
    await files.getByLabel('筛选当前工作表').fill('样本');
    await files.getByText('123', { exact: true }).waitFor();
    await files.getByText('明细', { exact: true }).click();
    await files.getByText('第二页', { exact: true }).waitFor();
    await shot('spreadsheet');
    await files.getByRole('button', { name: '关闭文件栏' }).click();
    await files.waitFor({ state: 'detached' });
    if (process.argv.includes('--files-only')) break;
    await page.getByRole('button', { name: '选择执行者' }).click();
    await page.locator('.thread-picker').waitFor();
    await shot('picker');
    await page.keyboard.press('Escape');
    const openBoard = async title => {
      await page.locator('.spatial-board-card').filter({ hasText: title }).click();
    };
    const returnToProject = async () => {
      await menu('项目空间');
      await page.locator('.spatial-folder-open').filter({ hasText: 'pi-studio-demo' }).click();
    };
    const control = name => page.getByRole('button', { name, exact: true });
    await openBoard('了解应用架构');
    const turns = page.locator('.turn-card');
    await turns.nth(1).waitFor();
    await control('重播图解').click();
    await control('暂停图解').click();
    await turns.nth(1).waitFor({ state: 'hidden' });
    assert.equal(await page.locator('.turn-link').count(), 0);
    await control('继续图解').click();
    await turns.nth(1).waitFor();
    await control('重播图解').waitFor();
    assert.equal(await page.locator('.turn-link').count(), 1);
    await shot('多轮回放');
    await returnToProject();
    await openBoard('比较两种存储方案');
    const variants = page.locator('.board-node[data-kind="variant"]');
    await variants.nth(1).waitFor();
    await control('重播图解').click();
    await control('暂停图解').click();
    await variants.first().waitFor({ state: 'hidden' });
    await control('结束播放').click();
    await variants.nth(1).waitFor();
    assert.equal(await page.locator('.board-edges path[marker-end]').count(), 2);
    await shot('方案竞速');
    await returnToProject();
    await openBoard('检查工作区磁盘占用');
    await page.locator('.board-canvas').waitFor();
    for (const label of ['画板','对话','代码变更','终端']) {
      const tab = page.locator('.t2-thread-tabs button').filter({ hasText: label });
      await tab.click();
      assert.equal(await tab.getAttribute('aria-selected'), 'true');
      if (label === '终端') await page.locator('.t2-terminal-wrap .xterm-screen').first().waitFor();
      await shot(label);
    }
    await menu('临时对话');
    await page.locator('.spatial-scratch').waitFor();
    await shot('scratchpad');
    await menu('能力中心');
    await visit('capabilities', '.spatial-subnav button');
    await menu('系统设置');
    await visit('settings', '.spatial-settings-nav [data-settings-page]');
    await page.keyboard.press('ControlOrMeta+k');
    const search = page.getByRole('searchbox', { name: '搜索设置' });
    await search.fill('模型');
    await shot('settings-search');
    await search.press('Escape');
    assert.equal(await search.inputValue(), '');
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(captures.filter(c => c.problems.length), []);
} catch (error) {
  if (app) await (await app.firstWindow()).screenshot({ path: path.join(output, 'failure.png'), scale: 'css' }).catch(() => {});
  throw error;
} finally {
  await app?.close().catch(() => {});
  await rm(profile, { recursive: true, force: true });
  await writeFile(path.join(output, process.argv.includes('--files-only') ? 'files.json' : 'report.json'), JSON.stringify({ captures, errors }, null, 2));
}

/** Exercise the shared detail drawer and project files with real Chromium layout. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';
import { openToolPanel, hideToolPanel } from './fixtures/tool-panel.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const output = path.join(root, '.qa/panel-motion');
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(tmpdir(), 'studio-panel-'));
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
  page.setDefaultTimeout(5000);
  const resize = width => app.evaluate(({ BrowserWindow }, w) => {
    BrowserWindow.getAllWindows().find(win => win.webContents.getURL().includes('index.html')).setContentSize(w, 800);
  }, width);
  await resize(1280);
  const cwd = path.join(profile, 'demo');
  await mkdir(cwd);
  await writeFile(path.join(cwd, 'README.md'), '# 测试预览');
  const nested = 'src/projects/packages/very-long-directory/team-workspace/feature-components';
  const filename = 'ResponsiveWorkspacePreviewWithALongName.tsx';
  await mkdir(path.join(cwd, nested), { recursive: true });
  await writeFile(path.join(cwd, nested, filename), '// preview');
  const db = new DatabaseSync(env.PI_STUDIO_DB);
  db.prepare('INSERT INTO workspaces(cwd,name,hidden,position,created_at,updated_at) VALUES(?,?,0,0,?,?)').run(cwd, 'Demo', Date.now(), Date.now());
  db.close();
  await page.reload();
  await page.locator('.spatial-folder-open').first().waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(() => Object.assign(document.documentElement.dataset, { theme: 'dark', reducedMotion: 'false' }));
  const shot = name => page.screenshot({ path: path.join(output, name + '.png'), scale: 'css' });
  const button = name => page.getByRole('button', { name, exact: true });
  const open = () => page.locator('.spatial-inbox-btn').click();
  const bodyWidth = async () => (await page.locator('.spatial-body').boundingBox()).width;
  const detail = '.studio-panel-frame';
  const files = '.spatial-files';
  async function trace(name, selector, action) {
    await page.evaluate(sel => {
      const samples = [];
      window.takeSamples = () => { cancelAnimationFrame(id); return samples; };
      function tick() {
        const el = document.querySelector(sel);
        if (el && el.offsetWidth) {
          const box = el.getBoundingClientRect();
          samples.push([Math.round(box.left), Math.round(box.width), +getComputedStyle(el).opacity,
            document.querySelector('.spatial-body').offsetWidth]);
        }
        id = requestAnimationFrame(tick);
      }
      let id = requestAnimationFrame(tick);
    }, selector);
    await action();
    await page.waitForTimeout(370);
    const samples = await page.evaluate(() => window.takeSamples());
    console.log(name, samples.length, 'frames', samples[0], '→', samples.at(-1));
    assert.ok(new Set(samples.map(row => row[0])).size >= 3, name + ' needs intermediate positions');
    return samples;
  }
  const full = await bodyWidth();
  const opening = await trace('dock', detail, open);
  const docked = await bodyWidth();
  // The slot reserves its final width immediately. Only the panel slides over the gutter.
  assert.ok(opening.every(([x,,, width]) => width === docked && x >= width + 14), 'opening must not reflow or cover the canvas');
  assert.ok(Math.abs(opening.at(-1)[0] - docked - 16) <= 2, 'docked panel meets the canvas gutter');
  assert.ok(docked < full);
  await shot('docked');
  const grip = page.getByRole('separator', { name: '调整详情宽度' });
  await grip.press('ArrowLeft');
  assert.equal(await bodyWidth(), docked - 24);
  await grip.press('ArrowRight');
  assert.equal(await bodyWidth(), docked);
  await trace('maximize', detail, () => button('放大面板').click());
  assert.equal((await page.locator(detail).boundingBox()).width, 1280);
  const heading = await page.locator('.studio-panel-heading strong').boundingBox();
  if (process.platform === 'darwin') assert.ok(heading.x >= 78, 'title must clear the native buttons');
  await shot('expanded');
  await trace('restore', detail, () => page.keyboard.press('Escape'));
  assert.equal(await bodyWidth(), docked);
  await button('悬浮显示').click();
  await page.waitForTimeout(335);
  assert.equal(await bodyWidth(), full);
  await shot('floating');
  await trace('reverse', detail, async () => {
    await button('放大面板').click();
    await page.waitForTimeout(100);
    await page.locator('[aria-label="还原面板"]').evaluate(el => el.click());
  });
  assert.ok(await page.locator(detail + '[data-floating]').isVisible());
  await trace('close', detail, () => button('关闭详情').click());
  await page.locator(detail).waitFor({ state: 'detached' });
  await page.locator('.spatial-folder-open').first().click();
  await button('项目文件').waitFor();
  await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
  await trace('open files', files, () => button('项目文件').click());
  const pane = page.locator(files);
  const original = await pane.boundingBox();
  const search = pane.getByRole('searchbox', { name: '搜索工作区文件' });
  await search.fill('ResponsiveWorkspace');
  const pathRow = pane.locator('.explorer-path').first();
  await pathRow.waitFor();
  assert.equal(await pathRow.getAttribute('title'), nested + '/' + filename);
  assert.ok(await pathRow.evaluate(row => row.scrollWidth <= row.clientWidth &&
    [...row.querySelectorAll('.explorer-basename, .explorer-dirname')].every(el =>
      el.clientWidth > 0 && getComputedStyle(el).whiteSpace === 'nowrap' && el.scrollHeight <= el.clientHeight + 1)));
  await shot('files-search');
  await search.clear();
  await page.getByRole('treeitem').filter({ hasText: 'README.md' }).click();
  await page.locator('.file-preview-identity').waitFor();
  const preview = await page.locator('.file-preview-identity').elementHandle();
  await trace('maximize files', files, () => button('放大项目文件').click());
  assert.equal((await pane.boundingBox()).width, (await page.locator('.spatial-workspace').boundingBox()).width);
  const tree = await page.locator('.spatial-files-tree').boundingBox();
  const reading = await page.locator('.spatial-files-preview').boundingBox();
  assert.ok(tree.width > 240 && reading.x >= tree.x + tree.width - 1, 'side-by-side file explorer');
  await shot('files-expanded');
  await trace('restore files', files, () => button('还原文件栏').click());
  assert.equal((await pane.boundingBox()).width, original.width);
  assert.ok(await preview.evaluate(el => el.isConnected), 'zoom should preserve the file preview');
  await trace('reopen files', files, async () => {
    await button('关闭文件栏').click();
    await page.waitForTimeout(115);
    await page.locator('.spatial-file-trigger').evaluate(el => el.click());
  });
  assert.equal((await pane.boundingBox()).width, original.width);
  assert.ok(await preview.evaluate(el => el.isConnected));
  await trace('close files', files, () => button('项目文件').click());
  await pane.waitFor({ state: 'detached' });
  await open();
  await button('放大面板').click();
  await page.waitForTimeout(95);
  await page.locator('[aria-label="关闭详情"]').evaluate(el => el.click());
  await page.locator(detail).waitFor({ state: 'detached' });
  await resize(980);
  await trace('narrow', detail, open);
  await shot('narrow');
  await trace('narrow close', detail, () => page.keyboard.press('Escape'));
  await page.locator(detail).waitFor({ state: 'detached' });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open();
  await button('放大面板').click();
  assert.equal(await page.locator(detail).evaluate(el => el.getAnimations().length), 0);
  await button('关闭详情').click();
  await page.locator(detail).waitFor({ state: 'detached' });
  await resize(1280);
  await page.evaluate(() => window.piApi.floatingWorkspaceSetSettings({ enabled: true, emptyPanelAction: 'picker' }));
  const tools = await openToolPanel(app, page, () => page.evaluate(() => window.piApi.openToolWindow()));
  await tools.getByRole('button', { name: '放大工具面板' }).click();
  await tools.locator('.tool-window-frame[data-maximized]').waitFor();
  const workspace = await page.locator('.spatial-workspace').boundingBox();
  const native = await app.evaluate(({ BrowserWindow, WebContentsView }, url) => {
    const host = BrowserWindow.getAllWindows().find(win => win.webContents.getURL() === url);
    return host.contentView.children.find(child => child instanceof WebContentsView
      && child.webContents.getURL().includes('tools.html')).getBounds();
  }, page.url());
  for (const key of ['x', 'y', 'width', 'height']) assert.ok(Math.abs(native[key] - workspace[key]) < 2, key);
  const stage = await tools.locator('.tool-picker-stage:visible').boundingBox();
  const title = await tools.locator('.tool-picker-title:visible').boundingBox();
  const controls = await tools.locator('.tool-window-controls:visible').boundingBox();
  assert.ok(Math.abs(stage.x - title.x) <= 1 && Math.abs(stage.x + stage.width - controls.x - controls.width) <= 1,
    'tool picker header and content must use the same width');
  await tools.screenshot({ path: path.join(output, 'tool-expanded.png'), scale: 'css' });
  await tools.getByRole('button', { name: '还原面板大小' }).click();
  await tools.locator('.tool-window-frame[data-maximized]').waitFor({ state: 'detached' });
  await hideToolPanel(page, tools);
  assert.deepEqual(errors, []);
  console.log('Panel interactions passed');
} catch (error) {
  if (app) await (await app.firstWindow()).screenshot({ path: path.join(output, 'failure.png'), scale: 'css' }).catch(() => {});
  throw error;
} finally {
  if (app) await app.close().catch(() => {});
  await rm(profile, { recursive: true, force: true });
}


/** Exercise the shared detail drawer and project files with real Chromium layout. */
import assert from 'node:assert/strict';
import { checkPanelEdges } from './fixtures/panel-edges.mjs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';
import { openToolPanel, hideToolPanel } from './fixtures/tool-panel.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const output = path.join(root, '.qa/panel-motion');
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'studio-panel-'));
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
  db.prepare('INSERT INTO weave_workspaces(cwd,name,hidden,position,created_at,updated_at) VALUES(?,?,0,0,?,?)').run(cwd, 'Demo', Date.now(), Date.now());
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
      const fades = new Set();
      window.takeSamples = () => { cancelAnimationFrame(id); return { samples, fades: [...fades] }; };
      function tick() {
        for (const motion of document.getAnimations()) {
          if (motion.effect.pseudoElement?.includes('studio-content')) fades.add(motion.animationName);
        }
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
    const { samples, fades } = await page.evaluate(() => window.takeSamples());
    console.log(name, samples.length, 'frames', samples[0], '→', samples.at(-1));
    assert.ok(fades.includes('studio-page-leave') && fades.includes('studio-page-arrive'), name + ' needs a crossfade');
    assert.ok(new Set(samples.map(row => row[3])).size <= 2, name + ' reflowed the source');
    return samples;
  }
  const full = await bodyWidth();
  const opening = await trace('split', detail, open);
  assert.ok(opening.every(([, pane, , width]) => Math.abs(width + pane - full) <= 1), 'the panes share the canvas throughout');
  const frame = page.locator(detail);
  const drawer = frame.locator('.pi-side-drawer');
  const initial = await frame.boundingBox();
  assert.equal(await frame.getAttribute('data-mode'), 'split');
  await checkPanelEdges(drawer, false);
  await shot('split');
  const grip = page.getByRole('separator', { name: '调整详情宽度' });
  await grip.press('ArrowLeft');
  assert.equal((await frame.boundingBox()).width, initial.width + 24);
  assert.equal(await bodyWidth(), full - initial.width - 24);
  await grip.press('ArrowRight');
  assert.deepEqual(await frame.boundingBox(), initial);
  await trace('maximize', detail, () => button('放大面板').click());
  await checkPanelEdges(drawer, true);
  assert.equal(await page.locator('dialog:modal').count(), 0);
  const heading = await page.locator('.studio-panel-heading strong').boundingBox();
  if (process.platform === 'darwin') assert.ok(heading.y >= 44 || heading.x >= 78, 'title must clear the native buttons');
  await shot('expanded');
  async function toggleRail() {
    const samples = await page.evaluate(async () => {
      const title = document.querySelector('.studio-panel-tab.is-source');
      const history = document.querySelector('.studio-sidebar-history');
      const left = document.querySelector('.studio-sidebar-toggle');
      const values = [];
      const start = performance.now();
      left.click();
      do {
        await new Promise(resolve => requestAnimationFrame(resolve));
        const a = title.getBoundingClientRect();
        const b = history.getBoundingClientRect();
        values.push([a.x, a.x - b.right, a.y + a.height / 2 - b.y - b.height / 2]);
      } while (performance.now() - start < 380);
      return values;
    });
    assert.ok(samples.every(([, gap, center]) => gap >= 0 && Math.abs(center) <= 1), JSON.stringify(samples));
    assert.ok(new Set(samples.map(row => row[0])).size === 2, 'title moves directly to the final position');
  }
  await toggleRail();
  await page.locator('.studio-sidebar[data-closed=true]').waitFor({ state: 'attached' });
  await checkPanelEdges(drawer, true);
  if (process.platform === 'darwin') assert.ok((await drawer.locator('.studio-panel-heading strong').boundingBox()).x >= 78);
  const history = await page.locator('.studio-sidebar-history').boundingBox();
  const crumb = frame.locator('.studio-panel-tab.is-source');
  assert.ok((await crumb.boundingBox()).x >= history.x + history.width, 'source title clears history buttons');
  await shot('expanded-no-sidebar');
  await toggleRail();
  await toggleRail();
  await crumb.click();
  await page.locator('.spatial-folder-open').first().waitFor();
  await frame.locator('.studio-panel-tab:not(.is-source)').click();
  await page.locator('.studio-panel-frame[data-mode="detail"]').waitFor();
  assert.equal(await frame.getAttribute('data-mode'), 'detail');
  await trace('restore', detail, () => page.keyboard.press('Escape'));
  await button('展开侧边栏').click();
  await page.waitForTimeout(350);
  assert.equal(await bodyWidth(), full - initial.width);
  await trace('reverse', detail, async () => {
    await button('放大面板').click();
    await page.waitForTimeout(100);
    await page.locator('[aria-label="退出全屏视图"]').evaluate(el => el.click());
  });
  assert.ok(await page.locator(detail + ':not([data-expanded])').isVisible());
  assert.equal(await bodyWidth(), full - initial.width);
  await trace('close', detail, () => button('关闭详情').click());
  await page.locator(detail).waitFor({ state: 'detached' });
  assert.equal(await bodyWidth(), full);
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
  await trace('maximize files', files, () => button('放大面板').click());
  await checkPanelEdges(pane, true);
  const tree = await page.locator('.spatial-files-tree').boundingBox();
  const reading = await page.locator('.spatial-files-preview').boundingBox();
  assert.ok(tree.width >= 192 && tree.width <= 236 && reading.x >= tree.x + tree.width - 1, 'side-by-side file explorer');
  await shot('files-expanded');
  await pane.locator('.studio-panel-tab.is-source').click();
  await pane.locator('.studio-source-actions .spatial-file-trigger').click({ trial: true });
  await pane.locator('.studio-panel-tab:not(.is-source)').click();
  assert.ok(await preview.evaluate(el => el.isConnected), 'switching pages retains the file preview');
  await trace('restore files', files, () => button('退出全屏视图').click());
  assert.equal((await pane.boundingBox()).width, original.width);
  assert.ok(await preview.evaluate(el => el.isConnected), 'zoom should preserve the file preview');
  await trace('close preview', files, () => button('关闭文件栏').click());
  await pane.waitFor({ state: 'detached' });
  await trace('reopen files', files, () => button('项目文件').click());
  assert.equal((await pane.boundingBox()).width, original.width);
  await pane.getByRole('treeitem').filter({ hasText: 'README.md' }).waitFor();
  await trace('close files', files, () => button('关闭文件栏').click());
  await pane.waitFor({ state: 'detached' });
  await open();
  await button('放大面板').click();
  await page.waitForTimeout(95);
  await page.locator('[aria-label="关闭详情"]').evaluate(el => el.click());
  await page.locator(detail).waitFor({ state: 'detached' });
  await resize(880);
  await trace('narrow', detail, open);
  assert.equal(await frame.getAttribute('data-mode'), 'detail');
  await checkPanelEdges(drawer, true);
  await shot('narrow');
  await trace('narrow close', detail, () => page.keyboard.press('Escape'));
  await page.locator(detail).waitFor({ state: 'detached' });
  await resize(1280);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open();
  await button('放大面板').click();
  assert.equal(await page.locator(detail).evaluate(el => el.getAnimations().length), 0);
  await button('关闭详情').click();
  await page.locator(detail).waitFor({ state: 'detached' });
  await resize(1280);
  await page.evaluate(() => window.piApi.floatingWorkspaceSetSettings({ enabled: true, emptyPanelAction: 'picker', quitPolicy: 'clear' }));
  const tools = await openToolPanel(app, page, () => page.evaluate(() => window.piApi.openToolWindow()));
  await tools.locator('.tool-sidebar').waitFor();
  const workspace = await page.locator('.spatial-workspace').boundingBox();
  const native = await app.evaluate(({ BrowserWindow, WebContentsView }, url) => {
    const host = BrowserWindow.getAllWindows().find(win => win.webContents.getURL() === url);
    return host.contentView.children.find(child => child instanceof WebContentsView
      && child.webContents.getURL().includes('tools.html')).getBounds();
  }, page.url());
  for (const key of ['x', 'y', 'width', 'height']) assert.ok(Math.abs(native[key] - workspace[key]) < 2, key);
  const header = await tools.locator('.tool-tabs:visible').boundingBox();
  const title = await tools.locator('.tool-stage-crumb:visible').boundingBox();
  const controls = await tools.locator('.tool-window-controls:visible').boundingBox();
  assert.ok(title.x - header.x <= 24 && header.x + header.width - (controls.x + controls.width) <= 24,
    'the tool header should span the stage');
  await tools.screenshot({ path: path.join(output, 'tool-expanded.png'), scale: 'css' });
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


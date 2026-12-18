/** Measure real routes using one shared inspector. Emulate viewport and native fullscreen chrome separately. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';
import { columnInset } from './fixtures/panel-edges.mjs';
import { MIN_SPLIT_WIDTH, panelDimensions } from '../../web/src/shared/ui/panel-width.ts';

const output = fileURLToPath(new URL('../../.qa/content-widths/', import.meta.url));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
const workspace = path.join(profile, 'demo');
const rows = [], routes = [], errors = [];
let app, page;
try {
  await mkdir(workspace);
  ({ app, page } = await launchTestDesktop(workspace, profile, 1396, 872));
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => Object.assign(document.documentElement.dataset, { theme: 'dark', reducedMotion: 'true' }));
  await app.evaluate(({ ipcMain }) => {
    const now = Date.now();
    const record = { id: 'qa-draft', title: '整理评审要点', createdAt: now - 60000, updatedAt: now, modelRef: 'demo/model', thinkingLevel: 'off' };
    ipcMain.removeHandler('pi:temporary-model');
    ipcMain.handle('pi:temporary-model', () => ({
      modelRef: record.modelRef, label: '示例模型', thinkingLevel: 'off', thinkingLevels: ['off'],
      defaultThinkingLevel: 'off', effectiveThinkingLevel: 'off', supportsImages: true,
    }));
    ipcMain.removeHandler('pi:temporary-history');
    ipcMain.removeHandler('pi:temporary-read');
    ipcMain.handle('pi:temporary-history', () => [record]);
    ipcMain.handle('pi:temporary-read', () => ({ ...record, messages: [
      { role: 'user', timestamp: record.createdAt, content: [{ type: 'text', text: '这次评审先看什么？' }] },
      { role: 'assistant', timestamp: now, content: [{ type: 'text', text: '先确认变更影响哪些用户，再讨论验收条件和发布时间。' }] },
    ] }));
  });
  const session = await page.context().newCDPSession(page);
  const settle = () => page.evaluate(async () => {
    await document.fonts.ready;
    for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
  });
  const click = selector => page.locator(selector).first().evaluate(el => el.click());
  async function viewport(width, closed, fullscreen) {
    await session.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false });
    await page.evaluate(({ closed, fullscreen }) => {
      document.documentElement.dataset.windowFullscreen = String(fullscreen);
      if (document.querySelector('.studio-sidebar').dataset.closed !== String(closed))
        document.querySelector('.studio-sidebar-toggle').click();
    }, { closed, fullscreen });
    await settle();
  }
  const frame = page.locator('.studio-panel-frame');
  async function measure(name, selector, width, closed, fullscreen, state) {
    await settle();
    const metrics = await page.evaluate(selector => {
      const source = document.querySelector(selector);
      const stage = document.querySelector('.spatial-stage');
      const panel = document.querySelector('.pi-side-drawer');
      const body = document.querySelector('.spatial-workspace');
      const edges = (owner, node) => {
        const rect = node.getBoundingClientRect(), area = owner.getBoundingClientRect();
        const css = getComputedStyle(node);
        const start = rect.left + parseFloat(css.paddingLeft) - area.left - owner.clientLeft;
        const end = area.left + owner.clientLeft + owner.clientWidth - rect.right + parseFloat(css.paddingRight);
        return [start, end, owner.clientWidth - start - end].map(n => Math.round(n * 10) / 10);
      };
      return {
        stage: stage.clientWidth, pane: body.clientWidth, source: edges(body, source),
        text: source.matches('.composer-wrap') ? edges(body, document.querySelector('.temporary-scroll .chat-column')) : null,
        mode: panel?.parentElement.dataset.mode || 'closed', detail: panel?.clientWidth,
        data: panel && edges(panel, panel.querySelector('.needs-you-body')),
        overflow: [source, body, stage, panel, ...document.querySelectorAll('.settings-content, .plg-workspace, .temporary-chat, .needs-you-body')]
          .filter(el => el && el.scrollWidth > el.clientWidth + 1).map(el => el.className),
      };
    }, selector);
    rows.push({ name, width, closed, fullscreen, state, ...metrics });
    if (width === 1440 && !fullscreen && (!closed || state === 'detail') && state !== 'source')
      await page.screenshot({ path: path.join(output, name + '-' + state + (closed ? '-collapsed' : '') + '.png'), scale: 'css' });
  }
  for (const [name, menu, selector] of [
    ['empty', '临时对话', '.temporary-chat .composer-wrap'],
    ['chat', '临时对话', '.temporary-chat .composer-wrap'],
    ['capabilities', '能力中心', '.plg-workspace-shell'],
    ['settings', '系统设置', '.settings-page-frame'],
  ]) {
    await viewport(1396, false, false);
    if (name === 'chat') {
      await click('.temp-history-row');
      await page.locator('.temporary-messages').waitFor();
    } else {
      await page.getByRole('button', { name: /^切换空间/ }).click();
      await page.getByRole('menuitemradio', { name: menu }).click();
    }
    await page.locator(selector).first().waitFor();
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
    if (name === 'empty' || name === 'chat') {
      await page.locator('.temporary-composer').getByText('示例模型', { exact: true }).waitFor();
      if (name === 'empty') await page.locator('.temporary-empty-hero img').evaluate(img => img.decode());
      for (const theme of ['light', 'dark']) {
        await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
        await settle();
        await page.screenshot({ path: path.join(output, name + '-' + theme + '.png'), scale: 'css' });
      }
    }
    for (const width of [760, 960, 1024, 1440, 1920, 2560]) for (const closed of [false, true]) {
      await viewport(width, closed, false);
      const check = async state => {
        for (const fullscreen of [false, true]) {
          await page.evaluate(value => { document.documentElement.dataset.windowFullscreen = String(value); }, fullscreen);
          await measure(name, selector, width, closed, fullscreen, state);
        }
      };
      await check('closed');
      await click('.spatial-inbox-btn');
      await frame.waitFor();
      await settle();
      const { compact } = panelDimensions(rows.at(-1).stage, null);
      assert.equal(await frame.getAttribute('data-mode'), compact ? 'detail' : 'split');
      if (!compact) {
        await check('split');
        await click('.studio-panel-actions [aria-label="放大面板"]');
      }
      await check('detail');
      await click('.studio-panel-tab.is-source');
      await check('source');
      await click('.studio-panel-actions > button:last-child');
      await frame.waitFor({ state: 'detached' });
    }
    console.log(name, rows.length);
    if (name === 'chat' || name === 'empty') continue;

    // Check each subpage in a large workspace and at the minimum usable source width.
    const settings = name === 'settings';
    const nav = page.locator(settings ? '[data-settings-page]' : '.spatial-subnav button');
    const shell = settings ? selector : '.spatial-cap-stage :is(.plg-workspace-shell,.ps-workspace-shell,.ps-stage,.rh-workspace-shell,.stage-content)';
    await viewport(1920, false, false);
    const chrome = await page.evaluate(() => innerWidth - document.querySelector('.spatial-stage').clientWidth);
    for (const entry of await nav.all()) {
      const route = await entry.evaluate(el => el.dataset.settingsPage || el.textContent.trim());
      await entry.evaluate(el => el.click());
      await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
      await page.locator(shell).first().waitFor();
      if (settings) await page.locator('.settings-content h1').first().waitFor();
      for (const split of [false, true]) {
        if (split) {
          await viewport(chrome + MIN_SPLIT_WIDTH, false, false);
          await click('.spatial-inbox-btn');
          const separator = page.getByRole('separator', { name: '调整详情宽度' });
          await separator.press('ArrowLeft');
          await separator.press('ArrowLeft');
        }
        await settle();
        if (!settings) {
          const header = page.locator(shell).first().locator(':scope > .capability-header');
          const heading = header.locator('h1');
          assert.equal((await heading.textContent()).replaceAll(' ', ''), route.replaceAll(' ', ''), route);
          assert.equal(await heading.evaluate(el => el.clientWidth <= 1), split, route);
          const aligned = await header.evaluate(el => {
            const shell = el.parentElement;
            const box = el.getBoundingClientRect();
            const style = getComputedStyle(shell);
            const bounds = shell.getBoundingClientRect();
            return (Math.abs(box.left - bounds.left - parseFloat(style.paddingLeft)) < 1 &&
              Math.abs(bounds.right - box.right - parseFloat(style.paddingRight)) < 1 &&
              Math.abs(box.top - bounds.top - parseFloat(style.getPropertyValue('--cap-top'))) < 1);
          });
          assert.ok(aligned, route + ' header alignment');
          if (process.env.CAPTURE_HEADERS) await page.screenshot({ path: path.join(output, route + (split ? '-split' : '') + '.png') });
        }
        const stats = await page.locator(shell).first().evaluate(el => {
          const pane = document.querySelector('.spatial-workspace');
          const left = el.getBoundingClientRect().left - pane.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft);
          const right = pane.getBoundingClientRect().right - el.getBoundingClientRect().right + parseFloat(getComputedStyle(el).paddingRight);
          const overflow = [el, el.closest('main'), ...el.querySelectorAll('header, .settings-preference-card, .settings-card, .plg-workspace-body, .ps-workspace-body, .rh-workspace-body')]
            .filter(node => node && node.scrollWidth > node.clientWidth + 1).map(node => [node.className, node.scrollWidth - node.clientWidth]);
          return { left, right, width: pane.clientWidth, canvas: !!el.querySelector('.pcal-board'), overflow };
        });
        routes.push({ route, split, settings, ...stats });
        if (stats.overflow.length) console.log(route, stats);
        if (split) {
          await page.getByRole('separator', { name: '调整详情宽度' }).press('Enter');
          await click('.studio-panel-actions > button:last-child');
          await frame.waitFor({ state: 'detached' });
          await viewport(1920, false, false);
        }
      }
    }
  }
  await writeFile(path.join(output, 'measurements.json'), JSON.stringify(rows, null, 2));
  await writeFile(path.join(output, 'routes.json'), JSON.stringify(routes, null, 2));
  const issues = [];
  for (const r of routes) {
    const gap = columnInset(r.width, r.settings ? 'form' : 'list');
    if (r.split) assert.equal(r.width, 390, r.route);
    if (r.overflow.length || Math.abs(r.left - gap) > 1 || Math.abs(r.right - gap) > 1) issues.push(r);
  }
  console.log(routes.length + ' subpage widths');
  for (const r of rows) {
    const { panelWidth } = panelDimensions(r.stage, null);
    const split = r.state === 'split';
    const aligned = (edges, size, layout) => {
      const gap = columnInset(size, layout);
      return edges.every((n, i) => Math.abs(n - (i === 2 ? size - 2 * gap : gap)) < 1);
    };
    if (r.mode !== r.state || r.overflow.length || r.pane !== r.stage - (split ? panelWidth : 0) ||
        !aligned(r.source, r.pane, r.name === 'capabilities' ? 'list' : 'reading') ||
        (r.text && !aligned(r.text, r.pane, 'reading')) ||
        (r.data && (r.detail !== (split ? panelWidth - 1 : r.stage) || !aligned(r.data, r.detail, 'list')))) issues.push(r);
  }
  assert.equal(issues.length, 0, JSON.stringify(issues.slice(0, 3)));
  assert.deepEqual(errors, []);
  console.log(rows.length + ' source/detail layouts aligned');
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}

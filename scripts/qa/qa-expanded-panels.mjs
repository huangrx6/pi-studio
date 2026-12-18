/** Exercise actual drawer layouts in Chromium, with desktop data isolated in the fixture. */
import assert from 'node:assert/strict';
import { checkPanelEdges, columnInset } from './fixtures/panel-edges.mjs';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright-core';
import { materialFileTheme } from '../icons/material-file-theme.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const output = path.join(root, '.qa/expanded-panels');
await mkdir(output, { recursive: true });
const server = await createServer({
  root, configFile: false, cacheDir: path.join(output, 'vite'), esbuild: { jsx: 'automatic' },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  optimizeDeps: { entries: ['scripts/qa/fixtures/expanded-panels.tsx'] },
  plugins: [materialFileTheme(), {
    name: 'expanded-panels-qa',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url !== '/') return next();
        res.setHeader('Content-Type', 'text/html');
        res.end('<!DOCTYPE html><html data-platform="darwin" data-reduced-motion="true" data-theme="light"><link rel="icon" href="data:,"><div id="root"></div><script type="module" src="/scripts/qa/fixtures/expanded-panels.tsx"></script></html>');
      });
    },
  }],
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : undefined), headless: true });
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', error => { console.error(error.message); errors.push(error.message); });
  page.on('console', line => { if (line.type() === 'error') console.error(line.text().slice(0, 300)); });
  await page.goto(server.resolvedUrls.local[0], { timeout: 60000, waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.examples, {}, { timeout: 60000 });
  const pageBodies = {
    commit: '.git-commit-diff-body', inspector: '.t2-inspector-scroll', mixed: '.t2-inspector-scroll', changes: '.t2-inspector-scroll',
    decisions: '.needs-you-body', plan: '.pdd-body', report: '.plan-run-drawer-body',
    threadCalls: '.req-thread-list-scroll', requests: '[data-panel-workspace]', remotes: '.remote-ide-split', request: '.req-detail-scroll', host: '.remote-drawer-body',
    preset: '.t2-drawer-body', template: '.t2-drawer-body', sources: '.web-sources-list',
    context: '.board-context-tools', skills: '.skill-source-panel fieldset', skill: '.skill-detail-hero',
    quota: '.quota-detail-body', update: '.update-body', plugin: '.plugin-detail-drawer-body',
    shortcuts: '.shortcut-list', mcp: '.mcp-detail-body',
  };
  const triggers = { sources: '.web-sources-trigger', context: '.board-context-trigger', report: '.plan-dossier-hit',
    publishers: '.extension-library-tool', directories: '.skill-library-action:has-text("技能目录")',
    skills: '.skill-library-action:has-text("管理源")', tool: '.agent-tool-open' };
  const drawer = page.locator('.pi-side-drawer');
  const shot = async name => {
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    await page.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' });
  };
  const button = name => drawer.getByRole('button', { name, exact: true });
  // A wide split and an expanded page must use the same inner column.
  async function checkDetailColumn(name) {
    const bounds = await drawer.evaluate((panel, selector) => {
      const layout = panel.dataset.layout;
      if (layout === 'workspace') return null;
      const node = panel.querySelector(selector);
      const css = getComputedStyle(node);
      const box = node.getBoundingClientRect();
      const start = panel.getBoundingClientRect().left + panel.clientLeft;
      return { layout, width: panel.clientWidth,
        left: box.left - start + parseFloat(css.paddingLeft),
        right: start + panel.clientWidth - box.right + parseFloat(css.paddingRight) };
    }, pageBodies[name] || '.detail-body');
    if (!bounds) return;
    const inset = columnInset(bounds.width, bounds.layout);
    assert.ok([bounds.left, bounds.right].every(n => Math.abs(n - inset) < 1.1), name + ' column ' + JSON.stringify(bounds));
  }
  async function checkPage(name, width, zoom, fullscreen) {
    const bounds = await drawer.evaluate((panel, target) => {
      const header = panel.querySelector('.studio-panel-heading');
      const content = panel.querySelector(target);
      const start = header.firstElementChild.getBoundingClientRect().left - panel.getBoundingClientRect().left;
      const end = panel.getBoundingClientRect().right - header.lastElementChild.getBoundingClientRect().right;
      const left = content && content.getBoundingClientRect().left - panel.getBoundingClientRect().left + parseFloat(getComputedStyle(content).paddingLeft);
      const right = content && panel.getBoundingClientRect().right - content.getBoundingClientRect().right + parseFloat(getComputedStyle(content).paddingRight);
      return {
        start, end, left, right, top: header.getBoundingClientRect().top,
        overflow: [panel, ...panel.querySelectorAll('*')].filter(el =>
          el.clientWidth && el.scrollWidth > el.clientWidth + 2 && getComputedStyle(el).overflowX === 'auto'
        ).map(el => el.className),
      };
    }, pageBodies[name] || '.detail-body');
    await checkPaths(name, width);
    if (zoom === 1) await checkDetailColumn(name);
    const context = name + ' at ' + width + (fullscreen ? ' fullscreen' : ' windowed');
    assert.ok(bounds.left !== null && bounds.left >= 0 && bounds.right >= 0, context + ' body in bounds: ' + JSON.stringify(bounds));
    assert.ok(Math.abs(bounds.top - (await drawer.boundingBox()).y) <= 1.1, context + ' fixed title');
    assert.equal(await drawer.locator('.studio-panel-heading').count(), 1);
    assert.deepEqual(bounds.overflow, [], context + ' horizontal overflow');
  }
  async function checkPaths(name, width) {
    const issues = await drawer.evaluate(panel => {
      const problems = [];
      const rows = [...panel.querySelectorAll('.t2-changed-file')];
      for (const row of rows) {
        if (!row.title || row.offsetHeight !== rows[0].offsetHeight || row.scrollWidth > row.clientWidth ||
          row.querySelector('.t2-diff-file-stats').getBoundingClientRect().right > row.getBoundingClientRect().right)
          problems.push(row.title);
      }
      for (const el of panel.querySelectorAll('.studio-path, .t2-file-directory, .studio-filename, .studio-filename > span')) {
        if (!el.offsetWidth) continue;
        if (getComputedStyle(el).whiteSpace !== 'nowrap' ||
          (el.matches('.studio-path') && (!el.title || el.textContent !== el.title)))
          problems.push(el.className);
      }
      return problems;
    });
    assert.deepEqual(issues.slice(0, 5), [], name + ' at ' + width + ' needs single-line paths with full values');
  }
  const examples = await page.evaluate(() => window.examples);
  for (const name of examples) {
    if (process.env.PANELS && !process.env.PANELS.split(',').includes(name)) continue;
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.evaluate(name => {
        Object.assign(document.documentElement.dataset, { theme: 'light', windowFullscreen: 'false' });
        document.documentElement.style.setProperty('--window-zoom', '1');
        window.showPanel(name);
      }, name);
      if (name === 'diff') {
        const rows = page.locator('.t2-diff-files-list .t2-changed-file');
        await rows.nth(1).click();
        assert.equal(await rows.nth(1).getAttribute('aria-current'), 'true');
        assert.equal(await rows.count(), 242);
        assert.ok(await rows.evaluateAll(nodes => nodes.every(row =>
          row.clientWidth >= row.scrollWidth && row.clientHeight === nodes[0].clientHeight)));
        await page.getByRole('button', { name: '含批注 (1)' }).click();
        assert.equal(await rows.count(), 1);
        assert.equal(await rows.first().getAttribute('title'), 'electron/main/core/db/models-repo.cjs');
        console.log(name, 'passed');
        continue;
      }
      if (name === 'editor') {
        const editor = page.locator('.settings-dialog.plan-editor');
        const input = editor.getByRole('textbox', { name: '计划名称' });
        await input.fill('每日检查');
        await editor.getByRole('button', { name: '完整编辑' }).click();
        assert.equal(await input.inputValue(), '每日检查');
        for (const width of [1440, 760]) {
          await page.setViewportSize({ width, height: 900 });
          await shot(width === 1440 ? 'editor' : 'editor-compact');
          const row = await editor.locator('.plan-form > section').evaluateAll(sections => sections.map(s => s.offsetTop));
          assert.equal(row[0] === row[1], width === 1440);
          assert.ok(await editor.locator('form').evaluate(form => form.scrollWidth <= form.clientWidth));
        }
        console.log(name, 'passed');
        continue;
      }
      if (name === 'tool') await page.locator('.agent-tool-group-trigger').first().click();
      if (triggers[name]) await page.locator(triggers[name]).first().evaluate(node => node.click());
      {
        await button('放大面板').waitFor();
        const frame = page.locator('.studio-panel-frame');
        assert.equal(await frame.getAttribute('data-mode'), 'split');
        await checkPanelEdges(drawer, false);
        if (name === 'threadCalls') {
          await drawer.locator('.req-event-row').nth(1).click();
          await drawer.locator('.req-metrics-grid').waitFor();
          await button('返回本次线程调用列表').click();
          assert.equal(await drawer.locator('.req-event-row').count(), 2);
          assert.equal(await drawer.locator('.duration-chart').count(), 0);
        }
        if (name === 'request') {
          const grip = page.getByRole('separator', { name: '调整详情宽度' });
          const resize = async width => {
            await page.setViewportSize({width, height: 900});
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          };
          const defaultWidth = (await drawer.boundingBox()).width;
          await grip.press('ArrowLeft');
          assert.equal((await drawer.boundingBox()).width, defaultWidth + 24);
          await resize(1000);
          await grip.dblclick();
          await grip.press('ArrowRight');
          assert.equal((await drawer.boundingBox()).width, 434);
          await resize(942);
          assert.equal((await drawer.boundingBox()).width, 434);
          await resize(820);
          assert.equal((await drawer.boundingBox()).width, 426);
          await resize(350);
          const workspace = await page.locator('.spatial-workspace').boundingBox();
          assert.equal((await drawer.boundingBox()).width, workspace.width);
          assert.equal(await grip.count(), 0);
          await frame.locator('.studio-panel-tab.is-source').click();
          assert.equal(await frame.getAttribute('data-mode'), 'source');
          await frame.locator('.studio-panel-tab:not(.is-source)').click();
          assert.equal(await frame.getAttribute('data-mode'), 'detail');
          await resize(1440);
          assert.equal((await drawer.boundingBox()).width, 434);
          await grip.dblclick();
          assert.equal((await drawer.boundingBox()).width, defaultWidth);
          await grip.press('ArrowRight');
          await grip.press('Enter');
          assert.equal((await drawer.boundingBox()).width, defaultWidth);
          const cache = drawer.locator('button[data-part="cacheRead"]');
          await cache.focus();
          assert.match(await drawer.locator('.token-wheel').innerText(), /68.18%/);
          await cache.click();
          await page.mouse.move(0, 0);
          assert.equal(await cache.getAttribute('aria-pressed'), 'true');
          await cache.click();
          await button('放大面板').focus();
          assert.equal(await drawer.locator('.response-track').count(), 1);
        }
        if (name === 'plan') {
          await drawer.getByRole('tab', { name: /运行记录/ }).click();
          assert.equal(await drawer.locator('.duration-column').count(), 12);
          await drawer.locator('.duration-column').first().hover();
          await drawer.screenshot({ path: path.join(output, 'plan-history.png') });
          await drawer.getByRole('tab', { name: '概览' }).click();
        }
        const savedWidth = await frame.evaluate(el => el.style.getPropertyValue('--panel-width'));
        for (const width of process.env.PAGE_ONLY ? [] : [420, 340, 480, 560]) {
          await frame.evaluate((el, width) => {
            document.documentElement.dataset.theme = width === 480 ? 'dark' : 'light';
            el.style.setProperty('--panel-width', width + 'px');
          }, width);
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          assert.ok(Math.abs((await drawer.boundingBox()).width - width) < 2, name + ' drawer width ' + width);
          await checkDetailColumn(name);
          if (width < 560) await drawer.screenshot({ path: path.join(output, name + '-' + width + '.png'), animations: 'disabled' });
          if (name === 'report') {
            await drawer.locator('.plan-artifact-chip').first().click({ trial: true, timeout: 2000 });
            assert.ok(await drawer.locator('.plan-run-report-body').evaluate(body => {
              const rect = body.getBoundingClientRect();
              return body.contains(document.elementFromPoint(rect.x + 4, rect.y + 30));
            }), 'report content should sit above the source list');
          }
          const problems = await drawer.evaluate(panel => {
            const bounds = panel.getBoundingClientRect();
            return [...panel.querySelectorAll('*')].filter(el => {
              const r = el.getBoundingClientRect();
              const style = getComputedStyle(el);
              return r.width > 0 && (el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 2 &&
                ['auto', 'scroll', 'visible'].includes(style.overflowX) ||
                el.matches('button') && (r.left < bounds.left - 1 || r.right > bounds.right + 1));
            }).map(el => el.className + ':' + el.clientWidth + '/' + el.scrollWidth);
          });
          assert.deepEqual(problems, [], name + ' overflow at ' + width);
          await checkPaths(name, width);
          if (name === 'mcp') {
            const toggle = drawer.locator('.mcp-detail-section > .pi-accordion-trigger').first();
            await toggle.click();
            await drawer.locator('.mcp-detail-facts .studio-path').waitFor();
            await checkPaths(name, width);
            await toggle.click();
          }
          if (name === 'plan') {
            await drawer.getByRole('tab', { name: '指令与目录' }).click();
            await drawer.locator('.studio-path').first().waitFor();
            await checkPaths(name, width);
            await drawer.getByRole('tab', { name: '概览' }).click();
          }
          if (name === 'report') {
            const toggle = drawer.locator('.plan-run-snapshot > .pi-accordion-trigger');
            assert.ok(await drawer.locator('.plan-run-snapshot').evaluate(el => el.open));
            await drawer.locator('.plan-run-snapshot .studio-path').first().waitFor();
            await checkPaths(name, width);
            await toggle.click();
            await toggle.click();
            await drawer.locator('.plan-run-drawer-body').evaluate(el => { el.scrollTop = 0; });
          }
        }
        await frame.evaluate((el, width) => el.style.setProperty('--panel-width', width), savedWidth);
        if (name !== 'tool') {
          // Use actual ResizeObserver updates for the wide split. A modal owner has its own bounds.
          await page.setViewportSize({ width: 2400, height: 900 });
          await page.waitForFunction(() => document.querySelector('.pi-side-drawer').clientWidth > 1050);
          await checkDetailColumn(name);
          await page.setViewportSize({ width: 1440, height: 900 });
          await page.waitForFunction(() => document.querySelector('.pi-side-drawer').clientWidth < 700);
        }
        if (process.env.DRAWER_ONLY) continue;
        await button('放大面板').click();
        await button('退出全屏视图').waitFor();
      }
      if (process.env.DRAWER_ONLY) continue;
      await drawer.locator('.studio-panel-heading').first().waitFor();
      assert.doesNotMatch(await drawer.innerText(), /\[object Object\]/);
      for (const width of [1440, 1920, 980, 760]) {
        await page.setViewportSize({ width, height: width === 760 ? 630 : width === 1920 ? 1080 : 900 });
        const zoom = width === 760 ? .8 : 1;
        await page.evaluate(zoom => {
          document.documentElement.dataset.theme = zoom === 1 ? 'light' : 'dark';
          document.documentElement.style.setProperty('--window-zoom', String(zoom));
        }, zoom);
        const pageBounds = await drawer.boundingBox();
        await checkPanelEdges(drawer, true);
        assert.equal(await page.locator('dialog:modal').count(), name === 'tool' ? 1 : 0);
        if (width !== 980) await shot(name + (width === 760 ? '-compact' : width === 1920 ? '-wide' : ''));
        if (name === 'changes' || name === 'mixed') {
          const files = drawer.locator('.t2-insp-files');
          const rows = files.locator('.t2-changed-file');
          assert.equal(await rows.count(), 242);
          assert.ok(await rows.evaluateAll(nodes => nodes.every(row => {
            const stats = row.querySelector('.t2-diff-file-stats');
            const name = row.querySelector('.t2-file-name');
            return row.offsetHeight === nodes[0].offsetHeight && row.scrollWidth <= row.clientWidth &&
              name.offsetHeight < row.clientHeight && stats.getBoundingClientRect().right <= row.getBoundingClientRect().right;
          })), 'file rows must keep one height with visible stats');
          if (name === 'changes') {
            assert.equal(await drawer.locator('.t2-insp-board').isVisible(), false);
            assert.ok((await files.boundingBox()).width > pageBounds.width * .52);
            const input = drawer.getByRole('searchbox');
            await input.fill('Browser/service');
            assert.equal(await rows.count(), 1);
            await rows.first().click();
            assert.equal(await page.evaluate(() => window.selectedPath), 'electron/main/domains/browser/service/downloads.cjs');
            await input.fill('non-existing');
            assert.equal(await rows.count(), 0);
            await button('清空筛选').click();
            assert.equal(await rows.count(), 242);
          }
        }
        if (name === 'inspector' || name === 'mixed') {
          const main = await drawer.locator('.t2-bb-list').boundingBox();
          const files = await drawer.locator('.t2-insp-files').boundingBox();
          if (pageBounds.width >= 900) {
            assert.ok(Math.abs(main.width - files.width) < 1 && Math.max(main.width, files.width) <= 860,
              'two equal reading columns at ' + pageBounds.width);
          }
          else assert.ok([main, files].every(box => box.x >= pageBounds.x && box.x + box.width <= pageBounds.x + pageBounds.width));
          assert.ok(pageBounds.width >= 900 ? main.x + main.width < files.x : main.y + main.height < files.y);
        }
        if (name === 'request' || name === 'requests') {
          const [timing, costs] = await drawer.locator('.req-detail-section').evaluateAll(
            cards => cards.map(node => node.getBoundingClientRect().top));
          const detailWidth = await drawer.locator('.req-detail-body').evaluate(el => el.clientWidth);
          assert.equal(timing === costs, detailWidth >= 820);
        }
        await checkPage(name, width, zoom, false);
        if (name === 'request' && width === 980) {
          await page.setViewportSize({ width, height: 360 });
          const tabs = drawer.locator('.req-detail-tools');
          const fixed = await tabs.boundingBox();
          const scroll = drawer.locator('.req-detail-scroll');
          await scroll.evaluate(el => el.scrollTo({ top: 96, behavior: 'instant' }));
          assert.ok(await scroll.evaluate(el => el.scrollTop > 44));
          assert.deepEqual(await tabs.boundingBox(), fixed);
          assert.ok((await drawer.locator('.req-metrics-grid').boundingBox()).y < fixed.y);
          await shot('request-scroll');
          await scroll.evaluate(el => el.scrollTo({ top: 0, behavior: 'instant' }));
        }
        if (width === 1920 || width === 760) {
          await page.evaluate(() => { document.documentElement.dataset.windowFullscreen = 'true'; });
          await checkPage(name, width, zoom, true);
          if (width === 1920 && name === 'changes') await shot(name + '-fullscreen');
          if (width !== 760) await page.evaluate(() => { document.documentElement.dataset.windowFullscreen = 'false'; });
        }
      }
      assert.ok(await drawer.locator('.studio-panel-heading').first()
        .evaluate(el => parseFloat(getComputedStyle(el).paddingLeft) < 50), name + ' fullscreen inset');
      {
        if (name === 'inspector') {
          await drawer.locator('.t2-bb-data-toggle').first().click();
          await drawer.locator('[title="人工修改黑板 JSON"]').nth(1).click();
          await drawer.locator('.t2-bb-json-input').fill('{"draft": true}');
        }
        await page.setViewportSize({ width: 1440, height: 900 });
        await button('退出全屏视图').click();
        await button('放大面板').waitFor();
        assert.ok((await drawer.boundingBox()).width < 700);
        if (name === 'changes') {
          const rows = drawer.locator('.t2-changed-file');
          assert.equal(await rows.count(), 242);
          assert.ok(await rows.evaluateAll(nodes => nodes.every(row =>
            row.clientWidth >= row.scrollWidth && row.clientHeight === nodes[0].clientHeight)));
          await shot(name + '-restored');
        }
        if (name === 'inspector') {
          await drawer.locator('.t2-bb-data[open]').waitFor();
          assert.equal(await drawer.locator('.t2-bb-json-input').inputValue(), '{"draft": true}');
        }
      }
      console.log(name, 'passed');
    } catch (error) {
      errors.push(name + ': ' + error.message);
      console.error(name, error.message.slice(0, 220));
      await shot(name + '-failure');
    }
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server.close();
}

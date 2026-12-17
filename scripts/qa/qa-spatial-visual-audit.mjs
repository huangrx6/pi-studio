import { seedSpatialPages } from './fixtures/spatial-pages.mjs';
/**
 * Spatial Studio v3 — Full Page-by-Page Visual Audit Script
 * Captures real Electron renderer screenshots of every primary screen into .qa/spatial-visual-audit/
 */
import { recordSpatialMotion } from './spatial-motion.mjs';
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

const root = fileURLToPath(new URL('../..', import.meta.url));
const output = path.join(root, '.qa', process.env.PI_SPATIAL_QA_OUTPUT || 'spatial-visual-audit');
const profile = await mkdtemp(path.join(os.tmpdir(), 'pi-studio-spatial-qa-'));
const ws1 = path.join(profile, 'pi-studio-demo');
const ws2 = path.join(profile, 'agent-workbench');
await mkdir(output, { recursive: true });
await mkdir(ws1, { recursive: true });
await mkdir(ws2, { recursive: true });
await copyFile(path.join(root, 'assets/icon.png'), path.join(ws1, 'preview.png'));
await writeFile(path.join(ws1, 'README.md'), '# Pi Studio Demo\n');
await writeFile(path.join(ws2, 'README.md'), '# Agent Workbench\n');

const codexHome = path.join(profile, 'demo-codex');
await mkdir(codexHome);
await writeFile(path.join(codexHome, 'config.toml'), 'model = "demo-default"\n');
await writeFile(path.join(codexHome, 'models_cache.json'), JSON.stringify({
  models: [{slug: 'demo-fast', supported_reasoning_levels: ['low', 'medium', 'high'].map(effort => ({ effort }))}, {slug: 'demo-extended'}, {slug: 'demo-hidden', visibility: 'hide'}],
}));
const env = {
  ...process.env,
  CODEX_HOME: codexHome,
  PI_STUDIO_USER_DATA: profile,
  PI_STUDIO_DB: path.join(profile, 'studio.sqlite'),
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.PI_STUDIO_DEV;

let app;
try {
  app = await _electron.launch({
    args: [root],
    env,
  });

  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.waitForSelector('.spatial-shell', { timeout: 20_000 });

  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().includes('index.html'));
    if (win) {
      win.setContentSize(1440, 900);
      win.center();
    }
  });
  await page.waitForTimeout(500);

  let pages = 0;
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const shot = async (name) => {
    await page.waitForTimeout(420);
    await page.screenshot({ path: path.join(output, name + '.png'), scale: 'css' });
    console.log(name);
  };
  const theme = (theme, canvasStyle = 'sketch') => page.evaluate(({ theme, canvasStyle }) => {
    Object.assign(document.documentElement.dataset, { theme, canvasStyle });
  }, { theme, canvasStyle });
  const button = (parent, name) => page.locator(parent).getByRole('button', { name, exact: true });
  const tab = name => page.getByRole('tab', { name, exact: true }).click();
  const escape = () => page.keyboard.press('Escape');
  const toggleRail = async name => {
    const rail = page.locator('.studio-sidebar[data-rail=' + name + ']');
    const trace = await rail.evaluate(async el => {
      const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.reducedMotion === 'true';
      const label = el.querySelector('.spatial-subnav button span, .settings-nav-row span, .spatial-scratch-new span, .t2-thread-tabs span');
      const toggle = el.querySelector('.studio-sidebar-toggle');
      const groups = [...el.querySelectorAll('.spatial-subnav section, .settings-nav-group')];
      const frames = [];
      const start = performance.now();
      const sample = () => {
        const search = el.querySelector('.settings-navigation-search > svg')?.getBoundingClientRect();
        const icon = el.querySelector('.settings-nav-row svg')?.getBoundingClientRect();
        const divider = groups.some(group => {
          const rule = getComputedStyle(group, '::before');
          return rule.content !== 'none' && rule.height === '1px' && rule.display !== 'none';
        });
        frames.push({ time: Math.round(performance.now() - start), width: el.getBoundingClientRect().width,
          divider, searchX: search && search.x + search.width / 2, iconX: icon && icon.x + icon.width / 2,
          opacity: Number(getComputedStyle(label).opacity) });
      };
      sample();
      toggle.click();
      do {
        await new Promise(requestAnimationFrame);
        sample();
      } while (!reduced && performance.now() - start < 1200 &&
        (performance.now() - start < 460 || el.getAnimations().some(a => a.transitionProperty === 'width')));
      return { reduced, closed: el.dataset.closed === 'true', frames };
    });
    await writeFile(path.join(output, name + (trace.closed ? '-collapse' : '-expand') + '.json'), JSON.stringify(trace));
    assert.ok(trace.frames.every(f => !f.divider), name + ' should group icons without flashing horizontal rules');
    if (name === 'settings') {
      assert.ok(trace.frames.every(f => Math.abs(f.searchX - f.iconX) <= 1), 'settings search stays aligned with the navigation icons while toggling');
    }
    if (!trace.reduced) {
      const widths = new Set(trace.frames.map(f => f.width));
      assert.ok(widths.size >= 4, name + ' should have intermediate widths');
      assert.ok(trace.frames.some(f => f.opacity > 0 && f.opacity < 1), name + ' text should fade');
    }
    const end = trace.frames.at(-1);
    assert.equal(Math.round(end.width) === 48, trace.closed);
    if (trace.closed) {
      const { contentX, button, iconX } = await rail.evaluate(el => {
        const first = el.querySelector('.spatial-subnav button, .settings-nav-row, .spatial-scratch-new, .t2-thread-tabs button');
        const icon = first.querySelector('svg').getBoundingClientRect();
        const content = el.parentElement.querySelector(':scope > :is(.spatial-body, .temporary-main-canvas, .settings-overlay, .spatial-cap-content)');
        return { contentX: content.getBoundingClientRect().x, button: first.getBoundingClientRect().width, iconX: icon.x + icon.width / 2 };
      });
      assert.equal(contentX, 64, name + ' rail and gutters');
      assert.equal(button, 36, name + ' keeps the button hit area');
      assert.ok(Math.abs(iconX - contentX / 2) <= 1, name + ' centers icons in the rail');
    }
  };
  const desktop = () => menu('项目空间');
  const menu = async name => {
    await page.locator('.spatial-brand-btn').click();
    await button('.spatial-drawer-links', name).click();
  };
  const checkWorkspace = async (name, selector) => {
    await page.locator('.spatial-header .spatial-location').filter({hasText:name}).waitFor();
    const pane = page.locator('.spatial-workspace ' + selector);
    await pane.waitFor();
    const workspace = await page.locator('.spatial-workspace').boundingBox();
    const header = await page.locator('.spatial-header').boundingBox();
    const footer = await page.locator('.studio-statusbar').boundingBox();
    assert.deepEqual(await pane.boundingBox(), workspace, name + ' stays inside the workspace');
    assert.equal(header.height, 48);
    assert.equal(header.y + header.height, workspace.y);
    assert.equal(workspace.y + workspace.height, footer.y);
    assert.equal(await page.locator('.spatial-header, .studio-statusbar').evaluateAll(elements =>
      elements.every(el => !el.closest('[inert]') && !el.matches(':modal'))), true);
    await page.locator('dialog:modal').waitFor({state:'hidden'});
  };
  const mode = async label => {
    await page.getByRole('button', { name: '执行方式', exact: true }).click();
    await page.getByRole('option').filter({ hasText: label }).click();
  };
  const folder = () => page.locator('.spatial-folder-open').filter({ hasText: 'pi-studio-demo' }).click();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await shot('00-empty');
  const now = await seedSpatialPages(page, env.PI_STUDIO_DB, ws1, ws2);
  const finishMotion = process.env.PI_SPATIAL_MOTION === '1' ? await recordSpatialMotion(page, output) : null;
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.spatial-folder-card');
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await theme('light');
  await shot('01-desktop');
  const anchors = () => page.evaluate(() => ['.spatial-brand-btn'].map(selector => {
    const { x,y,width,height } = document.querySelector(selector).getBoundingClientRect();
    return [x,y,width,height];
  }));
  const initialAnchors = await anchors();
  if (process.platform === 'darwin') {
    const position = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()
      .find(win => win.webContents.getURL().includes('index.html'))?.getWindowButtonPosition());
    assert.ok(position, 'Windowed macOS controls should have a custom position');
    const [, y, , height] = initialAnchors[0];
    assert.ok(Math.abs(y + height / 2 - (position.y + 7)) <= 1, 'macOS controls should align with the toolbar');
  }
  await page.locator('.spatial-folder-open').filter({hasText:'智能体工作台'}).click();
  await shot('02-empty-project');
  await desktop();
  await folder();
  await page.getByRole('button', { name: '选择执行者' }).click();
  await page.locator('.thread-picker nav button').filter({ hasText: 'Weave' }).last().click();
  await page.locator('.thread-picker').getByRole('textbox', { name: '搜索模型' }).fill('demo/test');
  await shot('03-actors');
  await page.locator('.thread-picker nav button').filter({hasText:'全栈研发工程师'}).click();
  await page.locator('.thread-picker').getByRole('menuitemradio', { name: 'demo-default' }).waitFor();
  assert.equal(await page.locator('.thread-picker').getByRole('menuitemradio', { name: 'demo-hidden' }).count(), 0);
  await page.locator('.thread-picker').getByRole('menuitemradio', { name: 'demo-fast' }).click();
  await page.locator('.thread-picker [role=slider]').waitFor();
  await shot('03b-cli-models');
  await escape();
  assert.match(await page.getByRole('button', {name:'选择执行者'}).innerText(), /默认引擎/);
  await page.locator('.spatial-brand-btn').click();
  assert.equal(await page.locator('.spatial-drawer-links button').count(), 4);
  await shot('04-drawer');
  await escape();
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByRole('combobox', { name: '搜索项目或画板' }).fill('键盘');
  await shot('05-search');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.board-canvas');
  await desktop();
  await folder();
  await shot('06-gallery');
  await page.locator('.spatial-board-card').filter({hasText:'了解应用架构'}).click();
  const turns = page.locator('.board-node[data-kind=turn]');
  await turns.nth(1).waitFor();
  assert.equal(await turns.count(), 2);
  const headings = turns.last().locator('.turn-preview [data-block=heading]');
  await headings.last().waitFor();
  assert.deepEqual(await headings.allTextContents(), ['结论', '桌面工作区', '消息桥接', '任务编排', '模型与工具', '变更审阅', '本地存储']);
  assert.equal(await page.locator('.board-edges .turn-link').count(), 1);
  await page.getByLabel('适应画布').click();
  await shot('06e-map');
  assert.equal(await page.locator('.t2-thread-title span').last().innerText(), '已回复');
  const viewport = page.locator('.board-viewport');
  const world = page.locator('.board-world');
  const transform = () => world.evaluate(el => el.style.transform);
  const beforePan = await transform();
  const area = await viewport.boundingBox();
  await page.mouse.move(area.x + 30, area.y + 50);
  await page.mouse.down();
  await page.mouse.move(area.x + 135, area.y + 110, {steps: 5});
  await page.mouse.up();
  assert.notEqual(await transform(), beforePan);
  await page.getByLabel('适应画布').click();
  assert.equal(await transform(), beforePan);
  const bounds = await page.locator('.board-node').evaluateAll(nodes => nodes.map(el => el.getBoundingClientRect().bottom));
  assert.ok(Math.max(...bounds) < (await page.locator('.board-composer').boundingBox()).y);
  for (const direction of ['横向', '纵向']) {
    await page.getByRole('button', { name: '画板布局' }).click();
    await page.getByRole('option', { name: direction }).click();
  }
  const zoomValue = () => page.locator('.board-scale').innerText();
  const initial = await zoomValue();
  await viewport.hover({ position: { x: 32, y: 100 } });
  await page.mouse.wheel(0, -140);
  await page.waitForTimeout(160);
  assert.notEqual(await zoomValue(), initial);
  await page.getByLabel('适应画布').click();
  await page.getByLabel('放大画板').click();
  assert.notEqual(await zoomValue(), initial);
  await page.getByLabel('适应画布').click();
  assert.equal(await zoomValue(), initial);
  const greeting = turns.first();
  await greeting.locator('.turn-title').dblclick();
  await greeting.getByText(/有什么要处理的/).waitFor();
  assert.equal((await greeting.innerText()).split('我在这个线程里').length, 2);
  await shot('06e-greeting');
  assert.equal(await greeting.locator('.turn-preview [data-block=heading]').count(), 0);
  await page.getByLabel('定位当前轮').click();
  await page.getByLabel('重播图解').click();
  await page.waitForTimeout(1200);
  await page.getByLabel('暂停图解').click();
  await shot('06f-play');
  await page.getByRole('button', {name:'结束播放'}).click();
  await page.getByLabel('定位当前轮').click();
  await page.locator('.board-files button').filter({hasText:'README.md'}).click();
  await page.getByLabel('返回文件树').waitFor();
  await escape();
  await escape();
  await turns.last().getByRole('button',{name:'查看原文'}).click();
  await page.locator('.t2-chat-feed').waitFor();
  await desktop();
  await folder();
  await page.locator('.spatial-board-card').filter({hasText:'比较两种存储方案'}).click();
  await page.locator('[data-kind=variant]').first().waitFor();
  assert.equal(await page.locator('[data-kind=variant]').count(), 2);
  assert.equal(await page.getByLabel('胜出交付方式').count(), 0);
  const raceInput = page.getByLabel('补充指令');
  await raceInput.fill('比较首次访问时间');
  assert.ok(await page.locator('.board-composer button[type=submit]').isDisabled());
  await page.getByRole('button', {name:'选择追问方案'}).click();
  await page.getByRole('option', {name:'按需更新'}).click();
  assert.ok(await page.locator('.board-composer button[type=submit]').isEnabled());
  await shot('06g-variants');
  await desktop();
  await folder();
  await page.locator('.spatial-board-card').filter({hasText:'选择数据更新策略'}).click();
  await page.locator('.board-option button').filter({hasText:'后台分批更新'}).click();
  const decision = page.getByLabel('你的决定');
  assert.equal(await decision.inputValue(), '后台分批更新');
  assert.equal(await page.locator('.board-decision').count(), 2);
  await decision.fill('后台分批更新，每次处理 100 条。');
  await shot('06c-decision');
  await tab('对话');
  await page.locator('.t2-quick-chips button').filter({hasText:'启动时一次重建'}).click();
  assert.equal(await page.locator('.t2-inbox-reply-row input').inputValue(), '启动时一次重建');
  await desktop();
  await folder();
  // Keep quota readings local to this disposable Electron process.
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('pi:provider-quota');
    ipcMain.handle('pi:provider-quota', () => ({ status: 'ready', updatedAt: Date.now(), metrics: [
      { label: '5h', value: '32%', percent: 32, summary: true },
      { label: 'weekly', value: '14%', percent: 14, summary: true },
      { label: '本月', value: '8%', percent: 8, summary: false },
      { label: '5 小时重置时间', value: '2026/12/14 06:57', summary: false },
      { label: '本周重置时间', value: '2026/12/14 08:00', summary: false },
      { label: '本月重置时间', value: '2027/01/10 10:57', summary: false },
    ] }));
  });
  await page.evaluate(async () => {
    const api = window.piApi;
    await api.addProvider({ providerId: 'fixture', name: 'Model Lab', api: 'openai-completions', baseUrl: 'https://fixture.invalid/v1',
      quota: { enabled: true, endpoint: 'https://fixture.invalid/quota', auth: 'none',
        fields: [{ label: '5h', path: 'used', format: 'percent', summary: true, unit: '', translations: '' }] } });
    await api.importProviderModels({ providerId: 'fixture', models: [
      { id: 'quick', name: 'Quick', reasoning: true, thinkingSource: 'provider', thinkingLevels: ['low','medium','high'] },
      { id: 'pro', name: 'Pro', reasoning: true, thinkingSource: 'provider', thinkingLevels: ['off','low','medium','high','xhigh'] },
      { id: 'ultra', name: 'Ultra', reasoning: true, thinkingSource: 'provider', thinkingLevels: ['off','minimal','low','medium','high','xhigh','max'] },
    ] });
    await api.setDefaultModel('fixture/quick');
  });
  await page.evaluate(() => window.piApi.teamThreadUpdate('b', { model: 'fixture/quick', reasoning: 'high' }));
  await page.locator('.spatial-board-card').filter({hasText:'检查工作区磁盘'}).click();
  const cacheHeading = page.locator('.turn-preview').getByRole('button', {name:'构建缓存', exact:true});
  await cacheHeading.waitFor();
  assert.equal(await page.locator('.decision-gate-card, .t2-split-btn, [aria-label="AI 审查"]').count(), 0);
  await cacheHeading.click();
  await page.locator('.turn-fork').click();
  await page.getByRole('button', {name:'仅引用原文'}).click();
  assert.match(await page.locator('.turn-origin').innerText(), /构建缓存/);
  await shot('06a-answered');
  const modelDialog = page.getByRole('dialog', {name:'切换模型'});
  const modelPanel = modelDialog.locator('.thread-picker-body');
  const searchModels = modelDialog.getByRole('textbox', {name:'搜索模型'});
  const activeEffort = modelDialog.locator('.thinking-level-tab[aria-pressed=true]');
  const quickModel = modelDialog.getByRole('menuitemradio', { name:'Quick', exact:true });
  const pro = modelDialog.getByRole('menuitemradio', {name:'Pro', exact:true});
  const modelColumns = () => modelPanel.evaluate(el => [...el.children].map(child => child.getBoundingClientRect().width));
  await page.locator('.board-composer .thread-model-trigger').filter({hasText:'High'}).click();
  await quickModel.waitFor();
  assert.ok(await searchModels.evaluate(el => document.activeElement === el), 'model picker focuses search');
  assert.equal(await searchModels.inputValue(), '');
  await modelDialog.getByRole('button', {name:'管理常用模型'}).waitFor();
  await modelDialog.locator('.model-picker-quota .quota-stat-item').first().waitFor();
  const projectColumns = await modelColumns();
  assert.equal(projectColumns.length, 3);
  await quickModel.click();
  assert.equal(await activeEffort.innerText(), 'High', 'selecting the current model keeps the thread effort');
  await shot('06a-board-models');
  await modelDialog.getByRole('button', {name:'Model Lab', exact:true}).click();
  await searchModels.fill('Pro');
  await pro.click();
  await modelDialog.locator('.thinking-level-tab').nth(4).click();
  await escape();
  assert.equal(await page.evaluate(async () => (await window.piApi.teamThreadGet('b')).thread.reasoning), 'high');
  await tab('对话');
  await page.locator('.narrative-group-trigger').click();
  await page.locator('.narrative-step.is-thinking button').click();
  await page.locator('.narrative-thought-md').waitFor();
  await page.locator('.t2-chat-shell .thread-model-trigger').click();
  await quickModel.waitFor();
  assert.equal(await activeEffort.innerText(), 'High');
  assert.deepEqual(await modelColumns(), projectColumns);
  await searchModels.fill('demo/test');
  await modelDialog.getByRole('button', {name:/使用模型 ID/}).click();
  await button('.thread-picker', '确定').click();
  await page.locator('.t2-chat-shell .thread-model-trigger').filter({hasText:'demo/test'}).waitFor();
  await desktop();
  await folder();
  const draft = page.getByRole('textbox', { name:'新画板任务' });
  await draft.fill('待补充的任务');
  await desktop();
  await folder();
  assert.equal(await draft.inputValue(), '待补充的任务');
  await draft.fill('');
  await page.keyboard.press('ControlOrMeta+j');
  await page.locator('.spatial-files').waitFor();
  await page.getByRole('button', { name:'关闭文件栏' }).click();
  await page.getByRole('button', { name: '执行方式', exact:true }).click();
  await shot('06b-modes');
  await page.getByRole('option').filter({ hasText: '对比两种方案' }).click();
  await shot('07-race');
  await mode('先做计划');
  await page.getByRole('button', { name: '筛选画板状态' }).click();
  await page.getByRole('option', { name: /已完成/ }).click();
  await shot('08-filter');
  await page.getByRole('button', { name: '筛选画板状态' }).click();
  await page.getByRole('option', { name: '全部状态' }).click();
  await page.locator('.spatial-board-card').filter({ hasText:'优化空间' }).click();
  await page.waitForSelector('.decision-step-row');
  await shot('09-board');
  for (const mode of ['projects','boards']) {
    const trigger = page.locator('.spatial-' + mode + '-switch');
    await trigger.click();
    const popup = page.locator('.spatial-drawer[data-switch="' + mode + '"]');
    await shot('09-menu-' + mode);
    const rect = await popup.boundingBox(), anchor = await trigger.boundingBox();
    assert.ok(Math.abs(rect.x - anchor.x) <= 2 && rect.y >= anchor.y + anchor.height, mode + ' anchored to breadcrumb');
    await popup.locator('.spatial-drawer-up').waitFor();
    await popup.getByRole('combobox').fill(mode === 'boards' ? '优化空间' : '智能体');
    assert.equal(await popup.getByRole('option').count(), 1);
    await escape();
  }
  await toggleRail('thread');
  await page.getByRole('separator', { name: '画板侧边栏宽度' }).press('ArrowRight');
  const dragPanel = async (panel, selector, delta) => {
    const target = page.locator(panel);
    const grip = target.locator(selector);
    await grip.hover();
    const { x, y, width, height } = await grip.boundingBox();
    const beforeWidth = (await target.boundingBox()).width;
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + width / 2 + delta, y + height / 2, { steps: 5 });
    // Wait for Chromium to dispatch the last captured pointermove before releasing the grip.
    await page.waitForFunction(({panel, expected}) =>
      document.querySelector(panel).getBoundingClientRect().width >= expected,
      {panel, expected: beforeWidth + Math.abs(delta) - 1});
    await page.mouse.up();
    assert.ok((await target.boundingBox()).width >= beforeWidth + Math.abs(delta) - 1, panel + ' should resize');
  };
  await dragPanel('.studio-sidebar[data-rail=thread]', '.studio-sidebar-grip', 38);
  await shot('09b-expanded');
  await toggleRail('thread');
  assert.deepEqual(await anchors(), initialAnchors);
  assert.equal(await page.locator('.spatial-header .spatial-file-trigger').count(), 0);
  assert.equal(await page.locator('.spatial-header-left').evaluate(el =>
    new Set([...el.querySelectorAll('.spatial-brand-btn,.spatial-crumb')].map(node => getComputedStyle(node).fontSize)).size), 1);
  assert.ok(await page.locator('.decision-gate-card').evaluate(el => el.getBoundingClientRect().bottom < innerHeight));
  await page.locator('.decision-step-row').first().locator('button').nth(1).click();
  await page.locator('.decision-sticky-input').fill('保留原来的快捷键');
  await page.keyboard.press('Enter');
  await page.locator('.decision-step-row').last().locator('button').first().click();
  await shot('10-annotations');
  await page.locator('.t2-thread-tabs button').nth(1).click();
  await shot('11-chat');
  assert.deepEqual(await anchors(), initialAnchors);
  assert.equal(await page.locator('.t2-chat-shell').evaluate(el => getComputedStyle(el).backgroundImage), 'none');
  await page.locator('.t2-thread-tabs button').nth(1).press('ArrowRight');
  await page.locator('.t2-thread-tabs [aria-selected=true]').filter({hasText:'代码变更'}).waitFor();
  await shot('12-diff');
  await tab('终端');
  await page.waitForSelector('.t2-terminal-wrap .xterm-screen');
  await page.waitForTimeout(1200);
  await page.keyboard.type('Weave | Terminal 0123456789');
  await shot('13-terminal');
  await page.keyboard.press('Control+u');
  const terminalCells = () => page.locator('.t2-terminal-wrap .xterm-helper-textarea').evaluate(el =>
    parseFloat(el.style.height));
  const before = await terminalCells();
  await menu('系统设置');
  await page.locator('.spatial-settings-nav [data-settings-page="terminal"]').click();
  await page.waitForSelector('.terminal-settings-grid');
  await toggleRail('settings');
  await toggleRail('settings');
  await shot('13a-terminal-settings');
  await checkWorkspace('设置', '.spatial-settings-page');
  await button('.terminal-settings-grid', '增加终端字号').click();
  await button('.terminal-settings-grid', '增加终端字号').click();
  await page.locator('.terminal-settings-grid [aria-label*="终端字号：14"]').waitFor();
  await escape();
  await theme('dark');
  await page.locator('.t2-terminal-wrap .xterm-screen').click();
  await page.keyboard.type('Weave  |  Terminal 14px');
  await page.waitForTimeout(450);
  await shot('13b-terminal-dark');
  await page.keyboard.press('Control+u');
  const after = await terminalCells();
  assert.ok(after > before, 'terminal row height should follow settings (' + before + ' → ' + after + ')');
  await theme('light');
  await tab('画板');
  const stageWidth = async () => (await page.locator('.t2-thread-stage').boundingBox()).width;
  const widthBeforeInspector = await stageWidth();
  await page.locator('.t2-thread-header-right button[title*="检查器"]').click();
  assert.equal(await page.locator('.decision-sticky-note').count(), 1);
  await shot('14-inspector');
  const inspector = page.locator('.pi-side-drawer[aria-label="线程检查器"]');
  assert.ok(await stageWidth() < widthBeforeInspector, 'the dock reserves space for the inspector');
  await inspector.getByRole('button', { name: '悬浮显示' }).click();
  await dragPanel('.studio-panel-frame[data-floating]', '.spatial-split', -40);
  assert.equal(await stageWidth(), widthBeforeInspector, 'floating panels leave the board size unchanged');
  await inspector.getByRole('button', { name: '固定到右侧' }).click();
  await page.getByRole('separator', {name:'调整详情宽度'}).press('Escape');
  await inspector.waitFor({state:'hidden'});
  await page.getByRole('button', { name: '项目文件', exact:true }).click();
  await page.getByRole('treeitem').filter({ hasText:'README.md' }).waitFor();
  await shot('14b-files');
  const filePane = page.locator('.spatial-files');
  const seam = await filePane.evaluate(el => {
    const main = el.parentElement.querySelector('.spatial-body');
    const canvas = main.getBoundingClientRect(), files = el.getBoundingClientRect();
    return {
      gap: files.left - canvas.right, top: files.top - canvas.top, bottom: files.bottom - canvas.bottom,
      canvasCorner: getComputedStyle(main).borderTopRightRadius, paneCorner: getComputedStyle(el).borderTopLeftRadius,
    };
  });
  assert.deepEqual(seam, { gap: 0, top: 0, bottom: 0, canvasCorner: '0px', paneCorner: '0px' },
    'Docked files and canvas should share one continuous outline');
  await page.getByRole('treeitem').filter({ hasText:'README.md' }).click();
  await page.waitForTimeout(650);
  await shot('14c-preview');
  const filesWidth = (await filePane.boundingBox()).width;
  await page.getByLabel('放大项目文件').click();
  await shot('14d-max-files');
  assert.equal(await page.locator('.spatial-files header').count(), 1);
  assert.equal(await page.locator('.spatial-files header .file-preview-identity strong').innerText(), 'README.md');
  assert.equal((await filePane.boundingBox()).width, (await page.locator('.spatial-workspace').boundingBox()).width);
  assert.notEqual(await filePane.evaluate(el => getComputedStyle(el).borderTopLeftRadius), '0px');
  await escape();
  assert.equal((await filePane.boundingBox()).width, filesWidth);
  await page.getByRole('button', { name:'返回文件树' }).click();
  await page.getByRole('treeitem').filter({ hasText:'preview.png' }).click();
  const image = page.locator('.fv-image-canvas');
  await image.waitFor();
  const small = await image.boundingBox();
  await page.getByLabel('放大项目文件').click();
  await shot('14e-image');
  assert.ok((await image.boundingBox()).width > small.width);
  await page.getByLabel('顺时针旋转 90 度').click();
  await page.waitForTimeout(180);
  assert.ok(await image.evaluate(img => {
    const rect = img.getBoundingClientRect(), bounds = img.closest('.fv-image-stage').getBoundingClientRect();
    return rect.left >= bounds.left && rect.right <= bounds.right && rect.top >= bounds.top && rect.bottom <= bounds.bottom;
  }));
  await page.getByRole('button', { name:'关闭文件栏' }).click();
  await page.locator('.spatial-header .is-attention').click();
  await shot('15-attention');
  await escape();
  await menu('临时对话');
  await page.waitForSelector('.temporary-chat');
  await page.locator('.temporary-chat.is-empty [data-scene="scratchpad"]').waitFor();
  await theme('dark');
  await toggleRail('scratch');
  // Exercise full-screen spacing without moving the user's desktop into another Space.
  const setFullscreen = async fullscreen => {
    const trace = await page.locator('.spatial-header-left').evaluate(async (nav, value) => {
      const root = document.documentElement;
      const motion = root.dataset.platform === 'darwin' && root.dataset.reducedMotion !== 'true'
        && matchMedia('(prefers-reduced-motion: no-preference)').matches;
      const brand = nav.querySelector('.spatial-brand-btn');
      const x = () => brand.getBoundingClientRect().left;
      const start = x();
      root.dataset.windowFullscreen = String(value);
      const slide = nav.getAnimations().find(a => a.transitionProperty === 'transform');
      if (slide) await slide.finished;
      return { motion, animated: !!slide, start, end: x() };
    }, fullscreen);
    assert.equal(trace.animated, trace.motion, 'macOS title motion follows reduced motion preferences');
    if (trace.motion) assert.equal(Math.round(trace.end - trace.start), fullscreen ? -72 : 72);
  };
  await setFullscreen(true);
  const mark = await page.locator('.spatial-brand-btn .studio-weave').boundingBox();
  assert.ok(Math.abs(mark.x + mark.width / 2 - 28) <= 1, 'full-screen brand aligns with the collapsed rail');
  await shot('16-scratch-collapsed');
  await setFullscreen(false);
  await theme('light');
  await page.getByLabel('展开历史记录侧边栏').click();
  await shot('16-scratch');
  const draftRow = page.locator('.temp-history-row-shell').filter({hasText:'梳理迭代计划'});
  await draftRow.hover();
  await draftRow.getByRole('button', {name: /更多操作/}).click();
  await page.getByText('重命名', { exact: true }).click();
  const rename = page.getByRole('textbox', { name: '对话名称' });
  await rename.fill('整理设计评审记录');
  assert.equal(await page.locator('dialog:modal').count(), 0);
  await shot('16-inline-rename');
  await rename.press('Enter');
  const renamed = page.locator('.temp-history-row-shell').filter({hasText:'整理设计评审记录'});
  await renamed.hover();
  await renamed.getByRole('button', { name: '归档 整理设计评审记录', exact: true }).click();
  await page.getByRole('button', { name: '撤销归档' }).click();
  await renamed.waitFor();
  await checkWorkspace('草稿纸', '.spatial-scratch');
  const scratchEditor = page.locator('.temporary-chat .composer-editor');
  await scratchEditor.click();
  await page.keyboard.insertText('$');
  await page.locator('#composer-suggestions').waitFor();
  await escape();
  await scratchEditor.press('Backspace');
  assert.equal(await scratchEditor.getAttribute('data-empty'), 'true', 'deleting the last character restores the scratch hint');
  await scratchEditor.press('Shift+Enter');
  assert.equal(await scratchEditor.textContent(), '\n', 'an intentional newline remains part of the draft');
  await scratchEditor.press('Backspace');
  await page.locator('.spatial-location').click();
  await button('.spatial-drawer-links', '新建草稿').click();
  const scratchModel = page.locator('.temporary-chat .model-label');
  await scratchModel.filter({ hasText: 'Quick' }).click();
  await modelPanel.waitFor();
  await searchModels.waitFor();
  assert.deepEqual(await modelColumns(), projectColumns, 'scratch and project use the same model picker layout');
  await modelDialog.getByRole('button', { name: '管理常用模型' }).waitFor();
  assert.equal(await modelPanel.locator('nav button[aria-pressed="true"]').innerText(), 'Weave');
  await modelDialog.locator('.thinking-level-tab').nth(2).waitFor();
  assert.equal(await modelDialog.locator('.thinking-level-tab').count(), 3);
  const sliderStyle = await page.evaluate(() => {
    const root = document.documentElement;
    const previous = root.dataset.thinkingStyle;
    root.dataset.thinkingStyle = 'drops';
    return previous;
  });
  await modelDialog.getByRole('menuitemradio', {name:'Ultra', exact:true}).click();
  await modelDialog.locator('.thinking-level-tab').nth(6).click();
  await modelDialog.locator('.quota-stat-item dd').nth(2).waitFor();
  await shot('16-scratch-models');
  assert.ok(await modelPanel.evaluate(el => {
    const pane = el.querySelector('.model-picker-right');
    const levels = [...pane.querySelectorAll('.thinking-level-tab')];
    const dates = [...pane.querySelectorAll('.quota-stat-item dd')];
    return pane.scrollWidth <= pane.clientWidth + 1 && pane.scrollHeight <= pane.clientHeight + 1
      && levels.length === 7 && new Set(levels.map(level => level.offsetTop)).size === 1
      && levels.every(level => level.clientWidth >= 32 && level.scrollWidth <= level.clientWidth + 1)
      && dates.length === 3 && dates.every(date => date.clientHeight <= Math.ceil(parseFloat(getComputedStyle(date).lineHeight))
        && date.scrollWidth <= date.clientWidth + 1);
  }), 'Seven effort levels and three reset times fit without clipping');
  await page.evaluate(previous => {
    if (previous) document.documentElement.dataset.thinkingStyle = previous;
    else delete document.documentElement.dataset.thinkingStyle;
  }, sliderStyle);
  assert.ok(await modelPanel.evaluate(el => el.scrollWidth <= el.clientWidth + 1
    && el.querySelector('.model-picker-right').getBoundingClientRect().right <= el.getBoundingClientRect().right + 1));
  await escape();
  await checkWorkspace('草稿纸', '.spatial-scratch');
  assert.match(await scratchModel.innerText(), /Quick/);
  await scratchModel.click();
  await modelDialog.getByRole('textbox', {name:'搜索模型'}).fill('Pro');
  await pro.click();
  await modelDialog.locator('.thinking-level-tab').nth(4).click();
  await modelDialog.getByRole('button', {name:'确定'}).click();
  await scratchModel.filter({hasText:'XHigh'}).waitFor();
  assert.match(await scratchModel.innerText(), /Pro/);
  assert.equal(await page.evaluate(async () => (await window.piApi.models()).current), 'fixture/quick');
  await page.locator('.spatial-header .is-attention').click();
  await page.locator('.needs-you-dialog').waitFor();
  await escape();
  await page.locator('.needs-you-dialog').waitFor({state:'hidden'});
  await menu('系统设置');
  await checkWorkspace('设置', '.spatial-settings-page');
  await page.keyboard.press('ControlOrMeta+k');
  const settingsSearch = page.getByRole('searchbox', {name:'搜索设置'});
  assert.ok(await settingsSearch.evaluate(el => el === document.activeElement));
  await settingsSearch.fill('模型');
  await escape();
  assert.equal(await settingsSearch.inputValue(), '');
  await escape();
  await checkWorkspace('草稿纸', '.spatial-scratch');
  await escape();
  await page.locator('.spatial-base .t2-thread-tabs').waitFor();
  await menu('能力中心');
  await checkWorkspace('能力中心', '.spatial-cap-shell');
  await shot('17-bots');
  await page.locator('.spatial-location').click();
  assert.equal(await page.locator('.spatial-drawer-main button').count(), 15);
  await shot('17a-navigation');
  await escape();
  await page.locator('.tm-char-action-btn[title="编辑智能体"]').first().click();
  await page.locator('.team-bot-form').waitFor();
  await shot('17b-edit');
  await page.locator('.tm-bot-advanced-trigger').click();
  await page.locator('.tm-bot-advanced-body').scrollIntoViewIfNeeded();
  await shot('17c-advanced');
  await escape();
  await page.locator('.team-bot-form').waitFor({state:'hidden'});
  await toggleRail('capabilities');
  assert.equal(await page.locator('.spatial-subnav button svg:visible').count(), 15);
  await button('.spatial-subnav','远程文件').hover();
  await page.locator('.studio-rail-tip').filter({hasText:'远程文件'}).waitFor();
  await button('.spatial-subnav','远程文件').focus();
  await page.keyboard.press('Tab');
  await page.locator('.studio-rail-tip').filter({hasText:'端口映射'}).waitFor();
  await shot('17d-rail');
  await toggleRail('capabilities');
  await button('.spatial-subnav','模板库').click();
  await shot('18-templates');
  const hero = await page.locator('.tm-workspace-hero').boundingBox();
  const toolbar = await page.locator('.tm-template-toolbar').boundingBox();
  assert.ok(hero.y + hero.height <= toolbar.y, 'template filters must not overlap actions');
  let stageFooterInset;
  for (const [tabName, subpages] of [
    ['插件与工具', ['插件目录','外部工具 (MCP)','技能','扩展']],
    ['计划任务', ['执行日程','计划列表','运行记录']],
    ['远程主机', ['主机列表','远程文件','端口映射','后台任务']],
    ['移动端', ['手机配对','已配对设备']],
  ]) {
    console.log(tabName);
    for (const sub of subpages) {
      await button('.spatial-subnav', sub).click();
      if (sub === '插件目录') await page.waitForTimeout(3100);
      await shot(String(19 + pages++) + '-cap');
      if (sub === '外部工具 (MCP)') {
        await page.getByRole('button', { name: '添加外部工具', exact: true }).click();
        const editor = page.locator('dialog.plugin-form-dialog[data-layout=page]');
        await editor.waitFor();
        await shot('20a-mcp-editor');
        assert.ok(await editor.evaluate(el => Math.abs(el.getBoundingClientRect().width - innerWidth) < 1),
          'full-page editors must ignore dialog-specific width rules');
        await escape();
        await editor.waitFor({state:'hidden'});
      }
      const shell = page.locator('.spatial-cap-content :is(.tm-workspace-shell,.plg-workspace-shell,.ps-workspace-shell,.ps-stage,.stage-content)').first();
      const panelWidth = (await page.locator('.spatial-cap-content').boundingBox()).width;
      assert.ok((await shell.boundingBox()).width >= panelWidth - 16, sub + ' uses full width');
      if (tabName === '远程主机' || tabName === '移动端') {
        const inset = await shell.locator('footer.stage-meta').evaluate(footer => {
          const bottom = footer.closest('.spatial-cap-content').getBoundingClientRect().bottom;
          const label = footer.firstElementChild.getBoundingClientRect();
          return { divider: bottom - footer.getBoundingClientRect().top, label: bottom - label.top - label.height / 2 };
        });
        stageFooterInset ??= inset;
        assert.deepEqual(inset, stageFooterInset, sub + ' aligns the divider and text with the other stage footers');
      }
    }
  }
  await page.evaluate(async () => {
    const planId = await window.piApi.planSave({ name: '整理周报', prompt: '整理上周的项目进度',
      schedule: { kind: 'interval', minutes: 720, zone: 'Asia/Shanghai' } });
    await window.piApi.planAction('pause', planId);
  });
  await button('.spatial-subnav', '执行日程').click();
  await page.locator('.pcal-stage').waitFor();
  await shot('31a-schedule');
  const calendar = await page.locator('.pcal-stage').boundingBox();
  assert.ok(calendar.height >= 400 && calendar.y + calendar.height <= (await page.locator('.ps-workspace-foot').boundingBox()).y);
  await button('.spatial-subnav', '计划列表').click();
  await shot('31a-plans');
  // The same detail stays mounted across the inbox and both plan editor presentations.
  await page.getByText('整理周报', { exact: true }).first().click();
  const planPanel = page.locator('.plan-detail-drawer');
  await planPanel.waitFor();
  assert.equal(await page.locator('dialog:modal').count(), 0);
  await page.locator('.spatial-header .is-attention').click();
  const switcher = page.locator('.studio-panel-switcher:visible');
  await switcher.waitFor();
  const tabs = await switcher.getByRole('button').allTextContents();
  await switcher.getByRole('button', { name: /计划详情/ }).click();
  await planPanel.waitFor();
  assert.deepEqual(await switcher.getByRole('button').allTextContents(), tabs);
  await button('.plan-detail-drawer', '编辑').first().click();
  const quickPlan = page.locator('dialog.plan-editor[data-layout=sheet]');
  await quickPlan.waitFor();
  await shot('31a-quick-plan');
  const quickName = quickPlan.locator('input').first();
  const planName = await quickName.inputValue();
  await quickName.fill('未保存的测试计划');
  await quickPlan.getByRole('button', { name: '完整编辑' }).click();
  const fullPlan = page.locator('dialog.plan-editor[data-layout=page]');
  await fullPlan.waitFor();
  assert.equal(await fullPlan.locator('input').first().inputValue(), '未保存的测试计划');
  await fullPlan.locator('input').first().fill(planName);
  await escape();
  await fullPlan.waitFor({ state: 'hidden' });
  assert.ok(await planPanel.evaluate(el => el.contains(document.activeElement)));
  await escape();
  await planPanel.waitFor({ state: 'hidden' });
  await page.locator('.needs-you-dialog').waitFor();
  await escape();
  await page.locator('.needs-you-dialog').waitFor({ state: 'hidden' });
  await menu('系统设置');
  await shot('31b-settings');
  await checkWorkspace('设置', '.spatial-settings-page');
  await toggleRail('settings');
  await page.locator('.settings-nav-row').first().hover();
  await page.locator('.studio-rail-tip').waitFor();
  await shot('31c-settings-rail');
  await toggleRail('settings');
  const entries = await page.locator('.spatial-settings-nav [data-settings-page]').evaluateAll(els =>
    els.map(el => ({ pageId: el.dataset.settingsPage, label: el.innerText })));
  for (const [idx, entry] of entries.entries()) {
    if (['通用', '外观'].includes(entry.label)) continue;
    const link = page.locator('.spatial-settings-nav [data-settings-page="' + entry.pageId + '"]');
    await link.click();
    await shot('settings-' + String(idx + 1).padStart(2,'0') + '-' + entry.label.replace(/[^\p{L}\p{N}]+/gu, '-'));
  }
  await page.locator('.spatial-location').click();
  await button('.spatial-drawer-links', '外观').click();
  await page.locator('.general-thinking-live-preview').waitFor({ state:'attached' });
  await shot('32-appearance');
  await page.locator('.appearance-visual-style-card.is-minimal').click();
  await page.waitForSelector('html[data-canvas-style="minimal"]', { state: 'attached' });
  await escape();
  await desktop();
  await folder();
  await page.locator('.spatial-board-card').filter({hasText:'验证账号支持的模型'}).click();
  await tab('对话');
  await page.locator('.t2-thread-banner summary').filter({hasText:'demo-model'}).waitFor();
  await shot('32b-model');
  assert.equal(await page.locator('.t2-chat-feed .t2-msg-agent').count(), 0);
  assert.equal(await page.locator('.t2-thread-banner pre').textContent(), modelError);
  await desktop();
  await folder();
  await page.locator('.spatial-board-card').filter({hasText:'梳理工作区文档'}).click();
  await theme('light');
  await page.waitForSelector('.board-graph[data-live=true]');
  await shot('32c-running');
  assert.equal(await page.locator('.turn-preview, .turn-content').count(), 0);
  assert.doesNotMatch(await page.locator('.board-graph').innerText(), /README\.md/);
  await tab('对话');
  await page.locator('.narrative-thought-md').waitFor();
  await shot('32cc-thinking');
  await tab('画板');
  const stream = new DatabaseSync(env.PI_STUDIO_DB);
  try {
    const tool = { kind:'tool', id:'bash', name:'bash', summary:'cd workspace && cat entry.ts', status:'running' };
    const updateLive = async content => {
      stream.prepare("UPDATE weave_team_thread_events SET content=? WHERE id='live-a'").run(content);
      await page.evaluate(() => window.piApi.teamThreadUpdate('live', { title:'梳理工作区文档' }));
    };
    const setLiveSteps = stream.prepare("UPDATE weave_team_thread_events SET payload_json=? WHERE id='live-a'");
    for (const status of ['running', 'completed']) {
      setLiveSteps.run(JSON.stringify({ streaming:true, steps:[{...tool, status}] }));
      await updateLive('');
      await page.getByRole('status').filter({hasText:status === 'running' ? '正在执行' : '正在处理'}).waitFor();
      assert.equal(await page.locator('.board-node').count(), 1);
      assert.doesNotMatch(await page.locator('.board-graph').innerText(), /bash|workspace|entry\.ts/);
    }
    await updateLive('## 项目入口\n先看 README.md。');
    await page.locator('.board-node').filter({ hasText:'项目入口' }).waitFor();
    await page.getByLabel('放大画板').click();
    const currentZoom = await zoomValue();
    await updateLive('## 项目入口\n先看 README.md。\n## 构建步骤\n检查安装命令。');
    await page.locator('.board-node').filter({ hasText:'构建步骤' }).waitFor();
    assert.equal(await zoomValue(), currentZoom);
    await page.getByLabel('适应画布').click();
    await shot('32ca-streaming');
  } finally { stream.close(); }
  await tab('对话');
  await page.locator('.t2-chat-feed').getByText('构建步骤').first().waitFor();
  assert.equal(await page.locator('.narrative-thought-md:visible').count(), 0);
  await tab('画板');
  await page.locator('.spatial-brand-btn').click();
  await shot('32d-board-navigation');
  await escape();
  await menu('系统设置');
  await page.locator('.spatial-settings-page').waitFor();
  await escape();
  await page.locator('.spatial-settings-page').waitFor({state:'hidden'});
  await desktop();
  if (finishMotion) await finishMotion();
  await page.waitForTimeout(3600);
  await theme('dark','minimal');
  await shot('33-dark-minimal');
  await folder();
  await shot('34-dark-gallery');
  await page.locator('.spatial-board-card').filter({hasText:'补充打包说明'}).click();
  await shot('35-dark-board');
  await tab('对话');
  await page.locator('.t2-thread-banner summary').click();
  await shot('35a-dark-error');
  await desktop();
  await folder();
  await page.locator('.spatial-board-card').filter({hasText:'优化空间'}).click();
  await shot('35b-dark-plan');
  await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('index.html')).setContentSize(920,660));
  await theme('dark','minimal');
  await shot('36-narrow');
  await menu('系统设置');
  await shot('36b-narrow-settings');
  await checkWorkspace('设置', '.spatial-settings-page');
  // Draft changes in this isolated profile must survive a cancelled header navigation.
  await page.locator('.spatial-settings-nav [data-settings-page=network]').click();
  await page.locator('.network-mode').filter({hasText:'手动配置'}).click();
  await escape();
  await page.getByRole('button', {name:'继续编辑'}).click();
  await checkWorkspace('设置', '.spatial-settings-page');
  await desktop();
  await page.getByRole('button', {name:'继续编辑'}).click();
  await checkWorkspace('设置', '.spatial-settings-page');
  assert.ok(await page.locator('.network-mode input[value=manual]').isChecked());
  await menu('临时对话');
  await page.getByRole('button', {name:'丢弃并离开'}).click();
  await checkWorkspace('草稿纸', '.spatial-scratch');
  assert.equal(await page.locator('.temp-history-search, .spatial-page-close').count(), 0);
  await toggleRail('scratch');
  await toggleRail('scratch');
  await shot('36c-narrow-scratch');
  await escape();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const boardRail = page.locator('.studio-sidebar[data-rail=thread]');
  await boardRail.locator('.studio-sidebar-toggle').click();
  assert.equal(await boardRail.evaluate(el => el.getAnimations().some(a => a.transitionProperty === 'width')), false);
  assert.equal(await boardRail.locator('.studio-sidebar-toggle svg').evaluate(el =>
    el.getAnimations({ subtree: true }).some(a => ['scale', 'd', 'translate'].includes(a.transitionProperty))), false);
  await boardRail.locator('.studio-sidebar-toggle').click();
  await tab('对话');
  assert.equal(await page.locator('.t2-thread-tabs').evaluate(el =>
    el.getAnimations({ subtree: true }).filter(a => a.playState === 'running').length), 0);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await desktop();
  await shot('37-narrow-desktop');
  // Exercise explicit deferral and high-density layout without dispatching a task.
  const extra = new DatabaseSync(env.PI_STUDIO_DB);
  const board = extra.prepare('INSERT INTO weave_team_threads(id, workspace, seq_no, title, description, display_state, internal_substate, kind, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)');
  board.run('auth',ws2,1,'读取项目说明','检查项目说明是否完整。','needs_you','awaiting_permission','standalone',now,now);
  extra.prepare('INSERT INTO weave_team_thread_events(id,thread_id,turn_no,kind,content,payload_json,resolved,created_at) VALUES(?,?,1,?,?,?,0,?)')
    .run('req','auth','permission_request','需要读取项目内的文件。',JSON.stringify({toolName:'read',path:'README.md'}), Date.now());
  for (let i = 2; i <= 100; i++) {
    board.run('queue-' + i,ws2,i,'任务 ' + i,'核对项目说明与当前功能。','pending','draft','standalone',now, now - i*50000);
  }
  extra.close();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.spatial-folder-card').first().waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await theme('light');
  await page.locator('.spatial-header .is-attention').click();
  const options = page.locator('.needs-you-item').filter({hasText:'读取项目说明'});
  await options.waitFor();
  assert.equal(await options.locator('[aria-pressed=true]').count(), 0);
  await options.locator('button').filter({hasText:'仅本次允许'}).click();
  await shot('38-permission');
  await page.locator('.needs-you-footer .spatial-primary-btn').click();
  const cancelGrant = page.getByRole('button', { name: '返回待处理', exact: true });
  await cancelGrant.waitFor();
  await shot('38b-review-grant');
  await cancelGrant.click();
  await cancelGrant.waitFor({state:'hidden'});
  assert.equal(await options.locator('[aria-pressed=true]').count(), 1);
  await button('.needs-you-dialog','稍后处理').click();
  await page.locator('.spatial-folder-open').filter({hasText:'智能体工作台'}).click();
  await page.locator('.spatial-board-card').nth(99).waitFor({ state:'attached' });
  await page.locator('.spatial-board-card').last().scrollIntoViewIfNeeded();
  await shot('39-density');
  await page.locator('.spatial-board-card').filter({hasText:'读取项目说明'}).click();
  await page.locator('.decision-gate-card[data-kind=permission]').waitFor();
  await shot('40-permission-board');
  const readBack = new DatabaseSync(env.PI_STUDIO_DB, {readOnly:true});
  assert.equal(readBack.prepare("SELECT resolved FROM weave_team_thread_events WHERE id='req'").get().resolved,0);
  readBack.close();

  // These handlers belong only to this disposable Electron process. Never create a real pairing.
  await app.evaluate(({ ipcMain }) => {
    for (const key of ['state', 'start-pairing', 'cancel-pairing']) ipcMain.removeHandler('pi:remote-control-' + key);
    ipcMain.handle('pi:remote-control-state', () => ({
      status: 'online', config: { enabled: true, relayOrigin: 'https://relay.example.test' },
      hostName: 'Weave Desktop', onlineDeviceCount: 0,
    }));
    ipcMain.handle('pi:remote-control-start-pairing', (_, { scopes }) => ({
      expiresAt: Date.now() + 287000, manualCode: scopes.join(' '),
      pairingId: 'demo', qrUrl: 'https://example.test/demo', hostFingerprint: 'DEMO-ONLY',
    }));
    ipcMain.handle('pi:remote-control-cancel-pairing', () => true);
  });
  await menu('能力中心');
  await page.locator('.spatial-location').click();
  await button('.spatial-drawer-main', '手机配对').click();
  await page.locator('.rc-perm-trigger').click();
  const permissions = page.getByRole('dialog', { name:'配对初始权限' });
  await shot('41-permissions');
  assert.ok(await permissions.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return rect.top >= 0 && rect.bottom <= innerHeight && rect.left >= 0 && rect.right <= innerWidth;
  }));
  await permissions.getByText('仅监看', { exact:true }).click();
  await permissions.getByRole('switch', { name:'远程审批' }).click();
  await escape();
  await permissions.waitFor({state:'hidden'});
  await page.getByRole('button', { name:'生成配对码' }).click();
  await page.getByRole('timer').waitFor();
  assert.match(await page.getByRole('timer').innerText(), /4:\d{2} 后失效/);
  assert.equal(await page.locator('.rc-key-strip code').innerText(), 'read approve');
  await shot('42-pairing');
  await button('.rc-qr-panel', '取消').click();
  await page.locator('.rc-perm-trigger').waitFor();
  if (errors.length) throw new Error(errors.join('\n'));
  console.log('Visual audit screenshots saved to:', output);

} finally {
  if (app) await app.close().catch(() => {});
  await rm(profile, { recursive: true, force: true });
}

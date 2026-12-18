/** Check cross-page detail ownership and real dock sizes with isolated, read-only fixtures. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { columnInset } from './fixtures/panel-edges.mjs';
import { sampleLayoutChange } from './fixtures/navigation-motion.mjs';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';
import { openPluginCatalog, resizeToolHost } from './fixtures/tool-panel.mjs';

const output = fileURLToPath(new URL('../../.qa/capabilities/', import.meta.url));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
const workspace = path.join(profile, 'demo');
await mkdir(workspace);
const samples = [
  ['task-board', '任务看板', '跟踪项目进度，按日期和优先级整理任务。', 'task-board-reporting'],
  ['notes-library', '知识库', '在所有工作区中搜索、编辑和整理本地笔记。', 'para-notes'],
  ['excalidraw', 'Excalidraw', '绘制流程图、架构图和时序图，保存为可编辑的白板。', 'diagram-authoring'],
  ['ppt-studio', 'PPT 工坊', '从大纲开始，逐页制作演示文稿并导出 PowerPoint。', 'ppt-studio'],
  ['keep-awake', '防止电脑休眠', '在 AI 执行长任务时保持电脑唤醒。'],
];
// Official artwork is optional. A standalone checkout exercises the fallback covers instead.
async function asset(relative, type) {
  const data = await readFile(new URL('../../../weave-plugins/' + relative, import.meta.url)).catch(() => null);
  return data ? 'data:image/' + type + ';base64,' + data.toString('base64') : undefined;
}
const catalog = await Promise.all(samples.map(async ([key, name, description, skill]) => {
  const media = async kind => {
    const file = theme => asset('previews/' + key + '-' + kind + '-' + theme + '.webp', 'webp');
    const dark = await file('dark'), light = await file('light');
    return dark && light ? { dark, light } : undefined;
  };
  return {
    id: 'studio.' + key, name, summary: description, description: key === 'task-board'
      ? '在今天、看板和列表之间切换。按项目、到期日或优先级筛选任务，批量更新进度，并在会话中整理周报。' : description, publisher: 'Weave',
    category: skill ? 'productivity' : 'utilities', sourceId: 'local', sourceName: '官方精选',
    media: { art: await media('cover'), image: await media('preview'), example: key === 'task-board' ? '把本周要做的事按优先级整理到看板，标出周五前到期的任务。' : '' },
    iconDataUrl: await asset('packages/' + key + '/assets/icon.png', 'png'),
    provides: { mcp: 0, skills: skill ? 1 : 0, cli: 0, extension: true, skillNames: skill ? [skill] : [] },
    versions: [{ version: '1.2.0' }], latestVersion: '1.2.0', keywords: [],
  };
}));
const plugins = catalog.slice(0, 4).map(item => ({
  ...item, version: item.id === 'studio.task-board' ? '1.1.0' : item.latestVersion, enabled: true, installedAt: Date.UTC(2026, 11, 16, 12),
  provides: { extension: { path: 'extension', tools: ['list', 'search'] }, skills: [{ name: item.provides.skillNames[0], path: 'SKILL.md' }] },
}));
const extensions = plugins.map(({ id, name, description, version, iconDataUrl }) => ({
  id: 'user:' + id, name, version, iconDataUrl, scope: 'user', tier: 'user', source: '/demo/' + id,
  origin: 'plugin', ownerPluginId: id, managed: true, available: true, enabled: true, trusted: true, canDisable: true,
  manifest: { id, name, description, publisher: 'Weave', permissions: ['agent.tools', 'ui.panels'],
    contributes: { panels: [{ id: 'main', slot: 'tool.view', title: name, icon: 'layers' }],
      tools: [{ name: 'list', description: '获取全部条目' }, { name: 'search', description: '按关键词搜索' }] } },
}));
const skills = plugins.map(({ id, description, provides }) => ({
  name: provides.skills[0].name, path: '/demo/' + id + '/SKILL.md', scope: 'user', ownerPluginId: id,
  description, available: true, trusted: true, origin: 'plugin', managed: true,
}));
const mcp = [
  ['chrome-devtools', 37, '查看浏览器控制台、网络请求与页面性能。'],
  ['context7', 2, '查找开源库的最新文档与代码示例。'],
  ['feishu', 19, '读写飞书文档，管理多维表格与消息。'],
  ['firecrawl', 39, '抓取页面内容并转换为 Markdown。'],
  ['tavily', 5, '搜索网页，提取摘要。'],
].map(([name, toolCount, description], index) => ({
  name, description, toolCount, enabled: index !== 4, connected: index < 3, error: index === 3 ? '连接超时' : '',
  target: index < 3 ? 'npx -y ' + name + '-mcp@latest' : 'https://example.org/mcp', transport: index < 3 ? 'stdio' : 'http',
  cwd: '', exposure: 'deferred', envKeys: [], headerKeys: [], stderr: '',
  tools: Array.from({ length: toolCount }, (_, i) => ({
    name: name + '_' + i, originalName: 'method_' + i, exposure: 'deferred', description: '工具 ' + (i + 1), enabled: true,
  })),
}));

let app, page;
try {
  ({ app, page } = await launchTestDesktop(workspace, profile, 1396, 872));
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const base = await page.evaluate(cwd => window.piApi.settings(cwd), workspace);
  await app.evaluate(({ ipcMain }, { base, catalog, plugins, extensions, skills, mcp }) => {
    const replace = (channel, response) => {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, () => response);
    };
    replace('pi:settings', { ...base, plugins, extensions: [...extensions, ...base.extensions], skills, mcp });
    const source = { id: 'local', name: '官方精选', enabled: true };
    replace('pi:plugin-market', {
      sources: [source], catalogs: [{ source, count: catalog.length, plugins: catalog }],
      plugins: catalog, errors: [], expiresAt: Date.now() + 3600000,
    });
    replace('pi:skill-hub', { sources: [], catalogs: [], errors: [] });
    replace('pi:secrets-list', []);
    replace('pi:secrets-migration-preview', { skipped: 0, items: [
      { index: 0, kind: 'provider', id: 'demo', name: 'DEMO_API_KEY', recommended: true },
      { index: 1, kind: 'env', id: 'workspace', field: 'APP_SECRET', name: 'WORKSPACE_APP_SECRET', recommended: true },
      { index: 2, kind: 'env', id: 'workspace', field: 'APP_ID', name: 'WORKSPACE_APP_ID', recommended: false },
    ] });
    const text = '---\nname: task-board-reporting\ndescription: >-\n  Report tasks\n---\n\n# 整理项目周报\n\n按项目归纳进展，保留尚未完成的任务。\n\n## 操作步骤\n\n1. 读取本周任务。\n2. 标记需要跟进的事项。';
    replace('pi:files', { path: '', entries: [
      { type: 'directory', path: 'examples', name: 'examples' },
      { type: 'file', path: 'SKILL.md', name: 'SKILL.md', size: text.length },
    ] });
    replace('pi:file-preview', { kind: 'text', text, name: 'SKILL.md', path: 'SKILL.md', mimeType: 'text/markdown', size: text.length });
  }, { base, catalog, plugins, extensions, skills, mcp });
  // Include the frame before React commits and two frames after Chromium releases
  // its snapshots. A route-owned detail closes, but a global inbox stays open.
  const checkSwitch = async (name, dock = 'closed') => {
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
    const button = page.locator('.spatial-subnav').getByRole('button', { name, exact: true });
    const samples = await button.evaluate(async button => {
      const root = document.documentElement;
      const stage = document.querySelector('.spatial-stage');
      const panel = stage.querySelector('.studio-panel-frame');
      if (panel) await Promise.all(panel.getAnimations().map(a => a.finished));
      const frames = [];
      const sample = () => {
        const source = stage.querySelector('.spatial-cap-content');
        const style = getComputedStyle(source.querySelector('.spatial-cap-stage'));
        const surface = [stage, source].find(el => getComputedStyle(el).viewTransitionName === 'studio-content');
        const animations = document.getAnimations().filter(a => a.effect.pseudoElement?.includes('studio-content'));
        frames.push({
          width: source.clientWidth,
          capture: surface?.clientWidth,
          samePanel: !!panel && stage.querySelector('.studio-panel-frame') === panel,
          offset: new DOMMatrix(style.transform).m42,
          opacity: Number(style.opacity),
          moves: animations.some(a => a.effect.getKeyframes().some(k => k.transform && new DOMMatrix(k.transform).m42 !== 0)),
        });
      };
      button.click();
      const start = performance.now();
      do {
        sample();
        await new Promise(requestAnimationFrame);
      } while (root.dataset.pageTransition && performance.now() - start < 2500);
      sample();
      await new Promise(requestAnimationFrame);
      sample();
      return frames;
    });
    const widths = new Set(samples.map(f => f.capture).filter(Boolean));
    assert.equal(widths.size, 1, name + ' snapshot width changed: ' + [...widths]);
    assert.ok(samples.every(f => !f.moves && f.offset === 0 && f.opacity === 1), name + ' moved or repeated its entrance');
    const first = samples[0], last = samples.at(-1);
    assert.equal(first.samePanel, dock !== 'closed', name);
    assert.equal(last.capture, undefined, name + ' transition did not finish');
    if (dock === 'detail') {
      assert.ok(!last.samePanel && first.width < last.width, name);
      assert.ok(samples.every(f => f.width === first.width || f.width === last.width), name + ' intermediate layout');
    } else {
      assert.ok(samples.every(f => f.width === first.width && f.samePanel === first.samePanel), name + ' pane changed');
    }
    console.log(name, dock, first.width, 'to', last.width, 'snapshot', ...widths);
  };
  const sub = async name => {
    await page.locator('.spatial-subnav').getByRole('button', { name, exact: true }).click();
    await page.locator('.spatial-subnav [aria-current=page]').getByText(name, { exact: true }).waitFor();
    await page.locator('.studio-panel-outlet .pi-side-drawer').waitFor({ state: 'detached' });
  };
  const menu = async name => {
    await page.keyboard.press('ControlOrMeta+Backslash');
    await page.locator('.spatial-drawer-links').getByText(name, { exact: true }).click();
    await page.locator('.studio-panel-outlet .pi-side-drawer').waitFor({ state: 'detached' });
  };
  const shot = async (name, hover) => {
    if (hover) await hover.hover();
    else await page.mouse.move(0, 0);
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
    await page.locator('.plugin-detail-drawer-body img, .catalog-print').evaluateAll(images =>
      Promise.all(images.filter(img => img.loading !== 'lazy').map(img => img.decode())));
    if (/^(plugins|mcp-services|skill-library|extension-library|builtin)-(light|dark)$/.test(name)) {
      const titles = page.locator('.resource-name:visible, .plugin-card-body h2:visible');
      const sizes = await titles.evaluateAll(items => items.map(el => getComputedStyle(el).fontSize));
      assert.ok(sizes.length > 0 && sizes.every(size => size === '13px'), name + ' item sizes ' + sizes);
    }
    await page.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled', scale: 'css' });
    if (/^(plugin-detail|mcp|skills|extensions|plugin-resources|skills-with-sidebar)$|-(expanded|expanded-light|narrow)$/.test(name)) await checkColumn(name);
    if (['skills', 'skills-narrow', 'skill-library', 'extensions', 'extensions-narrow', 'extension-library'].includes(name)) {
      const actions = page.locator('.capability-header-actions button:visible');
      const centers = await actions.evaluateAll(buttons => buttons.map(b => {
        const box = b.getBoundingClientRect();
        return box.y + box.height / 2;
      }));
      assert.ok(centers.length >= 3 && Math.max(...centers) - Math.min(...centers) < 1, name + ' header actions');
    }
    const overflow = await page.locator('.plg-scroll, .capability-header, .capability-header-actions, .resource-row:visible, .plugin-package-card, .pi-side-drawer, .skill-file-preview, .mcp-detail-body, .mcp-tool-browser, .plugin-detail-drawer-body, .extension-detail-body')
      .evaluateAll(rows => rows.filter(row => row.scrollWidth > row.clientWidth + 1).map(row => [row.className, row.scrollWidth, row.clientWidth]));
    assert.deepEqual(overflow, [], name);
  };
  const open = async (label, selector) => {
    await page.getByRole('button', { name: label, exact: true }).press('Enter');
    await page.locator(selector).waitFor();
  };
  // A transient unmount is visible as a full-width flash even if the final screenshot looks correct.
  const switchDetails = async (selector, targets) => {
    const frame = page.locator('.studio-panel-frame[data-mode="split"]');
    await frame.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
    assert.equal(await page.locator('.studio-panel-source-title:visible').count(), 1);
    assert.equal(await page.locator('.capability-header h1').evaluate(el => el.clientWidth <= 1), true);
    const original = await frame.elementHandle();
    const box = await frame.boundingBox();
    for (const [label, name] of targets) {
      await page.getByRole('button', { name: label, exact: true }).click();
      await page.locator(selector).filter({ hasText: name }).first().waitFor({ timeout: 3000 });
      assert.ok(await original.evaluate(el => el.isConnected && !el.hasAttribute('data-closing') && !el.getAnimations().length), label);
      assert.deepEqual(await frame.boundingBox(), box, label);
    }
    await original.dispose();
  };
  // AppDialogs mounts these panels outside SpatialStudioShell.
  const checkRail = async name => {
    for (const action of ['collapse', 'expand']) {
      const { states, pending } = await sampleLayoutChange(page.locator('.studio-sidebar-toggle'));
      console.log(name, action, states.join(' → '));
      assert.equal(pending, undefined);
      assert.equal(states.length, 2, name + ' changed width more than once');
      assert.ok(states.every(state => state.endsWith('/split')));
    }
  };
  const checkCardStates = async theme => {
    const selected = page.locator('.plugin-package-card[data-panel-trigger]');
    const hover = page.locator('.plugin-package-card:not([data-panel-trigger])').first();
    await selected.waitFor({ timeout: 3000 });
    const box = await hover.boundingBox();
    await shot('plugin-states-' + theme, hover);
    assert.deepEqual(await hover.boundingBox(), box, 'Hover should not move the card');
    const paint = row => row.evaluate(async el => {
      await Promise.all(el.getAnimations({ subtree: true }).filter(a => a instanceof CSSTransition).map(a => a.finished));
      const style = getComputedStyle(el, '::before');
      return { color: style.backgroundColor, outline: style.boxShadow };
    });
    const current = await paint(selected);
    const hovered = await paint(hover);
    assert.notEqual(current.color, hovered.color);
    assert.notEqual(current.outline, 'none');
    assert.equal(hovered.outline, 'none');
  };
  const checkCenters = async (selector, parts) => {
    const offsets = await page.locator(selector).evaluateAll((rows, parts) => rows.map(row => {
      const centers = parts.map(part => {
        const rect = row.querySelector(part).getBoundingClientRect();
        return rect.y + rect.height / 2;
      });
      return Math.max(...centers) - Math.min(...centers);
    }), parts);
    assert.ok(offsets.length && offsets.every(offset => offset <= 1), selector + ' vertical offsets ' + offsets);
  };
  const checkPluginMenu = async () => {
    await page.getByRole('button', { name: '更多插件操作' }).click();
    await page.getByRole('menuitem', { name: '停用插件' }).waitFor();
    await page.getByRole('menuitem', { name: '卸载插件' }).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('menuitem', { name: '卸载插件' }).waitFor({ state: 'detached' });
    await page.locator('.plugin-detail-drawer').waitFor();
  };
  // Check the actual content edges, independent of the layout declared by the page.
  const checkColumn = async name => {
    const drawer = page.locator('.pi-side-drawer');
    const metrics = await drawer.evaluate(panel => {
      const width = panel.clientWidth;
      const start = panel.getBoundingClientRect().left + panel.clientLeft;
      const nodes = panel.querySelectorAll([
        '.plugin-drawer-toolbar', '.plugin-detail-drawer-head .panel-tabs', '.plugin-detail-drawer-body',
        '.mcp-detail-body', '.skill-detail-hero', '.skill-detail-body',
        '.extension-detail-body', '.detail-footer',
      ].join(','));
      const edges = Array.from(nodes, el => {
        const rect = el.getBoundingClientRect();
        const css = getComputedStyle(el);
        const left = rect.left - start + parseFloat(css.paddingLeft);
        const right = start + width - rect.right + parseFloat(css.paddingRight);
        return { node: el.classList[0], left, right, content: width - left - right };
      });
      return { width, edges };
    });
    const gap = columnInset(metrics.width, 'list');
    assert.ok(metrics.edges.length, name + ' detail is missing');
    for (const { node, left, right } of metrics.edges) {
      assert.ok(Math.abs(left - gap) < 1 && Math.abs(right - gap) < 1,
        name + ' ' + node + ' expected ' + gap + 'px gutters, got ' + left + ', ' + right);
    }
    console.log(name, metrics.width, 'px panel,', metrics.edges[0].content, 'px content');
  };
  const expand = async (name, capture = name + '-expanded') => {
    await page.getByRole('button', { name: '放大面板' }).click();
    await page.locator('.pi-side-drawer[data-expanded]').waitFor();
    if (name === 'skills') {
      if (capture === 'skills-expanded') await shot('skills-with-sidebar');
      await page.getByRole('button', { name: '收起侧边栏', exact: true }).click();
      await page.locator('.skill-file-preview .file-preview-toolbar').waitFor();
      await page.waitForFunction(() => document.querySelector('.skill-detail-hero').getBoundingClientRect().left < 20);
    }
    await shot(capture);
    if (name === 'plugin') {
      const cover = page.locator('.plugin-detail-drawer-body > .plugin-preview');
      if (await cover.count()) {
        const left = await cover.boundingBox();
        const right = await page.locator('.plugin-version-card').boundingBox();
        assert.ok(Math.abs(left.y - right.y) <= 1 && Math.abs(left.width - right.width) <= 1, JSON.stringify({ left, right }));
      }
      await checkPluginMenu();
      await page.getByRole('tab', { name: '能力', exact: true }).click();
      await page.locator('.plugin-resource-block').first().waitFor();
      await shot('plugin-resources');
      await page.getByRole('tab', { name: '概览', exact: true }).click();
    }
    if (name === 'extensions') await page.locator('.extension-detail-capabilities[open]').waitFor();
    if (name === 'skills') {
      const tree = page.locator('.skill-file-tree');
      assert.equal(await page.locator('.skill-file-preview .file-preview-toolbar .skill-tree-visibility:visible').count(), 1);
      await page.getByRole('button', { name: '隐藏技能目录' }).click();
      await tree.waitFor({ state: 'hidden' });
      await checkColumn('skills-tree-hidden');
      await page.getByRole('button', { name: '显示技能目录' }).click();
      await tree.waitFor();
      await page.getByRole('button', { name: '展开侧边栏', exact: true }).click();
      await page.locator('.spatial-subnav').waitFor();
    }
    if (name === 'mcp') {
      await page.locator('.mcp-connection .mcp-detail-facts').waitFor();
      const search = page.getByRole('searchbox', { name: '搜索工具' });
      await search.fill('method_18');
      assert.equal(await page.locator('.mcp-detail-tools [role=switch]').count(), 1);
    }
    await page.getByRole('button', { name: '退出全屏视图' }).click();
    await page.locator('.pi-side-drawer[data-expanded]').waitFor({ state: 'detached' });
  };
  const checkBuiltins = async mode => {
    const tabs = page.locator('.resource-categories');
    const builtinRows = page.locator('.builtin-extension-row');
    const count = base.extensions.filter(item => item.scope === 'builtin').length;
    assert.ok(count > 0);
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
    const indicator = await tabs.evaluate(async strip => {
      const root = document.documentElement;
      const original = root.dataset.reducedMotion;
      const line = strip.querySelector('.tab-indicator');
      const buttons = Array.from(strip.querySelectorAll('button'));
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      const aligned = () => {
        const a = strip.querySelector('[aria-pressed=true]').getBoundingClientRect();
        const b = line.getBoundingClientRect();
        return Math.max(Math.abs(a.left - b.left), Math.abs(a.right - b.right), Math.abs(a.bottom - b.bottom)) < 1.5;
      };
      const samples = [];
      const start = line.getBoundingClientRect().left;
      const target = buttons[2].getBoundingClientRect().left;
      try {
        root.dataset.reducedMotion = 'false';
        buttons[2].click();
        const until = performance.now() + 230;
        while (performance.now() < until) {
          await new Promise(requestAnimationFrame);
          samples.push(line.getBoundingClientRect().left);
        }
        const landed = aligned();
        buttons[0].click();
        await wait(40);
        buttons[1].click();
        await wait(210);
        const redirected = aligned();
        root.dataset.reducedMotion = 'true';
        buttons[0].click();
        await new Promise(requestAnimationFrame);
        const immediate = aligned();
        return { start, target, samples, landed, redirected, immediate };
      } finally {
        if (original === undefined) delete root.dataset.reducedMotion;
        else root.dataset.reducedMotion = original;
      }
    });
    assert.ok(indicator.landed && indicator.redirected && indicator.immediate, JSON.stringify(indicator));
    if (mode === 'dark') assert.ok(indicator.samples.some(x => x > indicator.start + 1 && x < indicator.target - 1), JSON.stringify(indicator));
    await tabs.getByRole('button', { name: /^内置 / }).click();
    assert.equal(await page.locator('.builtin-extension-summary, .installed-extension-card').count(), 0);
    assert.equal(await builtinRows.count(), count);
    const metrics = await builtinRows.evaluateAll(rows => rows.map(row => ({
      icon: row.querySelector('.resource-mark svg')?.getAttribute('class'),
      status: row.querySelector('.resource-state').getBoundingClientRect().left,
      height: row.getBoundingClientRect().height,
    })));
    assert.ok(new Set(metrics.map(row => row.icon)).size > 5);
    assert.equal(new Set(metrics.map(row => row.status)).size, 1);
    assert.equal(new Set(metrics.map(row => row.height)).size, 1);
    await shot('builtin-' + mode, builtinRows.nth(1));
    const name = await builtinRows.first().getAttribute('aria-label');
    await open('打开 ' + name + ' 设置', '.extension-detail-dialog');
    await page.locator('.extension-detail-identity h2').getByText(name, { exact: true }).waitFor();
    await page.locator('.studio-panel-frame').evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
    await shot('builtin-split-' + mode);
    await page.locator('.studio-panel-actions > button:last-child').click();
    await page.locator('.studio-panel-frame').waitFor({ state: 'detached' });
    const search = page.getByRole('searchbox', { name: '搜索扩展' });
    await search.fill(name);
    assert.equal(await builtinRows.count(), 1);
    await search.clear();
    await tabs.getByRole('button', { name: /^全部 / }).click();
    await page.locator('.builtin-extension-summary').waitFor();
  };
  const theme = async theme => {
    await page.evaluate(theme => localStorage.setItem('pi-studio:preferences', JSON.stringify({ theme })), theme);
    await page.reload();
    await openPluginCatalog(page);
    await page.locator('.plugin-package-card').first().waitFor();
  };
  await theme('light');
  await shot('plugins-light');
  for (const [label, name, selector] of [
    ['MCP工具', 'mcp-services', '.mcp-server-row'],
    ['技能管理', 'skill-library', '.skill-hub-empty'],
    ['扩展管理', 'extension-library', '.installed-extension-card'],
  ]) {
    await sub(label);
    await page.locator(selector).first().waitFor();
    await shot(name + '-light');
  }
  await theme('dark');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(() => { document.documentElement.dataset.reducedMotion = 'false'; });
  await checkSwitch('技能管理');
  await open('查看技能 task-board-reporting', '.skill-detail-dialog');
  await checkSwitch('MCP工具', 'detail');
  await open('查看 MCP context7 详情', '.mcp-detail-dialog');
  await checkSwitch('扩展管理', 'detail');
  await page.locator('.spatial-inbox-btn').click();
  await page.locator('.studio-panel-frame[data-mode="split"]').waitFor();
  await checkSwitch('技能管理', 'inbox');
  await page.locator('.studio-panel-actions > button:last-child').click();
  await page.locator('.studio-panel-frame').waitFor({ state: 'detached' });
  await checkSwitch('插件目录');
  await shot('plugins');
  for (let i = 0; i < catalog.length && await page.locator('.catalog-spotlight h2').innerText() !== 'Excalidraw'; i++) {
    await page.getByRole('button', { name: '下一个插件' }).click();
  }
  assert.equal(await page.locator('.catalog-spotlight h2').innerText(), 'Excalidraw');
  await shot('plugins-drawing');
  await shot('plugin-grid-hover', page.locator('.plugin-package-card').first());
  await checkCenters('.plugin-card-footer', ['.plugin-card-meta', '.plugin-card-actions button']);
  const query = page.getByRole('searchbox', { name: '搜索插件' });
  const queryPosition = await query.boundingBox();
  await query.fill('实用工具');
  assert.deepEqual(await query.boundingBox(), queryPosition, 'Filtering should keep the search field in place');
  assert.equal(await page.locator('.catalog-spotlight').count(), 0);
  assert.equal(await page.locator('.plugin-package-card').count(), 1);
  await query.fill('');
  await open('查看插件 任务看板', '.plugin-detail-drawer');
  await switchDetails('.plugin-drawer-identity', [['查看插件 知识库', '知识库'], ['查看插件 任务看板', '任务看板']]);
  assert.equal(await page.locator('.plugin-detail-drawer').getByRole('button', { name: /^更新/ }).count(), 1);
  await shot('plugin-detail');
  await checkCardStates('dark');
  const cards = page.locator('.plugin-package-card');
  const positions = await cards.evaluateAll(nodes => nodes.slice(0, 2).map(node => node.getBoundingClientRect().top));
  assert.ok(positions[1] > positions[0], 'Narrow split should use single-column cards');
  await checkPluginMenu();
  await expand('plugin');
  await sub('MCP工具');
  await shot('mcp-services');
  await checkCenters('.mcp-server-row', ['.resource-mark', '.resource-name', '.resource-state', '.mcp-server-actions .icon-button', '.switch']);
  await page.locator('.mcp-server-row').first().click({ position: { x: 180, y: 45 } });
  await page.locator('.mcp-detail-dialog').waitFor();
  await switchDetails('.studio-panel-identity', [
    ['查看 MCP context7 详情', 'context7'], ['查看 MCP feishu 详情', 'feishu'], ['查看 MCP chrome-devtools 详情', 'chrome-devtools'],
  ]);
  await shot('mcp');
  await checkRail('mcp');
  await page.locator('.mcp-detail-section > summary').filter({ hasText: '工具' }).click();
  const toolSearch = page.getByRole('searchbox', { name: '搜索工具' });
  await toolSearch.hover();
  await toolSearch.evaluate(async el => {
    await Promise.all(el.parentElement.getAnimations({ subtree: true }).map(a => a.finished));
    if (getComputedStyle(el).backgroundColor !== 'rgba(0, 0, 0, 0)') throw new Error('Nested search surface on hover');
  });
  await toolSearch.fill('METHOD_34');
  const switches = page.locator('.mcp-detail-tools [role=switch]');
  assert.equal(await switches.count(), 1);
  assert.match(await switches.first().getAttribute('aria-label'), /method_34/);
  await toolSearch.fill('工具 37');
  assert.equal(await switches.count(), 1);
  assert.match(await switches.first().getAttribute('aria-label'), /method_36/);
  await shot('mcp-search');
  await toolSearch.fill('no matching method');
  await page.getByText('没有匹配的工具，请换个关键词。').waitFor();
  await toolSearch.clear();
  assert.equal(await switches.count(), 37);
  await expand('mcp');
  assert.equal(await toolSearch.inputValue(), 'method_18');
  await sub('技能管理');
  await shot('skill-library');
  const skillActions = page.getByRole('group', { name: '技能管理操作' });
  await skillActions.getByRole('button', { name: '技能目录', exact: true }).click();
  await page.locator('.skill-directory-list').waitFor();
  await page.locator('.studio-panel-actions > button:last-child').click();
  await page.locator('.skill-directory-list').waitFor({ state: 'detached' });
  await open('查看技能 task-board-reporting', '.skill-detail-dialog');
  const preview = page.locator('.skill-file-preview .file-preview-markdown');
  await preview.getByText('整理项目周报').waitFor();
  assert.doesNotMatch(await preview.innerText(), /name:|description:/);
  await switchDetails('.studio-panel-identity', [
    ['查看技能 para-notes', 'para-notes'], ['查看技能 task-board-reporting', 'task-board-reporting'],
  ]);
  await preview.getByText('整理项目周报').waitFor();
  await shot('skills');
  await checkRail('skills');
  await expand('skills');
  await page.locator('.skill-files-toggle').click();
  await page.locator('.skill-tree-list').getByText('examples').waitFor();
  await page.locator('.skill-files-toggle').click();
  await page.locator('.skill-file-preview').getByText('源码', { exact: true }).click();
  await page.locator('.skill-file-preview .view-line').filter({ hasText: /name:\s+task-board-reporting/ }).waitFor();
  await sub('扩展管理');
  await shot('extension-library');
  await checkBuiltins('dark');
  await checkCenters('.installed-extension-card', ['.resource-mark', '.resource-name', '.resource-state']);
  const icons = await page.locator('.installed-extension-card .resource-mark > :is(svg, img)').evaluateAll(nodes =>
    nodes.map(node => node.getBoundingClientRect().width));
  assert.ok(icons.length && icons.every(width => width > 0 && width <= 20), 'Extension icon widths ' + icons);
  await open('打开 任务看板 设置', '.extension-detail-dialog');
  await switchDetails('.extension-detail-heading-row', [
    ['打开 知识库 设置', '知识库'], ['打开 任务看板 设置', '任务看板'],
  ]);
  await shot('extensions');
  await checkRail('extensions');
  await expand('extensions');
  await page.locator('.extension-detail-capabilities:not([open]) > summary').click();
  await page.locator('.extension-detail-capabilities[open]').getByText('获取全部条目').waitFor();
  await sub('插件目录');
  await page.locator('.plugin-package-card').first().waitFor();
  assert.equal(await page.locator('[data-panel-trigger]').count(), 0);
  await sub('扩展管理');
  await open('打开 任务看板 设置', '.extension-detail-dialog');
  await sub('全部计划');
  await sub('MCP工具');
  await open('查看 MCP context7 详情', '.mcp-detail-dialog');
  await menu('系统设置');
  await page.locator('.settings-page-frame').waitFor();
  await page.getByText('密钥管理', { exact: true }).first().click();
  await page.getByRole('button', { name: '迁移已有密钥' }).click();
  await page.locator('.migration-custom summary').click();
  await shot('migration');
  const aligned = await page.locator('.migration-row').evaluateAll(rows => rows.map(row => {
    const rect = selector => row.querySelector(selector).getBoundingClientRect();
    const centers = ['input', 'strong', 'svg', 'code'].map(selector => rect(selector).y + rect(selector).height / 2);
    return Math.max(...centers) - Math.min(...centers) < 1 && rect('input').left === rect('small').left
      && rect('code').left === rect('.migration-target small').left;
  }));
  assert.deepEqual(aligned, [true, true, true]);
  const optional = page.locator('.migration-custom input[type=checkbox]');
  assert.equal(await optional.isChecked(), false);
  await page.locator('.migration-custom .migration-source strong').click();
  assert.equal(await optional.isChecked(), true);
  await page.getByRole('button', { name: '迁移 3 项', exact: true }).waitFor();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await page.locator('.credential-migration').waitFor({ state: 'detached' });
  await menu('能力中心');
  await sub('插件目录');
  await open('查看插件 任务看板', '.plugin-detail-drawer');
  await menu('临时对话');
  await page.locator('.temporary-chat').waitFor();
  await menu('能力中心');
  await page.locator('.plugin-catalog').waitFor();
  assert.equal(await page.locator('.plugin-detail-drawer').count(), 0);
  await resizeToolHost(app, page, 1090, 760);
  const longName = 'workspace-integration-with-a-very-long-service-name-for-testing';
  await app.evaluate(({ ipcMain }, { base, plugins, extensions, skills, mcp, longName }) => {
    for (const items of [extensions, skills, mcp]) {
      items[1].name = longName;
      items[1].description = '用于检查长名称和说明在窄面板下的排版。'.repeat(3);
    }
    ipcMain.removeHandler('pi:settings');
    ipcMain.handle('pi:settings', () => ({ ...base, plugins, extensions: [...extensions, ...base.extensions], skills, mcp }));
  }, { base, plugins, extensions, skills, mcp, longName });
  await theme('light');
  await open('查看插件 防止电脑休眠', '.plugin-detail-drawer');
  await page.locator('.plugin-detail-drawer').getByRole('button', { name: '安装', exact: true }).waitFor();
  await shot('plugin-narrow');
  await checkCardStates('light');
  await sub('技能管理');
  await open('查看技能 task-board-reporting', '.skill-detail-dialog');
  await preview.waitFor();
  await shot('skills-narrow');
  await expand('skills', 'skills-expanded-light');
  await sub('MCP工具');
  await open('查看 MCP chrome-devtools 详情', '.mcp-detail-dialog');
  await shot('mcp-narrow');
  await checkCenters('.mcp-server-row', ['.resource-mark', '.resource-name', '.switch']);
  await sub('扩展管理');
  await checkBuiltins('light');
  await open('打开 任务看板 设置', '.extension-detail-dialog');
  await shot('extensions-narrow');
  await resizeToolHost(app, page, 1440, 830);
  for (const count of [0, 48]) {
    await app.evaluate(({ ipcMain }, { count, base, catalog, extensions, skills, mcp }) => {
      const samples = rows => Array.from({ length: count }, (_, i) => {
        const item = rows[i % rows.length];
        const suffix = '-' + String(i + 1).padStart(3, '0');
        return { ...item, id: (item.id || item.name) + suffix, name: item.name + suffix,
          path: '/demo/sample' + suffix + '/SKILL.md', iconDataUrl: undefined, media: undefined };
      });
      const source = { id: 'local', name: '官方精选', enabled: true };
      const listings = samples(catalog);
      ipcMain.removeHandler('pi:settings');
      ipcMain.handle('pi:settings', () => ({
        ...base, plugins: [], extensions: samples(extensions), skills: samples(skills), mcp: samples(mcp),
      }));
      ipcMain.removeHandler('pi:plugin-market');
      ipcMain.handle('pi:plugin-market', () => ({
        sources: [source], catalogs: [{ source, count, plugins: listings }],
        plugins: listings, errors: [], expiresAt: Date.now() + 3600000,
      }));
    }, { count, base, catalog, extensions, skills, mcp });
    await page.reload();
    await openPluginCatalog(page);
    for (const [id, title, label, selector, empty] of [
      ['plugins', '插件目录', '搜索插件', '.plugin-package-card', '.plugin-catalog .empty-state'],
      ['mcp', 'MCP工具', '搜索服务器', '.mcp-server-row', '.mcp-settings .empty-state'],
      ['skills', '技能管理', '搜索已安装技能', '.installed-skill-row', '.installed-skills .empty-state'],
      ['extensions', '扩展管理', '搜索扩展', '.installed-extension-card', '.extension-library-empty'],
    ]) {
      if (id !== 'plugins') await sub(title);
      const rows = page.locator(selector);
      await page.locator(count ? selector : empty).first().waitFor({ timeout: 5000 });
      await shot((count ? 'many-' : 'empty-') + id);
      assert.equal(await rows.count(), count, id);
      if (!count) continue;
      if (id === 'plugins') assert.equal(await page.locator('.catalog-spotlight').count(), 0);
      const filters = page.locator('.resource-categories, .plugin-status-tabs');
      const options = filters.getByRole(id === 'plugins' ? 'tab' : 'button');
      await options.last().click();
      const expected = { plugins: count, mcp: 9, skills: 0, extensions: 0 };
      assert.equal(await rows.count(), expected[id], id + ' status filter');
      await options.first().click();
      const search = page.getByRole('searchbox', { name: label, exact: true });
      await search.fill('-037');
      assert.equal(await rows.count(), 1, id);
      await search.fill('unknown-nonexistent');
      assert.equal(await rows.count(), 0, id);
      assert.equal(await page.getByRole('button', { name: '清除筛选' }).count(), 0);
      if (id === 'mcp') await shot('mcp-no-results');
      await search.clear();
      assert.equal(await rows.count(), count, id);
    }
  }
  // A delayed preference save must move the existing rows once and release
  // the temporary transforms even when another move follows immediately.
  await app.evaluate(({ ipcMain }) => {
    const items = ['甲', '乙', '丙'].map((name, sourceOrder) => ({
      id: name + '.summary', extensionId: name, extensionName: name, title: name, slot: 'status.chip', sourceOrder,
    }));
    ipcMain.removeHandler('pi:extensions-ui');
    ipcMain.handle('pi:extensions-ui', () => ({ items, errors: [] }));
    ipcMain.removeHandler('pi:save-conversation-extension-ui-preferences');
    ipcMain.handle('pi:save-conversation-extension-ui-preferences', async (_, payload) => {
      await new Promise(resolve => setTimeout(resolve, 60));
      return payload;
    });
  });
  await theme('light');
  await sub('扩展管理');
  await page.getByRole('button', { name: '对话显示顺序' }).click();
  const list = page.locator('.extension-order-list');
  await list.waitFor();
  await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(() => { document.documentElement.dataset.reducedMotion = 'false'; });
  const first = await list.locator('li').first().elementHandle();
  await list.getByRole('button', { name: '下移 甲' }).click();
  await page.waitForFunction(el => el.previousElementSibling && el.parentElement.classList.contains('is-animated'), first);
  await list.getByRole('button', { name: '上移 甲' }).evaluate(el => el.click());
  await page.waitForFunction(el => !el.previousElementSibling && !el.parentElement.classList.contains('is-animated'), first);
  assert.equal(await list.locator('[data-layout-id]').count(), 0);
  assert.match(await list.locator('li').first().innerText(), /甲/);
  assert.deepEqual(errors, []);
  console.log('Capability detail navigation, previews, desktop widths, empty libraries, 48-item lists and filters passed.');
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'failure.png'), scale: 'css' });
  throw error;
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}

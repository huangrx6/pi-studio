/** Check cross-page detail ownership and real dock sizes with isolated, read-only fixtures. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
  ...item, version: item.latestVersion, enabled: true, installedAt: Date.UTC(2026, 11, 16, 12),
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
  const shot = async name => {
    await page.mouse.move(0, 0);
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
    await page.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled', scale: 'css' });
    const overflow = await page.locator('.plg-scroll, .resource-row:visible, .plugin-package-card, .pi-side-drawer, .skill-file-preview, .mcp-detail-body, .mcp-tool-browser, .plugin-detail-drawer-body, .extension-detail-body')
      .evaluateAll(rows => rows.filter(row => row.scrollWidth > row.clientWidth + 1).map(row => [row.className, row.scrollWidth, row.clientWidth]));
    assert.deepEqual(overflow, [], name);
  };
  const open = async (label, selector) => {
    await page.getByRole('button', { name: label, exact: true }).press('Enter');
    await page.locator(selector).waitFor();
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
  const expand = async name => {
    await page.getByRole('button', { name: '放大面板' }).click();
    await page.locator('.pi-side-drawer[data-expanded]').waitFor();
    await shot(name + '-expanded');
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
      await page.getByRole('button', { name: '隐藏技能目录' }).click();
      await tree.waitFor({ state: 'hidden' });
      await page.getByRole('button', { name: '显示技能目录' }).click();
      await tree.waitFor();
    }
    if (name === 'mcp') {
      await page.locator('.mcp-connection .mcp-detail-facts').waitFor();
      const search = page.getByRole('searchbox', { name: '搜索工具' });
      await search.fill('method_18');
      assert.equal(await page.locator('.mcp-detail-tools [role=switch]').count(), 1);
    }
    await page.getByRole('button', { name: '还原面板' }).click();
    await page.locator('.pi-side-drawer[data-expanded]').waitFor({ state: 'detached' });
  };
  const theme = async theme => {
    await page.evaluate(theme => localStorage.setItem('pi-studio:preferences', JSON.stringify({ theme })), theme);
    await page.reload();
    await openPluginCatalog(page);
    await page.locator('.plugin-package-card').first().waitFor();
  };
  await theme('dark');
  await shot('plugins');
  await checkCenters('.plugin-card-footer', ['.plugin-card-meta', '.plugin-card-actions button']);
  const query = page.getByRole('searchbox', { name: '搜索插件' });
  await query.fill('实用工具');
  assert.equal(await page.locator('.plugin-package-card').count(), 1);
  await query.fill('');
  await open('查看插件 任务看板', '.plugin-detail-drawer');
  await shot('plugin-detail');
  const cards = page.locator('.plugin-package-card');
  const positions = await cards.evaluateAll(nodes => nodes.slice(0, 2).map(node => node.getBoundingClientRect().top));
  assert.equal(positions[0], positions[1], 'Opening the plugin drawer should leave room for two cards');
  await checkPluginMenu();
  await expand('plugin');
  await sub('MCP工具');
  await shot('mcp-services');
  await checkCenters('.mcp-server-row', ['.resource-mark', '.resource-name', '.resource-state', '.mcp-server-actions .icon-button', '.switch']);
  await page.locator('.mcp-server-row').first().click({ position: { x: 180, y: 45 } });
  await page.locator('.mcp-detail-dialog').waitFor();
  await shot('mcp');
  await page.locator('.mcp-detail-section > summary').filter({ hasText: '工具' }).click();
  const toolSearch = page.getByRole('searchbox', { name: '搜索工具' });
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
  await open('查看技能 task-board-reporting', '.skill-detail-dialog');
  const preview = page.locator('.skill-file-preview .file-preview-markdown');
  await preview.getByText('整理项目周报').waitFor();
  assert.doesNotMatch(await preview.innerText(), /name:|description:/);
  await shot('skills');
  await expand('skills');
  await page.locator('.skill-files-toggle').click();
  await page.locator('.skill-tree-list').getByText('examples').waitFor();
  await page.locator('.skill-files-toggle').click();
  await page.locator('.skill-file-preview').getByText('源码', { exact: true }).click();
  await page.locator('.skill-file-preview .view-line').filter({ hasText: /name:\s+task-board-reporting/ }).waitFor();
  await sub('扩展管理');
  await shot('extension-library');
  await checkCenters('.installed-extension-card', ['.resource-mark', '.resource-name', '.resource-state']);
  const icons = await page.locator('.installed-extension-card .resource-mark > :is(svg, img)').evaluateAll(nodes =>
    nodes.map(node => node.getBoundingClientRect().width));
  assert.ok(icons.length && icons.every(width => width > 0 && width <= 20), 'Extension icon widths ' + icons);
  await open('打开 任务看板 设置', '.extension-detail-dialog');
  await shot('extensions');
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
    ipcMain.handle('pi:settings', () => ({ ...base, plugins, extensions, skills, mcp }));
  }, { base, plugins, extensions, skills, mcp, longName });
  await theme('light');
  await open('查看插件 防止电脑休眠', '.plugin-detail-drawer');
  await page.locator('.plugin-detail-drawer').getByRole('button', { name: '安装', exact: true }).waitFor();
  await shot('plugin-narrow');
  await sub('技能管理');
  await open('查看技能 task-board-reporting', '.skill-detail-dialog');
  await preview.waitFor();
  await shot('skills-narrow');
  await sub('MCP工具');
  await open('查看 MCP chrome-devtools 详情', '.mcp-detail-dialog');
  await shot('mcp-narrow');
  await checkCenters('.mcp-server-row', ['.resource-mark', '.resource-name', '.switch']);
  await sub('扩展管理');
  await open('打开 任务看板 设置', '.extension-detail-dialog');
  await shot('extensions-narrow');
  assert.deepEqual(errors, []);
  console.log('Capability details closed on navigation. Preview, source, localized search and desktop widths passed.');
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'failure.png'), scale: 'css' });
  throw error;
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}

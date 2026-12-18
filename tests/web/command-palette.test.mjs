import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCommandPaletteItems,
  countPaletteScopes,
  filterCommandPaletteItems,
  groupPaletteResults,
  splitMatchSegments,
} from '../../web/src/shell/spatial/command-palette.ts';

function sampleItems() {
  const opened = [];
  const workspaces = [
    { cwd: '/work/alpha', name: 'alpha' },
    { cwd: '/work/beta', name: 'beta' },
    { cwd: '/other/alpha', name: 'alpha' },
  ];
  const threads = [
    { id: 'b1', workspace: '/work/alpha', seqNo: 12, title: '重构认证中间件', displayState: 'needs_you', internalSubstate: 'awaiting_plan', updatedAt: 300, branchName: 'feat/auth' },
    { id: 'b2', workspace: '/work/beta', seqNo: 7, title: '排查支付超时', displayState: 'running', internalSubstate: 'working', updatedAt: 200 },
    { id: 'b3', workspace: '/work/alpha', seqNo: 3, title: '历史归档任务', displayState: 'settled', internalSubstate: 'archived', updatedAt: 100 },
    { id: 'b4', workspace: '/work/alpha', seqNo: 13, title: '认证子任务', parentThreadId: 'b1', displayState: 'running', internalSubstate: 'working', updatedAt: 350 },
  ];

  const items = buildCommandPaletteItems({
    route: { level: 'desktop' },
    workspaces,
    threads,
    substateLabels: { awaiting_plan: '待确认计划', working: '执行中', archived: '已归档' },
    continueItems: [
      { id: 'continue:recent', group: '继续工作', title: '继续画板：排查支付超时', subtitle: 'beta', iconKey: 'continue-board', select: () => opened.push('recent') },
    ],
    globalActions: [
      { id: 'action:add', group: '快捷操作', title: '添加项目', featured: true, iconKey: 'add-project', keywords: ['add', 'project'], select: () => opened.push('add') },
      { id: 'action:theme-dark', group: '外观切换', title: '外观：深色模式', featured: false, iconKey: 'theme-dark', keywords: ['dark', 'theme', '深色'], select: () => opened.push('dark') },
    ],
    spaceEntries: [
      { id: 'space:desktop', group: '工作台空间', title: '项目空间', featured: true, iconKey: 'projects-all', keywords: ['desktop', 'home'], select: () => opened.push('desktop') },
    ],
    capabilities: [
      { tab: 'plugins', pageId: 'mcp', groupLabel: '能力扩展', label: 'MCP工具', iconKey: 'studio:mcp', keywords: ['mcp', 'tools'], select: () => opened.push('mcp') },
      { tab: 'hosts', pageId: 'tunnels', groupLabel: '远程主机', label: '端口映射', iconKey: 'studio:ports', keywords: ['port', 'tunnel'], select: () => opened.push('tunnels') },
    ],
    scratchDrafts: [
      { id: 'd1', title: '接口性能草稿', select: () => opened.push('draft:d1') },
    ],
    settings: [
      { id: 'network', group: '系统与数据', label: '网络代理', keywords: ['proxy', 'HTTP', 'SOCKS'], select: () => opened.push('settings:network') },
      { id: 'models', group: '模型与用量', label: '模型配置', keywords: ['API', 'OpenAI', 'Gemini', '价格'], select: () => opened.push('settings:models') },
    ],
    onOpenBoard: (cwd, id) => opened.push(`board:${cwd}:${id}`),
    onOpenProject: cwd => opened.push(`project:${cwd}`),
  });

  return { items, opened };
}

test('default all-scope palette shows curated overview without flooding settings or child boards', () => {
  const { items } = sampleItems();
  const curated = filterCommandPaletteItems(items, '', 'all');
  const ids = curated.map(item => item.id);

  assert.ok(ids.includes('continue:recent'));
  assert.ok(ids.includes('action:add'));
  assert.ok(ids.includes('board:b1'));
  assert.ok(ids.includes('board:b2'));
  assert.ok(ids.includes('project:/work/alpha'));
  assert.ok(ids.includes('space:desktop'));

  // Settled boards, child boards, non-featured actions and settings stay out of empty default overview.
  assert.equal(ids.includes('board:b3'), false);
  assert.equal(ids.includes('board:b4'), false);
  assert.equal(ids.includes('action:theme-dark'), false);
  assert.equal(ids.includes('settings:network'), false);
});

test('global search matches settings keywords, capabilities, drafts, board numbers and child boards with relevance order', () => {
  const { items, opened } = sampleItems();

  const proxyHits = filterCommandPaletteItems(items, 'proxy', 'all');
  assert.equal(proxyHits[0]?.id, 'settings:network');
  proxyHits[0].select();
  assert.deepEqual(opened, ['settings:network']);

  const mcpHits = filterCommandPaletteItems(items, 'mcp', 'all');
  assert.equal(mcpHits[0]?.id, 'cap:plugins:mcp');

  const draftHits = filterCommandPaletteItems(items, '性能 草稿', 'all');
  assert.equal(draftHits[0]?.id, 'scratch:d1');

  const boardNumberHits = filterCommandPaletteItems(items, '#12', 'all');
  assert.equal(boardNumberHits[0]?.id, 'board:b1');

  // Child boards become discoverable when searching.
  const childHits = filterCommandPaletteItems(items, '认证子任务', 'all');
  assert.equal(childHits[0]?.id, 'board:b4');

  // Theme dark action is searchable even though not featured in empty overview.
  const darkHits = filterCommandPaletteItems(items, 'dark theme', 'all');
  assert.equal(darkHits[0]?.id, 'action:theme-dark');
});

test('scope filter and scope counts stay consistent for empty and searched states', () => {
  const { items } = sampleItems();

  const emptyCounts = countPaletteScopes(items, '');
  assert.equal(emptyCounts.boards, 3); // excludes child board b4 when not searching
  assert.equal(emptyCounts.projects, 3);
  assert.equal(emptyCounts.settings, 2);
  assert.equal(emptyCounts.spaces, 4); // 1 space + 2 capabilities + 1 draft

  const settingsOnly = filterCommandPaletteItems(items, '', 'settings');
  assert.deepEqual(settingsOnly.map(i => i.id), ['settings:network', 'settings:models']);

  const searchCounts = countPaletteScopes(items, '认证');
  assert.equal(searchCounts.boards, 2); // b1 + child board b4
  assert.equal(searchCounts.all, 2);
});

test('groupPaletteResults collapses settings/capability sub-groups in search mode and keeps flat keyboard indices contiguous', () => {
  const { items } = sampleItems();
  const filtered = filterCommandPaletteItems(items, '设置', 'all');
  const { groups, flat } = groupPaletteResults(filtered, false);
  assert.equal(groups.some(g => g.label === '系统设置'), true);
  assert.equal(flat.length, filtered.length);
  const flatIndices = groups.flatMap(g => g.items.map(entry => entry.flatIndex));
  assert.deepEqual(flatIndices, flat.map((_, i) => i));
});

test('splitMatchSegments merges adjacent/overlapping query tokens cleanly for highlighting', () => {
  assert.deepEqual(splitMatchSegments('网络代理配置', '代理 网络'), [
    { text: '网络代理', match: true },
    { text: '配置', match: false },
  ]);
  assert.deepEqual(splitMatchSegments('网络与代理配置', '代理 网络'), [
    { text: '网络', match: true },
    { text: '与', match: false },
    { text: '代理', match: true },
    { text: '配置', match: false },
  ]);
  assert.deepEqual(splitMatchSegments('MCP工具', 'mcp'), [
    { text: 'MCP', match: true },
    { text: '工具', match: false },
  ]);
  assert.deepEqual(splitMatchSegments('项目空间', ''), [
    { text: '项目空间', match: false },
  ]);
});

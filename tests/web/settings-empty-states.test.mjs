import { artwork } from './helpers/studio-artwork.mjs';
import { Accordion } from './helpers/accordion.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const installedSkillsCss = fs.readFileSync(new URL('../../web/src/features/skills/styles/installed-skills.css', import.meta.url), 'utf8');

const require = createRequire(import.meta.url);
const root = new URL('../../web/src/features/', import.meta.url);

function compile(path, stubs) {
  const source = fs.readFileSync(new URL(path, root), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const context = {
    exports: {},
    require(id) {
      if (id.endsWith('.css')) return {};
      if (id.endsWith('.webp') || id.endsWith('.jpg') || id.endsWith('.png')) return id;
      if (id === './TabIndicator') return { TabIndicator: () => null };
      if (id.endsWith('/ResourceFilter')) return compile('../shared/ui/ResourceFilter.tsx', {});
      if (id.endsWith('/Accordion')) return { Accordion };
      if (id.endsWith('/visual-style')) return { useVisualStyle: () => 'sculpture', readVisualStyle: () => 'sculpture' };
      if (id.endsWith('/PluginStage')) return compile('plugins/PluginStage.tsx', { react: React, '../../shared/ui/InfoHint': { InfoHint: () => null } });
      if (id.endsWith('/SettingsEmptyState')) return compile('../shared/settings/SettingsEmptyState.tsx', {});
      if (id.endsWith('/StudioArtwork')) return artwork;
      if (id in stubs) return stubs[id];
      return require(id);
    },
  };
  vm.runInNewContext(compiled, context);
  return context.exports;
}

const Header = ({ title, meta, actions }) => React.createElement('header', null,
  React.createElement('h1', null, title), meta, actions);
const SafeReact = { ...React, useLayoutEffect: React.useEffect };
const EmptyIcons = {
  ArchiveRestore: () => null, LoaderCircle: () => null, Search: () => null, X: () => null,
  RefreshCw: () => null, Folder: () => null, BarChart3: () => null,
};

test('archive with no sessions hides a useless search and count, leaving one explicit empty state', () => {
  const { ArchivedConversationsSettings } = compile('archives/ArchivedConversationsSettings.tsx', {
    react: SafeReact,
    'lucide-react': require('lucide-react'),
    '../../shared/ui/Select': { Select: () => null },
    '../../shared/ui/ActionMenu': { ActionMenu: () => null },
    '../../shared/ui/LoadingState': { LoadingIndicator: () => null },
    '../../shared/settings/SettingsPageHeader': { SettingsPageHeader: Header },
    '../../shared/settings/SettingsToast': { useSettingsToast: () => () => {} },
    '../../shared/lib/error-text': { errorText: error => String(error) },
    '../../shared/lib/keyboard-navigation': { isComposingKey: () => false },
    '../../shared/lib/workspace-path': require('../../web/src/shared/lib/workspace-path.ts'),
    './archive-filter': require('../../web/src/features/archives/archive-filter.ts'),
  });
  const empty = renderToStaticMarkup(React.createElement(ArchivedConversationsSettings, {
    workspaces: [], onRestore: async () => {}, onDelete: async () => {},
  }));
  assert.doesNotMatch(empty, /archive-search/);
  assert.doesNotMatch(empty, />0 个归档会话</);
  assert.equal((empty.match(/data-scene="archives"/g) || []).length, 1);
  assert.match(empty, /归档的会话会保留在这里，可随时恢复/);

  const populated = renderToStaticMarkup(React.createElement(ArchivedConversationsSettings, {
    workspaces: [{ cwd: '/A', name: 'A', sessions: [{ id: 'a', cwd: '/A', title: 'A', archived: true, updatedAt: 1 }] }],
    onRestore: async () => {}, onDelete: async () => {},
  }));
  assert.match(populated, /archive-search/);
  assert.match(populated, /1 个归档会话/);
});

test('installed skills render one empty state and only populated groups', () => {
  const { InstalledSkills } = compile('skills/InstalledSkills.tsx', {
    '../../shared/files/PathLabel': compile('../shared/files/PathLabel.tsx', {}),
    react: React,
    'lucide-react': require('lucide-react'),
    '../../shared/ui/DetailDialog': { DetailDialog: () => null },
    '../../shared/ui/StatusGlyph': { StatusGlyph: () => null },
    '../../shared/lib/plugin-ownership.ts': {
      isPluginOwnedResource: (skill) => skill?.origin === 'plugin' && Boolean(skill?.ownerPluginId),
      pluginOwnershipBadge: (skill) => (
        skill?.origin === 'plugin' && skill?.ownerPluginId
          ? `插件托管 · ${skill.ownerPluginId}`
          : ''
      ),
      pluginOwnershipLabel: (id) => id || '插件',
    },

    './installed-skill-status': {
      installedSkillStatus: (skill) => ({ label: skill.disableModelInvocation ? '仅显式调用' : '自动发现', canTrust: false }),
    },
  });
  const paths = {
    userStudio: '/skills/user-studio', userAgents: '/skills/user-agents',
    projectStudio: '/skills/project-studio', projectAgents: '/skills/project-agents',
  };
  const render = (skills, errors = []) => renderToStaticMarkup(React.createElement(InstalledSkills, {
    skills, errors, paths, workspaceName: 'A', busy: false,
    onOpen() {}, onTrust() {}, onDelete() {},
  }));
  const empty = render([]);
  assert.doesNotMatch(empty, />0 个</);
  assert.doesNotMatch(empty, /暂无技能/);
  assert.equal((empty.match(/从本地或下方技能源安装技能/g) || []).length, 1);
  const directoryButton = empty.match(/<button[^>]*aria-label="技能目录"[^>]*>.*?<\/button>/)?.[0] ?? '';
  assert.match(directoryButton, /aria-haspopup="dialog"/);
  assert.match(directoryButton, />技能目录</);
  assert.doesNotMatch(empty, /\/skills\/user-studio/);

  const studioSkill = {
    name: '用户技能', description: '说明', path: '/skills/user', scope: 'user', origin: 'studio',
    available: true, trusted: true, trustChanged: false, disableModelInvocation: false,
  };
  const userOnly = render([studioSkill]);
  assert.match(userOnly, /Studio 应用技能/);
  assert.doesNotMatch(userOnly, /默认自动发现/);
  assert.match(userOnly, /data-invocation="auto"/);
  assert.doesNotMatch(userOnly, /class="installed-skill-status">自动发现/);
  assert.doesNotMatch(userOnly, /aria-label="Studio 项目技能"/);
  assert.doesNotMatch(userOnly, /项目技能需审查/);

  const sharedSkills = Array.from({ length: 9 }, (_, index) => ({
    ...studioSkill, origin: 'agents', name: `共享技能 ${index + 1}`, path: `/skills/shared/${index + 1}`,
  }));
  const detailsOf = (html, label) => html.match(new RegExp(`aria-label="${label}"><details([^>]*)>`))?.[1];
  const mixed = render([studioSkill, ...sharedSkills]);
  assert.match(detailsOf(mixed, 'Studio 应用技能'), /\bopen=""/);
  assert.doesNotMatch(detailsOf(mixed, '共享技能'), /\bopen=""/);
  assert.match(detailsOf(render(sharedSkills.slice(0, 8)), '共享技能'), /\bopen=""/);
  assert.match(mixed, /<summary[^>]*>(?:(?!<\/summary>).)*共享技能(?:(?!<\/summary>).)*9 个/);
});

test('installed skill descriptions stay compact until the detail view is opened', () => {
  assert.match(installedSkillsCss, /\.installed-skill-copy p\s*\{[^}]*-webkit-line-clamp: 2;/);
  assert.match(installedSkillsCss, /\.installed-skill-copy p\s*\{[^}]*overflow: hidden;/);
});

test('MCP zero state relies on the primary add action without a redundant zero counter', () => {
  const { McpSettings } = compile('mcp/McpSettings.tsx', {
    react: React,
    'lucide-react': { Cable: () => null, ChevronRight: () => null, Pencil: () => null, Plug: () => null, Plus: () => null, Trash2: () => null },
    '../../shared/ui/StatusGlyph': { StatusGlyph: () => null },

    '../../shared/ui/InfoHint': { InfoHint: ({ label }) => React.createElement('span', null, label) },
    '../../shared/settings/SettingsPageHeader': { SettingsPageHeader: Header },
    './mcp-ownership': require('../../web/src/features/mcp/mcp-ownership.ts'),
    './mcp-status': { mcpConnectionStatus: () => ({ label: '未连接', state: 'disabled' }) },
  });
  const html = renderToStaticMarkup(React.createElement(McpSettings, {
    servers: [], busy: false, onAdd() {}, onOpen() {}, onEdit() {}, onToggle() {}, onDelete() {},
  }));
  assert.match(html, /添加外部工具<\/button>/);
  assert.match(html, /连接第一个 MCP 服务器<\/h2>/);
  assert.doesNotMatch(html, /0 个服务器/);
  assert.doesNotMatch(html, /tool_search|STDIO|OAuth/);
});

test('zero usage hides empty charts and zero-value workbench behind one first-run state', () => {
  const totals = {
    input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: 0, requests: 0,
    activeDays: 0, currentStreak: 0, longestStreak: 0,
  };
  const snapshot = {
    generatedAt: Date.now(), days: 365, sinceDay: '2025-11-07',
    collection: { enabled: true }, allTime: totals, range: totals,
    daily: [], dailyModels: [], filterModels: [], projects: [],
  };
  const resource = { value: snapshot, pending: false, error: null };
  const { UsageSettings } = compile('usage/UsageSettings.tsx', {
    '../../shared/ui/LoadingState': compile('../shared/ui/LoadingState.tsx', {}),
    react: React,
    'lucide-react': EmptyIcons,
    '../../shared/ui/DatePicker': { DatePicker: () => null },
    '../../shared/ui/Select': { Select: () => null },
    '../../shared/ui/InfoHint': { InfoHint: ({ label }) => React.createElement('span', null, label) },
    '../../shared/settings/SettingsPageHeader': { SettingsPageHeader: Header },
    './UsageSparkline': { UsageSparkline: () => null },
    '../models/ProviderIcon': { ProviderIcon: () => null },
    './usage-presentation': {
      ALL_MODELS: 'all', dayFromToday: () => '2026-11-06', dayKey: () => '2026-11-06',
      heatLevel: () => 0, heatmapDates: () => [], heatmapNavigation: () => null,
      modelKey: (provider, model) => `${provider}:${model}`, shareLabel: () => '0%', shareOf: () => 0,
      tokenParts: () => [], usageModelWindow: () => ({ all: true }),
    },
    './use-usage-resource': { useUsageResource: () => resource },
  });
  const html = renderToStaticMarkup(React.createElement(UsageSettings, { active: true }));
  assert.match(html, /data-scene="usage"/);
  assert.match(html, /开始对话后，这里会显示按本地日期汇总的 Token 和请求/);
  assert.doesNotMatch(html, /usage-hero/);
  assert.doesNotMatch(html, /usage-heatmap/);
  assert.doesNotMatch(html, /usage-models-card/);
  assert.doesNotMatch(html, /热力图日期范围/);
  assert.doesNotMatch(html, /这个时间范围内没有模型请求/);
});

test('settings illustrations replace stacked cards without changing compact rows or duplicating accessible names', () => {
  const { SettingsEmptyState } = compile('../shared/settings/SettingsEmptyState.tsx', {});
  for (const scene of ['archives', 'models', 'usage', 'request-events', 'secrets', 'search', 'history', 'downloads']) {
    const variant = scene === 'models' ? 'stage' : 'panel';
    const html = renderToStaticMarkup(React.createElement(SettingsEmptyState, { variant, scene, title: '空状态' }));
    assert.match(html, /<img [^>]*src="[^"]+\.webp"/, scene);
    assert.match(html, /alt="" aria-hidden="true"/);
    assert.doesNotMatch(html, /studio-artwork-paper/);
  }
  const row = renderToStaticMarkup(React.createElement(SettingsEmptyState, {
    variant: 'inline', scene: 'secrets', title: '密码库不可用',
  }));
  assert.match(row, /data-size="glyph"/);
  assert.doesNotMatch(row, /studio-artwork-paper|<img/);
});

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

const require = createRequire(import.meta.url);
function compile(relative, imports = {}) {
  const context = { exports: {}, require: id => id.endsWith('.css') ? {} : id.endsWith('/Accordion') ? { Accordion } : imports[id] ?? require(id) };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(new URL(relative, import.meta.url), 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, context);
  return context.exports;
}

const icon = props => React.createElement('svg', props);
const card = ({ item }) => React.createElement('article', { 'data-extension': item.id }, item.name);
const sectionApi = compile('../../web/src/features/extensions/InstalledExtensionsSection.tsx', {
  '../../shared/ui/DetailDialog': { DetailDialog: () => null },
  '../../shared/settings/SettingsEmptyState': compile('../../web/src/shared/settings/SettingsEmptyState.tsx', {
    '../ui/StudioArtwork': artwork,
  }),
  '../../shared/lib/error-text': { errorText: String },
  '../../shared/ui/LoadingState': { LoadingState: () => null },
  '../../shared/settings/SettingsToast': { useSettingsToast: () => () => {} },
  '../conversation/actions/conversation-extension-order': { moveConversationExtension: () => [] },
  './ExtensionStatusIcon': { ExtensionStatusIcon: icon },
  '../../shared/ui/ResourceFilter': compile('../../web/src/shared/ui/ResourceFilter.tsx', { './TabIndicator': { TabIndicator: () => null } }),
  '../../shared/ui/useReorderMotion': { useReorderMotion: () => ({ ref: null, record() {}, cancel() {} }) },
  './InstalledExtensionCard': { InstalledExtensionCard: card },
});
const displayOrder = { items: [], order: [], saving: false, onSave: async () => {}, onRetry() {} };
const cardApi = compile('../../web/src/features/extensions/InstalledExtensionCard.tsx', {
  './ExtensionStatusIcon': { ExtensionStatusIcon: icon },
  './ExtensionIdentityIcon': compile('../../web/src/features/extensions/ExtensionIdentityIcon.tsx', {
    '../../shared/ui/PackageIcon': compile('../../web/src/shared/ui/PackageIcon.tsx'),
    '../../shared/ui/studio-icons': compile('../../web/src/shared/ui/studio-icons.ts'),
  }),
  './extension-presentation': compile('../../web/src/features/extensions/extension-presentation.ts'),
  '../../shared/lib/plugin-ownership.ts': compile('../../web/src/shared/lib/plugin-ownership.ts'),
  './extension-placement': { configurablePanels: () => [] },
});
const base = {
  id: 'qa.extension',
  name: 'QA 扩展',
  version: '1.0.0',
  scope: 'user',
  tier: 'user',
  source: '/qa',
  enabled: true,
  trusted: true,
  available: true,
  health: 'ready',
  canDisable: true,
  canRemove: true,
  manifest: {
    description: '用户需要快速理解的能力说明。',
    author: 'QA Publisher',
    permissions: ['agent.tools', 'network'],
    runtime: { durableEntry: './index.cjs' },
  },
};

test('user extensions stay visible while built-ins are grouped behind one closed disclosure', () => {
  const items = [
    { ...base, id: 'user', name: '用户扩展' },
    { ...base, id: 'project', name: '项目扩展', scope: 'project', tier: 'project', trusted: false },
    { ...base, id: 'core', name: '核心能力', scope: 'builtin', tier: 'core' },
    { ...base, id: 'system', name: '系统能力', scope: 'builtin', tier: 'system' },
  ];
  const html = renderToStaticMarkup(React.createElement(sectionApi.InstalledExtensionsSection, {
    items,
    displayOrder,
    onOpenDetail() {},
  }));
  assert.ok(html.indexOf('用户扩展') < html.indexOf('<details'));
  assert.ok(html.indexOf('项目扩展') < html.indexOf('<details'));
  assert.match(html, /<details\b[^>]*\bextension-disclosure-card builtin-extension-section\b/);
  assert.doesNotMatch(html, /<details[^>]* open/);
  assert.match(html, /内置扩展/);
  assert.match(html, /class="pi-accordion-badge">2/);
  assert.equal((html.match(/class="builtin-extension-list resource-list"/g) || []).length, 1);
  assert.match(html, /data-extension="core"/);
  assert.match(html, /data-extension="system"/);
  assert.doesNotMatch(html, /列表视图|扩展排列方式/);
});

test('the load-limit notice lists skipped names above the cards and keeps other diagnostics separate', () => {
  const errors = ['user:palette', 'project:notes'].map((id, i) => ({
    id, name: ['色板', '笔记'][i], path: '/qa/' + id, message: '已超过加载上限', code: 'extension-limit', limit: 128,
  }));
  const html = renderToStaticMarkup(React.createElement(sectionApi.InstalledExtensionsSection, {
    items: [base, { ...base, id: 'user:palette', name: '色板', available: false }],
    displayOrder,
    errors: [...errors, { path: '/invalid', message: '清单格式无效' }],
    onOpenDetail() {},
  }));
  assert.match(html, /已安装扩展 <span>3<\/span>/);
  assert.match(html, /128 个扩展的加载上限，2 个未加载/);
  assert.match(html, /色板 <code>user:palette<\/code>/);
  assert.match(html, /笔记 <code>project:notes<\/code>/);
  assert.ok(html.indexOf('2 个未加载') < html.indexOf('<article'));
  assert.match(html, /清单格式无效/);
  assert.doesNotMatch(html, /已超过加载上限/);
});

test('each extension has one keyboard-accessible settings entry and shows its status', () => {
  const builtin = { ...base, scope: 'builtin', tier: 'core', manifest: { ...base.manifest, author: undefined } };
  const html = renderToStaticMarkup(React.createElement(cardApi.InstalledExtensionCard, {
    item: builtin,
    onOpenDetail() {},
  }));
  assert.match(html, /builtin-extension-row/);
  assert.doesNotMatch(html, /Weave 内置|能力模块|v1\.0\.0/);
  assert.match(html, /用户需要快速理解/);
  assert.match(html, /运行中/);
  assert.match(html, /aria-label="打开 QA 扩展 设置" aria-haspopup="dialog"/);
  assert.equal((html.match(/<button/g) || []).length, 1);
  assert.doesNotMatch(html, /role="switch"|卸载/);
});

test('an empty extension list still has one ordinary empty state', () => {
  const html = renderToStaticMarkup(React.createElement(sectionApi.InstalledExtensionsSection, {
    items: [],
    displayOrder,
    onOpenDetail() {},
  }));
  assert.match(html, /已安装/);
  assert.match(html, /从插件目录或本地添加扩展/);
  assert.doesNotMatch(html, /builtin-extension-section/);
});

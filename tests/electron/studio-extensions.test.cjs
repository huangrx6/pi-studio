const { after, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { installElectronSafeStorage } = require('./helpers/electron-safe-storage.cjs');

const userRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-user-extensions-'));
// Studio 数据目录现在独立于 Electron userData：测试同样要把它指向临时目录。
process.env.PI_STUDIO_USER_DATA = userRoot;
process.env.PI_STUDIO_DB = path.join(userRoot, 'studio.sqlite');
installElectronSafeStorage({ after });
const originalLoad = Module._load;
Module._load = function loadWithElectronStub(request, parent, isMain) {
  if (request === 'electron') {
    return { app: { getPath: () => userRoot } };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const studioExtensions = require('../../electron/main/domains/extensions/studio-extensions.cjs');
Module._load = originalLoad;

const {
  assertSymlinkTreeContained,
  composerCommandsFromSnapshot,
  dependencyGraph,
  dependencyOrder,
  ensureStudioExtensionIntegrity,
  extensionHealthForRows,
  importStudioExtension,
  loadRuntimeExtension,
  managementState,
  normalizeCommandResult,
  normalizeManifest,
  scanStudioExtensions,
  setStudioExtensionTrusted,
  syncStudioExtensions,
  toolConflictDiagnostics,
} = studioExtensions;
const { openChildConversation } = require('../../electron/main/domains/subagents/index.cjs');

after(() => fs.rmSync(userRoot, { recursive: true, force: true }));

function manifest(overrides = {}) {
  return {
    format: 1,
    id: 'demo.extension',
    name: 'Demo',
    version: '1.0.0',
    permissions: [],
    runtime: { durableEntry: '' },
    contributes: {},
    ...overrides,
  };
}

function writeEntry(directory, source) {
  fs.writeFileSync(path.join(directory, 'extension.mjs'), source);
}

function runtimeRow(directory, contributionCommands, manifestId = 'demo.extension') {
  const source = path.join(directory, 'pi-studio.extension.json');
  fs.writeFileSync(source, JSON.stringify(manifest({ id: manifestId, permissions: ['ui.commands'], runtime: { durableEntry: 'extension.mjs' } })));
  if (!fs.lstatSync(path.join(directory, 'extension.mjs')).isSymbolicLink()) {
    const { validateExtensionDirectory } = require('../../electron/main/domains/extensions/extension-package.cjs');
    const { getStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
    const { treeSha256 } = validateExtensionDirectory(directory, { requirePublisher: false });
    getStudioDatabase().recordExtensionTrust('user:' + manifestId, source, treeSha256, 'settings');
  }
  return {
    trusted: true,
    id: 'user:' + manifestId,
    scope: 'user',
    source: path.join(directory, 'pi-studio.extension.json'),
    updatedAt: 1,
    manifest: {
      id: manifestId,
      permissions: ['agent.tools', 'ui.commands'],
      runtime: { durableEntry: 'extension.mjs' },
      contributes: {
        commands: contributionCommands,
      },
    },
  };
}

test('manifest rejects duplicate contribution identities within one extension', () => {
  const cases = [
    {
      name: 'tools',
      permissions: ['agent.tools'],
      runtime: { durableEntry: './extension.mjs' },
      contributes: { tools: [{ name: 'search' }, { name: 'search' }] },
      message: /tools 贡献重复：search/,
    },
    {
      name: 'commands',
      permissions: ['ui.commands'],
      contributes: {
        commands: [
          { id: 'open', title: 'Open', action: { kind: 'openSettings' } },
          { id: 'open', title: 'Open again', action: { kind: 'openSettings' } },
        ],
      },
      message: /commands 贡献重复：open/,
    },
    {
      name: 'panels',
      permissions: ['ui.panels'],
      contributes: {
        panels: [
          { id: 'main', title: 'Main', slot: 'tool.view', content: [] },
          { id: 'main', title: 'Main again', slot: 'tool.view', content: [] },
        ],
      },
      message: /panels 贡献重复：main/,
    },
    {
      name: 'settings',
      permissions: ['ui.settings'],
      contributes: {
        settings: [
          { id: 'prefs', title: 'Prefs', content: [] },
          { id: 'prefs', title: 'Prefs again', content: [] },
        ],
      },
      message: /settings 贡献重复：prefs/,
    },
    {
      name: 'composer',
      permissions: ['ui.commands'],
      contributes: {
        commands: [
          { id: 'run', title: 'Run', action: { kind: 'openSettings' } },
        ],
        composer: [
          { id: 'run-action', title: 'Run', action: 'run' },
          { id: 'run-action', title: 'Run again', action: 'run' },
        ],
      },
      message: /composer 贡献重复：run-action/,
    },
  ];

  for (const item of cases) {
    assert.throws(
      () => normalizeManifest(manifest({
        permissions: item.permissions,
        runtime: item.runtime || { durableEntry: '' },
        contributes: item.contributes,
      }), '/tmp/demo', 'user'),
      item.message,
      item.name,
    );
  }
});

test('manifest rejects unknown contribution, action and non-builtin tier fields', () => {
  assert.throws(() => normalizeManifest(manifest({
    tier: 'core',
  }), '/tmp/demo', 'user'), /只有内置扩展可以声明 tier/);

  assert.throws(() => normalizeManifest(manifest({
    permissions: ['ui.commands'],
    contributes: {
      commands: [{
        id: 'open',
        title: 'Open',
        action: { kind: 'openSettings', panel: 'extensions' },
        style: 'color: red',
      }],
    },
  }), '/tmp/demo', 'user'), /commands\[0\].*未知字段：style/);

  assert.throws(() => normalizeManifest(manifest({
    permissions: ['ui.commands'],
    contributes: {
      commands: [{
        id: 'open',
        title: 'Open',
        action: {
          kind: 'openSettings',
          panel: 'extensions',
          onClick: 'alert(1)',
        },
      }],
    },
  }), '/tmp/demo', 'user'), /UI action.*未知字段：onClick/);
});

test('manifest rejects contribution ids reused across UI contribution kinds', () => {
  assert.throws(() => normalizeManifest(manifest({
    permissions: ['ui.commands', 'ui.panels'],
    contributes: {
      commands: [{ id: 'inspect', title: 'Inspect', action: { kind: 'openSettings' } }],
      panels: [{ id: 'inspect', title: 'Inspect panel', slot: 'tool.view', content: [] }],
    },
  }), '/tmp/demo', 'user'), /贡献 ID 跨类型重复：inspect/);
});

test('manifest reports invalid UI contributions instead of silently dropping them', () => {
  assert.throws(() => normalizeManifest(manifest({
    permissions: ['ui.panels'],
    contributes: {
      panels: [{ id: 'floating', title: 'Floating', slot: 'made.up', content: [] }],
    },
  }), '/tmp/demo', 'user'), /panels\[0\] 未知 slot：made\.up/);

  assert.throws(() => normalizeManifest(manifest({
    permissions: ['ui.commands'],
    contributes: {
      commands: [{
        id: 'unsafe',
        title: 'Unsafe',
        action: { kind: 'runJavaScript', source: 'alert(1)' },
      }],
    },
  }), '/tmp/demo', 'user'), /commands\[0\] action 无效/);

  assert.throws(() => normalizeManifest(manifest({
    contributes: { typo: [] },
  }), '/tmp/demo', 'user'), /未知 contribution 类型：typo/);

  assert.throws(() => normalizeManifest(manifest({
    permissions: ['ui.settings'],
    contributes: {
      settings: [{
        id: 'broken',
        title: 'Broken content',
        content: [{ kind: 'html', text: '<script />' }],
      }],
    },
  }), '/tmp/demo', 'user'), /UI list\.items\[0\]\.kind 不支持 kind html/);

  assert.throws(() => normalizeManifest(manifest({
    permissions: ['ui.commands'],
    contributes: {
      commands: [{
        id: 'typo-page',
        title: 'Typo page',
        action: { kind: 'openSettings', panel: 'modelz' },
      }],
    },
  }), '/tmp/demo', 'user'), /openSettings\.panel 无效：modelz/);

  assert.throws(() => normalizeManifest(manifest({
    permissions: ['ui.commands'],
    contributes: {
      commands: [{
        id: 'bad-icon',
        title: 'Bad icon',
        icon: '<svg>',
        action: { kind: 'openSettings' },
      }],
    },
  }), '/tmp/demo', 'user'), /commands\[0\]\.icon 无效/);

  assert.throws(() => normalizeManifest(manifest({
    permissions: ['ui.settings'],
    contributes: {
      settings: [{
        id: 'partial-list',
        title: 'Partial list',
        content: [{
          kind: 'list',
          items: [{ text: 'valid' }, { text: '' }],
        }],
      }],
    },
  }), '/tmp/demo', 'user'), /UI list\.items\[0\]\.items\[1\]\.text 不能为空/);
});

test('manifest canonicalizes external HTTP URLs and rejects unsafe schemes or credentials', () => {
  const normalized = normalizeManifest(manifest({
    permissions: ['ui.commands'],
    contributes: {
      commands: [{
        id: 'docs',
        title: 'Docs',
        action: { kind: 'openUrl', url: '  https://example.com/docs?q=pi  ' },
      }],
    },
  }), '/tmp/demo', 'user');
  assert.equal(
    normalized.contributes.commands[0].action.url,
    'https://example.com/docs?q=pi',
  );

  for (const url of [
    'javascript:alert(1)',
    'file:///tmp/secret',
    'https://user:secret@example.com/',
    'https://example.com/\nnext',
  ]) {
    assert.throws(() => normalizeManifest(manifest({
      permissions: ['ui.commands'],
      contributes: {
        commands: [{
          id: 'unsafe',
          title: 'Unsafe URL',
          action: { kind: 'openUrl', url },
        }],
      },
    }), '/tmp/demo', 'user'));
  }
});

test('manifest UI actions stay inside the declaring extension and required permissions', () => {
  assert.throws(() => normalizeManifest(manifest({
    permissions: ['ui.commands', 'ui.panels'],
    contributes: {
      commands: [{ id: 'known', title: 'Known', action: { kind: 'openSettings' } }],
      panels: [{
        id: 'main',
        title: 'Main',
        slot: 'tool.view',
        content: [{
          kind: 'actions',
          buttons: [{
            id: 'other-command',
            label: 'Other',
            action: { kind: 'runCommand', commandId: 'user:other/run' },
          }],
        }],
      }],
    },
  }), '/tmp/demo', 'user'), /action 无效/);

  assert.throws(() => normalizeManifest(manifest({
    permissions: ['ui.commands', 'ui.panels'],
    contributes: {
      commands: [{ id: 'known', title: 'Known', action: { kind: 'openSettings' } }],
      panels: [{
        id: 'main',
        title: 'Main',
        slot: 'tool.view',
        content: [{
          kind: 'actions',
          buttons: [{
            id: 'other-panel',
            label: 'Other',
            action: { kind: 'openPanel', panelId: 'user:other/detail' },
          }],
        }],
      }],
    },
  }), '/tmp/demo', 'user'), /action 无效/);

  assert.throws(() => normalizeManifest(manifest({
    permissions: ['ui.panels'],
    contributes: {
      panels: [{
        id: 'main',
        title: 'Main',
        slot: 'tool.view',
        content: [{
          kind: 'actions',
          buttons: [{
            id: 'run-without-permission',
            label: 'Run',
            action: { kind: 'runCommand', commandId: 'main' },
          }],
        }],
      }],
    },
  }), '/tmp/demo', 'user'), /runCommand action 需要 ui\.commands 权限/);

  assert.throws(() => normalizeManifest(manifest({
    permissions: ['ui.commands'],
    runtime: { durableEntry: './extension.mjs' },
    contributes: {
      commands: [
        { id: 'delegated', title: 'Delegated' },
        {
          id: 'static-action',
          title: 'Static action',
          action: { kind: 'openSettings' },
        },
        {
          id: 'loop',
          title: 'Loop',
          action: { kind: 'runCommand', commandId: 'static-action' },
        },
      ],
    },
  }), '/tmp/demo', 'user'), /只能调用带 runtime handler 的命令/);
});

test('composer must reference a command declared by the same extension', () => {
  assert.throws(() => normalizeManifest(manifest({
    permissions: ['ui.commands'],
    contributes: {
      commands: [{ id: 'known', title: 'Known', action: { kind: 'openSettings' } }],
      composer: [{ id: 'unknown-action', title: 'Unknown', action: 'missing' }],
    },
  }), '/tmp/demo', 'user'), /引用了未声明的 command：missing/);
});

test('a command-only runtime may declare ui.commands without agent permissions', () => {
  const normalized = normalizeManifest(manifest({
    permissions: ['ui.commands'],
    runtime: { durableEntry: './extension.mjs' },
    contributes: {
      commands: [{ id: 'hello', title: 'Hello' }],
    },
  }), '/tmp/demo', 'user');
  assert.equal(normalized.runtime.durableEntry, './extension.mjs');
  assert.deepEqual(normalized.permissions, ['ui.commands']);
});

test('workbench and composer summaries use separate layouts', () => {
  const normalized = normalizeManifest(manifest({
    permissions: ['ui.panels'],
    contributes: {
      panels: [
        {
          id: 'detail',
          title: '详情',
          slot: 'tool.view',
          content: [{
            kind: 'metricGrid',
            metrics: [{
              id: 'weekly',
              label: '本周',
              value: 11,
              unit: '%',
            }],
          }],
        },
        {
          id: 'footer',
          title: '摘要',
          slot: 'composer.below',
          content: [
            { kind: 'text', text: '额度 11%' },
            { kind: 'badge', label: '正常', tone: 'success' },
          ],
        },
      ],
    },
  }), '/tmp/demo', 'user');

  assert.deepEqual(
    normalized.contributes.panels.map((panel) => panel.slot),
    ['tool.view', 'composer.below'],
  );
  assert.equal(normalized.contributes.panels[0].content[0].kind, 'metricGrid');
  assert.equal(normalized.contributes.panels[1].content.length, 2);

  for (const content of [
    [{ kind: 'heading', text: '完整详情' }],
    [{ kind: 'list', items: [{ text: '第一项' }] }],
    [{ kind: 'metricGrid', metrics: [{ id: 'x', label: 'X', value: 1 }] }],
    [{
      kind: 'actions',
      buttons: [{
        id: 'refresh',
        label: '刷新',
        action: { kind: 'openSettings', panel: 'extensions' },
      }],
    }],
  ]) {
    assert.throws(() => normalizeManifest(manifest({
      permissions: ['ui.panels'],
      contributes: {
        panels: [{
          id: 'footer',
          title: '摘要',
          slot: 'composer.below',
          content,
        }],
      },
    }), '/tmp/demo', 'user'), /composer\.below 不支持/);
  }

  assert.throws(() => normalizeManifest(manifest({
    permissions: ['ui.panels'],
    contributes: {
      panels: [{
        id: 'footer',
        title: '摘要',
        slot: 'composer.below',
        content: [
          { kind: 'text', text: '一' },
          { kind: 'text', text: '二' },
          { kind: 'text', text: '三' },
        ],
      }],
    },
  }), '/tmp/demo', 'user'), /最多声明两个单行摘要/);
});

test('removed UI slots are rejected for every scope', () => {
  for (const scope of ['user', 'project', 'builtin']) {
    for (const slot of ['conversation.detail', 'conversation.footer', 'composer.before', 'status.bar',
      'workspace.sidebar', 'conversation.header', 'settings.panel']) {
      assert.throws(() => normalizeManifest(manifest({
        ...(scope === 'builtin' ? { tier: 'optional' } : {}),
        permissions: ['ui.panels'],
        contributes: { panels: [{ id: 'old', title: '旧位置', slot, content: [{ kind: 'text', text: 'x' }] }] },
      }), '/tmp/demo', scope), error => error.message.includes(`未知 slot：${slot}`));
    }
  }
});

test('status.chip points at its own detail panel and accepts a visibility window', () => {
  const normalized = normalizeManifest(manifest({
    permissions: ['ui.panels'],
    contributes: {
      panels: [
        {
          id: 'detail',
          title: '详情',
          slot: 'tool.view',
          content: [{ kind: 'text', text: '完整内容' }],
        },
        {
          id: 'chip',
          title: '摘要',
          slot: 'status.chip',
          icon: 'activity',
          color: 'info',
          details: 'detail',
          content: [{ kind: 'text', text: '额度 11%' }],
        },
        {
          id: 'footer',
          title: '底部',
          slot: 'composer.below',
          visibility: 'while-active',
          content: [{ kind: 'text', text: '生成中' }],
        },
      ],
    },
  }), '/tmp/demo', 'user');

  const [detail, chip, footer] = normalized.contributes.panels;
  assert.equal(detail.slot, 'tool.view');
  assert.equal(chip.slot, 'status.chip');
  assert.equal(chip.details, 'detail');
  assert.equal(chip.icon, 'activity');
  assert.equal(chip.color, 'info');
  assert.throws(() => normalizeManifest(manifest({
    permissions: ['ui.panels'], contributes: { panels: [{
      id: 'chip-bad-color', title: '状态', slot: 'status.chip', color: '#ffcc00', details: 'detail', content: [{ kind: 'text', text: 'x' }],
    }, {
      id: 'detail', title: '详情', slot: 'tool.view', content: [{ kind: 'text', text: 'd' }],
    }] },
  }), '/tmp/demo', 'user'), /color/);
  assert.equal(chip.visibility, undefined, 'chip defaults to always visible');
  assert.equal(footer.visibility, 'while-active');

  // details 必须指向同一份 manifest 里的详情面板
  assert.throws(() => normalizeManifest(manifest({
    permissions: ['ui.panels'],
    contributes: {
      panels: [{
        id: 'chip',
        title: '摘要',
        slot: 'status.chip',
        details: 'missing-detail',
        content: [{ kind: 'text', text: 'x' }],
      }],
    },
  }), '/tmp/demo', 'user'), /details 必须指向本扩展的详情视图/);

  // chip 只收单行摘要，最多两块
  assert.throws(() => normalizeManifest(manifest({
    permissions: ['ui.panels'],
    contributes: {
      panels: [{
        id: 'chip',
        title: '摘要',
        slot: 'status.chip',
        content: [{ kind: 'list', items: [{ text: '第一项' }] }],
      }],
    },
  }), '/tmp/demo', 'user'), /status\.chip 不支持/);

  assert.throws(() => normalizeManifest(manifest({
    permissions: ['ui.panels'],
    contributes: {
      panels: [{
        id: 'chip',
        title: '摘要',
        slot: 'status.chip',
        content: [
          { kind: 'text', text: '一' },
          { kind: 'text', text: '二' },
          { kind: 'text', text: '三' },
        ],
      }],
    },
  }), '/tmp/demo', 'user'), /status\.chip 最多声明两个单行摘要 block/);

  // visibility 只适用于摘要
  assert.throws(() => normalizeManifest(manifest({
    permissions: ['ui.panels'],
    contributes: {
      panels: [{
        id: 'detail',
        title: '详情',
        slot: 'tool.view',
        visibility: 'while-active',
        content: [{ kind: 'text', text: 'x' }],
      }],
    },
  }), '/tmp/demo', 'user'), /只有状态栏或输入框摘要可以声明 visibility/);

  assert.throws(() => normalizeManifest(manifest({
    permissions: ['ui.panels'],
    contributes: {
      panels: [{
        id: 'footer',
        title: '底部',
        slot: 'composer.below',
        visibility: 'sometimes',
        content: [{ kind: 'text', text: 'x' }],
      }],
    },
  }), '/tmp/demo', 'user'), /visibility 无效/);
});

test('live data sources require ui.data, a runtime entry and same-extension dataViews', () => {
  const normalized = normalizeManifest(manifest({
    permissions: ['ui.panels', 'ui.data'],
    runtime: { durableEntry: './extension.mjs' },
    contributes: {
      dataSources: [{ id: 'live', title: 'Live data' }],
      panels: [{
        id: 'metrics',
        title: 'Metrics',
        slot: 'composer.below',
        content: [{
          kind: 'dataView',
          sourceId: 'user:demo.extension/live',
          fallback: [{ kind: 'text', text: 'Waiting' }],
        }],
      }],
    },
  }), '/tmp/demo', 'user');
  assert.deepEqual(normalized.contributes.dataSources, [{
    id: 'live',
    title: 'Live data',
    description: '',
  }]);
  assert.equal(
    normalized.contributes.panels[0].content[0].sourceId,
    'user:demo.extension/live',
  );

  assert.throws(() => normalizeManifest(manifest({
    permissions: ['ui.panels', 'ui.data'],
    contributes: {
      dataSources: [{ id: 'live', title: 'Live data' }],
      panels: [{
        id: 'metrics',
        title: 'Metrics',
        slot: 'composer.below',
        content: [{ kind: 'dataView', sourceId: 'user:demo.extension/live' }],
      }],
    },
  }), '/tmp/demo', 'user'), /dataSources contribution 需要 runtime\.durableEntry/);

  assert.throws(() => normalizeManifest(manifest({
    runtime: { durableEntry: './extension.mjs' },
    contributes: {
      dataSources: [{ id: 'live', title: 'Live data' }],
    },
  }), '/tmp/demo', 'user'), /dataSources contribution 需要 ui\.data 权限/);

  assert.throws(() => normalizeManifest(manifest({
    permissions: ['ui.data'],
    runtime: { durableEntry: './extension.mjs' },
  }), '/tmp/demo', 'user'), /声明 ui\.data 权限时必须提供 contributes\.dataSources/);

  assert.throws(() => normalizeManifest(manifest({
    permissions: ['ui.panels', 'ui.data'],
    runtime: { durableEntry: './extension.mjs' },
    contributes: {
      dataSources: [{ id: 'live', title: 'Live data' }],
      panels: [{
        id: 'metrics',
        title: 'Metrics',
        slot: 'composer.below',
        content: [{ kind: 'dataView', sourceId: 'user:other/live' }],
      }],
    },
  }), '/tmp/demo', 'user'), /dataView 引用了未声明或跨扩展的数据源/);
});

test('project extensions are reported as untrusted by default', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-project-extensions-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const directory = path.join(cwd, '.pi-studio', 'extensions', 'demo.extension');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(
    path.join(directory, 'pi-studio.extension.json'),
    JSON.stringify(manifest()),
  );

  const snapshot = scanStudioExtensions(cwd);
  assert.equal(snapshot.errors.length, 0);
  assert.equal(snapshot.manifests.length, 1);
  assert.equal(snapshot.manifests[0].scope, 'project');
  assert.equal(snapshot.manifests[0].trustedDefault, false);
});

test('settings report every skipped extension by its display name after the first 128', async (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-extension-limit-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  function addExtension(number) {
    const id = 'sample-' + String(number).padStart(3, '0');
    const dir = path.join(cwd, '.pi-studio', 'extensions', id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'pi-studio.extension.json'), JSON.stringify(manifest({ id, name: '测试扩展 ' + number })));
  }
  for (let number = 1; number <= 128; number++) addExtension(number);
  const atLimit = scanStudioExtensions(cwd);
  assert.equal(atLimit.manifests.length, 128);
  assert.deepEqual(atLimit.errors, []);

  addExtension(129);
  const runtime = { registry: { install() {}, uninstall() {} } };
  const snapshot = await studioExtensions.reloadStudioExtensions(runtime, cwd);
  assert.deepEqual(snapshot.errors.filter(error => error.code === 'extension-limit')
    .map(error => [error.id, error.name, error.limit]), [['project:sample-129', '测试扩展 129', 128]]);
  assert.equal(snapshot.extensions.some(row => row.id === 'project:sample-129'), false);
  addExtension(130);
  assert.deepEqual(scanStudioExtensions(cwd).errors.map(error => error.name), ['测试扩展 129', '测试扩展 130']);
});

test('an extension with only ui.settings contributes its own settings without a workbench panel', (t) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-settings-panel-'));
  const directory = path.join(userRoot, 'extensions', 'settings-only');
  fs.mkdirSync(directory, { recursive: true });
  const id = 'user:settings-only';
  t.after(() => {
    require('../../electron/main/core/studio-db.cjs').getStudioDatabase().removeExtension(id);
    fs.rmSync(directory, { recursive: true, force: true });
    fs.rmSync(workspace, { recursive: true, force: true });
  });
  fs.writeFileSync(path.join(directory, 'pi-studio.extension.json'), JSON.stringify(manifest({
    id: 'settings-only',
    permissions: ['ui.settings'],
    contributes: {
      settings: [{ id: 'preferences', title: '扩展偏好', content: [{ kind: 'text', text: '自定义设置' }] }],
    },
  })));
  syncStudioExtensions(workspace);
  const items = studioExtensions.extensionUiSnapshot().items.filter(item => item.extensionId === id);
  assert.deepEqual(items.map(item => [item.id, item.slot]), [[`${id}/preferences`, 'settings.panel']]);
});

test('project extension trust is invalidated when code changes without a version bump', (t) => {
  const { getStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-project-trust-'));
  const directory = path.join(cwd, '.pi-studio', 'extensions', 'trust-fingerprint');
  const id = 'project:trust-fingerprint';
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(
    path.join(directory, 'pi-studio.extension.json'),
    JSON.stringify(manifest({
      id: 'trust-fingerprint',
    })),
  );
  fs.writeFileSync(path.join(directory, 'extension.mjs'), 'export const version = 1;\n');
  t.after(() => {
    getStudioDatabase().removeExtension(id);
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  const initial = syncStudioExtensions(cwd).rows.find((row) => row.id === id);
  assert.equal(initial.trusted, false);
  assert.match(initial.contentHash, /^[a-f0-9]{64}$/);

  const trusted = setStudioExtensionTrusted(id, true, cwd, () => true);
  assert.equal(trusted.trusted, true);
  assert.equal(trusted.contentHash, initial.contentHash);
  assert.equal(syncStudioExtensions(cwd).rows.find((row) => row.id === id).trusted, true);

  fs.writeFileSync(path.join(directory, 'extension.mjs'), 'export const version = 2;\n');
  const changed = syncStudioExtensions(cwd).rows.find((row) => row.id === id);
  assert.equal(changed.trusted, false);
  assert.notEqual(changed.contentHash, initial.contentHash);
});

test('upgrading an installed side panel preserves its package digest and exposes its tool view', async t => {
  const { getStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
  const { validateExtensionDirectory } = require('../../electron/main/domains/extensions/extension-package.cjs');
  const db = getStudioDatabase();
  const pluginId = 'test.legacy-board';
  const id = 'user:' + pluginId;
  const directory = fs.mkdtempSync(path.join(userRoot, 'legacy-board-'));
  const source = path.join(directory, 'pi-studio.extension.json');
  const view = { entry: 'ui/index.html', sourceId: 'live', scope: 'global' };
  const panel = { id: 'board', title: 'Board', slot: 'tool.view', view };
  const raw = manifest({ id: pluginId, publisher: 'Test', permissions: ['ui.panels', 'ui.data'],
    runtime: { durableEntry: 'extension.mjs' },
    contributes: { panels: [panel], dataSources: [{ id: 'live', title: 'Board data' }] } });
  const normalized = normalizeManifest(raw, directory, 'user');
  const oldPanel = { ...panel, slot: 'panel.side', view: { ...view, fullscreen: true } };
  raw.contributes.panels = [oldPanel];
  const bytes = JSON.stringify(raw);
  fs.mkdirSync(path.join(directory, 'ui'));
  fs.writeFileSync(path.join(directory, 'ui/index.html'), '<!doctype html><title>Board</title>');
  fs.writeFileSync(source, bytes);
  writeEntry(directory, 'export const dataSources = { live: { read: () => ({ viewData: [] }) } };');
  assert.throws(() => validateExtensionDirectory(directory), /未知 slot/);
  const { treeSha256 } = validateExtensionDirectory(directory, { normalizeManifest: () => normalized });
  normalized.contributes.panels = [{ ...normalized.contributes.panels[0], ...oldPanel, slots: ['panel.side'] }];
  db.upsertPlugin({ id: pluginId, name: 'Board', version: raw.version, provides: { extension: { panels: [oldPanel] } } });
  db.upsertExtension({ id, name: 'Board', version: raw.version, scope: 'user', source, manifest: normalized,
    ownerPluginId: pluginId, origin: 'plugin', managed: true, enabled: true, trusted: true, contentHash: treeSha256 });
  t.after(async () => {
    await studioExtensions.uninstallStudioExtensions();
    db.removeExtension(id);
    db.removePlugin(pluginId);
  });

  db.recordExtensionTrust(id, source, treeSha256, 'install');
  db.migrate(32);
  assert.equal(db.getPlugin(pluginId).provides.extension.panels[0].slot, 'tool.view');
  assert.equal(db.getExtension(id).contentHash, treeSha256);
  assert.equal(fs.readFileSync(source, 'utf8'), bytes);
  const runtime = { registry: { install() {}, uninstall() {} }, builtinExtensions: new Map() };
  await studioExtensions.reloadStudioExtensions(runtime, '');
  const snapshot = studioExtensions.extensionUiSnapshot();
  assert.deepEqual(snapshot.errors.filter(error => error.id === id), []);
  const item = snapshot.items.find(item => item.extensionId === id);
  assert.equal(item.slot, 'tool.view');
  assert.deepEqual(item.slots, ['tool.view']);
  assert.equal(item.view.scope, 'global');
  assert.equal(Object.hasOwn(item.view, 'fullscreen'), false);

  fs.appendFileSync(source, '\n');
  await ensureStudioExtensionIntegrity(runtime, '');
  const changed = studioExtensions.extensionUiSnapshot();
  assert.match(changed.errors.find(error => error.id === id)?.message, /摘要|代码已改变/);
  assert.equal(changed.items.some(item => item.extensionId === id), false);
});

test('submission-time integrity verification unloads changed project extensions and dependents once', async (t) => {
  const { getStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-project-runtime-integrity-'));
  const root = path.join(cwd, '.pi-studio', 'extensions');
  const baseDirectory = path.join(root, 'runtime-base');
  const consumerDirectory = path.join(root, 'runtime-consumer');
  const baseId = 'project:runtime-base';
  const consumerId = 'project:runtime-consumer';
  fs.mkdirSync(baseDirectory, { recursive: true });
  fs.mkdirSync(consumerDirectory, { recursive: true });
  fs.writeFileSync(
    path.join(baseDirectory, 'pi-studio.extension.json'),
    JSON.stringify(manifest({
      id: 'runtime-base',
      name: 'Runtime Base',
      permissions: ['agent.tools'],
      runtime: { durableEntry: 'extension.mjs' },
    })),
  );
  fs.writeFileSync(
    path.join(baseDirectory, 'extension.mjs'),
    "export const durableExtension = { name: 'runtime-base', tools: [] };\n",
  );
  fs.writeFileSync(
    path.join(consumerDirectory, 'pi-studio.extension.json'),
    JSON.stringify(manifest({
      id: 'runtime-consumer',
      name: 'Runtime Consumer',
      permissions: ['agent.tools'],
      requires: [baseId],
      runtime: { durableEntry: 'extension.mjs' },
    })),
  );
  fs.writeFileSync(
    path.join(consumerDirectory, 'extension.mjs'),
    "export const durableExtension = { name: 'runtime-consumer', tools: [] };\n",
  );

  const installed = new Map();
  const runtime = {
    registry: {
      install(extension) {
        installed.set(extension.name, extension);
      },
      uninstall(extension) {
        installed.delete(extension.name);
      },
    },
    builtinExtensions: new Map(),
  };
  t.after(async () => {
    await studioExtensions.uninstallStudioExtensions();
    getStudioDatabase().removeExtension(baseId);
    getStudioDatabase().removeExtension(consumerId);
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  syncStudioExtensions(cwd);
  setStudioExtensionTrusted(baseId, true, cwd, () => true);
  setStudioExtensionTrusted(consumerId, true, cwd, () => true);
  await studioExtensions.reloadStudioExtensions(runtime, cwd);
  assert.deepEqual(
    [...installed.keys()].sort(),
    ['studio-extension:project:runtime-base', 'studio-extension:project:runtime-consumer'],
  );
  assert.equal(studioExtensions.availableExtensionRow(consumerId)?.id, consumerId);

  fs.writeFileSync(
    path.join(baseDirectory, 'extension.mjs'),
    "export const durableExtension = { name: 'runtime-base', tools: [], version: 2 };\n",
  );
  const results = await Promise.all([
    ensureStudioExtensionIntegrity(runtime, cwd),
    ensureStudioExtensionIntegrity(runtime, cwd),
  ]);
  assert.equal(results.filter((item) => item.reloaded).length, 1);
  assert.equal(installed.size, 0);
  assert.equal(getStudioDatabase().getExtension(baseId).trusted, false);
  const snapshot = studioExtensions.extensionHostSnapshot();
  const consumer = snapshot.extensions.find((item) => item.id === consumerId);
  assert.equal(consumer.available, false);
  assert.deepEqual(consumer.untrustedDependencies, [baseId]);
  assert.equal(studioExtensions.availableExtensionRow(baseId), undefined);
  assert.equal(studioExtensions.availableExtensionRow(consumerId), undefined);
});

test('submission-time integrity verification rejects tampered managed project code', async (t) => {
  const { getStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-managed-integrity-'));
  const source = path.join(cwd, 'source-package');
  const extensionId = 'managed.integrity';
  const stableId = `project:${extensionId}`;
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(
    path.join(source, 'pi-studio.extension.json'),
    JSON.stringify(manifest({
      id: extensionId,
      name: 'Managed Integrity',
      publisher: 'pi-studio-tests',
      permissions: ['agent.tools'],
      runtime: { durableEntry: 'extension.mjs' },
    })),
  );
  fs.writeFileSync(
    path.join(source, 'extension.mjs'),
    "export const durableExtension = { name: 'managed-integrity', tools: [] };\n",
  );

  const installs = studioExtensions.extensionDistributionService();
  const preview = await installs.prepare(source, { scope: 'project', cwd });
  const installed = await installs.installPrepared(preview.token, {
    confirmExecution: () => true,
    scope: 'project',
    cwd,
    acceptedPermissions: ['agent.tools'],
  });
  const registryItems = new Map();
  const runtime = {
    registry: {
      install(extension) {
        registryItems.set(extension.name, extension);
      },
      uninstall(extension) {
        registryItems.delete(extension.name);
      },
    },
    builtinExtensions: new Map(),
  };
  t.after(async () => {
    await studioExtensions.uninstallStudioExtensions();
    try {
      await installs.uninstall(extensionId, {
        scope: 'project',
        cwd,
        preserveData: false,
        force: true,
      });
    } finally {
      getStudioDatabase().removeExtension(stableId);
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  const synced = syncStudioExtensions(cwd);
  assert.deepEqual(synced.errors, []);
  assert.ok(synced.rows.some((row) => row.id === stableId));
  setStudioExtensionTrusted(stableId, true, cwd, () => true);
  await studioExtensions.reloadStudioExtensions(runtime, cwd);
  assert.equal(registryItems.size, 1);

  fs.appendFileSync(
    path.join(installed.activeCodePath, 'extension.mjs'),
    '\nexport const tampered = true;\n',
  );
  const result = await ensureStudioExtensionIntegrity(runtime, cwd);
  assert.equal(result.reloaded, true);
  assert.equal(registryItems.size, 0);
  assert.equal(getStudioDatabase().getExtension(stableId).trusted, false);
  const snapshot = studioExtensions.extensionHostSnapshot();
  assert.equal(snapshot.extensions.find((item) => item.id === stableId).available, false);
  assert.ok(
    snapshot.errors.some((error) => (
      error.id === stableId && /长度|摘要|SHA-256/.test(error.message)
    )),
    JSON.stringify(snapshot.errors),
  );
});

test('module exports can keep command handlers outside the Durable extension', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-extension-entry-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  writeEntry(directory, `
    export const durableExtension = { name: 'demo', tools: [], commands: { stray: () => 'stray' } };
    export const commands = new Map([['hello', () => 'ok']]);
  `);

  const loaded = await loadRuntimeExtension(runtimeRow(directory, [
    { id: 'hello', title: 'Hello' },
  ]));
  assert.equal(loaded.extension.name, 'studio-extension:user:demo.extension');
  assert.equal(Object.hasOwn(loaded.extension, 'commands'), false);
  assert.equal(loaded.handlers.get('hello')(), 'ok');
  assert.equal(loaded.handlers.has('stray'), false);
});

test('a live-data provider can load without a Durable extension', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-extension-data-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  writeEntry(directory, `
    export const dataSources = {
      live: {
        async read(context) {
          return [{ kind: 'text', text: 'session:' + context.sessionId }];
        },
        subscribe(_context, emit) {
          emit([{ kind: 'text', text: 'updated' }]);
          return () => {};
        },
      },
    };
  `);

  const row = runtimeRow(directory, []);
  row.manifest.permissions = ['ui.data'];
  row.manifest.contributes.dataSources = [{ id: 'live', title: 'Live data' }];
  const loaded = await loadRuntimeExtension(row);
  assert.equal(loaded.extension, undefined);
  assert.equal(loaded.handlers.size, 0);
  assert.deepEqual(
    await loaded.dataSources.get('live').read({ sessionId: '12' }),
    [{ kind: 'text', text: 'session:12' }],
  );
});

test('activate can return a Durable extension plus command handlers', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-extension-activate-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  writeEntry(directory, `
    export async function activate(context) {
      return {
        durableExtension: { name: 'demo', tools: [] },
        commands: { hello: async () => context.extensionId },
      };
    }
  `);

  const loaded = await loadRuntimeExtension(runtimeRow(directory, [
    { id: 'hello', title: 'Hello' },
  ]));
  assert.equal(await loaded.handlers.get('hello')(), 'user:demo.extension');
  assert.equal(Object.hasOwn(loaded.extension, 'commands'), false);
});

test('provider credentials are exact, read-only and hot after credential changes', async (t) => {
  const { getStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
  const database = getStudioDatabase();
  const allowedProvider = 'quota-capability-allowed';
  const deniedProvider = 'quota-capability-denied';
  database.upsertProvider({
    id: allowedProvider,
    name: 'Allowed provider',
    baseUrl: 'https://allowed.example/v1',
    api: 'openai-completions',
  });
  database.upsertProvider({
    id: deniedProvider,
    name: 'Denied provider',
    baseUrl: 'https://denied.example/v1',
    api: 'openai-completions',
  });
  database.writeCredential(allowedProvider, { type: 'api_key', key: 'allowed-key-v1' });
  database.writeCredential(deniedProvider, { type: 'api_key', key: 'denied-key' });

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-provider-credentials-'));
  let capability;
  writeEntry(directory, `
    export async function activate(context) {
      globalThis.__piStudioCredentialCapability = context.providerCredentials;
      return {
        commands: {
          read: async () => context.providerCredentials.read('${allowedProvider}'),
        },
      };
    }
  `);
  const row = runtimeRow(directory, [{ id: 'read', title: 'Read' }], 'quota-capability');
  row.manifest.permissions = ['ui.commands', 'provider.credentials'];
  row.manifest.providerAccess = [allowedProvider];

  const loaded = await loadRuntimeExtension(row);
  capability = globalThis.__piStudioCredentialCapability;
  delete globalThis.__piStudioCredentialCapability;
  t.after(async () => {
    await loaded.cleanup();
    database.deleteCredential(allowedProvider);
    database.deleteCredential(deniedProvider);
    database.deleteProvider(allowedProvider);
    database.deleteProvider(deniedProvider);
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const first = await loaded.handlers.get('read')();
  assert.deepEqual(first, {
    providerId: allowedProvider,
    type: 'api_key',
    apiKey: 'allowed-key-v1',
    baseUrl: 'https://allowed.example/v1',
  });
  database.writeCredential(allowedProvider, { type: 'api_key', key: 'allowed-key-v2' });
  assert.equal((await loaded.handlers.get('read')()).apiKey, 'allowed-key-v2');
  await assert.rejects(
    capability.read(deniedProvider),
    /没有被授权读取模型来源凭证/,
  );
  assert.equal(typeof capability.list, 'undefined');
  assert.equal(typeof capability.write, 'undefined');
  assert.equal(typeof capability.delete, 'undefined');
  assert.deepEqual(capability.allowedProviderIds, [allowedProvider]);
});

test('credential capability requires activate and an exact provider allowlist', async (t) => {
  assert.throws(() => normalizeManifest(manifest({
    permissions: ['provider.credentials'],
    runtime: { durableEntry: 'extension.mjs' },
  }), '/tmp/demo', 'user'), /providerAccess/);
  assert.throws(() => normalizeManifest(manifest({
    permissions: ['ui.commands'],
    providerAccess: ['deepseek'],
    runtime: { durableEntry: 'extension.mjs' },
  }), '/tmp/demo', 'user'), /providerAccess 需要 provider\.credentials/);
  assert.throws(() => normalizeManifest(manifest({
    permissions: ['provider.credentials'],
    providerAccess: ['deepseek'],
  }), '/tmp/demo', 'user'), /runtime\.durableEntry/);

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-provider-activate-'));
  writeEntry(directory, "export const commands = { read: () => 'unsafe' };\n");
  const row = runtimeRow(directory, [{ id: 'read', title: 'Read' }]);
  row.manifest.permissions = ['ui.commands', 'provider.credentials'];
  row.manifest.providerAccess = ['deepseek'];
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  await assert.rejects(
    loadRuntimeExtension(row),
    /只能通过 activate\(context\) 获取/,
  );
});

test('activation cleanup runs before module deactivation exactly once, even after a failure', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-extension-cleanup-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  writeEntry(directory, `
    import fs from 'node:fs';
    import path from 'node:path';
    const append = (context, value) => {
      fs.appendFileSync(path.join(context.dataDirectory, 'cleanup.log'), value + '\\n');
    };
    export async function activate(context) {
      return {
        durableExtension: { name: 'demo', tools: [] },
        cleanup() {
          append(context, 'activation');
          throw new Error('expected cleanup failure');
        },
      };
    }
    export function deactivate(context) {
      append(context, 'deactivate');
    }
  `);

  const loaded = await loadRuntimeExtension(runtimeRow(directory, []));
  await Promise.all([loaded.cleanup(), loaded.cleanup()]);
  await loaded.cleanup();
  assert.deepEqual(
    fs.readFileSync(path.join(studioExtensions.extensionDistributionService().dataDirectory('user', '', 'demo.extension'), 'cleanup.log'), 'utf8').trim().split('\n'),
    ['activation', 'deactivate'],
  );
});

test('failed runtime validation still releases resources acquired by activate', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-extension-cleanup-failure-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  writeEntry(directory, `
    import fs from 'node:fs';
    import path from 'node:path';
    export async function activate(context) {
      return {
        durableExtension: { name: 'demo', tools: [{ name: 'undeclared' }] },
        cleanup() {
          fs.writeFileSync(path.join(context.dataDirectory, 'cleaned'), 'yes');
        },
      };
    }
  `);
  const row = runtimeRow(directory, []);
  row.manifest.permissions = ['agent.tools'];
  row.manifest.contributes.tools = [];
  await assert.rejects(loadRuntimeExtension(row), /未在 manifest\.contributes\.tools 中声明/);
  const data = studioExtensions.extensionDistributionService().dataDirectory('user', '', row.manifest.id);
  assert.equal(fs.readFileSync(path.join(data, 'cleaned'), 'utf8'), 'yes');
});

test('a command without an action must have a registered handler', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-extension-missing-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  writeEntry(directory, `
    export const durableExtension = { name: 'demo', tools: [] };
  `);
  await assert.rejects(
    loadRuntimeExtension(runtimeRow(directory, [{ id: 'missing', title: 'Missing' }])),
    /扩展命令缺少处理器：missing/,
  );
});

test('import rejects a manifest symlink that escapes the source directory', (t) => {
  const source = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-import-source-'));
  const outside = path.join(os.tmpdir(), `pi-studio-secret-${process.pid}-${Date.now()}.json`);
  t.after(() => {
    fs.rmSync(source, { recursive: true, force: true });
    fs.rmSync(outside, { force: true });
  });
  fs.writeFileSync(outside, JSON.stringify(manifest()));
  fs.symlinkSync(outside, path.join(source, 'pi-studio.extension.json'));

  assert.throws(
    () => importStudioExtension(source, 'user'),
    /包含越界符号链接/,
  );
});

test('scan reports a manifest symlink escape instead of loading it', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-scan-symlink-'));
  const outside = path.join(os.tmpdir(), `pi-studio-scan-secret-${process.pid}-${Date.now()}.json`);
  t.after(() => {
    fs.rmSync(cwd, { recursive: true, force: true });
    fs.rmSync(outside, { force: true });
  });
  const directory = path.join(cwd, '.pi-studio', 'extensions', 'demo.extension');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(outside, JSON.stringify(manifest()));
  fs.symlinkSync(outside, path.join(directory, 'pi-studio.extension.json'));

  const snapshot = scanStudioExtensions(cwd);
  assert.equal(snapshot.manifests.length, 0);
  assert.match(snapshot.errors[0]?.message || '', /不能通过符号链接越界/);
});

test('runtime entry symlinks are checked against the extension root when loading', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-entry-symlink-'));
  const outside = path.join(os.tmpdir(), `pi-studio-entry-secret-${process.pid}-${Date.now()}.mjs`);
  t.after(() => {
    fs.rmSync(directory, { recursive: true, force: true });
    fs.rmSync(outside, { force: true });
  });
  fs.writeFileSync(outside, 'export const durableExtension = { name: "outside", tools: [] };');
  fs.symlinkSync(outside, path.join(directory, 'extension.mjs'));

  await assert.rejects(
    loadRuntimeExtension(runtimeRow(directory, [])),
    /扩展入口必须位于扩展目录内|包含越界符号链接/,
  );
});

test('symlink tree checks allow relative links that stay inside the extension', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-safe-symlink-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.writeFileSync(path.join(directory, 'manifest.real.json'), JSON.stringify(manifest()));
  fs.symlinkSync('manifest.real.json', path.join(directory, 'pi-studio.extension.json'));
  assert.equal(assertSymlinkTreeContained(directory), fs.realpathSync(directory));
});

test('command result panelId is confined to a panel declared by that extension', () => {
  const row = {
    id: 'user:demo.extension',
    scope: 'user',
    manifest: {
      id: 'demo.extension',
      permissions: ['ui.panels'],
      contributes: { panels: [{ id: 'main', slot: 'tool.view' }] },
    },
  };
  assert.deepEqual(normalizeCommandResult({ panelId: 'user:demo.extension/main' }, row), {
    ok: true,
    panelId: 'user:demo.extension/main',
  });
  assert.throws(
    () => normalizeCommandResult({ panelId: 'user:other/main' }, row),
    /本扩展声明的详情视图/,
  );
  assert.throws(
    () => normalizeCommandResult({ panelId: 'user:demo.extension/main' }, {
      ...row,
      manifest: { ...row.manifest, permissions: [] },
    }),
    /本扩展声明的详情视图/,
  );
});

test('command results accept only whitelisted UI actions', () => {
  const row = {
    id: 'user:demo.extension',
    scope: 'user',
    manifest: {
      id: 'demo.extension',
      permissions: ['ui.commands', 'ui.panels'],
      contributes: {
        commands: [
          { id: 'runtime-command', title: 'Runtime' },
          { id: 'static-command', title: 'Static', action: { kind: 'openSettings' } },
        ],
        panels: [{ id: 'detail', title: 'Detail', slot: 'tool.view' }, { id: 'summary', slot: 'composer.above' }],
      },
    },
  };
  assert.deepEqual(normalizeCommandResult({
    action: { kind: 'openSettings', panel: 'tools' },
  }, row), {
    ok: true,
    action: { kind: 'openSettings', panel: 'tools' },
  });
  assert.throws(
    () => normalizeCommandResult({ action: { kind: 'runJavaScript', source: 'alert(1)' } }, row),
    /不受支持的 UI action/,
  );
  assert.throws(
    () => normalizeCommandResult({ action: { kind: 'openUrl', url: 'https://user:secret@example.com/' } }, row),
    /不能包含用户名或密码/,
  );
  assert.equal(
    normalizeCommandResult({ action: { kind: 'openUrl', url: '  https://example.com/docs  ' } }, row)
      .action.url,
    'https://example.com/docs',
  );
  assert.deepEqual(normalizeCommandResult({
    action: { kind: 'openPanel', panelId: 'user:demo.extension/detail' },
  }, row), {
    ok: true,
    action: { kind: 'openPanel', panelId: 'user:demo.extension/detail' },
  });
  assert.throws(
    () => normalizeCommandResult({ action: { kind: 'openPanel', panelId: 'summary' } }, row),
    /本扩展声明的详情视图/,
  );
  assert.deepEqual(normalizeCommandResult({
    action: { kind: 'runCommand', commandId: 'runtime-command' },
  }, row), {
    ok: true,
    action: {
      kind: 'runCommand',
      commandId: 'user:demo.extension/runtime-command',
    },
  });
  assert.throws(
    () => normalizeCommandResult({
      action: { kind: 'runCommand', commandId: 'static-command' },
    }, row),
    /必须指向本扩展的 runtime 命令/,
  );
  assert.throws(
    () => normalizeCommandResult({
      action: { kind: 'openPanel', panelId: 'user:demo.extension/missing' },
    }, row),
    /openPanel 必须指向本扩展声明的详情视图/,
  );
});

test('runtime tools and task primitives must match declared permissions and contributions', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-runtime-contract-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  writeEntry(directory, `
    export const durableExtension = {
      name: 'demo',
      tools: [{ name: 'undeclared_tool' }],
      sections: [{ key: 'hidden', render: () => 'hidden' }],
    };
  `);
  const row = runtimeRow(directory, []);
  row.manifest.permissions = ['agent.tools'];
  row.manifest.contributes.tools = [];
  await assert.rejects(
    loadRuntimeExtension(row),
    /未在 manifest\.contributes\.tools 中声明/,
  );

  row.manifest.contributes.tools = [{ name: 'undeclared_tool' }];
  await assert.rejects(
    loadRuntimeExtension(row),
    /未声明 agent\.sections 权限/,
  );
});

test('composer projection deduplicates identities that point at the same command', () => {
  const row = {
    id: 'user:demo.extension',
    scope: 'user',
    name: 'Demo',
    available: true,
    manifest: {
      id: 'demo.extension',
      permissions: ['ui.commands'],
      contributes: {
        commands: [{
          id: 'deploy',
          title: 'Deploy',
          description: '',
          placement: 'command-menu',
        }],
        composer: [{
          id: 'deploy-shortcut',
          title: 'Deploy shortcut',
          description: '',
          action: 'deploy',
        }],
      },
    },
  };
  const projected = composerCommandsFromSnapshot({ extensions: [row] });
  assert.equal(projected.length, 1);
  assert.equal(projected[0].commandId, 'user:demo.extension/deploy');
});

test('manifest dependencies use stable IDs and tiers derive from trusted ownership', () => {
  const user = normalizeManifest(manifest({
    requires: ['builtin:studio-permissions', 'user:base.extension'],
  }), '/tmp/demo', 'user');
  assert.equal(user.tier, 'user');
  assert.deepEqual(user.requires, [
    'builtin:studio-permissions',
    'user:base.extension',
  ]);

  const project = normalizeManifest(manifest(), '/tmp/demo', 'project');
  assert.equal(project.tier, 'project');
  assert.deepEqual(project.requires, []);

  const builtin = normalizeManifest({
    ...manifest({
      id: 'system.extension',
      tier: 'system',
      permissions: ['agent.hooks'],
      requires: ['builtin:studio-permissions'],
    }),
  }, 'builtin:system.extension', 'builtin');
  assert.equal(builtin.tier, 'system');
  assert.deepEqual(builtin.requires, ['builtin:studio-permissions']);

  assert.throws(
    () => normalizeManifest(manifest({ requires: ['project:local.extension'] }), '/tmp/demo', 'user'),
    /用户扩展不能依赖项目扩展/,
  );
  assert.throws(
    () => normalizeManifest(manifest({ requires: ['user:demo.extension'] }), '/tmp/demo', 'user'),
    /扩展不能依赖自身/,
  );
});

function healthRow(id, options = {}) {
  return {
    id,
    scope: options.scope || id.slice(0, id.indexOf(':')),
    enabled: options.enabled !== false,
    trusted: options.trusted !== false,
    source: `builtin:${id}`,
    manifest: {
      id: id.slice(id.indexOf(':') + 1),
      tier: options.tier || id.slice(0, id.indexOf(':')),
      requires: options.requires || [],
      contributes: {},
    },
  };
}

test('dependency health reports missing, disabled, and cyclic extensions without silent failure', () => {
  const rows = [
    healthRow('builtin:studio-permissions', { tier: 'core' }),
    healthRow('builtin:durable-coding-tools', {
      tier: 'system',
      requires: ['builtin:studio-permissions'],
    }),
    healthRow('user:review-extension', {
      requires: ['builtin:durable-coding-tools', 'user:missing'],
    }),
    healthRow('user:cycle-a', { requires: ['user:cycle-b'] }),
    healthRow('user:cycle-b', { requires: ['user:cycle-a'] }),
    healthRow('project:base-extension', { trusted: false }),
    healthRow('project:consumer-extension', {
      requires: ['project:base-extension'],
    }),
  ];
  const graph = dependencyGraph(rows);
  const health = extensionHealthForRows(rows, graph);

  assert.equal(health.get('builtin:studio-permissions').available, true);
  assert.deepEqual(
    health.get('user:review-extension').missingDependencies,
    ['user:missing'],
  );
  assert.equal(health.get('user:cycle-a').health, 'cycle');
  assert.equal(health.get('user:cycle-b').available, false);
  assert.deepEqual(
    health.get('project:consumer-extension').untrustedDependencies,
    ['project:base-extension'],
  );

  const dependent = rows[1];
  const beforeDisable = managementState(dependent, graph);
  assert.equal(beforeDisable.canDisable, false);
  assert.deepEqual(beforeDisable.activeDependents, ['user:review-extension']);

  dependent.enabled = false;
  rows[2].enabled = false;
  const disabledGraph = dependencyGraph(rows);
  const disabledHealth = extensionHealthForRows(rows, disabledGraph);
  assert.equal(disabledHealth.get('builtin:durable-coding-tools').health, 'disabled');
  assert.deepEqual(
    disabledHealth.get('user:review-extension').disabledDependencies,
    ['builtin:durable-coding-tools'],
  );
  assert.equal(disabledHealth.get('user:review-extension').available, false);
  assert.equal(managementState(dependent, disabledGraph).canDisable, true);
});

test('dependency order installs prerequisites before dependents', () => {
  const rows = [
    healthRow('user:consumer', {
      requires: ['builtin:studio-harness', 'builtin:studio-permissions'],
    }),
    healthRow('builtin:studio-harness', {
      tier: 'system',
      requires: ['builtin:durable-coding-tools'],
    }),
    healthRow('builtin:durable-coding-tools', {
      tier: 'system',
      requires: ['builtin:studio-permissions'],
    }),
    healthRow('builtin:studio-permissions', { tier: 'core' }),
  ];
  const ordered = dependencyOrder(rows).map((row) => row.id);
  assert.ok(ordered.indexOf('builtin:studio-permissions') < ordered.indexOf('builtin:durable-coding-tools'));
  assert.ok(ordered.indexOf('builtin:durable-coding-tools') < ordered.indexOf('builtin:studio-harness'));
  assert.ok(ordered.indexOf('builtin:studio-harness') < ordered.indexOf('user:consumer'));
});

test('protected core and optional tools cannot be shadowed while system overrides stay visible', () => {
  const core = healthRow('builtin:core-tools', { tier: 'core' });
  core.manifest.contributes.tools = [{ name: 'protected_tool' }];
  const system = healthRow('builtin:system-tools', { tier: 'system' });
  system.manifest.contributes.tools = [{ name: 'extensible_tool' }];
  const optional = healthRow('builtin:optional-tools', { tier: 'optional' });
  optional.manifest.contributes.tools = [{ name: 'optional_protected_tool' }];
  const user = healthRow('user:replacement');
  user.manifest.contributes.tools = [
    { name: 'protected_tool' },
    { name: 'extensible_tool' },
    { name: 'optional_protected_tool' },
  ];
  const rows = [core, system, optional, user];
  const diagnostics = [];
  toolConflictDiagnostics(rows, diagnostics);

  assert.deepEqual(
    diagnostics.map((item) => [item.id, item.severity]),
    [
      ['user:replacement', 'error'],
      ['user:replacement', 'warning'],
      ['user:replacement', 'error'],
    ],
  );
  const graph = dependencyGraph(rows);
  const health = extensionHealthForRows(rows, graph, diagnostics);
  assert.equal(health.get(user.id).available, false);
  assert.equal(health.get(core.id).available, true);
  assert.equal(health.get(optional.id).available, true);
  assert.equal(managementState(core, graph).canDisable, false);
  assert.equal(managementState(core, graph).canRemove, false);
  assert.equal(managementState(system, graph).canDisable, true);
  assert.equal(managementState(system, graph).canRemove, false);
  assert.equal(managementState(optional, graph).canDisable, true);
  assert.equal(managementState(optional, graph).canRemove, false);
});

test('an earlier system collision cannot mask a protected optional tool from a later user override', () => {
  const system = healthRow('builtin:system-tools', { tier: 'system' });
  system.manifest.contributes.tools = [{ name: 'protected_optional_tool' }];
  const optional = healthRow('builtin:optional-tools', { tier: 'optional' });
  optional.manifest.contributes.tools = [{ name: 'protected_optional_tool' }];
  const user = healthRow('user:replacement');
  user.manifest.contributes.tools = [{ name: 'protected_optional_tool' }];
  const rows = [system, optional, user];
  const diagnostics = [];
  toolConflictDiagnostics(rows, diagnostics);

  assert.deepEqual(
    diagnostics.map((item) => [item.id, item.severity]),
    [
      ['builtin:system-tools', 'error'],
      ['user:replacement', 'error'],
    ],
  );
  const graph = dependencyGraph(rows);
  const health = extensionHealthForRows(rows, graph, diagnostics);
  assert.equal(health.get(system.id).available, false);
  assert.equal(health.get(optional.id).available, true);
  assert.equal(health.get(user.id).available, false);
});

test('built-in enablement controls the live registry, allows optional disable, and protects core', async (t) => {
  const { getStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
  const db = getStudioDatabase();
  const install = (id, tier, requires = []) => studioExtensions.installBuiltinExtension(db, {
    id,
    name: id,
    version: '1.0.0',
    manifest: {
      format: 1,
      id,
      name: id,
      version: '1.0.0',
      description: '',
      author: '',
      tier,
      requires,
      permissions: [],
      runtime: { durableEntry: '' },
      contributes: { tools: [], commands: [], panels: [], settings: [], composer: [] },
    },
  });
  install('test.core', 'core');
  install('test.optional', 'optional', ['builtin:test.core']);
  install('test.dependent', 'system', ['builtin:test.optional']);
  t.after(async () => {
    db.removeExtension('builtin:test.dependent');
    db.removeExtension('builtin:test.optional');
    db.removeExtension('builtin:test.core');
    await studioExtensions.uninstallStudioExtensions();
  });

  const installed = new Map();
  const registry = {
    install(extension) {
      installed.set(extension.name, extension);
    },
    uninstall(extension) {
      installed.delete(extension.name);
    },
  };
  const runtime = {
    registry,
    builtinExtensions: new Map([
      ['builtin:test.core', { name: 'test-core', tools: [] }],
      ['builtin:test.optional', { name: 'test-optional', tools: [] }],
      ['builtin:test.dependent', { name: 'test-dependent', tools: [] }],
    ]),
  };

  await studioExtensions.reloadStudioExtensions(runtime, '');
  assert.deepEqual(
    [...installed.keys()].sort(),
    ['test-core', 'test-dependent', 'test-optional'],
  );

  assert.throws(
    () => studioExtensions.setStudioExtensionEnabled('builtin:test.core', false, ''),
    /核心扩展不能停用/,
  );
  await assert.rejects(
    studioExtensions.removeStudioExtension('builtin:test.core', ''),
    /内置扩展不能删除/,
  );
  await assert.rejects(
    studioExtensions.removeStudioExtension('builtin:test.optional', ''),
    /内置扩展不能删除/,
  );
  assert.throws(
    () => studioExtensions.setStudioExtensionEnabled('builtin:test.optional', false, ''),
    /仍有启用的扩展依赖它：builtin:test.dependent/,
  );
  studioExtensions.setStudioExtensionEnabled('builtin:test.dependent', false, '');
  studioExtensions.setStudioExtensionEnabled('builtin:test.optional', false, '');
  await studioExtensions.reloadStudioExtensions(runtime, '');
  assert.deepEqual([...installed.keys()], ['test-core']);

  studioExtensions.setStudioExtensionEnabled('builtin:test.optional', true, '');
  studioExtensions.setStudioExtensionEnabled('builtin:test.dependent', true, '');
  await studioExtensions.reloadStudioExtensions(runtime, '');
  assert.deepEqual(
    [...installed.keys()].sort(),
    ['test-core', 'test-dependent', 'test-optional'],
  );
});

test('child conversations open through the Durable harness without a Studio row lookup', async () => {
  const context = Symbol('context');
  const handle = { id: 42 };
  const calls = [];
  const runtime = {
    context,
    harness: {
      async conversation(id, receivedContext) {
        calls.push([id, receivedContext]);
        return handle;
      },
    },
  };
  assert.equal(await openChildConversation('42', runtime), handle);
  assert.deepEqual(calls, [[42, context]]);
  assert.equal(await openChildConversation('invalid', runtime), undefined);
  assert.equal(calls.length, 1);
});

test('extension views open in the tool window or the status details popover', () => {
  function panels(items) {
    return normalizeManifest(manifest({
      id: 'view-positions', permissions: ['ui.panels'], contributes: { panels: items },
    }), '/tmp/view-positions', 'user').contributes.panels;
  }
  assert.deepEqual(panels([
    { id: 'app', title: 'App', slot: 'tool.view' },
    { id: 'usage', title: 'Usage', slot: 'status.detail' },
  ]).map(item => item.slot), ['tool.view', 'status.detail']);
  assert.throws(() => panels([{ id: 'app', title: 'App', slot: 'panel.side' }]), /未知 slot/);
  assert.throws(() => panels([{ id: 'app', title: 'App', slot: 'tool.view', surface: 'inspector' }]), /surface/);
});

test('reconcileStudioExtensionsForWorkspace skips reload between workspaces without project extensions', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-ext-switch-'));
  const workspaceA = path.join(root, 'workspace-a');
  const workspaceB = path.join(root, 'workspace-b');
  const workspaceWithProjectExt = path.join(root, 'workspace-c');
  fs.mkdirSync(workspaceA, { recursive: true });
  fs.mkdirSync(workspaceB, { recursive: true });
  const projectExtDir = path.join(workspaceWithProjectExt, '.pi-studio', 'extensions', 'local-ext');
  fs.mkdirSync(projectExtDir, { recursive: true });
  fs.writeFileSync(path.join(projectExtDir, 'pi-studio.extension.json'), JSON.stringify(manifest({
    id: 'local-ext',
    version: '1.0.0',
    permissions: ['ui.commands'],
    runtime: { durableEntry: 'extension.mjs' },
    contributes: { commands: [{ id: 'ping', title: 'Ping' }] },
  })));
  writeEntry(projectExtDir, 'export const commands = { ping: () => ({ ok: true }) };');

  let installCount = 0;
  let uninstallCount = 0;
  const runtime = {
    builtinExtensions: new Map(),
    registry: {
      install() { installCount += 1; },
      uninstall() { uninstallCount += 1; },
    },
  };
  t.after(async () => {
    await studioExtensions.uninstallStudioExtensions();
    fs.rmSync(root, { recursive: true, force: true });
  });

  await studioExtensions.reloadStudioExtensions(runtime, workspaceA);
  const installsAfterInit = installCount;
  const uninstallsAfterInit = uninstallCount;

  const fastSwitch = await studioExtensions.reconcileStudioExtensionsForWorkspace(runtime, workspaceB);
  assert.equal(fastSwitch.reloaded, false);
  assert.equal(installCount, installsAfterInit);
  assert.equal(uninstallCount, uninstallsAfterInit);

  const integrityAfterFastSwitch = await studioExtensions.ensureStudioExtensionIntegrity(runtime, workspaceB);
  assert.equal(integrityAfterFastSwitch.reloaded, false);
  assert.equal(installCount, installsAfterInit);
  assert.equal(uninstallCount, uninstallsAfterInit);

  const projectSwitch = await studioExtensions.reconcileStudioExtensionsForWorkspace(runtime, workspaceWithProjectExt);
  assert.equal(projectSwitch.reloaded, true);

  const leaveProjectSwitch = await studioExtensions.reconcileStudioExtensionsForWorkspace(runtime, workspaceA);
  assert.equal(leaveProjectSwitch.reloaded, true);
});

test('durable extension prompt sections coerce null and empty strings to undefined to preserve prompt caching', async (t) => {
  const { getStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-ext-sections-'));
  const extDir = path.join(cwd, '.pi-studio', 'extensions', 'null-section-ext');
  const id = 'project:null-section-ext';
  fs.mkdirSync(extDir, { recursive: true });
  fs.writeFileSync(path.join(extDir, 'pi-studio.extension.json'), JSON.stringify(manifest({
    id: 'null-section-ext',
    version: '1.0.0',
    permissions: ['agent.sections'],
    runtime: { durableEntry: 'extension.mjs' },
  })));
  writeEntry(extDir, `
    export const durableExtension = {
      name: 'null-section-ext',
      sections: [
        { id: 'returns-null', render: () => null },
        { id: 'returns-empty', render: () => '' },
        { id: 'returns-async-null', render: async () => null },
        { id: 'returns-text', render: () => 'active section text' },
      ],
    };
  `);

  const installed = [];
  const runtime = {
    builtinExtensions: new Map(),
    registry: {
      install(ext) { installed.push(ext); },
      uninstall() {},
    },
  };
  t.after(async () => {
    await studioExtensions.uninstallStudioExtensions();
    getStudioDatabase().removeExtension(id);
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  syncStudioExtensions(cwd);
  setStudioExtensionTrusted(id, true, cwd, () => true);
  await studioExtensions.reloadStudioExtensions(runtime, cwd);

  const loaded = installed.find(ext => Array.isArray(ext.sections) && ext.sections.some(s => s.id === 'returns-null'));
  assert.ok(loaded && Array.isArray(loaded.sections));
  const byId = new Map(loaded.sections.map(section => [section.id, section]));
  assert.equal(await byId.get('returns-null').render({}, {}), undefined);
  assert.equal(await byId.get('returns-empty').render({}, {}), undefined);
  assert.equal(await byId.get('returns-async-null').render({}, {}), undefined);
  assert.equal(await byId.get('returns-text').render({}, {}), 'active section text');
});

test('durable extension wraps require explicit kind and matching agent permission', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-ext-wraps-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const makeRow = (sub, permissions, source) => {
    const subDir = path.join(dir, sub);
    fs.mkdirSync(subDir, { recursive: true });
    writeEntry(subDir, source);
    const row = runtimeRow(subDir, []);
    row.manifest.permissions = permissions;
    return row;
  };

  await assert.rejects(
    loadRuntimeExtension(makeRow('untagged', ['agent.sections'], `
      export const durableExtension = {
        name: 'untagged-wrap',
        wraps: [{ section: 'preamble', wrap: s => s }],
      };
    `)),
    /kind/,
  );

  await assert.rejects(
    loadRuntimeExtension(makeRow('tool-no-perm', ['agent.sections'], `
      export const durableExtension = {
        name: 'tool-wrap',
        wraps: [{ kind: 'tool', tool: 'bash', wrap: tool => tool }],
      };
    `)),
    /agent\.tools/,
  );

  const loaded = await loadRuntimeExtension(makeRow('section-ok', ['agent.sections'], `
    export const durableExtension = {
      name: 'section-wrap',
      wraps: [{ kind: 'section', section: 'preamble', wrap: s => s }],
    };
  `));
  assert.equal(loaded.extension.wraps[0].kind, 'section');
  assert.equal(loaded.extension.wraps[0].section, 'preamble');
});

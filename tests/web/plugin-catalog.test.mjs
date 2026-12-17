import assert from 'node:assert/strict';
import test from 'node:test';
import {
  comparePluginVersions,
  getPluginVersionRelation,
  matchesPluginQuery,
  pluginCatalogEntries,
} from '../../web/src/features/plugins/plugin-catalog.ts';
import { getPluginMarket, loadPluginMarket } from '../../web/src/features/plugins/plugin-market.ts';

const installed = { id: 'studio.canvas', name: 'Canvas Local', version: '1', enabled: false, provides: { skills: [{ name: 'draw-map', path: 'skills/maps' }] } };
const localOnly = { id: 'studio.local', name: 'Local tools', provides: { cli: [{ name: 'Translate', id: 'translate' }] } };
const official = { id: installed.id, name: 'Canvas', sourceId: 'official', latestVersion: '2', provides: { mcpNames: ['render-board'] } };
const mirror = { ...official, name: 'Canvas Preview', latestVersion: '3', sourceId: 'preview' };

test('the directory keeps one card per plugin ID and uses live installation state', () => {
  const cards = pluginCatalogEntries([official, mirror], [installed, localOnly], true);
  assert.deepEqual(cards, [{ item: official, installed }, { item: localOnly, installed: localOnly }]);
  assert.equal(pluginCatalogEntries([{ ...official, installed: true }], [], true)[0].installed, undefined);
  assert.equal(pluginCatalogEntries([], [localOnly], true)[0].item, localOnly);
});

test('a source filter keeps its own package version and excludes unrelated local packages', () => {
  assert.deepEqual(pluginCatalogEntries([mirror], [installed, localOnly], false), [{ item: mirror, installed }]);
  assert.deepEqual(pluginCatalogEntries([], [localOnly], false), []);
});

test('a unified card is searchable by both its catalog metadata and its installed resources', () => {
  const entry = { item: official, installed };
  for (const query of ['canvas local', 'render-board', 'draw-map', 'skills/maps']) assert.ok(matchesPluginQuery(entry, query), query);
  assert.equal(matchesPluginQuery(entry, 'unrelated'), false);
  assert.ok(matchesPluginQuery({ item: localOnly, installed: localOnly }, 'translate'));
});

test('reopening shares pending and fresh snapshots; expired and manual reads keep visible cards', async t => {
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  const calls = [];
  const previous = globalThis.window;
  globalThis.window = { piApi: { pluginMarket(options) {
    return new Promise((resolve, reject) => calls.push({ options, resolve, reject }));
  } } };
  t.after(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous; });
  const first = loadPluginMarket();
  await loadPluginMarket();
  assert.deepEqual(calls.map(call => call.options), [{ cachedOnly: true }]);
  const old = { plugins: [official], expiresAt: 0 };
  calls[0].resolve(old);
  await Promise.resolve();
  assert.equal(getPluginMarket().catalog, old);
  assert.deepEqual(calls[1].options, { refresh: false });
  const fresh = { plugins: [mirror], expiresAt: 2000 };
  calls[1].resolve(fresh);
  await first;
  now = 1999;
  await loadPluginMarket();
  assert.equal(calls.length, 2);
  now = 2000;
  const expired = loadPluginMarket();
  assert.equal(getPluginMarket().catalog, fresh);
  assert.deepEqual(calls[2].options, { refresh: false });
  const manual = loadPluginMarket(true);
  assert.deepEqual(calls[3].options, { refresh: true });
  const replacement = { plugins: [], expiresAt: 3000 };
  calls[3].resolve(replacement);
  await manual;
  calls[2].resolve(old);
  await expired;
  assert.equal(getPluginMarket().catalog, replacement, 'late reads cannot restore a removed source');
});

test('version comparison classifies upgrades, equal versions, ahead local versions, and prereleases', () => {
  assert.equal(comparePluginVersions('2.2.0', '2.1.3'), 1);
  assert.equal(comparePluginVersions('2.1.3', '2.1.3'), 0);
  assert.equal(comparePluginVersions('2.1.3', '2.10.0'), -1);
  assert.equal(comparePluginVersions('2.2.0', '2.2.0-beta.1'), 1);
  assert.equal(getPluginVersionRelation('2.1.3', '2.2.0'), 'update');
  assert.equal(getPluginVersionRelation('2.1.3', '2.1.3'), 'latest');
  assert.equal(getPluginVersionRelation('2.2.0', '2.1.3'), 'ahead');
  assert.equal(getPluginVersionRelation(undefined, '2.1.3'), 'none');
});

test('plugin search accepts localized labels and original category IDs', () => {
  const item = { ...official, category: 'productivity' };
  assert.equal(matchesPluginQuery({ item }, '效率工具'), true);
  assert.equal(matchesPluginQuery({ item }, 'productivity'), true);
  assert.equal(matchesPluginQuery({ item: { ...item, category: 'custom' } }, 'custom'), true);
});

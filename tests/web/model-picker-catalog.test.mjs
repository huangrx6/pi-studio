import assert from 'node:assert/strict';
import test from 'node:test';
import { catalogOptions } from '../../web/src/features/models/catalog-options.ts';

const models = [
  { id: 'a/fast', name: 'Fast', provider: 'a', providerName: 'Alpha' },
  { id: 'b/fast', name: 'Fast', provider: 'b', providerName: 'Beta' },
];
const project = { inherited: 'a/fast', external: false };

test('source and search filters do not implicitly switch the staged model', () => {
  const b = catalogOptions(models, 'b', ' FAST ', 'a/fast', project);
  assert.deepEqual(b.visible, [models[1]]);
  assert.equal(b.canConfirm, false);
  assert.equal(b.selected, undefined);
  assert.equal(b.customId, '');
  assert.equal(catalogOptions(models, '', 'ALPHA', 'a/fast', project).selected, models[0]);
  assert.equal(catalogOptions(models, '', 'b/fast', 'b/fast').selected, models[1]);
});

test('following the executor resolves capabilities without pinning the inherited ID', () => {
  const state = catalogOptions(models, '', '', '', project);
  assert.equal(state.following, true);
  assert.equal(state.selected, models[0]);
  assert.equal(state.canConfirm, true);
  assert.equal(catalogOptions(models, '', 'Fast', '', project).canConfirm, false);
  assert.equal(catalogOptions([], '', '', '', { external: true }).canConfirm, true);
  assert.equal(catalogOptions(models, '', '', '').canConfirm, false);
});

test('only project pickers offer explicit custom IDs and preserve existing unknown models', () => {
  const custom = 'provider/custom';
  assert.equal(catalogOptions(models, '', custom, 'a/fast').customId, '');
  assert.equal(catalogOptions(models, '', 'fas', 'a/fast', project).customId, '');
  const pending = catalogOptions(models, '', custom, 'a/fast', project);
  assert.equal(pending.customId, custom);
  assert.equal(pending.canConfirm, false);
  assert.equal(catalogOptions(models, '', custom, custom, project).canConfirm, true);
  assert.equal(catalogOptions([], '', '', custom, project).customId, custom);
  assert.equal(catalogOptions(models, '', 'fas', '', { external: true }).customId, 'fas');
  assert.equal(catalogOptions(models, '', 'bad id', 'a/fast', project).customId, '');
});

test('CLI model IDs encoding effort share one row and remain individually searchable', () => {
  const thinkingModelIds = { low: 'flash-low', high: 'flash-high' };
  const variants = Object.values(thinkingModelIds).map(id => ({ id, provider: 'agy', providerName: 'AGY', name: id, thinkingModelIds }));
  const source = { external: true };
  assert.deepEqual(catalogOptions(variants, '', '', '', source).visible, [variants[0]]);
  assert.deepEqual(catalogOptions(variants, '', '', 'flash-high', source).visible, [variants[1]]);
  assert.deepEqual(catalogOptions(variants, '', 'flash-high', '', source).visible, [variants[1]]);
  assert.equal(catalogOptions(variants, '', 'flash-high', 'flash-low', source).canConfirm, false);
});

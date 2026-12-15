import assert from 'node:assert/strict';
import test from 'node:test';
import {
  changeContextSelection, contextBatch, contextEntries, matchContextEntry, MAX_CUSTOM_CONTEXT_TURNS,
} from '../../web/src/features/team/board-context.ts';

const rounds = Array.from({ length: 64 }, (_, i) => ({
  id: 'q' + (i + 1), prompt: '提问 ' + (i + 1), source: i === 31 ? '**Electron** 主进程' : '其他回答',
}));
const path = ['q1', 'q63', 'q64'];

test('context search retains board numbering across incomplete rounds and matches answers', () => {
  const entries = contextEntries(rounds, rounds.filter(r => r.id !== 'q2'));
  const search = term => entries.filter(entry => matchContextEntry(entry, term)).map(entry => entry.id);
  assert.equal(entries[0].number, 64);
  assert.deepEqual(search('#2'), []);
  assert.deepEqual(search('#3'), ['q3']);
  assert.deepEqual(search('electron'), ['q32']);
  assert.deepEqual(search('提问 64'), ['q64']);
});

test('bulk changes preserve hidden selections and restore automatic lineage in chronological order', () => {
  const matches = [rounds[30], rounds[21]];
  const add = contextBatch(matches, new Set(path));
  const next = changeContextSelection(rounds, path, null, add.ids, add.include);
  assert.deepEqual(next, ['q1', 'q22', 'q31', 'q63', 'q64']);
  const remove = contextBatch(matches, new Set(next));
  assert.equal(changeContextSelection(rounds, path, next, remove.ids, remove.include), null);
  assert.deepEqual(changeContextSelection(rounds, path, null, path, false), []);
});

test('long histories limit bulk additions to the remaining room without dropping older choices', () => {
  const entries = contextEntries(rounds, rounds);
  const batch = contextBatch(entries, new Set(path));
  assert.equal(batch.limited, true);
  assert.equal(batch.ids.length, 21);
  const next = changeContextSelection(rounds, path, null, batch.ids, batch.include);
  assert.equal(next.length, MAX_CUSTOM_CONTEXT_TURNS);
  assert.equal(next[0], 'q1');
  assert.equal(next[1], 'q42');
  assert.deepEqual(contextBatch(entries, new Set(next)).ids, []);
  const longPath = rounds.map(r => r.id);
  const remove = contextBatch(entries, new Set(longPath));
  assert.deepEqual(changeContextSelection(rounds, longPath, null, remove.ids, remove.include), []);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { assignCovers, boardCover, coverId, coverNames, coverTones } from '../../web/src/shell/spatial/project-covers.ts';

const items = Array.from({ length: coverNames.length * coverTones }, (_, i) => ({ name: 'web', cwd: '/demo/' + i }));

test('project covers prioritize matching names and stay independent of list order', () => {
  const projects = ['weave', 'weave-plugins', 'studio-web', 'design-system', 'mobile-app', 'docs', 'untitled']
    .map(name => ({ name, cwd: '/projects/' + name }));
  const result = assignCovers(projects, {});
  assert.deepEqual(projects.slice(0, 6).map(ws => result[coverId(ws.cwd)]), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(assignCovers(projects.reverse(), {}), result);
  assert.equal(JSON.stringify(result).includes('/projects/'), false);
});

test('identical names exhaust distinct artwork first and then distinct tints', () => {
  const first = assignCovers(items.slice(0, coverNames.length), {});
  assert.equal(new Set(Object.values(first)).size, coverNames.length);
  const all = assignCovers(items, first);
  assert.equal(new Set(Object.values(all)).size, items.length);
  for (const id of Object.keys(first)) assert.equal(all[id], first[id]);
});

test('invalid values are repaired and manual choices survive project renaming and filtering', () => {
  const keys = items.slice(0, 3).map(ws => coverId(ws.cwd));
  const saved = { [keys[0]]: 43, [keys[1]]: -1, [keys[2]]: '0' };
  const result = assignCovers(items.slice(0, 3), saved);
  assert.equal(result[keys[0]], 43);
  assert.ok(result[keys[1]] >= 0);
  assert.ok(Number.isInteger(result[keys[2]]));
  assert.equal(assignCovers([{ ...items[0], name: 'docs' }], result)[keys[0]], 43);
});

test('board illustrations match the subject or use a stable local fallback', () => {
  const titles = ['应用窗口布局', 'Credential storage', '节点分支', '用量报表'];
  assert.deepEqual(titles.map(title => boardCover('id', title).plate), [0, 1, 2, 3]);
  assert.equal(boardCover('id', '更新文档').cover, 5);
  const fallback = boardCover('unknown', '未命名').cover;
  assert.equal(boardCover('unknown', '其他任务').cover, fallback);
  assert.ok(fallback >= 0 && fallback < coverNames.length * coverTones);
});

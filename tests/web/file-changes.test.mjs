import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildChangeReview, collectFileChanges, withChangeReview } from '../../web/src/features/conversation/diff-and-trace/file-changes.ts';
const call = (id, name, path) => ({ type: 'toolCall', id, name, arguments: { path } });
const message = content => ({ role: 'assistant', content });
const result = (id, details, isError = false) => [id, { role: 'toolResult', toolCallId: id, content: [], details, isError }];
test('only confirmed successful mutations enter the file summary', () => {
  const messages = [message([call('read', 'read', 'a.ts'), call('ls', 'ls', '.'), call('pending', 'edit', 'b.ts'), call('failed', 'write', 'c.ts'), call('ok', 'edit', 'd.ts')])];
  const results = new Map([result('read'), result('ls'), result('failed', undefined, true), result('ok', { patch: '--- a/d.ts\n+++ b/d.ts\n@@ -1 +1 @@\n-old\n+new' })]);
  const files = collectFileChanges(messages, results, '/project');
  assert.equal(files.length, 1); assert.equal(files[0].label, 'd.ts');
  assert.equal(files[0].added, 1); assert.equal(files[0].removed, 1);
});
test('same file is grouped, duplicate calls excluded, and unknown write deltas stay unknown', () => {
  const edit = call('edit', 'edit', './src/a.ts');
  const write = call('write', 'write', '/project/src/a.ts'); write.arguments.content = 'replacement\n';
  const files = collectFileChanges([message([edit, edit, write])], new Map([result('edit', {diff:'-1 old\n+1 new'}), result('write')]), '/project');
  assert.equal(files.length, 1); assert.equal(files[0].operations.length, 2);
  assert.equal(files[0].completeCounts, false); assert.equal(files[0].operations[1].content, 'replacement\n');
});
test('unified diff headers are excluded but plus-prefixed source lines still count', () => {
  const files = collectFileChanges([message([call('a','edit','a.ts')])],new Map([result('a',{patch:'--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n---value\n+++value'})]));
  assert.equal(files[0].added,1); assert.equal(files[0].removed,1);
});

test('turn diffs match by answer timestamp, and legacy end-of-run stamps fall back to the turn window', async () => {
  const { findTurnDiff } = await import('../../web/src/features/conversation/diff-and-trace/file-changes.ts');
  const diff = (at) => ({ at, files: [], totalAdded: 0, totalRemoved: 0 });

  // 新数据：diff.at 就是本轮最后一条助手消息的 timestamp。
  assert.equal(findTurnDiff([diff(500)], { from: 500, until: 900 })?.at, 500);
  // 旧数据：at 比消息晚几十秒，但仍在「下一条用户消息」之前。
  assert.equal(findTurnDiff([diff(530)], { from: 500, until: 900 })?.at, 530);
  // 下一轮的 diff 不能挂到这一轮上。
  assert.equal(findTurnDiff([diff(950)], { from: 500, until: 900 }), undefined);
  // 同一窗口内取最早的一条。
  assert.equal(findTurnDiff([diff(560), diff(520)], { from: 500, until: 900 })?.at, 520);
  // 缺少时间戳或没有 diff 时不匹配。
  assert.equal(findTurnDiff([diff(520)], {}), undefined);
  assert.equal(findTurnDiff(undefined, { from: 500, until: 900 }), undefined);
});

test('a whole-file write records its line count for the fallback label', async () => {
  const { writtenLineCount } = await import('../../web/src/features/conversation/diff-and-trace/file-changes.ts');
  assert.equal(writtenLineCount('a\nb\nc\n'), 3);
  assert.equal(writtenLineCount('a\r\nb'), 2);
  assert.equal(writtenLineCount(''), 0);

  const write = call('w', 'write', 'notes.md');
  write.arguments.content = 'one\ntwo\nthree\n';
  const files = collectFileChanges([message([write])], new Map([result('w')]), '/project');
  assert.equal(files.length, 1);
  assert.equal(files[0].completeCounts, false);
  assert.equal(files[0].lines, 3);
});

test('the last whole-file write wins when a path is written twice', () => {
  const first = call('w1', 'write', 'notes.md');
  first.arguments.content = 'a\nb\nc\n';
  const second = call('w2', 'write', 'notes.md');
  second.arguments.content = 'a\n';
  const files = collectFileChanges([message([first, second])], new Map([result('w1'), result('w2')]), '/project');
  assert.equal(files.length, 1);
  assert.equal(files[0].lines, 1);
});

test('indexTurnDiffs maps each assistant turn once', async () => {
  const { indexTurnDiffs } = await import('../../web/src/features/conversation/diff-and-trace/file-changes.ts');
  const diff = (at) => ({ at, files: [], totalAdded: 0, totalRemoved: 0 });
  const turns = [
    { kind: 'user', message: { timestamp: 1 } },
    { kind: 'assistant', messages: [{ timestamp: 500 }] },
    { kind: 'user', message: { timestamp: 900 } },
    { kind: 'assistant', messages: [{ timestamp: 950 }] },
  ];
  const map = indexTurnDiffs(turns, [diff(500), diff(960)], [900, 900, Infinity, Infinity]);
  assert.equal(map.get(1)?.at, 500);
  assert.equal(map.get(3)?.at, 960);
  assert.equal(map.has(0), false);
});


test('path matching aligns tool labels with git snapshot paths', async () => {
  const { sameChangePath, synthesizeWritePatch, toolFilePatch } = await import('../../web/src/features/conversation/diff-and-trace/file-changes.ts');
  assert.equal(sameChangePath({ path: '/repo/docs/PLAN.md', label: 'docs/PLAN.md' }, { path: '/work/docs/PLAN.md', label: 'PLAN.md' }), true);
  assert.equal(sameChangePath({ label: 'dsh-workbench/docs/PLAN.md' }, { label: 'PLAN.md' }), true);
  assert.equal(sameChangePath({ label: 'src/a.ts' }, { label: 'lib/a.ts' }), false);

  const patch = synthesizeWritePatch('docs/PLAN.md', 'one\ntwo\nthree\n');
  assert.match(patch, /\+one/);
  assert.match(patch, /\+three/);
  assert.match(patch, /@@ -0,0 \+1,3 @@/);

  const file = {
    label: 'notes.md',
    operations: [{ id: 'w', content: 'hello\nworld\n' }],
  };
  const synthesized = toolFilePatch(file);
  assert.match(synthesized, /\+hello/);
  assert.match(synthesized, /\+world/);
});

test('a mixed review keeps Git files and the numbered edit output outside the snapshot', () => {
  const gitFile = { path: '/project/a.ts', label: 'a.ts', status: 'modified', added: 3, removed: 2 };
  const git = { at: 20, snapshot: { before: 'old', after: 'new', root: '/project' }, files: [gitFile] };
  const diff = '-1 before\n+1 after';
  const tools = collectFileChanges([message([call('edit', 'edit', '/other/b.ts')])], new Map([result('edit', { diff })]));
  const { review } = buildChangeReview(git, tools, 18, 10);
  assert.equal(review.at, 20);
  assert.equal(review.sourceEntry, 10);
  assert.deepEqual([review.totalAdded, review.totalRemoved], [4, 3]);
  assert.equal(review.files[0].toolOnly, undefined);
  assert.equal(review.files[1].toolOnly, true);
  assert.equal(review.files[1].patch, diff);
  assert.deepEqual(withChangeReview([git], review), [review]);
  assert.deepEqual(withChangeReview([], review), [review]);
});

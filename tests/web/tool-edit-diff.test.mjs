import assert from 'node:assert/strict';
import test from 'node:test';
import {
  countPatchLines,
  resolveToolDiffFile,
  synthesizeEditPatch,
} from '../../web/src/features/conversation/tasks/tool-edit-diff.ts';

test('resolveToolDiffFile prefers unified patch from tool result details', () => {
  const patch = [
    'diff --git a/api/routes.py b/api/routes.py',
    '--- a/api/routes.py',
    '+++ b/api/routes.py',
    '@@ -10,3 +10,4 @@',
    ' def foo():',
    '-    return 1',
    '+    value = 2',
    '+    return value',
  ].join('\n');
  const file = resolveToolDiffFile(
    'edit',
    { path: '/repo/api/routes.py' },
    {
      role: 'toolResult',
      toolCallId: 't1',
      toolName: 'edit',
      content: [{ type: 'text', text: 'Successfully replaced 1 block(s) in /repo/api/routes.py.' }],
      details: { patch },
      timestamp: 0,
    },
  );
  assert.ok(file);
  assert.equal(file.added, 2);
  assert.equal(file.removed, 1);
  assert.equal(file.toolOnly, false);
  assert.equal(file.patch, patch);
});

test('resolveToolDiffFile synthesizes unified diff from edit arguments when details.patch is absent', () => {
  const file = resolveToolDiffFile('edit', {
    path: '/repo/auth/identity.py',
    edits: [{ oldText: 'a = 1\nb = 2', newText: 'a = 1\nb = 3\nc = 4' }],
  });
  assert.ok(file);
  assert.equal(file.added, 3);
  assert.equal(file.removed, 2);
  assert.equal(file.toolOnly, false);
  assert.match(file.patch || '', /^@@ -1,2 \+1,3 @@/m);
});

test('resolveToolDiffFile synthesizes new-file diff for write calls', () => {
  const file = resolveToolDiffFile('write', {
    path: '/repo/hello.ts',
    content: 'export const x = 1;\nexport const y = 2;\n',
  });
  assert.ok(file);
  assert.equal(file.added, 2);
  assert.equal(file.removed, 0);
  assert.match(file.patch || '', /\+export const x = 1;/);
});

test('countPatchLines counts only hunk additions and deletions', () => {
  const patch = synthesizeEditPatch('demo.py', [{ oldText: 'old', newText: 'new1\nnew2' }]);
  assert.deepEqual(countPatchLines(patch), { added: 2, removed: 1 });
});

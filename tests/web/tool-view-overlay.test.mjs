import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);

function compile(relative) {
  const url = new URL(relative, import.meta.url);
  const context = { exports: {}, require: id => (id.startsWith('.') ? {} : require(id)) };
  const { outputText } = ts.transpileModule(readFileSync(url, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  runInNewContext(outputText, context, { filename: url.pathname });
  return context.exports;
}

const { isToolViewOverlayPresent } = compile('../../web/src/features/tool-window/tool-view-overlay.ts');

function fakeRoot(match) {
  const calls = [];
  return { calls, querySelector(selector) { calls.push(selector); return match(selector); } };
}

test('isToolViewOverlayPresent checks menus, toasts and dialogs with a single query', () => {
  const root = fakeRoot(() => null);
  assert.equal(isToolViewOverlayPresent(root), false);
  assert.deepEqual(root.calls, ['[role="menu"], .pi-toast-layer, dialog[open], [role="dialog"]:not([hidden])']);
});

test('isToolViewOverlayPresent reports any matched overlay and normalizes a miss to false', () => {
  for (const fragment of ['[role="menu"]', '.pi-toast-layer', 'dialog[open]', '[role="dialog"]:not([hidden])']) {
    const matched = fakeRoot(selector => (selector.includes(fragment) ? {} : null));
    assert.equal(isToolViewOverlayPresent(matched), true, fragment);
  }
  assert.equal(isToolViewOverlayPresent(fakeRoot(() => undefined)), false);
});

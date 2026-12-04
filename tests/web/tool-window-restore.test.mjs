import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const require = createRequire(import.meta.url);

function compile(relative, imports, options = {}) {
  const url = new URL(relative, import.meta.url);
  const source = readFileSync(url, 'utf8') + (options.extraSource || '');
  const context = {
    exports: {},
    window: options.window,
    require(id) {
      if (Object.hasOwn(imports, id)) return imports[id];
      return id.startsWith('.') ? {} : require(id);
    },
  };
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  runInNewContext(outputText, context, { filename: url.pathname });
  return context.exports;
}

test('restored browser, terminal and plugin render an open button instead of mounting their content', () => {
  const { ToolContent } = compile('../../web/src/features/tool-window/ToolWindow.tsx', {
    react: { ...React, lazy: () => () => React.createElement('div', { 'data-mounted-tool': true }) },
    '../../shared/settings/SettingsToast': { useSettingsToast: () => () => {} },
    '../../shared/lib/surface-visibility': { SurfaceActiveContext: React.createContext(true) },
    '../../shared/lib/preferences': { resolveTheme: () => 'light' },
    '../../shared/lib/shortcuts': { normalizeShortcuts: () => ({}) },
    '../terminal/terminal-themes': { resolveEffectiveTerminalThemeId: () => 'theme' },
  }, { extraSource: '\nexport { ToolContent };' });
  for (const kind of ['browser', 'terminal', 'extension']) {
    const render = suspended => renderToStaticMarkup(React.createElement(ToolContent, {
      tab: { id: kind, kind, panelId: 'plugin', suspended },
      context: { key: 'studio' }, snapshot: { items: [{ slot: 'tool.view', id: 'plugin', view: {} }] },
      selected: true, keepRenderer: true, active: true, preferences: {},
    }));
    assert.match(render(true), /打开此标签页/);
    assert.doesNotMatch(render(true), /data-mounted-tool/);
    assert.match(render(false), /data-mounted-tool/);
  }
});

test('quit confirmation keeps tabs by default and only clears them after opting in', () => {
  let index = 0;
  const state = [];
  let onQuit;
  const responses = [];
  const { QuitConfirmDialog } = compile('../../web/src/shell/layout/QuitConfirmDialog.tsx', {
    react: {
      useState(initial) {
        const slot = index++;
        if (!(slot in state)) state[slot] = initial;
        return [state[slot], value => { state[slot] = value; }];
      },
      useEffect(effect) { if (!onQuit) effect(); },
    },
    '../../shared/ui/DetailDialog': { DetailDialog: 'div' },
  }, { window: { piApi: {
    onQuitConfirmRequest(listener) { onQuit = listener; },
    async respondQuitConfirm(response) { responses.push(response); },
  } } });
  const render = () => { index = 0; return QuitConfirmDialog(); };
  const request = { requestId: 'quit', activity: { totalRunningTerminals: 1, tunnelCount: 0, terminals: [] } };
  assert.equal(render(), null);
  onQuit(request);
  const controls = () => {
    const [, body, footer] = render().props.children(() => {}).props.children;
    const [, option] = body.props.children;
    const [checkbox] = option.props.children;
    const [, confirm] = footer.props.children;
    return { checkbox, confirm };
  };
  assert.equal(controls().checkbox.props.checked, false);
  controls().confirm.props.onClick();
  assert.equal(responses.at(-1).action, 'quit');
  onQuit(request);
  controls().checkbox.props.onChange({ target: { checked: true } });
  controls().confirm.props.onClick();
  assert.equal(responses.at(-1).action, 'quit-clear');
  onQuit(request);
  assert.equal(controls().checkbox.props.checked, false);
});

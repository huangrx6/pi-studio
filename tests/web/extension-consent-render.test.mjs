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
  const source = fs.readFileSync(new URL(relative, import.meta.url), 'utf8');
  const context = {
    exports: {},
    require: id => id.endsWith('.css') ? {} : imports[id] ?? require(id),
  };
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, context);
  return context.exports;
}

const { ExtensionConsentDialog } = compile('../../web/src/features/extensions/ExtensionConsentDialog.tsx', {
  '../../shared/ui/ConfirmDialog': {
    ConfirmShell: ({ label, role, children }) => React.createElement('dialog', { 'aria-label': label, role }, children),
  },
});

const basePayload = {
  action: 'settings',
  grant: '信任扩展',
  name: '任务看板',
  id: 'user:studio.task-board',
  version: '2.1.6',
  scope: 'user',
  cwd: '',
  source: '/Users/demo/.pi-studio/plugins/studio.task-board/2.1.6/extension/pi-studio.extension.json',
  contentHash: 'd9d4f1025e17c3e8d6c9783c6a4cc9c29d157cd20398bb227420bd9147ed960a',
  executable: true,
  requiresPublisherTrust: false,
  publisherTrust: '',
  theme: 'dark',
};

test('ExtensionConsentDialog renders unified app dialog with trust metadata and executable warning', () => {
  const html = renderToStaticMarkup(React.createElement(ExtensionConsentDialog, {
    payload: basePayload,
    onRespond() {},
  }));
  assert.match(html, /role="alertdialog"/);
  assert.match(html, /信任扩展「任务看板」？/);
  assert.match(html, /此扩展会在 Electron 主进程运行，可访问当前用户有权限访问的本机资源。/);
  assert.match(html, /user:studio\.task-board @ 2\.1\.6/);
  assert.match(html, /<dt>安装范围<\/dt><dd>用户<\/dd>/);
  assert.match(html, /d9d4f1025e17c3e8d6c9783c6a4cc9c29d157cd20398bb227420bd9147ed960a/);
  assert.match(html, /class="confirm-cancel">取消<\/button>/);
  assert.match(html, /class="confirm-accept">信任扩展<\/button>/);
});

test('ExtensionConsentDialog renders project scope and publisher trust when required', () => {
  const html = renderToStaticMarkup(React.createElement(ExtensionConsentDialog, {
    payload: {
      ...basePayload,
      action: 'install',
      grant: '安装并信任',
      scope: 'project',
      cwd: '/workspace/demo',
      executable: false,
      requiresPublisherTrust: true,
      publisherTrust: 'Studio · key-1',
    },
    onRespond() {},
  }));
  assert.match(html, /安装并信任「任务看板」？/);
  assert.doesNotMatch(html, /此扩展会在 Electron 主进程运行/);
  assert.match(html, /项目 · \/workspace\/demo/);
  assert.match(html, /发布者公钥/);
  assert.match(html, /Studio · key-1/);
});

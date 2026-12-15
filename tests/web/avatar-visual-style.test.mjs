import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

function load(file, portraits) {
  const source = new URL(`../../web/src/features/${file}`, import.meta.url);
  const require = createRequire(source);
  const context = {
    exports: {},
    glob(pattern) {
      const folder = pattern.replace('*.svg', '');
      const files = readdirSync(new URL(folder, source)).filter(file => file.endsWith('.svg'));
      return Object.fromEntries(files.map(file => [folder + file, folder.slice(1) + file]));
    },
    require(id) {
      if (id.endsWith('.css')) return {};
      if (id.endsWith('/role-avatars')) return portraits;
      return require(id);
    },
  };
  const compiled = ts.transpileModule(readFileSync(source, 'utf8'), {
    compilerOptions: { esModuleInterop: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText.replaceAll('import.meta.glob', 'glob');
  runInNewContext(compiled, context, { filename: source.pathname });
  return context.exports;
}

const portraits = load('subagents/role-avatars.ts');

test('both avatar components render the same 36 portraits with a valid fallback', () => {
  assert.equal(portraits.avatarEntries.length, 36);
  for (const [feature, component] of [['team', 'TeamBotAvatar'], ['subagents', 'SubagentAvatar']]) {
    const Avatar = load(`${feature}/${component}.tsx`, portraits)[component];
    function render(id) {
      const html = renderToStaticMarkup(React.createElement(Avatar, { id }));
      return html.match(/\bsrc="([^"]+)"/)?.[1];
    }
    for (const [id] of portraits.avatarEntries) assert.equal(render(id), `/avatars/${id}.svg`);
    for (const id of [undefined, 'missing', 'constructor']) assert.equal(render(id), '/avatars/weave-01.svg');
  }
});

test('new agents prefer unused portraits, then the least used portrait', () => {
  const agents = portraits.avatarEntries.map(([avatarId]) => ({ avatarId }));
  assert.equal(portraits.nextAvatar(agents.slice(0, 5)), 'weave-06');
  assert.equal(portraits.nextAvatar([...agents, agents[0]]), 'weave-02');
});

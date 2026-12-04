import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const catalog = feature => JSON.parse(readFileSync(new URL(`../../assets/settings/${feature}-avatars.json`, import.meta.url), 'utf8'));
const avatarIds = feature => Object.values(catalog(feature)).flatMap(group => Object.keys(group));

function loadAvatarComponent(feature, component) {
  const source = new URL(`../../web/src/features/${feature}/${component}.tsx`, import.meta.url);
  const context = {
    exports: {},
    style: 'sculpture',
    glob(pattern) {
      const folder = pattern.replace('*.webp', '');
      const files = readdirSync(new URL(folder, source)).filter(file => file.endsWith('.webp'));
      return Object.fromEntries(files.map(file => [folder + file, folder.slice(1) + file]));
    },
    require(id) {
      if (id === '../../shared/lib/visual-style') return { useVisualStyle: () => context.style };
      if (id.endsWith('.css')) return {};
      return require(id);
    },
  };
  const compiled = ts.transpileModule(readFileSync(source, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText.replaceAll('import.meta.glob', 'glob');
  runInNewContext(compiled, context, { filename: source.pathname });
  return (id, style) => {
    context.style = style;
    const html = renderToStaticMarkup(React.createElement(context.exports[component], { id }));
    return html.match(/\bsrc="([^"]+)"/)?.[1];
  };
}

test('team and subagent portraits render both styles under a single catalog ID', () => {
  for (const [feature, catalogName, component] of [
    ['team', 'team', 'TeamBotAvatar'],
    ['subagents', 'subagent', 'SubagentAvatar'],
  ]) {
    const render = loadAvatarComponent(feature, component);
    for (const id of avatarIds(catalogName)) {
      assert.equal(render(id, 'sculpture'), `/avatars/${id}.webp`);
      assert.equal(render(id, 'pop3d'), `/avatars/pop3d/${id}.webp`);
    }
  }
});

test('the team fallback portrait preserves its identity when switching styles', () => {
  const render = loadAvatarComponent('team', 'TeamBotAvatar');
  for (const id of [undefined, 'legacy-avatar-id']) {
    const sculpture = render(id, 'sculpture');
    assert.match(sculpture, /^\/avatars\/[^/]+\.webp$/);
    assert.equal(render(id, 'pop3d'), sculpture.replace('/avatars/', '/avatars/pop3d/'));
  }
});

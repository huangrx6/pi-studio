/** Render the shared components offline at their natural sizes, including the pre-React mark. */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const output = resolve('.qa/loading');
mkdirSync(output, { recursive: true });
const vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, watch: null },
  cacheDir: resolve(output, 'vite'), esbuild: { jsx: 'automatic' }, optimizeDeps: { noDiscovery: true } });
const render = (Component, props, label) => renderToStaticMarkup(createElement(Component, props, label));
const file = resolve(output, 'preview.html');
try {
  const { LoadingIndicator, LoadingState, LoadingMark } = await vite.ssrLoadModule('/web/src/shared/ui/LoadingState.tsx');
  const { PageLoading } = await vite.ssrLoadModule('/web/src/shared/ui/PageLoading.tsx');
  const launch = readFileSync('web/index.html', 'utf8').match(/<div class="launch-wordmark".*?<\/div>/)[0];
  assert.ok(launch.includes(render(LoadingMark).replace(' aria-hidden="true"', '')));
  const logo = readFileSync('assets/pi-mark.svg').toString('base64');
  const css = ['styles/typography', 'styles/icon-sizes', 'styles/tokens', 'styles/palette', 'shared/styles/pi-mark',
    'shell/styles/launch-screen', 'styles/loading', 'shared/styles/page-loading']
    .map(name => readFileSync('web/src/' + name + '.css', 'utf8')).join('\n')
    .replace(/^@import .*$/gm, '').replaceAll('../../../../assets/pi-mark.svg', 'data:image/svg+xml;base64,' + logo);
  writeFileSync(file, `<!doctype html><html lang="zh-CN" data-theme="light"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Weave · 加载动效</title>
<style>${css}
*{box-sizing:border-box}body{margin:0;background:var(--surface-chrome);color:var(--text);font:var(--font-body)}
main{max-width:840px;margin:auto;padding:32px}header,nav,button{display:flex;align-items:center;gap:10px}
header{justify-content:space-between;flex-wrap:wrap;margin-bottom:24px}
h1{font:var(--font-title);margin:0}button{font:var(--font-label);padding:8px 12px;border-radius:var(--radius-control);cursor:pointer;color:inherit;background:var(--surface-canvas);border:1px solid var(--border)}
section{display:grid;grid-template-columns:1.4fr 1fr;gap:14px}article{position:relative;background:var(--surface-canvas);border:1px solid var(--border);border-radius:var(--radius-card);display:grid;place-items:center;min-height:170px}
article:first-child{grid-row:span 2}small{position:absolute;left:16px;top:12px;font:var(--font-description);color:var(--muted);z-index:6}
footer{display:flex;align-items:center;gap:26px}footer button{background:var(--button-bg);color:var(--paper-white);cursor:default}
@media(max-width:650px){main{padding:16px}section{grid-template-columns:1fr}article:first-child{min-height:250px}}
</style><main><header><h1>Weave · 加载动效</h1><nav><button id="theme">切换深浅色</button><button id="motion">减少动态效果</button></nav></header><section>
<article><small>页面</small>${render(PageLoading, {}, '正在读取计划…')}</article>
<article><small>启动</small>${launch}</article>
<article><small>侧栏</small>${render(LoadingState, { variant: 'panel' }, '正在打开文件…')}</article>
<article><small>内容区</small>${render(LoadingState, { variant: 'section' }, '正在读取模型…')}</article>
<article><small>行内与按钮</small><footer>${render(LoadingState, {}, '正在连接…')}<button disabled>${render(LoadingIndicator, { size: 14 })}保存中</button></footer></article>
</section></main><script>
const root = document.documentElement.dataset;
document.querySelector('#theme').onclick = () => root.theme = root.theme === 'light' ? 'dark' : 'light';
document.querySelector('#motion').onclick = e => {
  root.reducedMotion = String(root.reducedMotion !== 'true');
  e.target.textContent = root.reducedMotion === 'true' ? '恢复动态效果' : '减少动态效果';
};
</script></html>`);
} finally {
  await vite.close();
}

const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage({ viewport: { width: 840, height: 660 }, reducedMotion: 'no-preference' });
  await page.goto(pathToFileURL(file).href);
  await page.waitForTimeout(600);
  const marks = page.locator('.loading-weave,.loading-indicator');
  const counts = () => marks.evaluateAll(els => els.map(el => el.getAnimations({ subtree: true }).filter(a => a.animationName === 'weave-thread').length));
  assert.deepEqual(await counts(), Array(6).fill(3));
  const boxes = () => marks.evaluateAll(els => els.map(el => el.getBoundingClientRect().toJSON()));
  const initial = await boxes();
  assert.deepEqual(initial.map(b => b.width), [48, 44, 31, 24, 13, 14]);
  for (const theme of ['light', 'dark']) {
    await page.screenshot({ path: resolve(output, theme + '.png') });
    await page.click('#theme');
    await page.waitForTimeout(250);
    assert.deepEqual(await boxes(), initial);
  }
  await page.click('#motion');
  assert.deepEqual(await counts(), Array(6).fill(0));
  await page.click('#motion');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.deepEqual(await counts(), Array(6).fill(0));
  console.log('6 loading surfaces, both themes, stable bounds and both reduced-motion settings passed');
} finally {
  await browser.close();
}

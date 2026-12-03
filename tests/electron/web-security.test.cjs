const assert = require('node:assert/strict');
const test = require('node:test');
const { pathToFileURL } = require('node:url');
const {
  isTrustedRendererPermission,
  isTrustedRendererUrl,
  rendererContentSecurityPolicy,
} = require('../../electron/main/core/web-security.cjs');

test('production renderer CSP enables only the capabilities Pi Studio uses', () => {
  const policy = rendererContentSecurityPolicy();
  assert.match(policy, /default-src 'none'/);
  assert.match(policy, /script-src 'self'/);
  assert.doesNotMatch(policy, /unsafe-eval/);
  assert.doesNotMatch(policy.split('; ').find(directive => directive.startsWith('script-src ')), /nonce-|unsafe-inline/);
  assert.match(policy, /object-src 'none'/);
  assert.match(policy, /frame-src pi-ext: blob:/);
  assert.match(policy, /frame-ancestors 'none'/);
  assert.match(policy, /img-src [^;]*pi-media:[^;]*https:[^;]*http:/);
});

test('development renderer permits the marked Vite preamble without permitting arbitrary inline scripts', () => {
  const scriptPolicy = rendererContentSecurityPolicy({ dev: true }).split('; ').find(directive => directive.startsWith('script-src '));
  assert.match(scriptPolicy, /'nonce-pi-studio-dev'/);
  assert.doesNotMatch(scriptPolicy, /unsafe-inline/);
});

test('renderer navigation is limited to the app URL', () => {
  const productionUrl = pathToFileURL('/Applications/Pi Studio.app/dist/renderer/index.html').href;
  assert.equal(isTrustedRendererUrl(productionUrl, { productionUrl }), true);
  assert.equal(isTrustedRendererUrl('https://example.com', { productionUrl }), false);
  assert.equal(isTrustedRendererUrl(`${productionUrl}?x=1`, { productionUrl }), false);
  assert.equal(isTrustedRendererUrl('http://127.0.0.1:5180/settings', {
    dev: true,
    devUrl: 'http://127.0.0.1:5180/',
  }), true);
  assert.equal(isTrustedRendererUrl('http://127.0.0.1:9999/', {
    dev: true,
    devUrl: 'http://127.0.0.1:5180/',
  }), false);
});

test('renderer permission check allows main & tool windows on file:/// origin while blocking subframes and external sites', () => {
  const indexUrl = pathToFileURL('/Applications/Pi Studio.app/dist/renderer/index.html').href;
  const toolsUrl = pathToFileURL('/Applications/Pi Studio.app/dist/renderer/tools.html').href;
  const options = { productionUrls: [indexUrl, toolsUrl] };

  // Packaged main window & tool window with Chromium origin-only "file:///" requestingUrl
  assert.equal(isTrustedRendererPermission({
    requestingUrl: 'file:///',
    webContentsUrl: indexUrl,
    requestingOrigin: 'file:///',
    isMainFrame: true,
  }, options), true);
  assert.equal(isTrustedRendererPermission({
    requestingUrl: 'file:///',
    webContentsUrl: toolsUrl,
    requestingOrigin: 'file:///',
    isMainFrame: true,
  }, options), true);
  assert.equal(isTrustedRendererPermission({
    requestingUrl: toolsUrl,
    webContentsUrl: toolsUrl,
    isMainFrame: true,
  }, options), true);

  // Extension iframe / subframe and external pages remain strictly rejected
  assert.equal(isTrustedRendererPermission({
    requestingUrl: 'pi-ext://studio.notes-library/index.html',
    webContentsUrl: toolsUrl,
    isMainFrame: false,
  }, options), false);
  assert.equal(isTrustedRendererPermission({
    requestingUrl: 'file:///',
    webContentsUrl: toolsUrl,
    isMainFrame: false,
  }, options), false);
  assert.equal(isTrustedRendererPermission({
    requestingUrl: 'https://example.com/page',
    webContentsUrl: toolsUrl,
    isMainFrame: true,
  }, options), false);
});

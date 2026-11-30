/**
 * `local-html` 是 file:// 放行的唯一闸门（窗口导航、工具面板、浏览器会话都过它），
 * 但之前没有任何用例：改坏包含校验或忘记 realpath 不会有测试变红。
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const test = require('node:test');

const {
  isAllowedLocalHtmlUrl,
  resolveLocalHtmlAsset,
  resolveLocalHtmlDocument,
} = require('../../electron/main/domains/browser/local-html.cjs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-local-html-'));
const site = path.join(root, 'site');
fs.mkdirSync(path.join(site, 'pages'), { recursive: true });
fs.mkdirSync(path.join(root, 'outside'), { recursive: true });
fs.writeFileSync(path.join(site, 'index.html'), '<html></html>');
fs.writeFileSync(path.join(site, 'pages', 'detail.html'), '<html></html>');
fs.writeFileSync(path.join(site, 'app.js'), 'console.log(1);');
fs.writeFileSync(path.join(site, 'pages', 'app.js'), 'console.log(1);');
fs.writeFileSync(path.join(root, 'outside', 'secret.html'), '<html></html>');
fs.writeFileSync(path.join(root, 'outside', 'secret.js'), 'console.log(2);');

test.after(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const url = (target) => pathToFileURL(target).href;

test('html documents inside regular folders are allowed', () => {
  assert.equal(isAllowedLocalHtmlUrl(url(path.join(site, 'index.html'))), true);
  // 解析结果经过 realpath：macOS 的 /var 会被展开成 /private/var。
  assert.equal(
    resolveLocalHtmlDocument(url(path.join(site, 'pages', 'detail.html'))),
    fs.realpathSync(path.join(site, 'pages', 'detail.html')),
  );
});

test('non-html files and protected locations are refused', () => {
  assert.equal(isAllowedLocalHtmlUrl(url(path.join(site, 'app.js'))), false);
  const protectedFile = path.join(os.homedir(), '.ssh', 'id_rsa');
  assert.equal(isAllowedLocalHtmlUrl(url(protectedFile)), false);
});

test('assets are limited to the document directory', () => {
  const document = path.join(site, 'pages', 'detail.html');
  const documentRoot = path.dirname(document);
  assert.equal(
    resolveLocalHtmlAsset(url(path.join(site, 'pages', 'app.js')), documentRoot),
    fs.realpathSync(path.join(site, 'pages', 'app.js')),
  );
  assert.equal(resolveLocalHtmlAsset(url(path.join(site, 'app.js')), documentRoot), null);
  assert.equal(resolveLocalHtmlAsset(url(path.join(root, 'outside', 'secret.js')), documentRoot), null);
});

test('a symlink cannot smuggle an outside asset into the document directory', () => {
  const link = path.join(site, 'pages', 'linked.js');
  try {
    fs.symlinkSync(path.join(root, 'outside', 'secret.js'), link);
  } catch (error) {
    if (process.platform === 'win32') {
      // Windows 无权限时跳过符号链接分支。
      return;
    }
    throw error;
  }
  const documentRoot = path.join(site, 'pages');
  // realpath 之后已在受管目录之外，因此既不放行也不返回外部路径。
  assert.equal(resolveLocalHtmlAsset(url(link), documentRoot), null);
});

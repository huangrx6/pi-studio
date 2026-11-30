/**
 * 插件目录来源也要受 zip 来源同一组上限约束。
 *
 * `copyTree` 会先整份复制再校验：一个含超大文件的目录会把主进程内存与磁盘一起吃掉，
 * 所以安装前必须先按 stat 预检。
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, after } = require('node:test');
const { installElectronSafeStorage } = require('./helpers/electron-safe-storage.cjs');
installElectronSafeStorage({ after });

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-plugin-limits-'));
process.env.PI_STUDIO_USER_DATA = path.join(root, 'data');
process.env.PI_STUDIO_DB = path.join(root, 'data', 'studio.sqlite');

const { closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const {
  PLUGIN_PACKAGE_LIMITS,
  assertDirectoryWithinLimits,
  preparePluginInstall,
} = require('../../electron/main/domains/plugins/plugin-distribution.cjs');

after(() => {
  closeStudioDatabase();
  fs.rmSync(root, { recursive: true, force: true });
});

function tinyLimits(overrides) {
  return { maxEntries: 2, maxExtractedBytes: 16, maxFileBytes: 8, ...overrides };
}

test('the pre-scan enforces entry, per-file and total limits', () => {
  const directory = path.join(root, 'tree');
  fs.mkdirSync(path.join(directory, 'nested'), { recursive: true });
  fs.writeFileSync(path.join(directory, 'a.txt'), '123456');
  fs.writeFileSync(path.join(directory, 'nested', 'b.txt'), '123456');

  const ok = tinyLimits({ maxEntries: 10, maxExtractedBytes: 100 });
  assert.equal(assertDirectoryWithinLimits(directory, ok).entries, 3);
  assert.throws(
    () => assertDirectoryWithinLimits(directory, tinyLimits({ maxEntries: 2 })),
    (error) => error.code === 'PLUGIN_PACKAGE_TOO_LARGE',
  );
  assert.throws(
    () => assertDirectoryWithinLimits(directory, tinyLimits({ maxFileBytes: 5 })),
    (error) => error.code === 'PLUGIN_PACKAGE_TOO_LARGE',
  );
  assert.throws(
    () => assertDirectoryWithinLimits(directory, tinyLimits({ maxExtractedBytes: 8 })),
    (error) => error.code === 'PLUGIN_PACKAGE_TOO_LARGE',
  );
});

test('installing a local directory with an oversized file is refused before copying', async () => {
  const source = path.join(root, 'oversized-plugin');
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(source, 'pi-studio.plugin.json'), `${JSON.stringify({
    id: 'oversized-plugin',
    name: 'Oversized',
    version: '1.0.0',
    provides: {},
  }, null, 2)}\n`);
  // 稀疏文件：不占实际磁盘，也不用把 80MB 读进内存。
  const blob = path.join(source, 'blob.bin');
  fs.writeFileSync(blob, '');
  fs.truncateSync(blob, PLUGIN_PACKAGE_LIMITS.maxFileBytes + 1);

  await assert.rejects(
    () => preparePluginInstall(source),
    (error) => error.code === 'PLUGIN_PACKAGE_TOO_LARGE',
  );
});

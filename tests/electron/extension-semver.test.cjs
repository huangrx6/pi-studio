/**
 * 扩展 manifest 的 `engines.piStudio` 用这套范围求值。
 *
 * 部分版本号（`^0`、`^0.0`）在 0.x 阶段最容易被写成扩展的兼容声明，caret 语义
 * 必须按 npm semver 向上放宽，否则合法扩展会被判成不兼容。
 */
const assert = require('node:assert/strict');
const test = require('node:test');

const { compareSemver, satisfiesSemver } = require('../../electron/main/domains/extensions/extension-semver.cjs');

test('caret ranges on partial versions widen instead of collapsing', () => {
  const cases = [
    // ^0 → >=0.0.0 <1.0.0
    ['0.0.20', '^0', true],
    ['0.9.9', '^0', true],
    ['1.0.0', '^0', false],
    // ^0.0 → >=0.0.0 <0.1.0
    ['0.0.20', '^0.0', true],
    ['0.0.1', '^0.0', true],
    ['0.1.0', '^0.0', false],
    ['0.0.20', '^0.0.x', true],
    // ^0.0.0 pins the patch
    ['0.0.20', '^0.0.0', false],
    ['0.0.0', '^0.0.0', true],
    // ^0.1 → >=0.1.0 <0.2.0
    ['0.1.5', '^0.1', true],
    ['0.2.0', '^0.1', false],
    // ^0.0.20 stays exact-ish
    ['0.0.20', '^0.0.20', true],
    ['0.0.21', '^0.0.20', false],
    // ordinary 1.x carets
    ['1.2.3', '^1.2', true],
    ['1.2.3', '^1', true],
    ['2.0.0', '^1', false],
  ];
  for (const [version, range, expected] of cases) {
    assert.equal(satisfiesSemver(version, range), expected, `${version} in ${range}`);
  }
});

test('explicit ranges stay unchanged', () => {
  assert.equal(satisfiesSemver('0.0.20', '>=0.0.3 <0.2.0'), true);
  assert.equal(satisfiesSemver('0.1.0', '>=0.0.3 <0.2.0'), true);
  assert.equal(satisfiesSemver('0.2.0', '>=0.0.3 <0.2.0'), false);
  assert.equal(satisfiesSemver('0.0.20', '~0.0'), true);
  assert.equal(satisfiesSemver('0.1.0', '~0.0'), false);
  assert.equal(satisfiesSemver('1.0.0', '>=0.0.1'), true);
});

test('versions compare numerically, not as strings', () => {
  assert.equal(compareSemver('0.0.20', '0.0.9'), 1);
  assert.equal(compareSemver('0.0.9', '0.0.20'), -1);
  assert.equal(compareSemver('1.0.0', '1.0.0'), 0);
});

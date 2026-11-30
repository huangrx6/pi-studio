const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  sourceIconHasLightAndDark,
  verifyCompiledCatalog,
} = require('../../scripts/icons/install-mac-icon.cjs');

const iconDir = path.resolve(__dirname, '../../assets/AppIcon.icon');

test('assets/AppIcon.icon declares both light and dark specializations', () => {
  assert.equal(sourceIconHasLightAndDark(iconDir), true);
});

test('verifyCompiledCatalog accepts macOS 15 fallback when Assets.car contains AppIcon.iconstack', {
  skip: process.platform !== 'darwin',
}, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-mac-icon-test-'));
  try {
    const catalog = path.join(dir, 'Assets.car');
    const iconPlist = path.join(dir, 'icon.plist');
    fs.writeFileSync(catalog, Buffer.from('BOMStore...AppIcon.iconstack...'));
    fs.writeFileSync(
      iconPlist,
      '<?xml version="1.0" encoding="UTF-8"?>\n'
      + '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'
      + '<plist version="1.0"><dict><key>CFBundleIconName</key><string>AppIcon</string></dict></plist>\n',
    );
    assert.doesNotThrow(() => {
      verifyCompiledCatalog({
        catalog,
        iconDir,
        iconPlist,
        name: 'AppIcon',
        env: process.env,
        darwinMajor: 24,
      });
    });
    assert.throws(() => {
      verifyCompiledCatalog({
        catalog,
        iconDir,
        iconPlist,
        name: 'AppIcon',
        env: process.env,
        darwinMajor: 25,
      });
    }, /must contain light and dark macOS icons/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

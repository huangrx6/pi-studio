const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** Install the system-selectable Dock and Finder artwork before the app is signed. */
function installMacIcon(app) {
  const developerDir = process.env.PI_STUDIO_ICON_DEVELOPER_DIR;
  const env = developerDir ? { ...process.env, DEVELOPER_DIR: developerDir } : process.env;
  const developerTool = spawnSync('xcrun', ['--find', 'actool'], { env, stdio: 'ignore' });
  const sdk = spawnSync('xcrun', ['--sdk', 'macosx', '--show-sdk-version'], { env, encoding: 'utf8' });
  const sdkMajor = Number.parseInt(sdk.stdout, 10) || 0;
  if (developerTool.status !== 0 || sdkMajor < 26) {
    const message = 'Xcode 26 or later is required to compile the macOS icon appearance catalog.';
    if (developerDir) throw new Error(`${message} Check ${developerDir}.`);
    console.warn(`${message} Using icon.icns and the running app’s light/dark Dock images.`);
    return;
  }

  const contents = path.join(app, 'Contents');
  const bundlePlist = path.join(contents, 'Info.plist');
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-app-icon-'));
  try {
    const icon = path.resolve(__dirname, '../../assets/AppIcon.icon');
    const name = path.basename(icon, '.icon');
    const minimumSystemVersion = execFileSync('/usr/bin/plutil', [
      '-extract', 'LSMinimumSystemVersion', 'raw', bundlePlist,
    ], { encoding: 'utf8' }).trim();
    execFileSync('xcrun', [
      'actool', '--platform', 'macosx', '--target-device', 'mac', '--app-icon', name,
      '--minimum-deployment-target', minimumSystemVersion, '--lightweight-asset-runtime-mode=enabled',
      '--output-partial-info-plist', path.join(output, 'icon.plist'), '--compile', output, icon,
    ], { env, stdio: 'inherit' });
    const catalog = path.join(output, 'Assets.car');
    const renditions = JSON.parse(execFileSync('xcrun', ['assetutil', '--info', catalog], { env, encoding: 'utf8' }));
    const variants = renditions.filter(item => item.Name === name && item.AssetType === 'IconImageStack');
    const hasLight = variants.some(item => !item.Appearance || ['NSAppearanceNameAqua', 'NSAppearanceNameSystem'].includes(item.Appearance));
    if (!hasLight || !variants.some(item => item.Appearance === 'NSAppearanceNameDarkAqua')) {
      throw new Error(`The compiled ${name} catalog must contain light and dark macOS icons.`);
    }
    fs.copyFileSync(catalog, path.join(contents, 'Resources', 'Assets.car'));
    // Keep electron-builder’s CFBundleIconFile and ICNS for pre-Tahoe systems.
    execFileSync('/usr/bin/plutil', ['-replace', 'CFBundleIconName', '-string', name, bundlePlist]);
  } finally {
    fs.rmSync(output, { recursive: true, force: true });
  }
}

module.exports = { installMacIcon };

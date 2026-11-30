const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function sourceIconHasLightAndDark(iconDir) {
  const manifestPath = path.join(iconDir, 'icon.json');
  if (!fs.existsSync(manifestPath)) return false;
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const fills = Array.isArray(manifest['fill-specializations']) ? manifest['fill-specializations'] : [];
  const hasLightFill = fills.some((item) => !item.appearance);
  const hasDarkFill = fills.some((item) => item.appearance === 'dark');
  const layers = (Array.isArray(manifest.groups) ? manifest.groups : [])
    .flatMap((group) => (Array.isArray(group.layers) ? group.layers : []));
  const imageSpecs = layers.flatMap((layer) => (
    Array.isArray(layer['image-name-specializations']) ? layer['image-name-specializations'] : []
  ));
  const hasLightImage = imageSpecs.some((item) => !item.appearance && item.value);
  const hasDarkImage = imageSpecs.some((item) => item.appearance === 'dark' && item.value);
  return hasLightFill && hasDarkFill && hasLightImage && hasDarkImage;
}

function verifyCompiledCatalog({ catalog, iconDir, iconPlist, name, env, darwinMajor }) {
  if (!fs.existsSync(catalog) || fs.statSync(catalog).size === 0) {
    throw new Error(`actool did not produce a non-empty Assets.car for ${name}.`);
  }
  const declaredName = execFileSync('/usr/bin/plutil', [
    '-extract', 'CFBundleIconName', 'raw', iconPlist,
  ], { encoding: 'utf8' }).trim();
  if (declaredName !== name) {
    throw new Error(`Compiled icon.plist declared CFBundleIconName="${declaredName}", expected "${name}".`);
  }

  const probe = spawnSync('xcrun', ['assetutil', '--info', catalog], { env, encoding: 'utf8' });
  let renditions = [];
  if (probe.status === 0 && probe.stdout) {
    try {
      const parsed = JSON.parse(probe.stdout);
      if (Array.isArray(parsed)) renditions = parsed;
    } catch {
      renditions = [];
    }
  }
  const variants = renditions.filter((item) => item.Name === name && item.AssetType === 'IconImageStack');
  if (variants.length > 0) {
    const hasLight = variants.some((item) => !item.Appearance || ['NSAppearanceNameAqua', 'NSAppearanceNameSystem'].includes(item.Appearance));
    const hasDark = variants.some((item) => item.Appearance === 'NSAppearanceNameDarkAqua');
    if (!hasLight || !hasDark) {
      throw new Error(`The compiled ${name} catalog must contain light and dark macOS icons.`);
    }
    return;
  }

  // On macOS 15 runners compiling with Xcode 26+, /usr/bin/assetutil links against
  // the host macOS 15 CoreUI framework and skips macOS 26 IconImageStack renditions.
  const hostDarwinMajor = darwinMajor ?? (Number.parseInt(os.release(), 10) || 0);
  const skippedByOlderCoreUI = hostDarwinMajor < 25
    && (
      `${probe.stderr || ''}`.includes(`${name}.iconstack`)
      || fs.readFileSync(catalog).includes(Buffer.from(`${name}.iconstack`))
    );
  if (skippedByOlderCoreUI && sourceIconHasLightAndDark(iconDir)) {
    console.warn(
      `Host assetutil (Darwin ${hostDarwinMajor}) cannot inspect macOS 26 IconImageStack renditions; verified non-empty Assets.car (${name}.iconstack), icon.plist, and source light/dark specializations.`,
    );
    return;
  }

  throw new Error(`The compiled ${name} catalog must contain light and dark macOS icons.`);
}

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
    const iconPlist = path.join(output, 'icon.plist');
    const minimumSystemVersion = execFileSync('/usr/bin/plutil', [
      '-extract', 'LSMinimumSystemVersion', 'raw', bundlePlist,
    ], { encoding: 'utf8' }).trim();
    execFileSync('xcrun', [
      'actool', '--platform', 'macosx', '--target-device', 'mac', '--app-icon', name,
      '--minimum-deployment-target', minimumSystemVersion, '--lightweight-asset-runtime-mode=enabled',
      '--output-partial-info-plist', iconPlist, '--compile', output, icon,
    ], { env, stdio: 'inherit' });
    const catalog = path.join(output, 'Assets.car');
    verifyCompiledCatalog({ catalog, iconDir: icon, iconPlist, name, env });
    fs.copyFileSync(catalog, path.join(contents, 'Resources', 'Assets.car'));
    // Keep electron-builder’s CFBundleIconFile and ICNS for pre-Tahoe systems.
    execFileSync('/usr/bin/plutil', ['-replace', 'CFBundleIconName', '-string', name, bundlePlist]);
  } finally {
    fs.rmSync(output, { recursive: true, force: true });
  }
}

module.exports = {
  installMacIcon,
  sourceIconHasLightAndDark,
  verifyCompiledCatalog,
};

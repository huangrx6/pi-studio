const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function readArchitectureFiles(manifest, arch, version, buildId) {
  assert.equal(manifest.version, version, `Unexpected ${arch} updater version`);
  assert.equal(manifest.buildId, buildId, `Unexpected ${arch} updater build ID`);
  assert.equal(manifest.files?.length, 2, `Expected one ${arch} ZIP and DMG`);
  return ['zip', 'dmg'].map(extension => {
    const url = `Pi-Studio-${version}-${arch}.${extension}`;
    const file = manifest.files.find(entry => entry.url === url);
    assert.ok(file, `Missing updater entry for ${url}`);
    assert.match(file.sha512, /^[A-Za-z0-9+/]{86}==$/, `Invalid SHA-512 for ${url}`);
    assert.ok(Number.isSafeInteger(file.size) && file.size > 0, `Invalid size for ${url}`);
    return file;
  });
}

function mergeMacUpdateMetadata(x64, arm64, version, buildId) {
  const [x64Zip, x64Dmg] = readArchitectureFiles(x64, 'x64', version, buildId);
  const [arm64Zip, arm64Dmg] = readArchitectureFiles(arm64, 'arm64', version, buildId);
  // Keep electron-builder's ZIP-first ordering and legacy x64 download fields.
  return {
    ...x64,
    files: [x64Zip, arm64Zip, x64Dmg, arm64Dmg],
    path: x64Zip.url,
    sha512: x64Zip.sha512,
  };
}

if (require.main === module) {
  const [directory, version, buildId] = process.argv.slice(2);
  assert.ok(directory && version && buildId, 'Expected an artifact directory, version and build ID');
  const [x64, arm64] = ['x64', 'arm64'].map(arch => JSON.parse(
    fs.readFileSync(path.join(directory, `latest-mac-${arch}.json`), 'utf8'),
  ));
  const manifest = mergeMacUpdateMetadata(x64, arm64, version, buildId);
  for (const { url, size } of manifest.files) {
    assert.equal(fs.statSync(path.join(directory, url)).size, size, `Unexpected size for ${url}`);
    assert.ok(fs.statSync(path.join(directory, `${url}.blockmap`)).size > 0, `Empty blockmap for ${url}`);
  }
  // JSON is valid YAML and lets the publish job write the feed without installing dependencies.
  fs.writeFileSync(path.join(directory, 'latest-mac.yml'), `${JSON.stringify(manifest, null, 2)}\n`);
}

module.exports = { mergeMacUpdateMetadata };

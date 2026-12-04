const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function verifyMacUpdateMetadata(manifest, version, buildId) {
  assert.equal(manifest.version, version, 'Unexpected macOS updater version');
  assert.equal(manifest.buildId, buildId, 'Unexpected macOS updater build ID');
  assert.equal(manifest.files?.length, 2, 'Expected one arm64 ZIP and DMG');
  const files = ['zip', 'dmg'].map(extension => {
    const url = `Pi-Studio-${version}-arm64.${extension}`;
    const file = manifest.files.find(entry => entry.url === url);
    assert.ok(file, `Missing updater entry for ${url}`);
    assert.match(file.sha512, /^[A-Za-z0-9+/]{86}==$/, `Invalid SHA-512 for ${url}`);
    assert.ok(Number.isSafeInteger(file.size) && file.size > 0, `Invalid size for ${url}`);
    return file;
  });
  const [zip] = files;
  return {
    ...manifest,
    files,
    path: zip.url,
    sha512: zip.sha512,
  };
}

if (require.main === module) {
  const [directory, version, buildId] = process.argv.slice(2);
  assert.ok(directory && version && buildId, 'Expected an artifact directory, version and build ID');
  const source = JSON.parse(fs.readFileSync(path.join(directory, 'latest-mac.json'), 'utf8'));
  const manifest = verifyMacUpdateMetadata(source, version, buildId);
  for (const { url, size } of manifest.files) {
    assert.equal(fs.statSync(path.join(directory, url)).size, size, `Unexpected size for ${url}`);
    assert.ok(fs.statSync(path.join(directory, `${url}.blockmap`)).size > 0, `Empty blockmap for ${url}`);
  }
  // JSON is valid YAML and lets the publish job write the feed without installing dependencies.
  fs.writeFileSync(path.join(directory, 'latest-mac.yml'), `${JSON.stringify(manifest, null, 2)}\n`);
}

module.exports = { verifyMacUpdateMetadata };

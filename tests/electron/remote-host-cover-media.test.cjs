const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  discardHostCoverMedia,
  hostCoverDirectory,
  hostCoverFileNameFromUrl,
  hostCoverMimeTypeForPath,
  hostCoverUrlForFileName,
  importHostCoverMedia,
  isHostCoverUrl,
  resolveHostCoverMediaPath,
} = require('../../electron/main/domains/remote-hosts/host-cover-media.cjs');
const { remoteHostCoversDirectory } = require('../../electron/main/core/studio-paths.cjs');

test('remote host cover accepts only supported raster image extensions', () => {
  assert.equal(hostCoverMimeTypeForPath('/tmp/banner.PNG'), 'image/png');
  assert.equal(hostCoverMimeTypeForPath('/tmp/banner.jpg'), 'image/jpeg');
  assert.equal(hostCoverMimeTypeForPath('/tmp/banner.webp'), 'image/webp');
  assert.equal(hostCoverMimeTypeForPath('/tmp/banner.avif'), 'image/avif');
  assert.equal(hostCoverMimeTypeForPath('/tmp/banner.gif'), 'image/gif');
  assert.equal(hostCoverMimeTypeForPath('/tmp/banner.svg'), null);
  assert.equal(hostCoverMimeTypeForPath('/tmp/banner.mp4'), null);
  assert.equal(hostCoverMimeTypeForPath('/tmp/notes.txt'), null);
});

test('remote host cover URLs stay strictly inside data/remote-host-covers', () => {
  const root = '/tmp/pi-studio-user-data';
  assert.equal(hostCoverDirectory(root), remoteHostCoversDirectory(root));
  assert.equal(
    resolveHostCoverMediaPath(root, 'pi-media://remote-host-cover/host-a.webp'),
    '/tmp/pi-studio-user-data/data/remote-host-covers/host-a.webp',
  );
  assert.equal(isHostCoverUrl('pi-media://remote-host-cover/host-a.webp'), true);
  assert.equal(isHostCoverUrl('pi-media://background/wallpaper.webp'), false);

  assert.throws(
    () => resolveHostCoverMediaPath(root, 'pi-media://remote-host-cover/%2E%2E%2Fsecret.png'),
    /无效|越界|支持/,
  );
  assert.throws(
    () => resolveHostCoverMediaPath(root, 'pi-media://background/wallpaper.png'),
    /支持/,
  );
  assert.throws(
    () => resolveHostCoverMediaPath(root, 'file:///tmp/banner.png'),
    /支持/,
  );
  assert.throws(() => hostCoverFileNameFromUrl('pi-media://remote-host-cover/notes.txt'), /支持/);
});

test('remote host cover import stores inside data/remote-host-covers and cleans up cleanly', async (t) => {
  const temp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'pi-studio-host-cover-'));
  t.after(() => fs.promises.rm(temp, { recursive: true, force: true }));
  const source = path.join(temp, 'Cloud Rack.JPG');
  const userData = path.join(temp, 'studio-root');
  await fs.promises.writeFile(source, 'jpeg-bytes');

  const media = await importHostCoverMedia(userData, source, 'cover-123');
  assert.equal(media.name, 'Cloud Rack.JPG');
  assert.equal(media.mime, 'image/jpeg');
  assert.equal(media.bytes, 10);
  assert.equal(media.url, hostCoverUrlForFileName('cover-123.jpg'));

  const storedPath = resolveHostCoverMediaPath(userData, media.url);
  assert.equal(storedPath, path.join(userData, 'data', 'remote-host-covers', 'cover-123.jpg'));
  assert.equal(await fs.promises.readFile(storedPath, 'utf8'), 'jpeg-bytes');

  assert.equal(await discardHostCoverMedia(userData, media.url), true);
  assert.equal(await discardHostCoverMedia(userData, media.url), false);
  assert.equal(await discardHostCoverMedia(userData, 'pi-media://background/other.png'), false);
});

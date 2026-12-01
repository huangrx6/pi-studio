const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  discardPlanIconMedia,
  importPlanIconMedia,
  isPlanIconUrl,
  planIconDirectory,
  planIconFileNameFromUrl,
  planIconMimeTypeForPath,
  planIconUrlForFileName,
  resolvePlanIconMediaPath,
} = require('../../electron/main/domains/plans/plan-icon-media.cjs');
const { planIconsDirectory } = require('../../electron/main/core/studio-paths.cjs');

test('plan icon media accepts only supported raster image extensions', () => {
  assert.equal(planIconMimeTypeForPath('/tmp/badge.PNG'), 'image/png');
  assert.equal(planIconMimeTypeForPath('/tmp/badge.webp'), 'image/webp');
  assert.equal(planIconMimeTypeForPath('/tmp/badge.jpg'), 'image/jpeg');
  assert.equal(planIconMimeTypeForPath('/tmp/badge.gif'), 'image/gif');
  assert.equal(planIconMimeTypeForPath('/tmp/badge.avif'), 'image/avif');
  assert.equal(planIconMimeTypeForPath('/tmp/badge.svg'), null);
  assert.equal(planIconMimeTypeForPath('/tmp/badge.mp4'), null);
});

test('plan icon URLs stay strictly inside data/plan-icons', () => {
  const root = '/tmp/pi-studio-user-data';
  assert.equal(planIconDirectory(root), planIconsDirectory(root));
  assert.equal(
    resolvePlanIconMediaPath(root, 'pi-media://plan-icon/task-a.png'),
    '/tmp/pi-studio-user-data/data/plan-icons/task-a.png',
  );
  assert.equal(isPlanIconUrl('pi-media://plan-icon/task-a.png'), true);
  assert.equal(isPlanIconUrl('pi-media://remote-host-cover/host-a.png'), false);

  assert.throws(
    () => resolvePlanIconMediaPath(root, 'pi-media://plan-icon/%2E%2E%2Fsecret.png'),
    /无效|越界|支持/,
  );
  assert.throws(
    () => resolvePlanIconMediaPath(root, 'pi-media://background/wall.png'),
    /支持/,
  );
  assert.throws(() => planIconFileNameFromUrl('pi-media://plan-icon/notes.txt'), /支持/);
});

test('plan icon import stores inside data/plan-icons and cleans up cleanly', async (t) => {
  const temp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'pi-studio-plan-icon-'));
  t.after(() => fs.promises.rm(temp, { recursive: true, force: true }));
  const source = path.join(temp, 'Briefing.PNG');
  const userData = path.join(temp, 'studio-root');
  await fs.promises.writeFile(source, 'png-bytes');

  const media = await importPlanIconMedia(userData, source, 'icon-42');
  assert.equal(media.name, 'Briefing.PNG');
  assert.equal(media.mime, 'image/png');
  assert.equal(media.bytes, 9);
  assert.equal(media.url, planIconUrlForFileName('icon-42.png'));

  const storedPath = resolvePlanIconMediaPath(userData, media.url);
  assert.equal(storedPath, path.join(userData, 'data', 'plan-icons', 'icon-42.png'));
  assert.equal(await fs.promises.readFile(storedPath, 'utf8'), 'png-bytes');

  assert.equal(await discardPlanIconMedia(userData, media.url), true);
  assert.equal(await discardPlanIconMedia(userData, media.url), false);
});

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const Module = require('node:module');

const electronPath = require.resolve('electron');
const original = Module._cache[electronPath];
const fakeSession = {
  webRequest: { onBeforeRequest() {} },
  setPermissionRequestHandler() {},
  setPermissionCheckHandler() {},
  on() {},
  clearCache: async () => {},
  clearStorageData: async () => {},
};
Module._cache[electronPath] = {
  id: electronPath,
  filename: electronPath,
  loaded: true,
  exports: {
    session: { fromPartition: () => fakeSession },
    shell: {
      showItemInFolder() {},
      openPath: async () => '',
    },
  },
};

test.after(() => {
  closeStudioDatabase();
  fs.rmSync(dbTemp, { recursive: true, force: true });
  if (original) Module._cache[electronPath] = original;
  else delete Module._cache[electronPath];
});

const {
  checkDownloadSitePolicy,
  isRiskyFilename,
  uniqueSavePath,
} = require('../../electron/main/domains/browser/service/downloads.cjs');
const {
  closeStudioDatabase,
} = require('../../electron/main/core/studio-db.cjs');
const {
  removeSitePolicy,
  upsertSitePolicy,
} = require('../../electron/main/domains/browser/service/site-policy.cjs');

const dbTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-browser-dl-db-'));
process.env.PI_STUDIO_DB = path.join(dbTemp, 'studio.sqlite');

test('flags executable-looking downloads', () => {
  assert.equal(isRiskyFilename('Setup.dmg'), true);
  assert.equal(isRiskyFilename('notes.pdf'), false);
  assert.equal(isRiskyFilename('run.sh'), true);
});

test('uniqueSavePath avoids collisions without path traversal', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-browser-dl-'));
  try {
    fs.writeFileSync(path.join(root, 'report.pdf'), '1');
    const first = uniqueSavePath(root, '../../report.pdf');
    assert.equal(path.basename(first), 'report (1).pdf');
    assert.equal(path.dirname(first), root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('checkDownloadSitePolicy blocks origins with explicit download deny rule', () => {
  assert.equal(checkDownloadSitePolicy('https://files.example.com/app.zip').allowed, true);
  upsertSitePolicy({ originPattern: 'files.example.com', actionClass: 'download', decision: 'deny' });
  try {
    const blocked = checkDownloadSitePolicy(['https://docs.example.com', 'https://files.example.com/app.zip']);
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.origin, 'https://files.example.com');
    assert.equal(checkDownloadSitePolicy('https://other.example.com/app.zip').allowed, true);
  } finally {
    removeSitePolicy('files.example.com', 'download');
  }
});

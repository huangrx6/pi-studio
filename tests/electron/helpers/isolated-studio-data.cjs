const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Also works when a single suite requires this file without the Node test runner.
// CommonJS caches the helper when it was already preloaded by pnpm test.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-test-profile-'));
process.env.PI_STUDIO_USER_DATA = root;
delete process.env.PI_STUDIO_DB;
process.once('exit', () => {
  try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* Windows can retain open handles at exit. */ }
});

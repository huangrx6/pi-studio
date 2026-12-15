import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const output = path.resolve('.qa/extension-consent');
const root = await mkdtemp(path.join(os.tmpdir(), 'studio-consent-'));
let app;
try {
  await mkdir(output, { recursive: true });
  const desktop = await launchTestDesktop(root, path.join(root, 'profile'), 1120, 760);
  app = desktop.app;
  await desktop.page.locator('.spatial-shell').waitFor();
  for (const theme of ['light', 'dark']) {
    const opened = app.waitForEvent('window', { timeout: 10000 });
    const decision = app.evaluate(({ app, BrowserWindow, nativeTheme }, theme) => {
      nativeTheme.themeSource = theme;
      const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
      const { nativeExtensionConsent } = require('./electron/main/domains/extensions/extension-consent.cjs');
      const sender = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('index.html')).webContents;
      return nativeExtensionConsent({ sender, senderFrame: sender.mainFrame }, 'settings')({
        id: 'qa.demo', name: '示例扩展', version: '1.0.0', scope: 'project', cwd: app.getAppPath(),
        source: 'local', contentHash: 'a'.repeat(64), executable: true,
        requiresPublisherTrust: theme === 'dark', publisher: 'QA', signatureKeyId: 'fixture',
      });
    }, theme);
    const window = await opened;
    await window.waitForURL(/extension-consent\.html$/);
    const dialog = window.getByRole('alertdialog', { name: /示例扩展/ });
    await dialog.waitFor();
    const cancel = dialog.getByRole('button', { name: '取消' });
    assert.ok(await cancel.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
    await window.screenshot({ path: path.join(output, theme + '.png'), scale: 'css' });
    await cancel.click();
    assert.equal(await decision, false);
  }
} finally {
  await app?.close();
  await rm(root, { recursive: true, force: true });
}

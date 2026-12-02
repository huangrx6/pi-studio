const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-browser-settings-'));
process.env.PI_STUDIO_DB = path.join(temporary, 'studio.sqlite');

const { closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const {
  assertBrowserAgentControlEnabled,
  assertBrowserCdpAllowed,
  assertBrowserEvaluateAllowed,
  assertBrowserExternalChromeAllowed,
  assertBrowserHistoryAccess,
  createBrowserProfile,
  getBrowserPreferences,
  isBrowserCdpEnabled,
  isBrowserEvaluateEnabled,
  isBrowserExternalChromeEnabled,
  removeBrowserProfile,
  resolveLinkOpenTarget,
  resolveProfilePartition,
  setBrowserEvaluateEnabled,
  setBrowserPreferences,
  subscribeBrowserPreferences,
} = require('../../electron/main/domains/browser/service/settings.cjs');
const {
  listBrowserContacts,
  listBrowserPasswords,
  parsePasswordsCsv,
  removeBrowserContact,
  removeBrowserPassword,
  revealBrowserPassword,
  upsertBrowserContact,
  upsertBrowserPassword,
} = require('../../electron/main/domains/browser/service/vault.cjs');
const {
  listBrowserExtensions,
  parseChromeExtensionId,
} = require('../../electron/main/domains/browser/service/extensions.cjs');
const { parseImportedCookies } = require('../../electron/main/domains/browser/service/session.cjs');
const { upsertSitePolicy, removeSitePolicy } = require('../../electron/main/domains/browser/service/site-policy.cjs');

test.after(() => {
  closeStudioDatabase();
  fs.rmSync(temporary, { recursive: true, force: true });
});

test('evaluate stays disabled by default', () => {
  assert.equal(isBrowserEvaluateEnabled(), false);
  assert.throws(
    () => assertBrowserEvaluateAllowed('http://localhost:5173'),
    (error) => error && error.code === 'evaluate_disabled',
  );
});

test('evaluate requires setting and explicit site allow', () => {
  setBrowserEvaluateEnabled(true);
  assert.equal(isBrowserEvaluateEnabled(), true);
  assert.throws(
    () => assertBrowserEvaluateAllowed('https://example.com'),
    (error) => error && (error.code === 'site_policy_ask' || /尚未允许 evaluate/.test(String(error.message))),
  );
  upsertSitePolicy({ originPattern: 'example.com', actionClass: 'evaluate', decision: 'allow' });
  assert.doesNotThrow(() => assertBrowserEvaluateAllowed('https://example.com/app'));
  removeSitePolicy('example.com', 'evaluate');
  setBrowserEvaluateEnabled(false);
  assert.equal(isBrowserEvaluateEnabled(), false);
});

test('preferences bag defaults keep L4 off and agent control on', () => {
  const preferences = getBrowserPreferences();
  assert.equal(preferences.agentControlEnabled, true);
  assert.equal(preferences.cdpEnabled, false);
  assert.equal(preferences.externalChromeEnabled, false);
  assert.equal(preferences.historyAccess, 'ask');
  assert.equal(preferences.showFullUrl, false);
  assert.equal(preferences.linkOpenInstructAgent, true);
  assert.equal(preferences.linkOpenBlockExternal, true);
  assert.equal(isBrowserCdpEnabled(), false);
  assert.equal(isBrowserExternalChromeEnabled(), false);
  assert.doesNotThrow(() => assertBrowserAgentControlEnabled());
});

test('cdp and external chrome stay gated until enabled', () => {
  assert.throws(
    () => assertBrowserCdpAllowed('https://example.com'),
    (error) => error && error.code === 'cdp_disabled',
  );
  assert.throws(
    () => assertBrowserExternalChromeAllowed(),
    (error) => error && error.code === 'external_chrome_disabled',
  );

  setBrowserPreferences({ cdpEnabled: true });
  assert.equal(isBrowserCdpEnabled(), true);
  assert.throws(
    () => assertBrowserCdpAllowed('https://example.com'),
    (error) => error && (error.code === 'site_policy_ask' || error.code === 'site_policy_deny'),
  );
  upsertSitePolicy({ originPattern: 'example.com', actionClass: 'cdp', decision: 'allow' });
  assert.doesNotThrow(() => assertBrowserCdpAllowed('https://example.com/x'));

  assert.throws(
    () => assertBrowserExternalChromeAllowed(),
    (error) => error && error.code === 'external_chrome_disabled',
  );
  setBrowserPreferences({ externalChromeEnabled: true });
  assert.doesNotThrow(() => assertBrowserExternalChromeAllowed());

  setBrowserPreferences({
    cdpEnabled: false,
    externalChromeEnabled: false,
  });
  removeSitePolicy('example.com', 'cdp');
});

test('history access and agent master switch', () => {
  setBrowserPreferences({ historyAccess: 'deny' });
  assert.throws(
    () => assertBrowserHistoryAccess(),
    (error) => error && error.code === 'history_denied',
  );
  setBrowserPreferences({ historyAccess: 'ask' });
  assert.throws(
    () => assertBrowserHistoryAccess(),
    (error) => error && error.code === 'history_ask',
  );
  setBrowserPreferences({ historyAccess: 'allow' });
  assert.equal(assertBrowserHistoryAccess(), 'allow');

  setBrowserPreferences({ agentControlEnabled: false });
  assert.throws(
    () => assertBrowserAgentControlEnabled(),
    (error) => error && error.code === 'browser_agent_disabled',
  );
  setBrowserPreferences({ agentControlEnabled: true, historyAccess: 'ask' });
});

test('legacy evaluate key stays in sync with preferences', () => {
  setBrowserPreferences({ evaluateEnabled: true });
  assert.equal(isBrowserEvaluateEnabled(), true);
  setBrowserEvaluateEnabled(false);
  assert.equal(getBrowserPreferences().evaluateEnabled, false);
});

test('link open target follows web vs local preferences', () => {
  setBrowserPreferences({ webLinkOpenTarget: 'system', localLinkOpenTarget: 'workbench' });
  assert.equal(resolveLinkOpenTarget('https://example.com/docs'), 'system');
  assert.equal(resolveLinkOpenTarget('http://localhost:5173'), 'workbench');
  assert.equal(resolveLinkOpenTarget('file:///tmp/index.html'), 'workbench');
  setBrowserPreferences({ webLinkOpenTarget: 'workbench', localLinkOpenTarget: 'system' });
  assert.equal(resolveLinkOpenTarget('https://example.com'), 'workbench');
  assert.equal(resolveLinkOpenTarget('http://127.0.0.1:3000/app'), 'system');
  setBrowserPreferences({ webLinkOpenTarget: 'workbench', localLinkOpenTarget: 'workbench' });
});

test('preference subscribers receive live updates', () => {
  let seen = null;
  const stop = subscribeBrowserPreferences((next) => { seen = next; });
  setBrowserPreferences({ showFullUrl: true, askDownloadPath: true });
  assert.equal(seen.showFullUrl, true);
  assert.equal(seen.askDownloadPath, true);
  setBrowserPreferences({ showFullUrl: false, askDownloadPath: false });
  stop();
});

test('password vault stores and reveals without listing secrets', async () => {
  const listed = await listBrowserPasswords();
  assert.equal(listed.ok, true);
  assert.ok(Array.isArray(listed.passwords));
  if (!listed.available) {
    // Unit tests run outside Electron; safeStorage is only available in the app.
    return;
  }
  const created = await upsertBrowserPassword({
    origin: 'https://vault.example',
    username: 'demo',
    password: 's3cret-value',
    note: 'test',
  });
  assert.equal(created.ok, true);
  assert.equal(created.password.username, 'demo');
  assert.equal('password' in created.password, false);
  const again = await listBrowserPasswords();
  const row = again.passwords.find((item) => item.origin.includes('vault.example'));
  assert.ok(row);
  assert.equal('password' in row, false);
  const revealed = await revealBrowserPassword(row.id);
  assert.equal(revealed.password.password, 's3cret-value');
  await removeBrowserPassword(row.id);
  const after = await listBrowserPasswords();
  assert.equal(after.passwords.some((item) => item.id === row.id), false);
});

test('contacts vault round-trip', () => {
  const created = upsertBrowserContact({
    name: 'Ada',
    phone: '123',
    email: 'ada@example.com',
    address: 'Lab',
  });
  assert.equal(created.ok, true);
  assert.equal(created.contact.name, 'Ada');
  const listed = listBrowserContacts();
  assert.ok(listed.contacts.some((row) => row.name === 'Ada'));
  removeBrowserContact(created.contact.id);
  assert.equal(listBrowserContacts().contacts.some((row) => row.id === created.contact.id), false);
});

test('extensions list reports support flag without throwing', () => {
  const listed = listBrowserExtensions();
  assert.equal(listed.ok, true);
  assert.ok(Array.isArray(listed.extensions));
  assert.equal(typeof listed.supported, 'boolean');
});

test('new browsing preferences normalize homepage, search, zoom, memory saver, appearance, and media permissions', () => {
  const next = setBrowserPreferences({
    defaultHomepage: 'google.com',
    defaultSearchEngine: 'baidu',
    defaultZoom: 112,
    memorySaverEnabled: true,
    memorySaverIdleHours: 2.5,
    browserAppearance: 'dark',
    openLinksInBackground: true,
    mediaPermissions: { camera: true, microphone: false, notifications: true, clipboard: true, geolocation: false, fullscreen: true },
  });
  assert.equal(next.defaultHomepage, 'https://google.com/');
  assert.equal(next.defaultSearchEngine, 'baidu');
  assert.equal(next.defaultZoom, 110);
  assert.equal(next.memorySaverEnabled, true);
  assert.equal(next.memorySaverIdleHours, 2.5);
  assert.equal(next.browserAppearance, 'dark');
  assert.equal(next.openLinksInBackground, true);
  assert.equal(next.mediaPermissions.camera, true);
  assert.equal(next.mediaPermissions.notifications, true);
  assert.equal(next.mediaPermissions.clipboard, true);
  assert.equal(next.mediaPermissions.microphone, false);
  // Restore defaults for cleanliness
  setBrowserPreferences({ defaultHomepage: '', defaultSearchEngine: 'google', defaultZoom: 100, memorySaverEnabled: false });
});

test('browser profiles create, resolve isolated partition, and remove safely', () => {
  const created = createBrowserProfile('工作账号');
  assert.ok(created.profile.id);
  assert.equal(created.profile.name, '工作账号');
  assert.match(created.profile.partition, /^persist:pi-browser-/);
  assert.equal(resolveProfilePartition(created.profile.id), created.profile.partition);
  const removed = removeBrowserProfile(created.profile.id);
  assert.equal(removed.removed.id, created.profile.id);
  assert.equal(resolveProfilePartition(created.profile.id), 'persist:pi-browser');
});

test('CSV password parser supports Chrome/1Password quoted exports', () => {
  const csv = [
    'name,url,username,password,note',
    'GitHub,https://github.com/login,octocat,"p@ss,word""1",work account',
    'Local,example.org,alice,secret123,',
  ].join('\n');
  const rows = parsePasswordsCsv(csv);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].origin, 'https://github.com');
  assert.equal(rows[0].username, 'octocat');
  assert.equal(rows[0].password, 'p@ss,word"1');
  assert.equal(rows[0].note, 'work account');
  assert.equal(rows[1].origin, 'https://example.org');
  assert.equal(rows[1].note, 'Local');
});

test('cookie importer parses JSON arrays and Netscape cookies.txt', () => {
  const jsonCookies = parseImportedCookies(JSON.stringify([
    { name: 'sid', value: 'abc', domain: '.example.com', path: '/', secure: true, httpOnly: true },
  ]));
  assert.equal(jsonCookies.length, 1);
  assert.equal(jsonCookies[0].url, 'https://example.com/');
  assert.equal(jsonCookies[0].name, 'sid');

  const netscape = '# Netscape HTTP Cookie File\n.github.com\tTRUE\t/\tTRUE\t1893456000\tlogged_in\tyes\n';
  const txtCookies = parseImportedCookies(netscape);
  assert.equal(txtCookies.length, 1);
  assert.equal(txtCookies[0].url, 'https://github.com/');
  assert.equal(txtCookies[0].value, 'yes');
});

test('Chrome Web Store extension id parser accepts store URLs and raw IDs', () => {
  const id = 'cjpalhdlnbpafiamejdnhcphjbkeiagm';
  assert.equal(parseChromeExtensionId(id), id);
  assert.equal(parseChromeExtensionId(`https://chromewebstore.google.com/detail/ublock-origin/${id}`), id);
  assert.equal(parseChromeExtensionId(`https://chrome.google.com/webstore/detail/foo/${id}?hl=zh-CN`), id);
  assert.equal(parseChromeExtensionId('not-an-id'), '');
});

test('scanLocalChromeExtensions scans Default and Profile N with numeric version sort and case-insensitive locales', () => {
  const { compareExtensionVersions, scanLocalChromeExtensions } = require('../../electron/main/domains/browser/service/extensions.cjs');
  assert.ok(compareExtensionVersions('10.0.1', '2.9.9') > 0);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-chrome-scan-'));
  try {
    const extAId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const extBId = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

    // Default profile with two versions (2.9.0 and 10.1.0)
    const extAOld = path.join(root, 'Default', 'Extensions', extAId, '2.9.0_0');
    const extANew = path.join(root, 'Default', 'Extensions', extAId, '10.1.0_0');
    fs.mkdirSync(extAOld, { recursive: true });
    fs.mkdirSync(extANew, { recursive: true });
    fs.writeFileSync(path.join(extAOld, 'manifest.json'), JSON.stringify({ name: 'Alpha Old', version: '2.9.0' }));
    fs.writeFileSync(path.join(extANew, 'manifest.json'), JSON.stringify({ name: 'Alpha New', version: '10.1.0' }));

    // Profile 2 with localized __MSG_AppName__ using lowercase key in messages.json
    const extBDir = path.join(root, 'Profile 2', 'Extensions', extBId, '1.4.2_0');
    fs.mkdirSync(path.join(extBDir, '_locales', 'zh_CN'), { recursive: true });
    fs.writeFileSync(path.join(extBDir, 'manifest.json'), JSON.stringify({
      name: '__MSG_AppName__',
      default_locale: 'zh_CN',
      version: '1.4.2',
    }));
    fs.writeFileSync(path.join(extBDir, '_locales', 'zh_CN', 'messages.json'), JSON.stringify({
      appname: { message: '沉浸式翻译' },
    }));

    // Scan browser User Data root
    const res = scanLocalChromeExtensions({ customDir: root });
    assert.equal(res.extensions.length, 2);
    const alpha = res.extensions.find((item) => item.id === extAId);
    const beta = res.extensions.find((item) => item.id === extBId);
    assert.equal(alpha.name, 'Alpha New');
    assert.equal(alpha.version, '10.1.0');
    assert.equal(alpha.profile, 'Default');
    assert.equal(beta.name, '沉浸式翻译');
    assert.equal(beta.profile, 'Profile 2');

    // Scan directly from Extensions/ folder
    const extOnly = scanLocalChromeExtensions({ customDir: path.join(root, 'Profile 2', 'Extensions') });
    assert.equal(extOnly.extensions.length, 1);
    assert.equal(extOnly.extensions[0].name, '沉浸式翻译');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

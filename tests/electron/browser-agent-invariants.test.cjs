const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const repoRoot = path.resolve(__dirname, '../..');
const serviceDir = 'electron/main/domains/browser/service';
const actionFiles = fs.readdirSync(path.join(repoRoot, serviceDir))
  .filter(file => /^action(?:s|-.+)\.cjs$/.test(file))
  .map(file => serviceDir + '/' + file);

const {
  _setPowerSaveBlockerForTest,
  beginBrowserActivity,
  beginBrowserSession,
  endBrowserActivity,
  endBrowserSession,
  getBrowserTabStates,
  isPowerSaveBlockerActive,
  releaseBrowserTabControl,
  setBrowserControlPaused,
  setBrowserTabAttention,
  setBrowserTabStepProgress,
} = require('../../electron/main/domains/browser/service/queue.cjs');
const {
  isAgentBrowserWebContents,
  registerBrowserTab,
  setBrowserTabMuted,
  unregisterBrowserTab,
} = require('../../electron/main/domains/browser/service/tabs.cjs');
const {
  isBrowserPermissionAllowed,
} = require('../../electron/main/domains/browser/service/session.cjs');
const {
  canUseCdpInput,
  dispatchCdpInsertText,
  dispatchCdpKeyPress,
  dispatchCdpMouseClick,
  dispatchCdpMouseDrag,
  dispatchCdpMouseMove,
  dispatchCdpMouseWheel,
} = require('../../electron/main/domains/browser/service/cdp.cjs');

/** Strip JS line/block comments so static invariant scans check executable code only. */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}

function extractFunctionBody(source, signature) {
  const start = source.indexOf(signature);
  assert.ok(start >= 0, `Missing expected function signature: ${signature}`);
  const parenStart = source.indexOf('(', start);
  let parenDepth = 0;
  let paramsEnd = start;
  for (let i = parenStart; i < source.length; i += 1) {
    if (source[i] === '(') parenDepth += 1;
    else if (source[i] === ')') {
      parenDepth -= 1;
      if (parenDepth === 0) {
        paramsEnd = i + 1;
        break;
      }
    }
  }
  const braceStart = source.indexOf('{', paramsEnd);
  assert.ok(braceStart >= 0);
  let depth = 0;
  for (let i = braceStart; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`Unclosed function body for ${signature}`);
}

test('Invariant #2 & #6 (static): AI browser execution modules never call window activation, always-on-top, or external open APIs', () => {
  const aiFiles = [
    'electron/main/domains/browser/extension.cjs',
    ...actionFiles,
    'electron/main/domains/browser/service/cdp.cjs',
    'electron/main/domains/browser/service/commands.cjs',
    'electron/main/domains/browser/service/inspect.cjs',
    'electron/main/domains/browser/service/overlay.cjs',
    'electron/main/domains/browser/service/queue.cjs',
    'electron/main/domains/browser/service/snapshot.cjs',
    'electron/main/domains/browser/service/tabs.cjs',
  ];
  const forbiddenPatterns = [
    { name: '.show()', re: /\.\s*show\s*\(/ },
    { name: '.moveTop()', re: /\.\s*moveTop\s*\(/ },
    { name: 'app.focus()', re: /\bapp\s*\.\s*focus\s*\(/ },
    { name: 'setAlwaysOnTop(true)', re: /setAlwaysOnTop\s*\(\s*true/ },
    { name: 'setVisibleOnAllWorkspaces(true)', re: /setVisibleOnAllWorkspaces\s*\(\s*true/ },
    { name: 'shell.openExternal()', re: /\bshell\s*\.\s*openExternal\s*\(/ },
    { name: 'window.open()', re: /\bwindow\s*\.\s*open\s*\(/ },
    { name: 'app.dock.bounce()', re: /\bdock\s*\.\s*bounce\s*\(/ },
    { name: 'flashFrame()', re: /\bflashFrame\s*\(/ },
  ];

  for (const rel of aiFiles) {
    const code = stripComments(fs.readFileSync(path.join(repoRoot, rel), 'utf8'));
    for (const { name, re } of forbiddenPatterns) {
      assert.equal(re.test(code), false, `${rel} must not call forbidden activation API ${name}`);
    }
  }
});

test('Invariant #1 & #2 (static): AI dispatch & stage loader in tool-window never activate windows or steal tab selection', () => {
  const toolWindowSource = stripComments(
    fs.readFileSync(path.join(repoRoot, 'electron/main/services/tool-window/index.cjs'), 'utf8'),
  );
  const dispatchBody = extractFunctionBody(toolWindowSource, 'async function dispatchBrowserCommand(');
  const loadStageBody = extractFunctionBody(toolWindowSource, 'function loadBrowserStage(');
  const detachedBody = extractFunctionBody(toolWindowSource, 'function createDetachedWindow(');

  for (const [label, body] of [['dispatchBrowserCommand', dispatchBody], ['loadBrowserStage', loadStageBody]]) {
    for (const forbidden of [
      /\.\s*show\s*\(/,
      /\.\s*focus\s*\(/,
      /\.\s*moveTop\s*\(/,
      /\bshowBrowserStageWindow\s*\(/,
      /\bactivateToolTab\s*\(/,
      /\breveil\s*\(/,
      /\brevel\s*\(/,
      /\breseal\s*\(/,
      /\breveal\s*\(/,
      /setAlwaysOnTop\s*\(\s*true/,
      /setVisibleOnAllWorkspaces\s*\(\s*true/,
    ]) {
      assert.equal(forbidden.test(body), false, `${label} violated activation/selection invariant: ${forbidden}`);
    }
  }

  assert.equal(/alwaysOnTop\s*:\s*true/.test(detachedBody), false, 'detached floating window must not default to alwaysOnTop');
  assert.equal(/setVisibleOnAllWorkspaces\s*\(\s*true/.test(detachedBody), false, 'detached floating window must not span all workspaces');
});

test('Invariant #5 (static): AI actions and inspect default to CDP Input.* instead of focus-dependent sendInputEvent', () => {
  for (const rel of [
    ...actionFiles,
    'electron/main/domains/browser/service/inspect.cjs',
  ]) {
    const code = stripComments(fs.readFileSync(path.join(repoRoot, rel), 'utf8'));
    assert.equal(/\bsendInputEvent\s*\(/.test(code), false, `${rel} must route AI input through CDP Input.*, not sendInputEvent`);
  }
});

test('App Nap blocker holds prevent-app-suspension while AI browser session/activity runs and releases when idle or paused', () => {
  const events = [];
  const started = new Set();
  let nextId = 100;
  _setPowerSaveBlockerForTest({
    start(type) {
      const id = ++nextId;
      started.add(id);
      events.push({ op: 'start', type, id });
      return id;
    },
    stop(id) {
      started.delete(id);
      events.push({ op: 'stop', id });
    },
    isStarted(id) {
      return started.has(id);
    },
  });

  try {
    setBrowserControlPaused(false);
    endBrowserSession();
    assert.equal(isPowerSaveBlockerActive(), false);

    beginBrowserSession('conv_nap_1', { tabId: 'tab_nap_1' });
    assert.equal(isPowerSaveBlockerActive(), true);
    assert.deepEqual(events, [{ op: 'start', type: 'prevent-app-suspension', id: 101 }]);

    // Nested op reuses the single blocker without double-starting.
    const tok = beginBrowserActivity({ tabId: 'tab_nap_1', action: 'click', label: '点击按钮' });
    assert.equal(events.length, 1);
    endBrowserActivity(tok);
    assert.equal(isPowerSaveBlockerActive(), true);

    // Pausing releases the blocker immediately; resuming re-acquires it.
    setBrowserControlPaused(true);
    assert.equal(isPowerSaveBlockerActive(), false);
    assert.equal(events.at(-1).op, 'stop');

    setBrowserControlPaused(false);
    assert.equal(isPowerSaveBlockerActive(), true);
    assert.equal(events.at(-1).op, 'start');

    // Ending the session stops the blocker cleanly.
    endBrowserSession('conv_nap_1');
    assert.equal(isPowerSaveBlockerActive(), false);
    assert.equal(started.size, 0);
  } finally {
    endBrowserSession();
    setBrowserControlPaused(false);
    _setPowerSaveBlockerForTest(undefined);
  }
});

test('AI browser tabs default to muted with toggle support and deny web permissions without affecting manual tabs', () => {
  const aiId = 88101;
  const manualId = 88102;
  const aiTab = registerBrowserTab({
    id: 'tab_ai_perm_1',
    webContentsId: aiId,
    url: 'https://example.com',
    isAgentTab: true,
  });
  const manualTab = registerBrowserTab({
    id: 'tab_manual_perm_1',
    webContentsId: manualId,
    url: 'https://example.com',
    isAgentTab: false,
  });

  try {
    assert.equal(aiTab.isAgentTab, true);
    assert.equal(aiTab.muted, true, 'AI tab must default to muted');
    assert.equal(manualTab.isAgentTab, false);
    assert.equal(manualTab.muted, false, 'manual tab must remain unmuted');

    assert.equal(isAgentBrowserWebContents(aiId), true);
    assert.equal(isAgentBrowserWebContents({ id: aiId }), true);
    assert.equal(isAgentBrowserWebContents({ id: manualId }), false);

    // Toggle mute off and back on.
    const unmuted = setBrowserTabMuted('tab_ai_perm_1', false);
    assert.equal(unmuted.muted, false);
    const remuted = setBrowserTabMuted('tab_ai_perm_1', true);
    assert.equal(remuted.muted, true);

    // AI WebContents denies all permissions, including fullscreen which manual tabs allow by default.
    const aiFakeContents = { id: aiId };
    const manualFakeContents = { id: manualId };
    assert.equal(isBrowserPermissionAllowed('fullscreen', {}, aiFakeContents), false);
    assert.equal(isBrowserPermissionAllowed('notifications', {}, aiFakeContents), false);
    assert.equal(isBrowserPermissionAllowed('media', { mediaTypes: ['video', 'audio'] }, aiFakeContents), false);
    assert.equal(isBrowserPermissionAllowed('geolocation', {}, aiFakeContents), false);
    assert.equal(isBrowserPermissionAllowed('fullscreen', {}, manualFakeContents), true);
  } finally {
    unregisterBrowserTab('tab_ai_perm_1');
    unregisterBrowserTab('tab_manual_perm_1');
  }
  assert.equal(isAgentBrowserWebContents(aiId), false, 'unregister must clear AI webContents tracking');
});

test('CDP input primitives dispatch expected Input.* events and auto-detach scoped debugger', async () => {
  const calls = [];
  let attached = false;
  const fakeContents = {
    id: 7742,
    isDestroyed: () => false,
    debugger: {
      isAttached: () => attached,
      attach: (ver) => { attached = true; calls.push({ op: 'attach', ver }); },
      detach: () => { attached = false; calls.push({ op: 'detach' }); },
      sendCommand: async (method, params) => {
        calls.push({ op: 'cdp', method, params });
        return {};
      },
    },
  };

  assert.equal(canUseCdpInput(fakeContents), true);
  assert.equal(canUseCdpInput({ id: 1, isDestroyed: () => true }), false);

  await dispatchCdpMouseMove(fakeContents, 'tab_cdp_in', 40, 50);
  assert.equal(attached, false);
  await dispatchCdpMouseClick(fakeContents, 'tab_cdp_in', 100, 120, { button: 'left', doubleClick: true });
  assert.equal(attached, false);
  await dispatchCdpMouseDrag(fakeContents, 'tab_cdp_in', { sx: 10, sy: 20, dx: 90, dy: 80 });
  assert.equal(attached, false);
  await dispatchCdpMouseWheel(fakeContents, 'tab_cdp_in', { x: 50, y: 60, deltaY: 200 });
  assert.equal(attached, false);
  await dispatchCdpKeyPress(fakeContents, 'tab_cdp_in', {
    down: { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r', modifiers: 0 },
    up: { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 0 },
  });
  assert.equal(attached, false);
  await dispatchCdpInsertText(fakeContents, 'tab_cdp_in', '你好');
  assert.equal(attached, false);

  const methods = calls.filter((c) => c.op === 'cdp').map((c) => `${c.method}:${c.params.type || c.params.text}`);
  assert.ok(methods.includes('Input.dispatchMouseEvent:mousePressed'));
  assert.ok(methods.includes('Input.dispatchMouseEvent:mouseReleased'));
  assert.ok(methods.includes('Input.dispatchMouseEvent:mouseWheel'));
  assert.ok(methods.includes('Input.dispatchKeyEvent:keyDown'));
  assert.ok(methods.includes('Input.dispatchKeyEvent:keyUp'));
  assert.ok(methods.includes('Input.insertText:你好'));
});

test('Phase B: per-tab agentState projection isolates concurrent tabs, tracks step progress, attention, pause, and cleans up on close', () => {
  try {
    setBrowserControlPaused(false);
    endBrowserSession();

    // Two concurrent AI sessions on distinct tabs must not overwrite each other.
    beginBrowserSession('sess_a', { tabId: 'tab_a' });
    beginBrowserSession('sess_b', { tabId: 'tab_b' });
    setBrowserTabStepProgress('tab_a', { step: 3, total: 8, action: 'click', label: '点击「登录」' });
    setBrowserTabAttention('tab_b', { state: 'needs_you', needsYou: '请完成扫码登录' });

    const states1 = getBrowserTabStates();
    assert.equal(states1.tab_a.state, 'running');
    assert.equal(states1.tab_a.step, 3);
    assert.equal(states1.tab_a.total, 8);
    assert.equal(states1.tab_a.label, '点击「登录」');

    assert.equal(states1.tab_b.state, 'needs_you');
    assert.equal(states1.tab_b.needsYou, '请完成扫码登录');

    // Pausing tab_a only pauses tab_a; tab_b stays needs_you.
    setBrowserControlPaused(true, 'tab_a');
    const states2 = getBrowserTabStates();
    assert.equal(states2.tab_a.state, 'paused');
    assert.equal(states2.tab_b.state, 'needs_you');

    // Releasing tab_a clears its state without disturbing tab_b.
    releaseBrowserTabControl('tab_a');
    const states3 = getBrowserTabStates();
    assert.equal(states3.tab_a, undefined);
    assert.equal(states3.tab_b.state, 'needs_you');
  } finally {
    releaseBrowserTabControl('tab_a');
    releaseBrowserTabControl('tab_b');
    endBrowserSession();
    setBrowserControlPaused(false);
  }
});

test('Phase C: per-display detached bounds memory keys by display.id@scaleFactor and alwaysOnTop defaults to false', () => {
  const {
    DEFAULT_FLOATING_WORKSPACE_PREFERENCES,
    displayBoundsKey,
    loadDetachedToolBoundsForDisplay,
    normalizeFloatingWorkspacePreferences,
    saveDetachedToolBoundsForDisplay,
  } = require('../../electron/main/services/tool-window/settings.cjs');

  assert.equal(DEFAULT_FLOATING_WORKSPACE_PREFERENCES.alwaysOnTop, false);
  assert.equal(normalizeFloatingWorkspacePreferences({}).alwaysOnTop, false);
  assert.equal(normalizeFloatingWorkspacePreferences({ alwaysOnTop: true }).alwaysOnTop, true);

  assert.equal(displayBoundsKey({ id: 1, scaleFactor: 2 }), '1@2.00');
  assert.equal(displayBoundsKey({ id: 2, scaleFactor: 1.5 }), '2@1.50');

  const store = new Map();
  const fakeDb = {
    getSettingWithRecovery(key, fallback, normalize) {
      return store.has(key) ? normalize(store.get(key)) : fallback;
    },
    setSetting(key, value) {
      store.set(key, value);
    },
  };

  const d1 = { id: 10, scaleFactor: 2 };
  const d2 = { id: 20, scaleFactor: 1 };
  const b1 = { x: 100, y: 120, width: 900, height: 640 };
  const b2 = { x: 2000, y: 80, width: 1100, height: 760 };

  saveDetachedToolBoundsForDisplay(d1, b1, fakeDb);
  saveDetachedToolBoundsForDisplay(d2, b2, fakeDb);

  assert.deepEqual(loadDetachedToolBoundsForDisplay(d1, fakeDb), b1);
  assert.deepEqual(loadDetachedToolBoundsForDisplay(d2, fakeDb), b2);
  // Unknown display falls back to the latest saved bounds.
  assert.deepEqual(loadDetachedToolBoundsForDisplay({ id: 99, scaleFactor: 2 }, fakeDb), b2);

  // Reset clears both per-display map and legacy fallback.
  saveDetachedToolBoundsForDisplay(null, null, fakeDb);
  assert.equal(loadDetachedToolBoundsForDisplay(d1, fakeDb), null);
  assert.equal(loadDetachedToolBoundsForDisplay(d2, fakeDb), null);
});

test('Phase C: snapshot script includes password-field hint warning for browser_ask_user', () => {
  const snapshotSource = fs.readFileSync(
    path.join(repoRoot, 'electron/main/domains/browser/service/snapshot.cjs'),
    'utf8',
  );
  assert.match(snapshotSource, /password-field-detected: call browser_ask_user/);
});

test('Phase C: notifyBrowserAttention is silent-only and never invokes bounce or flashFrame', () => {
  const notificationsCode = stripComments(
    fs.readFileSync(path.join(repoRoot, 'electron/main/domains/notifications/index.cjs'), 'utf8'),
  );
  const fnBody = extractFunctionBody(notificationsCode, 'function notifyBrowserAttention(');
  assert.match(fnBody, /isMainWindowFocused\s*\(\s*\)/);
  assert.match(fnBody, /silent\s*:\s*true/);
  assert.equal(/\bdock\s*\.\s*bounce\s*\(/.test(fnBody), false);
  assert.equal(/\bflashFrame\s*\(/.test(fnBody), false);
});

test('Audit regression: beginBrowserSession does not inherit unrelated lastActivity.tabId and endBrowserSession matches ownerKey', () => {
  try {
    setBrowserControlPaused(false);
    endBrowserSession();

    beginBrowserSession('durable_conv1', { tabId: 'tab_conv1' });
    const tok = beginBrowserActivity({ tabId: 'tab_conv1', action: 'click', label: '点击' });
    endBrowserActivity(tok);
    endBrowserSession('durable_conv1');
    assert.equal(getBrowserTabStates().tab_conv1?.state, 'done');

    // Starting a new session without tabId must NOT bind tab_conv1 to it.
    beginBrowserSession('durable_conv2', { ownerKey: 'conversation:public_conv2' });
    const states = getBrowserTabStates();
    assert.equal(states.tab_conv1?.state, 'done');

    // Ending by ownerKey must cleanly terminate durable_conv2.
    endBrowserSession('conversation:public_conv2');
    assert.equal(isPowerSaveBlockerActive(), false);
  } finally {
    releaseBrowserTabControl('tab_conv1');
    endBrowserSession();
    setBrowserControlPaused(false);
  }
});

test('Audit regression: browser_ask_user tool definition executes cleanly without undefined helpers', () => {
  const extSource = stripComments(
    fs.readFileSync(path.join(repoRoot, 'electron/main/domains/browser/extension.cjs'), 'utf8'),
  );
  assert.equal(/\bwithConversationBrowser\b/.test(extSource), false, 'browser_ask_user must not reference removed withConversationBrowser');
});

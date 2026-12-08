const assert = require('node:assert/strict');
const test = require('node:test');

const {
  COMMIT_NATIVE_SELECT_HELPER,
  DISPATCH_SPEC_CLICK_HELPER,
  parseKeyCombo,
  resolveMediaSpec,
  resolveViewportSpec,
  validateBatchSteps,
} = require('../../electron/main/domains/browser/service/actions.cjs');
const {
  captureFullPageScreenshotCdp,
  getMatchedStylesCdp,
  getTabMediaEmulation,
  setTabMediaEmulation,
} = require('../../electron/main/domains/browser/service/cdp.cjs');
const {
  buildElementInspectScript,
  buildMotionInspectScript,
  buildScrollChoreographyScript,
  buildTokensInspectScript,
} = require('../../electron/main/domains/browser/service/inspect.cjs');
const {
  buildAgentCursorScript,
  buildAgentCursorStatusScript,
  buildClearOverlayScript,
  buildOverlayVisibilityScript,
} = require('../../electron/main/domains/browser/service/overlay.cjs');
const {
  beginBrowserActivity,
  beginBrowserSession,
  endBrowserActivity,
  endBrowserSession,
  getBrowserControlState,
  hasActiveBrowserSession,
  assertNotPaused,
  isBrowserControlPaused,
  releaseBrowserTabControl,
  setBrowserControlPaused,
  subscribeBrowserControl,
} = require('../../electron/main/domains/browser/service/queue.cjs');

test('parseKeyCombo normalizes aliases and modifiers', () => {
  assert.deepEqual(parseKeyCombo('Esc'), { raw: 'Esc', keyCode: 'Escape', domKey: 'Escape', modifiers: [] });
  assert.deepEqual(parseKeyCombo('Shift+Tab'), { raw: 'Shift+Tab', keyCode: 'Tab', domKey: 'Tab', modifiers: ['shift'] });
  assert.deepEqual(parseKeyCombo('Ctrl+Alt+ArrowDown'), {
    raw: 'Ctrl+Alt+ArrowDown',
    keyCode: 'Down',
    domKey: 'ArrowDown',
    modifiers: ['control', 'alt'],
  });
  assert.throws(() => parseKeyCombo(''), /需要指定按键/);
});

test('resolveViewportSpec supports presets, custom clamped dimensions, and reset', () => {
  assert.deepEqual(resolveViewportSpec({ preset: 'desktop' }), { width: 1440, height: 900, label: '桌面 1440×900' });
  assert.deepEqual(resolveViewportSpec({ preset: 'mobile' }), { width: 390, height: 844, label: '手机 390×844' });
  assert.equal(resolveViewportSpec({ preset: 'reset' }), null);
  assert.equal(resolveViewportSpec({ reset: true }), null);
  assert.deepEqual(resolveViewportSpec({ width: 100, height: 4000 }), { width: 320, height: 1800, label: '320×1800' });
  assert.throws(() => resolveViewportSpec({}), /请提供 width 和 height/);
});

test('overlay scripts generate valid JS with race-safe generation guard and human-input dismiss', () => {
  const move = buildAgentCursorScript({ ref: 'e12', label: '点击「新建用户」', kind: 'click' });
  assert.doesNotThrow(() => new Function(move), 'cursor script must compile');
  assert.match(move, /pi-agent-overlay-root/);
  assert.match(move, /attachShadow/);
  assert.match(move, /pi-pointer/);
  assert.match(move, /pi-ripple/);
  assert.match(move, /点击「新建用户」/);
  assert.match(move, /__piOverlayGen/);
  assert.match(move, /cancelAnimationFrame/);
  assert.match(move, /isTrusted/);

  const hide = buildOverlayVisibilityScript(false);
  const show = buildOverlayVisibilityScript(true);
  const clear = buildClearOverlayScript();
  const status = buildAgentCursorStatusScript('AI 思考下一步…');
  const persistent = buildAgentCursorScript({ label: '输入「field-sizing」', kind: 'click', persistent: true });
  assert.doesNotThrow(() => new Function(hide));
  assert.doesNotThrow(() => new Function(show));
  assert.doesNotThrow(() => new Function(clear));
  assert.doesNotThrow(() => new Function(status));
  assert.doesNotThrow(() => new Function(persistent));
  assert.match(hide, /'hidden'/);
  assert.match(show, /'visible'/);
  assert.match(clear, /pi-agent-overlay-root/);
  assert.match(clear, /__piOverlayGen/);
  assert.match(status, /AI 思考下一步/);
  assert.match(persistent, /persistent = true/);
});

test('browser activity queue stays active in thinking state across a continuous session until endBrowserSession', () => {
  const events = [];
  const off = subscribeBrowserControl((payload) => events.push(payload));
  try {
    setBrowserControlPaused(false);
    beginBrowserSession('conv_1', { tabId: 'tab_1' });
    assert.equal(hasActiveBrowserSession(), true);
    const token = beginBrowserActivity({ tabId: 'tab_1', action: 'click', label: '点击「保存」' });
    assert.equal(getBrowserControlState().activity.active, true);
    assert.equal(getBrowserControlState().activity.thinking, false);
    assert.equal(getBrowserControlState().activity.label, '点击「保存」');
    assert.ok(events.some((e) => e.type === 'activity' && e.active === true && e.label === '点击「保存」'));

    endBrowserActivity(token);
    // Still active (thinking) because conv_1 session has not ended yet!
    assert.equal(getBrowserControlState().activity.active, true);
    assert.equal(getBrowserControlState().activity.thinking, true);

    endBrowserSession('conv_1');
    assert.equal(hasActiveBrowserSession(), false);
    assert.equal(getBrowserControlState().activity.active, false);

    setBrowserControlPaused(true);
    assert.equal(getBrowserControlState().paused, true);
    setBrowserControlPaused(false);
    assert.equal(getBrowserControlState().paused, false);
  } finally {
    endBrowserSession();
    off();
  }
});

test('per-tab pause hands over one tab without blocking the others', () => {
  setBrowserControlPaused(false);
  setBrowserControlPaused(true, 'tab_a');
  const state = getBrowserControlState();
  assert.equal(state.paused, false);
  assert.deepEqual(state.pausedTabs, ['tab_a']);
  assert.equal(isBrowserControlPaused('tab_a'), true);
  assert.equal(isBrowserControlPaused('tab_b'), false);
  assert.throws(() => assertNotPaused('tab_a'), (error) => error.code === 'paused_by_user');
  assert.doesNotThrow(() => assertNotPaused('tab_b'));
  // Resuming an unrelated tab leaves this one handed over.
  setBrowserControlPaused(false, 'tab_b');
  assert.deepEqual(getBrowserControlState().pausedTabs, ['tab_a']);
  setBrowserControlPaused(false, 'tab_a');
  assert.deepEqual(getBrowserControlState().pausedTabs, []);
  assert.equal(isBrowserControlPaused('tab_a'), false);
});

test('global pause covers every tab and a global resume also clears per-tab pauses', () => {
  setBrowserControlPaused(false);
  setBrowserControlPaused(true, 'tab_a');
  setBrowserControlPaused(true);
  assert.equal(getBrowserControlState().paused, true);
  assert.equal(isBrowserControlPaused('tab_b'), true);
  assert.throws(() => assertNotPaused('tab_b'), (error) => error.code === 'paused_by_user');
  setBrowserControlPaused(false);
  assert.equal(getBrowserControlState().paused, false);
  assert.deepEqual(getBrowserControlState().pausedTabs, []);
  assert.equal(isBrowserControlPaused('tab_a'), false);
});

test('control events carry pausedTabs and releasing a tab only broadcasts when it was paused', () => {
  const events = [];
  const off = subscribeBrowserControl((payload) => events.push(payload));
  try {
    setBrowserControlPaused(false);
    events.length = 0;
    setBrowserControlPaused(true, 'tab_a');
    const pausedEvent = events.find((e) => e.type === 'control');
    assert.ok(pausedEvent);
    assert.equal(pausedEvent.paused, false);
    assert.deepEqual(pausedEvent.pausedTabs, ['tab_a']);
    events.length = 0;
    assert.equal(releaseBrowserTabControl('tab_never_paused'), false);
    assert.equal(events.length, 0);
    assert.equal(releaseBrowserTabControl('tab_a'), true);
    assert.equal(events.length, 1);
    assert.equal(events[0].type, 'control');
    assert.deepEqual(events[0].pausedTabs, []);
    assert.equal(releaseBrowserTabControl('tab_a'), false);
  } finally {
    off();
    setBrowserControlPaused(false);
  }
});

test('resolveMediaSpec validates colorScheme and reducedMotion values and reset aliases', () => {
  assert.equal(resolveMediaSpec({}), null);
  assert.deepEqual(resolveMediaSpec({ colorScheme: 'light' }), { colorScheme: 'light' });
  assert.deepEqual(resolveMediaSpec({ colorScheme: 'DARK', reducedMotion: 'reduce' }), {
    colorScheme: 'dark',
    reducedMotion: 'reduce',
  });
  assert.deepEqual(resolveMediaSpec({ colorScheme: 'reset' }), { colorScheme: '' });
  assert.deepEqual(resolveMediaSpec({ colorScheme: 'system', reducedMotion: 'reset' }), {
    colorScheme: '',
    reducedMotion: '',
  });
  assert.throws(() => resolveMediaSpec({ colorScheme: 'sepia' }), /不支持的 colorScheme/);
  assert.throws(() => resolveMediaSpec({ reducedMotion: 'fast' }), /不支持的 reducedMotion/);
});

test('COMMIT_NATIVE_SELECT_HELPER commits single, empty-value, normalized-text, and multi selects without corrupting on miss', () => {
  const runCommit = new Function(
    'window', 'HTMLSelectElement', 'HTMLOptionElement', 'Event', 'selectEl', 'wanted', 'explicitOpt',
    `${COMMIT_NATIVE_SELECT_HELPER}\nreturn commitNativeSelect(selectEl, wanted, explicitOpt);`,
  );

  function createFakeSelect(defs, { multiple = false } = {}) {
    class FakeOption {
      constructor({ value, text, label = '', disabled = false, selected = false }) {
        this.value = value;
        this.textContent = text;
        this.label = label;
        this.disabled = disabled;
        this._selected = selected;
      }
      get selected() { return this._selected; }
      set selected(v) { this._selected = Boolean(v); }
    }
    class FakeSelect {
      constructor() {
        this.tagName = 'SELECT';
        this.disabled = false;
        this.multiple = multiple;
        this.focused = false;
        this.events = [];
        this.setterCalls = [];
        this.trackerHistory = [];
        this._valueTracker = { setValue: (v) => this.trackerHistory.push(v) };
        this.options = defs.map((d) => new FakeOption(d));
        this._selectedIndex = Math.max(0, this.options.findIndex((o) => o.selected));
        if (this.options[this._selectedIndex]) this.options[this._selectedIndex]._selected = true;
      }
      get selectedIndex() { return this._selectedIndex; }
      set selectedIndex(idx) {
        this._selectedIndex = idx;
        if (!this.multiple) {
          this.options.forEach((o, i) => { o._selected = i === idx; });
        }
      }
      get value() {
        const opt = this.options.find((o) => o._selected);
        return opt ? opt.value : '';
      }
      set value(next) {
        this.setterCalls.push(next);
        const idx = this.options.findIndex((o) => o.value === String(next));
        if (idx >= 0) this.selectedIndex = idx;
      }
      focus() { this.focused = true; }
      dispatchEvent(evt) { this.events.push(evt); return true; }
    }
    class FakeEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.bubbles = Boolean(init.bubbles);
        this.composed = Boolean(init.composed);
      }
    }
    const win = { HTMLSelectElement: FakeSelect, HTMLOptionElement: FakeOption };
    const select = new FakeSelect();
    select.ownerDocument = { defaultView: win };
    return { win, FakeSelect, FakeOption, FakeEvent, select };
  }

  // 1. Single select by normalized text + native value setter + _valueTracker + composed input event.
  const s1 = createFakeSelect([
    { value: 'dark', text: '  Dark\n  Mode  ', selected: true },
    { value: 'light', text: '  Light\n  Mode  ' },
    { value: '', text: 'Follow System' },
  ]);
  const res1 = runCommit(s1.win, s1.FakeSelect, s1.FakeOption, s1.FakeEvent, s1.select, ['Light Mode'], null);
  assert.equal(res1.ok, true);
  assert.equal(s1.select.value, 'light');
  assert.equal(s1.select.focused, true);
  assert.deepEqual(s1.select.setterCalls, ['light']);
  assert.deepEqual(s1.select.trackerHistory, ['dark']);
  assert.deepEqual(s1.select.events.map((e) => [e.type, e.bubbles, e.composed]), [
    ['input', true, true],
    ['change', true, false],
  ]);

  // 2. Empty-string option value "" works cleanly.
  const resEmpty = runCommit(s1.win, s1.FakeSelect, s1.FakeOption, s1.FakeEvent, s1.select, [''], null);
  assert.equal(resEmpty.ok, true);
  assert.equal(s1.select.value, '');

  // 3. Non-matching value does NOT corrupt current selection and lists available options.
  const resMiss = runCommit(s1.win, s1.FakeSelect, s1.FakeOption, s1.FakeEvent, s1.select, ['nonexistent'], null);
  assert.equal(resMiss.ok, false);
  assert.match(resMiss.error, /Light Mode \(light\)/);
  assert.equal(s1.select.value, '');

  // 4. Multi-select updates all matched options.
  const s2 = createFakeSelect([
    { value: 'a', text: 'Alpha', selected: true },
    { value: 'b', text: 'Beta' },
    { value: 'c', text: 'Gamma' },
  ], { multiple: true });
  const res2 = runCommit(s2.win, s2.FakeSelect, s2.FakeOption, s2.FakeEvent, s2.select, ['b', 'gamma'], null);
  assert.equal(res2.ok, true);
  assert.deepEqual(s2.select.options.map((o) => o.selected), [false, true, true]);
});

test('DISPATCH_SPEC_CLICK_HELPER fires pointer/mouse/focus/click in spec order with mouse PointerEvent metadata', () => {
  const events = [];
  class FakeEvent {
    constructor(type, init = {}) {
      this.type = type;
      Object.assign(this, init);
    }
  }
  const win = { PointerEvent: FakeEvent, MouseEvent: FakeEvent };
  const el = {
    ownerDocument: { defaultView: win },
    dispatchEvent(evt) { events.push({ kind: evt.type, buttons: evt.buttons, pointerType: evt.pointerType, isPrimary: evt.isPrimary }); },
    focus() { events.push({ kind: 'focus' }); },
    click() { events.push({ kind: 'click' }); },
  };
  const runClick = new Function(
    'window', 'PointerEvent', 'MouseEvent', 'el',
    `${DISPATCH_SPEC_CLICK_HELPER}\ndispatchSpecClick(el, 20, 30, 0, false);`,
  );
  runClick(win, FakeEvent, FakeEvent, el);
  assert.deepEqual(events.map((e) => e.kind), [
    'pointerover', 'mouseover', 'pointerdown', 'mousedown', 'focus', 'pointerup', 'mouseup', 'click',
  ]);
  const down = events.find((e) => e.kind === 'pointerdown');
  const up = events.find((e) => e.kind === 'pointerup');
  assert.equal(down.pointerType, 'mouse');
  assert.equal(down.isPrimary, true);
  assert.equal(down.buttons, 1);
  assert.equal(up.buttons, 0);
});

test('setTabMediaEmulation toggles prefers-color-scheme via Emulation.setEmulatedMedia and cleans up on reset', async () => {
  const calls = [];
  let attached = false;
  let cssCounter = 0;
  const fakeContents = {
    id: 901,
    isDestroyed: () => false,
    once: () => {},
    insertCSS: async (css) => {
      cssCounter += 1;
      const key = `css_${cssCounter}`;
      calls.push({ op: 'insertCSS', css, key });
      return key;
    },
    removeInsertedCSS: async (key) => {
      calls.push({ op: 'removeInsertedCSS', key });
    },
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

  const state1 = await setTabMediaEmulation(fakeContents, 'tab_media_1', { colorScheme: 'light' });
  assert.deepEqual(state1, { colorScheme: 'light', reducedMotion: null });
  assert.deepEqual(getTabMediaEmulation('tab_media_1'), { colorScheme: 'light', reducedMotion: null });
  assert.equal(attached, true);
  assert.deepEqual(calls.find((c) => c.op === 'cdp'), {
    op: 'cdp',
    method: 'Emulation.setEmulatedMedia',
    params: { features: [{ name: 'prefers-color-scheme', value: 'light' }] },
  });
  assert.ok(calls.some((c) => c.op === 'insertCSS' && c.css.includes('color-scheme: light')));

  const state2 = await setTabMediaEmulation(fakeContents, 'tab_media_1', { colorScheme: '' });
  assert.deepEqual(state2, { colorScheme: null, reducedMotion: null });
  assert.equal(attached, false);
  assert.ok(calls.some((c) => c.op === 'removeInsertedCSS' && c.key === 'css_1'));
  assert.ok(calls.some((c) => c.op === 'detach'));
});

test('validateBatchSteps validates allowed batch actions and enforces bounds', () => {
  const valid = validateBatchSteps([
    { action: 'click', ref: 'e1' },
    { action: 'type', ref: 'e2', text: 'hello' },
    { action: 'select', ref: 'e3', values: ['light'] },
    { action: 'wait', networkIdle: true },
    { action: 'viewport', colorScheme: 'light' },
  ]);
  assert.equal(valid.length, 5);
  assert.throws(() => validateBatchSteps([]), /需要非空的 steps 数组/);
  assert.throws(() => validateBatchSteps(Array.from({ length: 16 }, () => ({ action: 'click', ref: 'e1' }))), /单次最多执行 15 步/);
  assert.throws(() => validateBatchSteps([{ action: 'evaluate' }]), /不支持的 action/);
});

test('validateBatchSteps checks locators and observation conditions before execution', () => {
  const [step] = validateBatchSteps([{
    action: 'click',
    target: { role: 'button', name: ' 查看   详情 ', within: { role: 'row', textIncludes: '订单 A-2002' } },
    waitFor: { timeoutMs: 1200 },
    expect: { selector: '#status', textIncludes: '订单 A-2002' },
  }]);
  assert.equal(step.target.name, '查看 详情');
  assert.deepEqual(step.waitFor, { checks: {}, timeoutMs: 1200 });
  assert.deepEqual(step.expect, { checks: { selector: '#status', textIncludes: '订单 A-2002' }, timeoutMs: 5000 });
  assert.throws(() => validateBatchSteps([{ action: 'click', ref: 'e2', target: step.target }]), /不能与其他定位参数一起使用/);
  assert.throws(() => validateBatchSteps([{ action: 'click', ref: 'e2', expect: { timeoutMs: 500 } }]), /expect 至少需要/);
});

test('inspect.cjs scripts compile cleanly for tokens, element, motion, and scroll modes', () => {
  const tokensScript = buildTokensInspectScript();
  const elementScript = buildElementInspectScript({ ref: 'e12' });
  const motionScript = buildMotionInspectScript();
  const scrollScript = buildScrollChoreographyScript(5);

  for (const [label, script] of [
    ['tokens', tokensScript],
    ['element', elementScript],
    ['motion', motionScript],
    ['scroll', scrollScript],
  ]) {
    assert.doesNotThrow(() => new Function(script), `${label} inspect script must compile`);
  }
  assert.match(tokensScript, /resolveColorHex|canvas/);
  assert.match(tokensScript, /cssVariables/);
  assert.match(tokensScript, /spacing/);
  assert.match(elementScript, /targetRef = "e12"/);
  assert.match(elementScript, /::before/);
  assert.match(motionScript, /spring/);
  assert.match(motionScript, /keyframes/);
  assert.match(scrollScript, /stickyOrFixed/);
  assert.match(scrollScript, /transformMotion/);
});

test('read-only CDP helpers (getMatchedStylesCdp & captureFullPageScreenshotCdp) auto-detach when unowned', async () => {
  const calls = [];
  let attached = false;
  const fakeContents = {
    id: 902,
    isDestroyed: () => false,
    executeJavaScript: async () => ({ width: 1280, height: 2400, viewportWidth: 1280, dpr: 2 }),
    debugger: {
      isAttached: () => attached,
      attach: (ver) => { attached = true; calls.push({ op: 'attach', ver }); },
      detach: () => { attached = false; calls.push({ op: 'detach' }); },
      sendCommand: async (method, params) => {
        calls.push({ op: 'cdp', method, params });
        if (method === 'DOM.getDocument') return { root: { nodeId: 1 } };
        if (method === 'DOM.querySelector') return { nodeId: 42 };
        if (method === 'CSS.getMatchedStylesForNode') {
          return {
            matchedCSSRules: [{
              rule: {
                origin: 'regular',
                selectorList: { text: '.btn-primary' },
                style: { cssProperties: [{ name: 'background-color', value: 'rgb(15, 23, 42)' }] },
              },
            }],
            cssKeyframesRules: [{
              animationName: { text: 'fadeIn' },
              keyframes: [{ keyText: { text: '0%' }, style: { cssProperties: [{ name: 'opacity', value: '0' }] } }],
            }],
          };
        }
        if (method === 'Page.captureScreenshot') {
          return { data: Buffer.from('fake-jpeg').toString('base64') };
        }
        return {};
      },
    },
  };

  const matched = await getMatchedStylesCdp(fakeContents, 'tab_cdp_ro_1', '[data-pi-ref="e5"]');
  assert.equal(attached, false, 'read-only matched styles must auto-detach');
  assert.equal(matched.matchedRules.length, 1);
  assert.equal(matched.matchedRules[0].selector, '.btn-primary');
  assert.equal(matched.keyframes[0].name, 'fadeIn');

  const full = await captureFullPageScreenshotCdp(fakeContents, 'tab_cdp_ro_1');
  assert.equal(attached, false, 'read-only fullPage capture must auto-detach');
  assert.equal(full.mimeType, 'image/jpeg');
  assert.equal(full.width, 1280);
  assert.equal(full.height, 2400);
  assert.equal(full.fullPage, true);
  assert.equal(Buffer.from(full.data, 'base64').toString('utf8'), 'fake-jpeg');
});

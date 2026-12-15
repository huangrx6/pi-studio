'use strict';

const {
  assertFocusedFrameAct,
  readNativeRef,
  sameNativeDocument,
  withNativeFrame,
} = require('./accessibility.cjs');
const { flashHighlight, showBrowserCursorAction } = require('./action-overlay.cjs');
const {
  COMMIT_NATIVE_SELECT_HELPER,
  FIND_REF_HELPER,
  VISUAL_GLIDE_MS,
  browserActionError,
  maybeSnapshot,
  runInTab,
  shouldAnimateOverlay,
  sleep,
  withAgentInputFlag,
  withTabAction,
} = require('./action-runtime.cjs');
const { canUseCdpInput, dispatchCdpKeyPress } = require('./cdp.cjs');
const { assertNotPaused } = require('./queue.cjs');
const { frameOrigin } = require('./site-policy.cjs');
const { ACTION_SNAPSHOT_OPTIONS } = require('./snapshot.cjs');
const { getTabWebContents, resolveBrowserTab } = require('./tabs.cjs');

const WRITE_TEXT_VALUE_HELPER = `
  const writeTextValue = (el, text, clear) => {
    if (el.tagName === 'SELECT') {
      const committed = commitNativeSelect(el, [text]);
      if (!committed.ok) return committed;
    } else if (el.isContentEditable) {
      el.textContent = clear ? text : ((el.textContent || '') + text);
      el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, data: text, inputType: 'insertText' }));
    } else if ('value' in el) {
      const win = el.ownerDocument?.defaultView || window;
      const proto = el.tagName === 'TEXTAREA'
        ? (win.HTMLTextAreaElement?.prototype || HTMLTextAreaElement.prototype)
        : (win.HTMLInputElement?.prototype || HTMLInputElement.prototype);
      const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
      const setter = descriptor && descriptor.set;
      const prevVal = String(el.value || '');
      const nextVal = clear ? text : (prevVal + text);
      try {
        if (el._valueTracker && typeof el._valueTracker.setValue === 'function') {
          el._valueTracker.setValue(prevVal);
        }
      } catch {}
      if (setter) setter.call(el, nextVal);
      else el.value = nextVal;
      const inputType = el.tagName === 'INPUT' ? String(el.type || '').toLowerCase() : '';
      if (['date', 'time', 'datetime-local', 'month', 'week', 'color', 'range'].includes(inputType) && nextVal && String(el.value || '') !== nextVal) {
        if (setter) setter.call(el, prevVal);
        else el.value = prevVal;
        return { ok: false, error: '原生 ' + inputType + ' 控件值格式无效（请使用标准 ISO 格式）' };
      }
      el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, data: text, inputType: 'insertText' }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      return { ok: false, error: '该元素不支持输入' };
    }
    return { ok: true };
  };
`;

const NATIVE_TARGET_HELPER = `
  const checkTarget = (el, writing = true) => {
    if (!el?.isConnected || el.ownerDocument !== document) return { stale: true };
    if (!el.getClientRects().length || !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) {
      return { error: '目标元素尚不可见', reason: 'target_hidden' };
    }
    for (let node = el; node; node = node.parentElement || node.getRootNode().host) {
      if (node.matches(':disabled, [inert], [aria-disabled="true"]')) return { error: '目标元素尚未启用', reason: 'target_disabled' };
    }
    if (writing && el.matches('[readonly], [aria-readonly="true"]')) return { error: '目标元素为只读' };
    return {};
  };
`;

function assertNativeActionResult(result) {
  if (!result?.ok) throw browserActionError('browser_target_unavailable', result?.error || 'iframe 控件操作失败');
  return result;
}

async function fillNativeFields(contents, tabId, records, fields, options) {
  const record = records[0];
  if (!records.every(target => sameNativeDocument(record, target))) {
    throw browserActionError('browser_frame_scope_mismatch', '批量填写的编号须来自同一 AX 文档，可在 browser_batch 中分步骤填写');
  }
  if (record.isChild && options.submit && !options.hasExpectation) {
    throw browserActionError('browser_confirmation_required', 'iframe 提交须使用带有 expect 的 browser_batch 步骤');
  }
  const trace = options.trace;
  return withNativeFrame(contents, tabId, record, 'act', async frame => {
    const nodes = await Promise.all(records.map(target => frame.resolve(target)));
    const filled = [];
    for (const [index, item] of fields.entries()) {
      assertNotPaused(tabId);
      const result = await frame.call(nodes[index], `function ({ value, clear, allowCheck }) {
        ${NATIVE_TARGET_HELPER}
        ${COMMIT_NATIVE_SELECT_HELPER}
        ${WRITE_TEXT_VALUE_HELPER}
        const el = this.control || this;
        const check = checkTarget(el);
        if (check.stale || check.error) return { ...check, input: 'not_dispatched' };
        const toggle = allowCheck && el.matches('input[type="checkbox"], input[type="radio"]');
        const editable = el.isContentEditable || el.matches('select, textarea, input:not([type="hidden"]):not([type="file"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="image"]):not([type="checkbox"]):not([type="radio"])');
        if (!toggle && !editable) return { error: '该元素不支持输入', input: 'not_dispatched' };
        el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
        el.focus();
        if (!el.isConnected) return { stale: true };
        if (toggle) {
          const checked = ['true', '1', 'yes', 'on'].includes(value.toLowerCase());
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked').set.call(el, checked);
          el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        } else {
          const result = writeTextValue(el, value, clear);
          if (!result.ok) return { ...result, input: 'not_dispatched' };
        }
        const displayed = el.type === 'password' ? '••••••'
          : toggle ? String(el.checked) : String(el.isContentEditable ? el.textContent : el.value).slice(0, 120);
        return { ok: true, input: 'dispatched', tag: el.localName, value: displayed };
      }`, [{ ...item, allowCheck: options.multi }], state => {
        if (!filled.length || state !== 'not_dispatched') trace?.setInput(state);
        else trace?.setInput('dispatched');
      });
      const { tag, value } = assertNativeActionResult(result);
      filled.push({ ref: item.ref, tag, value });
    }
    if (options.submit) {
      assertNotPaused(tabId);
      assertNativeActionResult(await frame.call(nodes.at(-1), `function () {
        ${NATIVE_TARGET_HELPER}
        const el = this.control || this;
        const check = checkTarget(el);
        if (check.stale || check.error) return check;
        const form = el.form || el.closest('form');
        if (!form) return { error: '找不到待提交的表单，请用带 expect 的按键或点击步骤' };
        HTMLFormElement.prototype.requestSubmit.call(form);
        return { ok: true, input: 'dispatched' };
      }`, [], trace?.setInput));
    }
    return filled;
  });
}

async function typeBrowserRef(tabId, ref, text, options = {}) {
  const target = String(ref || '').trim();
  const value = String(text ?? '');
  if (value.length > 20_000) throw new Error('输入过长');
  const clear = options.clear !== false;
  const submit = options.submit === true;
  const preview = value.length > 20 ? `${value.slice(0, 20)}…` : value;
  const label = options.label || (preview ? `输入「${preview}」` : '输入文本');
  return withTabAction(tabId, 'act', async (id) => {
    const activeEntry = resolveBrowserTab(id);
    const contents = getTabWebContents(activeEntry);
    const native = readNativeRef(contents, target);
    if (native) {
      const [element] = await fillNativeFields(contents, id, [native], [{ ref: target, value, clear }], options);
      const alive = !contents.isDestroyed();
      return {
        ok: true, tabId: id, url: alive ? contents.getURL() : activeEntry.url, ref: target,
        element: { ok: true, tag: element.tag, value: element.value },
        snapshot: alive ? await maybeSnapshot(activeEntry, options.snapshot, { ...ACTION_SNAPSHOT_OPTIONS, mode: 'ax', tabId: id }) : null,
      };
    }
    if (target) {
      await flashHighlight(id, target, label, 'click');
    } else {
      // Glide the live cursor onto the currently focused input with a click ripple.
      try {
        const { result: box } = await runInTab(id, `(() => {
          let el = document.activeElement;
          while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
          if (!el || el === document.body || el === document.documentElement) return null;
          const r = el.getBoundingClientRect();
          if (r.width <= 0 && r.height <= 0) return null;
          return { x: Math.round(r.left + Math.min(r.width / 2, Math.max(12, r.width - 12))), y: Math.round(r.top + r.height / 2) };
        })()`);
        await showBrowserCursorAction(id, {
          label,
          kind: 'click',
          ...(box ? { x: box.x, y: box.y } : {}),
        });
        if (shouldAnimateOverlay()) await sleep(VISUAL_GLIDE_MS);
      } catch {
        await showBrowserCursorAction(id, { label, kind: 'click' });
      }
    }
    const { entry, result } = await runInTab(id, `(async () => {
      ${FIND_REF_HELPER}
      ${COMMIT_NATIVE_SELECT_HELPER}
      ${WRITE_TEXT_VALUE_HELPER}
      const targetRef = ${JSON.stringify(target)};
      let el = null;
      if (targetRef) {
        el = findPiRef(targetRef);
        if (!el) return { ok: false, code: 'browser_ref_stale', error: '元素引用已失效，请重新 browser_snapshot' };
      } else {
        el = document.activeElement;
        while (el && el.shadowRoot && el.shadowRoot.activeElement) {
          el = el.shadowRoot.activeElement;
        }
        if (!el || el === document.body || el === document.documentElement) {
          return { ok: false, error: '当前没有已聚焦的输入框，请先点击输入框或提供 ref' };
        }
      }
      if (el.tagName === 'LABEL' && el.control && !el.isContentEditable) {
        el = el.control;
      }
      if (isNodeDisabled(el)) return { ok: false, error: '输入框处于禁用状态' };
      el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      if (typeof el.focus === 'function') el.focus();
      const text = ${JSON.stringify(value)};
      const clear = ${clear ? 'true' : 'false'};

      const written = writeTextValue(el, text, clear);
      if (!written.ok) return written;
      if (${submit ? 'true' : 'false'}) {
        // Allow reactive web components / frameworks (Lit, React) to flush state before submitting.
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        if ('value' in el && el.tagName !== 'SELECT' && !el.isContentEditable && clear && String(el.value || '') !== text) {
          const win = el.ownerDocument?.defaultView || window;
          const proto = el.tagName === 'TEXTAREA'
            ? (win.HTMLTextAreaElement?.prototype || HTMLTextAreaElement.prototype)
            : (win.HTMLInputElement?.prototype || HTMLInputElement.prototype);
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
          if (setter) setter.call(el, text);
          else el.value = text;
          el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }
        const form = typeof el.form !== 'undefined' ? el.form : el.closest('form');
        if (form && typeof form.requestSubmit === 'function') form.requestSubmit();
        else if (form) form.submit();
        else el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
      }
      const isPassword = el.tagName === 'INPUT' && String(el.type || '').toLowerCase() === 'password';
      return {
        ok: true,
        tag: el.tagName.toLowerCase(),
        value: isPassword ? '••••••' : ('value' in el ? String(el.value || '') : String(el.textContent || '')).slice(0, 120),
      };
    })()`);
    if (!result?.ok) {
      if (result?.code === 'browser_ref_stale') options.trace?.setInput('not_dispatched');
      throw browserActionError(result?.code, result?.error || '输入失败');
    }
    return {
      ok: true,
      tabId: entry.id,
      url: entry.url,
      ...(target ? { ref: target } : {}),
      element: result,
      snapshot: await maybeSnapshot(entry, options.snapshot),
    };
  }, { action: 'type', label });
}

async function fillBrowserFields(tabId, fields, options = {}) {
  const list = Array.isArray(fields) ? fields.filter((item) => item && typeof item === 'object') : [];
  if (!list.length) throw new Error('需要至少一个表单字段（fields）');
  if (list.length > 30) throw new Error('单次批量填写最多支持 30 个字段');
  const normalized = list.map((item) => {
    const ref = String(item.ref || '').trim();
    if (!ref) throw new Error('每个字段都需要 ref');
    const value = String(item.value ?? item.text ?? '');
    if (value.length > 20_000) throw new Error(`字段 ${ref} 输入过长`);
    return { ref, value, clear: item.clear !== false };
  });
  const submit = options.submit === true;
  const label = `批量填写 ${normalized.length} 项`;
  return withTabAction(tabId, 'act', async (id) => {
    const activeEntry = resolveBrowserTab(id);
    const contents = getTabWebContents(activeEntry);
    const native = normalized.map(field => readNativeRef(contents, field.ref));
    if (native.some(Boolean)) {
      const filled = await fillNativeFields(contents, id, native, normalized, { ...options, multi: true });
      const alive = !contents.isDestroyed();
      return {
        ok: true, tabId: id, url: alive ? contents.getURL() : activeEntry.url, filled,
        snapshot: alive ? await maybeSnapshot(activeEntry, options.snapshot, { ...ACTION_SNAPSHOT_OPTIONS, mode: 'ax', tabId: id }) : null,
      };
    }
    await showBrowserCursorAction(id, { ref: normalized[0].ref, label, kind: 'click' });
    const { entry, result } = await runInTab(id, `(async () => {
      ${FIND_REF_HELPER}
      ${COMMIT_NATIVE_SELECT_HELPER}
      const items = ${JSON.stringify(normalized)};
      const filled = [];
      let lastEl = null;
      for (const item of items) {
        const el = findPiRef(item.ref);
        if (!el) return { ok: false, error: '找不到元素 ' + item.ref + '，请重新 snapshot', filled };
        el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
        if (typeof el.focus === 'function') el.focus();
        lastEl = el;
        if (el.tagName === 'SELECT') {
          const committed = commitNativeSelect(el, [item.value]);
          if (!committed.ok) return { ok: false, error: item.ref + ': ' + committed.error, filled };
          filled.push({ ref: item.ref, tag: 'select', value: committed.value });
        } else if (el.tagName === 'INPUT' && (String(el.type || '').toLowerCase() === 'checkbox' || String(el.type || '').toLowerCase() === 'radio')) {
          const wantChecked = ['true', '1', 'yes', 'on', 'checked'].includes(item.value.trim().toLowerCase());
          if (Boolean(el.checked) !== wantChecked) el.click();
          filled.push({ ref: item.ref, tag: 'input', checked: Boolean(el.checked) });
        } else if (el.isContentEditable) {
          el.textContent = item.clear ? item.value : ((el.textContent || '') + item.value);
          el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, data: item.value, inputType: 'insertText' }));
          filled.push({ ref: item.ref, tag: el.tagName.toLowerCase(), value: String(el.textContent || '').slice(0, 80) });
        } else if ('value' in el) {
          const win = el.ownerDocument?.defaultView || window;
          const proto = el.tagName === 'TEXTAREA'
            ? (win.HTMLTextAreaElement?.prototype || HTMLTextAreaElement.prototype)
            : (win.HTMLInputElement?.prototype || HTMLInputElement.prototype);
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
          const prevVal = String(el.value || '');
          const nextVal = item.clear ? item.value : (prevVal + item.value);
          try {
            if (el._valueTracker && typeof el._valueTracker.setValue === 'function') {
              el._valueTracker.setValue(prevVal);
            }
          } catch {}
          if (setter) setter.call(el, nextVal);
          else el.value = nextVal;
          el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, data: item.value, inputType: 'insertText' }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          const isPassword = el.tagName === 'INPUT' && String(el.type || '').toLowerCase() === 'password';
          filled.push({ ref: item.ref, tag: el.tagName.toLowerCase(), value: isPassword ? '••••••' : String(el.value || '').slice(0, 80) });
        } else {
          return { ok: false, error: '元素 ' + item.ref + ' 不支持输入', filled };
        }
      }
      if (${submit ? 'true' : 'false'} && lastEl) {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const form = typeof lastEl.form !== 'undefined' ? lastEl.form : lastEl.closest?.('form');
        if (form && typeof form.requestSubmit === 'function') form.requestSubmit();
        else if (form) form.submit();
        else lastEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
      }
      return { ok: true, filled };
    })()`);
    if (!result?.ok) throw new Error(result?.error || '批量填写失败');
    return {
      ok: true,
      tabId: entry.id,
      url: entry.url,
      filled: result.filled,
      snapshot: await maybeSnapshot(entry, options.snapshot),
    };
  }, { action: 'type', label });
}

function parseKeyCombo(combo) {
  const raw = String(combo || '').trim();
  if (!raw) throw new Error('需要指定按键（例如 Escape、Tab、Enter、Shift+Tab、Meta+K）');
  const parts = raw.split('+').map((part) => part.trim()).filter(Boolean);
  if (!parts.length) throw new Error('按键格式无效');
  const modifiers = [];
  let keyCode = parts[parts.length - 1];
  for (let i = 0; i < parts.length - 1; i += 1) {
    const mod = parts[i].toLowerCase();
    if (mod === 'shift') modifiers.push('shift');
    else if (mod === 'ctrl' || mod === 'control') modifiers.push('control');
    else if (mod === 'alt' || mod === 'option') modifiers.push('alt');
    else if (mod === 'meta' || mod === 'cmd' || mod === 'command') modifiers.push('meta');
    else if (mod === 'mod') modifiers.push(process.platform === 'darwin' ? 'meta' : 'control');
  }
  const aliases = {
    esc: 'Escape',
    escape: 'Escape',
    return: 'Enter',
    enter: 'Enter',
    tab: 'Tab',
    space: 'Space',
    ' ': 'Space',
    backspace: 'Backspace',
    delete: 'Delete',
    up: 'Up',
    arrowup: 'Up',
    down: 'Down',
    arrowdown: 'Down',
    left: 'Left',
    arrowleft: 'Left',
    right: 'Right',
    arrowright: 'Right',
    home: 'Home',
    end: 'End',
    pageup: 'PageUp',
    pagedown: 'PageDown',
  };
  const normalized = aliases[keyCode.toLowerCase()] || keyCode;
  const domKeyMap = {
    Up: 'ArrowUp',
    Down: 'ArrowDown',
    Left: 'ArrowLeft',
    Right: 'ArrowRight',
    Space: ' ',
  };
  return {
    raw,
    keyCode: normalized,
    domKey: domKeyMap[normalized] || normalized,
    modifiers: [...new Set(modifiers)],
  };
}

async function sendBrowserKeyEventsCdp(contents, tabId, parsed) {
  const { down, up } = nativeKeyEvent(parsed);
  await dispatchCdpKeyPress(contents, tabId, { down, up });
}

const CDP_KEY_CODES = {
  Escape: 27, Enter: 13, Tab: 9, Space: 32, Backspace: 8, Delete: 46,
  ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40,
  Home: 36, End: 35, PageUp: 33, PageDown: 34, Insert: 45,
};
const CDP_PUNCTUATION = {
  '-': ['Minus', 189], '=': ['Equal', 187], '[': ['BracketLeft', 219], ']': ['BracketRight', 221],
  '\\': ['Backslash', 220], ';': ['Semicolon', 186], "'": ['Quote', 222], ',': ['Comma', 188],
  '.': ['Period', 190], '/': ['Slash', 191], '`': ['Backquote', 192],
};
const CDP_MODIFIERS = { alt: 1, control: 2, meta: 4, shift: 8 };

function nativeKeyEvent(parsed) {
  const { keyCode, domKey, modifiers } = parsed;
  let code = keyCode === 'Space' ? 'Space' : domKey;
  let key = domKey;
  let windowsVirtualKeyCode = Object.hasOwn(CDP_KEY_CODES, code) ? CDP_KEY_CODES[code] : undefined;
  if (/^[a-z]$/i.test(keyCode)) {
    code = 'Key' + keyCode.toUpperCase();
    key = modifiers.includes('shift') ? keyCode.toUpperCase() : keyCode.toLowerCase();
    windowsVirtualKeyCode = keyCode.toUpperCase().charCodeAt(0);
  } else if (/^\d$/.test(keyCode)) {
    code = 'Digit' + keyCode;
    windowsVirtualKeyCode = keyCode.charCodeAt(0);
  } else if (Object.hasOwn(CDP_PUNCTUATION, keyCode)) {
    [code, windowsVirtualKeyCode] = CDP_PUNCTUATION[keyCode];
  } else if (/^F(?:[1-9]|1\d|2[0-4])$/.test(keyCode)) {
    windowsVirtualKeyCode = 111 + Number(keyCode.slice(1));
  }
  if (!windowsVirtualKeyCode) throw browserActionError('browser_key_unsupported', 'AX 按键不支持这个键名，请使用标准键名');
  const modifierMask = modifiers.reduce((mask, modifier) => mask | CDP_MODIFIERS[modifier], 0);
  let text = '';
  if ((modifierMask & 7) === 0) {
    if (keyCode === 'Enter') text = '\r';
    else if (key.length === 1) text = key;
  }
  const event = { key, code, windowsVirtualKeyCode, modifiers: modifierMask };
  return {
    down: { ...event, type: text ? 'keyDown' : 'rawKeyDown', ...(text ? { text } : {}) },
    up: { ...event, type: 'keyUp' },
  };
}

async function pressNativeReference(contents, tabId, record, parsed, options) {
  const { down, up } = nativeKeyEvent(parsed);
  const requireConfirmation = record.isChild && !options.hasExpectation && parsed.modifiers.length === 0;
  await withAgentInputFlag(contents, () => withNativeFrame(contents, tabId, record, 'act', async frame => {
    const node = await frame.resolve(record);
    assertNotPaused(tabId);
    const result = await frame.call(node, `function (submissionKey) {
      ${NATIVE_TARGET_HELPER}
      const el = this.control || this;
      const check = checkTarget(el, false);
      if (check.stale || check.error) return check;
      if (submissionKey && el.form) {
        const submitter = el.matches('button[type="submit"], button:not([type]), input[type="submit"], input[type="image"]');
        const implicitSubmit = submissionKey === 'Enter' && el.matches('input') &&
          ['text', 'search', 'email', 'password', 'url', 'tel', 'number', 'date', 'time', 'week', 'month', 'datetime-local'].includes(el.type);
        if (submitter || implicitSubmit) return { confirmationRequired: true };
      }
      el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
      el.focus();
      if (!el.isConnected) return { stale: true };
      if (el.getRootNode().activeElement !== el) return { error: '目标无法获得键盘焦点' };
      const path = [];
      for (let child = window; child !== child.parent; child = child.parent) {
        const parent = child.parent;
        let index = 0;
        while (index < parent.length && parent[index] !== child) index += 1;
        if (index === parent.length) return { error: '目标 iframe 已离开页面' };
        path.unshift(index);
      }
      return { ok: true, path };
    }`, [requireConfirmation && ['Enter', 'Space'].includes(parsed.keyCode) ? parsed.keyCode : null]);
    if (result.confirmationRequired) {
      throw browserActionError('browser_confirmation_required', 'iframe 表单提交按键须使用带有 expect 的 browser_batch 步骤');
    }
    assertNativeActionResult(result);
    assertNotPaused(tabId);
    frame.assertAccess();
    const expected = result.path.reduce((parent, index) => parent?.frames[index], contents.mainFrame);
    const remainsFocused = () => {
      const focused = contents.focusedFrame;
      return focused && expected?.frameTreeNodeId === focused.frameTreeNodeId
        && frameOrigin(focused.origin) === frameOrigin(record.origin);
    };
    if (!remainsFocused()) {
      throw browserActionError('browser_frame_focus_changed', '键盘焦点已离开目标 iframe，已停止发送按键');
    }
    assertFocusedFrameAct(contents);
    options.trace?.setInput('unknown');
    await frame.dispatchKey(down);
    options.trace?.setInput('dispatched');
    // Tab and page handlers can move focus. Dispatch no further events when
    // focus has moved to another frame after keydown.
    if (remainsFocused()) {
      assertNotPaused(tabId);
      await frame.dispatchKey(up);
    }
  }));
  await sleep(80);
}

async function pressBrowserKey(tabId, key, options = {}) {
  const parsed = parseKeyCombo(key);
  const targetRef = String(options.ref || '').trim();
  return withTabAction(tabId, 'act', async (id) => {
    const entry = resolveBrowserTab(id);
    const contents = getTabWebContents(entry);
    if (!contents) throw new Error('浏览器标签尚未就绪');
    const native = readNativeRef(contents, targetRef);
    if (native) {
      await pressNativeReference(contents, id, native, parsed, options);
    } else if (targetRef) {
      await flashHighlight(id, targetRef, `按键 ${parsed.raw}`, 'move');
      const guestFocused = Boolean(contents.isFocused?.());
      const { result: focused } = await runInTab(id, `(() => {
        ${FIND_REF_HELPER}
        const el = findPiRef(${JSON.stringify(targetRef)});
        if (!el) return { ok: false };
        // Invariant 3.5: only move DOM focus when the user is not actively typing elsewhere in a focused AI page.
        const active = document.activeElement;
        const userTypingElsewhere = ${guestFocused ? 'true' : 'false'}
          && active && active !== el && active !== document.body && active !== document.documentElement
          && (active.isContentEditable || active.tagName === 'INPUT' || active.tagName === 'TEXTAREA');
        if (!userTypingElsewhere) el.focus?.();
        return { ok: true };
      })()`);
      if (!focused?.ok) {
        options.trace?.setInput('not_dispatched');
        throw browserActionError('browser_ref_stale', '元素引用已失效，请重新 browser_snapshot');
      }
    } else {
      await showBrowserCursorAction(id, { label: `按下 ${parsed.raw}`, kind: 'move' });
      if (shouldAnimateOverlay()) await sleep(120);
    }
    let cdpDispatched = false;
    if (!native && canUseCdpInput(contents)) {
      await withAgentInputFlag(contents, async () => {
        assertFocusedFrameAct(contents);
        try {
          await sendBrowserKeyEventsCdp(contents, id, parsed);
          cdpDispatched = true;
          await sleep(80);
        } catch (err) {
          if (err?.code !== 'browser_key_unsupported') throw err;
        }
      });
    }
    if (!native && !cdpDispatched) {
      assertFocusedFrameAct(contents);
      await runInTab(id, `(() => {
        const target = document.activeElement || document.body || document.documentElement;
        const init = {
          key: ${JSON.stringify(parsed.domKey)},
          bubbles: true,
          cancelable: true,
          shiftKey: ${parsed.modifiers.includes('shift') ? 'true' : 'false'},
          ctrlKey: ${parsed.modifiers.includes('control') ? 'true' : 'false'},
          altKey: ${parsed.modifiers.includes('alt') ? 'true' : 'false'},
          metaKey: ${parsed.modifiers.includes('meta') ? 'true' : 'false'},
        };
        target.dispatchEvent(new KeyboardEvent('keydown', init));
        target.dispatchEvent(new KeyboardEvent('keyup', init));
      })()`);
    }
    return {
      ok: true,
      tabId: entry.id,
      url: entry.url,
      key: parsed.raw,
      modifiers: parsed.modifiers,
      snapshot: await maybeSnapshot(entry, options.snapshot === true,
        native ? { ...ACTION_SNAPSHOT_OPTIONS, mode: 'ax', tabId: id } : ACTION_SNAPSHOT_OPTIONS),
    };
  }, { action: 'press', label: `按下 ${parsed.raw}` });
}

module.exports = {
  NATIVE_TARGET_HELPER,
  assertNativeActionResult,
  fillBrowserFields,
  parseKeyCombo,
  pressBrowserKey,
  sendBrowserKeyEventsCdp,
  typeBrowserRef,
};

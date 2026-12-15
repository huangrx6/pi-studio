'use strict';

const {
  assertNotPaused,
  beginBrowserActivity,
  endBrowserActivity,
  enqueueBrowserAction,
} = require('./queue.cjs');
const { getBrowserPreferences } = require('./settings.cjs');
const { assertSiteActionAllowed } = require('./site-policy.cjs');
const {
  ACTION_SNAPSHOT_OPTIONS,
  captureBrowserSnapshot,
  computeTabOutlineDelta,
  executeBrowserRefScript,
} = require('./snapshot.cjs');
const { getTabWebContents, resolveBrowserTab } = require('./tabs.cjs');
const { AsyncLocalStorage } = require('node:async_hooks');

const VISUAL_GLIDE_MS = 40;
const browserBatchContext = new AsyncLocalStorage();

const FIND_REF_HELPER = `
  const findAttrDeep = (attr, val) => {
    if (!attr) return null;
    const selector = '[' + attr + '=' + JSON.stringify(String(val)) + ']';
    const search = (root) => {
      if (!root || typeof root.querySelector !== 'function') return null;
      try {
        const direct = root.querySelector(selector);
        if (direct) return direct;
        const all = root.querySelectorAll('*');
        for (const el of all) {
          if (el.shadowRoot) {
            const hit = search(el.shadowRoot);
            if (hit) return hit;
          }
          if (el.tagName === 'IFRAME') {
            try {
              const doc = el.contentDocument;
              if (doc) {
                const hit = search(doc);
                if (hit) return hit;
              }
            } catch {}
          }
        }
      } catch {}
      return null;
    };
    return search(document);
  };
  const clearAttrDeep = (attr) => {
    const selector = '[' + attr + ']';
    const clear = (root) => {
      if (!root || typeof root.querySelectorAll !== 'function') return;
      try {
        root.querySelectorAll(selector).forEach((el) => el.removeAttribute(attr));
        for (const el of root.querySelectorAll('*')) {
          if (el.shadowRoot) clear(el.shadowRoot);
          if (el.tagName === 'IFRAME') {
            try { if (el.contentDocument) clear(el.contentDocument); } catch {}
          }
        }
      } catch {}
    };
    clear(document);
  };
`;

const COMMIT_NATIVE_SELECT_HELPER = `
  const normSelectText = (raw) => String(raw ?? '')
    .replace(/[\\u200B\\u200C\\u200D\\u2060\\uFEFF]/g, '')
    .replace(/\\s+/g, ' ')
    .trim();
  const isNodeDisabled = (node) => Boolean(
    node && (node.disabled || (typeof node.matches === 'function' && node.matches(':disabled')) || node.closest?.('[inert]'))
  );
  const commitNativeSelect = (selectEl, wantedList, explicitOption = null) => {
    if (!selectEl || selectEl.tagName !== 'SELECT') {
      return { ok: false, error: '目标不是下拉框' };
    }
    if (isNodeDisabled(selectEl)) {
      return { ok: false, error: '下拉框处于禁用状态' };
    }
    const win = selectEl.ownerDocument?.defaultView || window;
    const options = Array.from(selectEl.options || []);
    let matches = [];
    if (explicitOption) {
      const idx = options.indexOf(explicitOption);
      if (idx >= 0) {
        if (isNodeDisabled(explicitOption)) return { ok: false, error: '该选项处于禁用状态' };
        matches = [{
          index: idx,
          option: explicitOption,
          text: normSelectText(explicitOption.label || explicitOption.textContent),
        }];
      }
    }
    if (!matches.length) {
      const wanted = Array.isArray(wantedList)
        ? wantedList.map((v) => String(v ?? ''))
        : [String(wantedList ?? '')];
      const matchedIndexes = new Set();
      for (const w of wanted) {
        const wNorm = normSelectText(w);
        const wLower = wNorm.toLowerCase();
        let foundIdx = options.findIndex((opt) => {
          if (isNodeDisabled(opt)) return false;
          const optVal = String(opt.value ?? '');
          const optText = normSelectText(opt.textContent);
          const optLabel = normSelectText(opt.label);
          return optVal === w
            || (optText && optText === wNorm)
            || (optLabel && optLabel === wNorm);
        });
        if (foundIdx < 0) {
          foundIdx = options.findIndex((opt) => {
            if (isNodeDisabled(opt)) return false;
            const optVal = String(opt.value ?? '').trim().toLowerCase();
            const optText = normSelectText(opt.textContent).toLowerCase();
            const optLabel = normSelectText(opt.label).toLowerCase();
            return optVal === wLower
              || (optText && optText === wLower)
              || (optLabel && optLabel === wLower);
          });
        }
        if (foundIdx >= 0 && !matchedIndexes.has(foundIdx)) {
          matchedIndexes.add(foundIdx);
          const opt = options[foundIdx];
          const optText = normSelectText(opt.textContent);
          const optLabel = normSelectText(opt.label);
          matches.push({ index: foundIdx, option: opt, text: optText || optLabel || String(opt.value ?? '') });
        }
      }
    }
    if (!matches.length) {
      const available = options
        .filter((opt) => !isNodeDisabled(opt))
        .slice(0, 12)
        .map((opt) => {
          const text = normSelectText(opt.label || opt.textContent);
          const val = String(opt.value ?? '');
          return val && text && val !== text ? text + ' (' + val + ')' : (text || val);
        })
        .filter(Boolean);
      return {
        ok: false,
        error: available.length ? ('没有匹配的选项（可选：' + available.join(' / ') + '）') : '没有匹配的选项',
      };
    }
    if (!selectEl.multiple && matches.length > 1) {
      matches = [matches[0]];
    }
    const prevValue = String(selectEl.value ?? '');
    if (typeof selectEl.focus === 'function') selectEl.focus();
    const selectProto = win.HTMLSelectElement?.prototype || HTMLSelectElement.prototype;
    const optProto = win.HTMLOptionElement?.prototype || HTMLOptionElement.prototype;
    const selectValSetter = Object.getOwnPropertyDescriptor(selectProto, 'value')?.set;
    const optSelSetter = Object.getOwnPropertyDescriptor(optProto, 'selected')?.set;
    const setOptSelected = (opt, flag) => {
      if (optSelSetter) optSelSetter.call(opt, flag);
      else opt.selected = flag;
    };
    if (selectEl.multiple) {
      const hitSet = new Set(matches.map((m) => m.option));
      for (const opt of options) setOptSelected(opt, hitSet.has(opt));
    } else {
      const chosen = matches[0];
      try {
        if (selectEl._valueTracker && typeof selectEl._valueTracker.setValue === 'function') {
          selectEl._valueTracker.setValue(prevValue);
        }
      } catch {}
      selectEl.selectedIndex = chosen.index;
      if (selectValSetter) selectValSetter.call(selectEl, chosen.option.value);
      else selectEl.value = chosen.option.value;
      if (!chosen.option.selected) setOptSelected(chosen.option, true);
    }
    selectEl.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    selectEl.dispatchEvent(new Event('change', { bubbles: true }));
    return {
      ok: true,
      kind: 'native-select',
      multiple: Boolean(selectEl.multiple),
      expectedValue: selectEl.multiple ? null : String(matches[0].option.value ?? ''),
      expectedValues: matches.map((m) => m.option.value),
      selected: matches.map((m) => (m.option.value !== '' ? m.option.value : m.text)),
      selectedText: matches.map((m) => m.text).filter(Boolean),
      value: String(selectEl.value ?? ''),
    };
  };
`;

const COMPUTE_TOP_POINT_HELPER = `
  const computeTopViewportPoint = (el) => {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const cx = rect.left + Math.min(rect.width / 2, Math.max(4, rect.width - 4));
    const cy = rect.top + Math.min(rect.height / 2, Math.max(4, rect.height - 4));
    let topX = cx;
    let topY = cy;
    let curWin = el.ownerDocument?.defaultView || window;
    while (curWin && curWin !== window) {
      const frame = curWin.frameElement;
      if (!frame) break;
      const fr = frame.getBoundingClientRect();
      const cs = (frame.ownerDocument?.defaultView || window).getComputedStyle(frame);
      topX += fr.left + (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.paddingLeft) || 0);
      topY += fr.top + (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.paddingTop) || 0);
      curWin = frame.ownerDocument?.defaultView;
    }
    const hitDeep = (root, x, y) => {
      if (!root || typeof root.elementFromPoint !== 'function') return null;
      let hit = root.elementFromPoint(x, y);
      while (hit) {
        if (hit.tagName !== 'IFRAME' && (hit === el || (typeof el.contains === 'function' && el.contains(hit)))) return hit;
        if (hit.shadowRoot && typeof hit.shadowRoot.elementFromPoint === 'function') {
          const next = hit.shadowRoot.elementFromPoint(x, y);
          if (!next || next === hit) break;
          hit = next;
          continue;
        }
        if (hit.tagName === 'IFRAME') {
          try {
            const doc = hit.contentDocument;
            if (!doc) break;
            const fr = hit.getBoundingClientRect();
            const cs = (hit.ownerDocument?.defaultView || window).getComputedStyle(hit);
            const ix = x - fr.left - (parseFloat(cs.borderLeftWidth) || 0) - (parseFloat(cs.paddingLeft) || 0);
            const iy = y - fr.top - (parseFloat(cs.borderTopWidth) || 0) - (parseFloat(cs.paddingTop) || 0);
            hit = doc.elementFromPoint(ix, iy);
            x = ix;
            y = iy;
            continue;
          } catch {
            break;
          }
        }
        break;
      }
      return hit;
    };
    topX = Math.round(topX);
    topY = Math.round(topY);
    const vw = window.innerWidth || document.documentElement?.clientWidth || 0;
    const vh = window.innerHeight || document.documentElement?.clientHeight || 0;
    const inViewport = topX >= 0 && topY >= 0 && topX < vw && topY < vh;
    const hit = inViewport ? hitDeep(document, topX, topY) : null;
    const hittable = Boolean(
      hit && hit.tagName !== 'IFRAME' && (
        hit === el
        || (typeof el.contains === 'function' && el.contains(hit))
        || hit.closest?.('label')?.control === el
      )
    );
    return {
      cx,
      cy,
      topX,
      topY,
      hittable,
      inViewport,
      blocker: hit && !hittable ? hit.localName + (hit.id ? '#' + hit.id.slice(0, 80) : '') : '',
    };
  };
`;

function browserActionError(code, message) {
  return Object.assign(new Error(message), { code });
}

function assertPointerTarget(point) {
  if (!point?.inViewport) throw browserActionError('browser_target_not_visible', '目标元素不可见或不在视口内');
  if (!point.hittable) {
    const blocker = point.blocker ? `（${point.blocker}）` : '';
    throw browserActionError('browser_target_blocked', `目标元素被遮挡或无法接收点击${blocker}，请先处理遮挡，再试一次`);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function shouldAnimateOverlay() {
  try {
    return getBrowserPreferences().annotatedScreenshots !== 'never';
  } catch {
    return true;
  }
}

function executeActionScript(contents, script) {
  const locator = browserBatchContext.getStore()?.locator;
  return executeBrowserRefScript(contents, script, locator);
}

function runInTab(tabId, script) {
  const entry = resolveBrowserTab(tabId);
  const contents = getTabWebContents(entry);
  if (!contents) throw new Error('浏览器标签尚未就绪');
  return executeActionScript(contents, script).then((result) => {
    try {
      entry.url = contents.getURL() || entry.url;
      entry.title = contents.getTitle() || entry.title;
    } catch {
      // Guest may have navigated away.
    }
    return { entry, contents, result };
  });
}

function withTabAction(tabId, actionClass, work, meta = {}) {
  const entry = resolveBrowserTab(tabId);
  assertSiteActionAllowed(entry.url, actionClass);
  const run = async () => {
    assertNotPaused(entry.id);
    const live = resolveBrowserTab(entry.id);
    assertSiteActionAllowed(live.url, actionClass);
    const token = meta.trackActivity === false
      ? null
      : beginBrowserActivity({
        tabId: live.id,
        action: meta.action || actionClass,
        label: meta.label || '',
      });
    try {
      return await work(live.id);
    } finally {
      if (token !== null) endBrowserActivity(token);
    }
  };
  const batch = browserBatchContext.getStore();
  return batch?.active && batch.tabId === entry.id ? run() : enqueueBrowserAction(entry.id, run);
}

async function maybeSnapshot(entry, enabled, options = ACTION_SNAPSHOT_OPTIONS) {
  if (enabled === false) return undefined;
  const contents = getTabWebContents(entry);
  if (!contents) return undefined;
  try {
    const snapshot = await captureBrowserSnapshot(contents, options);
    const outline = snapshot.outline || '';
    const delta = computeTabOutlineDelta(entry.id, snapshot.url || entry.url, outline, snapshot.outlineScope);
    return {
      url: snapshot.url,
      title: snapshot.title,
      mode: snapshot.mode,
      scroll: snapshot.scroll,
      nodeCount: Object.keys(snapshot.refs || {}).length,
      truncated: snapshot.truncated,
      warnings: snapshot.warnings,
      outline,
      delta,
    };
  } catch {
    return undefined;
  }
}

async function withAgentInputFlag(contents, work) {
  if (!contents || contents.isDestroyed?.()) return work();
  // Keep the flag tied to the input's frame, so cleanup can finish while a click navigates away.
  const frame = contents.mainFrame || contents;
  try { await frame.executeJavaScript('window.__piAgentInputInFlight = true;', true); } catch {}
  try {
    return await work();
  } finally {
    try { await frame.executeJavaScript('window.__piAgentInputInFlight = false;', true); } catch {}
  }
}

function waitBrowserTimeout(timeoutMs) {
  return Math.min(60_000, Math.max(100, Number(timeoutMs) || 10_000));
}

module.exports = {
  COMMIT_NATIVE_SELECT_HELPER,
  COMPUTE_TOP_POINT_HELPER,
  FIND_REF_HELPER,
  VISUAL_GLIDE_MS,
  assertPointerTarget,
  browserActionError,
  browserBatchContext,
  executeActionScript,
  maybeSnapshot,
  runInTab,
  shouldAnimateOverlay,
  sleep,
  waitBrowserTimeout,
  withAgentInputFlag,
  withTabAction,
};

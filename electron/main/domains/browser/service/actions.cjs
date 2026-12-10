/**
 * DOM actions against guest tabs using document-scoped refs from snapshots,
 * enhanced with real-time virtual AI cursor, floating action pills, click
 * ripples, native keyboard/hover input, drag-and-drop, and viewport emulation.
 */
const { AsyncLocalStorage } = require('node:async_hooks');
const { getBrowserTab, getTabWebContents, listBrowserTabs, resolveBrowserTab } = require('./tabs.cjs');
const { beginBatchTimeline } = require('./batch-timeline.cjs');
const {
  assertFocusedFrameAct, clickNativeReference, readNativeRef, sameNativeDocument, withNativeFrame,
} = require('./accessibility.cjs');
const { scopedTypography } = require('../../appearance/index.cjs');
const {
  ACTION_SNAPSHOT_OPTIONS, captureBrowserSnapshot, computeTabOutlineDelta, documentRevision,
  executeBrowserRefScript, resolveBrowserActionTarget,
} = require('./snapshot.cjs');
const { getInflightRequestCount } = require('./telemetry.cjs');
const {
  assertNotPaused,
  beginBrowserActivity,
  endBrowserActivity,
  enqueueBrowserAction,
  hasActiveBrowserSession,
  setBrowserTabStepProgress,
  subscribeBrowserControl,
} = require('./queue.cjs');
const { requestSetBrowserViewport } = require('./commands.cjs');
const { assertSiteActionAllowed, frameOrigin } = require('./site-policy.cjs');
const { assertBrowserEvaluateAllowed, getBrowserPreferences } = require('./settings.cjs');
const {
  canUseCdpInput,
  dispatchCdpKeyPress,
  dispatchCdpMouseClick,
  dispatchCdpMouseDrag,
  dispatchCdpMouseMove,
  setTabMediaEmulation,
} = require('./cdp.cjs');
const {
  buildAgentCursorScript,
  buildAgentCursorStatusScript,
  buildClearOverlayScript,
  buildOverlayVisibilityScript,
} = require('./overlay.cjs');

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

const DISPATCH_SPEC_CLICK_HELPER = `
  const dispatchSpecClick = (el, cx, cy, btn, dbl) => {
    const win = el.ownerDocument?.defaultView || window;
    const PtrEvent = win.PointerEvent || PointerEvent;
    const MsEvent = win.MouseEvent || MouseEvent;
    const base = { bubbles: true, cancelable: true, composed: true, view: win, clientX: cx, clientY: cy, button: btn };
    const downMouse = { ...base, buttons: btn === 2 ? 2 : btn === 1 ? 4 : 1 };
    const upMouse = { ...base, buttons: 0 };
    const downPtr = { ...downMouse, pointerId: 1, pointerType: 'mouse', isPrimary: true };
    const upPtr = { ...upMouse, pointerId: 1, pointerType: 'mouse', isPrimary: true };
    el.dispatchEvent(new PtrEvent('pointerover', upPtr));
    el.dispatchEvent(new MsEvent('mouseover', upMouse));
    el.dispatchEvent(new PtrEvent('pointerdown', downPtr));
    el.dispatchEvent(new MsEvent('mousedown', downMouse));
    if (typeof el.focus === 'function') el.focus();
    el.dispatchEvent(new PtrEvent('pointerup', upPtr));
    el.dispatchEvent(new MsEvent('mouseup', upMouse));
    if (btn === 2) {
      el.dispatchEvent(new MsEvent('contextmenu', upMouse));
    } else {
      if (typeof el.click === 'function') el.click();
      else el.dispatchEvent(new MsEvent('click', { ...upMouse, detail: 1 }));
      if (dbl) {
        el.dispatchEvent(new PtrEvent('pointerdown', { ...downPtr, detail: 2 }));
        el.dispatchEvent(new MsEvent('mousedown', { ...downMouse, detail: 2 }));
        el.dispatchEvent(new PtrEvent('pointerup', { ...upPtr, detail: 2 }));
        el.dispatchEvent(new MsEvent('mouseup', { ...upMouse, detail: 2 }));
        if (typeof el.click === 'function') el.click();
        el.dispatchEvent(new MsEvent('dblclick', { ...upMouse, detail: 2 }));
      }
    }
  };
`;

let overlayCleanupTimer = null;
let overlayThinkingTimer = null;

function clearOverlaysAcrossTabs() {
  const clearScript = buildClearOverlayScript();
  for (const tab of listBrowserTabs()) {
    const contents = getTabWebContents(tab);
    if (!contents) continue;
    try {
      void contents.executeJavaScript(clearScript, true).catch(() => {});
    } catch {
      // Ignore destroyed or navigating tabs.
    }
  }
}

function setThinkingCursorOnTab(tabId) {
  if (!shouldAnimateOverlay()) return;
  const statusScript = buildAgentCursorStatusScript('AI 思考下一步…');
  const tabs = listBrowserTabs();
  const target = (tabId && tabs.find((item) => item.id === tabId)) || tabs.find((item) => item.active) || tabs[0];
  if (!target) return;
  const contents = getTabWebContents(target);
  if (!contents) return;
  try {
    void contents.executeJavaScript(statusScript, true).catch(() => {});
  } catch {
    // Ignore destroyed or navigating tabs.
  }
}

function clearOverlayOnTab(tabId) {
  const clearScript = buildClearOverlayScript();
  const target = listBrowserTabs().find((item) => item.id === tabId);
  if (!target) return;
  const contents = getTabWebContents(target);
  if (!contents) return;
  try {
    void contents.executeJavaScript(clearScript, true).catch(() => {});
  } catch {
    // Ignore destroyed or navigating tabs.
  }
}

let lastKnownPausedTabs = new Set();

subscribeBrowserControl((payload) => {
  if (!payload || typeof payload !== 'object') return;
  if (payload.type === 'control') {
    const nextPausedTabs = new Set(Array.isArray(payload.pausedTabs) ? payload.pausedTabs : []);
    for (const pausedId of nextPausedTabs) {
      if (!lastKnownPausedTabs.has(pausedId)) clearOverlayOnTab(pausedId);
    }
    lastKnownPausedTabs = nextPausedTabs;
  }
  if (payload.type === 'control' && payload.paused === true) {
    if (overlayCleanupTimer) { clearTimeout(overlayCleanupTimer); overlayCleanupTimer = null; }
    if (overlayThinkingTimer) { clearTimeout(overlayThinkingTimer); overlayThinkingTimer = null; }
    clearOverlaysAcrossTabs();
    return;
  }
  const activity = payload.type === 'activity'
    ? payload
    : payload.type === 'control'
      ? payload.activity
      : null;
  if (!activity) return;
  if (activity.active === true) {
    if (overlayCleanupTimer) { clearTimeout(overlayCleanupTimer); overlayCleanupTimer = null; }
    if (activity.thinking === true) {
      if (overlayThinkingTimer) clearTimeout(overlayThinkingTimer);
      overlayThinkingTimer = setTimeout(() => {
        overlayThinkingTimer = null;
        if (hasActiveBrowserSession()) setThinkingCursorOnTab(activity.tabId);
      }, 1200);
      overlayThinkingTimer.unref?.();
    } else if (overlayThinkingTimer) {
      clearTimeout(overlayThinkingTimer);
      overlayThinkingTimer = null;
    }
    return;
  }
  if (activity.active === false) {
    if (overlayThinkingTimer) { clearTimeout(overlayThinkingTimer); overlayThinkingTimer = null; }
    if (overlayCleanupTimer) clearTimeout(overlayCleanupTimer);
    overlayCleanupTimer = setTimeout(() => {
      overlayCleanupTimer = null;
      if (!hasActiveBrowserSession()) clearOverlaysAcrossTabs();
    }, 350);
    overlayCleanupTimer.unref?.();
  }
});

const VIEWPORT_PRESETS = Object.freeze({
  desktop: { width: 1440, height: 900, label: '桌面 1440×900' },
  laptop: { width: 1280, height: 800, label: '笔记本 1280×800' },
  tablet: { width: 768, height: 1024, label: '平板 768×1024' },
  mobile: { width: 390, height: 844, label: '手机 390×844' },
});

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

async function clickPointerTarget(contents, selectorExpr, { tabId = '', buttonName = 'left', doubleClick = false, useDomEvents = false, onInput } = {}) {
  // Default AI pointer input uses CDP Input.dispatchMouseEvent so clicks work
  // without OS cursor movement, window focus, or frontmost activation.
  const useCdp = !useDomEvents && canUseCdpInput(contents);
  const buttonIndex = buttonName === 'right' ? 2 : buttonName === 'middle' ? 1 : 0;
  return withAgentInputFlag(contents, async () => {
    if (!useCdp) onInput?.('unknown');
    const result = await executeActionScript(contents, `(() => {
      ${FIND_REF_HELPER}
      ${COMPUTE_TOP_POINT_HELPER}
      ${useCdp ? '' : DISPATCH_SPEC_CLICK_HELPER}
      let el = ${selectorExpr};
      if (!el) return { code: 'browser_ref_stale', error: '元素引用已失效，请重新 browser_snapshot' };
      if (el.tagName === 'IFRAME') return { error: '请使用原生无障碍快照中的框内控件编号点击' };
      if (el.tagName === 'LABEL' && el.control) el = el.control;
      if (el.closest('[inert]')) return { error: '目标处于不可交互区域（inert）' };
      if (el.matches(':disabled') || el.closest('[aria-disabled="true"]')) return { error: '目标处于禁用状态' };
      const point = computeTopViewportPoint(el);
      ${useCdp ? '' : `if (point?.hittable) dispatchSpecClick(el, point.cx, point.cy, ${buttonIndex}, ${doubleClick});`}
      return { point };
    })()`);
    if (!useCdp && result) onInput?.(!result.error && result.point?.hittable ? 'dispatched' : 'not_dispatched');
    if (result?.error) throw browserActionError(result.code, result.error);
    assertPointerTarget(result?.point);
    if (useCdp) {
      await dispatchCdpMouseClick(contents, tabId || contents.id, result.point.topX, result.point.topY, {
        button: buttonName,
        doubleClick,
        onInput,
      });
      await sleep(50);
    }
    return result.point;
  });
}

function highlightScript(ref, label, clearOthers) {
  return `(() => {
    if (!window.__piHighlightReady) {
      const style = document.createElement('style');
      style.id = 'pi-browser-highlight-style';
      style.textContent = ${JSON.stringify(`
    ${scopedTypography('#pi-browser-highlight-label')}
    [data-pi-highlight="1"] {
      outline: 2px solid #3b82f6 !important;
      outline-offset: 2px !important;
      box-shadow: 0 0 0 4px rgba(59, 130, 246, 0.24) !important;
      border-radius: 3px;
    }
    #pi-browser-highlight-label {
      position: fixed;
      z-index: 2147483646;
      pointer-events: none;
      background: #1d4ed8;
      color: #fff;
      font: var(--font-description);
      padding: 4px 8px;
      border-radius: 6px;
      box-shadow: 0 4px 14px rgba(15, 23, 42, 0.28);
      max-width: min(280px, 70vw);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
  `)};
      (document.head || document.documentElement).appendChild(style);
      window.__piHighlightReady = true;
    }
    const clearOthers = ${clearOthers ? 'true' : 'false'};
    const target = ${JSON.stringify(String(ref || ''))};
    const labelText = ${JSON.stringify(String(label || ''))};
    if (clearOthers) {
      document.querySelectorAll('[data-pi-highlight="1"]').forEach((el) => el.removeAttribute('data-pi-highlight'));
      const old = document.getElementById('pi-browser-highlight-label');
      if (old) old.remove();
    }
    if (!target) return { ok: true, cleared: true };
    ${FIND_REF_HELPER}
    const el = findPiRef(target);
    if (!el) return { ok: false, error: '找不到元素，请重新 snapshot' };
    el.setAttribute('data-pi-highlight', '1');
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
    const rect = el.getBoundingClientRect();
    if (labelText) {
      let badge = document.getElementById('pi-browser-highlight-label');
      if (!badge) {
        badge = document.createElement('div');
        badge.id = 'pi-browser-highlight-label';
      badge.setAttribute('aria-hidden', 'true');
        badge.dataset.platform = ${JSON.stringify(process.platform)};
        document.documentElement.appendChild(badge);
      }
      badge.textContent = labelText;
      const top = Math.max(8, Math.min(window.innerHeight - 28, rect.top - 28));
      const left = Math.max(8, Math.min(window.innerWidth - 120, rect.left));
      badge.style.top = top + 'px';
      badge.style.left = left + 'px';
    }
    return {
      ok: true,
      ref: target,
      tag: el.tagName.toLowerCase(),
      name: String(el.getAttribute('aria-label') || el.innerText || el.value || '').trim().slice(0, 80),
      rect: { x: Math.round(rect.left), y: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) },
    };
  })()`;
}

async function clearBrowserHighlights(tabId) {
  return withTabAction(tabId, 'read', async (id) => {
    const { entry, result } = await runInTab(id, highlightScript('', '', true));
    try { await runInTab(id, buildClearOverlayScript()); } catch { /* ignore */ }
    return { ok: true, tabId: entry.id, url: entry.url, cleared: true, ...result };
  }, { trackActivity: false });
}

async function highlightBrowserRef(tabId, ref, options = {}) {
  const target = String(ref || '').trim();
  if (!target && options.clear !== true) throw new Error('需要 ref（先 browser_snapshot），或 clear: true');
  return withTabAction(tabId, 'read', async (id) => {
    if (!target || options.clear === true) {
      const { entry } = await runInTab(id, highlightScript('', '', true));
      try { await runInTab(id, buildClearOverlayScript()); } catch { /* ignore */ }
      return { ok: true, tabId: entry.id, url: entry.url, cleared: true };
    }
    const label = options.label || target;
    const { entry, result } = await runInTab(id, highlightScript(target, label, options.clearOthers !== false));
    if (!result?.ok) throw new Error(result?.error || '高亮失败');
    await showBrowserCursorAction(id, { ref: target, label: options.label || `标注 ${result.name || target}`, kind: 'move' });
    return {
      ok: true,
      tabId: entry.id,
      url: entry.url,
      ref: target,
      element: result,
    };
  }, { action: 'highlight', label: options.label || `标注 ${target}` });
}

async function showBrowserCursorAction(tabId, options = {}) {
  if (!shouldAnimateOverlay()) return null;
  try {
    const persistent = options.persistent !== undefined ? options.persistent : hasActiveBrowserSession();
    const { result } = await runInTab(tabId, buildAgentCursorScript({ ...options, persistent }));
    return result;
  } catch {
    return null;
  }
}

const { withTimeout } = require('../../../core/abortable.cjs');

async function setBrowserOverlayVisible(tabId, visible, options = {}) {
  try {
    await withTimeout(
      runInTab(tabId, buildOverlayVisibilityScript(visible)),
      2_500,
      '切换浏览器浮层超时',
      options.signal,
    );
  } catch {
    // Best-effort for clean screenshots; must never hang capture or cleanup.
  }
}

async function flashHighlight(id, ref, label, kind = 'move') {
  if (!shouldAnimateOverlay()) return null;
  try {
    // Outline the element (without duplicating the old blue badge when our live pill is active).
    const { result } = await runInTab(id, highlightScript(ref, '', true));
    const readable = result?.name ? `${label}「${result.name.slice(0, 24)}」` : `${label} ${ref}`;
    const cursor = await showBrowserCursorAction(id, { ref, label: readable, kind });
    await sleep(VISUAL_GLIDE_MS);
    return { element: result, cursor };
  } catch {
    return null;
  }
}

async function getElementRect(tabId, ref) {
  const target = String(ref || '').trim();
  if (!target) return null;
  const { result } = await runInTab(tabId, `(() => {
    ${FIND_REF_HELPER}
    const el = findPiRef(${JSON.stringify(target)});
    if (!el) return null;
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    return {
      x: Math.max(0, Math.round(r.left)),
      y: Math.max(0, Math.round(r.top)),
      width: Math.max(1, Math.round(r.width)),
      height: Math.max(1, Math.round(r.height)),
    };
  })()`);
  return result || null;
}

async function clickBrowserRef(tabId, ref, options = {}) {
  const target = String(ref || '').trim();
  if (!target) throw browserActionError('browser_ref_required', '需要 ref（先 browser_snapshot）');
  const trace = options.trace;
  const doubleClick = options.doubleClick === true;
  const buttonName = ['left', 'right', 'middle'].includes(String(options.button || '').toLowerCase())
    ? String(options.button).toLowerCase()
    : 'left';
  const actionLabel = doubleClick ? '双击' : buttonName === 'right' ? '右键点击' : '点击';
  return withTabAction(tabId, 'act', async (id) => {
    const entry = resolveBrowserTab(id);
    const contents = getTabWebContents(entry);
    const native = readNativeRef(contents, target);
    if (native) {
      const element = await withAgentInputFlag(contents, () => clickNativeReference(contents, id, native, {
        button: buttonName, doubleClick, beforeInput: () => assertNotPaused(id), onInput: trace?.setInput,
      }));
      const alive = !contents.isDestroyed();
      if (alive && !contents.isLoadingMainFrame()) {
        void showBrowserCursorAction(id, { label: actionLabel, kind: 'click', x: element.x, y: element.y }).catch(() => {});
      }
      return {
        ok: true, tabId: id, url: alive ? contents.getURL() : entry.url, ref: target, button: buttonName, doubleClick, element,
        snapshot: alive ? await maybeSnapshot(entry, options.snapshot, { ...ACTION_SNAPSHOT_OPTIONS, mode: 'ax', tabId: id }) : null,
      };
    }
    await flashHighlight(id, target, options.label || actionLabel, 'click');
    const probe = await traceBatchPhase(trace, 'probe', async () => {
      // The guest can commit a native option while probing. Until it replies,
      // a transport failure leaves the input state unknown.
      trace?.setInput('unknown');
      const { result } = await runInTab(id, `(async () => {
      ${FIND_REF_HELPER}
      ${COMMIT_NATIVE_SELECT_HELPER}
      ${COMPUTE_TOP_POINT_HELPER}
      let el = findPiRef(${JSON.stringify(target)});
      if (!el) return { ok: false, code: 'browser_ref_stale', error: '元素引用已失效，请重新 browser_snapshot' };
      if (el.tagName === 'IFRAME') return { ok: false, error: '请使用原生无障碍快照中的框内控件编号点击' };
      if (el.tagName === 'LABEL' && el.control) el = el.control;
      const selectEl = el.tagName === 'OPTION' ? el.closest('select') : null;
      const pointerTarget = selectEl || el;
      if (el.closest('[inert]')) return { ok: false, error: '目标处于不可交互区域（inert）' };
      if (el.matches(':disabled') || pointerTarget.closest('[aria-disabled="true"]')) {
        return { ok: false, error: '目标处于禁用状态' };
      }
      pointerTarget.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      // Actionability stability check (inspired by playwright-mcp): wait up to ~100ms
      // if an animated drawer/button is still moving before measuring click coordinates.
      let prev = pointerTarget.getBoundingClientRect();
      const settleEnd = performance.now() + 100;
      while (performance.now() < settleEnd) {
        await new Promise((r) => requestAnimationFrame(r));
        const cur = pointerTarget.getBoundingClientRect();
        if (['left', 'top', 'width', 'height'].every(key => Math.abs(cur[key] - prev[key]) <= 1)) break;
        prev = cur;
      }
      if (!el.isConnected) return { ok: false, code: 'browser_ref_stale', error: '元素引用已失效，请重新 browser_snapshot' };
      const point = computeTopViewportPoint(pointerTarget);
      if (point?.hittable && selectEl) {
        const committed = commitNativeSelect(selectEl, [], el);
        if (!committed.ok) return committed;
        return { ok: true, handled: true, tag: 'option', name: el.label, point, value: committed.value, selected: committed.selected };
      }
      return {
        ok: true,
        handled: false,
        tag: el.tagName.toLowerCase(),
        name: String(el.getAttribute('aria-label') || el.innerText || el.value || '').replace(/\\s+/g, ' ').trim().slice(0, 80),
        point,
      };
    })()`);
      if (result) trace?.setInput(result.handled ? 'dispatched' : 'not_dispatched');
      if (!result?.ok) throw browserActionError(result?.code, result?.error || '点击失败');
      assertPointerTarget(result.point);
      return result;
    });

    const point = probe.handled ? probe.point : await clickPointerTarget(
      contents, `findPiRef(${JSON.stringify(target)})`, {
        buttonName,
        doubleClick,
        // Native <select> opens a blocking NSMenu when clicked via sendInputEvent on macOS.
        useDomEvents: probe.tag === 'select',
        onInput: trace?.setInput,
      },
    );

    return {
      ok: true,
      tabId: entry.id,
      url: entry.url,
      ref: target,
      button: buttonName,
      doubleClick,
      element: {
        ok: true,
        tag: probe.tag,
        name: probe.name,
        x: point.topX,
        y: point.topY,
        ...(probe.value !== undefined ? { value: probe.value } : {}),
        ...(probe.selected ? { selected: probe.selected } : {}),
      },
      snapshot: await maybeSnapshot(entry, options.snapshot),
    };
  }, { action: 'click', label: `${actionLabel} ${target}` });
}

async function hoverBrowserRef(tabId, ref, options = {}) {
  const target = String(ref || '').trim();
  if (!target) throw new Error('需要 ref（先 browser_snapshot）');
  return withTabAction(tabId, 'act', async (id) => {
    await flashHighlight(id, target, options.label || '悬停', 'move');
    const { entry, contents, result } = await runInTab(id, `(() => {
      ${FIND_REF_HELPER}
      let el = findPiRef(${JSON.stringify(target)});
      if (!el) return { ok: false, error: '找不到元素，请重新 snapshot' };
      if (el.tagName === 'LABEL' && el.control) el = el.control;
      el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      const rect = el.getBoundingClientRect();
      const cx = rect.left + Math.min(rect.width / 2, Math.max(4, rect.width - 4));
      const cy = rect.top + Math.min(rect.height / 2, Math.max(4, rect.height - 4));
      const opts = { bubbles: true, cancelable: true, view: window, clientX: cx, clientY: cy };
      el.dispatchEvent(new PointerEvent('pointerover', opts));
      el.dispatchEvent(new PointerEvent('pointerenter', { ...opts, bubbles: false }));
      el.dispatchEvent(new MouseEvent('mouseover', opts));
      el.dispatchEvent(new MouseEvent('mouseenter', { ...opts, bubbles: false }));
      el.dispatchEvent(new PointerEvent('pointermove', opts));
      el.dispatchEvent(new MouseEvent('mousemove', opts));
      return {
        ok: true,
        tag: el.tagName.toLowerCase(),
        name: String(el.getAttribute('aria-label') || el.innerText || el.value || '').trim().slice(0, 80),
        x: Math.round(cx),
        y: Math.round(cy),
      };
    })()`);
    if (!result?.ok) throw new Error(result?.error || '悬停失败');
    // Also send a CDP mouseMoved so CSS :hover selectors genuinely activate even while unfocused/parked.
    try {
      if (canUseCdpInput(contents)) {
        await withAgentInputFlag(contents, () => dispatchCdpMouseMove(contents, id, result.x, result.y));
      }
    } catch {
      // Fallback JS events already fired.
    }
    return {
      ok: true,
      tabId: entry.id,
      url: entry.url,
      ref: target,
      element: result,
      snapshot: await maybeSnapshot(entry, options.snapshot),
    };
  }, { action: 'hover', label: `悬停 ${target}` });
}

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

async function dragBrowserRefs(tabId, sourceRef, targetRef, options = {}) {
  const fromRef = String(sourceRef || '').trim();
  const toRef = String(targetRef || '').trim();
  if (!fromRef || !toRef) throw new Error('拖拽需要提供 sourceRef 和 targetRef');
  return withTabAction(tabId, 'act', async (id) => {
    await flashHighlight(id, fromRef, '开始拖拽', 'drag');
    const { entry, contents, result } = await runInTab(id, `(() => {
      ${FIND_REF_HELPER}
      const src = findPiRef(${JSON.stringify(fromRef)});
      const dst = findPiRef(${JSON.stringify(toRef)});
      if (!src) return { ok: false, error: '找不到拖拽起点元素，请重新 snapshot' };
      if (!dst) return { ok: false, error: '找不到拖拽目标元素，请重新 snapshot' };
      src.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      const sr = src.getBoundingClientRect();
      const dr = dst.getBoundingClientRect();
      const sx = Math.round(sr.left + sr.width / 2);
      const sy = Math.round(sr.top + sr.height / 2);
      const dx = Math.round(dr.left + dr.width / 2);
      const dy = Math.round(dr.top + dr.height / 2);
      const dt = typeof DataTransfer !== 'undefined' ? new DataTransfer() : undefined;
      src.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: sx, clientY: sy, buttons: 1 }));
      src.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: sx, clientY: sy, buttons: 1 }));
      if (dt) src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, clientX: sx, clientY: sy, dataTransfer: dt }));
      return {
        ok: true,
        sx, sy, dx, dy,
        sourceName: String(src.getAttribute('aria-label') || src.innerText || '').trim().slice(0, 40),
        targetName: String(dst.getAttribute('aria-label') || dst.innerText || '').trim().slice(0, 40),
      };
    })()`);
    if (!result?.ok) throw new Error(result?.error || '拖拽失败');
    await showBrowserCursorAction(id, {
      ref: toRef,
      label: `拖到「${result.targetName || toRef}」`,
      kind: 'drag',
    });
    if (shouldAnimateOverlay()) await sleep(VISUAL_GLIDE_MS);
    try {
      if (canUseCdpInput(contents)) {
        await withAgentInputFlag(contents, async () => {
          await dispatchCdpMouseDrag(contents, id, { sx: result.sx, sy: result.sy, dx: result.dx, dy: result.dy });
          await sleep(40);
        });
      }
    } catch {
      // Continue with DOM drop dispatch.
    }
    await runInTab(id, `(() => {
      ${FIND_REF_HELPER}
      const src = findPiRef(${JSON.stringify(fromRef)});
      const dst = findPiRef(${JSON.stringify(toRef)});
      if (!dst) return;
      const dx = ${result.dx};
      const dy = ${result.dy};
      const dt = typeof DataTransfer !== 'undefined' ? new DataTransfer() : undefined;
      dst.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, clientX: dx, clientY: dy, buttons: 1 }));
      dst.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, clientX: dx, clientY: dy, buttons: 1 }));
      if (dt) {
        dst.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, clientX: dx, clientY: dy, dataTransfer: dt }));
        dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, clientX: dx, clientY: dy, dataTransfer: dt }));
        dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: dx, clientY: dy, dataTransfer: dt }));
      }
      dst.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, clientX: dx, clientY: dy }));
      dst.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: dx, clientY: dy }));
      if (src && dt) src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, clientX: dx, clientY: dy, dataTransfer: dt }));
    })()`);
    return {
      ok: true,
      tabId: entry.id,
      url: entry.url,
      sourceRef: fromRef,
      targetRef: toRef,
      snapshot: await maybeSnapshot(entry, options.snapshot),
    };
  }, { action: 'drag', label: `拖拽 ${fromRef} → ${toRef}` });
}

function resolveViewportSpec(options = {}) {
  if (options.reset === true || String(options.preset || '').toLowerCase() === 'reset') {
    return null;
  }
  const presetKey = String(options.preset || '').trim().toLowerCase();
  if (presetKey && Object.hasOwn(VIEWPORT_PRESETS, presetKey)) {
    return { ...VIEWPORT_PRESETS[presetKey] };
  }
  const width = Number(options.width);
  const height = Number(options.height);
  if (!Number.isFinite(width) || !Number.isFinite(height)) {
    throw new Error('请提供 width 和 height（像素），或 preset（desktop/laptop/tablet/mobile/reset）');
  }
  const clampedW = Math.min(2560, Math.max(320, Math.round(width)));
  const clampedH = Math.min(1800, Math.max(320, Math.round(height)));
  return { width: clampedW, height: clampedH, label: `${clampedW}×${clampedH}` };
}

function resolveMediaSpec(options = {}) {
  const media = {};
  let hasMedia = false;
  if (options.colorScheme !== undefined && options.colorScheme !== null) {
    const raw = String(options.colorScheme).trim().toLowerCase();
    if (raw === 'reset' || raw === '' || raw === 'system' || raw === 'auto') {
      media.colorScheme = '';
      hasMedia = true;
    } else if (raw === 'light' || raw === 'dark' || raw === 'no-preference') {
      media.colorScheme = raw;
      hasMedia = true;
    } else {
      throw new Error(`不支持的 colorScheme：${options.colorScheme}（支持 light / dark / no-preference / reset）`);
    }
  }
  if (options.reducedMotion !== undefined && options.reducedMotion !== null) {
    const raw = String(options.reducedMotion).trim().toLowerCase();
    if (raw === 'reset' || raw === '' || raw === 'auto') {
      media.reducedMotion = '';
      hasMedia = true;
    } else if (raw === 'reduce' || raw === 'no-preference') {
      media.reducedMotion = raw;
      hasMedia = true;
    } else {
      throw new Error(`不支持的 reducedMotion：${options.reducedMotion}（支持 reduce / no-preference / reset）`);
    }
  }
  return hasMedia ? media : null;
}

async function setBrowserViewport(tabId, options = {}) {
  const hasViewportInput = options.reset === true
    || options.preset !== undefined
    || options.width !== undefined
    || options.height !== undefined;
  const mediaInput = resolveMediaSpec(options);
  const fullReset = options.reset === true || String(options.preset || '').trim().toLowerCase() === 'reset';
  if (!hasViewportInput && !mediaInput) {
    throw new Error('请提供 width 和 height、preset（desktop/laptop/tablet/mobile/reset），或 colorScheme（light/dark/no-preference/reset）');
  }
  const spec = hasViewportInput ? resolveViewportSpec(options) : undefined;
  const mediaToApply = mediaInput || (fullReset ? { colorScheme: '', reducedMotion: '' } : null);
  const labelParts = [];
  if (hasViewportInput) labelParts.push(spec ? `视口 ${spec.label}` : '恢复自适应视口');
  if (mediaInput?.colorScheme !== undefined) {
    labelParts.push(mediaInput.colorScheme ? `配色 ${mediaInput.colorScheme}` : '恢复默认配色');
  }
  if (mediaInput?.reducedMotion !== undefined) {
    labelParts.push(mediaInput.reducedMotion ? `动态偏好 ${mediaInput.reducedMotion}` : '恢复动态偏好');
  }
  const label = labelParts.join(' · ') || '设置视口与媒体模拟';

  return withTabAction(tabId, 'act', async (id) => {
    if (hasViewportInput) {
      requestSetBrowserViewport(id, spec);
    }
    let mediaState;
    if (mediaToApply) {
      const live = resolveBrowserTab(id);
      const contents = getTabWebContents(live);
      if (!contents) throw new Error('浏览器标签尚未就绪');
      mediaState = await setTabMediaEmulation(contents, live.id, mediaToApply);
    }
    await showBrowserCursorAction(id, { label, kind: 'move' });
    await sleep(hasViewportInput ? 120 : 30);
    const { entry, result } = await runInTab(id, `(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const prefersDark = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches;
      const prefersLight = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: light)').matches;
      const prefersReducedMotion = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      return {
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        devicePixelRatio: window.devicePixelRatio || 1,
        prefersColorScheme: prefersDark ? 'dark' : prefersLight ? 'light' : 'no-preference',
        prefersReducedMotion,
      };
    })()`);
    return {
      ok: true,
      tabId: entry.id,
      url: entry.url,
      ...(hasViewportInput ? { viewport: spec } : {}),
      ...(mediaState ? { media: mediaState } : {}),
      actual: result,
    };
  }, { action: 'viewport', label });
}

function buildFindCustomOptionScript(wantedList, triggerSelector) {
  return `(() => {
    ${FIND_REF_HELPER}
    const wanted = ${JSON.stringify(wantedList)}.map((v) => String(v ?? ''));
    const norm = (raw) => String(raw ?? '')
      .replace(/[\\u200B\\u200C\\u200D\\u2060\\uFEFF]/g, '')
      .replace(/\\s+/g, ' ')
      .trim();
    const wantedNorm = wanted.map(norm);
    const wantedLower = wantedNorm.map((v) => v.toLowerCase());
    const trigger = ${triggerSelector};
    const optionNameOf = (node) => {
      const labelledBy = String(node.getAttribute('aria-labelledby') || '').trim();
      if (labelledBy) {
        const root = node.getRootNode?.() || document;
        const parts = labelledBy.split(/\\s+/).map((id) => {
          const el = root.getElementById?.(id) || document.getElementById(id);
          return el ? norm(el.textContent) : '';
        }).filter(Boolean);
        if (parts.length) return norm(parts.join(' '));
      }
      return norm(node.getAttribute('aria-label')) || norm(node.innerText || node.textContent);
    };
    const isVisible = (node) => {
      if (!node || node.nodeType !== 1) return false;
      try {
        const win = node.ownerDocument?.defaultView || window;
        const style = win.getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
        const rect = node.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      } catch {
        return false;
      }
    };
    const optionSelector = '[role="option"], [role="menuitemradio"], [role="menuitem"], [data-radix-collection-item]';
    const seen = new Set();
    const candidates = [];
    const addCandidate = (node) => {
      if (!node || node.nodeType !== 1 || seen.has(node)) return;
      if (node.getAttribute('aria-disabled') === 'true' || node.disabled) return;
      if (!isVisible(node)) return;
      seen.add(node);
      candidates.push(node);
    };
    const collectUnder = (root) => {
      if (!root || typeof root.querySelectorAll !== 'function') return;
      try {
        root.querySelectorAll(optionSelector).forEach(addCandidate);
      } catch {}
    };
    let explicitControlPending = false;
    if (trigger) {
      const rootNode = trigger.getRootNode?.() || document;
      const ctrlIds = String(trigger.getAttribute('aria-controls') || trigger.getAttribute('aria-owns') || '')
        .split(/\\s+/)
        .map((id) => id.trim())
        .filter(Boolean);
      if (ctrlIds.length > 0) {
        let foundControlled = false;
        for (const cid of ctrlIds) {
          try {
            const controlled = rootNode.getElementById?.(cid) || document.getElementById(cid);
            if (controlled) {
              foundControlled = true;
              collectUnder(controlled);
            }
          } catch {}
        }
        // Radix sets aria-controls before the portal popup mounts: wait for that target
        // rather than accidentally grabbing options from another listbox on the page.
        if (!foundControlled) explicitControlPending = true;
      }
      if (['listbox', 'menu'].includes(String(trigger.getAttribute('role') || '').toLowerCase())) {
        collectUnder(trigger);
      }
    }
    if (explicitControlPending) return { ok: false, pending: true, count: 0 };
    const scanDeep = (root) => {
      if (!root || typeof root.querySelectorAll !== 'function') return;
      collectUnder(root);
      try {
        for (const node of root.querySelectorAll('*')) {
          if (node.shadowRoot) scanDeep(node.shadowRoot);
          if (node.tagName === 'IFRAME') {
            try { if (node.contentDocument) scanDeep(node.contentDocument); } catch {}
          }
        }
      } catch {}
    };
    if (!candidates.length) scanDeep(document);
    if (!candidates.length) return { ok: false, pending: true, count: 0 };

    const matchCandidates = (caseInsensitive) => {
      for (const node of candidates) {
        const dataVal = norm(node.getAttribute('data-value'));
        const attrVal = norm(node.getAttribute('value'));
        const ariaLabel = norm(node.getAttribute('aria-label'));
        const accName = optionNameOf(node);
        const text = norm(node.innerText || node.textContent);
        const vals = [dataVal, attrVal].filter((v, idx, arr) => v && arr.indexOf(v) === idx);
        const labels = [accName, text, ariaLabel].filter((v, idx, arr) => v && arr.indexOf(v) === idx);
        const hit = caseInsensitive
          ? (
            vals.some((v) => wantedLower.includes(v.toLowerCase()))
            || labels.some((l) => wantedLower.includes(l.toLowerCase()))
          )
          : (
            vals.some((v) => wanted.includes(v) || wantedNorm.includes(v))
            || labels.some((l) => wantedNorm.includes(l))
          );
        if (hit) {
          const alreadySelected = Boolean(
            trigger
            && trigger.getAttribute('aria-multiselectable') === 'true'
            && node.getAttribute('aria-selected') === 'true'
          );
          return {
            node,
            alreadySelected,
            value: dataVal || attrVal || accName || text,
            text: accName || text || dataVal,
          };
        }
      }
      return null;
    };
    const matched = matchCandidates(false) || matchCandidates(true);
    if (!matched) {
      const available = candidates
        .slice(0, 12)
        .map((node) => optionNameOf(node) || norm(node.getAttribute('data-value')))
        .filter(Boolean);
      return { ok: false, pending: false, count: candidates.length, available };
    }
    clearAttrDeep('data-pi-select-opt');
    matched.node.setAttribute('data-pi-select-opt', '1');
    matched.node.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    return {
      ok: true,
      alreadySelected: matched.alreadySelected,
      value: matched.value,
      text: matched.text,
    };
  })()`;
}

async function selectNativeReference(contents, tabId, record, values, trace) {
  return withNativeFrame(contents, tabId, record, 'act', async frame => {
    const node = await frame.resolve(record);
    assertNotPaused(tabId);
    const committed = assertNativeActionResult(await frame.call(node, `function (values) {
      ${NATIVE_TARGET_HELPER}
      ${COMMIT_NATIVE_SELECT_HELPER}
      let el = this.control || this;
      if (el.localName === 'option') el = el.closest('select');
      const check = checkTarget(el);
      if (check.stale || check.error) return { ...check, input: 'not_dispatched' };
      if (el.localName !== 'select') return { error: '目标不是原生下拉框，请用 AX 选项编号点击自定义下拉选项', input: 'not_dispatched' };
      const result = commitNativeSelect(el, values);
      if (!result.ok) return { ...result, input: 'not_dispatched' };
      return { ...result, input: 'dispatched' };
    }`, [values], trace?.setInput));
    const current = await frame.call(node, `function () {
      let el = this.control || this;
      if (el.localName === 'option') el = el.closest('select');
      if (!el?.isConnected) return { stale: true };
      return { value: el.value, selected: Array.from(el.selectedOptions, option => option.value) };
    }`);
    if (JSON.stringify(current.selected.sort()) !== JSON.stringify(committed.expectedValues.sort())) {
      throw browserActionError('browser_selection_unconfirmed', 'iframe 下拉框未保留所选值');
    }
    return { kind: 'native-select', selected: committed.selected, selectedText: committed.selectedText, value: current.value };
  });
}

async function selectBrowserRef(tabId, ref, values, options = {}) {
  const target = String(ref || '').trim();
  if (!target) throw new Error('需要 ref（先 browser_snapshot）');
  const rawList = Array.isArray(values)
    ? values
    : (values === undefined || values === null ? [] : [values]);
  const list = rawList.filter((item) => item !== undefined && item !== null).map((item) => String(item));
  if (!list.length) throw new Error('需要 values');

  return withTabAction(tabId, 'act', async (id) => {
    const activeEntry = resolveBrowserTab(id);
    const activeContents = getTabWebContents(activeEntry);
    const native = readNativeRef(activeContents, target);
    if (native) {
      const selection = await selectNativeReference(activeContents, id, native, list, options.trace);
      const alive = !activeContents.isDestroyed();
      return {
        ok: true, tabId: id, url: alive ? activeContents.getURL() : activeEntry.url, ref: target, ...selection,
        snapshot: alive ? await maybeSnapshot(activeEntry, options.snapshot, { ...ACTION_SNAPSHOT_OPTIONS, mode: 'ax', tabId: id }) : null,
      };
    }
    await flashHighlight(id, target, options.label || `选择「${list[0]}」`, 'click');
    const { entry, contents, result: initial } = await runInTab(id, `(async () => {
      ${FIND_REF_HELPER}
      ${COMMIT_NATIVE_SELECT_HELPER}
      let el = findPiRef(${JSON.stringify(target)});
      if (!el) return { ok: false, code: 'browser_ref_stale', error: '元素引用已失效，请重新 browser_snapshot' };
      if (el.tagName === 'LABEL' && el.control) el = el.control;
      const wanted = ${JSON.stringify(list)};

      const findPairedCombobox = (selectNode) => {
        const scopes = [selectNode.parentElement, selectNode.parentElement?.parentElement].filter(Boolean);
        for (const scope of scopes) {
          const hit = scope.querySelector('[role="combobox"], [aria-haspopup="listbox"], [aria-haspopup="menu"]');
          if (!hit || hit === selectNode) continue;
          const rect = hit.getBoundingClientRect();
          if (rect.width > 2 && rect.height > 2) return hit;
        }
        return null;
      };

      const runNative = async (selectNode, explicitOpt = null) => {
        const committed = commitNativeSelect(selectNode, wanted, explicitOpt);
        if (!committed.ok) return committed;
        // Let controlled frameworks (React/Vue/Lit) flush onChange state updates and verify commit.
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        if (selectNode.isConnected && !committed.multiple && String(selectNode.value ?? '') !== committed.expectedValue) {
          const paired = findPairedCombobox(selectNode);
          if (paired) {
            clearAttrDeep('data-pi-select-tmp');
            paired.setAttribute('data-pi-select-tmp', '1');
            paired.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
            return {
              ok: false,
              mode: 'custom-trigger',
              useTmpTrigger: true,
              expanded: paired.getAttribute('aria-expanded') === 'true',
            };
          }
          return {
            ok: false,
            error: '下拉框未能提交所选值（当前值仍为 ' + JSON.stringify(String(selectNode.value ?? '')) + '）',
          };
        }
        return {
          ok: true,
          kind: 'native-select',
          selected: committed.selected,
          selectedText: committed.selectedText,
          value: selectNode.isConnected ? String(selectNode.value ?? '') : committed.value,
        };
      };

      if (el.tagName === 'SELECT') {
        return runNative(el);
      }
      if (el.tagName === 'OPTION') {
        const parentSelect = typeof el.closest === 'function' ? el.closest('select') : null;
        if (parentSelect) return runNative(parentSelect);
      }

      const role = String(el.getAttribute('role') || '').toLowerCase();
      const hasPopup = String(el.getAttribute('aria-haspopup') || '').toLowerCase();
      if (role === 'option' || role === 'menuitemradio' || role === 'menuitem') {
        el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
        return {
          ok: false,
          mode: 'direct-option',
          value: String(el.getAttribute('data-value') || el.getAttribute('value') || normSelectText(el.innerText || el.textContent)),
          text: normSelectText(el.innerText || el.textContent || el.getAttribute('aria-label')),
        };
      }
      if (role === 'listbox' || role === 'menu') {
        return { ok: false, mode: 'open-listbox', useTmpTrigger: false };
      }
      if (
        role === 'combobox'
        || hasPopup === 'listbox'
        || hasPopup === 'menu'
        || hasPopup === 'true'
        || el.hasAttribute('aria-expanded')
        || el.hasAttribute('aria-controls')
      ) {
        el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
        return {
          ok: false,
          mode: 'custom-trigger',
          useTmpTrigger: false,
          expanded: el.getAttribute('aria-expanded') === 'true',
        };
      }
      // Wrapper around a single visible native <select> or combobox.
      const nestedSelect = typeof el.querySelector === 'function' ? el.querySelector('select') : null;
      if (nestedSelect) return runNative(nestedSelect);
      const nestedCombo = typeof el.querySelector === 'function'
        ? el.querySelector('[role="combobox"], [aria-haspopup="listbox"]')
        : null;
      if (nestedCombo) {
        clearAttrDeep('data-pi-select-tmp');
        nestedCombo.setAttribute('data-pi-select-tmp', '1');
        nestedCombo.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
        return {
          ok: false,
          mode: 'custom-trigger',
          useTmpTrigger: true,
          expanded: nestedCombo.getAttribute('aria-expanded') === 'true',
        };
      }
      return { ok: false, error: '目标不是下拉框（tag=' + el.tagName.toLowerCase() + (role ? ', role=' + role : '') + '）' };
    })()`);

    if (initial?.ok) {
      return {
        ok: true,
        tabId: entry.id,
        url: entry.url,
        ref: target,
        kind: initial.kind,
        selected: initial.selected,
        selectedText: initial.selectedText,
        value: initial.value,
        snapshot: await maybeSnapshot(entry, options.snapshot),
      };
    }

    if (!initial?.mode) {
      if (initial?.code === 'browser_ref_stale') options.trace?.setInput('not_dispatched');
      throw browserActionError(initial?.code, initial?.error || '选择失败');
    }

    const triggerExpr = initial.useTmpTrigger
      ? "findAttrDeep('data-pi-select-tmp', '1')"
      : `findPiRef(${JSON.stringify(target)})`;

    try {
      if (initial.mode === 'direct-option') {
        await clickPointerTarget(contents, `findPiRef(${JSON.stringify(target)})`);
        await sleep(60);
        return {
          ok: true,
          tabId: entry.id,
          url: entry.url,
          ref: target,
          kind: 'combobox-option',
          selected: [initial.value || initial.text],
          selectedText: initial.text ? [initial.text] : [],
          value: initial.value,
          snapshot: await maybeSnapshot(entry, options.snapshot),
        };
      }

      if (initial.mode === 'custom-trigger' && !initial.expanded) {
        await clickPointerTarget(contents, triggerExpr);
      }

      const findScript = buildFindCustomOptionScript(list, triggerExpr);
      let optionHit = null;
      let lastAvailable = [];
      const deadline = Date.now() + 550;
      let triedKeyboardOpen = false;
      while (Date.now() < deadline) {
        const { result: found } = await runInTab(id, findScript);
        if (found?.ok) {
          optionHit = found;
          break;
        }
        if (Array.isArray(found?.available) && found.available.length) {
          lastAvailable = found.available;
          break;
        }
        if (!triedKeyboardOpen && initial.mode === 'custom-trigger' && Date.now() + 300 >= deadline) {
          triedKeyboardOpen = true;
          await runInTab(id, `(() => {
            ${FIND_REF_HELPER}
            const node = ${triggerExpr};
            if (node && typeof node.focus === 'function') node.focus();
            if (node) node.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', bubbles: true, cancelable: true }));
          })()`);
          if (canUseCdpInput(contents)) {
            await withAgentInputFlag(contents, async () => {
              await sendBrowserKeyEventsCdp(contents, id, parseKeyCombo('ArrowDown'));
            });
          }
        }
        await sleep(45);
      }

      if (!optionHit) {
        const hint = lastAvailable.length ? `（可选：${lastAvailable.join(' / ')}）` : '（未检测到展开的下拉选项）';
        throw new Error(`没有匹配的选项${hint}`);
      }

      if (!optionHit.alreadySelected) {
        await clickPointerTarget(contents, "findAttrDeep('data-pi-select-opt', '1')");
        await sleep(70);
      }
      const { result: after } = await runInTab(id, `(async () => {
        ${FIND_REF_HELPER}
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const node = ${triggerExpr};
        const norm = (raw) => String(raw ?? '').replace(/\\s+/g, ' ').trim();
        return {
          text: node ? norm(node.innerText || node.textContent || node.getAttribute('aria-label')) : '',
          value: node && 'value' in node ? String(node.value ?? '') : '',
        };
      })()`);

      return {
        ok: true,
        tabId: entry.id,
        url: entry.url,
        ref: target,
        kind: 'combobox',
        selected: [optionHit.value || optionHit.text],
        selectedText: optionHit.text ? [optionHit.text] : [],
        value: after?.value || optionHit.value || after?.text || optionHit.text,
        snapshot: await maybeSnapshot(entry, options.snapshot),
      };
    } finally {
      try {
        await runInTab(id, `(() => {
          ${FIND_REF_HELPER}
          clearAttrDeep('data-pi-select-tmp');
          clearAttrDeep('data-pi-select-opt');
        })()`);
      } catch {
        // Ignore navigation/destruction during cleanup.
      }
    }
  }, { action: 'select', label: `选择 ${list.join(', ')}` });
}

async function scrollBrowser(tabId, options = {}) {
  const ref = String(options.ref || '').trim();
  const selector = String(options.selector || '').trim().slice(0, 300);
  const position = ['top', 'bottom'].includes(String(options.position || '').toLowerCase())
    ? String(options.position).toLowerCase()
    : '';
  const hasExplicitDirection = options.direction !== undefined && String(options.direction || '').trim() !== '';
  const direction = String(options.direction || 'down').toLowerCase();
  const dirLabel = position === 'top'
    ? '滚回顶部'
    : position === 'bottom'
      ? '滚到底部'
      : selector
        ? `滚动到 ${selector.slice(0, 24)}`
        : ({ down: '向下滚动', up: '向上滚动', left: '向左滚动', right: '向右滚动' }[direction] || '滚动页面');
  return withTabAction(tabId, 'act', async (id) => {
    const amount = Math.min(4_000, Math.max(1, Number(options.amount) || 600));
    const delta = {
      down: [0, amount],
      up: [0, -amount],
      right: [amount, 0],
      left: [-amount, 0],
    }[direction] || [0, amount];
    if (ref) await flashHighlight(id, ref, hasExplicitDirection ? `容器内${dirLabel}` : '滚动到目标', 'move');
    else {
      const actionText = (position || selector) ? dirLabel : `${dirLabel} ${amount}px`;
      await showBrowserCursorAction(id, { label: actionText, kind: 'move' });
    }
    const { entry, result } = await runInTab(id, `(async () => {
      ${FIND_REF_HELPER}
      const ref = ${JSON.stringify(ref)};
      const selector = ${JSON.stringify(selector)};
      const position = ${JSON.stringify(position)};
      const scrollContainer = ${hasExplicitDirection ? 'true' : 'false'};
      let mode = 'window';
      let containerScroll = null;
      if (ref) {
        const el = findPiRef(ref);
        if (!el) return { ok: false, error: '找不到元素，请重新 snapshot' };
        if (scrollContainer && (el.scrollHeight > el.clientHeight + 2 || el.scrollWidth > el.clientWidth + 2)) {
          el.scrollBy({ left: ${delta[0]}, top: ${delta[1]}, behavior: 'instant' });
          mode = 'container';
          containerScroll = {
            x: Math.round(el.scrollLeft || 0),
            y: Math.round(el.scrollTop || 0),
            scrollHeight: Math.round(el.scrollHeight || 0),
            clientHeight: Math.round(el.clientHeight || 0),
          };
        } else {
          el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
          mode = 'ref';
        }
      } else if (selector) {
        let el = null;
        try { el = document.querySelector(selector); } catch { return { ok: false, error: '无效的 selector' }; }
        if (!el) return { ok: false, error: '找不到匹配元素：' + selector };
        el.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'instant' });
        mode = 'selector';
      } else if (position === 'top') {
        window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
        mode = 'top';
      } else if (position === 'bottom') {
        const maxH = Math.max(document.documentElement?.scrollHeight || 0, document.body?.scrollHeight || 0);
        window.scrollTo({ top: maxH, behavior: 'instant' });
        mode = 'bottom';
      } else {
        window.scrollBy({ left: ${delta[0]}, top: ${delta[1]}, behavior: 'instant' });
      }
      await new Promise((resolve) => requestAnimationFrame(() => resolve()));
      return {
        ok: true,
        mode,
        direction: ${JSON.stringify(direction)},
        x: Math.round(window.scrollX || 0),
        y: Math.round(window.scrollY || 0),
        scrollHeight: Math.round(document.documentElement?.scrollHeight || document.body?.scrollHeight || 0),
        viewportHeight: Math.round(window.innerHeight || 0),
        ...(containerScroll ? { containerScroll } : {}),
      };
    })()`);
    if (!result?.ok) throw new Error(result?.error || '滚动失败');
    return {
      ok: true,
      tabId: entry.id,
      url: entry.url,
      ...result,
      snapshot: await maybeSnapshot(entry, options.snapshot),
    };
  }, { action: 'scroll', label: ref ? `滚动到 ${ref}` : dirLabel });
}

function waitBrowserTimeout(timeoutMs) {
  return Math.min(60_000, Math.max(100, Number(timeoutMs) || 10_000));
}

async function waitBrowser(tabId, options = {}) {
  const timeoutMs = waitBrowserTimeout(options.timeoutMs);
  const ref = String(options.ref || '').trim();
  const selector = String(options.selector || '').trim().slice(0, 300);
  const urlIncludes = String(options.urlIncludes || '').trim();
  const textIncludes = String(options.textIncludes || '').trim();
  const textGone = String(options.textGone || '').trim();
  const networkIdle = options.networkIdle === true;
  const waitDesc = textIncludes
    ? `等待「${textIncludes.slice(0, 24)}」`
    : textGone
      ? `等待「${textGone.slice(0, 20)}」消失`
      : selector
        ? `等待 ${selector.slice(0, 24)}`
        : urlIncludes
          ? `等待跳转 ${urlIncludes.slice(0, 28)}`
          : networkIdle
            ? '等待网络空闲'
            : `等待元素 ${ref}`;
  return withTabAction(tabId, 'wait', async (id) => {
    await showBrowserCursorAction(id, { label: waitDesc, kind: 'move', idleMs: Math.min(timeoutMs + 1000, 12_000) });
    const started = Date.now();
    let idleSince = 0;
    let lastError = '等待超时';
    while (Date.now() - started < timeoutMs) {
      const live = resolveBrowserTab(id);
      if (networkIdle) {
        const inflight = getInflightRequestCount(live.webContentsId);
        if (inflight > 0 || live.loading) {
          idleSince = 0;
          lastError = `仍有 ${inflight} 个在途请求`;
          await sleep(80);
          continue;
        }
        if (!idleSince) idleSince = Date.now();
        if (Date.now() - idleSince < 280) {
          await sleep(80);
          continue;
        }
      }
      const { entry, result } = await runInTab(id, `(() => {
        ${FIND_REF_HELPER}
        const ref = ${JSON.stringify(ref)};
        const selector = ${JSON.stringify(selector)};
        const urlIncludes = ${JSON.stringify(urlIncludes)};
        const textIncludes = ${JSON.stringify(textIncludes)};
        const textGone = ${JSON.stringify(textGone)};
        if (ref) {
          const el = findPiRef(ref);
          if (!el) return { ok: false, error: 'ref 尚未出现' };
        }
        if (selector) {
          let hit = null;
          try { hit = document.querySelector(selector); } catch { return { ok: false, error: '无效的 selector' }; }
          if (!hit) return { ok: false, error: '元素尚未出现：' + selector };
        }
        if (urlIncludes && !String(location.href).includes(urlIncludes)) {
          return { ok: false, error: 'URL 尚未匹配' };
        }
        if (textIncludes || textGone) {
          const body = document.body ? (document.body.innerText || '') : '';
          if (textIncludes && !body.includes(textIncludes)) return { ok: false, error: '文本尚未出现' };
          if (textGone && body.includes(textGone)) return { ok: false, error: '文本尚未消失' };
        }
        return { ok: true, url: location.href, title: document.title || '' };
      })()`);
      if (result?.ok) {
        if (ref) await flashHighlight(id, ref, '已出现', 'move');
        return {
          ok: true,
          tabId: entry.id,
          url: result.url || entry.url,
          title: result.title || entry.title,
          waitedMs: Date.now() - started,
        };
      }
      lastError = result?.error || lastError;
      await sleep(80);
    }
    throw browserActionError('browser_wait_timeout', `${lastError}（${timeoutMs}ms）`);
  }, { action: 'wait', label: waitDesc });
}

const BATCH_ACTIONS = new Set(['click', 'hover', 'type', 'select', 'press', 'scroll', 'wait', 'viewport']);
const BATCH_REF_ACTIONS = new Set(['click', 'hover', 'type', 'select', 'press', 'scroll', 'wait']);
const ENABLED_TARGET_ACTIONS = new Set(['click', 'type', 'select', 'press']);
const OBSERVATION_FIELDS = ['selector', 'textIncludes', 'textGone', 'urlIncludes'];

function batchFailureCode(error) {
  const code = error?.code;
  return typeof code === 'string' && /^(?:browser_[a-z_]+|site_policy_(?:ask|deny)|paused_by_user)$/.test(code)
    ? code
    : 'browser_action_failed';
}

function createBatchTrace(step, publish) {
  const started = performance.now();
  let kind = step.action === 'press' ? 'focused' : 'page';
  if (step.target) kind = 'semantic';
  else if (step.ref) kind = 'ref';
  else if (step.fields?.length) kind = 'fields';
  else if (step.selector) kind = 'selector';
  const diagnostic = {
    target: { kind },
    input: step.action === 'wait' || step.action === 'viewport' ? 'not_applicable' : 'not_dispatched',
    phases: [],
  };
  const describeCondition = condition => condition && {
    timeoutMs: condition.timeoutMs,
    checks: OBSERVATION_FIELDS.filter(field => Object.hasOwn(condition.checks, field)),
  };
  let wait = describeCondition(step.waitFor);
  if (!wait && step.action === 'wait') {
    wait = {
      timeoutMs: waitBrowserTimeout(step.timeoutMs),
      checks: [...OBSERVATION_FIELDS, 'ref', 'networkIdle'].filter(field => Boolean(step[field])),
    };
  } else if (!wait && step.target) {
    wait = { timeoutMs: 3_000, checks: [] };
  }
  const expect = describeCondition(step.expect);
  const finish = () => ({ ...diagnostic, durationMs: Math.round(performance.now() - started) });
  let scope = 'page';
  const notify = (status = 'running', code) => publish?.({ status, code, diagnostic: finish(), wait, expect, scope });
  return {
    diagnostic,
    notify,
    setInput(state) {
      diagnostic.input = state;
      notify();
    },
    setRef(ref) {
      if (typeof ref === 'string' && /^e\d{1,20}$/.test(ref)) diagnostic.target.ref = ref;
    },
    setScope(native) { scope = native?.isChild ? 'frame' : 'page'; },
    finish,
  };
}

async function traceBatchPhase(trace, phase, work) {
  if (!trace) return work();
  const started = performance.now();
  const record = { phase, status: 'running' };
  trace.diagnostic.phases.push(record);
  trace.notify();
  try {
    const result = await work();
    record.status = 'ok';
    return result;
  } catch (error) {
    record.status = 'failed';
    record.code = batchFailureCode(error);
    if (error?.waitReason) record.reason = error.waitReason;
    throw error;
  } finally {
    record.durationMs = Math.round(performance.now() - started);
    trace.notify();
  }
}

function normalizeLocatorText(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

function normalizeBatchTarget(target) {
  const role = normalizeLocatorText(target?.role).toLowerCase();
  const name = normalizeLocatorText(target?.name);
  if (!role || !name) throw new Error('target 需要 role 和 name');
  if (target.within === undefined) return { role, name };
  const within = {
    role: normalizeLocatorText(target.within?.role).toLowerCase(),
    name: normalizeLocatorText(target.within?.name),
    textIncludes: normalizeLocatorText(target.within?.textIncludes),
    selector: typeof target.within?.selector === 'string' ? target.within.selector.trim() : '',
  };
  if (!Object.values(within).some(Boolean)) throw new Error('target.within 至少需要一个范围条件');
  return { role, name, within };
}

function normalizeBatchCondition(condition, label, { requiresCondition, defaultTimeoutMs }) {
  if (!condition || typeof condition !== 'object' || Array.isArray(condition)) throw new Error(`${label} 需要条件对象`);
  const checks = Object.fromEntries(OBSERVATION_FIELDS.map(field => [
    field, typeof condition[field] === 'string' ? condition[field].trim() : '',
  ]).filter(([, value]) => value));
  if (requiresCondition && Object.keys(checks).length === 0) {
    throw new Error(`${label} 至少需要 selector、textIncludes、textGone 或 urlIncludes 之一`);
  }
  const timeoutMs = condition.timeoutMs ?? defaultTimeoutMs;
  if (!Number.isFinite(timeoutMs) || timeoutMs < 100 || timeoutMs > 60_000) {
    throw new Error(`${label}.timeoutMs 必须在 100 到 60000 毫秒之间`);
  }
  return { checks, timeoutMs };
}

function validateBatchSteps(steps) {
  if (!Array.isArray(steps) || steps.length === 0) {
    throw new Error('browser_batch 需要非空的 steps 数组');
  }
  if (steps.length > 15) {
    throw new Error('browser_batch 单次最多执行 15 步');
  }
  return steps.map((step, index) => {
    if (!step || typeof step !== 'object') {
      throw new Error(`第 ${index + 1} 步参数无效`);
    }
    const action = String(step.action || '').trim().toLowerCase();
    if (!BATCH_ACTIONS.has(action)) {
      throw new Error(`第 ${index + 1} 步不支持的 action：${step.action}（支持 ${[...BATCH_ACTIONS].join('/')}）`);
    }
    const supported = { ...step, action };
    try {
      if (step.target !== undefined) {
        if (!BATCH_REF_ACTIONS.has(action) || step.ref || step.fields?.length || (action === 'scroll' && step.selector)) {
          throw new Error('target 只用于支持元素定位的步骤，且不能与其他定位参数一起使用');
        }
        supported.target = normalizeBatchTarget(step.target);
      }
      if (step.waitFor !== undefined) {
        supported.waitFor = normalizeBatchCondition(step.waitFor, 'waitFor', {
          requiresCondition: !supported.target && !step.ref, defaultTimeoutMs: 3_000,
        });
      }
      if (step.expect !== undefined) {
        supported.expect = normalizeBatchCondition(step.expect, 'expect', { requiresCondition: true, defaultTimeoutMs: 5_000 });
      }
    } catch (error) {
      throw new Error(`第 ${index + 1} 步参数无效：${error.message}`);
    }
    return supported;
  });
}

function batchPage(tabId, actionClass) {
  assertNotPaused(tabId);
  const entry = resolveBrowserTab(tabId);
  const contents = getTabWebContents(entry);
  if (!contents) throw new Error('浏览器标签尚未就绪');
  const url = contents.getURL() || entry.url;
  assertSiteActionAllowed(url, actionClass);
  return { contents, url, revision: documentRevision(contents) };
}

function sameBatchDocument(before, current) {
  return before.contents === current.contents && before.revision === current.revision && before.url === current.url;
}

async function observeBatchCondition(contents, checks, nativeFrame) {
  if (Object.keys(checks).length === 0) return {};
  const expression = `(() => {
    const checks = ${JSON.stringify(checks)};
    let scope = [document.body];
    if (checks.selector) {
      try {
        scope = Array.from(document.querySelectorAll(checks.selector))
          .filter(node => node.checkVisibility({ visibilityProperty: true, opacityProperty: true }));
      }
      catch { return { error: '无效的 selector' }; }
      if (!scope.length) return { pending: '匹配元素尚未出现', reason: 'selector_missing' };
    }
    if (checks.urlIncludes && !location.href.includes(checks.urlIncludes)) return { pending: 'URL 尚未匹配', reason: 'url_not_matched' };
    if (checks.textIncludes || checks.textGone) {
      const texts = scope.map(node => node?.innerText || '');
      if (checks.textIncludes && !texts.some(text => text.includes(checks.textIncludes))) return { pending: '文本尚未出现', reason: 'text_missing' };
      if (checks.textGone && texts.some(text => text.includes(checks.textGone))) return { pending: '文本尚未消失', reason: 'text_still_present' };
    }
    return {};
  })()`;
  const result = await (nativeFrame ? nativeFrame.evaluate(expression) : executeBrowserRefScript(contents, expression));
  if (result?.error) throw browserActionError('browser_condition_invalid', result.error);
  return result;
}

async function waitForBatchCheck(check, timeoutMs, timeoutCode) {
  const deadline = performance.now() + timeoutMs;
  let reason = '页面尚未就绪';
  let waitReason;
  while (performance.now() < deadline) {
    let timer;
    try {
      // A renderer already navigating may defer JS execution until after load.
      const outcome = await Promise.race([
        check(),
        new Promise(resolve => {
          timer = setTimeout(() => resolve({ pending: reason, reason: waitReason }), Math.max(0, Math.ceil(deadline - performance.now())));
        }),
      ]);
      if (!outcome.pending && performance.now() <= deadline) return outcome;
      reason = outcome.pending || reason;
      waitReason = outcome.reason;
    } finally {
      clearTimeout(timer);
    }
    const remaining = deadline - performance.now();
    if (remaining > 0) await sleep(Math.min(80, remaining));
  }
  const error = browserActionError(timeoutCode, `${reason}（${timeoutMs}ms）`);
  if (waitReason) error.waitReason = waitReason;
  throw error;
}

async function verifyBatchAction(tabId, expect, native) {
  await waitForBatchCheck(async () => {
    const before = batchPage(tabId, 'read');
    if (native?.isChild) {
      return withNativeFrame(before.contents, tabId, native, 'read',
        frame => observeBatchCondition(before.contents, expect.checks, frame));
    }
    if (before.contents.isLoadingMainFrame?.()) return { pending: '页面仍在加载', reason: 'page_loading' };
    let observation;
    try {
      observation = await observeBatchCondition(before.contents, expect.checks);
    } catch (error) {
      if (sameBatchDocument(before, batchPage(tabId, 'read')) && !before.contents.isLoadingMainFrame?.()) throw error;
      return { pending: '页面已导航，等待结果', reason: 'page_navigating' };
    }
    const after = batchPage(tabId, 'read');
    return sameBatchDocument(before, after) ? observation : { pending: '页面已导航，等待结果', reason: 'page_navigating' };
  }, expect.timeoutMs, 'browser_confirmation_timeout');
}

function batchNativeTarget(contents, step) {
  if (step.action === 'type' && Array.isArray(step.fields) && step.fields.length) {
    const records = step.fields.map(field => readNativeRef(contents, String(field?.ref || '').trim()));
    const native = records.find(Boolean);
    if (native && !records.every(record => sameNativeDocument(native, record))) {
      throw browserActionError('browser_frame_scope_mismatch', '批量填写的编号须来自同一 AX 文档，可在 browser_batch 中分步骤填写');
    }
    return native;
  }
  return readNativeRef(contents, String(step.ref || '').trim());
}

async function prepareBatchAction(tabId, step, trace) {
  const { target, ref, waitFor, expect } = step;
  if (!target && !waitFor && !expect) {
    const contents = getTabWebContents(resolveBrowserTab(tabId));
    const native = batchNativeTarget(contents, step);
    trace.setScope(native);
    return { ref, native };
  }
  const actionClass = step.action === 'wait' ? 'wait' : 'act';
  const before = await traceBatchPhase(trace, 'preflight', () => batchPage(tabId, actionClass));
  const native = batchNativeTarget(before.contents, step);
  trace.setScope(native);
  const assertSameDocument = () => {
    const current = batchPage(tabId, actionClass);
    if (!sameBatchDocument(before, current)) {
      throw browserActionError('browser_document_changed', '动作前页面已导航，请重新确认目标');
    }
    return current;
  };
  let resolved;
  if (target || waitFor) {
    resolved = await traceBatchPhase(trace, 'wait', () => waitForBatchCheck(async () => {
      const current = assertSameDocument();
      assertSiteActionAllowed(current.url, 'read');
      if (current.contents.isLoadingMainFrame?.()) return { pending: '页面仍在加载', reason: 'page_loading' };
      if (native) {
        return withNativeFrame(current.contents, tabId, native, 'read', async frame => {
          const condition = await observeBatchCondition(current.contents, waitFor?.checks || {}, native.isChild ? frame : undefined);
          if (condition.pending) return condition;
          const node = await frame.resolve(native);
          const state = await frame.call(node, `function () {
            ${NATIVE_TARGET_HELPER}
            const el = this.control || this;
            return checkTarget(el, false);
          }`);
          return state.error ? { pending: state.error, reason: state.reason } : { ref };
        });
      }
      const condition = await observeBatchCondition(current.contents, waitFor?.checks || {});
      if (condition.pending || (!target && !ref)) return condition;
      const locator = await resolveBrowserActionTarget(current.contents, { target, ref, requireEnabled: ENABLED_TARGET_ACTIONS.has(step.action) });
      if (locator.error) throw browserActionError(locator.code, locator.error);
      return locator;
    }, waitFor?.timeoutMs ?? 3_000, 'browser_precondition_timeout'));
    trace.setRef(resolved?.ref || ref);
  }
  if (expect) {
    await traceBatchPhase(trace, 'baseline', async () => {
      const { contents } = batchPage(tabId, 'read');
      const observation = await waitForBatchCheck(async () => ({
        observed: native?.isChild
          ? await withNativeFrame(contents, tabId, native, 'read', frame => observeBatchCondition(contents, expect.checks, frame))
          : await observeBatchCondition(contents, expect.checks),
      }), expect.timeoutMs, 'browser_baseline_timeout');
      if (!observation.observed.pending) {
        throw browserActionError('browser_condition_already_met', '结果条件在动作执行前已成立，请使用能确认本次结果的条件');
      }
    });
  }
  return traceBatchPhase(trace, 'recheck', () => {
    assertSameDocument();
    return { ref: resolved?.ref || ref, native };
  });
}

async function executeBrowserBatch(tabId, steps, options = {}) {
  const validated = validateBatchSteps(steps);
  const { id } = resolveBrowserTab(tabId);
  // Keep the action and its verification in the same tab queue slot.
  return enqueueBrowserAction(id, () => {
    const timeline = beginBatchTimeline(getTabWebContents(getBrowserTab(id)), id, validated.length);
    const batch = { tabId: id, active: true, timeline };
    return browserBatchContext.run(batch, async () => {
      let status = 'failed';
      try {
        const result = await executeBatchSteps(id, validated, options);
        status = result.status === 'unconfirmed' ? 'unconfirmed' : result.ok ? 'completed' : 'failed';
        return result;
      } finally {
        batch.active = false;
        timeline?.finish(status);
      }
    });
  });
}

async function performBatchAction(tabId, step, ref, trace) {
  if (step.action === 'click') {
    await clickBrowserRef(tabId, ref, {
      button: step.button,
      doubleClick: step.doubleClick,
      trace,
      snapshot: false,
    });
  } else if (step.action === 'hover') {
    await hoverBrowserRef(tabId, ref, { snapshot: false });
  } else if (step.action === 'type') {
    const options = { submit: step.submit, hasExpectation: Boolean(step.expect), trace, snapshot: false };
    if (Array.isArray(step.fields) && step.fields.length) {
      await fillBrowserFields(tabId, step.fields, options);
    } else {
      await typeBrowserRef(tabId, ref, step.text ?? step.value ?? '', {
        ...options,
        clear: step.clear,
      });
    }
  } else if (step.action === 'select') {
    const vals = Array.isArray(step.values) ? step.values : (step.value !== undefined ? [step.value] : []);
    await selectBrowserRef(tabId, ref, vals, { trace, snapshot: false });
  } else if (step.action === 'press') {
    await pressBrowserKey(tabId, step.key, { ref, trace, hasExpectation: Boolean(step.expect), snapshot: false });
  } else if (step.action === 'scroll') {
    await scrollBrowser(tabId, {
      ref,
      selector: step.selector,
      position: step.position,
      direction: step.direction,
      amount: step.amount,
      snapshot: false,
    });
  } else if (step.action === 'wait') {
    await waitBrowser(tabId, {
      ref,
      selector: step.selector,
      urlIncludes: step.urlIncludes,
      textIncludes: step.textIncludes,
      textGone: step.textGone,
      networkIdle: step.networkIdle,
      timeoutMs: step.timeoutMs,
    });
  } else if (step.action === 'viewport') {
    await setBrowserViewport(tabId, {
      preset: step.preset,
      width: step.width,
      height: step.height,
      colorScheme: step.colorScheme,
      reducedMotion: step.reducedMotion,
      reset: step.reset,
    });
  }
}

async function executeBatchSteps(tabId, validated, options) {
  const stopOnError = options.stopOnError !== false;
  const batch = browserBatchContext.getStore();
  const results = [];
  let unconfirmed;

  for (const [index, step] of validated.entries()) {
    const record = { step: index + 1, action: step.action };
    setBrowserTabStepProgress(tabId, {
      step: index + 1,
      total: validated.length,
      action: step.action,
      label: `第 ${index + 1}/${validated.length} 步：${step.action}`,
    });
    const trace = createBatchTrace(step, batch.timeline && (update => batch.timeline.updateStep({ ...record, ...update })));
    trace.setRef(step.ref);
    trace.notify();
    let actionCompleted = false;
    try {
      const { ref, native } = await prepareBatchAction(tabId, step, trace);
      if (step.target) batch.locator = { ref, target: step.target };
      // Clicks can report their input boundary precisely. Other input helpers
      // may partially complete before failing, so assume unknown until they return.
      const trackedInput = step.action === 'click' || (native && ['press', 'type', 'select'].includes(step.action));
      const genericInput = !trackedInput && trace.diagnostic.input !== 'not_applicable';
      await traceBatchPhase(trace, 'action', async () => {
        if (genericInput) trace.setInput('unknown');
        await performBatchAction(tabId, step, ref, trace);
        if (genericInput) trace.setInput('dispatched');
      });
      actionCompleted = true;
      if (step.expect) await traceBatchPhase(trace, 'verify', () => verifyBatchAction(tabId, step.expect, native));
      results.push({ ...record, ok: true, ...(step.expect ? { status: 'confirmed' } : {}), diagnostic: trace.finish() });
      trace.notify(step.expect ? 'confirmed' : 'ok');
    } catch (error) {
      const message = error?.message ? String(error.message) : String(error || '执行失败');
      const failed = { ...record, ok: false, error: message, diagnostic: trace.finish() };
      const inputMayHaveRun = ['unknown', 'dispatched'].includes(failed.diagnostic.input);
      if (step.expect && (actionCompleted || inputMayHaveRun)) {
        unconfirmed = { ...failed, status: 'unconfirmed' };
        results.push(unconfirmed);
        trace.notify('unconfirmed', batchFailureCode(error));
        break;
      }
      results.push(failed);
      trace.notify('failed', batchFailureCode(error));
      if (stopOnError || step.expect || error?.code === 'paused_by_user' || error?.code === 'browser_confirmation_required') {
        const err = browserActionError(batchFailureCode(error), `批量操作在第 ${record.step} 步（${step.action}）失败：${message}`);
        err.details = { results };
        throw err;
      }
    } finally {
      batch.locator = undefined;
    }
  }

  let url = '';
  let snapshot;
  try {
    const page = batchPage(tabId, 'read');
    url = page.url;
    if (!unconfirmed && !page.contents.isLoadingMainFrame?.()) snapshot = await maybeSnapshot(resolveBrowserTab(tabId), options.snapshot);
  } catch {
    // The batch result is still authoritative when the user takes over or the tab is gone.
  }
  return {
    ok: results.every((r) => r.ok),
    tabId,
    url,
    completed: results.filter((r) => r.ok).length,
    total: validated.length,
    results,
    ...(unconfirmed ? { status: 'unconfirmed', stoppedAt: unconfirmed.step } : {}),
    snapshot,
  };
}

async function installDialogBridge(tabId) {
  const entry = resolveBrowserTab(tabId);
  const contents = getTabWebContents(entry);
  if (!contents) throw new Error('浏览器标签尚未就绪');
  await contents.executeJavaScript(`(() => {
    if (window.__piDialogBridge) return true;
    window.__piDialogQueue = window.__piDialogQueue || [];
    window.__piDialogNext = window.__piDialogNext || null;
    const push = (type, message, def) => {
      const item = { id: 'dlg_' + Date.now().toString(36), type, message: String(message || ''), defaultValue: def, at: Date.now() };
      window.__piDialogQueue.push(item);
      while (window.__piDialogQueue.length > 20) window.__piDialogQueue.shift();
      const next = window.__piDialogNext;
      window.__piDialogNext = null;
      if (!next) {
        if (type === 'confirm') return true;
        if (type === 'prompt') return def == null ? '' : String(def);
        return undefined;
      }
      if (type === 'confirm') return next.accept !== false;
      if (type === 'prompt') return next.accept === false ? null : String(next.promptText ?? def ?? '');
      return undefined;
    };
    window.alert = (message) => { push('alert', message); };
    window.confirm = (message) => push('confirm', message);
    window.prompt = (message, def) => push('prompt', message, def);
    window.__piDialogBridge = true;
    return true;
  })()`, true);
  return entry;
}

async function handleBrowserDialog(tabId, options = {}) {
  const accept = options.accept !== false;
  return withTabAction(tabId, 'dialog', async (id) => {
    await installDialogBridge(id);
    const promptText = options.promptText == null ? '' : String(options.promptText);
    const { entry, result } = await runInTab(id, `(() => {
      window.__piDialogNext = {
        accept: ${accept ? 'true' : 'false'},
        promptText: ${JSON.stringify(promptText)},
      };
      const pending = Array.isArray(window.__piDialogQueue) ? window.__piDialogQueue.slice(-5) : [];
      return { ok: true, pending, next: window.__piDialogNext };
    })()`);
    return {
      ok: true,
      tabId: entry.id,
      url: entry.url,
      accept,
      promptText,
      pending: result?.pending || [],
    };
  }, { action: 'dialog', label: accept ? '确认对话框' : '取消对话框' });
}

async function listBrowserDialogs(tabId) {
  const entry = resolveBrowserTab(tabId);
  assertSiteActionAllowed(entry.url, 'dialog');
  await installDialogBridge(entry.id);
  const { result } = await runInTab(entry.id, `(() => ({
    pending: Array.isArray(window.__piDialogQueue) ? window.__piDialogQueue.slice(-10) : [],
    next: window.__piDialogNext || null,
  }))()`);
  return { tabId: entry.id, ...(result || { pending: [] }) };
}

async function evaluateBrowserScript(tabId, expression, options = {}) {
  const source = String(expression || '').trim();
  if (!source) throw new Error('需要 expression');
  if (source.length > 20_000) throw new Error('脚本过长');
  const entry = resolveBrowserTab(tabId);
  assertBrowserEvaluateAllowed(entry.url);
  return withTabAction(entry.id, 'evaluate', async (id) => {
    const live = resolveBrowserTab(id);
    assertBrowserEvaluateAllowed(live.url);
    const { entry: current, result } = await runInTab(id, `(() => {
      try {
        const value = (0, eval)(${JSON.stringify(source)});
        let preview;
        try {
          preview = JSON.stringify(value, (_key, item) => {
            if (typeof item === 'bigint') return String(item);
            if (typeof item === 'function') return '[Function]';
            if (item && typeof item === 'object') {
              if (item instanceof Error) return { name: item.name, message: item.message };
              if (typeof Node !== 'undefined' && item instanceof Node) {
                return { nodeType: item.nodeType, tag: item.nodeName };
              }
            }
            return item;
          });
        } catch {
          preview = String(value);
        }
        if (typeof preview === 'string' && preview.length > 4000) {
          preview = preview.slice(0, 4000) + '…';
        }
        return { ok: true, preview, type: value === null ? 'null' : typeof value };
      } catch (error) {
        return {
          ok: false,
          error: error && error.message ? String(error.message) : String(error || 'evaluate failed'),
        };
      }
    })()`);
    if (!result?.ok) throw new Error(result?.error || '脚本执行失败');
    return {
      ok: true,
      tabId: current.id,
      url: current.url,
      type: result.type,
      preview: result.preview,
      note: options.note ? String(options.note).slice(0, 200) : undefined,
    };
  }, { action: 'evaluate', label: options.note ? `执行脚本：${options.note}` : '执行页面脚本' });
}

module.exports = {
  COMMIT_NATIVE_SELECT_HELPER,
  DISPATCH_SPEC_CLICK_HELPER,
  VIEWPORT_PRESETS,
  clearBrowserHighlights,
  clickBrowserRef,
  clickPointerTarget,
  dragBrowserRefs,
  evaluateBrowserScript,
  executeBrowserBatch,
  fillBrowserFields,
  getElementRect,
  handleBrowserDialog,
  highlightBrowserRef,
  hoverBrowserRef,
  installDialogBridge,
  listBrowserDialogs,
  parseKeyCombo,
  pressBrowserKey,
  resolveMediaSpec,
  resolveViewportSpec,
  scrollBrowser,
  selectBrowserRef,
  setBrowserOverlayVisible,
  setBrowserViewport,
  showBrowserCursorAction,
  typeBrowserRef,
  validateBatchSteps,
  waitBrowser,
  withAgentInputFlag,
};

'use strict';

const { withTimeout } = require('../../../core/abortable.cjs');
const { scopedTypography } = require('../../appearance/index.cjs');
const {
  FIND_REF_HELPER,
  VISUAL_GLIDE_MS,
  runInTab,
  shouldAnimateOverlay,
  sleep,
  withTabAction,
} = require('./action-runtime.cjs');
const {
  buildAgentCursorScript,
  buildAgentCursorStatusScript,
  buildClearOverlayScript,
  buildOverlayVisibilityScript,
} = require('./overlay.cjs');
const { hasActiveBrowserSession, subscribeBrowserControl } = require('./queue.cjs');
const { getTabWebContents, listBrowserTabs } = require('./tabs.cjs');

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

module.exports = {
  clearBrowserHighlights,
  flashHighlight,
  getElementRect,
  highlightBrowserRef,
  setBrowserOverlayVisible,
  showBrowserCursorAction,
};

/**
 * Ask the workbench to mount a guest, then select it for this Agent only.
 */
const {
  getBrowserTab,
  subscribeBrowserTabs,
  currentBrowserOwner,
  setActiveBrowserTab,
} = require('./tabs.cjs');

function dispatch(command) {
  return require('../../../services/tool-window/index.cjs').dispatchBrowserCommand(command);
}

async function requestOpenBrowserTab(url, options = {}) {
  const id = await dispatch({
    type: 'open', url, newTab: options.newTab === true, owner: currentBrowserOwner(),
  });
  if (!getBrowserTab(id)) {
    await new Promise((resolve, reject) => {
      const off = subscribeBrowserTabs(event => {
        if (event.type !== 'tab' || event.tab?.id !== id) return;
        clearTimeout(timer);
        off();
        resolve();
      });
      const timer = setTimeout(() => {
        off();
        reject(new Error('浏览器标签未能完成加载'));
      }, options.timeoutMs || 12000);
      timer.unref?.();
    });
  }
  return setActiveBrowserTab(id);
}

function requestFocusBrowserTab(tabId) {
  return setActiveBrowserTab(tabId);
}

function requestCloseBrowserTab(tabId) {
  const tab = getBrowserTab(tabId);
  if (!tab) throw new Error(`找不到浏览器标签：${tabId}`);
  void dispatch({ type: 'close-tab', tabId: tab.id }).catch(() => {});
  return tab;
}

function requestSetBrowserViewport(tabId, viewport) {
  void dispatch({
    type: 'viewport',
    tabId: String(tabId || ''),
    viewport: viewport && Number.isFinite(viewport.width) && Number.isFinite(viewport.height)
      ? {
        width: Math.round(viewport.width),
        height: Math.round(viewport.height),
        label: String(viewport.label || `${Math.round(viewport.width)}×${Math.round(viewport.height)}`),
      }
      : null,
  }).catch(() => {});
}

module.exports = {
  requestCloseBrowserTab,
  requestFocusBrowserTab,
  requestOpenBrowserTab,
  requestSetBrowserViewport,
};

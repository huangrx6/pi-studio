/**
 * In-app browser application service.
 *
 * Owns the guest partition, download capture, tab registry, read helpers and
 * controlled DOM actions. Agent tools call into this service from the browser capability.
 */
const { app } = require('electron');
const { extractBrowserData } = require('./extract.cjs');
const { extractBrowserPages } = require('./extract-pages.cjs');
const { discoverBrowserFields } = require('./discover-fields.cjs');
const {
  BROWSER_PARTITION,
  clearBrowserCookies,
  clearBrowserData,
  getBrowserCookieStats,
  getBrowserSession,
  importBrowserCookies,
  installBrowserSessionGuards,
  isAllowedRequest,
  isBrowserPermissionAllowed,
  normalizePartition,
  parseImportedCookies,
} = require('./session.cjs');
const {
  cancelBrowserDownload,
  clearBrowserDownload,
  clearBrowserDownloads,
  downloadsDirectory,
  installBrowserDownloads,
  listBrowserDownloads,
  openBrowserDownload,
  openBrowserDownloadsFolder,
  revealBrowserDownload,
  subscribeBrowserDownloads,
} = require('./downloads.cjs');
const {
  withBrowserOwner,
  activeBrowserTab,
  controlBrowserTab,
  getBrowserTab,
  getTabWebContents,
  installBrowserTabWatchers,
  isAgentBrowserWebContents,
  listBrowserTabs,
  navigateBrowserTab,
  registerBrowserTab,
  resolveBrowserTab,
  setActiveBrowserTab,
  setBrowserTabMuted,
  subscribeBrowserTabs,
  syncBrowserAppearanceToAllTabs,
  unregisterBrowserTab,
  unregisterByWebContentsId,
  updateBrowserTab,
} = require('./tabs.cjs');
const {
  ACTION_SNAPSHOT_OPTIONS,
  captureBrowserScreenshot,
  captureBrowserSnapshot,
  clearTabOutline,
  computeTabOutlineDelta,
  diffSnapshotOutlines,
  formatSnapshotOutline,
  rememberTabOutline,
  trimSnapshot,
} = require('./snapshot.cjs');
const {
  requestCloseBrowserTab,
  requestFocusBrowserTab,
  requestOpenBrowserTab,
  requestSetBrowserViewport,
} = require('./commands.cjs');
const {
  VIEWPORT_PRESETS,
  clearBrowserHighlights,
  clickBrowserRef,
  dragBrowserRefs,
  evaluateBrowserScript,
  executeBrowserBatch,
  fillBrowserFields,
  getElementRect,
  handleBrowserDialog,
  highlightBrowserRef,
  hoverBrowserRef,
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
} = require('./actions.cjs');
const {
  INSPECT_MODES,
  inspectBrowserPage,
} = require('./inspect.cjs');
const {
  getInflightRequestCount,
  listBrowserConsole,
  listBrowserNetwork,
} = require('./telemetry.cjs');
const {
  browserPreferenceInstructions,
  isSystemBrowserOpenCommand,
  preferWorkbenchForLocalHtml,
  preferWorkbenchForWeb,
  resolveBrowserOpenUrl,
  resolveOpenDestination,
  isWorkbenchBrowsableTarget,
  shouldBlockSystemBrowserOpen,
  systemBrowserOpenBlockMessage,
} = require('./open-target.cjs');
const {
  assertBrowserAgentControlEnabled,
  assertBrowserCdpAllowed,
  assertBrowserEvaluateAllowed,
  assertBrowserExternalChromeAllowed,
  createBrowserProfile,
  getBrowserAdvancedSettings,
  getBrowserPreferences,
  isBrowserAgentControlEnabled,
  isBrowserCdpEnabled,
  isBrowserEvaluateEnabled,
  isBrowserExternalChromeEnabled,
  removeBrowserProfile,
  resolveLinkOpenTarget,
  resolveProfilePartition,
  setBrowserEvaluateEnabled,
  setBrowserPreferences,
  subscribeBrowserPreferences,
} = require('./settings.cjs');
const {
  captureFullPageScreenshotCdp,
  getMatchedStylesCdp,
  getTabMediaEmulation,
  sendBrowserCdp,
  setTabMediaEmulation,
} = require('./cdp.cjs');
const {
  attachExternalChromeTarget,
  detachExternalChrome,
  evaluateExternalChrome,
  listExternalChromeSessions,
  listExternalChromeTargets,
  navigateExternalChrome,
  sendExternalChromeCdp,
  subscribeExternalChromeSessions,
} = require('./external-chrome.cjs');
const {
  autofillBrowserPassword,
  clearAllBrowserPasswords,
  getBiometricStatus,
  importBrowserPasswordsCsv,
  listBrowserPasswords,
  removeBrowserPassword,
  revealBrowserPassword,
  upsertBrowserPassword,
} = require('./vault.cjs');
const {
  defaultChromePickerDirectory,
  installChromeWebStoreExtension,
  listBrowserExtensions,
  loadBrowserExtension,
  removeBrowserExtension,
  restoreBrowserExtensions,
  scanLocalChromeExtensions,
  setBrowserExtensionsEnabled,
  toggleBrowserExtension,
} = require('./extensions.cjs');
const {
  beginBrowserActivity,
  beginBrowserSession,
  endBrowserActivity,
  endBrowserSession,
  enqueueBrowserAction,
  getBrowserActivityState,
  getBrowserControlState,
  getBrowserTabStates,
  hasActiveBrowserSession,
  isBrowserControlPaused,
  setBrowserControlPaused,
  setBrowserTabAttention,
  setBrowserTabStepProgress,
  subscribeBrowserControl,
} = require('./queue.cjs');
const {
  assertSiteActionAllowed,
  readSitePolicies,
  removeSitePolicy,
  resolveSiteAction,
  saveSitePolicies,
  upsertSitePolicy,
} = require('./site-policy.cjs');

let browserAppearanceSubscribed = false;

function ensureBrowserPartitionReady(partition) {
  const key = normalizePartition(partition);
  installBrowserSessionGuards(key);
  installBrowserDownloads(key);
  void restoreBrowserExtensions({ partition: key }).catch(() => {});
  return getBrowserSession(key);
}

function initializeBrowserService() {
  ensureBrowserPartitionReady(BROWSER_PARTITION);
  try {
    const profiles = getBrowserPreferences().profiles || [];
    for (const profile of profiles) {
      if (profile?.partition && profile.partition !== BROWSER_PARTITION) {
        ensureBrowserPartitionReady(profile.partition);
      }
    }
  } catch {
    // Ignore early boot preference errors.
  }
  installBrowserTabWatchers(app);
  if (!browserAppearanceSubscribed) {
    browserAppearanceSubscribed = true;
    subscribeBrowserPreferences((prefs) => {
      syncBrowserAppearanceToAllTabs(prefs?.browserAppearance || 'system');
    });
  }
  void restoreBrowserExtensions().catch(() => {});
  return getBrowserSession();
}

module.exports = {
  ACTION_SNAPSHOT_OPTIONS,
  BROWSER_PARTITION,
  INSPECT_MODES,
  VIEWPORT_PRESETS,
  withBrowserOwner,
  activeBrowserTab,
  beginBrowserActivity,
  beginBrowserSession,
  browserPreferenceInstructions,
  assertBrowserAgentControlEnabled,
  assertBrowserCdpAllowed,
  assertBrowserEvaluateAllowed,
  assertBrowserExternalChromeAllowed,
  assertSiteActionAllowed,
  attachExternalChromeTarget,
  autofillBrowserPassword,
  cancelBrowserDownload,
  captureBrowserScreenshot,
  captureBrowserSnapshot,
  captureFullPageScreenshotCdp,
  extractBrowserData,
  extractBrowserPages,
  discoverBrowserFields,
  clearTabOutline,
  computeTabOutlineDelta,
  diffSnapshotOutlines,
  formatSnapshotOutline,
  rememberTabOutline,
  clearAllBrowserPasswords,
  clearBrowserCookies,
  clearBrowserData,
  clearBrowserDownload,
  clearBrowserDownloads,
  clearBrowserHighlights,
  clickBrowserRef,
  controlBrowserTab,
  createBrowserProfile,
  detachExternalChrome,
  downloadsDirectory,
  dragBrowserRefs,
  endBrowserActivity,
  endBrowserSession,
  enqueueBrowserAction,
  ensureBrowserPartitionReady,
  evaluateBrowserScript,
  evaluateExternalChrome,
  executeBrowserBatch,
  fillBrowserFields,
  getBiometricStatus,
  getBrowserActivityState,
  getBrowserAdvancedSettings,
  getBrowserControlState,
  getBrowserCookieStats,
  getBrowserPreferences,
  getBrowserSession,
  getBrowserTab,
  getBrowserTabStates,
  getElementRect,
  getInflightRequestCount,
  getMatchedStylesCdp,
  getTabMediaEmulation,
  getTabWebContents,
  handleBrowserDialog,
  hasActiveBrowserSession,
  highlightBrowserRef,
  hoverBrowserRef,
  importBrowserCookies,
  importBrowserPasswordsCsv,
  initializeBrowserService,
  inspectBrowserPage,
  installBrowserSessionGuards,
  defaultChromePickerDirectory,
  installChromeWebStoreExtension,
  isAllowedRequest,
  isAgentBrowserWebContents,
  isBrowserPermissionAllowed,
  isBrowserAgentControlEnabled,
  isSystemBrowserOpenCommand,
  isBrowserCdpEnabled,
  isBrowserControlPaused,
  isBrowserEvaluateEnabled,
  isBrowserExternalChromeEnabled,
  listBrowserConsole,
  listBrowserDialogs,
  listBrowserDownloads,
  listBrowserExtensions,
  listBrowserNetwork,
  listBrowserPasswords,
  listBrowserTabs,
  listExternalChromeSessions,
  listExternalChromeTargets,
  loadBrowserExtension,
  navigateBrowserTab,
  navigateExternalChrome,
  normalizePartition,
  openBrowserDownload,
  openBrowserDownloadsFolder,
  parseImportedCookies,
  parseKeyCombo,
  preferWorkbenchForLocalHtml,
  preferWorkbenchForWeb,
  pressBrowserKey,
  readSitePolicies,
  registerBrowserTab,
  removeBrowserExtension,
  removeBrowserPassword,
  removeBrowserProfile,
  removeSitePolicy,
  requestCloseBrowserTab,
  requestFocusBrowserTab,
  requestOpenBrowserTab,
  requestSetBrowserViewport,
  resolveBrowserTab,
  resolveBrowserOpenUrl,
  resolveOpenDestination,
  resolveProfilePartition,
  resolveMediaSpec,
  resolveViewportSpec,
  isWorkbenchBrowsableTarget,
  resolveLinkOpenTarget,
  resolveSiteAction,
  restoreBrowserExtensions,
  revealBrowserDownload,
  revealBrowserPassword,
  saveSitePolicies,
  scanLocalChromeExtensions,
  scrollBrowser,
  selectBrowserRef,
  sendBrowserCdp,
  sendExternalChromeCdp,
  setActiveBrowserTab,
  setBrowserTabMuted,
  setBrowserExtensionsEnabled,
  setBrowserOverlayVisible,
  setBrowserViewport,
  setTabMediaEmulation,
  shouldBlockSystemBrowserOpen,
  showBrowserCursorAction,
  setBrowserControlPaused,
  setBrowserTabAttention,
  setBrowserTabStepProgress,
  setBrowserEvaluateEnabled,
  setBrowserPreferences,
  subscribeBrowserControl,
  subscribeBrowserDownloads,
  subscribeBrowserPreferences,
  subscribeBrowserTabs,
  subscribeExternalChromeSessions,
  systemBrowserOpenBlockMessage,
  toggleBrowserExtension,
  trimSnapshot,
  typeBrowserRef,
  unregisterBrowserTab,
  unregisterByWebContentsId,
  updateBrowserTab,
  upsertBrowserPassword,
  upsertSitePolicy,
  validateBatchSteps,
  waitBrowser,
};

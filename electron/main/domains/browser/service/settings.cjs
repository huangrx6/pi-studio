/**
 * In-app browser preferences and L4 gates (evaluate / CDP / external Chrome).
 *
 * Defaults stay conservative: Agent control is on for the workbench browser,
 * while script evaluation, full CDP, and external Chrome attach stay off.
 */
const path = require('node:path');
const { getStudioDatabase } = require('../../../core/studio-db.cjs');
const { downloadsDirectory } = require('../../../core/studio-paths.cjs');
const { assertSiteActionAllowed, resolveSiteAction } = require('./site-policy.cjs');

const EVALUATE_SETTING_KEY = 'studio.browser.evaluateEnabled';
const PREFERENCES_SETTING_KEY = 'studio.browser.preferences';

/** @type {Set<(preferences: object) => void>} */
const preferenceListeners = new Set();

const OPEN_TARGETS = new Set(['workbench', 'system']);
const ANNOTATED_MODES = new Set(['always', 'never']);
const HISTORY_ACCESS = new Set(['allow', 'ask', 'deny']);
const SEARCH_ENGINES = new Set(['google', 'bing', 'baidu', 'duckduckgo', 'off']);
const ZOOM_LEVELS = [75, 80, 90, 100, 110, 125, 150];
const APPEARANCE_MODES = new Set(['system', 'light', 'dark']);
const PROFILE_MODES = new Set(['shared', 'workspace']);
const DEFAULT_PARTITION = 'persist:pi-browser';

const DEFAULT_MEDIA_PERMISSIONS = Object.freeze({
  camera: false,
  microphone: false,
  notifications: false,
  clipboard: false,
  geolocation: false,
  fullscreen: true,
});

const DEFAULT_PROFILES = Object.freeze([
  Object.freeze({
    id: 'default',
    name: '默认',
    partition: DEFAULT_PARTITION,
    builtIn: true,
  }),
]);

const DEFAULT_PREFERENCES = Object.freeze({
  /** Master switch: Agent may use workbench browser tools when permissions allow. */
  agentControlEnabled: true,
  /** Default URL opened for brand-new browser tabs (empty = blank page). */
  defaultHomepage: '',
  /** Default search engine when free text is typed in the address bar. */
  defaultSearchEngine: 'google',
  /** Default page zoom percentage for guest tabs. */
  defaultZoom: 100,
  /** Automatically hibernate hidden browser tabs after idle timeout to save RAM. */
  memorySaverEnabled: false,
  /** Idle duration in hours before a background tab hibernates. */
  memorySaverIdleHours: 4,
  /** Preferred color-scheme for guest pages: follow Studio, light, or dark. */
  browserAppearance: 'system',
  /** Show path + query + hash in the address bar (display only). */
  showFullUrl: false,
  /** Where http(s) links open by default. */
  webLinkOpenTarget: 'workbench',
  /** Where all local links open by default (localhost / file / paths). */
  localLinkOpenTarget: 'workbench',
  /** Open clicked links in a background tab without pulling focus when panel is open. */
  openLinksInBackground: false,
  /**
   * Tell the Agent (session instructions + browser section) to follow
   * web/local open targets. Off = soft preference only in the UI.
   */
  linkOpenInstructAgent: true,
  /**
   * Hard-block bash open / Playwright / system browser when the matching
   * open target is workbench. Off = Agent may still launch system apps.
   */
  linkOpenBlockExternal: true,
  /** Configurable site media & capability permissions for the in-app browser. */
  mediaPermissions: DEFAULT_MEDIA_PERMISSIONS,
  /** Profile isolation mode for new tabs: shared active profile or per-workspace. */
  profileMode: 'shared',
  /** Currently active browser profile id when profileMode === 'shared'. */
  activeProfileId: 'default',
  /** Saved browser profiles (each backed by an isolated Electron partition). */
  profiles: DEFAULT_PROFILES,
  /** Require macOS Touch ID before revealing saved passwords when available. */
  requireBiometricForPasswords: false,
  /** Master toggle for loading unpacked / installed browser extensions. */
  extensionsEnabled: true,
  /** Whether Agent actions draw on-page highlights. */
  annotatedScreenshots: 'always',
  /** Ask where to save each download. */
  askDownloadPath: false,
  /** Optional custom download directory (empty = Studio default). */
  downloadDirectory: '',
  /** Whether Agent tools may read in-app browsing history. */
  historyAccess: 'ask',
  /** L4: page script evaluation (also needs site evaluate=allow). */
  evaluateEnabled: false,
  /** L4: full Chrome DevTools Protocol on guest tabs. */
  cdpEnabled: false,
  /** L4: attach to a user-launched Chrome with remote debugging. */
  externalChromeEnabled: false,
  /** Remote debugging HTTP endpoint, e.g. http://127.0.0.1:9222 */
  externalChromeEndpoint: 'http://127.0.0.1:9222',
});

function normalizeBoolean(value, fallback = false) {
  if (typeof value === 'boolean') return value;
  if (value === 'true' || value === 1 || value === '1') return true;
  if (value === 'false' || value === 0 || value === '0') return false;
  return fallback;
}

function normalizeOpenTarget(value, fallback = 'workbench') {
  const next = String(value || '').trim().toLowerCase();
  return OPEN_TARGETS.has(next) ? next : fallback;
}

function normalizeAnnotated(value, fallback = 'always') {
  const next = String(value || '').trim().toLowerCase();
  return ANNOTATED_MODES.has(next) ? next : fallback;
}

function normalizeHistoryAccess(value, fallback = 'ask') {
  const next = String(value || '').trim().toLowerCase();
  return HISTORY_ACCESS.has(next) ? next : fallback;
}

function normalizeHomepage(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const candidate = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.href;
  } catch {
    return '';
  }
}

function normalizeSearchEngine(value, fallback = 'google') {
  const next = String(value || '').trim().toLowerCase();
  return SEARCH_ENGINES.has(next) ? next : fallback;
}

function normalizeZoom(value, fallback = 100) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  const rounded = Math.round(num);
  if (ZOOM_LEVELS.includes(rounded)) return rounded;
  // Snap to nearest allowed preset.
  let closest = fallback;
  let minDiff = Infinity;
  for (const level of ZOOM_LEVELS) {
    const diff = Math.abs(level - rounded);
    if (diff < minDiff) {
      minDiff = diff;
      closest = level;
    }
  }
  return closest;
}

function normalizeIdleHours(value, fallback = 4) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  return Math.round(Math.min(48, Math.max(0.25, num)) * 100) / 100;
}

function normalizeAppearance(value, fallback = 'system') {
  const next = String(value || '').trim().toLowerCase();
  return APPEARANCE_MODES.has(next) ? next : fallback;
}

function normalizeProfileMode(value, fallback = 'shared') {
  const next = String(value || '').trim().toLowerCase();
  return PROFILE_MODES.has(next) ? next : fallback;
}

function normalizeMediaPermissions(input) {
  const source = input && typeof input === 'object' ? input : {};
  return {
    camera: normalizeBoolean(source.camera, DEFAULT_MEDIA_PERMISSIONS.camera),
    microphone: normalizeBoolean(source.microphone, DEFAULT_MEDIA_PERMISSIONS.microphone),
    notifications: normalizeBoolean(source.notifications, DEFAULT_MEDIA_PERMISSIONS.notifications),
    clipboard: normalizeBoolean(source.clipboard, DEFAULT_MEDIA_PERMISSIONS.clipboard),
    geolocation: normalizeBoolean(source.geolocation, DEFAULT_MEDIA_PERMISSIONS.geolocation),
    fullscreen: normalizeBoolean(source.fullscreen, DEFAULT_MEDIA_PERMISSIONS.fullscreen),
  };
}

function normalizeProfileId(value) {
  return String(value || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40);
}

function normalizeProfiles(input) {
  const list = Array.isArray(input) ? input : [];
  const seen = new Set(['default']);
  const custom = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const id = normalizeProfileId(item.id);
    if (!id || id === 'default' || seen.has(id)) continue;
    const name = String(item.name || '').trim().slice(0, 48);
    if (!name) continue;
    seen.add(id);
    custom.push({
      id,
      name,
      partition: `${DEFAULT_PARTITION}-${id}`,
      builtIn: false,
    });
    if (custom.length >= 12) break;
  }
  return [
    { id: 'default', name: '默认', partition: DEFAULT_PARTITION, builtIn: true },
    ...custom,
  ];
}

function normalizeEndpoint(value, fallback = DEFAULT_PREFERENCES.externalChromeEndpoint) {
  const raw = String(value || '').trim();
  if (!raw) return fallback;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return fallback;
    return parsed.origin + (parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/$/, ''));
  } catch {
    return fallback;
  }
}

function normalizeDownloadDirectory(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (!path.isAbsolute(raw)) return '';
  return path.normalize(raw);
}

function normalizePreferences(input, legacyEvaluate) {
  const source = input && typeof input === 'object' ? input : {};
  const evaluateFallback = legacyEvaluate !== undefined
    ? normalizeBoolean(legacyEvaluate, false)
    : DEFAULT_PREFERENCES.evaluateEnabled;
  const profiles = normalizeProfiles(source.profiles);
  const requestedProfileId = normalizeProfileId(source.activeProfileId) || 'default';
  const activeProfileId = profiles.some((profile) => profile.id === requestedProfileId)
    ? requestedProfileId
    : 'default';
  return {
    agentControlEnabled: normalizeBoolean(source.agentControlEnabled, DEFAULT_PREFERENCES.agentControlEnabled),
    defaultHomepage: normalizeHomepage(source.defaultHomepage),
    defaultSearchEngine: normalizeSearchEngine(source.defaultSearchEngine, DEFAULT_PREFERENCES.defaultSearchEngine),
    defaultZoom: normalizeZoom(source.defaultZoom, DEFAULT_PREFERENCES.defaultZoom),
    memorySaverEnabled: normalizeBoolean(source.memorySaverEnabled, DEFAULT_PREFERENCES.memorySaverEnabled),
    memorySaverIdleHours: normalizeIdleHours(source.memorySaverIdleHours, DEFAULT_PREFERENCES.memorySaverIdleHours),
    browserAppearance: normalizeAppearance(source.browserAppearance, DEFAULT_PREFERENCES.browserAppearance),
    showFullUrl: normalizeBoolean(source.showFullUrl, DEFAULT_PREFERENCES.showFullUrl),
    webLinkOpenTarget: normalizeOpenTarget(source.webLinkOpenTarget, DEFAULT_PREFERENCES.webLinkOpenTarget),
    localLinkOpenTarget: normalizeOpenTarget(source.localLinkOpenTarget, DEFAULT_PREFERENCES.localLinkOpenTarget),
    openLinksInBackground: normalizeBoolean(source.openLinksInBackground, DEFAULT_PREFERENCES.openLinksInBackground),
    linkOpenInstructAgent: normalizeBoolean(source.linkOpenInstructAgent, DEFAULT_PREFERENCES.linkOpenInstructAgent),
    linkOpenBlockExternal: normalizeBoolean(source.linkOpenBlockExternal, DEFAULT_PREFERENCES.linkOpenBlockExternal),
    mediaPermissions: normalizeMediaPermissions(source.mediaPermissions),
    profileMode: normalizeProfileMode(source.profileMode, DEFAULT_PREFERENCES.profileMode),
    activeProfileId,
    profiles,
    requireBiometricForPasswords: normalizeBoolean(source.requireBiometricForPasswords, DEFAULT_PREFERENCES.requireBiometricForPasswords),
    extensionsEnabled: normalizeBoolean(source.extensionsEnabled, DEFAULT_PREFERENCES.extensionsEnabled),
    annotatedScreenshots: normalizeAnnotated(source.annotatedScreenshots, DEFAULT_PREFERENCES.annotatedScreenshots),
    askDownloadPath: normalizeBoolean(source.askDownloadPath, DEFAULT_PREFERENCES.askDownloadPath),
    downloadDirectory: normalizeDownloadDirectory(source.downloadDirectory),
    historyAccess: normalizeHistoryAccess(source.historyAccess, DEFAULT_PREFERENCES.historyAccess),
    evaluateEnabled: normalizeBoolean(
      source.evaluateEnabled !== undefined ? source.evaluateEnabled : evaluateFallback,
      evaluateFallback,
    ),
    cdpEnabled: normalizeBoolean(source.cdpEnabled, DEFAULT_PREFERENCES.cdpEnabled),
    externalChromeEnabled: normalizeBoolean(source.externalChromeEnabled, DEFAULT_PREFERENCES.externalChromeEnabled),
    externalChromeEndpoint: normalizeEndpoint(source.externalChromeEndpoint, DEFAULT_PREFERENCES.externalChromeEndpoint),
  };
}

function createBrowserProfile(name, db = getStudioDatabase()) {
  const cleanName = String(name || '').trim().slice(0, 48);
  if (!cleanName) throw new Error('请输入配置文件名称');
  const current = getBrowserPreferences(db);
  if (current.profiles.length >= 13) throw new Error('最多支持 12 个自定义配置文件');
  if (current.profiles.some((item) => item.name.toLowerCase() === cleanName.toLowerCase())) {
    throw new Error('已存在同名配置文件');
  }
  const id = `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const profile = {
    id,
    name: cleanName,
    partition: `${DEFAULT_PARTITION}-${id}`,
    builtIn: false,
  };
  const next = setBrowserPreferences({
    profiles: [...current.profiles, profile],
    activeProfileId: id,
  }, db);
  return { profile, preferences: next };
}

function removeBrowserProfile(profileId, db = getStudioDatabase()) {
  const id = normalizeProfileId(profileId);
  if (!id || id === 'default') throw new Error('默认配置文件不可删除');
  const current = getBrowserPreferences(db);
  const removed = current.profiles.find((item) => item.id === id);
  if (!removed) throw new Error('找不到该配置文件');
  const remaining = current.profiles.filter((item) => item.id !== id);
  const nextActive = current.activeProfileId === id ? 'default' : current.activeProfileId;
  const next = setBrowserPreferences({
    profiles: remaining,
    activeProfileId: nextActive,
  }, db);
  return { removed, preferences: next };
}

function resolveProfilePartition(profileId, db = getStudioDatabase()) {
  const preferences = getBrowserPreferences(db);
  const id = normalizeProfileId(profileId) || preferences.activeProfileId || 'default';
  const match = preferences.profiles.find((item) => item.id === id);
  return match ? match.partition : DEFAULT_PARTITION;
}

function readLegacyEvaluate(db) {
  try {
    return db.getSettingWithRecovery(EVALUATE_SETTING_KEY, false, (value) => normalizeBoolean(value, false));
  } catch {
    return false;
  }
}

function getBrowserPreferences(db = getStudioDatabase()) {
  const legacy = readLegacyEvaluate(db);
  return db.getSettingWithRecovery(PREFERENCES_SETTING_KEY, null, (value) => normalizePreferences(value, legacy));
}

function setBrowserPreferences(patch, db = getStudioDatabase()) {
  const current = getBrowserPreferences(db);
  const next = normalizePreferences({ ...current, ...(patch && typeof patch === 'object' ? patch : {}) }, current.evaluateEnabled);
  db.setSetting(PREFERENCES_SETTING_KEY, next);
  db.setSetting(EVALUATE_SETTING_KEY, next.evaluateEnabled);
  for (const listener of preferenceListeners) {
    try { listener(next); } catch { /* ignore bad subscribers */ }
  }
  return next;
}

function subscribeBrowserPreferences(listener) {
  if (typeof listener !== 'function') return () => {};
  preferenceListeners.add(listener);
  return () => preferenceListeners.delete(listener);
}

function resolveLinkOpenTarget(url, db = getStudioDatabase()) {
  const preferences = getBrowserPreferences(db);
  // Same classification + preference rules as Agent intercept / instructions.
  const { resolveOpenDestination } = require('./open-target.cjs');
  return resolveOpenDestination(url, preferences).target;
}

function isBrowserEvaluateEnabled(db = getStudioDatabase()) {
  return getBrowserPreferences(db).evaluateEnabled;
}

function setBrowserEvaluateEnabled(enabled, db = getStudioDatabase()) {
  return setBrowserPreferences({ evaluateEnabled: Boolean(enabled) }, db).evaluateEnabled;
}

function isBrowserCdpEnabled(db = getStudioDatabase()) {
  return getBrowserPreferences(db).cdpEnabled;
}

function isBrowserExternalChromeEnabled(db = getStudioDatabase()) {
  return getBrowserPreferences(db).externalChromeEnabled;
}

function isBrowserAgentControlEnabled(db = getStudioDatabase()) {
  return getBrowserPreferences(db).agentControlEnabled;
}

function getBrowserAdvancedSettings(db = getStudioDatabase()) {
  const preferences = getBrowserPreferences(db);
  let biometric = { supported: false, label: 'Touch ID' };
  try {
    const { getBiometricStatus } = require('./vault.cjs');
    biometric = getBiometricStatus();
  } catch {
    // Ignore outside Electron.
  }
  return {
    ...preferences,
    evaluateEnabled: preferences.evaluateEnabled,
    cdpEnabled: preferences.cdpEnabled,
    externalChromeEnabled: preferences.externalChromeEnabled,
    defaultDownloadDirectory: downloadsDirectory(),
    biometricSupported: Boolean(biometric.supported),
    biometricLabel: biometric.label || 'Touch ID',
  };
}

function assertBrowserAgentControlEnabled(db = getStudioDatabase()) {
  if (!isBrowserAgentControlEnabled(db)) {
    const error = new Error('已关闭「让 Agent 控制内置浏览器」。请在设置 → 浏览器中重新开启。');
    error.code = 'browser_agent_disabled';
    throw error;
  }
}

function assertBrowserEvaluateAllowed(url, db = getStudioDatabase()) {
  if (!isBrowserEvaluateEnabled(db)) {
    const error = new Error('页面脚本求值默认关闭。请在设置 → 浏览器 → 开发者模式中开启，并为站点授权 evaluate。');
    error.code = 'evaluate_disabled';
    throw error;
  }
  const resolved = resolveSiteAction(url, 'evaluate', db);
  if (resolved.decision === 'deny' && resolved.matched) {
    const error = new Error(`站点策略拒绝 evaluate：${resolved.origin || url || 'unknown'}`);
    error.code = 'site_policy_deny';
    error.details = resolved;
    throw error;
  }
  if (resolved.decision !== 'allow') {
    const error = new Error(
      `站点尚未允许 evaluate：${resolved.origin || url || 'unknown'}（可在浏览器菜单或设置中允许）`,
    );
    error.code = 'site_policy_ask';
    error.details = resolved;
    throw error;
  }
  return resolved;
}

function assertBrowserCdpAllowed(url, db = getStudioDatabase()) {
  if (!isBrowserCdpEnabled(db)) {
    const error = new Error('完整 CDP 访问默认关闭。请在设置 → 浏览器 → 开发者模式中开启（风险升高）。');
    error.code = 'cdp_disabled';
    throw error;
  }
  const resolved = resolveSiteAction(url, 'cdp', db);
  if (resolved.decision === 'deny') {
    const error = new Error(`站点策略拒绝 CDP：${resolved.origin || url || 'unknown'}`);
    error.code = 'site_policy_deny';
    error.details = resolved;
    throw error;
  }
  if (resolved.decision !== 'allow') {
    const error = new Error(
      `站点尚未允许 CDP：${resolved.origin || url || 'unknown'}（请在设置中为该站点将 cdp 设为允许）`,
    );
    error.code = 'site_policy_ask';
    error.details = resolved;
    throw error;
  }
  return resolved;
}

function assertBrowserExternalChromeAllowed(db = getStudioDatabase()) {
  const preferences = getBrowserPreferences(db);
  if (!preferences.externalChromeEnabled) {
    const error = new Error('外接 Chrome 默认关闭。请在设置 → 浏览器 → 开发者模式中开启，并确认调试端口。');
    error.code = 'external_chrome_disabled';
    throw error;
  }
  if (!preferences.cdpEnabled) {
    const error = new Error('外接 Chrome 需要先开启完整 CDP 访问权限。');
    error.code = 'cdp_disabled';
    throw error;
  }
  return preferences;
}

function assertBrowserHistoryAccess(db = getStudioDatabase()) {
  const access = getBrowserPreferences(db).historyAccess;
  if (access === 'deny') {
    const error = new Error('已禁止 Agent 读取内嵌浏览器历史记录。');
    error.code = 'history_denied';
    throw error;
  }
  if (access === 'ask') {
    const error = new Error('读取浏览历史需要你在设置 → 浏览器中将「历史记录」改为始终允许。');
    error.code = 'history_ask';
    throw error;
  }
  return access;
}

module.exports = {
  DEFAULT_MEDIA_PERMISSIONS,
  DEFAULT_PREFERENCES,
  DEFAULT_PROFILES,
  EVALUATE_SETTING_KEY,
  PREFERENCES_SETTING_KEY,
  SEARCH_ENGINES,
  ZOOM_LEVELS,
  assertBrowserAgentControlEnabled,
  assertBrowserCdpAllowed,
  assertBrowserEvaluateAllowed,
  assertBrowserExternalChromeAllowed,
  assertBrowserHistoryAccess,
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
};

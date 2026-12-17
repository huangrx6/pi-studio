/**
 * Session hardening for the in-app browser partition.
 *
 * Guest pages are untrusted: they may only speak http(s) or render an
 * explicitly selected local HTML document. Request filtering lives here
 * because embedder-initiated `loadURL` skips will-navigate handlers.
 */
const { session } = require('electron');
const path = require('node:path');
const { resolveLocalHtmlAsset, resolveLocalHtmlDocument } = require('../local-html.cjs');
const { installBrowserNetworkTelemetry, recordNetworkStart } = require('./telemetry.cjs');

const BROWSER_PARTITION = 'persist:pi-browser';
const ALWAYS_DENIED_PERMISSIONS = new Set([
  'midi',
  'midiSysex',
  'openExternal',
  'pointerLock',
  'idle-detection',
  'hid',
  'serial',
  'usb',
]);

const localHtmlRoots = new Map();
/** @type {Map<string, import('electron').Session>} */
const browserSessions = new Map();
/** @type {Set<string>} */
const guardedPartitions = new Set();

function normalizePartition(partition) {
  const raw = String(partition || '').trim();
  if (!raw || raw === BROWSER_PARTITION) return BROWSER_PARTITION;
  if (/^persist:pi-browser-[a-z0-9_-]{1,64}$/i.test(raw)) return raw;
  return BROWSER_PARTITION;
}

function readMediaPermissions() {
  try {
    const { getBrowserPreferences } = require('./settings.cjs');
    return getBrowserPreferences().mediaPermissions || {};
  } catch {
    return {
      camera: false,
      microphone: false,
      notifications: false,
      clipboard: false,
      geolocation: false,
      fullscreen: true,
    };
  }
}

function isAgentGuestContents(contents) {
  if (!contents) return false;
  try {
    return Boolean(require('./tabs.cjs').isAgentBrowserWebContents?.(contents));
  } catch {
    return false;
  }
}

function isBrowserPermissionAllowed(permission, details = {}, requestingContents = null) {
  // AI browser pages default-deny all web permission prompts (notifications,
  // camera/mic, geolocation, clipboard, fullscreen, etc.) without affecting
  // manual user browser tabs sharing the same partition.
  if (isAgentGuestContents(requestingContents)) return false;
  if (ALWAYS_DENIED_PERMISSIONS.has(permission)) return false;
  const media = readMediaPermissions();
  if (permission === 'media') {
    const types = Array.isArray(details?.mediaTypes) ? details.mediaTypes : [];
    if (types.length === 0) return Boolean(media.camera || media.microphone);
    return types.every((kind) => {
      if (kind === 'video') return Boolean(media.camera);
      if (kind === 'audio') return Boolean(media.microphone);
      return false;
    });
  }
  if (permission === 'notifications') return Boolean(media.notifications);
  if (permission === 'clipboard-read' || permission === 'clipboard-sanitized-write') return Boolean(media.clipboard);
  if (permission === 'geolocation') return Boolean(media.geolocation);
  if (permission === 'fullscreen') return media.fullscreen !== false;
  return true;
}

function isAllowedRequest(url, resourceType, webContentsId) {
  // A network/about page must never inherit the previous local document's
  // directory allowance when the same webview navigates again.
  if (resourceType === 'mainFrame') localHtmlRoots.delete(webContentsId);
  if (url === 'about:blank' || url.startsWith('data:')) return true;
  if (/^https?:/i.test(url)) return true;
  // Devtools and blob sources are internal to the guest renderer.
  if (/^(blob|devtools|chrome-extension):/i.test(url)) return true;
  if (/^file:/i.test(url)) {
    const document = resolveLocalHtmlDocument(url);
    if (document && (resourceType === 'mainFrame' || !localHtmlRoots.has(webContentsId))) {
      localHtmlRoots.set(webContentsId, path.dirname(document));
      return true;
    }
    const root = localHtmlRoots.get(webContentsId);
    if (root && resolveLocalHtmlAsset(url, root)) return true;
  }
  return false;
}

function getBrowserSession(partition = BROWSER_PARTITION) {
  const key = normalizePartition(partition);
  let target = browserSessions.get(key);
  if (!target) {
    target = session.fromPartition(key);
    browserSessions.set(key, target);
  }
  return target;
}

function isManagedBrowserSession(targetSession) {
  if (!targetSession) return false;
  if (targetSession === getBrowserSession()) return true;
  for (const managed of browserSessions.values()) {
    if (managed === targetSession) return true;
  }
  return false;
}

function listManagedBrowserSessions() {
  const defaultSession = getBrowserSession(BROWSER_PARTITION);
  const result = [defaultSession];
  for (const managed of browserSessions.values()) {
    if (managed && !result.includes(managed)) result.push(managed);
  }
  return result;
}

function clearLocalHtmlRoot(webContentsId) {
  localHtmlRoots.delete(Number(webContentsId));
}

function installBrowserSessionGuards(partition = BROWSER_PARTITION) {
  const key = normalizePartition(partition);
  const target = getBrowserSession(key);
  if (guardedPartitions.has(key)) return target;
  guardedPartitions.add(key);
  target.webRequest.onBeforeRequest((details, callback) => {
    const allowed = isAllowedRequest(details.url, details.resourceType, details.webContentsId);
    if (allowed) recordNetworkStart(details);
    callback({ cancel: !allowed });
  });
  installBrowserNetworkTelemetry(target);
  target.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(isBrowserPermissionAllowed(permission, details, contents));
  });
  target.setPermissionCheckHandler((contents, permission, _origin, details) => (
    isBrowserPermissionAllowed(permission, details, contents)
  ));
  return target;
}

/**
 * Parse JSON cookie arrays (EditThisCookie / Playwright / Chrome exports)
 * or Netscape cookies.txt lines into Electron session.cookies.set payloads.
 */
function parseImportedCookies(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return [];
  const results = [];
  if (text.startsWith('[') || text.startsWith('{')) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error('Cookie JSON 格式无效');
    }
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.cookies) ? parsed.cookies : [parsed];
    for (const row of list) {
      if (!row || typeof row !== 'object') continue;
      const name = String(row.name || '').trim();
      const value = String(row.value ?? '');
      const domain = String(row.domain || '').trim();
      let url = String(row.url || '').trim();
      if (!url && domain) {
        const host = domain.replace(/^\./, '');
        const scheme = row.secure === false ? 'http' : 'https';
        url = `${scheme}://${host}${row.path || '/'}`;
      }
      if (!name || !url || !/^https?:\/\//i.test(url)) continue;
      const cookie = {
        url,
        name,
        value,
        path: String(row.path || '/'),
        secure: Boolean(row.secure),
        httpOnly: Boolean(row.httpOnly),
      };
      if (domain) cookie.domain = domain;
      const exp = Number(row.expirationDate ?? row.expires);
      if (Number.isFinite(exp) && exp > 0) cookie.expirationDate = exp;
      const sameSite = String(row.sameSite || '').toLowerCase();
      if (sameSite === 'lax') cookie.sameSite = 'lax';
      else if (sameSite === 'strict') cookie.sameSite = 'strict';
      else if (sameSite === 'none' || sameSite === 'no_restriction') cookie.sameSite = 'no_restriction';
      results.push(cookie);
    }
    return results;
  }

  // Netscape cookies.txt format: domain \t flag \t path \t secure \t expiry \t name \t value
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = rawLine.split('\t');
    if (parts.length < 7) continue;
    const [domain, _includeSubdomains, cookiePath, secureFlag, expiryStr, name, ...rest] = parts;
    const cleanDomain = String(domain || '').trim();
    const cleanName = String(name || '').trim();
    if (!cleanDomain || !cleanName) continue;
    const secure = String(secureFlag || '').toUpperCase() === 'TRUE';
    const host = cleanDomain.replace(/^\./, '');
    const cookie = {
      url: `${secure ? 'https' : 'http'}://${host}${cookiePath || '/'}`,
      domain: cleanDomain,
      name: cleanName,
      value: rest.join('\t').replace(/\r$/, ''),
      path: cookiePath || '/',
      secure,
      httpOnly: false,
    };
    const exp = Number(expiryStr);
    if (Number.isFinite(exp) && exp > 0) cookie.expirationDate = exp;
    results.push(cookie);
  }
  return results;
}

async function getBrowserCookieStats(partition = BROWSER_PARTITION) {
  const target = getBrowserSession(partition);
  if (!target?.cookies?.get) return { count: 0, domains: [] };
  const cookies = await target.cookies.get({});
  const domainCounts = new Map();
  for (const item of cookies) {
    const host = String(item.domain || '').replace(/^\./, '') || 'unknown';
    domainCounts.set(host, (domainCounts.get(host) || 0) + 1);
  }
  const domains = [...domainCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([domain, count]) => ({ domain, count }));
  return { count: cookies.length, domains };
}

async function clearBrowserCookies(partition = BROWSER_PARTITION) {
  const target = getBrowserSession(partition);
  const before = target?.cookies?.get ? (await target.cookies.get({})).length : 0;
  await target.clearStorageData({ storages: ['cookies'] });
  return { ok: true, cleared: before };
}

async function importBrowserCookies(rawText, partition = BROWSER_PARTITION) {
  const parsed = parseImportedCookies(rawText);
  if (parsed.length === 0) throw new Error('未识别到有效的 Cookie 记录（支持 JSON 数组或 Netscape cookies.txt）');
  const target = getBrowserSession(partition);
  let imported = 0;
  let failed = 0;
  for (const cookie of parsed.slice(0, 2000)) {
    try {
      await target.cookies.set(cookie);
      imported += 1;
    } catch {
      failed += 1;
    }
  }
  const stats = await getBrowserCookieStats(partition);
  return { ok: true, imported, failed, stats };
}

/**
 * Clear cookies, cache and local storage for a Studio browser profile.
 * Does not delete download files on disk.
 */
async function clearBrowserData(partition = BROWSER_PARTITION) {
  const target = getBrowserSession(partition);
  await Promise.all([
    target.clearCache(),
    target.clearStorageData({
      storages: [
        'cookies',
        'filesystem',
        'indexdb',
        'localstorage',
        'shadercache',
        'websql',
        'serviceworkers',
        'cachestorage',
      ],
    }),
  ]);
  localHtmlRoots.clear();
  return { ok: true };
}

module.exports = {
  BROWSER_PARTITION,
  clearBrowserCookies,
  clearBrowserData,
  clearLocalHtmlRoot,
  getBrowserCookieStats,
  getBrowserSession,
  importBrowserCookies,
  installBrowserSessionGuards,
  isAllowedRequest,
  isBrowserPermissionAllowed,
  isManagedBrowserSession,
  listManagedBrowserSessions,
  normalizePartition,
  parseImportedCookies,
};

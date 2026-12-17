/**
 * Optional unpacked & Chrome Web Store extensions for the in-app browser partition.
 * Paths are remembered in settings and reloaded on startup when possible.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { getStudioDatabase } = require('../../../core/studio-db.cjs');
const { managedDataSubdirectory, studioDataDirectory } = require('../../../core/studio-paths.cjs');
const {
  getBrowserSession,
  listManagedBrowserSessions,
} = require('./session.cjs');

const SETTING_KEY = 'studio.browser.extensions';
const EXTENSION_ID_PATTERN = /^[a-p]{32}$/;

function parseChromeExtensionId(input) {
  const raw = String(input || '').trim();
  if (!raw) return '';
  if (EXTENSION_ID_PATTERN.test(raw.toLowerCase())) return raw.toLowerCase();
  try {
    const url = new URL(raw);
    const segments = url.pathname.split('/').filter(Boolean);
    for (let i = segments.length - 1; i >= 0; i -= 1) {
      const seg = segments[i].toLowerCase();
      if (EXTENSION_ID_PATTERN.test(seg)) return seg;
    }
  } catch {
    // Fall through to loose match.
  }
  const match = raw.toLowerCase().match(/\b([a-p]{32})\b/);
  return match ? match[1] : '';
}

/**
 * Pure-Node safe ZIP extractor (supports Store=0 and Deflate=8, prevents Zip Slip).
 * Used to unpack CRX3 ZIP payloads into Studio's managed browser-extensions directory.
 */
function extractZipBufferToDir(buffer, targetDir) {
  // Locate End of Central Directory (EOCD) signature 0x06054b50 from the tail.
  const minPos = Math.max(0, buffer.length - 65557);
  let eocdOffset = -1;
  for (let pos = buffer.length - 22; pos >= minPos; pos -= 1) {
    if (buffer.readUInt32LE(pos) === 0x06054b50) {
      eocdOffset = pos;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error('扩展包不是有效的 ZIP/CRX 归档');

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const centralDirOffset = buffer.readUInt32LE(eocdOffset + 16);
  const root = path.resolve(targetDir);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });

  let offset = centralDirOffset;
  let extracted = 0;
  for (let index = 0; index < totalEntries; index += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) break;
    const compressionMethod = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localHeaderOffset = buffer.readUInt32LE(offset + 42);
    const entryName = buffer.toString('utf8', offset + 46, offset + 46 + nameLen).replace(/\\/g, '/');
    offset += 46 + nameLen + extraLen + commentLen;

    if (!entryName || entryName.startsWith('/') || entryName.includes('\0')) continue;
    const dest = path.resolve(root, entryName);
    if (dest !== root && !dest.startsWith(`${root}${path.sep}`)) {
      throw new Error(`扩展包包含非法路径：${entryName}`);
    }
    if (entryName.endsWith('/')) {
      fs.mkdirSync(dest, { recursive: true });
      continue;
    }
    if (localHeaderOffset + 30 > buffer.length || buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      continue;
    }
    const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buffer.length) continue;
    const compressed = buffer.subarray(dataStart, dataEnd);

    let content;
    if (compressionMethod === 0) {
      content = compressed;
    } else if (compressionMethod === 8) {
      content = zlib.inflateRawSync(compressed);
    } else {
      throw new Error(`不支持的压缩方式：${compressionMethod}`);
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, content);
    extracted += 1;
  }
  return extracted;
}

function stripCrxHeader(rawBuffer) {
  if (!Buffer.isBuffer(rawBuffer) || rawBuffer.length < 16) {
    throw new Error('下载的 CRX 扩展包内容无效');
  }
  // Already raw ZIP?
  if (rawBuffer.readUInt32LE(0) === 0x04034b50) return rawBuffer;
  // CRX magic "Cr24"
  if (rawBuffer.toString('ascii', 0, 4) === 'Cr24') {
    const version = rawBuffer.readUInt32LE(4);
    if (version === 3) {
      const headerSize = rawBuffer.readUInt32LE(8);
      const zipStart = 12 + headerSize;
      if (zipStart < rawBuffer.length) return rawBuffer.subarray(zipStart);
    } else if (version === 2) {
      const pubKeyLen = rawBuffer.readUInt32LE(8);
      const sigLen = rawBuffer.readUInt32LE(12);
      const zipStart = 16 + pubKeyLen + sigLen;
      if (zipStart < rawBuffer.length) return rawBuffer.subarray(zipStart);
    }
  }
  // Fallback: locate first ZIP local file header signature
  const idx = rawBuffer.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  if (idx >= 0) return rawBuffer.subarray(idx);
  throw new Error('无法解析 CRX 扩展包头');
}

const BUILTIN_CHROME_COMPONENT_IDS = new Set([
  'pkedcjkdefgpdelpbcmbmeomcjbeemfm', // Chrome Media Router
  'nmmhkkegccagdldgiimedpiccmgmieda', // Chrome Web Store Payments
  'kmendfapggjehodndflmmgagdbamhnfd', // CryptoTokenExtension
  'mhjfbmdgcfjbbpaeojofohoefgiehjai', // Chrome PDF Viewer
  'neajdppkdcdipfabeoofebfddakdcjhd', // Google Network Speech
  'nkeimhogjdpnpccoofpliimaahmaaome', // Google Hangouts Services
]);

function resolveLocalizedManifestText(dir, manifest, rawValue, fallback = '') {
  const raw = String(rawValue || '').trim();
  const match = raw.match(/^__MSG_(.+)__$/);
  if (!match) return raw || fallback;
  const key = match[1];
  const lowerKey = key.toLowerCase();
  const candidates = [
    manifest?.default_locale,
    'zh_CN',
    'zh',
    'en',
    'en_US',
  ].filter(Boolean);
  // Also discover any available locale directory if none of the defaults matched.
  try {
    const localesDir = path.join(dir, '_locales');
    if (fs.existsSync(localesDir)) {
      for (const entry of fs.readdirSync(localesDir, { withFileTypes: true })) {
        if (entry.isDirectory() && !candidates.includes(entry.name)) candidates.push(entry.name);
      }
    }
  } catch {
    // Ignore unreadable _locales directory.
  }
  for (const locale of candidates) {
    try {
      const msgPath = path.join(dir, '_locales', locale, 'messages.json');
      if (!fs.existsSync(msgPath)) continue;
      const json = JSON.parse(fs.readFileSync(msgPath, 'utf8'));
      let entry = json[key] || json[lowerKey];
      if (!entry && json && typeof json === 'object') {
        const foundKey = Object.keys(json).find((k) => k.toLowerCase() === lowerKey);
        if (foundKey) entry = json[foundKey];
      }
      if (entry?.message) return String(entry.message).trim();
    } catch {
      // Ignore malformed locale file.
    }
  }
  return fallback;
}

function resolveLocalizedManifestName(dir, manifest) {
  return resolveLocalizedManifestText(dir, manifest, manifest?.name, path.basename(dir));
}

function compareExtensionVersions(a, b) {
  const pa = String(a).split(/[^0-9]+/).map((n) => Number(n) || 0);
  const pb = String(b).split(/[^0-9]+/).map((n) => Number(n) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return String(a).localeCompare(String(b));
}

function isPermissionError(error) {
  return error?.code === 'EPERM' || error?.code === 'EACCES';
}

function chromeBrowserUserDataDirs() {
  const home = os.homedir();
  const roots = [];
  if (process.platform === 'darwin') {
    const appSupport = path.join(home, 'Library', 'Application Support');
    roots.push(
      { browser: 'Chrome', dir: path.join(appSupport, 'Google', 'Chrome') },
      { browser: 'Chrome Beta', dir: path.join(appSupport, 'Google', 'Chrome Beta') },
      { browser: 'Chrome Canary', dir: path.join(appSupport, 'Google', 'Chrome Canary') },
      { browser: 'Edge', dir: path.join(appSupport, 'Microsoft Edge') },
      { browser: 'Brave', dir: path.join(appSupport, 'BraveSoftware', 'Brave-Browser') },
      { browser: 'Arc', dir: path.join(appSupport, 'Arc', 'User Data') },
      { browser: 'Vivaldi', dir: path.join(appSupport, 'Vivaldi') },
      { browser: 'Chromium', dir: path.join(appSupport, 'Chromium') },
    );
  } else if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    roots.push(
      { browser: 'Chrome', dir: path.join(localAppData, 'Google', 'Chrome', 'User Data') },
      { browser: 'Chrome Beta', dir: path.join(localAppData, 'Google', 'Chrome Beta', 'User Data') },
      { browser: 'Chrome Canary', dir: path.join(localAppData, 'Google', 'Chrome SxS', 'User Data') },
      { browser: 'Edge', dir: path.join(localAppData, 'Microsoft', 'Edge', 'User Data') },
      { browser: 'Brave', dir: path.join(localAppData, 'BraveSoftware', 'Brave-Browser', 'User Data') },
      { browser: 'Vivaldi', dir: path.join(localAppData, 'Vivaldi', 'User Data') },
    );
  } else {
    roots.push(
      { browser: 'Chrome', dir: path.join(home, '.config', 'google-chrome') },
      { browser: 'Chrome Beta', dir: path.join(home, '.config', 'google-chrome-beta') },
      { browser: 'Chromium', dir: path.join(home, '.config', 'chromium') },
      { browser: 'Edge', dir: path.join(home, '.config', 'microsoft-edge') },
      { browser: 'Brave', dir: path.join(home, '.config', 'BraveSoftware', 'Brave-Browser') },
      { browser: 'Vivaldi', dir: path.join(home, '.config', 'vivaldi') },
    );
  }
  return roots;
}

function defaultChromePickerDirectory() {
  const candidates = chromeBrowserUserDataDirs();
  for (const item of candidates) {
    if (fs.existsSync(item.dir)) return item.dir;
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'Google');
  }
  return os.homedir();
}

function scanExtensionsInsideDir({
  extensionsDir,
  browser,
  profile,
  existingPaths,
  existingIds,
  seenKeys,
  discovered,
  permissionDenied,
}) {
  let extIds;
  try {
    extIds = fs.readdirSync(extensionsDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch (error) {
    if (isPermissionError(error)) {
      permissionDenied.push({ browser, dir: extensionsDir, code: error.code });
    }
    return;
  }
  for (const idDir of extIds) {
    const extId = idDir.name.toLowerCase();
    if (!EXTENSION_ID_PATTERN.test(extId) || BUILTIN_CHROME_COMPONENT_IDS.has(extId)) continue;
    if (seenKeys.has(extId)) continue;
    const extRoot = path.join(extensionsDir, idDir.name);
    let versions;
    try {
      versions = fs.readdirSync(extRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort(compareExtensionVersions)
        .reverse();
    } catch {
      continue;
    }
    for (const ver of versions) {
      const versionDir = path.join(extRoot, ver);
      const manifestPath = path.join(versionDir, 'manifest.json');
      if (!fs.existsSync(manifestPath)) continue;
      try {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        const name = resolveLocalizedManifestName(versionDir, manifest);
        if (!name || name === 'Chrome Media Router') continue;
        const description = resolveLocalizedManifestText(versionDir, manifest, manifest.description, '').slice(0, 180);
        seenKeys.add(extId);
        discovered.push({
          id: extId,
          name,
          description,
          version: String(manifest.version || ver),
          browser,
          profile: profile || 'Default',
          path: versionDir,
          installed: existingPaths.has(versionDir) || existingIds.has(extId),
        });
        break;
      } catch {
        // Skip unreadable manifest.
      }
    }
  }
}

function scanUserDataDir({
  userDataDir,
  browser,
  existingPaths,
  existingIds,
  seenKeys,
  discovered,
  permissionDenied,
}) {
  let entries;
  try {
    entries = fs.readdirSync(userDataDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch (error) {
    if (isPermissionError(error)) {
      permissionDenied.push({ browser, dir: userDataDir, code: error.code });
      // Even when parent scandir is blocked, probe well-known profile subdirs directly.
      for (const fallbackProfile of ['Default', 'Profile 1', 'Profile 2', 'Profile 3', 'Profile 4', 'Profile 5']) {
        const extDir = path.join(userDataDir, fallbackProfile, 'Extensions');
        if (fs.existsSync(extDir)) {
          scanExtensionsInsideDir({
            extensionsDir: extDir,
            browser,
            profile: fallbackProfile,
            existingPaths,
            existingIds,
            seenKeys,
            discovered,
            permissionDenied,
          });
        }
      }
    }
    return;
  }

  // Sort Default first, then Profile 1, Profile 2, ...
  const profileDirs = entries
    .map((d) => d.name)
    .filter((name) => name === 'Default' || /^Profile \d+$/i.test(name) || fs.existsSync(path.join(userDataDir, name, 'Extensions')))
    .sort((a, b) => {
      if (a === 'Default') return -1;
      if (b === 'Default') return 1;
      return a.localeCompare(b, undefined, { numeric: true });
    });

  for (const profileName of profileDirs) {
    const extDir = path.join(userDataDir, profileName, 'Extensions');
    if (!fs.existsSync(extDir)) continue;
    scanExtensionsInsideDir({
      extensionsDir: extDir,
      browser,
      profile: profileName,
      existingPaths,
      existingIds,
      seenKeys,
      discovered,
      permissionDenied,
    });
  }
}

function scanLocalChromeExtensions(options = {}) {
  const entries = readExtensionEntries();
  const existingPaths = new Set(entries.map((row) => row.path));
  const existingIds = new Set(entries.map((row) => String(row.id || '').toLowerCase()).filter(Boolean));
  const discovered = [];
  const seenKeys = new Set();
  const permissionDenied = [];
  const customDir = typeof options?.customDir === 'string' && options.customDir.trim()
    ? path.resolve(options.customDir.trim())
    : '';

  if (customDir) {
    // Support selecting: (1) a single unpacked extension dir with manifest.json,
    // (2) an Extensions/ directory, (3) a Profile directory, or (4) a Chrome User Data root.
    const directManifest = path.join(customDir, 'manifest.json');
    if (fs.existsSync(directManifest)) {
      try {
        const manifest = JSON.parse(fs.readFileSync(directManifest, 'utf8'));
        const name = resolveLocalizedManifestName(customDir, manifest);
        const description = resolveLocalizedManifestText(customDir, manifest, manifest.description, '').slice(0, 180);
        discovered.push({
          id: path.basename(customDir),
          name,
          description,
          version: String(manifest.version || ''),
          browser: '本地目录',
          profile: '',
          path: customDir,
          installed: existingPaths.has(customDir),
        });
      } catch {
        // Ignore invalid manifest.
      }
    } else if (fs.existsSync(path.join(customDir, 'Extensions'))) {
      scanExtensionsInsideDir({
        extensionsDir: path.join(customDir, 'Extensions'),
        browser: '已选配置',
        profile: path.basename(customDir),
        existingPaths,
        existingIds,
        seenKeys,
        discovered,
        permissionDenied,
      });
    } else {
      // Could be Extensions/ itself (has 32-char extension IDs) or a browser User Data root.
      let subdirs = [];
      try {
        subdirs = fs.readdirSync(customDir, { withFileTypes: true }).filter((d) => d.isDirectory());
      } catch (error) {
        if (isPermissionError(error)) permissionDenied.push({ browser: '所选目录', dir: customDir, code: error.code });
      }
      const looksLikeExtensionsFolder = subdirs.some((d) => EXTENSION_ID_PATTERN.test(d.name.toLowerCase()));
      if (looksLikeExtensionsFolder) {
        scanExtensionsInsideDir({
          extensionsDir: customDir,
          browser: 'Chrome / 浏览器',
          profile: path.basename(path.dirname(customDir)),
          existingPaths,
          existingIds,
          seenKeys,
          discovered,
          permissionDenied,
        });
      } else {
        scanUserDataDir({
          userDataDir: customDir,
          browser: path.basename(customDir) || '浏览器',
          existingPaths,
          existingIds,
          seenKeys,
          discovered,
          permissionDenied,
        });
      }
    }
  } else {
    const roots = Array.isArray(options?.roots) ? options.roots : chromeBrowserUserDataDirs();
    for (const source of roots) {
      if (!source?.dir || !fs.existsSync(source.dir)) continue;
      scanUserDataDir({
        userDataDir: source.dir,
        browser: source.browser || 'Chrome',
        existingPaths,
        existingIds,
        seenKeys,
        discovered,
        permissionDenied,
      });
    }
  }

  discovered.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  return {
    ok: true,
    extensions: discovered,
    permissionDenied,
    ...(customDir ? { customDir } : {}),
  };
}

function areExtensionsGloballyEnabled() {
  try {
    const { getBrowserPreferences } = require('./settings.cjs');
    return getBrowserPreferences().extensionsEnabled !== false;
  } catch {
    return true;
  }
}

function normalizeEntries(input) {
  if (!Array.isArray(input)) return [];
  return input
    .filter((row) => row && typeof row === 'object')
    .map((row) => ({
      id: String(row.id || '').slice(0, 120),
      name: String(row.name || '').slice(0, 120),
      path: String(row.path || ''),
      version: String(row.version || '').slice(0, 40),
      enabled: row.enabled !== false,
      updatedAt: Number(row.updatedAt) || Date.now(),
    }))
    .filter((row) => row.path && path.isAbsolute(row.path))
    .slice(0, 30);
}

function readExtensionEntries(db = getStudioDatabase()) {
  return db.getSettingWithRecovery(SETTING_KEY, [], normalizeEntries);
}

function writeExtensionEntries(entries, db = getStudioDatabase()) {
  const next = normalizeEntries(entries);
  db.setSetting(SETTING_KEY, next);
  return next;
}

function projectExtension(ext, entry = {}) {
  return {
    id: ext?.id || entry.id || '',
    name: ext?.name || entry.name || path.basename(entry.path || '') || '扩展',
    version: ext?.version || entry.version || '',
    path: ext?.path || entry.path || '',
    enabled: entry.enabled !== false,
  };
}

function listLoadedExtensions(targetSession) {
  try {
    const sess = targetSession || getBrowserSession();
    return sess.extensions?.getAllExtensions() ?? [];
  } catch {
    return [];
  }
}

function targetExtensionSessions(partition) {
  if (partition) {
    try {
      return [getBrowserSession(partition)];
    } catch {
      return [];
    }
  }
  try {
    return listManagedBrowserSessions();
  } catch {
    try {
      return [getBrowserSession()];
    } catch {
      return [];
    }
  }
}

async function loadExtensionIntoSessions(targetDir, sessions) {
  let primaryExt = null;
  for (const sess of sessions) {
    const extApi = sess?.extensions;
    if (typeof extApi?.loadExtension !== 'function') continue;
    const loaded = listLoadedExtensions(sess);
    const existing = loaded.find((ext) => ext.path === targetDir);
    if (existing) {
      if (!primaryExt) primaryExt = existing;
      continue;
    }
    try {
      const ext = await extApi.loadExtension(targetDir, { allowFileAccess: false });
      if (!primaryExt) primaryExt = ext;
    } catch (error) {
      if (!primaryExt && sess === sessions[0]) throw error;
    }
  }
  return primaryExt;
}

function removeExtensionFromSessions(idOrPath, match, sessions) {
  for (const sess of sessions) {
    const extApi = sess?.extensions;
    if (typeof extApi?.removeExtension !== 'function') continue;
    const loaded = listLoadedExtensions(sess).find((ext) => (
      (idOrPath && (ext.id === idOrPath || ext.path === idOrPath))
      || (match && ((match.id && ext.id === match.id) || (match.path && ext.path === match.path)))
    ));
    if (!loaded) continue;
    try {
      extApi.removeExtension(loaded.id);
    } catch {
      // Best effort.
    }
  }
}

function listBrowserExtensions() {
  const entries = readExtensionEntries();
  const loaded = listLoadedExtensions();
  const byPath = new Map(loaded.map((ext) => [ext.path, ext]));
  const byId = new Map(loaded.map((ext) => [ext.id, ext]));
  const rows = entries.map((entry) => {
    const match = byPath.get(entry.path) || byId.get(entry.id);
    return {
      ...projectExtension(match, entry),
      loaded: Boolean(match),
      path: entry.path,
      enabled: entry.enabled !== false,
    };
  });
  for (const ext of loaded) {
    if (rows.some((row) => row.id === ext.id || row.path === ext.path)) continue;
    rows.push({ ...projectExtension(ext), loaded: true, enabled: true });
  }
  let supported = false;
  try {
    supported = typeof getBrowserSession().extensions?.loadExtension === 'function';
  } catch {
    supported = false;
  }
  return { ok: true, extensions: rows, supported };
}

function stageChromeExtensionIfNeeded(sourceDir) {
  // Detect Chrome/Edge/Brave/Arc extension layout: .../Extensions/<32-char-id>/<version>
  const parentName = path.basename(path.dirname(sourceDir)).toLowerCase();
  const grandParentName = path.basename(path.dirname(path.dirname(sourceDir)));
  if (!EXTENSION_ID_PATTERN.test(parentName) || grandParentName !== 'Extensions') {
    return { target: sourceDir, chromeId: '' };
  }
  const baseDir = managedDataSubdirectory(studioDataDirectory(), ['data', 'browser-extensions'], { create: true });
  const destDir = path.join(baseDir, parentName);
  if (path.resolve(sourceDir) === path.resolve(destDir)) {
    return { target: destDir, chromeId: parentName };
  }
  fs.rmSync(destDir, { recursive: true, force: true });
  fs.cpSync(sourceDir, destDir, { recursive: true });
  return { target: destDir, chromeId: parentName };
}

async function loadBrowserExtension(extensionPath) {
  const requested = path.resolve(String(extensionPath || ''));
  if (!requested || !path.isAbsolute(requested)) throw new Error('需要扩展目录的绝对路径');
  if (!fs.existsSync(requested) || !fs.statSync(requested).isDirectory()) {
    throw new Error('扩展目录不存在');
  }
  const requestedManifest = path.join(requested, 'manifest.json');
  if (!fs.existsSync(requestedManifest)) throw new Error('目录中没有 manifest.json');
  const { target } = stageChromeExtensionIfNeeded(requested);
  const manifestPath = path.join(target, 'manifest.json');
  const extensions = getBrowserSession().extensions;
  if (typeof extensions?.loadExtension !== 'function') {
    throw new Error('当前运行环境不支持加载浏览器扩展');
  }
  let manifestName = path.basename(target);
  let manifestVersion = '';
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifestName = resolveLocalizedManifestName(target, manifest);
    manifestVersion = String(manifest.version || '');
  } catch {
    // Let Electron validate manifest.json.
  }
  const ext = areExtensionsGloballyEnabled()
    ? (await loadExtensionIntoSessions(target, targetExtensionSessions()))
      || { id: '', name: manifestName, version: manifestVersion, path: target }
    : { id: '', name: manifestName, version: manifestVersion, path: target };
  const entries = readExtensionEntries().filter((row) => row.path !== target && (!ext.id || row.id !== ext.id));
  entries.unshift({
    id: ext.id || '',
    name: ext.name || manifestName,
    path: target,
    version: ext.version || manifestVersion,
    enabled: true,
    updatedAt: Date.now(),
  });
  writeExtensionEntries(entries);
  return { ok: true, extension: projectExtension(ext, entries[0]), ...listBrowserExtensions() };
}

async function installChromeWebStoreExtension(input) {
  const id = parseChromeExtensionId(input);
  if (!id) throw new Error('请输入有效的 Chrome 应用商店链接或 32 位扩展 ID');
  const chromeVersion = process.versions?.chrome || '132.0.0.0';
  const url = `https://clients2.google.com/service/update2/crx?response=redirect&prodversion=${encodeURIComponent(chromeVersion)}&acceptformat=crx2,crx3&x=id%3D${encodeURIComponent(id)}%26uc`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25_000);
  let rawBuffer;
  try {
    const response = await fetch(url, { redirect: 'follow', signal: controller.signal });
    if (!response.ok) {
      throw new Error(`下载扩展失败（HTTP ${response.status}），请确认扩展 ID 正确或网络可访问 Chrome 商店`);
    }
    rawBuffer = Buffer.from(await response.arrayBuffer());
  } catch (error) {
    if (error?.name === 'AbortError') throw new Error('下载 Chrome 扩展超时，请检查网络连接或代理设置');
    throw error;
  } finally {
    clearTimeout(timeout);
  }
  const zipBuffer = stripCrxHeader(rawBuffer);
  const baseDir = managedDataSubdirectory(studioDataDirectory(), ['data', 'browser-extensions'], { create: true });
  const targetDir = path.join(baseDir, id);
  fs.rmSync(targetDir, { recursive: true, force: true });
  extractZipBufferToDir(zipBuffer, targetDir);
  if (!fs.existsSync(path.join(targetDir, 'manifest.json'))) {
    fs.rmSync(targetDir, { recursive: true, force: true });
    throw new Error('解压后的扩展包缺少 manifest.json');
  }
  return loadBrowserExtension(targetDir);
}

async function toggleBrowserExtension(idOrPath, enabled) {
  const key = String(idOrPath || '');
  const want = Boolean(enabled);
  const entries = readExtensionEntries();
  const match = entries.find((row) => row.id === key || row.path === key);
  if (!match) throw new Error('找不到该扩展');
  match.enabled = want;
  match.updatedAt = Date.now();
  const sessions = targetExtensionSessions();
  if (want && areExtensionsGloballyEnabled()) {
    if (match.path && fs.existsSync(match.path)) {
      const ext = await loadExtensionIntoSessions(match.path, sessions);
      if (ext) {
        match.id = ext.id || match.id;
        match.name = ext.name || match.name;
        match.version = ext.version || match.version;
      }
    }
  } else {
    removeExtensionFromSessions(key, match, sessions);
  }
  writeExtensionEntries(entries);
  return { ok: true, ...listBrowserExtensions() };
}

async function setBrowserExtensionsEnabled(enabled) {
  const want = Boolean(enabled);
  if (!want) {
    for (const sess of targetExtensionSessions()) {
      const extApi = sess?.extensions;
      for (const loaded of listLoadedExtensions(sess)) {
        try {
          extApi?.removeExtension?.(loaded.id);
        } catch {
          // Best effort.
        }
      }
    }
    return { ok: true, ...listBrowserExtensions() };
  }
  await restoreBrowserExtensions({ forceEnabled: true });
  return { ok: true, ...listBrowserExtensions() };
}

function removeBrowserExtension(idOrPath) {
  const key = String(idOrPath || '');
  const entries = readExtensionEntries();
  const match = entries.find((row) => row.id === key || row.path === key);
  removeExtensionFromSessions(key, match, targetExtensionSessions());
  const next = entries.filter((row) => {
    if (key && (row.id === key || row.path === key)) return false;
    if (match) {
      if (match.id && row.id === match.id) return false;
      if (match.path && row.path === match.path) return false;
    }
    return true;
  });
  writeExtensionEntries(next);
  return { ok: true, ...listBrowserExtensions() };
}

async function restoreBrowserExtensions({ forceEnabled = false, partition } = {}) {
  if (!forceEnabled && !areExtensionsGloballyEnabled()) return { ok: true, restored: 0 };
  const allEntries = readExtensionEntries();
  const sessions = targetExtensionSessions(partition);
  if (sessions.length === 0) return { ok: true, restored: 0 };
  let restored = 0;
  let dirty = false;
  for (const entry of allEntries) {
    if (entry.enabled === false) continue;
    if (!entry.path || !fs.existsSync(entry.path)) continue;
    for (const sess of sessions) {
      const extApi = sess?.extensions;
      if (typeof extApi?.loadExtension !== 'function') continue;
      try {
        const already = listLoadedExtensions(sess).some((ext) => ext.path === entry.path || (entry.id && ext.id === entry.id));
        if (already) continue;
        const ext = await extApi.loadExtension(entry.path, { allowFileAccess: false });
        if (ext.id && ext.id !== entry.id) { entry.id = ext.id; dirty = true; }
        if (ext.name && ext.name !== entry.name) { entry.name = ext.name; dirty = true; }
        if (ext.version && ext.version !== entry.version) { entry.version = ext.version; dirty = true; }
        restored += 1;
      } catch {
        // Skip broken paths; keep entry for the user to remove.
      }
    }
  }
  if (dirty) writeExtensionEntries(allEntries);
  return { ok: true, restored };
}

module.exports = {
  compareExtensionVersions,
  defaultChromePickerDirectory,
  extractZipBufferToDir,
  installChromeWebStoreExtension,
  listBrowserExtensions,
  loadBrowserExtension,
  parseChromeExtensionId,
  removeBrowserExtension,
  restoreBrowserExtensions,
  scanLocalChromeExtensions,
  setBrowserExtensionsEnabled,
  stripCrxHeader,
  toggleBrowserExtension,
};

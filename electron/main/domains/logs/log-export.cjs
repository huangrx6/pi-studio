/**
 * Bounded, second-pass redacted diagnostic bundle builder & exporter.
 *
 * Enforces `min(last 3 local days, 2,000 entries)`, runs `redactExportValue`
 * across the entire exported payload, never includes raw filesystem paths or
 * credentials, and stays fail-closed (skeleton-only entries) whenever the
 * secret redaction cache is not ready.
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { redactExportValue } = require('./log-redaction.cjs');
const { formatLocalDate } = require('./app-logger.cjs');
const { getCachedSecretValues } = require('../secrets/secret-vault.cjs');

const EXPORT_MAX_DAYS = 3;
const EXPORT_MAX_ENTRIES = 2_000;
const EXPORT_PAGE_SIZE = 500;
const EXPORT_SCHEMA_VERSION = 1;

async function collectBoundedEntries(logger, {
  maxDays = EXPORT_MAX_DAYS,
  maxEntries = EXPORT_MAX_ENTRIES,
  pageSize = EXPORT_PAGE_SIZE,
} = {}) {
  const entries = [];
  let cursor = null;
  let truncated = false;
  let secretCacheState = logger.stats().secretCacheState;

  while (entries.length < maxEntries) {
    const remaining = maxEntries - entries.length;
    const limit = Math.min(pageSize, remaining);
    const page = await logger.queryLogs({
      days: maxDays,
      limit,
      ...(cursor ? { cursor } : {}),
    });
    secretCacheState = page.secretCacheState || secretCacheState;
    if (Array.isArray(page.items) && page.items.length > 0) {
      entries.push(...page.items);
    }
    if (!page.nextCursor) break;
    if (entries.length >= maxEntries) {
      truncated = true;
      break;
    }
    if (page.truncatedByScanLimit && page.items.length === 0) {
      truncated = true;
      break;
    }
    cursor = page.nextCursor;
  }

  return { entries, truncated, secretCacheState };
}

async function buildDiagnosticBundle({
  logger,
  appVersion = 'unknown',
  platform = process.platform,
  arch = process.arch,
  nodeVersion = process.versions?.node || '',
  electronVersion = process.versions?.electron || '',
  now = Date.now,
  timeZone,
  maxDays = EXPORT_MAX_DAYS,
  maxEntries = EXPORT_MAX_ENTRIES,
  getSecretValues = getCachedSecretValues,
  homeMatchers,
} = {}) {
  const { entries, truncated, secretCacheState } = await collectBoundedEntries(logger, {
    maxDays,
    maxEntries,
  });

  let errorCount = 0;
  let warnCount = 0;
  let infoCount = 0;
  let debugCount = 0;
  let fatalCount = 0;
  for (const entry of entries) {
    if (entry.level === 'error') errorCount += 1;
    else if (entry.level === 'warn') warnCount += 1;
    else if (entry.level === 'info') infoCount += 1;
    else if (entry.level === 'debug') debugCount += 1;
    if (entry.fatal) fatalCount += 1;
  }

  const settings = logger.getSettings();
  const stats = logger.stats();
  const generatedAtMs = now();
  const rawBundle = {
    schemaVersion: EXPORT_SCHEMA_VERSION,
    generatedAt: new Date(generatedAtMs).toISOString(),
    environment: {
      appVersion: String(appVersion || 'unknown'),
      platform: String(platform || ''),
      arch: String(arch || ''),
      electronVersion: String(electronVersion || ''),
      nodeVersion: String(nodeVersion || ''),
    },
    logging: {
      level: settings.level,
      retentionDays: settings.retentionDays,
      maxTotalMb: settings.maxTotalMb,
      dailyQuotaReached: Boolean(stats.dailyQuotaReached),
      secretCacheState,
    },
    summary: {
      entryCount: entries.length,
      daysIncluded: maxDays,
      maxEntries,
      truncated,
      errorCount,
      warnCount,
      infoCount,
      debugCount,
      fatalCount,
    },
    entries,
  };

  let secretValues = [];
  if (secretCacheState === 'ready') {
    try {
      secretValues = getSecretValues() || [];
    } catch {
      secretValues = [];
    }
  }
  const safeBundle = redactExportValue(rawBundle, {
    secretValues,
    ...(homeMatchers ? { homeMatchers } : {}),
  });

  const content = `${JSON.stringify(safeBundle, null, 2)}\n`;
  const estimatedBytes = Buffer.byteLength(content, 'utf8');
  const defaultFilename = `pi-studio-diagnostics-${formatLocalDate(generatedAtMs, timeZone)}.json`;

  const preview = {
    defaultFilename,
    entryCount: entries.length,
    daysIncluded: maxDays,
    maxEntries,
    estimatedBytes,
    truncated,
    secretCacheState,
    errorCount,
    warnCount,
    fatalCount,
    sections: [
      '应用版本与运行环境（不含本地路径与凭据）',
      `最近 ${maxDays} 天内最多 ${maxEntries} 条已脱敏日志（实际 ${entries.length} 条）`,
      '日志策略与配额状态摘要',
    ],
  };

  return { preview, content, estimatedBytes };
}

async function writeDiagnosticBundleFile(filePath, content) {
  const dir = path.dirname(filePath);
  const tmpPath = path.join(dir, `.pi-studio-diag-${process.pid}-${Date.now()}.tmp`);
  await fsp.writeFile(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
  if (process.platform !== 'win32') {
    try { await fsp.chmod(tmpPath, 0o600); } catch { /* best effort */ }
  }
  try {
    await fsp.rename(tmpPath, filePath);
  } catch (error) {
    try { fs.unlinkSync(tmpPath); } catch { /* best effort */ }
    throw error;
  }
  return Buffer.byteLength(content, 'utf8');
}

module.exports = {
  EXPORT_MAX_DAYS,
  EXPORT_MAX_ENTRIES,
  EXPORT_PAGE_SIZE,
  EXPORT_SCHEMA_VERSION,
  buildDiagnosticBundle,
  writeDiagnosticBundleFile,
};

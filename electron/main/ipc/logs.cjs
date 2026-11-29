/**
 * Main-process IPC handlers for untrusted renderer error reporting,
 * read-only second-pass-redacted log queries, settings/cleanup management,
 * live log push events, and bounded diagnostic bundle export.
 */

const fs = require('node:fs');
const path = require('node:path');
const {
  BrowserWindow: DefaultBrowserWindow,
  app: defaultApp,
  dialog: defaultDialog,
  ipcMain: defaultIpcMain,
  shell: defaultShell,
} = require('electron');
const {
  LOG_LEVELS,
  LOG_SCOPES,
  MAX_CTX_VALUE_BYTES,
  truncateUtf8,
} = require('../core/log-redaction.cjs');
const { createRendererLogIntake } = require('../core/renderer-log-intake.cjs');
const { logsDirectory } = require('../core/studio-paths.cjs');
const {
  LOG_FILE_PATTERN,
  getAppLogger,
} = require('../services/app-logger.cjs');
const {
  buildDiagnosticBundle,
  writeDiagnosticBundleFile,
} = require('../services/log-export.cjs');

const MAX_QUERY_DAYS = 30;
const DEFAULT_QUERY_DAYS = 1;
const MAX_QUERY_LIMIT = 500;
const DEFAULT_QUERY_LIMIT = 200;
const MAX_QUERY_STRING_BYTES = 256;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const LEVEL_SET = new Set(LOG_LEVELS);
const SCOPE_SET = new Set(LOG_SCOPES);

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function sanitizeFilterString(value, maxBytes = MAX_CTX_VALUE_BYTES) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  return truncateUtf8(trimmed, maxBytes);
}

function normalizeQueryParams(raw) {
  if (!isPlainObject(raw)) {
    return { ok: true, params: { days: DEFAULT_QUERY_DAYS, limit: DEFAULT_QUERY_LIMIT } };
  }

  const limitNum = Number(raw.limit);
  const limit = Number.isFinite(limitNum) && limitNum > 0
    ? Math.max(1, Math.min(MAX_QUERY_LIMIT, Math.trunc(limitNum)))
    : DEFAULT_QUERY_LIMIT;

  const daysNum = raw.days === undefined ? DEFAULT_QUERY_DAYS : Number(raw.days);
  const days = Number.isFinite(daysNum) && daysNum > 0
    ? Math.max(1, Math.min(MAX_QUERY_DAYS, Math.trunc(daysNum)))
    : DEFAULT_QUERY_DAYS;

  const fromDate = typeof raw.fromDate === 'string' && DATE_PATTERN.test(raw.fromDate)
    ? raw.fromDate
    : undefined;
  const toDate = typeof raw.toDate === 'string' && DATE_PATTERN.test(raw.toDate)
    ? raw.toDate
    : undefined;

  let levels;
  if (Array.isArray(raw.levels)) {
    const valid = raw.levels.filter((level) => typeof level === 'string' && LEVEL_SET.has(level));
    if (valid.length > 0) levels = [...new Set(valid)];
  }

  let scopes;
  if (Array.isArray(raw.scopes)) {
    const valid = raw.scopes.filter((scope) => typeof scope === 'string' && SCOPE_SET.has(scope));
    if (valid.length > 0) scopes = [...new Set(valid)];
  }

  let cursor;
  if (raw.cursor !== undefined && raw.cursor !== null) {
    if (!isPlainObject(raw.cursor)) {
      return { ok: false, reason: 'invalid_cursor' };
    }
    const file = typeof raw.cursor.file === 'string' ? raw.cursor.file : '';
    const offset = Number(raw.cursor.offset);
    if (!LOG_FILE_PATTERN.test(file) || !Number.isFinite(offset) || offset < 0) {
      return { ok: false, reason: 'invalid_cursor' };
    }
    cursor = { file, offset: Math.trunc(offset) };
  }

  const sessionId = sanitizeFilterString(raw.sessionId);
  const serverName = sanitizeFilterString(raw.serverName);
  const pluginId = sanitizeFilterString(raw.pluginId);
  const query = sanitizeFilterString(raw.query, MAX_QUERY_STRING_BYTES);

  return {
    ok: true,
    params: {
      days,
      limit,
      ...(fromDate ? { fromDate } : {}),
      ...(toDate ? { toDate } : {}),
      ...(levels ? { levels } : {}),
      ...(scopes ? { scopes } : {}),
      ...(sessionId ? { sessionId } : {}),
      ...(serverName ? { serverName } : {}),
      ...(pluginId ? { pluginId } : {}),
      ...(query ? { query } : {}),
      ...(cursor ? { cursor } : {}),
    },
  };
}

function normalizeSettingsPatch(raw) {
  if (!isPlainObject(raw)) return {};
  const patch = {};
  if (raw.retentionDays !== undefined) patch.retentionDays = raw.retentionDays;
  if (raw.maxTotalMb !== undefined) patch.maxTotalMb = raw.maxTotalMb;
  if (raw.debugEnabled !== undefined) patch.debugEnabled = Boolean(raw.debugEnabled);
  return patch;
}

function buildStatusSummary(logger) {
  const stats = logger.stats();
  const settings = logger.getSettings();
  return {
    secretCacheState: stats.secretCacheState,
    unreadErrorCount: stats.unreadErrorCount,
    dailyQuotaReached: stats.dailyQuotaReached,
    level: settings.level,
    debugUntil: settings.debugUntil,
    retentionDays: settings.retentionDays,
    maxTotalMb: settings.maxTotalMb,
  };
}

function createLogsIpcHandlers({
  getLogger = getAppLogger,
  intake,
  getLogsDir = logsDirectory,
  app = defaultApp,
  dialog = defaultDialog,
  shell = defaultShell,
  BrowserWindow = DefaultBrowserWindow,
  exportOptions = {},
} = {}) {
  const reportIntake = intake || createRendererLogIntake({ getLogger });

  function broadcastEvent(payload) {
    try {
      if (!BrowserWindow || typeof BrowserWindow.getAllWindows !== 'function') return;
      for (const win of BrowserWindow.getAllWindows()) {
        if (win && !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()) {
          win.webContents.send('pi:logs-event', payload);
        }
      }
    } catch {
      // Broadcast failure must never disrupt logger writes.
    }
  }

  function handleReport(event, payload) {
    try {
      const senderId = event?.sender?.id;
      const senderFrameUrl = event?.senderFrame?.url;
      return reportIntake.ingest(payload, { senderId, senderFrameUrl });
    } catch {
      // Never throw back to renderer so a failed report can never trigger a recursive report loop.
      return { accepted: false, reason: 'internal_error' };
    }
  }

  async function handleQuery(_event, rawParams) {
    const logger = getLogger();
    const normalized = normalizeQueryParams(rawParams);
    if (!normalized.ok) {
      return {
        items: [],
        nextCursor: null,
        truncatedByScanLimit: false,
        scannedBytes: 0,
        scannedLines: 0,
        secretCacheState: logger.stats().secretCacheState,
      };
    }
    const result = await logger.queryLogs(normalized.params);
    return {
      items: result.items,
      nextCursor: result.nextCursor,
      truncatedByScanLimit: result.truncatedByScanLimit,
      scannedBytes: result.scannedBytes,
      scannedLines: result.scannedLines,
      secretCacheState: result.secretCacheState,
    };
  }

  function handleStatus() {
    return buildStatusSummary(getLogger());
  }

  async function handleSaveSettings(_event, rawPatch) {
    const logger = getLogger();
    const patch = normalizeSettingsPatch(rawPatch);
    logger.saveSettings(patch);
    await logger.pruneLogs().catch(() => {});
    const status = buildStatusSummary(logger);
    broadcastEvent({ kind: 'status', status });
    return status;
  }

  async function handleClear(_event, rawOptions) {
    const logger = getLogger();
    const keepToday = isPlainObject(rawOptions) ? rawOptions.keepToday === true : false;
    const summary = await logger.clearLogs({ keepToday });
    const status = buildStatusSummary(logger);
    broadcastEvent({ kind: 'status', status });
    return { ...summary, status };
  }

  function handleMarkRead() {
    const logger = getLogger();
    logger.markErrorsRead();
    const status = buildStatusSummary(logger);
    broadcastEvent({ kind: 'status', status });
    return status;
  }

  async function handleOpenDir() {
    const dir = getLogsDir();
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const message = await shell.openPath(dir);
    if (message) throw new Error(message);
    return { ok: true };
  }

  async function handleExportPreview() {
    const logger = getLogger();
    const { preview } = await buildDiagnosticBundle({
      logger,
      appVersion: typeof app?.getVersion === 'function' ? app.getVersion() : 'unknown',
      ...exportOptions,
    });
    return preview;
  }

  async function handleExport(event) {
    const logger = getLogger();
    const { preview, content } = await buildDiagnosticBundle({
      logger,
      appVersion: typeof app?.getVersion === 'function' ? app.getVersion() : 'unknown',
      ...exportOptions,
    });
    const parentWindow = BrowserWindow && typeof BrowserWindow.fromWebContents === 'function' && event?.sender
      ? BrowserWindow.fromWebContents(event.sender)
      : undefined;
    const defaultDir = typeof app?.getPath === 'function'
      ? (app.getPath('downloads') || app.getPath('desktop') || '')
      : '';
    const defaultPath = defaultDir
      ? path.join(defaultDir, preview.defaultFilename)
      : preview.defaultFilename;
    const dialogResult = await dialog.showSaveDialog(parentWindow || undefined, {
      title: '导出诊断日志包',
      defaultPath,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (dialogResult.canceled || !dialogResult.filePath) {
      return { saved: false, canceled: true, bytes: 0, entryCount: preview.entryCount };
    }
    const bytes = await writeDiagnosticBundleFile(dialogResult.filePath, content);
    return {
      saved: true,
      canceled: false,
      bytes,
      entryCount: preview.entryCount,
      filename: path.basename(dialogResult.filePath),
    };
  }

  function attachLivePush() {
    const logger = getLogger();
    if (typeof logger.subscribe !== 'function') return () => {};
    return logger.subscribe((record) => {
      const status = buildStatusSummary(logger);
      broadcastEvent({ kind: 'entry', record, status });
    });
  }

  return {
    intake: reportIntake,
    attachLivePush,
    handleReport,
    handleQuery,
    handleStatus,
    handleSaveSettings,
    handleClear,
    handleMarkRead,
    handleOpenDir,
    handleExportPreview,
    handleExport,
  };
}

function registerLogsIpc({
  ipcMain = defaultIpcMain,
  getLogger = getAppLogger,
  intake,
  getLogsDir = logsDirectory,
  app = defaultApp,
  dialog = defaultDialog,
  shell = defaultShell,
  BrowserWindow = DefaultBrowserWindow,
  exportOptions,
} = {}) {
  const handlers = createLogsIpcHandlers({
    getLogger,
    intake,
    getLogsDir,
    app,
    dialog,
    shell,
    BrowserWindow,
    exportOptions,
  });
  ipcMain.handle('pi:logs-report', handlers.handleReport);
  ipcMain.handle('pi:logs-query', handlers.handleQuery);
  ipcMain.handle('pi:logs-status', handlers.handleStatus);
  ipcMain.handle('pi:logs-settings-save', handlers.handleSaveSettings);
  ipcMain.handle('pi:logs-clear', handlers.handleClear);
  ipcMain.handle('pi:logs-mark-read', handlers.handleMarkRead);
  ipcMain.handle('pi:logs-open-dir', handlers.handleOpenDir);
  ipcMain.handle('pi:logs-export-preview', handlers.handleExportPreview);
  ipcMain.handle('pi:logs-export', handlers.handleExport);
  handlers.detachLivePush = handlers.attachLivePush();
  return handlers;
}

module.exports = {
  DEFAULT_QUERY_DAYS,
  DEFAULT_QUERY_LIMIT,
  MAX_QUERY_DAYS,
  MAX_QUERY_LIMIT,
  MAX_QUERY_STRING_BYTES,
  createLogsIpcHandlers,
  normalizeQueryParams,
  registerLogsIpc,
};

/**
 * Read-only token usage analytics & Request Events IPC for the Settings pages.
 */

const fs = require('node:fs');
const { dialog, ipcMain } = require('electron');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { getWindow } = require('../../core/state.cjs');
const { usageAnalyticsSnapshot, usageModelMix } = require('./usage-analytics.cjs');
const {
  listRequestEventFilterOptions,
  listTurnRequests,
  queryRequestEventsPage,
  readConversationMetricsSummary,
  readRequestEventDetail,
  readUsageCurrencySettings,
  recalculateModelCosts,
  saveUsageCurrencySettings,
  serializeRequestEventsExport,
} = require('./request-events.cjs');
const { rebuildStudioModels } = require('../models/studio-models.cjs');

function registerUsageIpc() {
  ipcMain.handle('pi:usage-summary', async (_event, payload = {}) => (
    usageAnalyticsSnapshot({
      days: payload?.days,
      workspace: payload?.workspace,
      includeRemoved: payload?.includeRemoved !== false,
      now: Date.now(),
    })
  ));

  ipcMain.handle('pi:usage-models', async (_event, payload = {}) => (
    usageModelMix({
      all: payload?.all === true,
      sinceDay: payload?.sinceDay,
      untilDay: payload?.untilDay,
      days: payload?.days,
      workspace: payload?.workspace,
      includeRemoved: payload?.includeRemoved !== false,
      now: Date.now(),
    })
  ));

  ipcMain.handle('pi:usage-currency-settings', async () => (
    readUsageCurrencySettings(getStudioDatabase())
  ));

  ipcMain.handle('pi:usage-currency-save', async (_event, payload = {}) => {
    const saved = saveUsageCurrencySettings(getStudioDatabase(), {
      displayCurrency: payload?.displayCurrency,
      usdToCnyRate: payload?.usdToCnyRate,
    });
    if (payload?.usdToCnyRate !== undefined) {
      await rebuildStudioModels().catch(() => {});
    }
    return saved;
  });

  ipcMain.handle('pi:usage-request-events', async (_event, payload = {}) => (
    queryRequestEventsPage(payload)
  ));

  ipcMain.handle('pi:usage-request-event-detail', async (_event, payload = {}) => (
    readRequestEventDetail({
      requestId: payload?.requestId,
      includeTrace: payload?.includeTrace === true,
    })
  ));

  ipcMain.handle('pi:usage-request-event-filters', async (_event, payload = {}) => (
    listRequestEventFilterOptions(payload)
  ));

  ipcMain.handle('pi:usage-turn-requests', async (_event, payload = {}) => (
    listTurnRequests(payload)
  ));

  ipcMain.handle('pi:usage-session-metrics', async (_event, payload = {}) => (
    readConversationMetricsSummary(payload)
  ));

  ipcMain.handle('pi:usage-recalculate-model-cost', async (_event, payload = {}) => (
    recalculateModelCosts({
      providerId: payload?.providerId,
      modelId: payload?.modelId,
      onlyUnpriced: payload?.onlyUnpriced !== false,
    })
  ));

  ipcMain.handle('pi:usage-request-events-export', async (_event, payload = {}) => {
    const format = payload?.format === 'json' ? 'json' : 'csv';
    const filter = payload?.filter && typeof payload.filter === 'object' ? payload.filter : {};
    const collected = [];
    let cursor = null;
    for (let page = 0; page < 25; page += 1) {
      const batch = queryRequestEventsPage({ ...filter, cursor, limit: 200 });
      collected.push(...batch.items);
      if (!batch.nextCursor || collected.length >= 5_000) break;
      cursor = batch.nextCursor;
    }
    const stamp = new Date().toISOString().slice(0, 10);
    const parent = getWindow();
    const saveResult = await dialog.showSaveDialog(parent && !parent.isDestroyed() ? parent : undefined, {
      title: '导出请求事件',
      defaultPath: `pi-studio-request-events-${stamp}.${format}`,
      filters: format === 'json'
        ? [{ name: 'JSON', extensions: ['json'] }]
        : [{ name: 'CSV', extensions: ['csv'] }],
    });
    if (saveResult.canceled || !saveResult.filePath) {
      return { canceled: true, count: 0 };
    }
    const content = serializeRequestEventsExport(collected, format);
    fs.writeFileSync(saveResult.filePath, content, 'utf8');
    return { canceled: false, path: saveResult.filePath, count: collected.length };
  });
}

module.exports = { registerUsageIpc };

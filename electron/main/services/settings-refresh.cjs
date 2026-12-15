const { webContents } = require('electron');
const { refreshExtensionRuntime } = require('../runtime/durable-runtime.cjs');
const { settingsSnapshot } = require('./settings.cjs');

function runtimeRefresh(reason, status = 'ready', message = '配置已热更新') {
  return {
    status,
    revision: Date.now(),
    reason,
    appliedSessions: 0,
    pendingSessions: 0,
    failedSessions: 0,
    background: false,
    message,
    errors: [],
    at: Date.now(),
  };
}

function notifyExtensionsChanged() {
  for (const target of webContents.getAllWebContents()) {
    if (!target.isDestroyed()) target.send('pi:extensions-changed');
  }
}

async function settingsWithRuntime(cwd, reason, { notify = false } = {}) {
  try {
    await refreshExtensionRuntime(cwd);
    if (notify) notifyExtensionsChanged();
    return {
      ...await settingsSnapshot(cwd),
      runtimeRefresh: runtimeRefresh(reason),
    };
  } catch (error) {
    return {
      ...await settingsSnapshot(cwd),
      runtimeRefresh: {
        ...runtimeRefresh(reason, 'error', '运行时刷新失败'),
        errors: [error instanceof Error ? error.message : String(error)],
      },
    };
  }
}

module.exports = { notifyExtensionsChanged, runtimeRefresh, settingsWithRuntime };

/**
 * 系统健康巡检：低开销监控磁盘剩余空间与后台浏览器标签负载。
 */

const fs = require('node:fs/promises');

const DISK_CHECK_INITIAL_DELAY_MS = 25_000;
const DISK_CHECK_INTERVAL_MS = 30 * 60 * 1000;
const BYTES_PER_GB = 1024 * 1024 * 1024;

function createNotificationHealthMonitor({
  getTargetPath,
  getPreferences,
  dispatch,
  statfs = fs.statfs,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
} = {}) {
  let initialTimer = null;
  let periodicTimer = null;
  let state = {
    diskFreeGb: null,
    diskTotalGb: null,
    diskCheckedAt: 0,
    hiddenBrowserTabs: 0,
    totalBrowserTabs: 0,
    browserMemorySaverEnabled: false,
  };

  async function checkDiskSpace() {
    if (typeof statfs !== 'function' || typeof getTargetPath !== 'function') return state;
    const targetPath = getTargetPath();
    if (!targetPath) return state;
    try {
      const stats = await statfs(targetPath);
      const bsize = Number(stats.bsize || 0);
      const bavail = Number(stats.bavail || 0);
      const blocks = Number(stats.blocks || 0);
      if (bsize > 0 && blocks > 0) {
        const freeGb = Math.round(((bavail * bsize) / BYTES_PER_GB) * 10) / 10;
        const totalGb = Math.round(((blocks * bsize) / BYTES_PER_GB) * 10) / 10;
        state = {
          ...state,
          diskFreeGb: freeGb,
          diskTotalGb: totalGb,
          diskCheckedAt: Date.now(),
        };
        const prefs = getPreferences?.();
        const threshold = Number(prefs?.lowDiskThresholdGb || 5);
        if (prefs?.enabled && prefs?.lowDiskSpace && freeGb < threshold) {
          dispatch?.({
            category: 'disk-space',
            dedupeKey: 'health:disk-space',
            title: `磁盘剩余空间仅 ${freeGb} GB`,
            body: `低于 ${threshold} GB 警戒线，建议前往「存储空间」清理旧工作树、附件或缓存。`,
            route: { kind: 'settings', tab: 'storage' },
          });
        }
      }
    } catch {
      // Ignore statfs errors on unsupported filesystems.
    }
    return state;
  }

  function reportBrowserTabsState(report = {}) {
    const totalTabs = Math.max(0, Number(report.totalTabs || 0));
    const hiddenLoadedTabs = Math.max(0, Number(report.hiddenLoadedTabs || 0));
    const memorySaverEnabled = Boolean(report.memorySaverEnabled);
    state = {
      ...state,
      totalBrowserTabs: totalTabs,
      hiddenBrowserTabs: hiddenLoadedTabs,
      browserMemorySaverEnabled: memorySaverEnabled,
    };
    const prefs = getPreferences?.();
    const threshold = Number(prefs?.hiddenBrowserTabsThreshold || 8);
    if (
      prefs?.enabled
      && prefs?.hiddenBrowserTabs
      && !memorySaverEnabled
      && hiddenLoadedTabs >= threshold
    ) {
      dispatch?.({
        category: 'browser-tabs',
        dedupeKey: 'health:browser-tabs',
        title: `有 ${hiddenLoadedTabs} 个后台浏览器标签页保持加载`,
        body: '建议在浏览器设置中开启「内存节省」，自动休眠闲置标签页以释放内存。',
        route: { kind: 'settings', tab: 'browser' },
      });
    }
    return state;
  }

  function start() {
    if (initialTimer || periodicTimer) return;
    initialTimer = setTimer(() => {
      initialTimer = null;
      void checkDiskSpace();
      periodicTimer = setIntervalFn(() => {
        void checkDiskSpace();
      }, DISK_CHECK_INTERVAL_MS);
      periodicTimer?.unref?.();
    }, DISK_CHECK_INITIAL_DELAY_MS);
    initialTimer?.unref?.();
  }

  function stop() {
    if (initialTimer) {
      clearTimer(initialTimer);
      initialTimer = null;
    }
    if (periodicTimer) {
      clearIntervalFn(periodicTimer);
      periodicTimer = null;
    }
  }

  function getHealthSummary() {
    return { ...state };
  }

  return {
    start,
    stop,
    checkDiskSpace,
    reportBrowserTabsState,
    getHealthSummary,
  };
}

module.exports = {
  createNotificationHealthMonitor,
};

const fs = require('node:fs');
const path = require('node:path');
const { dialog, ipcMain, shell } = require('electron');
const { getWindow } = require('../../core/state.cjs');
const { studioDataDirectory } = require('../../core/studio-paths.cjs');
const { planScheduler } = require('./scheduler.cjs');
const {
  PLAN_ICON_EXTENSIONS,
  discardPlanIconMedia,
  importPlanIconMedia,
} = require('./plan-icon-media.cjs');
const { computePlanRiskFingerprint } = require('./plan-risk-fingerprint.cjs');
const { evaluatePlanExfiltrationRisk } = require('./plan-permission-policy.cjs');
const { resolveAndValidatePlanPath } = require('./plan-path-boundary.cjs');

function registerPlanIpc() {
  ipcMain.handle('pi:plan-list', () => planScheduler().store.listPlans());
  ipcMain.handle('pi:plan-week', (_event, boundaries) => planScheduler().store.week(boundaries, Date.now()));
  ipcMain.handle('pi:plan-history', (_event, cursor, planId) => planScheduler().store.history(cursor, planId));
  ipcMain.handle('pi:plan-run-details', (_event, runId) => planScheduler().store.runDetails(runId));
  ipcMain.handle('pi:plan-preview', (_event, rule, id) => planScheduler().store.preview(rule, id, Date.now()));
  ipcMain.handle('pi:plan-risk-preview', (_event, input = {}) => {
    const store = planScheduler().store;
    const riskOpts = store.riskOptions();
    const fp = computePlanRiskFingerprint(input, riskOpts);
    const exfiltration = evaluatePlanExfiltrationRisk({
      configSnapshot: {
        projectCwd: input.projectCwd ?? null,
        workdir: input.workdir || input.projectCwd || '',
        outputDir: input.outputDir || '',
        readRoots: Array.isArray(input.readRoots) ? input.readRoots : [],
        permissionPolicy: input.permissionPolicy,
      },
      storageOptions: riskOpts.storageOptions,
    });
    return {
      fingerprint: fp.fingerprint,
      policyVersion: fp.policyVersion,
      requiresConfirmation: fp.requiresConfirmation,
      riskReasons: fp.riskReasons,
      shellAutoDisabledReason: fp.effectivePolicy.shellAutoDisabledReason,
      shellFullAccountWarning: fp.effectivePolicy.shellFullAccountWarning,
      exfiltrationBlocked: exfiltration.blocked,
    };
  });
  ipcMain.handle('pi:plan-confirm-risk', (_event, id, fingerprint) => {
    if (typeof id !== 'string' || !id) throw new Error('请选择计划');
    const scheduler = planScheduler();
    const result = scheduler.store.confirmRisk(id, fingerprint, Date.now());
    scheduler.tick();
    scheduler.notify();
    return result;
  });
  ipcMain.handle('pi:plan-open-artifact', (_event, runId, targetPath) => {
    if (typeof runId !== 'string' || !runId) throw new Error('请选择运行记录');
    const store = planScheduler().store;
    const { run } = store.runDetails(runId);
    const baseDir = run.outputDir || (run.runDir ? path.join(run.runDir, 'files') : run.workdir);
    if (!baseDir) throw new Error('本次运行没有可打开的产出目录');
    const candidate = typeof targetPath === 'string' && targetPath.trim()
      ? (path.isAbsolute(targetPath) ? targetPath : path.join(baseDir, targetPath))
      : baseDir;
    const check = resolveAndValidatePlanPath(candidate, {
      access: 'read',
      workdir: run.workdir || baseDir,
      outputDir: run.outputDir || run.runDir || baseDir,
      readRoots: run.runDir ? [run.runDir] : [],
      permissionPolicy: { mode: 'safe' },
      storageOptions: store.storageOptions(),
    });
    if (!check.allowed) throw new Error(check.error);
    if (!fs.existsSync(check.realPath)) throw new Error('文件或目录已不存在');
    shell.showItemInFolder(check.realPath);
    return true;
  });
  ipcMain.handle('pi:plan-pick-directory', async (_event, title = '选择目录') => {
    const win = getWindow();
    const options = {
      title: typeof title === 'string' && title.trim() ? title.trim() : '选择目录',
      properties: ['openDirectory', 'createDirectory'],
    };
    const result = win && !win.isDestroyed()
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths.length) return undefined;
    return result.filePaths[0];
  });
  ipcMain.handle('pi:plan-icon-choose', async () => {
    const win = getWindow();
    const options = {
      title: '选择计划自定义图标（推荐透明 PNG / WebP，≥ 128×128 px）',
      buttonLabel: '设为图标',
      properties: ['openFile'],
      filters: [
        { name: '图标图片', extensions: [...PLAN_ICON_EXTENSIONS] },
      ],
    };
    const result = win && !win.isDestroyed()
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths?.[0]) return null;
    return importPlanIconMedia(studioDataDirectory(), result.filePaths[0]);
  });
  ipcMain.handle('pi:plan-icon-remove', async (_event, url) => ({
    removed: await discardPlanIconMedia(studioDataDirectory(), typeof url === 'string' ? url : ''),
  }));
  ipcMain.handle('pi:plan-save', (_event, input) => {
    const scheduler = planScheduler();
    const id = scheduler.store.save(input, Date.now());
    scheduler.tick();
    scheduler.notify();
    return id;
  });
  ipcMain.handle('pi:plan-action', (_event, action, id) => {
    if (typeof id !== 'string' || !id) throw new Error('请选择计划或运行记录');
    const scheduler = planScheduler();
    const now = Date.now();
    switch (action) {
      case 'run': scheduler.store.runNow(id, now); break;
      case 'pause': case 'resume': scheduler.store.setPaused(id, action === 'pause', now); break;
      case 'delete': scheduler.store.remove(id); break;
      case 'delete-run': scheduler.store.removeRun(id); break;
      case 'stop': scheduler.cancel(id); break;
      default: throw new Error('未知的计划操作');
    }
    scheduler.tick();
    scheduler.notify();
  });
}

module.exports = { registerPlanIpc };

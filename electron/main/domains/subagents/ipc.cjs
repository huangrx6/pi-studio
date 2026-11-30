const { dialog, ipcMain, shell } = require('electron');
const { DEFAULT_CWD } = require('../../core/state.cjs');
const { reconcileRuntimeForWorkspace } = require('../../runtime/durable-runtime.cjs');
const {
  applyManagedWorktree,
  cleanupManagedWorktrees,
  discardManagedWorktree,
  inspectManagedWorktree,
  listManagedWorktrees,
  listSubagentProfiles,
  removeSubagentProfile,
  roleResources,
  saveSubagentProfile,
  saveSubagentSettings,
  subagentBudgetSnapshot,
  subagentSettings,
} = require('./index.cjs');

function runtimeRefresh(reason) {
  return {
    status: 'ready',
    revision: Date.now(),
    reason,
    appliedSessions: 0,
    pendingSessions: 0,
    failedSessions: 0,
    background: false,
    message: '配置已热更新',
    errors: [],
    at: Date.now(),
  };
}

function registerSubagentsIpc() {
  ipcMain.handle('pi:subagent-settings', async (_event, cwd) => (
    subagentSettings(typeof cwd === 'string' ? cwd : DEFAULT_CWD)
  ));
  ipcMain.handle('pi:subagent-profiles', () => listSubagentProfiles());
  ipcMain.handle('pi:subagent-profile-resources', async (_event, cwd) => {
    const workspace = typeof cwd === 'string' ? cwd : '';
    await reconcileRuntimeForWorkspace(workspace);
    return roleResources(workspace);
  });
  ipcMain.handle('pi:save-subagent-profile', (_event, profile) => saveSubagentProfile(profile));
  ipcMain.handle('pi:remove-subagent-profile', (_event, payload) => removeSubagentProfile(payload));

  ipcMain.handle('pi:subagent-budget', async (_event, { id, cwd } = {}) => (
    subagentBudgetSnapshot(id, typeof cwd === 'string' ? cwd : DEFAULT_CWD)
  ));

  ipcMain.handle('pi:save-subagent-settings', async (_event, { cwd, scope, settings } = {}) => {
    const snapshot = await saveSubagentSettings(
      typeof cwd === 'string' ? cwd : DEFAULT_CWD,
      scope,
      settings,
    );
    return { ...snapshot, runtimeRefresh: runtimeRefresh('子智能体配置') };
  });

  ipcMain.handle('pi:managed-worktrees', async (_event, { cwd, includeTerminal } = {}) => (
    listManagedWorktrees({
      workspace: typeof cwd === 'string' ? cwd : '',
      includeTerminal: includeTerminal === true,
    })
  ));

  ipcMain.handle('pi:managed-worktree', async (_event, id) => (
    inspectManagedWorktree(String(id || ''))
  ));

  ipcMain.handle('pi:apply-managed-worktree', async (_event, id) => (
    applyManagedWorktree(String(id || ''))
  ));

  ipcMain.handle('pi:discard-managed-worktree', async (_event, { id, force } = {}) => (
    discardManagedWorktree(String(id || ''), { force: force === true })
  ));

  ipcMain.handle('pi:cleanup-managed-worktrees', async () => cleanupManagedWorktrees());

  ipcMain.handle('pi:reveal-managed-worktree', async (_event, id) => {
    const worktree = await inspectManagedWorktree(String(id || ''));
    if (!worktree.directoryExists) throw new Error('托管工作树目录不存在');
    shell.showItemInFolder(worktree.path);
    return { ok: true };
  });

  ipcMain.handle('pi:pick-worktree-parent', async () => {
    const result = await dialog.showOpenDialog({ title: '选择新工作树的父目录', properties: ['openDirectory'] });
    return result.canceled ? undefined : result.filePaths[0];
  });
}

module.exports = { registerSubagentsIpc };

const { dialog, ipcMain } = require('electron');
const { DEFAULT_CWD } = require('../../core/state.cjs');
const { refreshExtensionRuntime } = require('../../runtime/durable-runtime.cjs');
const { settingsSnapshot } = require('../../services/settings.cjs');
const {
  addSkillSource,
  disposePreparedSkill,
  importSkill,
  installPreparedSkill,
  prepareSkillInstall,
  pruneSkillPrepared,
  removeSkill,
  removeSkillSource,
  setSkillSourceEnabled,
  setSkillTrusted,
  skillHubSnapshot,
} = require('./index.cjs');
const { notifyExtensionsChanged, runtimeRefresh } = require('../../services/settings-refresh.cjs');

async function readSkillSettingsWithRuntime(cwd) {
  try {
    notifyExtensionsChanged();
    await refreshExtensionRuntime(cwd);
    return { ...await settingsSnapshot(cwd), runtimeRefresh: runtimeRefresh('技能') };
  } catch {
    throw new Error('技能运行时与列表刷新未完成，请重试刷新。');
  }
}

async function committedSkillProjection(cwd) {
  try {
    return { committed: true, projection: { status: 'ready', value: await readSkillSettingsWithRuntime(cwd) } };
  } catch {
    return { committed: true, projection: { status: 'error', message: '技能更改已保存，但运行时与列表刷新未完成。请重试刷新。' } };
  }
}

function registerSkillsIpc() {
  ipcMain.handle('pi:add-skill', async (_event, { scope, cwd } = {}) => {
    const result = await dialog.showOpenDialog({ properties: ['openDirectory'] });
    if (result.canceled || !result.filePaths[0]) return undefined;
    importSkill(
      result.filePaths[0],
      scope === 'project' ? 'project' : 'user',
      typeof cwd === 'string' ? cwd : DEFAULT_CWD,
    );
    return committedSkillProjection(typeof cwd === 'string' ? cwd : DEFAULT_CWD);
  });

  ipcMain.handle('pi:skills-refresh', (_event, cwd) => (
    readSkillSettingsWithRuntime(typeof cwd === 'string' ? cwd : DEFAULT_CWD)
  ));

  ipcMain.handle('pi:pick-skill-source-directory', async () => {
    const result = await dialog.showOpenDialog({ properties: ['openDirectory'] });
    return result.canceled ? undefined : result.filePaths[0];
  });

  ipcMain.handle('pi:pick-skill-registry-file', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [{ name: 'Skill registry', extensions: ['json'] }],
    });
    return result.canceled ? undefined : result.filePaths[0];
  });

  ipcMain.handle('pi:skill-hub', async (_event, { refresh } = {}) => {
    pruneSkillPrepared();
    return skillHubSnapshot({ refresh: refresh === true });
  });

  ipcMain.handle('pi:add-skill-source', async (_event, input = {}) => {
    pruneSkillPrepared();
    return addSkillSource(input);
  });

  ipcMain.handle('pi:set-skill-source-enabled', async (_event, { id, enabled } = {}) => (
    setSkillSourceEnabled(id, enabled === true)
  ));

  ipcMain.handle('pi:remove-skill-source', async (_event, id) => {
    removeSkillSource(id);
    return { ok: true };
  });

  ipcMain.handle('pi:prepare-skill-install', async (_event, input = {}) => {
    pruneSkillPrepared();
    return prepareSkillInstall(input);
  });

  ipcMain.handle('pi:install-prepared-skill', async (_event, input = {}) => {
    const installed = installPreparedSkill(input);
    return {
      installed,
      ...await committedSkillProjection(typeof input.cwd === 'string' ? input.cwd : DEFAULT_CWD),
    };
  });

  ipcMain.handle('pi:dispose-prepared-skill', async (_event, token) => (
    disposePreparedSkill(token)
  ));

  ipcMain.handle('pi:remove-skill', async (_event, skillPath, cwd) => {
    removeSkill(skillPath, typeof cwd === 'string' ? cwd : DEFAULT_CWD);
    return committedSkillProjection(typeof cwd === 'string' ? cwd : DEFAULT_CWD);
  });

  ipcMain.handle('pi:skill-trust', async (_event, { path: skillPath, trusted, cwd } = {}) => {
    const workspace = typeof cwd === 'string' ? cwd : DEFAULT_CWD;
    setSkillTrusted(skillPath, workspace, trusted === true);
    return committedSkillProjection(workspace);
  });
}

module.exports = { registerSkillsIpc };

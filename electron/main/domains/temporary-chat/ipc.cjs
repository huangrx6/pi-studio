const { ipcMain } = require('electron');
const {
  temporaryComposerResources,
  temporaryHistory,
  temporaryRead,
  temporaryModel,
  temporaryPrompt,
  renameTemporaryChat,
  setTemporaryChatArchived,
  setTemporaryMountedPlugins,
  deleteTemporaryChat,
  stopTemporary,
  closeTemporary,
  closeOwner,
} = require('./temporary-chat.cjs');

function registerTemporaryChatIpc() {
  const owners = new Set();
  ipcMain.handle('pi:temporary-history', (_event, options) => temporaryHistory(options));
  ipcMain.handle('pi:temporary-composer-resources', () => temporaryComposerResources());
  ipcMain.handle('pi:temporary-read', (_event, id) => temporaryRead(id));
  ipcMain.handle('pi:temporary-model', (_event, payload) => temporaryModel(payload));
  ipcMain.handle('pi:temporary-rename', (_event, { id, title } = {}) => renameTemporaryChat(id, title));
  ipcMain.handle('pi:temporary-archive', (_event, { id, archived } = {}) => setTemporaryChatArchived(id, archived));
  ipcMain.handle('pi:temporary-set-plugins', (_event, { id, pluginIds } = {}) => setTemporaryMountedPlugins(id, pluginIds));
  ipcMain.handle('pi:temporary-delete', (event, id) => deleteTemporaryChat(event.sender.id, id));
  ipcMain.handle('pi:temporary-prompt', async (event, payload) => {
    const owner = event.sender.id;
    if (!owners.has(owner)) {
      owners.add(owner);
      event.sender.once('destroyed', () => { owners.delete(owner); closeOwner(owner); });
    }
    const send = data => {
      if (!event.sender.isDestroyed()) event.sender.send('pi:temporary-event', { id: payload.id, ...data });
    };
    await temporaryPrompt(owner, payload, send);
    return { ok: true };
  });
  ipcMain.handle('pi:temporary-stop', (event, id) => stopTemporary(event.sender.id, id));
  ipcMain.handle('pi:temporary-close', (event, id) => closeTemporary(event.sender.id, id));
}

module.exports = { registerTemporaryChatIpc };

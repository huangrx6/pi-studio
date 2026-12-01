/**
 * Electron IPC handlers for Remote Control (`pi:remote-control-*`).
 * All returned values are plain JSON-safe DTOs; secrets never cross to renderer.
 */

const { ipcMain, webContents } = require('electron');
const { getRemoteControlService } = require('./index.cjs');

let unsubscribeEvents = null;

function broadcastRemoteControlEvent(event) {
  for (const target of webContents.getAllWebContents()) {
    if (!target.isDestroyed()) {
      target.send('pi:remote-control-event', event);
    }
  }
}

function registerRemoteControlIpc() {
  const service = getRemoteControlService();
  if (!unsubscribeEvents) {
    unsubscribeEvents = service.onEvent(broadcastRemoteControlEvent);
  }

  ipcMain.handle('pi:remote-control-state', async () => service.getState());
  ipcMain.handle('pi:remote-control-set-config', async (_event, patch) => service.setConfig(patch || {}));
  ipcMain.handle('pi:remote-control-test-relay', async (_event, origin) => service.testRelay(String(origin || '')));
  ipcMain.handle('pi:remote-control-start-pairing', async (_event, opts) => service.startPairing(opts || {}));
  ipcMain.handle('pi:remote-control-cancel-pairing', async (_event, pairingId) => service.cancelPairing(pairingId));
  ipcMain.handle('pi:remote-control-decide-pairing', async (_event, { pairingId, decision } = {}) => (
    service.decidePairing(String(pairingId || ''), decision === 'allow' ? 'allow' : 'deny')
  ));
  ipcMain.handle('pi:remote-control-list-devices', async () => service.listDevices());
  ipcMain.handle('pi:remote-control-update-device', async (_event, { id, patch } = {}) => (
    service.updateDevice(String(id || ''), patch || {})
  ));
  ipcMain.handle('pi:remote-control-revoke-device', async (_event, id) => service.revokeDevice(String(id || '')));
  ipcMain.handle('pi:remote-control-revoke-all', async () => service.revokeAllDevices());
  ipcMain.handle('pi:remote-control-list-audit', async (_event, opts) => service.listAudit(opts || {}));
  ipcMain.handle('pi:remote-control-reset-host-identity', async () => service.resetHostIdentity());
}

module.exports = { registerRemoteControlIpc };

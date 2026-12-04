const { ipcMain } = require('electron');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const {
  createRuntimeServiceScanner,
  selectRegisteredWorkspaceScope,
} = require('./service.cjs');

function requestedRoots({ cwd, roots } = {}) {
  return [
    ...(typeof cwd === 'string' ? [cwd] : []),
    ...(Array.isArray(roots) ? roots.filter((value) => typeof value === 'string') : []),
  ];
}

function registeredWorkspaceRoots() {
  return getStudioDatabase().listWorkspaces().map((workspace) => workspace.cwd);
}

function registerRuntimeServicesIpc() {
  const scanner = createRuntimeServiceScanner();
  ipcMain.handle('pi:runtime-services', (_event, payload = {}) => {
    const scope = selectRegisteredWorkspaceScope(requestedRoots(payload), registeredWorkspaceRoots());
    return scanner.scan({ ...scope, mode: payload.mode });
  });
  ipcMain.handle('pi:runtime-service-stop', (_event, payload = {}) => {
    return scanner.stop({ pid: payload.pid, port: payload.port, startedAt: payload.startedAt });
  });
}

module.exports = { registerRuntimeServicesIpc };

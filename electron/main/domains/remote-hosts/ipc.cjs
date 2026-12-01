/**
 * IPC handlers for Remote Hosts Management (`electron/main/domains/remote-hosts/ipc.cjs`).
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { BrowserWindow, dialog, ipcMain } = require('electron');
const { studioDataDirectory } = require('../../core/studio-paths.cjs');
const remoteHosts = require('./index.cjs');

function registerRemoteHostsIpc() {
  ipcMain.handle('pi:remote-hosts-list', () => ({
    hosts: remoteHosts.listHosts(),
    platform: process.platform,
  }));

  ipcMain.handle('pi:remote-host-save', (_event, input = {}) => remoteHosts.saveHost(input));

  ipcMain.handle('pi:remote-host-delete', (_event, id) => remoteHosts.deleteHost(String(id || '')));

  ipcMain.handle('pi:remote-host-trust-fingerprint', (_event, payload = {}) => (
    remoteHosts.trustFingerprint(String(payload?.id || ''), {
      algorithm: payload?.algorithm,
      fingerprint: payload?.fingerprint,
      reset: Boolean(payload?.reset),
    })
  ));

  ipcMain.handle('pi:remote-host-probe', (_event, payload = {}) => {
    const id = typeof payload === 'string' ? payload : String(payload?.id || '');
    return remoteHosts.probeHost(id);
  });

  ipcMain.handle('pi:remote-host-pick-key', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) || undefined;
    const sshDir = path.join(os.homedir(), '.ssh');
    const defaultPath = fs.existsSync(sshDir) ? sshDir : os.homedir();
    const result = await dialog.showOpenDialog(win, {
      title: '选择 SSH 私钥文件',
      defaultPath,
      properties: ['openFile', 'showHiddenFiles'],
    });
    if (result.canceled || !result.filePaths?.[0]) {
      return { canceled: true, path: '' };
    }
    return { canceled: false, path: result.filePaths[0] };
  });

  ipcMain.handle('pi:remote-host-cover-choose', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) || undefined;
    const result = await dialog.showOpenDialog(win, {
      title: '选择主机卡片封面图片',
      buttonLabel: '设为封面',
      properties: ['openFile'],
      filters: [
        { name: '图片文件', extensions: [...remoteHosts.HOST_COVER_EXTENSIONS] },
      ],
    });
    if (result.canceled || !result.filePaths?.[0]) {
      return null;
    }
    return remoteHosts.importHostCoverMedia(studioDataDirectory(), result.filePaths[0]);
  });

  ipcMain.handle('pi:remote-host-cover-remove', async (_event, url) => ({
    removed: await remoteHosts.discardHostCoverMedia(studioDataDirectory(), typeof url === 'string' ? url : ''),
  }));

  ipcMain.handle('pi:remote-hosts-preview-ssh-config', (_event, configPath) => (
    remoteHosts.previewSshConfig(typeof configPath === 'string' && configPath.trim() ? configPath.trim() : undefined)
  ));

  ipcMain.handle('pi:remote-hosts-import-ssh-config', (_event, payload = {}) => {
    const list = Array.isArray(payload?.candidates)
      ? payload.candidates
      : Array.isArray(payload?.entries)
        ? payload.entries
        : [];
    return remoteHosts.importSshConfig(list);
  });

  ipcMain.handle('pi:remote-tunnels-list', (_event, hostId) => (
    remoteHosts.listTunnels(typeof hostId === 'string' && hostId.trim() ? hostId.trim() : undefined)
  ));

  ipcMain.handle('pi:remote-tunnel-save', (_event, input = {}) => remoteHosts.saveTunnel(input));

  ipcMain.handle('pi:remote-tunnel-delete', (_event, id) => remoteHosts.deleteTunnel(String(id || '')));

  ipcMain.handle('pi:remote-tunnel-start', (_event, id) => remoteHosts.startTunnel(String(id || '')));

  ipcMain.handle('pi:remote-tunnel-stop', (_event, id) => remoteHosts.stopTunnel(String(id || '')));

  ipcMain.handle('pi:remote-workspaces-list', (_event, hostId) => (
    remoteHosts.listWorkspaces(typeof hostId === 'string' && hostId.trim() ? hostId.trim() : undefined)
  ));

  ipcMain.handle('pi:remote-workspace-save', (_event, input = {}) => remoteHosts.saveWorkspace(input));

  ipcMain.handle('pi:remote-workspace-delete', (_event, id) => remoteHosts.deleteWorkspace(String(id || '')));

  ipcMain.handle('pi:remote-workspace-list-dir', (_event, payload = {}) => (
    remoteHosts.listWorkspaceDir({
      workspaceId: String(payload?.workspaceId || ''),
      path: typeof payload?.path === 'string' ? payload.path : '',
    })
  ));

  ipcMain.handle('pi:remote-workspace-read-file', (_event, payload = {}) => (
    remoteHosts.readWorkspaceFile({
      workspaceId: String(payload?.workspaceId || ''),
      path: String(payload?.path || ''),
    })
  ));

  ipcMain.handle('pi:remote-workspace-write-file', (_event, payload = {}) => (
    remoteHosts.writeWorkspaceFile({
      workspaceId: String(payload?.workspaceId || ''),
      path: String(payload?.path || ''),
      content: typeof payload?.content === 'string' ? payload.content : '',
      expectedSha256: typeof payload?.expectedSha256 === 'string' ? payload.expectedSha256 : undefined,
      createIfMissing: Boolean(payload?.createIfMissing),
    })
  ));

  ipcMain.handle('pi:remote-placements-list', (_event, hostId) => (
    remoteHosts.listPlacements(typeof hostId === 'string' && hostId.trim() ? hostId.trim() : undefined)
  ));

  ipcMain.handle('pi:remote-placement-launch', (_event, input = {}) => (
    remoteHosts.launchPlacement(input)
  ));

  ipcMain.handle('pi:remote-placement-reconcile', (_event, requestKey) => (
    remoteHosts.reconcilePlacement(String(requestKey || ''))
  ));

  ipcMain.handle('pi:remote-placement-stop', (_event, requestKey) => (
    remoteHosts.stopPlacement(String(requestKey || ''))
  ));

  ipcMain.handle('pi:remote-placement-adjudicate', (_event, payload = {}) => (
    remoteHosts.adjudicatePlacement({
      requestKey: String(payload?.requestKey || ''),
      decision: payload?.decision,
      note: typeof payload?.note === 'string' ? payload.note : '',
    })
  ));

  ipcMain.handle('pi:remote-placement-send-inbox', (_event, payload = {}) => (
    remoteHosts.sendPlacementInbox({
      requestKey: String(payload?.requestKey || ''),
      kind: typeof payload?.kind === 'string' ? payload.kind : 'text',
      body: typeof payload?.body === 'string' ? payload.body : '',
    })
  ));

  ipcMain.handle('pi:remote-placement-logs', (_event, requestKey) => (
    remoteHosts.readPlacementLogs(String(requestKey || ''))
  ));

  ipcMain.handle('pi:remote-placement-gc', (_event, requestKey) => (
    remoteHosts.cleanupPlacementRemoteDir(String(requestKey || ''))
  ));
}

module.exports = { registerRemoteHostsIpc };

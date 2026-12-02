const fs = require('node:fs');
const path = require('node:path');
const { BrowserWindow, dialog, ipcMain, webContents } = require('electron');
const { createTerminalSessionManager, detectAvailableShells } = require('./terminal-sessions.cjs');
const { readWorkspaceScripts } = require('./workspace-scripts.cjs');
const { studioDataDirectory } = require('../../core/studio-paths.cjs');
const {
  createRemoteTerminalSession,
  isRemoteTerminalSession,
  writeRemoteTerminal,
  resizeRemoteTerminal,
  closeRemoteTerminal,
  closeOwnerRemoteTerminals,
} = require('../remote-hosts/index.cjs');

let terminalSessions;
const watchedSenders = new WeakSet();

function sendToRenderer(ownerId, channel, payload) {
  const target = webContents.fromId(ownerId);
  if (target && !target.isDestroyed()) target.send(channel, payload);
}

function manager() {
  if (!terminalSessions) {
    terminalSessions = createTerminalSessionManager({
      send: sendToRenderer,
      dataDirectory: studioDataDirectory(),
      batchOutput: true,
    });
  }
  return terminalSessions;
}

function watchSender(sender) {
  if (watchedSenders.has(sender)) return;
  watchedSenders.add(sender);
  const ownerId = sender.id;
  sender.once('destroyed', () => {
    terminalSessions?.closeOwner(ownerId);
    closeOwnerRemoteTerminals(ownerId);
  });
}

function registerTerminalIpc() {
  ipcMain.handle('pi:terminal-shells', () => detectAvailableShells());
  ipcMain.handle('pi:terminal-workspace-scripts', (_event, payload = {}) => {
    const cwd = typeof payload === 'string' ? payload : payload?.cwd;
    return readWorkspaceScripts(cwd);
  });
  ipcMain.handle('pi:terminal-export-log', async (event, payload = {}) => {
    const content = typeof payload?.content === 'string' ? payload.content : '';
    if (!content) return { ok: false, canceled: true };
    const win = BrowserWindow.fromWebContents(event.sender) || undefined;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const safeBase = String(payload?.suggestedName || `terminal-${stamp}`)
      .replace(/[^A-Za-z0-9._-]+/g, '-')
      .slice(0, 80);
    const defaultDir = typeof payload?.cwd === 'string' && payload.cwd.trim() && fs.existsSync(payload.cwd)
      ? payload.cwd
      : undefined;
    const defaultPath = defaultDir ? path.join(defaultDir, `${safeBase}.log`) : `${safeBase}.log`;
    const result = await dialog.showSaveDialog(win, {
      title: '导出终端输出',
      defaultPath,
      filters: [
        { name: '日志文件', extensions: ['log', 'txt'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    if (result.canceled || !result.filePath) return { ok: false, canceled: true };
    fs.writeFileSync(result.filePath, content, 'utf8');
    return { ok: true, canceled: false, path: result.filePath };
  });
  ipcMain.handle('pi:terminal-create', (event, payload = {}) => {
    const owner = require('../../services/tool-window/index.cjs').assertToolTab(event, payload.id, 'terminal');
    watchSender(event.sender);
    if (typeof payload.remoteHostId === 'string' && payload.remoteHostId.trim()) {
      return createRemoteTerminalSession({
        ownerId: event.sender.id,
        id: payload.id,
        remoteHostId: payload.remoteHostId.trim(),
        cols: payload.cols,
        rows: payload.rows,
        send: sendToRenderer,
      });
    }
    return manager().create({ ...payload, cwd: owner.cwd || '', ownerId: event.sender.id });
  });
  // Keystrokes and resizes are latency-sensitive. A one-way channel avoids the
  // invoke round-trip that otherwise serializes every character behind a reply.
  ipcMain.on('pi:terminal-write', (event, { id, data } = {}) => {
    try {
      if (isRemoteTerminalSession(id)) {
        writeRemoteTerminal({ ownerId: event.sender.id, id, data });
      } else {
        manager().write({ ownerId: event.sender.id, id, data });
      }
    } catch {
      // Drop input for foreign or already-closed sessions instead of crashing.
    }
  });
  ipcMain.on('pi:terminal-resize', (event, { id, cols, rows } = {}) => {
    try {
      if (isRemoteTerminalSession(id)) {
        resizeRemoteTerminal({ ownerId: event.sender.id, id, cols, rows });
      } else {
        manager().resize({ ownerId: event.sender.id, id, cols, rows });
      }
    } catch {
      // Geometry updates are best-effort while a session is exiting.
    }
  });
  ipcMain.handle('pi:terminal-close', (event, id) => {
    if (isRemoteTerminalSession(id)) {
      return closeRemoteTerminal({ ownerId: event.sender.id, id });
    }
    return manager().close({ ownerId: event.sender.id, id });
  });
}

function shutdownTerminalSessions() {
  terminalSessions?.shutdown();
  terminalSessions = undefined;
}

function closeTerminalForOwner(ownerId, id) {
  if (isRemoteTerminalSession(id)) {
    return closeRemoteTerminal({ ownerId, id });
  }
  return terminalSessions?.close({ ownerId, id });
}

function listRunningLocalTerminals() {
  return terminalSessions ? terminalSessions.runningSessions() : [];
}

module.exports = { registerTerminalIpc, shutdownTerminalSessions, closeTerminalForOwner, listRunningLocalTerminals };

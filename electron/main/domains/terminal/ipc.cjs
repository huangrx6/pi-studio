const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { BrowserWindow, dialog, ipcMain, webContents } = require('electron');
const { createTerminalSessionManager, detectAvailableShells, MAX_SESSIONS_PER_RENDERER } = require('./terminal-sessions.cjs');
const { readWorkspaceScripts } = require('./workspace-scripts.cjs');
const { studioDataDirectory } = require('../../core/studio-paths.cjs');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const {
  createRemoteTerminalSession,
  isRemoteTerminalSession,
  writeRemoteTerminal,
  resizeRemoteTerminal,
  closeRemoteTerminal,
  closeOwnerRemoteTerminals,
  listRunningRemoteTerminals,
} = require('../remote-hosts/index.cjs');

const MAX_SESSIONS_SETTING_KEY = 'studio.terminal.maxSessions';
const MAX_THEME_FILE_BYTES = 256 * 1024;
let cachedSystemPtyLimit;

function readSavedMaxSessions() {
  try {
    const raw = getStudioDatabase().getSetting(MAX_SESSIONS_SETTING_KEY);
    const num = Number(raw);
    if (Number.isFinite(num)) return Math.min(64, Math.max(4, Math.round(num)));
  } catch {
    // Fallback to default.
  }
  return MAX_SESSIONS_PER_RENDERER;
}

function detectSystemPtyLimit() {
  if (cachedSystemPtyLimit !== undefined) return cachedSystemPtyLimit;
  if (process.platform === 'darwin') {
    try {
      const out = execFileSync('sysctl', ['-n', 'kern.tty.ptmx_max'], { encoding: 'utf8', timeout: 1000 }).trim();
      const num = Number(out);
      if (Number.isInteger(num) && num > 0) {
        cachedSystemPtyLimit = num;
        return cachedSystemPtyLimit;
      }
    } catch {
      // Ignore sysctl failures.
    }
  } else if (process.platform === 'linux') {
    try {
      const out = fs.readFileSync('/proc/sys/kernel/pty/max', 'utf8').trim();
      const num = Number(out);
      if (Number.isInteger(num) && num > 0) {
        cachedSystemPtyLimit = num;
        return cachedSystemPtyLimit;
      }
    } catch {
      // Ignore proc read failures.
    }
  }
  cachedSystemPtyLimit = null;
  return cachedSystemPtyLimit;
}

function scanWarpThemeFiles() {
  const dirs = [
    path.join(os.homedir(), '.warp', 'themes'),
    ...(process.platform === 'darwin'
      ? [path.join(os.homedir(), 'Library', 'Application Support', 'dev.warp.Warp-Stable', 'themes')]
      : []),
  ];
  const found = [];
  const seen = new Set();
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (found.length >= 40) break;
      if (!entry.isFile()) continue;
      if (!/\.(ya?ml)$/i.test(entry.name)) continue;
      const fullPath = path.join(dir, entry.name);
      if (seen.has(fullPath)) continue;
      seen.add(fullPath);
      try {
        const stat = fs.statSync(fullPath);
        if (stat.size <= 0 || stat.size > MAX_THEME_FILE_BYTES) continue;
        const content = fs.readFileSync(fullPath, 'utf8');
        found.push({ filename: entry.name, content });
      } catch {
        // Skip unreadable theme file.
      }
    }
  }
  return found;
}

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
      maxSessions: readSavedMaxSessions(),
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
  ipcMain.handle('pi:terminal-sessions-list', () => {
    const local = terminalSessions ? terminalSessions.listSessions() : [];
    const remote = listRunningRemoteTerminals().map((item) => ({
      id: item.id,
      title: item.title || 'SSH 终端',
      shell: item.shell || 'ssh',
      cwd: item.cwd || '',
      status: 'running',
      createdAt: item.createdAt || Date.now(),
      remote: true,
    }));
    let threadTerms = [];
    try {
      const { listRunningThreadTerminals } = require('../team/index.cjs');
      threadTerms = typeof listRunningThreadTerminals === 'function' ? listRunningThreadTerminals() : [];
    } catch {
      threadTerms = [];
    }
    const maxSessions = terminalSessions ? terminalSessions.getMaxSessions() : readSavedMaxSessions();
    return {
      sessions: [...local, ...threadTerms, ...remote],
      maxSessions,
      systemPtyLimit: detectSystemPtyLimit(),
    };
  });
  ipcMain.handle('pi:terminal-session-kill', (_event, payload = {}) => {
    const id = typeof payload === 'string' ? payload : payload?.id;
    if (typeof id !== 'string' || !id) return { ok: false };
    if (id.startsWith('thread:')) {
      const { hibernateThreadTerminal } = require('../team/index.cjs');
      return hibernateThreadTerminal(id.slice('thread:'.length));
    }
    if (isRemoteTerminalSession(id)) {
      closeRemoteTerminal({ id });
      return { ok: true };
    }
    return terminalSessions ? terminalSessions.killById(id) : { ok: false };
  });
  ipcMain.handle('pi:terminal-sessions-kill-all', () => {
    let killed = 0;
    if (terminalSessions) {
      killed += terminalSessions.killAll().killed || 0;
    }
    try {
      const { hibernateThreadTerminal, listRunningThreadTerminals } = require('../team/index.cjs');
      for (const item of listRunningThreadTerminals()) {
        hibernateThreadTerminal(item.threadId);
        killed += 1;
      }
    } catch {
      // Ignore thread terminal cleanup failures.
    }
    for (const remote of listRunningRemoteTerminals()) {
      try {
        closeRemoteTerminal({ id: remote.id });
        killed += 1;
      } catch {
        // Ignore already-closed remote terminals.
      }
    }
    return { ok: true, killed };
  });
  ipcMain.handle('pi:terminal-set-max-sessions', (_event, payload = {}) => {
    const raw = typeof payload === 'number' ? payload : payload?.maxSessions;
    const clamped = Number.isFinite(Number(raw))
      ? Math.min(64, Math.max(4, Math.round(Number(raw))))
      : MAX_SESSIONS_PER_RENDERER;
    try {
      getStudioDatabase().setSetting(MAX_SESSIONS_SETTING_KEY, clamped);
    } catch {
      // Ignore storage error.
    }
    if (terminalSessions) terminalSessions.setMaxSessions(clamped);
    return { maxSessions: clamped };
  });
  ipcMain.handle('pi:terminal-import-theme', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) || undefined;
    const picked = await dialog.showOpenDialog(win, {
      title: '导入终端主题（Warp YAML / Ghostty / JSON）',
      properties: ['openFile'],
      filters: [
        { name: '终端主题文件', extensions: ['yaml', 'yml', 'json', 'conf', 'theme', 'txt'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    if (picked.canceled || !picked.filePaths?.[0]) return { cancelled: true };
    const filePath = picked.filePaths[0];
    const stat = fs.statSync(filePath);
    if (stat.size > MAX_THEME_FILE_BYTES) {
      throw new Error('主题文件过大（上限 256 KB）');
    }
    return {
      cancelled: false,
      filename: path.basename(filePath),
      content: fs.readFileSync(filePath, 'utf8'),
    };
  });
  ipcMain.handle('pi:terminal-scan-warp-themes', () => ({
    themes: scanWarpThemeFiles(),
  }));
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
    const { resolveTerminalStartCwd } = require('../../services/tool-window/settings.cjs');
    const resolvedCwd = resolveTerminalStartCwd(owner.cwd || '');
    return manager().create({ ...payload, cwd: resolvedCwd, ownerId: event.sender.id });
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

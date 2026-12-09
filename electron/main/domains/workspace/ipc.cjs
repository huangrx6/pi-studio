/**
 * IPC：工作区文件与外部打开。
 * 文件树、文本预览、`@` 搜索、用其它应用打开、在 Finder 中显示、外链打开。
 */

const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { getWindow, DEFAULT_CWD } = require('../../core/state.cjs');
const { studioDataDirectory } = require('../../core/studio-paths.cjs');
const {
  workspaceFile,
  searchWorkspaceFiles,
  listDirectory,
  readFileText,
  writeFileText,
} = require('./workspace.cjs');
const { searchFileContents } = require('./workspace-text-search.cjs');
const { readFilePreview, readFilePreviewAt } = require('./file-preview.cjs');
const { assertNotProtected, inspectUserEntry, resolveUserEntry, resolveUserTarget } = require('./file-target.cjs');
const { normalizeExternalHttpUrl } = require('../../core/external-url.cjs');
const { applicationsForFile, applicationIcon, openWithApp } = require('./mac-apps.cjs');
const { resolveAttachmentFile } = require('../conversation/attachments.cjs');
const { resolveTurnDiffAbsoluteFile } = require('../conversation/turn-diff.cjs');
const { isSharedSkillAliasDirectory } = require('../skills/index.cjs');

function assertMainWindow(event) {
  const window = getWindow();
  if (!window || window.isDestroyed() || event.sender !== window.webContents) {
    throw new Error('拒绝来自非主窗口的文件读取请求');
  }
}

/**
 * Workspace file channels resolve paths inside the caller's `cwd`, so that root
 * must be a workspace Studio has opened. Without the check the same channels
 * would read, search or write any absolute path the renderer names — including
 * Studio's own data directory.
 */
function assertWorkspaceRoot(cwd) {
  if (typeof cwd !== 'string'
    || !path.isAbsolute(cwd)
    || (cwd !== DEFAULT_CWD && !getStudioDatabase().getWorkspace(cwd))) {
    throw new Error('请选择已打开的工作区');
  }
  return cwd;
}

function containedByRoot(root, target) {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/**
 * Installed skills live outside registered project workspaces (e.g. ~/.pi-studio/skills,
 * ~/.agents/skills, ~/.pi-studio/plugins/<id>/skills, or <workspace>/.pi-studio/skills).
 * Allow read-only inspection for skill directories inside those roots or
 * explicitly linked from the user's shared skill directory.
 */
function isRegisteredSkillDirectory(cwd) {
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) return false;
  let realCwd;
  try {
    realCwd = fs.realpathSync(cwd);
    if (!fs.statSync(realCwd).isDirectory()) return false;
    if (!fs.existsSync(path.join(realCwd, 'SKILL.md'))) return false;
  } catch {
    return false;
  }
  const roots = [
    path.join(studioDataDirectory(), 'skills'),
    path.join(studioDataDirectory(), 'plugins'),
    path.join(os.homedir(), '.agents', 'skills'),
  ];
  const db = getStudioDatabase();
  const workspaces = [DEFAULT_CWD];
  if (typeof db.listWorkspaces === 'function') {
    for (const item of db.listWorkspaces() || []) {
      if (item?.cwd) workspaces.push(item.cwd);
    }
  }
  for (const ws of workspaces) {
    if (typeof ws !== 'string' || !path.isAbsolute(ws)) continue;
    roots.push(path.join(ws, '.pi-studio', 'skills'));
    roots.push(path.join(ws, '.agents', 'skills'));
  }
  for (const root of roots) {
    let realRoot;
    try { realRoot = fs.realpathSync(root); }
    catch { realRoot = path.resolve(root); }
    if (containedByRoot(realRoot, realCwd)) return true;
  }
  if (!isSharedSkillAliasDirectory(realCwd)) return false;
  try { assertNotProtected(realCwd); }
  catch { return false; }
  return true;
}

function assertReadableRoot(cwd) {
  if (typeof cwd === 'string' && path.isAbsolute(cwd)) {
    if (cwd === DEFAULT_CWD || getStudioDatabase().getWorkspace(cwd)) return cwd;
    if (isRegisteredSkillDirectory(cwd)) return cwd;
  }
  throw new Error('请选择已打开的工作区');
}

function resolveFileRequest({ cwd, path: requested, source = 'workspace', sessionId } = {}) {
  if (typeof requested !== 'string' || !requested) throw new Error('缺少文件路径');
  if (source === 'workspace') return workspaceFile(assertReadableRoot(cwd), requested);
  if (source === 'attachment') return resolveAttachmentFile(requested);
  if (source === 'diff') return resolveTurnDiffAbsoluteFile({ sessionId, path: requested });
  // 文件与目录都接受：这里的调用方（Finder 定位、打开方式）不读文件内容。
  if (source === 'external') return resolveUserEntry(requested, { cwd });
  throw new Error('文件来源无效');
}

/** 单次最多确认多少个路径候选：渲染层按同一上限分批。 */
const PATH_INSPECT_LIMIT = 64;

/**
 * 聊天正文里的路径候选只靠文本形状提名的，这里批量确认磁盘上是否真实存在，
 * 渲染层只为命中的候选渲染链接。保护规则与预览一致，返回顺序与入参一一对齐。
 */
function inspectPathCandidates({ cwd, paths } = {}) {
  if (!Array.isArray(paths) || paths.length > PATH_INSPECT_LIMIT || paths.some(item => typeof item !== 'string' || !item)) {
    throw new Error('无效的路径列表');
  }
  return paths.map(requested => {
    const hit = inspectUserEntry(requested, { cwd });
    return hit ? { exists: true, kind: hit.kind } : { exists: false };
  });
}

function registerFilesIpc() {
  ipcMain.handle('pi:workspace-code', (event, request) => {
    assertMainWindow(event);
    const { cwd, drafts } = request ?? {};
    if (event.senderFrame !== event.sender.mainFrame) throw new Error('请选择已打开的工作区');
    assertWorkspaceRoot(cwd);
    if (!Array.isArray(drafts) || drafts.some(draft => typeof draft?.path !== 'string' || typeof draft.text !== 'string')) {
      throw new Error('无效的编辑器草稿');
    }
    return require('./workspace-language-worker.cjs').query(request);
  });
  ipcMain.handle('pi:turn-diff-file', (event, payload) => {
    assertMainWindow(event);
    return require('../conversation/turn-diff.cjs').readTurnDiffFile(payload);
  });
  ipcMain.handle('pi:turn-file-preview', (event, payload) => {
    assertMainWindow(event);
    return require('../conversation/turn-diff.cjs').readTurnFilePreview(payload);
  });
  ipcMain.handle('pi:undo-turn-diff', (event, { sessionId, at }) => {
    assertMainWindow(event);
    return require('../conversation/turn-diff.cjs').undoTurnDiff({ sessionId, at });
  });
  // 目录列表（右侧文件树与技能详情目录）
  ipcMain.handle('pi:files', async (event, { cwd, path: requested } = {}) => {
    assertMainWindow(event);
    return listDirectory(assertReadableRoot(cwd), requested || '.');
  });

  // 单个文件内容（二进制 / 超大文件只返回元信息）
  ipcMain.handle('pi:file', async (event, { cwd, path: requested } = {}) => {
    assertMainWindow(event);
    return readFileText(assertWorkspaceRoot(cwd), requested);
  });
  ipcMain.handle('pi:file-write', async (event, { cwd, path: requested, text, expectedText } = {}) => {
    assertMainWindow(event);
    return writeFileText(assertWorkspaceRoot(cwd), requested, text, expectedText);
  });
  // Structured preview for the shared renderer component. The service bounds
  // text/media payloads and never inlines arbitrary binary formats.
  ipcMain.handle('pi:file-preview', async (event, { cwd, path: requested } = {}) => {
    assertMainWindow(event);
    return readFilePreview(assertReadableRoot(cwd), requested);
  });
  // Absolute previews are scoped to paths present in this session's persisted
  // turn-diffs. The renderer cannot turn this into a general file reader.
  ipcMain.handle('pi:turn-diff-absolute-file', async (event, payload) => {
    assertMainWindow(event);
    return require('../conversation/turn-diff.cjs').readTurnDiffAbsoluteFile(payload);
  });
  // 用户点开的任意文件引用：先认变更记录，再按 `~` / 相对 / 绝对路径统一解析。
  // 相对路径以会话工作目录为基准，凭据类路径在 realpath 之后被拒绝。
  ipcMain.handle('pi:file-preview-absolute', async (event, { path: requested, cwd, sessionId } = {}) => {
    assertMainWindow(event);
    if (typeof requested !== 'string' || !requested) throw new Error('缺少文件路径');
    if (typeof sessionId === 'string' && sessionId && path.isAbsolute(requested)) {
      try {
        const authorized = resolveTurnDiffAbsoluteFile({ sessionId, path: requested });
        return readFilePreviewAt(authorized, authorized);
      } catch {
        // 不在变更记录里，继续按用户路径解析。
      }
    }
    const target = resolveUserTarget(requested, { cwd });
    return readFilePreviewAt(target, target);
  });
  // 聊天正文里提到的路径：只为磁盘上真实存在的候选渲染链接。
  ipcMain.handle('pi:path-inspect', (event, payload) => {
    assertMainWindow(event);
    return inspectPathCandidates(payload);
  });

  // 「打开方式」候选应用 + 图标
  ipcMain.handle('pi:file-actions', async (event, payload) => {
    assertMainWindow(event);
    const target = resolveFileRequest(payload);
    if (!fs.existsSync(target)) throw new Error('文件不存在');
    const apps = await applicationsForFile(target);
    const withIcons = await Promise.all(
      apps.slice(0, 24).map(async (entry) => {
        try {
          const icon = applicationIcon(entry.path);
          if (icon) return { ...entry, icon };
          const image = await app.getFileIcon(entry.path, { size: 'normal' });
          return { ...entry, icon: image.toDataURL() };
        } catch {
          return entry;
        }
      }),
    );
    return { apps: withIcons };
  });

  // 用指定应用打开文件
  ipcMain.handle('pi:open-with', async (event, payload) => {
    assertMainWindow(event);
    const target = resolveFileRequest(payload);
    await openWithApp(target, typeof payload?.appPath === 'string' ? payload.appPath : undefined);
    return { ok: true };
  });

  // 打开链接：mode=window 时用内置子窗口，否则交给系统浏览器
  ipcMain.handle('pi:open-link', async (event, { url, mode } = {}) => {
    assertMainWindow(event);
    const safeUrl = normalizeExternalHttpUrl(url);
    if (mode !== undefined && mode !== 'external' && mode !== 'window') {
      throw new Error('链接打开方式无效');
    }
    if (mode === 'window') {
      const child = new BrowserWindow({
        width: 1080,
        height: 760,
        ...(process.platform === 'win32' ? { autoHideMenuBar: true } : { titleBarStyle: 'hiddenInset' }),
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          partition: 'pi-studio-browser',
        },
      });
      child.webContents.setWindowOpenHandler(({ url: next }) => {
        try {
          void shell.openExternal(normalizeExternalHttpUrl(next));
        } catch {
          // Deny malformed and non-HTTP popup targets.
        }
        return { action: 'deny' };
      });
      await child.loadURL(safeUrl);
    } else {
      await shell.openExternal(safeUrl);
    }
    return { ok: true };
  });

  // 系统浏览器打开
  ipcMain.handle('pi:open-external', async (event, url) => {
    assertMainWindow(event);
    await shell.openExternal(normalizeExternalHttpUrl(url));
    return { ok: true };
  });

  // 在 Finder 中显示文件
  ipcMain.handle('pi:reveal-file', async (event, payload) => {
    assertMainWindow(event);
    shell.showItemInFolder(resolveFileRequest(payload));
    return { ok: true };
  });

  let activeSearch;
  ipcMain.handle('pi:search-file-contents', async (event, { cwd, query, options, requestId }) => {
    assertMainWindow(event);
    assertWorkspaceRoot(cwd);
    activeSearch?.controller.abort();
    const controller = new AbortController();
    activeSearch = { requestId, controller };
    const abort = () => controller.abort();
    event.sender.once('destroyed', abort);
    try {
      return await searchFileContents(cwd, query, options, controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) throw error;
      return { files: [], count: 0, truncated: false };
    } finally {
      event.sender.removeListener('destroyed', abort);
      if (activeSearch?.controller === controller) activeSearch = undefined;
    }
  });
  ipcMain.on('pi:cancel-file-content-search', (event, requestId) => {
    assertMainWindow(event);
    if (activeSearch?.requestId === requestId) activeSearch.controller.abort();
  });
  ipcMain.handle('pi:search-files', async (event, { cwd, query } = {}) => {
    assertMainWindow(event);
    return searchWorkspaceFiles(assertWorkspaceRoot(cwd), query);
  });

  // 选择工作区：选中后取消隐藏，让它重新出现在侧边栏
  ipcMain.handle('pi:choose-workspace', async (event) => {
    assertMainWindow(event);
    const result = await dialog.showOpenDialog({ properties: ['openDirectory'] });
    const cwd = result.canceled ? undefined : result.filePaths[0];
    if (cwd) {
      getStudioDatabase().upsertWorkspace({ cwd, hidden: false });
    }
    return cwd;
  });
}

module.exports = { registerFilesIpc, resolveFileRequest, inspectPathCandidates };

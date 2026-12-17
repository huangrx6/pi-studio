/**
 * Studio 自有的数据目录与路径。
 *
 * 业务数据（SQLite、技能、扩展、背景、附件）放在 `~/.weave`，与 Chromium
 * 自己的缓存、Cookies、单实例锁分开：Electron 的 `userData` 仍留在系统默认的
 * `~/Library/Application Support/Weave`，用户打开 `~/.weave` 只会看到
 * 自己关心的内容。
 *
 * `PI_STUDIO_USER_DATA` 覆盖时两者合一，测试与 QA 才能用一次性目录跑完整应用。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const STUDIO_DATA_DIRECTORY = '.weave';
const STUDIO_DEV_DATA_DIRECTORY = '.weave-dev';
const DATABASE_NAME = 'weave.sqlite';
const STUDIO_MANAGED_DATA_DIR = 'data';
const STUDIO_CACHE_DIR = 'cache';
const PLUGIN_CATALOG_CACHE_DIR = 'plugin-catalogs';
const STUDIO_LOGS_DIR = 'logs';
const DOWNLOADS_DIRECTORY = 'downloads';
const PLUGIN_INSTALL_DIRECTORY = 'plugins';
const PLUGIN_DATA_DIRECTORY = 'plugin-data';

// A focused `node --test` run does not necessarily preload the suite's profile
// helper. Capture this before tests temporarily clear NODE_TEST_CONTEXT.
const inNodeTest = Boolean(process.env.NODE_TEST_CONTEXT
  || (!process.versions.electron && /\.test\.[cm]?[jt]sx?$/.test(process.argv[1] || '')));

// Resolve the existing prefix as well: the SQLite file or its parent can be new.
function canonicalTestPath(target) {
  let existing = path.resolve(target);
  while (!fs.lstatSync(existing, { throwIfNoEntry: false })) {
    const parent = path.dirname(existing);
    if (existing === parent) throw new Error('无法验证测试数据目录');
    existing = parent;
  }
  return path.resolve(fs.realpathSync(existing), path.relative(existing, target)).toLowerCase();
}

function assertIsolatedTestPath(target) {
  if (!inNodeTest || target === ':memory:') return;
  const resolved = canonicalTestPath(target);
  for (const dir of [STUDIO_DATA_DIRECTORY, STUDIO_DEV_DATA_DIRECTORY]) {
    const profile = canonicalTestPath(path.join(os.homedir(), dir));
    if (resolved === profile || resolved.startsWith(profile + path.sep)) {
      throw new Error('测试禁止使用 Weave 正式或开发数据目录，请设置独立的 PI_STUDIO_USER_DATA');
    }
  }
}

function isUnpackagedElectron() {
  if (!process.versions?.electron) return false;
  try {
    const { app } = require('electron');
    return Boolean(app && app.isPackaged === false);
  } catch {
    return false;
  }
}

function isDevDataRoot() {
  if (process.env.PI_STUDIO_USER_DATA) return false;
  return process.env.PI_STUDIO_DEV === '1' || isUnpackagedElectron();
}

/** 当前环境对应的数据目录名（开发模式 `.weave-dev`，生产模式 `.weave`），同时用于本机、项目工作区与远程主机。 */
function projectDataDirectoryName() {
  return isDevDataRoot()
    ? STUDIO_DEV_DATA_DIRECTORY
    : STUDIO_DATA_DIRECTORY;
}

/** 项目工作区内托管目录（`<cwd>/.weave` 或开发模式 `<cwd>/.weave-dev`）。 */
function projectDataDirectory(cwd, ...parts) {
  return path.join(path.resolve(cwd), projectDataDirectoryName(), ...parts);
}

/** 远程主机运行目录（`$HOME/.weave` 或开发模式 `$HOME/.weave-dev`）。 */
function remoteRunsBaseDir() {
  return `$HOME/${projectDataDirectoryName()}`;
}

/** Studio 业务数据根目录。开发模式或未打包 Electron 默认隔离到 `~/.weave-dev`，保证每个数据根单写者。 */
function studioDataDirectory() {
  const root = process.env.PI_STUDIO_USER_DATA
    ? path.resolve(process.env.PI_STUDIO_USER_DATA)
    : path.join(os.homedir(), projectDataDirectoryName());
  assertIsolatedTestPath(root);
  return root;
}

function attachmentsDirectory(root = studioDataDirectory()) {
  return path.join(root, STUDIO_MANAGED_DATA_DIR, 'attachments');
}

function worktreesDirectory(root = studioDataDirectory()) {
  return path.join(root, STUDIO_MANAGED_DATA_DIR, 'worktrees');
}

function plansDirectory(root = studioDataDirectory()) {
  return path.join(root, STUDIO_MANAGED_DATA_DIR, 'plans');
}

function isManagedPlanPath(targetPath, { root = studioDataDirectory() } = {}) {
  if (typeof targetPath !== 'string' || !targetPath) return false;
  const resolvedRoot = path.resolve(plansDirectory(root));
  const resolvedTarget = path.resolve(targetPath);
  if (resolvedTarget === resolvedRoot || resolvedTarget.startsWith(`${resolvedRoot}${path.sep}`)) {
    return true;
  }
  try {
    const realRoot = fs.realpathSync(resolvedRoot);
    const realTarget = fs.existsSync(resolvedTarget) ? fs.realpathSync(resolvedTarget) : resolvedTarget;
    return realTarget === realRoot || realTarget.startsWith(`${realRoot}${path.sep}`);
  } catch {
    return false;
  }
}

function planIconsDirectory(root = studioDataDirectory()) {
  return path.join(root, STUDIO_MANAGED_DATA_DIR, 'plan-icons');
}

function remoteHostCoversDirectory(root = studioDataDirectory()) {
  return path.join(root, STUDIO_MANAGED_DATA_DIR, 'remote-host-covers');
}

function extensionStateDirectory(root = studioDataDirectory()) {
  return path.join(root, STUDIO_MANAGED_DATA_DIR, 'extension-state');
}

function extensionDataDirectory(root = studioDataDirectory()) {
  return path.join(root, STUDIO_MANAGED_DATA_DIR, 'extension-data');
}

function downloadsDirectory(root = studioDataDirectory()) {
  return path.join(root, DOWNLOADS_DIRECTORY);
}

function modelCatalogsDirectory(root = studioDataDirectory()) {
  return path.join(root, STUDIO_CACHE_DIR, 'model-catalogs');
}

function speechModelsDirectory(root = studioDataDirectory()) {
  return path.join(root, STUDIO_MANAGED_DATA_DIR, 'speech', 'models');
}

function speechDownloadsDirectory(root = studioDataDirectory()) {
  return path.join(root, STUDIO_CACHE_DIR, 'speech-downloads');
}

function logsDirectory(root = studioDataDirectory()) {
  return path.join(root, STUDIO_LOGS_DIR);
}

function quarantineDirectory(kind, root = studioDataDirectory()) {
  if (!['extensions', 'plugins', 'skills'].includes(kind)) {
    throw new Error('隔离目录类型无效');
  }
  return path.join(root, STUDIO_CACHE_DIR, 'quarantine', kind);
}

function pluginDataDirectory(pluginId, extensionId, { root = studioDataDirectory(), create = false } = {}) {
  if (typeof pluginId !== 'string' || typeof extensionId !== 'string'
    || !/^[a-z0-9][a-z0-9._-]{0,127}$/i.test(pluginId)
    || !/^[a-z0-9][a-z0-9._-]{1,63}$/.test(extensionId)) {
    throw new Error('插件或扩展 ID 无效');
  }
  return managedDataSubdirectory(root, [STUDIO_MANAGED_DATA_DIR, PLUGIN_DATA_DIRECTORY, pluginId, extensionId], { create });
}

// Inside the Studio profile, a replaced directory must not redirect cleanup or
// writes into another plugin, a project, or a different user data location.
function managedDataSubdirectory(root, parts, { create = false } = {}) {
  if (create) fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  let current = root;
  for (const part of parts) {
    if (typeof part !== 'string' || !part || part === '.' || part === '..' || /[/\\:]/.test(part)) {
      throw new Error('Studio 数据目录名称无效');
    }
    current = path.join(current, part);
    if (create) {
      try { fs.mkdirSync(current, { mode: 0o700 }); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat && !create) return undefined;
    if (!stat?.isDirectory()) throw new Error('Studio 数据目录需要是普通目录');
  }
  return fs.realpathSync(current);
}

function globalInstructionFile() {
  return path.join(studioDataDirectory(), 'AGENTS.md');
}

function globalInstructionStatus() {
  try {
    return fs.statSync(globalInstructionFile()).isFile() ? 'present' : 'missing';
  } catch (error) {
    return error?.code === 'ENOENT' || error?.code === 'ENOTDIR'
      ? 'missing'
      : 'unreadable';
  }
}

module.exports = {
  DATABASE_NAME,
  DOWNLOADS_DIRECTORY,
  PLUGIN_CATALOG_CACHE_DIR,
  PLUGIN_DATA_DIRECTORY,
  PLUGIN_INSTALL_DIRECTORY,
  STUDIO_CACHE_DIR,
  STUDIO_DATA_DIRECTORY,
  STUDIO_DEV_DATA_DIRECTORY,
  STUDIO_LOGS_DIR,
  STUDIO_MANAGED_DATA_DIR,
  assertIsolatedTestPath,
  attachmentsDirectory,
  downloadsDirectory,
  extensionDataDirectory,
  extensionStateDirectory,
  globalInstructionFile,
  globalInstructionStatus,
  isDevDataRoot,
  isManagedPlanPath,
  logsDirectory,
  managedDataSubdirectory,
  modelCatalogsDirectory,
  planIconsDirectory,
  plansDirectory,
  pluginDataDirectory,
  projectDataDirectory,
  projectDataDirectoryName,
  quarantineDirectory,
  remoteHostCoversDirectory,
  remoteRunsBaseDir,
  speechDownloadsDirectory,
  speechModelsDirectory,
  studioDataDirectory,
  worktreesDirectory,
};

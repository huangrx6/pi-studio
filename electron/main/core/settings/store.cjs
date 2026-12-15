const path = require('node:path');
const { getStudioDatabase } = require('../studio-db.cjs');

const KEYS = Object.freeze({
  theme: 'studio.app.theme',
  windowBounds: 'studio.window.bounds',
  palette: 'studio.app.palette',
  radiusStyle: 'studio.app.radiusStyle',
  visualStyle: 'studio.app.visualStyle',
  menuBarEnabled: 'studio.app.menuBarEnabled',
  permissionMode: 'studio.permissions.mode',
  permissionPolicy: 'studio.permissions.policy',
  permissionProfiles: 'studio.permissions.profiles.v1',
  subagents: 'studio.subagents',
  harness: 'studio.harness',
  runtimePolicy: 'studio.runtime.policy',
  extensionRegistryUrl: 'studio.extensions.registryUrl',
  conversationExtensionUi: 'studio.extensions.conversationUi',
  conversationTitle: 'studio.conversation.title',
  logging: 'studio.app.logging',
});

const RESERVED_OBJECT_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function readSettingWithRecovery(key, fallback, normalize) {
  return getStudioDatabase().getSettingWithRecovery(key, fallback, normalize);
}

function canonicalWorkspaceKey(value) {
  const workspace = typeof value === 'string' ? value.trim() : '';
  return workspace && path.isAbsolute(workspace) ? path.resolve(workspace) : workspace;
}

function resolveWorkspaceScopeKey(value) {
  const workspace = canonicalWorkspaceKey(value);
  if (!workspace || !path.isAbsolute(workspace)) return workspace;
  try {
    const row = getStudioDatabase().db.prepare(
      'SELECT workspace FROM weave_managed_worktrees WHERE path = ? LIMIT 1',
    ).get(workspace);
    if (row && typeof row.workspace === 'string' && row.workspace.trim()) {
      return canonicalWorkspaceKey(row.workspace);
    }
  } catch { /* fallback to literal cwd */ }
  return workspace;
}

function absoluteScopedEntries(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([cwd, selected]) => (
      !RESERVED_OBJECT_KEYS.has(cwd)
      && typeof cwd === 'string'
      && path.isAbsolute(cwd)
        ? [[canonicalWorkspaceKey(cwd), selected]]
        : []
    )),
  );
}

function normalizeWorkspaceScope(cwd, required = false) {
  const workspace = typeof cwd === 'string' ? cwd.trim() : '';
  if (!workspace) {
    if (required) throw new Error('工作区权限范围需要绝对工作区路径');
    return '';
  }
  if (!path.isAbsolute(workspace)) {
    throw new Error('工作区权限范围需要绝对工作区路径');
  }
  return path.resolve(workspace);
}

function assertWorkspaceScope(cwd) {
  if (!cwd || !path.isAbsolute(cwd)) throw new Error('工作区权限范围需要绝对工作区路径');
  return path.resolve(cwd);
}

module.exports = {
  KEYS,
  RESERVED_OBJECT_KEYS,
  absoluteScopedEntries,
  assertWorkspaceScope,
  canonicalWorkspaceKey,
  clone,
  normalizeWorkspaceScope,
  readSettingWithRecovery,
  resolveWorkspaceScopeKey,
};

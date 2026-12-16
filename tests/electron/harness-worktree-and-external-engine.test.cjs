'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { closeStudioDatabase, getStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const {
  getHarnessProfile,
  getHarnessProfileById,
  saveHarnessProfile,
  selectHarnessProfile,
  resolveWorkspaceScopeKey,
  getPermissionProfilesSnapshot,
  selectPermissionProfile,
} = require('../../electron/main/core/app-settings.cjs');
const {
  saveToolProfile,
  selectToolProfile,
  resolveMainToolProfile,
} = require('../../electron/main/domains/tools/tool-profiles.cjs');
const { policyState } = require('../../electron/main/domains/permissions/mode.cjs');
const { getTeamSettings, saveTeamSettings } = require('../../electron/main/domains/team/team-store.cjs');
const {
  applyEngineSettingsToBot,
  resolveExternalEngineHarnessBlock,
  resolveExternalEngineOpenUIBlock,
} = require('../../electron/main/domains/team/engines/index.cjs');

function withIsolatedStudio(fn) {
  const prevUserData = process.env.PI_STUDIO_USER_DATA;
  const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-harness-scope-')));
  const userData = path.join(tmpDir, 'user-data');
  const workspaceDir = path.join(tmpDir, 'repo');
  const worktreeDir = path.join(tmpDir, 'worktrees', 'wt-1');
  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.mkdirSync(worktreeDir, { recursive: true });
  process.env.PI_STUDIO_USER_DATA = userData;
  closeStudioDatabase();
  try {
    return fn({ studio: getStudioDatabase(), workspaceDir, worktreeDir });
  } finally {
    closeStudioDatabase();
    if (prevUserData === undefined) delete process.env.PI_STUDIO_USER_DATA;
    else process.env.PI_STUDIO_USER_DATA = prevUserData;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

test('managed worktree paths inherit owning workspace Harness, Tool, and Permission profiles', () => {
  withIsolatedStudio(({ studio, workspaceDir, worktreeDir }) => {
    studio.upsertWorkspace({ cwd: workspaceDir, name: 'owner-repo' });
    const now = Date.now();
    studio.db.prepare(`
      INSERT INTO weave_managed_worktrees (
        id, parent_conversation_id, child_conversation_id, name, workspace,
        repository_root, storage_root, path, base_commit, branch_name, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'wt-1', 'conv-1', '', 'wt-1', workspaceDir,
      workspaceDir, '', worktreeDir, 'HEAD', 'pi-team/t1', 'active', now, now,
    );

    assert.equal(resolveWorkspaceScopeKey(worktreeDir), workspaceDir);

    // 1. Harness workspace binding
    const harnessSnap = saveHarnessProfile({
      cwd: workspaceDir,
      profile: {
        name: '工作区专属基线',
        customInstructions: '始终使用简体中文回答并附上变更清单。',
      },
    });
    const customHarness = harnessSnap.profiles.find((p) => p.name === '工作区专属基线');
    assert.ok(customHarness);
    selectHarnessProfile({ cwd: workspaceDir, id: customHarness.id, scope: 'workspace' });
    assert.equal(getHarnessProfile(worktreeDir).id, customHarness.id);
    assert.equal(getHarnessProfile(worktreeDir).customInstructions, '始终使用简体中文回答并附上变更清单。');

    // 2. Tool profile workspace binding
    const toolSnap = saveToolProfile({
      cwd: workspaceDir,
      profile: {
        name: '工作区精简工具',
        enabled: ['read', 'grep'],
      },
    });
    const customTool = toolSnap.profiles.find((p) => p.name === '工作区精简工具');
    assert.ok(customTool);
    selectToolProfile({ cwd: workspaceDir, id: customTool.id, scope: 'workspace' });
    assert.equal(resolveMainToolProfile(worktreeDir).id, customTool.id);

    // 3. Permission profile workspace binding
    const fullPerm = getPermissionProfilesSnapshot(workspaceDir).profiles.find((p) => p.policy?.preset === 'full');
    assert.ok(fullPerm);
    selectPermissionProfile({ cwd: workspaceDir, id: fullPerm.id, scope: 'workspace' });
    assert.equal(policyState({ cwd: worktreeDir }).mode, 'full');
  });
});

test('external CLI engine Harness injection is strictly opt-in via harnessProfileId', () => {
  withIsolatedStudio(({ workspaceDir }) => {
    const savedSnap = saveHarnessProfile({
      cwd: workspaceDir,
      profile: {
        name: '中文推理偏好',
        customInstructions: '默认使用简体中文回答与思考。',
      },
    });
    const profile = savedSnap.profiles.find((p) => p.name === '中文推理偏好');
    assert.ok(profile);
    assert.equal(getHarnessProfileById(profile.id)?.name, '中文推理偏好');

    // Default (unconfigured): zero injection.
    assert.equal(resolveExternalEngineHarnessBlock(''), '');
    assert.equal(resolveExternalEngineHarnessBlock('non-existent-id'), '');

    // Persist per-engine opt-in preference.
    const nextSettings = saveTeamSettings({
      engines: {
        codex: {
          enabled: true,
          defaultModel: '',
          defaultReasoning: 'default',
          defaultPermissionMode: 'cli_default',
          harnessProfileId: profile.id,
          extraArgs: '',
          binaryOverride: '',
        },
      },
    });
    assert.equal(nextSettings.engines.codex.harnessProfileId, profile.id);
    assert.equal(getTeamSettings().engines.codex.harnessProfileId, profile.id);

    const effectiveBot = applyEngineSettingsToBot(
      { engineId: 'codex', enginePermissionMode: 'cli_default' },
      getTeamSettings().engines.codex,
    );
    assert.equal(effectiveBot.harnessProfileId, profile.id);

    const block = resolveExternalEngineHarnessBlock(effectiveBot.harnessProfileId);
    assert.match(block, /中文推理偏好/);
    assert.match(block, /默认使用简体中文回答与思考/);

    // Disabling the `addendum` section suppresses injection cleanly.
    saveHarnessProfile({
      cwd: workspaceDir,
      profile: {
        ...profile,
        sections: { ...profile.sections, addendum: false },
      },
    });
    assert.equal(resolveExternalEngineHarnessBlock(profile.id), '');

    // External engine OpenUI prompt respects boardAutoDraw and openui section switch.
    const openuiBlock = resolveExternalEngineOpenUIBlock('', workspaceDir, '');
    assert.match(openuiBlock, /```openui/);
    assert.equal(resolveExternalEngineOpenUIBlock('', workspaceDir, '```openui\nroot = Card([])\n```'), '');

    saveTeamSettings({ boardAutoDraw: false });
    assert.equal(resolveExternalEngineOpenUIBlock('', workspaceDir, ''), '');
    saveTeamSettings({ boardAutoDraw: true });

    saveHarnessProfile({
      cwd: workspaceDir,
      profile: {
        ...profile,
        sections: { ...profile.sections, openui: false },
      },
    });
    assert.equal(resolveExternalEngineOpenUIBlock(profile.id, workspaceDir, ''), '');
  });
});

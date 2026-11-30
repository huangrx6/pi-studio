const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-subagents-'));
process.env.PI_STUDIO_DB = path.join(temporary, 'studio.sqlite');

const {
  hasAvailableSubagentExtension,
  normalizeConfig,
  saveSubagentSettings,
  subagentSettings,
} = require('../../electron/main/domains/subagents/index.cjs');
const {
  getSubagentConfig,
  setSubagentConfig,
} = require('../../electron/main/core/app-settings.cjs');
const { closeStudioDatabase, getStudioDatabase } = require('../../electron/main/core/studio-db.cjs');

test.after(() => {
  closeStudioDatabase();
  fs.rmSync(temporary, { recursive: true, force: true });
});

test('subagent config accepts supported values and rejects contradictory limits', () => {
  const input = JSON.parse(`{
    "defaultModel": " provider/model ",
    "defaultThinking": "high",
    "maxThinking": "turbo",
    "allowedTools": ["read", "read", "bad tool", "subagent"]
  }`);
  assert.deepEqual(normalizeConfig(input), {
    defaultModel: 'provider/model',
    defaultProvider: 'provider',
    defaultThinking: 'high',
    maxThinking: '',
    allowedTools: ['read', 'subagent'],
    backgroundEnabled: true,
    defaultMode: 'foreground',
    supervisorEnabled: true,
    maxConcurrent: 4,
    globalMaxConcurrent: 4,
    maxSpawns: 32,
    waitTimeoutMs: 30_000,
    taskTimeoutMs: 1_800_000,
    supervisorTimeoutMs: 600_000,
    worktreeIsolation: 'background',
    worktreeParent: '',
    worktreeLimit: 8,
    budgetTokens: 100_000,
    budgetCostUsd: 1,
    budgetAction: 'stop',
  });
  assert.throws(
    () => normalizeConfig({ defaultThinking: 'high', maxThinking: 'low' }),
    /默认 thinking 不能高于/,
  );
});

test('builtin subagent readiness follows the manifest id behind a scoped host row', () => {
  assert.equal(hasAvailableSubagentExtension([{
    id: 'builtin:studio-subagents',
    scope: 'builtin',
    manifest: { id: 'studio-subagents' },
    enabled: true,
    available: true,
  }]), true);
  assert.equal(hasAvailableSubagentExtension([{
    id: 'builtin:studio-subagents',
    scope: 'builtin',
    manifest: { id: 'studio-subagents' },
    enabled: true,
    available: false,
  }]), false);
});

test('subagent defaults persist in Studio SQLite by user and workspace scope', async () => {
  const workspace = path.join(temporary, 'workspace');
  fs.mkdirSync(workspace);

  const user = await saveSubagentSettings(workspace, 'user', {
    defaultModel: 'provider/fast',
    defaultThinking: 'medium',
    maxThinking: 'high',
    allowedTools: ['read', 'grep'],
  });
  assert.equal(user.user.defaultModel, 'provider/fast');
  assert.equal(user.user.defaultThinking, 'medium');
  assert.deepEqual(user.user.allowedTools, ['read', 'grep']);
  assert.equal(user.user.backgroundEnabled, true);
  assert.equal(user.user.defaultMode, 'foreground');
  assert.equal(user.user.supervisorEnabled, true);
  assert.equal(user.user.maxConcurrent, 4);

  const userSnapshot = await subagentSettings(workspace);
  const project = await saveSubagentSettings(workspace, 'project', {
    ...userSnapshot.user,
    defaultModel: 'provider/project',
    defaultThinking: 'low',
  });
  assert.equal(project.project.defaultModel, 'provider/project');
  assert.equal(project.project.defaultThinking, 'low');

  assert.equal(getSubagentConfig('user').defaultModel, 'provider/fast');
  assert.equal(getSubagentConfig('project', workspace).defaultModel, 'provider/project');

  setSubagentConfig('user', '', {
    ...getSubagentConfig('user'),
    defaultThinking: 'xhigh',
    maxThinking: 'xhigh',
  });
  const inherited = await subagentSettings(workspace);
  assert.equal(inherited.user.defaultThinking, 'xhigh');
  assert.equal(inherited.project.defaultThinking, 'low');
  assert.equal(inherited.project.maxThinking, 'xhigh');
});

test('legacy full project snapshots stop freezing inherited user changes', async () => {
  const workspace = path.join(temporary, 'legacy-workspace');
  fs.mkdirSync(workspace);
  const legacyUser = normalizeConfig({
    defaultModel: 'provider/fast',
    defaultThinking: 'medium',
    maxThinking: 'high',
    allowedTools: ['read'],
  });
  getStudioDatabase().setSetting('studio.subagents', {
    user: legacyUser,
    projects: {
      [workspace]: {
        ...legacyUser,
        defaultModel: 'provider/project',
        defaultThinking: 'low',
      },
    },
  });

  setSubagentConfig('user', '', {
    ...legacyUser,
    defaultThinking: 'xhigh',
    maxThinking: 'xhigh',
  });

  const project = getSubagentConfig('project', workspace);
  assert.equal(project.defaultModel, 'provider/project');
  assert.equal(project.defaultThinking, 'low');
  assert.equal(Object.hasOwn(project, 'maxThinking'), false);
  assert.equal(Object.hasOwn(project, 'allowedTools'), false);
  assert.equal(
    getStudioDatabase().getSetting('studio.subagents', {}).version,
    2,
  );
});

test('subagent runtime controls are normalized and bounded', () => {
  assert.deepEqual(normalizeConfig({
    backgroundEnabled: false,
    defaultMode: 'background',
    supervisorEnabled: true,
    maxConcurrent: 6,
    maxSpawns: 12,
    waitTimeoutMs: 45_000,
    worktreeIsolation: 'background',
    worktreeLimit: 8,
    budgetTokens: 0,
    budgetCostUsd: 0,
    budgetAction: 'warn',
  }), {
    defaultModel: '',
    defaultProvider: '',
    defaultThinking: '',
    maxThinking: '',
    allowedTools: [],
    backgroundEnabled: false,
    defaultMode: 'foreground',
    supervisorEnabled: false,
    maxConcurrent: 6,
    globalMaxConcurrent: 4,
    maxSpawns: 12,
    waitTimeoutMs: 45_000,
    taskTimeoutMs: 1_800_000,
    supervisorTimeoutMs: 600_000,
    worktreeIsolation: 'background',
    worktreeParent: '',
    worktreeLimit: 8,
    budgetTokens: 0,
    budgetCostUsd: 0,
    budgetAction: 'warn',
  });
  assert.throws(
    () => normalizeConfig({ maxConcurrent: 0 }),
    /整数/,
  );
  assert.throws(
    () => normalizeConfig({ waitTimeoutMs: 601_000 }),
    /整数/,
  );
  assert.throws(
    () => normalizeConfig({ worktreeLimit: 33 }),
    /整数/,
  );
  assert.equal(normalizeConfig({ worktreeLimit: 50 }, { strict: false }).worktreeLimit, 32);
});

test('project subagent settings reject a relative workspace', () => {
  assert.throws(
    () => saveSubagentSettings('relative/path', 'project', {}),
    /工作区无效/,
  );
});

test('explicit project overrides survive user defaults passing through the same value', () => {
  const workspace = path.join(temporary, 'explicit-overrides');
  setSubagentConfig('user', '', { maxConcurrent: 4 });
  setSubagentConfig('project', workspace, { maxConcurrent: 6 });
  setSubagentConfig('user', '', { maxConcurrent: 6 });
  assert.equal(getSubagentConfig('project', workspace).maxConcurrent, 6);
  setSubagentConfig('user', '', { maxConcurrent: 8 });
  assert.equal(getSubagentConfig('project', workspace).maxConcurrent, 6);
});

test('workspace subagent writes use one canonical key and reject unknown scopes', () => {
  const workspace = path.join(temporary, 'canonical-workspace');
  const variant = `${workspace}${path.sep}missing${path.sep}..${path.sep}`;
  setSubagentConfig('project', variant, { maxConcurrent: 6 });
  assert.equal(getSubagentConfig('project', `${workspace}${path.sep}`).maxConcurrent, 6);
  const stored = getStudioDatabase().getSetting('studio.subagents', {});
  assert.equal(Object.hasOwn(stored.projects, workspace), true);
  assert.equal(Object.hasOwn(stored.projects, variant), false);
  assert.throws(
    () => setSubagentConfig('session', workspace, { maxConcurrent: 4 }),
    /设置范围无效/,
  );
});

const { after, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-role-library-'));
process.env.PI_STUDIO_USER_DATA = directory;
process.env.PI_STUDIO_DB = path.join(directory, 'studio.sqlite');
const { closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { listSubagentProfiles, removeSubagentProfile, resolveProfileMentions, roleHarness, saveSubagentProfile } =
  require('../../electron/main/domains/subagents/index.cjs');
after(() => { closeStudioDatabase(); fs.rmSync(directory, { recursive: true, force: true }); });

test('saved roles survive reopen, rename, concurrent editing and deletion without stale draft routing', () => {
  const starters = listSubagentProfiles();
  assert.equal(starters.length, 2);
  const draft = { ...starters[0], name: '审阅 [A] 100%', id: '', avatarId: 'weave-35',
    model: 'studio/review', harnessId: '', skills: [], mcpServers: ['manuals', 'manuals'] };
  const role = saveSubagentProfile(draft).at(-1);
  assert.deepEqual(role.mcpServers, ['manuals']);
  assert.deepEqual(role.skills, []);
  assert.equal(role.revision, 1);
  closeStudioDatabase();
  assert.deepEqual(listSubagentProfiles().at(-1), role);
  assert.throws(() => saveSubagentProfile(draft), /同名/);
  assert.throws(() => saveSubagentProfile({ ...role, skills: {} }), /选择无效/);
  assert.throws(() => roleHarness({ ...role, harnessId: 'deleted-harness' }, directory), /已不存在/);
  const updated = saveSubagentProfile({ ...role, name: '复核 | 资料', avatarId: 'weave-05', skills: null }).at(-1);
  assert.equal(updated.id, role.id);
  assert.equal(updated.revision, 2);
  assert.throws(() => saveSubagentProfile(role), /已经更新/);
  assert.throws(() => removeSubagentProfile(role), /已经更新/);
  const old = '@[agent:' + role.id + '|weave-35|old]';
  const filename = '@' + JSON.stringify('docs/' + old + ' draft.md');
  const text = '请' + old + ' 检查 ' + filename + ' 并回复 ' + old;
  const result = resolveProfileMentions(text, true);
  const hash = '#' + old.slice(1);
  const current = resolveProfileMentions(hash, true);
  assert.match(current.readable, /^#复核/);
  assert.equal(current.routing, result.routing);
  assert.equal(resolveProfileMentions(hash + ' ' + old, true).routing, current.routing);
  assert.equal(result.readable, '请@复核 | 资料 检查 ' + filename + ' 并回复 @复核 | 资料');
  assert.ok(result.display.includes('|weave-05|复核 %7C 资料]'));
  assert.equal(result.routing.split('\n').filter(row => row.includes(role.id)).length, 1);
  assert.throws(() => resolveProfileMentions(text, false), /启用 subagent/);
  removeSubagentProfile(updated);
  assert.throws(() => resolveProfileMentions(text, true), /已不存在/);
  assert.deepEqual(resolveProfileMentions(filename, false), { display: filename, readable: filename, routing: '' });
  for (const starter of starters) removeSubagentProfile(starter);
  closeStudioDatabase();
  assert.deepEqual(listSubagentProfiles(), []);
});

test('one catalog ships exactly 36 unique vector portraits and allocates all before repeating', () => {
  const { avatarCatalog, assignAvatar } = require('../../electron/main/domains/subagents/avatars.cjs');
  const ids = Object.keys(avatarCatalog);
  const dir = path.join(__dirname, '../../web/src/features/subagents/avatars');
  assert.equal(ids.length, 36);
  assert.deepEqual(fs.readdirSync(dir).sort(), ids.map(id => id + '.svg'));
  const contents = ids.map(id => fs.readFileSync(path.join(dir, id + '.svg'), 'utf8'));
  assert.ok(contents.every(file => file.startsWith('<svg')));
  assert.equal(new Set(contents).size, 36);
  const agents = {};
  for (const [conversationId, id] of ids.entries()) {
    const avatarId = assignAvatar(agents, conversationId, () => 0);
    assert.equal(avatarId, id);
    agents[conversationId] = { conversationId, avatarId };
  }
  assert.equal(assignAvatar(agents, 37, () => 0), ids[0]);
});

test('role overrides stay sparse across save, legacy edits and changes to workspace defaults', () => {
  const { normalizeRoleOverrides, resolveRoleDefaults } = require('../../electron/main/domains/subagents/subagent-config.cjs');
  const draft = { name: '值继承检查', avatarId: 'weave-01', model: 'parent', description: '配置验证', instructions: '',
    mcpServers: null, skills: null, harnessId: '' };
  const shared = { allowedTools: ['read'], budgetTokens: 2000, defaultThinking: 'high', maxSpawns: 6 };
  const project = { maxSpawns: 3 };
  const first = saveSubagentProfile(draft).at(-1);
  assert.deepEqual(first.runtimeOverrides, {});
  const overrides = { allowedTools: [], budgetTokens: 0, backgroundEnabled: false, defaultThinking: '', waitTimeoutMs: 12500 };
  const updated = saveSubagentProfile({ ...first, runtimeOverrides: overrides }).at(-1);
  closeStudioDatabase();
  const { runtimeOverrides, ...legacyEditor } = listSubagentProfiles().at(-1);
  assert.deepEqual(runtimeOverrides, overrides);
  assert.deepEqual(saveSubagentProfile({ ...legacyEditor, name: '旧版编辑' }).at(-1).runtimeOverrides, overrides);
  const run = resolveRoleDefaults(shared, project, overrides);
  for (const [key, value] of Object.entries(overrides)) assert.deepEqual(run[key], value);
  assert.equal(run.maxSpawns, 3);
  assert.equal(resolveRoleDefaults(shared, { maxSpawns: 8 }, overrides).maxSpawns, 8);
  const current = listSubagentProfiles().find(row => row.id === updated.id);
  const reset = saveSubagentProfile({ ...current, runtimeOverrides: {} }).at(-1);
  assert.equal(resolveRoleDefaults(shared, project, reset.runtimeOverrides).budgetTokens, 2000);
  for (const invalid of [{ defaultThinking: 'extreme' }, { budgetTokens: -1 }, { worktreeParent: 'relative' },
    { maxConcurrent: 1.5 }, { allowedTools: ['mcp__manual__write'] }, { allowedTools: ['subagent_stop'] },
    { defaultThinking: 'high', maxThinking: 'low' }, { allowedTools: 'all' }, { backgroundEnabled: 0 }]) {
    assert.throws(() => normalizeRoleOverrides(invalid));
  }
});

test('role tools intersect every parent tool surface, including deferred MCP and shadowed file tools', () => {
  const { childToolsFor, childExtensionsFor } = require('../../electron/main/domains/subagents/role-runtime.cjs');
  const { resolveRoleDefaults } = require('../../electron/main/domains/subagents/subagent-config.cjs');
  const tool = name => ({ name });
  const docs = { name: 'mcp__docs__lookup', deferred: true };
  const other = { name: 'mcp__other__create', deferred: true };
  const extensions = [
    { name: 'coding-tools', tools: ['read', 'write', 'bash'].map(tool) },
    { name: 'studio-filesystem-tools', tools: ['ls', 'grep'].map(tool) },
    { name: 'studio-mcp:docs', tools: [docs] }, { name: 'studio-mcp:other', tools: [other] },
    { name: 'studio-mcp-catalog', tools: [] }, { name: 'tool-search', tools: [tool('tool_search')] },
  ];
  const parent = { extensions, tools: ['read', 'write', 'tool_search'].map(tool),
    callable: ['read', 'write', 'bash', 'ls'].map(tool), deferred: [docs, other] };
  const select = (allowedTools, agent = parent) => {
    const role = { mcpServers: ['docs'], runtimeOverrides: { allowedTools } };
    const defaults = resolveRoleDefaults({ allowedTools: ['read'] }, {}, role.runtimeOverrides);
    return childToolsFor(agent, defaults, null, role);
  };
  const names = tools => tools.map(t => t.name).sort();
  assert.deepEqual(names(select('read-only').enabledTools), ['ls', 'read']);
  assert.deepEqual(names(select('read-write').enabledTools), ['ls', 'read', 'write']);
  assert.deepEqual(names(select('read-write').modelTools), ['read', 'write']);
  assert.deepEqual(names(select('parent').enabledTools), ['bash', 'ls', 'mcp__docs__lookup', 'read', 'tool_search', 'write']);
  assert.deepEqual(names(select([]).enabledTools), ['mcp__docs__lookup', 'tool_search']);
  const shadowed = { ...parent, extensions: [...extensions, { name: 'external', tools: [tool('read'), docs] }] };
  assert.deepEqual(names(select('read-only', shadowed).enabledTools), ['ls']);
  assert.deepEqual(names(select([], shadowed).enabledTools), []);
  const channel = { name: 'studio-subagent-channel' };
  assert.ok(!childExtensionsFor(parent, { runtimeOverrides: { allowedTools: 'read-only' } }, channel)
    .some(extension => extension.name.startsWith('studio-mcp')));
  const withLongTask = {
    ...parent,
    extensions: [...extensions, { name: 'studio-long-task', tools: [tool('long_task')] }],
    tools: [...parent.tools, tool('long_task')],
  };
  assert.ok(!childExtensionsFor(withLongTask, null, channel).some(extension => extension.name === 'studio-long-task'));
  const supervisor = tool('contact_supervisor');
  const fg = childToolsFor(withLongTask, resolveRoleDefaults({ supervisorEnabled: true }, {}), supervisor, null, { background: false });
  assert.ok(!fg.enabledTools.some(item => item.name === 'long_task' || item.name === 'contact_supervisor'));
  const bg = childToolsFor(withLongTask, resolveRoleDefaults({ supervisorEnabled: true }, {}), supervisor, null, { background: true });
  assert.ok(!bg.enabledTools.some(item => item.name === 'long_task'));
  assert.ok(bg.enabledTools.some(item => item.name === 'contact_supervisor'));
});

test('role budget and spawn overrides count that role in the invoking conversation', () => {
  const { assertBudgetAvailable, assertSpawnAvailable } = require('../../electron/main/domains/subagents/role-runtime.cjs');
  const { getStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
  const state = { agents: { a: { profileId: 'review', conversationId: 31 }, b: { profileId: 'write', conversationId: 32 } } };
  const db = getStudioDatabase();
  db.recordMetricRequest({ requestId: 'role-review', conversationId: '31', input: 5 });
  db.recordMetricRequest({ requestId: 'role-write', conversationId: '32', input: 200 });
  const defaults = { budgetTokens: 10, budgetAction: 'stop', maxSpawns: 2 };
  const profile = { id: 'review', name: '审阅', runtimeOverrides: defaults };
  const parent = { budgetTokens: 300, budgetCostUsd: 0, budgetAction: 'stop' };
  assert.equal(assertBudgetAvailable(1, defaults, state, profile, parent).tokens, 5);
  assert.doesNotThrow(() => assertSpawnAvailable(defaults, state, profile));
  assert.throws(() => assertSpawnAvailable(defaults, state, profile, { maxSpawns: 2 }), /最多创建 2 个子智能体/);
  assert.doesNotThrow(() => assertSpawnAvailable(defaults, state, profile, { maxSpawns: 3 }));
  assert.throws(() => assertBudgetAvailable(1, defaults, state, profile, { ...parent, budgetTokens: 100 }), /子智能体预算已用尽/);
  const unlimited = { ...profile, runtimeOverrides: { budgetTokens: 0, budgetCostUsd: 0, budgetAction: 'warn' } };
  assert.throws(() => assertBudgetAvailable(1, unlimited.runtimeOverrides, state, unlimited, defaults), /子智能体预算已用尽/);
  assert.throws(() => assertSpawnAvailable(defaults, state, null), /最多创建/);
  db.recordMetricRequest({ requestId: 'role-review-more', conversationId: '31', input: 6 });
  assert.match(assertBudgetAvailable(1, { ...defaults, budgetAction: 'warn' }, state, profile, parent).warning, /审阅/);
  assert.throws(() => assertBudgetAvailable(1, defaults, state, profile, parent), /审阅/);

});

test('the queue starts the oldest eligible role within the shared concurrency limit', async () => {
  const { createReporter, emptyRegistry } = require('../../electron/main/domains/subagents/index.cjs');
  const role = saveSubagentProfile({ name: '串行审阅', description: '逐项审阅变更', avatarId: 'weave-01', model: 'parent',
    instructions: '', mcpServers: null, skills: null, harnessId: '', runtimeOverrides: { maxConcurrent: 1 } }).at(-1);
  const state = emptyRegistry();
  const durable = { defineDoc: doc => doc, defineTask: task => task };
  let nextId = 10;
  const tx = { doc: async () => state, createTask: async () => ++nextId };
  const add = async (name, profileId) => {
    const conversationId = ++nextId;
    const requestKey = 'tool:' + name;
    state.agents[name] = { name, conversationId, profileId };
    await createReporter({ tx, durable, parentConversationId: 1, maximum: 2, name, requestKey,
      conversationId, message: name, followUp: false, firstInput: true, now: nextId });
    return state.reporters[requestKey];
  };
  try {
    const firstReview = await add('first-review', role.id);
    const nextReview = await add('next-review', role.id);
    const other = await add('other');
    const nextOther = await add('next-other');
    assert.deepEqual([firstReview, nextReview, other, nextOther].map(record => record.status),
      ['running', 'queued', 'running', 'queued']);
    Object.assign(firstReview, { active: false, status: 'completed' });
    const last = await add('last');
    assert.deepEqual([nextReview, other, nextOther, last].map(record => record.status),
      ['running', 'running', 'queued', 'queued']);
  } finally {
    removeSubagentProfile(role);
  }
});

test('roleModelSettings resolves unique bare model IDs, accepts inherit tokens, and gives actionable errors', () => {
  const { roleModelSettings } = require('../../electron/main/domains/subagents/role-runtime.cjs');
  const catalog = [
    { provider: 'anthropic', id: 'claude-sonnet-4-5' },
    { provider: 'zhipu', id: 'glm-5.4' },
    { provider: 'openai', id: 'shared-model' },
    { provider: 'azure', id: 'shared-model' },
  ];
  const models = {
    getModels: () => catalog,
    getModel: (provider, id) => catalog.find(item => item.provider === provider && item.id === id),
  };
  const piAi = { getSupportedThinkingLevels: () => ['low', 'medium', 'high'] };
  const parent = { model: { provider: 'zhipu', modelId: 'glm-5.4' }, thinkingLevel: 'medium' };
  const defaults = { defaultModel: '', defaultThinking: '', maxThinking: '' };

  // Bare modelId uniquely matching an enabled model resolves automatically.
  assert.deepEqual(
    roleModelSettings({ model: 'claude-sonnet-4-5' }, null, defaults, models, piAi, parent).requestedModel,
    { provider: 'anthropic', modelId: 'claude-sonnet-4-5' },
  );

  // Bare modelId matching parent provider wins even if another provider also has it.
  assert.deepEqual(
    roleModelSettings({ model: 'shared-model' }, null, defaults, models, piAi, {
      ...parent,
      model: { provider: 'openai', modelId: 'gpt-5' },
    }).requestedModel,
    { provider: 'openai', modelId: 'shared-model' },
  );

  // Ambiguous bare modelId lists available provider/modelId candidates and hints omitting model.
  assert.throws(
    () => roleModelSettings({ model: 'shared-model' }, null, defaults, models, piAi, parent),
    /openai\/shared-model.*azure\/shared-model.*省略 model/,
  );

  // Inherit sentinel tokens fall back cleanly instead of throwing.
  for (const token of ['inherit', 'parent', 'default', '  ']) {
    assert.equal(roleModelSettings({ model: token }, null, defaults, models, piAi, parent).requestedModel, undefined);
  }

  // Unknown bare modelId and unknown provider/modelId guide the caller to omit model.
  assert.throws(
    () => roleModelSettings({ model: 'nonexistent-sonnet' }, null, defaults, models, piAi, parent),
    /provider\/modelId.*请省略 model.*zhipu\/glm-5\.4/,
  );
  assert.throws(
    () => roleModelSettings({ model: 'anthropic/missing' }, null, defaults, models, piAi, parent),
    /不存在或尚未启用.*请省略 model.*zhipu\/glm-5\.4/,
  );
});

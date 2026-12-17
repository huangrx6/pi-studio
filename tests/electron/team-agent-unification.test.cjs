'use strict';

// This suite mutates global profiles and migration flags, even when run by itself.
require('./helpers/isolated-studio-data.cjs');

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { getStudioDatabase, closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const {
  listSubagentProfiles,
  saveSubagentProfile,
} = require('../../electron/main/domains/subagents/index.cjs');
const {
  listTeamBots,
  getTeamBot,
  saveTeamBot,
  deleteTeamBot,
  saveTeamBotTemplate,
} = require('../../electron/main/domains/team/team-store.cjs');
const { createThread } = require('../../electron/main/domains/team/team-thread-store.cjs');
const { expandRoleMentionsForExternalEngine } = require('../../electron/main/domains/team/team-turn-context.cjs');

test('legacy team_bots migrate cleanly into canonical subagent profiles, share one unified catalog, and satisfy thread FKs', () => {
  const studio = getStudioDatabase();
  const legacyId = '11111111-1111-4111-8111-111111111111';
  const now = Date.now();

  // Reset migration flag and seed a legacy team_bots row as on an upgraded user machine.
  studio.setSetting('studio.team.unifiedRolesMigrated.v1', false);
  studio.db.prepare(`
    INSERT OR REPLACE INTO weave_team_bots(
      id, name, title, avatar_id, role_kind, description, instructions, model,
      default_isolation, auto_accept_tasks, engine_id, engine_model, engine_reasoning,
      engine_permission_mode, engine_launch_mode, execution_host_id, capability_mode,
      enable_team_mcp, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    legacyId, 'Team Leader', '架构主控', 'anime-lead-mina', 'lead',
    '负责拆解任务与代码审查', '先明确边界再动手', '',
    'worktree', 1, 'codex', 'gpt-5', 'high',
    'cli_default', 'chat', 'local', 'cli_native', 1, now, now,
  );

  // Add a pure subagent role (no team_bots row).
  const createdRole = saveSubagentProfile({
    name: '产品经理测试角色',
    avatarId: 'weave-01',
    model: 'openai/gpt-4o',
    description: '整理需求范围与验收条件',
    instructions: '先列出核心用户路径与边界条件。',
    mcpServers: null,
    skills: null,
    harnessId: '',
  }).find(r => r.name === '产品经理测试角色');
  assert.ok(createdRole);

  // Listing unified agents lifts legacy team_bots into subagentProfiles and exposes both together.
  const unified = listTeamBots();
  const leader = unified.find(a => a.id === legacyId);
  const pm = unified.find(a => a.id === createdRole.id);
  assert.ok(leader, 'legacy Team Leader should be present in unified list');
  assert.equal(leader.engineId, 'codex');
  assert.equal(leader.engineModel, 'gpt-5');
  assert.equal(leader.avatarId, 'weave-01');

  assert.ok(pm, 'pure subagent role should appear directly in unified executor list');
  assert.equal(pm.engineId, 'pi-studio');
  assert.equal(pm.engineModel, 'openai/gpt-4o');
  assert.equal(pm.avatarId, 'weave-01');

  // Legacy Team Leader is now also in subagentProfiles (so # agent picker shows it!).
  const profiles = listSubagentProfiles();
  assert.ok(profiles.some(p => p.id === legacyId && p.name === 'Team Leader'));

  // Creating a thread bound to the pure subagent role materializes its FK binding row seamlessly.
  const tmpWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-unified-agent-ws-'));
  try {
    studio.upsertWorkspace({ cwd: tmpWorkspace, name: 'UnifiedTest' });
    const thread = createThread(tmpWorkspace, {
      title: 'PM 需求梳理',
      botPresetId: createdRole.id,
    });
    assert.equal(thread.botPresetId, createdRole.id);
    assert.equal(thread.engineId, 'pi-studio');
    assert.equal(thread.model, 'openai/gpt-4o');
  } finally {
    fs.rmSync(tmpWorkspace, { recursive: true, force: true });
  }

  // Saving via saveTeamBot updates both Role SSOT and Execution Binding atomically.
  const saved = saveTeamBot({
    name: '全栈联合工程师',
    description: '前后端一体化交付',
    instructions: '保持最小改动与完整测试。',
    engineId: 'opencode',
    engineModel: 'deepseek-v4.1-flash',
    roleKind: 'worker',
  });
  assert.ok(getTeamBot(saved.id));
  assert.ok(listSubagentProfiles().some(p => p.id === saved.id && p.name === '全栈联合工程师'));

  // Deleting removes from both layers cleanly.
  deleteTeamBot(saved.id);
  assert.equal(getTeamBot(saved.id), null);
  assert.equal(listSubagentProfiles().some(p => p.id === saved.id), false);

  // External CLI engine expands #[agent:...] mentions into readable names + role guidance.
  const mention = `请 #[agent:${createdRole.id}|weave-01|产品经理测试角色] 评估 @"docs/#[agent:${createdRole.id}|weave-01|x].md"`;
  const expanded = expandRoleMentionsForExternalEngine(mention);
  assert.ok(expanded.text.startsWith('请 #产品经理测试角色 评估 @"docs/'));
  assert.match(expanded.roleGuidance, /产品经理测试角色/);
  assert.match(expanded.roleGuidance, /先列出核心用户路径与边界条件/);

  // Cleanup test records.
  deleteTeamBot(legacyId);
  deleteTeamBot(createdRole.id);
  closeStudioDatabase();
});

const roles = require('../../electron/main/domains/subagents/index.cjs');
const { updateThread, getThread } = require('../../electron/main/domains/team/team-thread-store.cjs');
const orchestrator = require('../../electron/main/domains/team/team-thread-orchestrator.cjs');

function workspace(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-agent-'));
  getStudioDatabase().upsertWorkspace({ cwd, name: 'Agent test' });
  t.after(() => {
    closeStudioDatabase();
    fs.rmSync(cwd, { recursive: true, force: true });
  });
  return cwd;
}

test('upgrade preserves historical thread references, long fields, resource choices and legacy budgets', t => {
  const cwd = workspace(t);
  const studio = getStudioDatabase();
  studio.setSetting('studio.team.unifiedRolesMigrated.v1', false);
  studio.setSetting('studio.team.unifiedRolesMigrated.v2', false);
  const id = '33333333-3333-4333-8333-333333333333';
  const name = '架构师'.repeat(26);
  const description = '核对接口'.repeat(100);
  studio.db.prepare(`INSERT INTO weave_team_bots(id,name,avatar_id,description,engine_id,engine_model,
    runtime_overrides_json,skills_json,mcp_servers_json) VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(id, name, 'anime-lead-mina', description, 'pi-studio', 'vendor/legacy',
      JSON.stringify({ thinkingLevel: 'high', worktreeIsolation: 'auto', maxTurns: 21 }), '[]', 'null');
  const thread = createThread(cwd, { title: '历史记录' });
  studio.db.prepare('UPDATE weave_team_threads SET bot_preset_id=? WHERE id=?').run(id, thread.id);
  const agent = getTeamBot(id);
  assert.equal(agent.name, name);
  assert.equal(agent.description, description);
  assert.equal(agent.model, 'vendor/legacy');
  assert.equal(agent.runtimeOverrides.defaultThinking, 'high');
  assert.equal(agent.runtimeOverrides.worktreeIsolation, 'background');
  assert.deepEqual(agent.skills, []);
  assert.equal(agent.mcpServers, null);
  assert.equal(studio.getSetting('studio.team.unmappedRoleOptions.v2', {})[id].maxTurns, 21);
  assert.equal(studio.db.prepare('SELECT name FROM weave_team_bots WHERE id=?').get(id).name, '');
  studio.setSetting('studio.team.unifiedRolesMigrated.v2', false);
  assert.deepEqual(getTeamBot(id), agent);
  assert.equal(getThread(thread.id).botPresetId, id);
  assert.deepEqual(studio.db.prepare('PRAGMA foreign_key_check').all(), []);
  deleteTeamBot(id, agent.revision);
  assert.equal(getThread(thread.id).title, '历史记录');
  assert.ok(!getThread(thread.id).botPresetId);
});

test('switching an existing thread to an unbound role creates only an FK and never shadows changes', t => {
  const cwd = workspace(t);
  const thread = createThread(cwd, { title: '旧会话', engineId: 'codex', model: 'old-cli', isolation: 'workspace' });
  const role = saveTeamBot({ name: '未绑定角色', avatarId: 'weave-09', model: 'vendor/base' });
  assert.equal(role.hasExecutionBinding, false);
  updateThread(thread.id, { engineSessionId: 'stale' });
  const next = updateThread(thread.id, { botPresetId: role.id });
  assert.equal(next.engineId, 'pi-studio');
  assert.equal(next.model, 'vendor/base');
  assert.ok(!next.engineSessionId);
  assert.deepEqual(getTeamBot(role.id), role);
  const template = saveTeamBotTemplate({ name: '保留头像', avatarId: role.avatarId });
  assert.equal(template.avatarId, role.avatarId);
  saveSubagentProfile({ ...role, avatarId: 'weave-01', model: 'vendor/edited' });
  const edited = getTeamBot(role.id);
  assert.equal(edited.engineModel, 'vendor/edited');
  assert.equal(edited.avatarId, 'weave-01');
  assert.equal(edited.hasExecutionBinding, false);
  roles.removeSubagentProfile(edited);
  assert.equal(getTeamBot(role.id), null);
  assert.ok(!listTeamBots().some(a => a.id === role.id));
  assert.throws(() => saveTeamBot(edited), /不存在/);
});

test('changes to role and binding use one revision and transaction, and resetting preserves role configuration', t => {
  workspace(t);
  const role = saveTeamBot({ name: '事务角色', engineId: 'pi-studio', engineModel: '', model: 'vendor/model',
    skills: [], mcpServers: [], harnessId: 'custom', permissionProfileId: 'perm', toolProfileId: 'tools',
    runtimeOverrides: { defaultThinking: 'medium', maxThinking: 'high' } });
  assert.equal(role.engineModel, 'vendor/model');
  const cli = saveTeamBot({ id: role.id, revision: role.revision, engineId: 'codex', engineModel: 'cli' });
  assert.equal(cli.engineModel, 'cli');
  assert.equal(cli.model, 'vendor/model');
  assert.throws(() => saveTeamBot({ ...role, name: '过时写入' }), /已经更新/);
  assert.throws(() => deleteTeamBot(role.id, role.revision), /已经更新/);
  assert.throws(() => saveTeamBot({ ...cli, name: '无效写入', engineId: 'missing' }), /执行引擎/);
  assert.deepEqual(getTeamBot(role.id), cli);
  const reset = saveTeamBot({ id: cli.id, revision: cli.revision, hasExecutionBinding: false });
  assert.equal(reset.hasExecutionBinding, false);
  assert.equal(reset.engineModel, 'vendor/model');
  for (const key of ['skills', 'mcpServers', 'model', 'harnessId', 'permissionProfileId', 'toolProfileId', 'runtimeOverrides']) {
    assert.deepEqual(reset[key], role[key], key);
  }
});

test('a thread started by role ID inherits its execution settings and external mentions apply only to this turn', async t => {
  const cwd = workspace(t);
  const role = saveTeamBot({ name: '调研', instructions: '仅此回合的调研指令'.repeat(170) + '结束标志' });
  const mention = `#[agent:${role.id}|weave-09|调研]`;
  const bot = saveTeamBot({ name: '执行角色', engineId: 'codex', engineModel: 'cli-test',
    enginePermissionMode: 'workspace_auto', engineReasoning: 'high', executionHostId: 'remote-test', defaultIsolation: 'workspace' });
  const calls = [];
  orchestrator.setThreadExecutorForTest(async ({ prompt, bot }) => {
    calls.push({ prompt, bot });
    return { status: 'completed', transcript: [{ role: 'assistant', content: [{ type: 'text', text: '完成' }] }] };
  });
  t.after(() => orchestrator.setThreadExecutorForTest(null));
  const thread = await orchestrator.createAndStartThread(cwd, { title: '测试两轮对话', prompt: `请 ${mention} 评估`, botPresetId: bot.id });
  await orchestrator.waitForTeamExecutionsForTest();
  assert.equal(thread.reasoning, 'high');
  assert.equal(thread.isolation, 'workspace');
  assert.equal(thread.permissionMode, 'workspace_auto');
  assert.equal(thread.executionHostId, 'remote-test');
  assert.equal(thread.model, 'cli-test');
  orchestrator.sendThreadMessage(thread.id, { content: '请直接回答，与上一题无关' });
  await orchestrator.waitForTeamExecutionsForTest();
  assert.equal(calls.length, 2);
  assert.match(calls[0].prompt, /结束标志/);
  assert.doesNotMatch(calls[1].prompt, /结束标志|用户引用的智能体角色|#\[agent:/);
  const override = createThread(cwd, { title: '单次覆盖', botPresetId: bot.id, model: 'other', executionHostId: 'local' });
  assert.equal(override.model, 'other');
  assert.equal(override.executionHostId, 'local');
  deleteTeamBot(role.id);
  assert.throws(() => expandRoleMentionsForExternalEngine(mention), /已不存在/);
});

test('Weave applies explicit role tool and MCP limits, skill selections and thinking limits', t => {
  const cwd = workspace(t);
  const bot = saveTeamBot({ name: '工具范围', mcpServers: ['docs'], skills: [], toolProfileId: 'custom',
    runtimeOverrides: { allowedTools: ['read'], defaultThinking: 'medium', maxThinking: 'high' } });
  const role = roles.executionRole(bot.id, cwd);
  const scoped = roles.executionRole(bot.id, cwd, 'read-write');
  assert.equal(scoped.filterTool({ extension: { name: 'coding-tools' }, tool: { name: 'write' } }), false);
  assert.equal(scoped.filterTool({ extension: { name: 'studio-mcp:docs' }, tool: { name: 'lookup' } }), false);
  const planner = roles.executionRole(saveTeamBot({ name: '自动规划' }).id, cwd, 'read-only');
  const planningAccess = name => planner.filterTool({ extension: { name: 'coding-tools' }, tool: { name } });
  assert.equal(planningAccess('read'), true);
  assert.equal(planningAccess('write'), false);
  assert.equal(planningAccess('bash'), false);
  assert.equal(role.profileId, 'custom');
  assert.deepEqual(role.rolePrompt.skills, []);
  const allowed = (name, tool) => role.filterTool({ extension: { name }, tool: { name: tool } });
  assert.equal(allowed('studio-mcp:docs', 'lookup'), true);
  assert.equal(allowed('studio-mcp:other', 'other'), false);
  assert.equal(allowed('coding-tools', 'read'), true);
  assert.equal(allowed('coding-tools', 'write'), false);
  assert.equal(roles.executionThinking('default', bot.runtimeOverrides), 'medium');
  assert.equal(roles.executionThinking('xhigh', bot.runtimeOverrides), 'high');
  assert.throws(() => roles.executionRole(saveTeamBot({ name: '失效策略', permissionProfileId: 'missing' }).id, cwd), /权限方案已不存在/);
});

test('v2 repairs a truncated v1 import but does not restore deleted roles or overwrite a newer revision', t => {
  workspace(t);
  const studio = getStudioDatabase();
  const original = '完整角色职责'.repeat(60);
  const unchanged = saveTeamBot({ name: '保留导入', description: original.slice(0, 180), avatarId: 'weave-01', engineId: 'codex' });
  const previous = saveTeamBot({ name: '用户编辑', engineId: 'pi-studio' });
  const edited = saveTeamBot({ ...previous, description: original.slice(0, 180), model: '', avatarId: 'weave-09' });
  const deleted = saveTeamBot({ name: '残留记录', engineId: 'pi-studio' });
  roles.removeSubagentProfile(deleted);
  const writeLegacy = studio.db.prepare(`UPDATE weave_team_bots SET name=?, avatar_id='anime-lead-mina',
    description=?, model='vendor/stale', runtime_overrides_json=? WHERE id=?`);
  for (const item of [unchanged, edited, deleted]) {
    writeLegacy.run(item.name, original, JSON.stringify({ worktreeIsolation: 'never' }), item.id);
  }
  studio.setSetting('studio.team.unifiedRolesMigrated.v1', true);
  studio.setSetting('studio.team.unifiedRolesMigrated.v2', false);
  const repaired = getTeamBot(unchanged.id);
  assert.equal(repaired.description, original);
  assert.equal(repaired.avatarId, unchanged.avatarId);
  assert.equal(repaired.runtimeOverrides.worktreeIsolation, 'off');
  assert.equal(getTeamBot(deleted.id), null);
  assert.deepEqual(getTeamBot(edited.id), edited);
});

test('damaged legacy allowlists are retained for recovery and cannot grant access', t => {
  workspace(t);
  const studio = getStudioDatabase();
  studio.setSetting('studio.team.unifiedRolesMigrated.v1', false);
  studio.setSetting('studio.team.unifiedRolesMigrated.v2', false);
  const id = '44444444-4444-4444-8444-444444444444';
  studio.db.prepare(`INSERT INTO weave_team_bots(id,name,skills_json,mcp_servers_json,runtime_overrides_json)
    VALUES (?,?,?,?,'{')`).run(id, '数据修复', 'bad', '[false]');
  const agent = getTeamBot(id);
  assert.deepEqual(agent.skills, []);
  assert.deepEqual(agent.mcpServers, []);
  assert.equal(studio.getSetting('studio.team.unmappedRoleOptions.v2', {})[id].skills, 'bad');
});

test('an engine switch resets inherited CLI permissions, reasoning and host without clearing the role model', t => {
  workspace(t);
  const bound = saveTeamBot({ name: '切换执行引擎', model: 'vendor/local', engineId: 'codex', engineModel: 'cli',
    executionHostId: 'remote', engineReasoning: 'high', enginePermissionMode: 'full_auto' });
  const local = saveTeamBot({ id: bound.id, revision: bound.revision, engineId: 'pi-studio', engineModel: '' });
  assert.equal(local.enginePermissionMode, 'cli_default');
  assert.equal(local.engineReasoning, 'default');
  assert.equal(local.executionHostId, 'local');
  assert.equal(local.engineModel, 'vendor/local');
  const cleared = saveTeamBot({ ...local, model: '', engineReasoning: 'high', runtimeOverrides: { defaultThinking: 'low' } });
  assert.equal(cleared.engineModel, '');
  assert.equal(cleared.engineReasoning, 'default');
  assert.equal(cleared.runtimeOverrides.defaultThinking, 'low');
  assert.equal(roles.findSubagentProfile(bound.id).model, '');
});

test('remote role uses the CLI argv and waits for a real answer without leaking prompt into placement metadata', async () => {
  const { executeRemoteHostTask } = require('../../electron/main/domains/team/engines/adapters/remote-adapter.cjs');
  const { execFileSync } = require('node:child_process');
  const prompt = "角色 '负责' $HOME $(echo bad)\n请审核";
  const bot = { engineId: 'codex', executionHostId: 'host', engineModel: 'test-model', engineReasoning: 'high',
    defaultIsolation: 'workspace', customEngine: { binaryPath: 'printf' } };
  const input = { task: { seqNo: 1, engineSessionId: 'old' }, bot, prompt };
  let launches = 0;
  const hosts = {
    getHost: id => ({ id, defaultWorkdir: '/repo' }),
    listWorkspaces: () => [{ id: 'other', remotePath: '/other' }, { id: 'target', remotePath: '/repo' }],
    launchPlacement(params, opts) {
      launches++;
      assert.equal(params.workdir, '/repo');
      assert.equal(params.workspaceId, 'target');
      assert.ok(!opts.commandSummary.includes(prompt));
      assert.ok(!params.taskTitle.includes(prompt));
      if (process.platform !== 'win32') {
        const command = params.command.replace("exec 'printf'", "printf '%s\\0'");
        const args = execFileSync('/bin/sh', ['-c', command], { encoding: 'utf8' }).split('\0');
        assert.deepEqual(args.slice(-3), ['old', prompt, '']);
        assert.equal(args[args.indexOf('--model') + 1], 'test-model');
        assert.ok(args.includes('model_reasoning_effort="high"'));
      }
      return { ok: true, placement: { state: 'start_unknown', requestKey: 'receipt' } };
    },
    reconcilePlacement(key) {
      assert.equal(key, 'receipt');
      return { ok: true, placement: { state: 'exited' } };
    },
    readPlacementOutput: () => ({ ok: true, stdout: [
      JSON.stringify({ type: 'thread.started', thread_id: 'new-session' }),
      JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '真实结果' } }),
    ].join('\n') }),
  };
  const result = await executeRemoteHostTask(input, hosts);
  assert.equal(result.summary, '真实结果');
  assert.equal(result.engineSessionId, 'new-session');
  assert.equal(launches, 1);
  await assert.rejects(executeRemoteHostTask(input, { ...hosts, readPlacementOutput: () => ({ ok: true, stdout: '' }) }), /未返回有效回答/);
  await assert.rejects(executeRemoteHostTask(input, { ...hosts, reconcilePlacement: () => ({ ok: true, placement: { state: 'failed' } }) }), /未正常完成/);
  const controller = new AbortController();
  let stopped;
  await assert.rejects(executeRemoteHostTask({ ...input, signal: controller.signal }, {
    ...hosts,
    reconcilePlacement() { controller.abort(); return { ok: true, placement: { state: 'running' } }; },
    stopPlacement(key) { stopped = key; },
  }), { name: 'AbortError' });
  assert.equal(stopped, 'receipt');
  await assert.rejects(executeRemoteHostTask({ ...input, bot: { ...bot, engineId: 'pi-studio' } }, hosts), /仅支持/);
  await assert.rejects(executeRemoteHostTask({ ...input, bot: { ...bot, defaultIsolation: 'worktree' } }, hosts), /Worktree/);
});

test('thread engine and host changes detach prior sessions, and invalid plan assignees fail before creating children', async t => {
  const cwd = workspace(t);
  const bot = saveTeamBot({ name: '跨引擎角色', engineId: 'codex', model: 'local/check', engineModel: 'remote-model',
    executionHostId: 'host', enginePermissionMode: 'full_auto', engineReasoning: 'high' });
  const thread = createThread(cwd, { kind: 'orchestrator', title: '执行边界', botPresetId: bot.id });
  updateThread(thread.id, { engineSessionId: 'old-cli', durableConversationId: 'old-weave' });
  const moved = updateThread(thread.id, { executionHostId: 'another' });
  assert.equal(moved.engineSessionId, '');
  assert.equal(moved.durableConversationId, '');
  updateThread(thread.id, { engineSessionId: 'again' });
  const changed = updateThread(thread.id, { engineId: 'pi-studio' });
  assert.equal(changed.botPresetId, bot.id);
  assert.equal(changed.model, 'local/check');
  assert.equal(changed.engineSessionId, '');
  assert.equal(changed.permissionMode, 'cli_default');
  assert.equal(changed.reasoning, 'default');
  assert.equal(changed.executionHostId, 'local');
  assert.throws(() => updateThread(thread.id, { engineId: 'missing' }), /无效的执行引擎/);
  const plan = orchestrator.proposeThreadPlan(thread.id, { nodes: [
    { key: 'a', title: 'first' }, { key: 'b', title: 'second', botPresetId: 'deleted', assigneeName: bot.name },
  ] });
  assert.throws(() => orchestrator.approveThreadPlan(thread.id, plan.id), /智能体不存在/);
  const { listChildThreads } = require('../../electron/main/domains/team/team-thread-store.cjs');
  assert.equal(listChildThreads(thread.id).length, 0);
});

test('terminal arguments preserve literal role instructions and require full_auto before auto-confirming', () => {
  const { buildTerminalCliArgs } = require('../../electron/main/domains/team/engines/adapters/pty-adapter.cjs');
  const prompt = '请逐字处理 $&、$$、$1';
  const args = buildTerminalCliArgs({ id: 'custom-cli' }, { bot: { customEngine: { args: ['--text={{prompt}}'] } }, prompt });
  assert.deepEqual(args, ['--text=' + prompt]);
  for (const mode of ['cli_default', 'workspace_auto', 'full_auto']) {
    const argv = buildTerminalCliArgs({ id: 'aider' }, { bot: { enginePermissionMode: mode }, prompt });
    assert.equal(argv.includes('--yes'), mode === 'full_auto');
  }
});

test('role permission choices do not inherit full automation or expand workspace grants to all operations', () => {
  const { applyEngineSettingsToBot, getEngineSpec, buildInteractiveCliInvocation } = require('../../electron/main/domains/team/engines/index.cjs');
  const { buildStreamCliInvocation } = require('../../electron/main/domains/team/engines/adapters/stream-cli-adapter.cjs');
  const explicit = applyEngineSettingsToBot({ roleId: 'role', enginePermissionMode: 'cli_default' }, { defaultPermissionMode: 'full_auto' });
  assert.equal(explicit.enginePermissionMode, 'cli_default');
  for (const id of ['gemini-cli', 'qwen-code']) {
    for (const build of [buildStreamCliInvocation, buildInteractiveCliInvocation]) {
      for (const mode of ['workspace_auto', 'full_auto']) {
        const { args } = build(getEngineSpec(id), { bot: { enginePermissionMode: mode }, prompt: 'test' });
        assert.equal(args.includes('--yolo'), mode === 'full_auto');
      }
    }
  }
});

test('v56 replaces stored portraits directly without changing role revisions or execution-only rows', t => {
  const cwd = workspace(t);
  const { createStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
  const studio = createStudioDatabase(path.join(cwd, 'portrait-test.sqlite'));
  t.after(() => studio.close());
  const key = 'studio.subagentProfiles.v1';
  const roles = Array.from({ length: 40 }, (_, i) => ({
    id: String(i), revision: i + 1, avatarId: i === 39 ? 'weave-02' : 'retired', instructions: 'keep',
  }));
  studio.setSetting(key, roles);
  const db = studio.db;
  db.exec("INSERT INTO weave_team_bot_templates(id,name,avatar_id) VALUES ('preset','模板','retired')");
  db.exec("INSERT INTO weave_team_bots(id,name,avatar_id) VALUES ('executor','old','retired'), ('binding','','')");
  studio.migrate(55);
  const saved = studio.getSetting(key);
  assert.deepEqual(saved.map(({ avatarId, ...rest }) => rest), roles.map(({ avatarId, ...rest }) => rest));
  assert.equal(saved.at(-1).avatarId, 'weave-02');
  assert.equal(new Set(saved.map(role => role.avatarId)).size, 36);
  const readId = id => db.prepare('SELECT avatar_id FROM weave_team_bots WHERE id=?').get(id).avatar_id;
  assert.equal(readId('binding'), '');
  assert.equal(readId('executor'), 'weave-05');
  assert.equal(db.prepare('SELECT avatar_id FROM weave_team_bot_templates WHERE id=?').get('preset').avatar_id, 'weave-06');
  studio.migrate(55);
  assert.deepEqual(studio.getSetting(key), saved);
  assert.equal(readId('executor'), 'weave-05');
  db.prepare("UPDATE weave_settings SET value='[invalid' WHERE key=?").run(key);
  studio.migrate(55);
  assert.equal(db.prepare('SELECT value FROM weave_settings WHERE key=?').get(key).value, '[invalid');
});

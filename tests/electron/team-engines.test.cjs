const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { getStudioDatabase, closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const {
  createTeamTask,
  discoverLocalEngines,
  dispatchTeamTask,
  executeAcpAdapter,
  getTeamBot,
  getTeamTask,
  inspectTaskDiff,
  issueTaskMcpBridgeGrant,
  listEngineSpecs,
  listExecutionHosts,
  listRoomMessages,
  prepareCapabilityOverlay,
  readTeamTaskTranscript,
  saveTeamBot,
  shutdownTeamMcpBridge,
  teamCreateRoom,
  waitForTeamExecutionsForTest,
} = require('../../electron/main/domains/team/index.cjs');

function gitSync(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
}

function createFixture(t, { withGit = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-team-engines-'));
  const userData = path.join(dir, 'user-data');
  const repo = path.join(dir, 'project-engines');
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(repo, { recursive: true });

  const prevDb = process.env.PI_STUDIO_DB;
  const prevUserData = process.env.PI_STUDIO_USER_DATA;
  process.env.PI_STUDIO_DB = path.join(userData, 'pi-studio.sqlite');
  process.env.PI_STUDIO_USER_DATA = userData;

  if (withGit) {
    gitSync(repo, ['init', '-b', 'main']);
    gitSync(repo, ['config', 'user.name', 'Test User']);
    gitSync(repo, ['config', 'user.email', 'test@example.com']);
    fs.writeFileSync(path.join(repo, 'index.js'), 'export const answer = 41;\n', 'utf8');
    gitSync(repo, ['add', 'index.js']);
    gitSync(repo, ['commit', '-m', 'init']);
  }

  const studio = getStudioDatabase();
  studio.upsertWorkspace({ cwd: repo, name: 'project-engines' });

  t.after(async () => {
    await waitForTeamExecutionsForTest();
    await shutdownTeamMcpBridge();
    closeStudioDatabase();
    if (prevDb === undefined) delete process.env.PI_STUDIO_DB;
    else process.env.PI_STUDIO_DB = prevDb;
    if (prevUserData === undefined) delete process.env.PI_STUDIO_USER_DATA;
    else process.env.PI_STUDIO_USER_DATA = prevUserData;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  return { dir, userData, repo, studio };
}

test('official engine catalog excludes community wrappers, separates gemini-cli and antigravity-cli, and supports shared CLI across bots', async (t) => {
  createFixture(t, { withGit: false });
  const specs = listEngineSpecs();
  const ids = new Set(specs.map((s) => s.id));

  assert.ok(ids.has('pi-studio'));
  assert.ok(ids.has('claude-code'));
  assert.ok(ids.has('codex'));
  assert.ok(ids.has('gemini-cli'));
  assert.ok(ids.has('antigravity-cli'));
  assert.ok(ids.has('opencode'));
  assert.ok(ids.has('qwen-code'));
  assert.ok(ids.has('kimi-cli'));
  assert.ok(ids.has('codebuddy-cli'));
  assert.ok(ids.has('kiro-cli'));
  assert.equal(ids.has('zcode'), false);

  for (const spec of specs) {
    assert.equal(typeof spec.installCommand, 'string', `${spec.id} must define string installCommand`);
    if (spec.installCommand) {
      assert.equal(/[\u4e00-\u9fff]/.test(spec.installCommand), false, `${spec.id} installCommand must be runnable shell command`);
    }
  }
  assert.equal(specs.find((s) => s.id === 'antigravity-cli')?.installCommand, '');
  assert.equal(specs.find((s) => s.id === 'antigravity-cli')?.acpNative, true);
  assert.deepEqual(specs.find((s) => s.id === 'antigravity-cli')?.acpArgs, ['acp']);
  assert.equal(specs.find((s) => s.id === 'antigravity-cli')?.mcpInjection, 'acp_session');
  assert.deepEqual(specs.find((s) => s.id === 'pi-cli')?.acpBinaries, ['pi-acp']);
  assert.equal(specs.find((s) => s.id === 'kiro-cli')?.installCommand, '');
  assert.equal(specs.find((s) => s.id === 'opencode')?.installCommand, 'curl -fsSL https://opencode.ai/install | bash');
  assert.equal(specs.find((s) => s.id === 'claude-code')?.installCommand, 'npm install -g @anthropic-ai/claude-code');

  // Two distinct bots can share the exact same official CLI with independent model, reasoning, permission & instructions.
  const architect = saveTeamBot({
    name: '架构师-Claude',
    roleKind: 'lead',
    engineId: 'claude-code',
    engineModel: 'claude-opus-4-6',
    engineReasoning: 'high',
    enginePermissionMode: 'workspace_auto',
    capabilityMode: 'cli_native',
  });
  const reviewer = saveTeamBot({
    name: '审阅官-Claude',
    roleKind: 'reviewer',
    engineId: 'claude-code',
    engineModel: 'claude-sonnet-4-5',
    engineReasoning: 'medium',
    enginePermissionMode: 'cli_default',
    capabilityMode: 'overlay_studio',
    enableTeamMcp: true,
  });

  assert.equal(getTeamBot(architect.id).engineId, 'claude-code');
  assert.equal(getTeamBot(architect.id).engineModel, 'claude-opus-4-6');
  assert.equal(getTeamBot(reviewer.id).engineModel, 'claude-sonnet-4-5');
  assert.equal(getTeamBot(reviewer.id).capabilityMode, 'overlay_studio');

  const discovered = await discoverLocalEngines({ forceRefresh: true });
  assert.equal(discovered.find((e) => e.id === 'pi-studio')?.available, true);
  const hosts = listExecutionHosts();
  assert.equal(hosts[0].id, 'local');
});

test('capability overlay projects Worktree skill symlinks invisibly via .git/info/exclude and cleans up completely', async (t) => {
  const { dir, userData, repo, studio } = createFixture(t);

  // Create a managed Studio skill inside isolated PI_STUDIO_USER_DATA.
  const skillDir = path.join(userData, 'skills', 'clean-code-guide');
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(
    path.join(skillDir, 'SKILL.md'),
    '---\nname: clean-code-guide\ndescription: 代码整洁规范\n---\n# Clean Code\n保持函数短小清晰。\n',
    'utf8',
  );

  // Register a Studio MCP server.
  studio.upsertMcpServer({
    name: 'local-docs',
    transport: 'stdio',
    command: 'node',
    args: ['-e', 'process.exit(0)'],
    enabled: true,
  });

  const claudeBot = saveTeamBot({
    name: 'Claude 叠加测试',
    engineId: 'claude-code',
    capabilityMode: 'overlay_studio',
    skills: null,
    mcpServers: ['local-docs'],
    enableTeamMcp: true,
  });
  const openCodeBot = saveTeamBot({
    name: 'OpenCode 叠加测试',
    engineId: 'opencode',
    capabilityMode: 'overlay_studio',
    skills: null,
    mcpServers: ['local-docs'],
    enableTeamMcp: true,
  });
  const task = createTeamTask(repo, { title: '测试能力投影', assigneeBotId: claudeBot.id });

  // 1. Claude Code overlay: worktree skill symlinks (.agents/skills + .claude/skills) + temp --mcp-config.
  const claudeOverlay = await prepareCapabilityOverlay({
    task,
    bot: claudeBot,
    executionCwd: repo,
    isolated: true,
  });
  assert.ok(claudeOverlay.injectedSkills.some((s) => s.name === 'clean-code-guide'));
  assert.ok(fs.lstatSync(path.join(repo, '.agents', 'skills', 'clean-code-guide')).isSymbolicLink());
  assert.ok(fs.lstatSync(path.join(repo, '.claude', 'skills', 'clean-code-guide')).isSymbolicLink());
  assert.equal(claudeOverlay.extraArgs[0], '--mcp-config');
  const tmpMcpPath = claudeOverlay.extraArgs[1];
  assert.equal(fs.existsSync(tmpMcpPath), true);
  const parsedMcp = JSON.parse(fs.readFileSync(tmpMcpPath, 'utf8'));
  assert.ok(parsedMcp.mcpServers['local-docs']);
  assert.ok(parsedMcp.mcpServers['pi-studio-team']);

  // Git status MUST be 100% clean because symlinks are excluded via .git/info/exclude (not .gitignore)!
  assert.equal(gitSync(repo, ['status', '--porcelain']), '');
  assert.equal(fs.existsSync(path.join(repo, '.gitignore')), false);

  // Cleanup removes symlinks, temp MCP file, and exclude marker.
  claudeOverlay.cleanup();
  assert.equal(fs.existsSync(tmpMcpPath), false);
  assert.equal(fs.existsSync(path.join(repo, '.agents', 'skills', 'clean-code-guide')), false);
  assert.equal(fs.existsSync(path.join(repo, '.claude', 'skills', 'clean-code-guide')), false);

  // 2. OpenCode overlay injects MCP via OPENCODE_CONFIG_CONTENT in memory without writing worktree files.
  const ocOverlay = await prepareCapabilityOverlay({
    task,
    bot: openCodeBot,
    executionCwd: repo,
    isolated: true,
  });
  assert.ok(ocOverlay.extraEnv.OPENCODE_CONFIG_CONTENT);
  const ocCfg = JSON.parse(ocOverlay.extraEnv.OPENCODE_CONFIG_CONTENT);
  assert.ok(ocCfg.mcp['local-docs']);
  assert.ok(ocCfg.mcp['pi-studio-team']);
  assert.equal(fs.existsSync(path.join(repo, 'opencode.json')), false);
  ocOverlay.cleanup();
  assert.ok(dir);
});

test('loopback team MCP bridge enforces Bearer token auth and executes team tools against SQLite', async (t) => {
  const { repo } = createFixture(t, { withGit: false });
  const bot = saveTeamBot({ name: '外部桥接测试员', engineId: 'opencode' });
  const room = teamCreateRoom(repo, '跨引擎协同频道');
  const task = createTeamTask(repo, {
    title: '验证跨引擎 MCP 桥接',
    assigneeBotId: bot.id,
    roomId: room.id,
  });

  const grant = await issueTaskMcpBridgeGrant({ taskId: task.id, botId: bot.id });

  // Reject unauthorized calls.
  const unauthRes = await fetch(grant.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer wrong-token' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal(unauthRes.status, 401);

  // List 6 team tools.
  const listRes = await fetch(grant.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${grant.token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
  });
  assert.equal(listRes.status, 200);
  const listBody = await listRes.json();
  assert.equal(listBody.result.tools.length, 6);

  // Execute team_post_update over loopback MCP.
  const callRes = await fetch(grant.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${grant.token}` },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'team_post_update', arguments: { message: '来自外部 CLI 的实时进度播报' } },
    }),
  });
  const callBody = await callRes.json();
  assert.equal(callBody.result.isError, undefined);
  assert.ok(listRoomMessages(room.id).some((m) => m.content.includes('来自外部 CLI 的实时进度播报')));

  // Revoke invalidates token immediately.
  grant.revoke();
  const revokedRes = await fetch(grant.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${grant.token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list' }),
  });
  assert.equal(revokedRes.status, 401);
});

test('orchestrator executes external stream-json CLI in isolated Worktree, persists transcript & sessionId, and keeps git diff spotless', async (t) => {
  const { dir, repo } = createFixture(t);

  // Create a real mock OpenCode CLI executable script emitting NDJSON events & modifying index.js.
  const mockBin = path.join(dir, 'mock-opencode');
  fs.writeFileSync(
    mockBin,
    `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
if (process.argv.includes('--version')) {
  console.log('opencode 1.2.3-mock');
  process.exit(0);
}
fs.writeFileSync(path.join(process.cwd(), 'index.js'), 'export const answer = 42;\\n', 'utf8');
console.log(JSON.stringify({ type: 'reasoning', part: { sessionID: 'ses_mock_001', text: '先检查 index.js 并更新常量。' } }));
console.log(JSON.stringify({ type: 'tool_use', part: { sessionID: 'ses_mock_001', callID: 'call_1', tool: 'edit', state: { input: { path: 'index.js' } } } }));
console.log(JSON.stringify({ type: 'text', part: { sessionID: 'ses_mock_001', text: '已将 answer 更新为 42。' } }));
console.log(JSON.stringify({ type: 'step_finish', part: { sessionID: 'ses_mock_001', cost: 0.002, tokens: { input: 120, output: 30 } } }));
`,
    { mode: 0o755 },
  );

  const bot = saveTeamBot({
    name: 'OpenCode 执行员',
    engineId: 'opencode',
    engineModel: 'opencode-go/deepseek-v4.1-flash',
    defaultIsolation: 'worktree',
    customEngine: { binaryPath: mockBin },
  });
  const task = createTeamTask(repo, {
    title: '把 answer 改为 42',
    assigneeBotId: bot.id,
  });

  dispatchTeamTask(task.id);
  await waitForTeamExecutionsForTest();

  const finished = getTeamTask(task.id);
  assert.equal(finished.status, 'in_review');
  assert.equal(finished.engineSessionId, 'ses_mock_001');
  assert.equal(finished.totalTokens, 150);
  assert.equal(finished.totalCostUsd, 0.002);

  const diff = await inspectTaskDiff(task.id);
  assert.equal(diff.changed, true);
  assert.equal(diff.changedFiles, 1);
  assert.equal(diff.files[0].path, 'index.js');

  const transcript = await readTeamTaskTranscript(task.id);
  assert.equal(transcript.messages.length, 2);
  const assistant = transcript.messages[1];
  assert.ok(assistant.content.some((b) => b.type === 'thinking'));
  assert.ok(assistant.content.some((b) => b.type === 'toolCall' && b.name === 'edit'));
  assert.ok(assistant.content.some((b) => b.type === 'text' && b.text.includes('42')));
});

test('ACP adapter performs JSON-RPC initialize, session/new with mcpServers, permission handling, and streams updates', async (t) => {
  const { dir, repo } = createFixture(t, { withGit: false });

  const mockAcp = path.join(dir, 'mock-acp');
  fs.writeFileSync(
    mockAcp,
    `#!${process.execPath}
const readline = require('node:readline');
if (process.argv.includes('--version')) {
  console.log('acp-mock 0.1.0');
  process.exit(0);
}
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let receivedMcpCount = 0;
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }));
  } else if (msg.method === 'session/new') {
    receivedMcpCount = Array.isArray(msg.params?.mcpServers) ? msg.params.mcpServers.length : 0;
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'acp_ses_99' } }));
  } else if (msg.method === 'session/prompt') {
    const update = (payload) => console.log(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { update: payload } }));
    update({ sessionUpdate: 'tool_call', toolCallId: 'read-1', title: 'Read', status: 'in_progress' });
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'read-1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'sample output' } }] });
    console.log(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_thought_chunk', content: { text: 'ACP thinking...' } } } }));
    console.log(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { text: 'ACP done with mcp=' + receivedMcpCount } } } }));
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }));
  }
});
`,
    { mode: 0o755 },
  );

  const bot = saveTeamBot({
    name: 'Kiro ACP 代理',
    engineId: 'custom-acp',
    enginePermissionMode: 'workspace_auto',
    customEngine: { binaryPath: mockAcp, args: ['acp'] },
  });
  const task = createTeamTask(repo, { title: '测试 ACP 执行', assigneeBotId: bot.id });

  const outcome = await executeAcpAdapter({
    task,
    bot,
    worktreeInfo: { cwd: repo, isolated: false },
    prompt: 'Hello ACP',
    overlay: { acpMcpServers: [{ name: 'pi-studio-team', command: 'node', args: [], env: [] }] },
  });

  assert.equal(outcome.status, 'completed');
  assert.equal(outcome.engineSessionId, 'acp_ses_99');
  assert.match(outcome.summary, /ACP done with mcp=1/);
  const tools = outcome.transcript[1].content.filter((block) => block.type === 'toolCall');
  assert.equal(tools.length, 1);
  assert.equal(tools[0].name, 'Read');
  assert.equal(tools[0].status, 'completed');
  assert.equal(tools[0].output, 'sample output');
  assert.equal(outcome.transcript.length, 2);
});

test('Claude streams public deltas before final blocks and preserves tool results across a failed turn', () => {
  const { createStreamAccumulator, buildStreamCliInvocation } = require('../../electron/main/domains/team/engines/adapters/stream-cli-adapter.cjs');
  const invocation = buildStreamCliInvocation({ id: 'claude-code' }, { prompt: 'sample' });
  assert.ok(invocation.args.includes('--include-partial-messages'));
  const acc = createStreamAccumulator('sample');
  const emit = (message) => acc.ingestLine(JSON.stringify(message));
  const delta = (delta) => emit({ type: 'stream_event', event: { type: 'content_block_delta', delta } });
  delta({ type: 'thinking_delta', thinking: '核对' });
  delta({ type: 'text_delta', text: '结果' });
  assert.equal(acc.summary(), '结果');
  emit({ type: 'assistant', message: { content: [
    { type: 'thinking', thinking: '核对' }, { type: 'thinking', redacted: true, thinking: 'opaque' },
    { type: 'tool_use', id: 'r', name: 'Read', input: { path: 'sample' } }, { type: 'text', text: '结果' },
  ] } });
  emit({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'r', content: 'OK' }] } });
  emit({ type: 'result', is_error: true, result: '请求超时' });
  const blocks = acc.buildTranscript()[1].content;
  assert.deepEqual(blocks.filter((b) => b.type === 'thinking').map((b) => b.thinking), ['核对']);
  assert.equal(acc.summary(), '结果');
  assert.equal(blocks.find((b) => b.name === 'Read').output, 'OK');
  assert.equal(acc.state.terminalError, true);
  assert.equal(acc.state.errors.at(-1), '请求超时');
});

test('discoverLocalEngines resolves npm package versions without spawning and caches native CLI versions by stat signature', async (t) => {
  const { dir } = createFixture(t, { withGit: false });
  const { clearEngineDiscoveryCache, readNpmPackageVersionFast } = require('../../electron/main/domains/team/engines/discovery.cjs');
  clearEngineDiscoveryCache();

  // 1. Unscoped & scoped npm CLI symlinks: should read package.json without executing the binary.
  const binDir = path.join(dir, 'bin');
  const ocPkgDir = path.join(dir, 'lib', 'node_modules', 'opencode-ai');
  const piPkgDir = path.join(dir, 'lib', 'node_modules', '@scope', 'pi-coding-agent');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(path.join(ocPkgDir, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(piPkgDir, 'dist'), { recursive: true });

  fs.writeFileSync(path.join(ocPkgDir, 'package.json'), JSON.stringify({ name: 'opencode-ai', version: '9.8.7' }), 'utf8');
  fs.writeFileSync(path.join(piPkgDir, 'package.json'), JSON.stringify({ name: '@scope/pi-coding-agent', version: '4.5.6' }), 'utf8');

  const npmSpawnMarker = path.join(dir, 'npm-spawned.txt');
  const ocTarget = path.join(ocPkgDir, 'bin', 'opencode');
  const piTarget = path.join(piPkgDir, 'dist', 'cli.js');
  const failIfSpawned = `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(npmSpawnMarker)}, 'spawned');\nconsole.log('should-not-run');\n`;
  fs.writeFileSync(ocTarget, failIfSpawned, { mode: 0o755 });
  fs.writeFileSync(piTarget, failIfSpawned, { mode: 0o755 });
  fs.symlinkSync(ocTarget, path.join(binDir, 'opencode'));
  fs.symlinkSync(piTarget, path.join(binDir, 'pi'));

  assert.equal(await readNpmPackageVersionFast(ocTarget), '9.8.7');
  assert.equal(await readNpmPackageVersionFast(piTarget), '4.5.6');

  // 2. Non-npm standalone executable: spawns once, then hits mtime+size cache on repeat scan.
  const spawnCountFile = path.join(dir, 'claude-spawns.txt');
  const claudeBin = path.join(binDir, 'claude');
  fs.writeFileSync(
    claudeBin,
    `#!${process.execPath}
const fs = require('node:fs');
const p = ${JSON.stringify(spawnCountFile)};
const n = fs.existsSync(p) ? Number(fs.readFileSync(p, 'utf8')) : 0;
fs.writeFileSync(p, String(n + 1));
console.log('claude 2.1.0');
`,
    { mode: 0o755 },
  );

  const customEnv = { PATH: binDir };
  const first = await discoverLocalEngines({ env: customEnv });
  assert.equal(first.find((e) => e.id === 'opencode')?.version, '9.8.7');
  assert.equal(first.find((e) => e.id === 'pi-cli')?.version, '4.5.6');
  assert.equal(first.find((e) => e.id === 'claude-code')?.version, 'claude 2.1.0');
  assert.equal(fs.existsSync(npmSpawnMarker), false, 'npm CLIs must not be spawned during discovery');
  assert.equal(fs.readFileSync(spawnCountFile, 'utf8'), '1');

  // Repeat scan with identical binary stat must reuse version cache without spawning claude again.
  const second = await discoverLocalEngines({ env: customEnv });
  assert.equal(second.find((e) => e.id === 'claude-code')?.version, 'claude 2.1.0');
  assert.equal(fs.readFileSync(spawnCountFile, 'utf8'), '1');

  // Updating the standalone binary invalidates the stat-keyed cache and picks up the new version.
  fs.writeFileSync(
    claudeBin,
    `#!${process.execPath}
const fs = require('node:fs');
const p = ${JSON.stringify(spawnCountFile)};
const n = fs.existsSync(p) ? Number(fs.readFileSync(p, 'utf8')) : 0;
fs.writeFileSync(p, String(n + 1));
console.log('claude 2.2.0-updated');
`,
    { mode: 0o755 },
  );
  const third = await discoverLocalEngines({ env: customEnv });
  assert.equal(third.find((e) => e.id === 'claude-code')?.version, 'claude 2.2.0-updated');
  assert.equal(fs.readFileSync(spawnCountFile, 'utf8'), '2');

  // 3. Concurrent default-env cold misses share a single in-flight discovery promise.
  clearEngineDiscoveryCache();
  const [a, b] = await Promise.all([discoverLocalEngines(), discoverLocalEngines()]);
  assert.strictEqual(a, b);
});

test('teamSettings persists orchestration policies and per-engine preferences, and probeLocalEngineHealth checks CLI health safely', async (t) => {
  const { dir } = createFixture(t, { withGit: false });
  const { getTeamSettings, saveTeamSettings } = require('../../electron/main/domains/team/team-store.cjs');
  const { probeLocalEngineHealth } = require('../../electron/main/domains/team/engines/discovery.cjs');

  const saved = saveTeamSettings({
    maxConcurrentTasks: 5,
    globalConcurrencyCap: 12,
    maxRoomRelayDepth: 3,
    autoDispatchDag: false,
    autoReviewOnComplete: true,
    defaultReviewerBotId: 'reviewer-1',
    autoCleanupWorktreeOnDelivery: false,
    defaultIsolation: 'workspace',
    engines: {
      opencode: {
        enabled: false,
        defaultModel: 'opencode-go/deepseek-v4.1-flash',
        defaultReasoning: 'high',
        defaultPermissionMode: 'full_auto',
        extraArgs: '--profile fast',
        binaryOverride: '/usr/local/bin/opencode',
      },
      'non-existent-engine': {
        enabled: false,
      },
    },
  });

  assert.equal(saved.maxConcurrentTasks, 5);
  assert.equal(saved.globalConcurrencyCap, 12);
  assert.equal(saved.maxRoomRelayDepth, 3);
  assert.equal(saved.autoDispatchDag, false);
  assert.equal(saved.autoReviewOnComplete, true);
  assert.equal(saved.defaultReviewerBotId, 'reviewer-1');
  assert.equal(saved.autoCleanupWorktreeOnDelivery, false);
  assert.equal(saved.defaultIsolation, 'workspace');
  assert.equal(saved.engines.opencode.enabled, false);
  assert.equal(saved.engines.opencode.defaultModel, 'opencode-go/deepseek-v4.1-flash');
  assert.equal(saved.engines.opencode.defaultReasoning, 'high');
  assert.equal(saved.engines.opencode.defaultPermissionMode, 'full_auto');
  assert.equal(saved.engines.opencode.extraArgs, '--profile fast');
  assert.equal(saved.engines['non-existent-engine'], undefined);

  const reloaded = getTeamSettings();
  assert.equal(reloaded.maxRoomRelayDepth, 3);
  assert.equal(reloaded.engines.opencode.enabled, false);

  // Builtin engine probe is always ready.
  const builtinHealth = await probeLocalEngineHealth('pi-studio');
  assert.equal(builtinHealth.ok, true);
  assert.equal(builtinHealth.authStatus, 'ready');
  assert.equal(builtinHealth.mcpSupported, true);

  // External CLI probe honors customBinary and detects env auth indicator without leaking values.
  const fakeOc = path.join(dir, 'fake-opencode');
  fs.writeFileSync(fakeOc, `#!${process.execPath}\nconsole.log('opencode 1.25.0');\n`, { mode: 0o755 });
  const ocHealth = await probeLocalEngineHealth('opencode', {
    customBinary: fakeOc,
    env: { PATH: dir, OPENCODE_API_KEY: 'super-secret-value-never-returned' },
  });
  assert.equal(ocHealth.ok, true);
  assert.equal(ocHealth.available, true);
  assert.equal(ocHealth.version, '1.25.0');
  assert.equal(ocHealth.binaryPath, fakeOc);
  assert.equal(ocHealth.authStatus, 'ready');
  assert.equal(ocHealth.authDetail.includes('super-secret-value-never-returned'), false);
  assert.equal(ocHealth.mcpSupported, true);

  // Missing engine returns clean missing state.
  const missingHealth = await probeLocalEngineHealth('aider', { env: { PATH: dir } });
  assert.equal(missingHealth.ok, false);
  assert.equal(missingHealth.available, false);
  assert.equal(missingHealth.authStatus, 'missing');

  // applyEngineSettingsToBot applies engine defaults only where the bot omitted them, and splits quoted extraArgs.
  const { applyEngineSettingsToBot, splitCliArgs } = require('../../electron/main/domains/team/engines/index.cjs');
  assert.deepEqual(splitCliArgs('--profile "fast dev" --flag=\'a b\''), ['--profile', 'fast dev', '--flag=a b']);
  const mergedBot = applyEngineSettingsToBot(
    {
      id: 'b-1',
      engineId: 'opencode',
      engineModel: '',
      engineReasoning: 'default',
      enginePermissionMode: 'cli_default',
      customEngine: { args: ['--bot-flag'] },
    },
    saved.engines.opencode,
  );
  assert.equal(mergedBot.engineModel, 'opencode-go/deepseek-v4.1-flash');
  assert.equal(mergedBot.engineReasoning, 'high');
  assert.equal(mergedBot.enginePermissionMode, 'full_auto');
  assert.equal(mergedBot.customEngine.binaryPath, '/usr/local/bin/opencode');
  assert.deepEqual(mergedBot.customEngine.args, ['--profile', 'fast', '--bot-flag']);

  // PATH helpers preserve login shell PATH entries and prepend binary dir for `#!/usr/bin/env node` shims.
  const { mergeLoginAndProcessEnv, prependBinaryDirToEnv } = require('../../electron/main/domains/team/engines/discovery.cjs');
  const mergedEnv = mergeLoginAndProcessEnv(
    { PATH: '/Users/dev/.nvm/versions/node/v24.16.0/bin:/opt/homebrew/bin', CUSTOM_TOKEN: 'ok' },
    { PATH: '/usr/bin:/bin' },
  );
  assert.equal(mergedEnv.CUSTOM_TOKEN, 'ok');
  assert.equal(mergedEnv.PATH.startsWith('/Users/dev/.nvm/versions/node/v24.16.0/bin'), true);
  assert.equal(mergedEnv.PATH.includes('/usr/bin'), true);

  const prepended = prependBinaryDirToEnv({ PATH: '/usr/bin:/bin' }, '/opt/custom/bin/codex');
  assert.equal(prepended.PATH.startsWith('/opt/custom/bin'), true);

  // Failing CLI surfaces first stderr diagnostic line instead of generic Command failed message.
  const brokenCli = path.join(dir, 'broken-codex');
  fs.writeFileSync(brokenCli, `#!${process.execPath}\nconsole.error('missing runtime lib');\nprocess.exit(1);\n`, { mode: 0o755 });
  const brokenHealth = await probeLocalEngineHealth('codex', { customBinary: brokenCli, env: { PATH: '/usr/bin:/bin' } });
  assert.equal(brokenHealth.ok, false);
  assert.equal(brokenHealth.authDetail.includes('missing runtime lib'), true);
});

test('CLI invocation builders, Pi CLI JSON parser, stdio MCP forwarder, @all mentions, and queued extraNote work end-to-end', async (t) => {
  const { repo } = createFixture(t);
  const { getEngineSpec } = require('../../electron/main/domains/team/engines/catalog.cjs');
  const {
    buildStreamCliInvocation,
    createStreamAccumulator,
  } = require('../../electron/main/domains/team/engines/adapters/stream-cli-adapter.cjs');
  const {
    issueTaskMcpBridgeGrant,
  } = require('../../electron/main/domains/team/engines/team-mcp-bridge.cjs');
  const { extractMentionedBots } = require('../../electron/main/domains/team/team-mailbox.cjs');

  // 1. Codex 0.173+ flags: never emits removed --full-auto, supports resume & non-git --skip-git-repo-check.
  const codexFresh = buildStreamCliInvocation(getEngineSpec('codex'), {
    bot: { engineModel: 'o3', engineReasoning: 'high', enginePermissionMode: 'full_auto' },
    prompt: '- fix bug',
    isolated: false,
  });
  assert.equal(codexFresh.args.includes('--full-auto'), false);
  assert.equal(codexFresh.args.includes('--dangerously-bypass-approvals-and-sandbox'), true);
  assert.equal(codexFresh.args.includes('--skip-git-repo-check'), true);
  assert.deepEqual(codexFresh.args.slice(-2), ['--', '- fix bug']);

  const codexResume = buildStreamCliInvocation(getEngineSpec('codex'), {
    bot: { enginePermissionMode: 'workspace_auto' },
    prompt: 'continue',
    sessionId: 'thr_123',
    isolated: true,
  });
  assert.deepEqual(codexResume.args.slice(0, 3), ['exec', 'resume', '--json']);
  assert.equal(codexResume.args.includes('--sandbox'), false);
  assert.equal(codexResume.args.includes('sandbox_mode="workspace-write"'), true);
  assert.deepEqual(codexResume.args.slice(-3), ['--', 'thr_123', 'continue']);

  // 2. OpenCode flags include --auto on full_auto and `--` before prompt.
  const ocInv = buildStreamCliInvocation(getEngineSpec('opencode'), {
    bot: { engineModel: 'openai/gpt-5', engineReasoning: 'high', enginePermissionMode: 'full_auto' },
    prompt: '- list files',
  });
  assert.equal(ocInv.args.includes('--auto'), true);
  assert.equal(ocInv.args.includes('--thinking'), true);
  assert.equal(buildStreamCliInvocation(getEngineSpec('opencode'), {
    bot: { engineReasoning: 'off' }, prompt: 'hello',
  }).args.includes('--thinking'), false);
  assert.deepEqual(ocInv.args.slice(-2), ['--', '- list files']);

  // 3. Pi CLI `--mode json` streaming + message_end deduplication.
  const piInv = buildStreamCliInvocation(getEngineSpec('pi-cli'), {
    bot: { engineModel: 'sonnet', engineReasoning: 'medium' },
    prompt: '- hello',
  });
  assert.deepEqual(piInv.args.slice(0, 4), ['-p', '--mode', 'json', '--no-session']);
  assert.deepEqual(piInv.args.slice(-2), ['--', '- hello']);

  const acc = createStreamAccumulator('hello');
  acc.ingestLine(JSON.stringify({ type: 'session', id: 'pi_ses_01' }));
  acc.ingestLine(JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: '思考中' } }));
  acc.ingestLine(JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '半截' } }));
  assert.equal(acc.summary(), '半截');
  acc.ingestLine(JSON.stringify({
    type: 'message_end',
    message: {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: '完整思考' },
        { type: 'toolCall', id: 'tc1', name: 'read', arguments: { path: 'index.js' } },
        { type: 'text', text: '完整回复内容' },
      ],
      usage: { totalTokens: 321, cost: { total: 0.0042 } },
    },
  }));
  assert.equal(acc.state.sessionId, 'pi_ses_01');
  assert.equal(acc.state.tokens, 321);
  assert.equal(acc.state.costUsd, 0.0042);
  assert.equal(acc.summary(), '完整回复内容');

  // 4. Real child-process spawn of team-mcp-stdio.cjs with ELECTRON_RUN_AS_NODE=1 over stdio JSON-RPC.
  const { spawn } = require('node:child_process');
  const botA = saveTeamBot({ name: 'Alpha', engineId: 'codex', roleKind: 'lead' });
  const botB = saveTeamBot({ name: 'Beta', engineId: 'opencode', roleKind: 'worker' });
  const room = teamCreateRoom(repo, '联调频道');
  const task = createTeamTask(repo, { title: 'stdio MCP 实测', assigneeBotId: botA.id, roomId: room.id });
  const grant = await issueTaskMcpBridgeGrant({ taskId: task.id, botId: botA.id });
  t.after(() => grant.revoke());
  assert.equal(grant.stdioServerSpec.env.ELECTRON_RUN_AS_NODE, '1');

  const stdioReplies = await new Promise((resolve, reject) => {
    const child = spawn(grant.stdioServerSpec.command, grant.stdioServerSpec.args, {
      env: { ...process.env, ...grant.stdioServerSpec.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const out = [];
    let buf = '';
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      for (const l of lines) {
        if (l.trim()) out.push(JSON.parse(l));
      }
      if (out.length >= 2) {
        child.stdin.end();
      }
    });
    child.on('error', reject);
    child.on('close', () => resolve(out));
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`);
    child.stdin.write(`${JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'team_post_update', arguments: { message: 'stdio 桥接实测通过' } },
    })}\n`);
  });
  assert.equal(stdioReplies[0].result.serverInfo.name, 'pi-studio-team');
  assert.equal(stdioReplies[1].result.isError, undefined);
  assert.ok(listRoomMessages(room.id).some((m) => m.content.includes('stdio 桥接实测通过')));

  // 5. @all and @所有人 mention all joined bots.
  assert.equal(extractMentionedBots('@all 大家看下这个方案', [botA, botB]).length, 2);
  assert.equal(extractMentionedBots('@所有人 请同步进度', [botA, botB]).length, 2);
});

test('bounded stream/PTY buffers, process-group abort, discovery override cache, and stuck room-stream recovery hold under stress', async (t) => {
  const { dir, repo } = createFixture(t);
  const { createTailBuffer, truncateToolArguments } = require('../../electron/main/domains/team/engines/adapters/process-utils.cjs');
  const { createStreamAccumulator, executeStreamCliAdapter } = require('../../electron/main/domains/team/engines/adapters/stream-cli-adapter.cjs');
  const { executePtyAdapter } = require('../../electron/main/domains/team/engines/adapters/pty-adapter.cjs');
  const { discoverLocalEngines, clearEngineDiscoveryCache } = require('../../electron/main/domains/team/engines/discovery.cjs');
  const { postRoomMessage } = require('../../electron/main/domains/team/team-mailbox.cjs');
  const {
    recoverTeamTasksOnStartup,
    setAutoReviewerForTest,
    stopTeamTask,
    triggerTaskAutoReview,
  } = require('../../electron/main/domains/team/team-orchestrator.cjs');

  // 1. Bounded tail buffer & stream accumulator under 5,000 lines (>1MB) + huge tool arguments.
  const tail = createTailBuffer(1_000, '\n');
  for (let i = 0; i < 400; i += 1) {
    tail.push(`line-${i}-${'x'.repeat(20)}`);
  }
  const tailOut = tail.toString();
  assert.ok(tailOut.length <= 1_000);
  assert.equal(tailOut.includes('line-399-'), true);

  const hugeArgs = truncateToolArguments({ content: 'A'.repeat(20_000), keep: 42 });
  assert.ok(hugeArgs.content.length <= 1_505);
  assert.equal(hugeArgs.keep, 42);

  const acc = createStreamAccumulator('stress');
  const t0 = Date.now();
  for (let i = 0; i < 3_000; i += 1) {
    acc.ingestLine(JSON.stringify({ type: 'text', part: { text: `chunk-${i}-${'y'.repeat(180)}` } }));
  }
  acc.ingestLine(JSON.stringify({
    type: 'tool_use',
    part: { id: 'big-tc', tool: 'write', input: { filePath: 'a.ts', body: 'Z'.repeat(50_000) } },
  }));
  const elapsedMs = Date.now() - t0;
  assert.ok(elapsedMs < 1_500, `3k-line ingest should stay fast, took ${elapsedMs}ms`);
  assert.equal(acc.state.rawLines.length, 200);
  assert.equal(acc.state.rawLines.at(-1).includes('big-tc'), true);
  assert.ok(acc.state.toolCalls.at(-1).arguments.body.length <= 1_505);
  const tr = acc.buildTranscript();
  const assistantText = tr[1].content.find((b) => b.type === 'text')?.text || '';
  assert.ok(assistantText.length <= 16_000);
  assert.equal(assistantText.includes('chunk-2999-'), true);

  // 2. PTY adapter retains final output even after >300 stdout chunks.
  const noisyPty = path.join(dir, 'noisy-pty');
  fs.writeFileSync(
    noisyPty,
    `#!${process.execPath}\nfor (let i = 0; i < 350; i++) process.stdout.write('step-' + i + '\\n');\nprocess.stdout.write('FINAL_MARKER_OK\\n');\n`,
    { mode: 0o755 },
  );
  const ptyOutcome = await executePtyAdapter({
    task: { id: 't-pty' },
    bot: { engineId: 'custom-cli', customEngine: { binaryPath: noisyPty, args: [] } },
    worktreeInfo: { cwd: repo, isolated: false, port: 0 },
    prompt: 'go',
    overlay: {},
  });
  assert.equal(ptyOutcome.status, 'completed');
  assert.equal(ptyOutcome.summary.includes('FINAL_MARKER_OK'), true);

  // 3. Process-group abort terminates child and detached grandchild cleanly on POSIX.
  if (process.platform !== 'win32') {
    const pidFile = path.join(dir, 'grandchild.pid');
    const sleeper = path.join(dir, 'sleeper-cli');
    fs.writeFileSync(
      sleeper,
      `#!${process.execPath}\n`
        + `const fs = require('node:fs');\n`
        + `const { spawn } = require('node:child_process');\n`
        + `const gc = spawn(${JSON.stringify(process.execPath)}, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });\n`
        + `fs.writeFileSync(${JSON.stringify(pidFile)}, String(gc.pid));\n`
        + `console.log(JSON.stringify({ type: 'text', part: { text: 'started' } }));\n`
        + `setInterval(() => {}, 1000);\n`,
      { mode: 0o755 },
    );
    const ac = new AbortController();
    const runPromise = executeStreamCliAdapter({
      task: { id: 't-abort' },
      bot: { engineId: 'custom-cli', customEngine: { binaryPath: sleeper, args: [] } },
      worktreeInfo: { cwd: repo, isolated: false, port: 0 },
      prompt: 'wait',
      overlay: {},
      signal: ac.signal,
      onTranscriptUpdate: () => {
        if (!ac.signal.aborted) ac.abort();
      },
    });
    const abortOutcome = await runPromise;
    assert.equal(abortOutcome.status, 'stopped');
    const gcPid = Number(fs.readFileSync(pidFile, 'utf8').trim());
    assert.ok(gcPid > 0);
    await new Promise((r) => setTimeout(r, 150));
    let gcAlive = false;
    try {
      process.kill(gcPid, 0);
      gcAlive = true;
    } catch {
      gcAlive = false;
    }
    assert.equal(gcAlive, false, 'grandchild process should be terminated with process group');
  }

  // 4. discoverLocalEngines caches custom binaryOverrides instead of rescanning every call.
  clearEngineDiscoveryCache();
  const overrides = { codex: noisyPty };
  const firstScan = await discoverLocalEngines({ binaryOverrides: overrides });
  const tCache0 = Date.now();
  const secondScan = await discoverLocalEngines({ binaryOverrides: overrides });
  assert.strictEqual(secondScan, firstScan);
  assert.ok(Date.now() - tCache0 < 50);
  clearEngineDiscoveryCache();

  // 5. recoverTeamTasksOnStartup clears stuck streaming:true room messages.
  const bot = saveTeamBot({ name: 'RecoverBot', engineId: 'pi-studio', roleKind: 'worker' });
  const room = teamCreateRoom(repo, '恢复测试频道');
  const stuckMsg = postRoomMessage(room.id, {
    senderType: 'bot',
    senderBotId: bot.id,
    messageKind: 'chat',
    content: '正在思考…',
    payload: { streaming: true, engineId: 'pi-studio' },
  });
  const rec = recoverTeamTasksOnStartup();
  assert.ok(rec.recoveredRoomMessages >= 1);
  const updatedMsg = listRoomMessages(room.id).find((m) => m.id === stuckMsg.id);
  assert.equal(updatedMsg.payload.streaming, false);
  assert.equal(updatedMsg.payload.error, true);
  assert.equal(updatedMsg.content.includes('中断'), true);

  // 6. triggerTaskAutoReview rejects concurrent duplicate calls and honors stopTeamTask abort.
  const reviewBot = saveTeamBot({ name: 'GateReviewer', engineId: 'pi-studio', roleKind: 'reviewer' });
  const task = createTeamTask(repo, { title: '并发审查保护', assigneeBotId: bot.id, reviewerBotId: reviewBot.id });
  const { prepareTaskWorktree } = require('../../electron/main/domains/team/team-worktree.cjs');
  const wt = await prepareTaskWorktree(task, bot);
  const { updateTeamTask } = require('../../electron/main/domains/team/team-store.cjs');
  updateTeamTask(task.id, { worktreeId: wt.worktreeId, branchName: wt.branchName, baseBranch: wt.baseBranch, status: 'in_review' });
  fs.writeFileSync(path.join(wt.cwd, 'review-probe.txt'), 'change\n');

  let releaseReview;
  let markReviewStarted;
  const reviewStarted = new Promise((resolve) => {
    markReviewStarted = resolve;
  });
  let abortedObserved = false;
  setAutoReviewerForTest(async ({ signal }) => new Promise((resolve) => {
    markReviewStarted?.();
    if (signal?.aborted) {
      abortedObserved = true;
      resolve({ verdict: 'approved', summary: 'aborted', notes: [] });
      return;
    }
    signal?.addEventListener('abort', () => {
      abortedObserved = true;
      resolve({ verdict: 'approved', summary: 'aborted', notes: [] });
    }, { once: true });
    releaseReview = () => resolve({ verdict: 'approved', summary: 'ok', notes: [] });
  }));
  t.after(() => {
    setAutoReviewerForTest(null);
    releaseReview?.();
  });

  const p1 = triggerTaskAutoReview(task.id, { autoFix: false });
  await reviewStarted;
  await assert.rejects(() => triggerTaskAutoReview(task.id, { autoFix: false }), /运行中/);
  await stopTeamTask(task.id);
  const r1 = await p1;
  assert.equal(abortedObserved, true);
  assert.equal(r1.ok, false);
});

test('antigravity stream-json parsing, codex tool-call deduplication, and sequential @A -> @B pipeline handoff', async (t) => {
  const { repo } = createFixture(t);
  const { getEngineSpec } = require('../../electron/main/domains/team/engines/catalog.cjs');
  const {
    buildStreamCliInvocation,
    createStreamAccumulator,
  } = require('../../electron/main/domains/team/engines/adapters/stream-cli-adapter.cjs');
  const {
    extractMentionedBots,
    listRoomMessages,
    sendHumanRoomMessage,
  } = require('../../electron/main/domains/team/team-mailbox.cjs');
  const {
    setTeamTaskExecutorForTest,
    triggerRoomChatReplies,
    waitForTeamExecutionsForTest,
  } = require('../../electron/main/domains/team/team-orchestrator.cjs');
  const { teamCreateRoom, teamSetRoomBots } = require('../../electron/main/domains/team/team-project.cjs');

  // 1. Antigravity CLI stream-json invocation includes --output-format stream-json, default model fallback, and --resume.
  const agyInv = buildStreamCliInvocation(getEngineSpec('antigravity-cli'), {
    bot: { engineModel: '', engineReasoning: 'high', enginePermissionMode: 'workspace_auto' },
    prompt: 'hello',
    sessionId: 'conv-agy-123',
  });
  assert.ok(agyInv.args.includes('--output-format'));
  assert.ok(agyInv.args.includes('stream-json'));
  assert.ok(agyInv.args.includes('--model'));
  assert.ok(agyInv.args.includes('--resume'));
  assert.ok(agyInv.args.includes('conv-agy-123'));
  assert.ok(agyInv.args.includes('--effort'));
  assert.ok(agyInv.args.includes('--mode'));

  // 2. Antigravity stream-json NDJSON frames stream text_delta, capture conversation_id & tokens.
  const agyAcc = createStreamAccumulator('hi');
  agyAcc.ingestLine(JSON.stringify({ event: 'init', conversation_id: 'conv-live-1', init: { model: 'gemini-4-carbon-medium' } }));
  agyAcc.ingestLine(JSON.stringify({ event: 'step_update', step_update: { step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: '你好，' } }));
  agyAcc.ingestLine(JSON.stringify({ event: 'step_update', step_update: { step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: '世界！' } }));
  assert.equal(agyAcc.summary(), '你好，世界！');
  agyAcc.ingestLine(JSON.stringify({ event: 'result', result: { conversation_id: 'conv-live-1', status: 'SUCCESS', response: '你好，世界！', usage: { total_tokens: 420 } } }));
  assert.equal(agyAcc.state.sessionId, 'conv-live-1');
  assert.equal(agyAcc.state.tokens, 420);

  // 3. Codex item.started + item.completed deduplicate by id and strip /bin/zsh -lc wrapper.
  const codexAcc = createStreamAccumulator('inspect');
  codexAcc.ingestLine(JSON.stringify({
    type: 'item.started',
    item: { id: 'cmd_1', type: 'command_execution', command: '/bin/zsh -lc "rg foo src"', status: 'in_progress' },
  }));
  assert.equal(codexAcc.state.toolCalls.length, 1);
  assert.equal(codexAcc.state.toolCalls[0].status, 'running');
  assert.equal(codexAcc.state.toolCalls[0].arguments.command, 'rg foo src');
  codexAcc.ingestLine(JSON.stringify({
    type: 'item.completed',
    item: { id: 'cmd_1', type: 'command_execution', command: '/bin/zsh -lc "rg foo src"', status: 'completed', exit_code: 0 },
  }));
  assert.equal(codexAcc.state.toolCalls.length, 1, 'Completed item must update in-place instead of duplicating');
  assert.equal(codexAcc.state.toolCalls[0].status, 'completed');

  // 4. Sequential `@A 先...后 @B ...` runs A first then B exactly once (even if A mentions @B).
  const botA = saveTeamBot({ name: 'SKILL评测官', engineId: 'pi-studio', roleKind: 'reviewer' });
  const botB = saveTeamBot({ name: '王霸天', engineId: 'pi-studio', roleKind: 'lead' });
  assert.deepEqual(
    extractMentionedBots('@王霸天 和 @SKILL评测官', [botA, botB]).map((b) => b.name),
    ['王霸天', 'SKILL评测官'],
    'extractMentionedBots must preserve exact appearance order in text',
  );

  const room = teamCreateRoom(repo, '顺序接力频道');
  teamSetRoomBots(repo, room.id, [botA.id, botB.id]);

  const callOrder = [];
  setTeamTaskExecutorForTest(async ({ bot }) => {
    callOrder.push(bot.name);
    if (bot.id === botA.id) {
      return {
        status: 'completed',
        summary: '评测完毕 @王霸天 请给出重构优先级',
        transcript: [{ role: 'assistant', content: [{ type: 'text', text: '评测完毕 @王霸天 请给出重构优先级' }] }],
      };
    }
    return {
      status: 'completed',
      summary: '收到评测，已给出重构优先级方案',
      transcript: [{ role: 'assistant', content: [{ type: 'text', text: '收到评测，已给出重构优先级方案' }] }],
    };
  });
  t.after(() => setTeamTaskExecutorForTest(null));

  sendHumanRoomMessage(
    room.id,
    { content: '@SKILL评测官 先评测 ppt-authoring 列出问题后，@王霸天 给出重构优先级。' },
    { triggerChatReplies: triggerRoomChatReplies },
  );
  await waitForTeamExecutionsForTest();
  assert.deepEqual(callOrder, ['SKILL评测官', '王霸天'], 'Sequential handoff must run A then B exactly once without double-firing B');
  const msgs = listRoomMessages(room.id);
  assert.equal(msgs.filter((m) => m.senderBotId === botB.id).length, 1);
});

test('ACP session pool reuses warm subprocess across turns and bridges live human permission approvals in-place', async (t) => {
  const { dir, repo } = createFixture(t, { withGit: false });
  const {
    getAcpPoolStats,
    replyEscalationMessage,
    shutdownAcpSessions,
    teamSetRoomBots,
  } = require('../../electron/main/domains/team/index.cjs');
  t.after(() => shutdownAcpSessions());

  const mockAcp = path.join(dir, 'mock-acp-pool');
  fs.writeFileSync(
    mockAcp,
    `#!${process.execPath}
const readline = require('node:readline');
if (process.argv.includes('--version')) {
  console.log('acp-pool-mock 1.0.0');
  process.exit(0);
}
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let initCount = 0;
let turn = 0;
let pendingPromptId = null;
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    initCount += 1;
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }));
  } else if (msg.method === 'session/new') {
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'acp_pool_ses_1' } }));
  } else if (msg.method === 'session/prompt') {
    turn += 1;
    if (turn === 1) {
      pendingPromptId = msg.id;
      console.log(JSON.stringify({
        jsonrpc: '2.0',
        id: 9001,
        method: 'session/request_permission',
        params: {
          toolCall: { title: '写入 src/app.ts' },
          options: [
            { optionId: 'opt_allow_once', name: '允许一次', kind: 'allow_once' },
            { optionId: 'opt_reject_once', name: '拒绝', kind: 'reject_once' },
          ],
        },
      }));
    } else {
      console.log(JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { update: { sessionUpdate: 'agent_message_chunk', content: { text: 'turn=' + turn + ' init=' + initCount + ' pid=' + process.pid } } },
      }));
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }));
    }
  } else if (msg.id === 9001 && pendingPromptId !== null) {
    const chosen = msg.result?.outcome?.optionId || 'cancelled';
    console.log(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { update: { sessionUpdate: 'agent_message_chunk', content: { text: 'approved=' + chosen + ' init=' + initCount + ' pid=' + process.pid } } },
    }));
    console.log(JSON.stringify({ jsonrpc: '2.0', id: pendingPromptId, result: { stopReason: 'end_turn' } }));
    pendingPromptId = null;
  }
});
`,
    { mode: 0o755 },
  );

  const bot = saveTeamBot({
    name: 'ACP 持久化代理',
    engineId: 'custom-acp',
    enginePermissionMode: 'cli_default',
    customEngine: { binaryPath: mockAcp, args: ['acp'] },
  });
  const room = teamCreateRoom(repo, 'ACP 审批频道');
  teamSetRoomBots(repo, room.id, [bot.id]);
  const task = createTeamTask(repo, { title: '验证 ACP 长连接与审批', assigneeBotId: bot.id, roomId: room.id });

  const { registerPendingAcpPermission } = require('../../electron/main/domains/team/index.cjs');
  const { postRoomMessage } = require('../../electron/main/domains/team/team-mailbox.cjs');

  let escalationMsgId = '';
  const firstTurnPromise = executeAcpAdapter({
    task,
    bot,
    worktreeInfo: { cwd: repo, isolated: false },
    prompt: 'First turn needing permission',
    sessionPoolKey: `test:${task.id}:${bot.id}`,
    keepAlive: true,
    onPermissionRequest: ({ toolCall, options }) => {
      const msg = postRoomMessage(room.id, {
        taskId: task.id,
        senderType: 'bot',
        senderBotId: bot.id,
        messageKind: 'escalation',
        content: `请求权限确认：${toolCall?.title || ''}`,
        payload: { kind: 'acp_permission', acpOptions: options, options: options.map((o) => o.name) },
        resolved: false,
      });
      escalationMsgId = msg.id;
      return new Promise((resolve) => {
        registerPendingAcpPermission(msg.id, { options, resolve });
      });
    },
  });

  // Wait until the ACP subprocess emits session/request_permission.
  for (let i = 0; i < 60 && !escalationMsgId; i += 1) {
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.ok(escalationMsgId, 'ACP permission request must post an escalation card');
  assert.equal(getAcpPoolStats().pendingPermissions, 1);

  const replyRes = replyEscalationMessage(escalationMsgId, { reply: '允许一次', optionId: 'opt_allow_once' });
  assert.equal(replyRes.escalation.resolved, true);
  assert.equal(replyRes.escalation.payload.resumeState, 'live_resumed');

  const first = await firstTurnPromise;
  assert.equal(first.status, 'completed');
  assert.equal(first.reusedSession, false);
  assert.match(first.summary, /approved=opt_allow_once init=1/);
  const firstPid = first.summary.match(/pid=(\d+)/)?.[1];
  assert.ok(firstPid);
  assert.equal(getAcpPoolStats().activeSessions, 1);

  // Second turn on the same pool key reuses the warm process & sessionId without re-initializing.
  const second = await executeAcpAdapter({
    task,
    bot,
    worktreeInfo: { cwd: repo, isolated: false },
    prompt: 'Second turn reusing session',
    sessionPoolKey: `test:${task.id}:${bot.id}`,
    keepAlive: true,
  });
  assert.equal(second.status, 'completed');
  assert.equal(second.reusedSession, true);
  assert.match(second.summary, new RegExp(`turn=2 init=1 pid=${firstPid}`));

  shutdownAcpSessions();
  assert.equal(getAcpPoolStats().activeSessions, 0);
});

test('ensureProjectDefaultRoom bootstraps zero-config Lead and room, and composer raceBotIds launches Best-of-N', async (t) => {
  const { repo } = createFixture(t);
  const {
    createFanoutBatch,
    ensureProjectDefaultRoom,
    sendHumanRoomMessage,
    teamSetRoomBots,
  } = require('../../electron/main/domains/team/index.cjs');

  const first = ensureProjectDefaultRoom(repo);
  assert.equal(first.bootstrapped, true);
  assert.equal(first.bots.length, 1);
  assert.equal(first.bots[0].roleKind, 'lead');
  assert.equal(first.rooms.length, 1);
  assert.equal(first.room.name, '主协作频道');
  assert.deepEqual(first.room.botIds, [first.bots[0].id]);

  // Calling again is idempotent.
  const second = ensureProjectDefaultRoom(repo);
  assert.equal(second.bootstrapped, false);
  assert.equal(second.rooms.length, 1);

  // Composer raceBotIds triggers Best-of-N fanout directly from room chat.
  const workerB = saveTeamBot({ name: '方案 B 工程师', engineId: 'pi-studio', roleKind: 'worker' });
  teamSetRoomBots(repo, first.room.id, [first.bots[0].id, workerB.id]);
  const res = sendHumanRoomMessage(
    first.room.id,
    {
      content: '优化缓存命中率',
      createTask: true,
      isolation: 'worktree',
      raceBotIds: [first.bots[0].id, workerB.id],
    },
    { createFanout: createFanoutBatch },
  );
  assert.ok(res.fanoutGroupId);
  assert.equal(res.createdTasks.length, 2);
  assert.ok(res.createdTasks.every((item) => item.fanoutGroupId === res.fanoutGroupId));
});

test('room-linked task execution streams live bot message with tool outputs and final Markdown directly in room chat', async (t) => {
  const { repo } = createFixture(t);
  const { setTeamTaskExecutorForTest, teamSetRoomBots } = require('../../electron/main/domains/team/index.cjs');
  const bot = saveTeamBot({ name: 'Team Leader', engineId: 'pi-studio', roleKind: 'lead' });
  const room = teamCreateRoom(repo, '代码审查频道');
  teamSetRoomBots(repo, room.id, [bot.id]);
  const task = createTeamTask(repo, {
    title: '审查冗余代码',
    description: '列出可以清理的无用文件',
    assigneeBotId: bot.id,
    roomId: room.id,
    isolationMode: 'workspace',
  });

  setTeamTaskExecutorForTest(async ({ onTranscriptUpdate }) => {
    onTranscriptUpdate?.([
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: '先统计各目录文件数量' },
          { type: 'toolCall', id: 'tc-1', name: 'bash', arguments: { command: 'wc -l' }, status: 'running' },
        ],
      },
    ]);
    await new Promise((resolve) => setTimeout(resolve, 60));
    return {
      status: 'completed',
      summary: '审查完成',
      tokens: 320,
      costUsd: 0.01,
      transcript: [
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: '先统计各目录文件数量' },
            { type: 'toolCall', id: 'tc-1', name: 'bash', arguments: { command: 'wc -l' } },
            { type: 'text', text: '## 审查结论\n\n未发现明显死代码。' },
          ],
        },
        {
          role: 'toolResult',
          toolCallId: 'tc-1',
          content: [{ type: 'text', text: '<harness>\nfiles=12\n</harness>' }],
          isError: false,
        },
      ],
    };
  });
  t.after(() => setTeamTaskExecutorForTest(null));

  dispatchTeamTask(task.id);
  await waitForTeamExecutionsForTest();

  const msgs = listRoomMessages(room.id, { limit: 20 });
  const liveChatMsg = msgs.find((m) => m.messageKind === 'chat' && m.taskId === task.id && m.payload?.taskRun);
  assert.ok(liveChatMsg, 'expected live Bot chat message for room-linked task');
  assert.equal(liveChatMsg.payload.streaming, false);
  assert.equal(liveChatMsg.content, '## 审查结论\n\n未发现明显死代码。');
  assert.equal(liveChatMsg.payload.thinking, '先统计各目录文件数量');
  assert.equal(liveChatMsg.payload.toolCalls.length, 1);
  assert.equal(liveChatMsg.payload.toolCalls[0].output, 'files=12');

  const reviewMsg = msgs.find((m) => m.messageKind === 'review_ready' && m.taskId === task.id);
  assert.ok(reviewMsg);
  assert.equal(reviewMsg.payload.hasLiveMessage, true);
});

test('ACP adapter applies engineModel (resolving bare IDs against provider/model configOptions) and engineReasoning', async (t) => {
  const { dir, repo } = createFixture(t);
  const { resolveAcpModelValue, shutdownAcpSessions } = require('../../electron/main/domains/team/engines/adapters/acp-adapter.cjs');
  t.after(() => shutdownAcpSessions());

  const sampleOptions = [
    {
      id: 'model',
      category: 'model',
      currentValue: 'opencode/big-pickle',
      options: [
        { value: 'opencode/big-pickle', name: 'OpenCode/Big Pickle' },
        { value: 'opencode/deepseek-v4.1-flash', name: 'OpenCode/DeepSeek V4.1 Flash' },
        { value: 'opencode-go/deepseek-v4.1-flash', name: 'OpenCode Go/DeepSeek V4.1 Flash' },
        { value: 'deepseek/deepseek-flash', name: 'DeepSeek/Flash' },
      ],
    },
  ];
  assert.equal(resolveAcpModelValue('deepseek-v4.1-flash', { configOptions: sampleOptions }), 'opencode/deepseek-v4.1-flash');
  assert.equal(resolveAcpModelValue('opencode-go/deepseek-v4.1-flash', { configOptions: sampleOptions }), 'opencode-go/deepseek-v4.1-flash');
  assert.equal(resolveAcpModelValue('deepseek-flash', { configOptions: sampleOptions }), 'deepseek/deepseek-flash');

  const mockAcp = path.join(dir, 'mock-acp-model.cjs');
  fs.writeFileSync(
    mockAcp,
    `#!${process.execPath}
const readline = require('node:readline');
if (process.argv.includes('--version')) {
  console.log('acp-model-mock 1.0.0');
  process.exit(0);
}
let currentModel = 'opencode/big-pickle';
let currentEffort = 'low';
function configOptions() {
  return [
    {
      id: 'model',
      category: 'model',
      currentValue: currentModel,
      options: [
        { value: 'opencode/big-pickle' },
        { value: 'opencode/deepseek-v4.1-flash' },
        { value: 'opencode-go/deepseek-v4.1-flash' },
      ],
    },
    ...(currentModel !== 'opencode/big-pickle' ? [{
      id: 'effort',
      category: 'thought_level',
      currentValue: currentEffort,
      options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }],
    }] : []),
  ];
}
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }));
  } else if (msg.method === 'session/new') {
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'acp_ses_model', configOptions: configOptions() } }));
  } else if (msg.method === 'session/set_config_option') {
    if (msg.params?.configId === 'model') currentModel = msg.params.value;
    if (msg.params?.configId === 'effort') currentEffort = msg.params.value;
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { configOptions: configOptions() } }));
  } else if (msg.method === 'session/prompt') {
    console.log(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { update: { sessionUpdate: 'agent_message_chunk', content: { text: 'model=' + currentModel + ' effort=' + currentEffort } } },
    }));
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }));
  }
});
`,
    { mode: 0o755 },
  );

  const bot = saveTeamBot({
    name: 'OpenCode 模型测试',
    engineId: 'custom-acp',
    engineModel: 'deepseek-v4.1-flash',
    engineReasoning: 'high',
    customEngine: { binaryPath: mockAcp, args: ['acp'] },
  });
  const task = createTeamTask(repo, { title: '验证 ACP 模型切换', assigneeBotId: bot.id });
  const poolKey = `test:model:${task.id}:${bot.id}`;

  const first = await executeAcpAdapter({
    task,
    bot,
    worktreeInfo: { cwd: repo, isolated: false },
    prompt: 'First prompt',
    sessionPoolKey: poolKey,
    keepAlive: true,
  });
  assert.equal(first.status, 'completed');
  assert.match(first.summary, /model=opencode\/deepseek-v4\.1-flash effort=high/);

  // Reusing the warm session after editing the bot's model switches the active model in-place.
  const second = await executeAcpAdapter({
    task,
    bot: { ...bot, engineModel: 'opencode-go/deepseek-v4.1-flash', engineReasoning: 'medium' },
    worktreeInfo: { cwd: repo, isolated: false },
    prompt: 'Second prompt',
    sessionPoolKey: poolKey,
    keepAlive: true,
  });
  assert.equal(second.status, 'completed');
  assert.equal(second.reusedSession, true);
  assert.match(second.summary, /model=opencode-go\/deepseek-v4\.1-flash effort=medium/);

  shutdownAcpSessions();
});

test('resolveAcpPermissionRequest never approves negated replies and prioritizes exact option names', () => {
  const {
    registerPendingAcpPermission,
    resolveAcpPermissionRequest,
  } = require('../../electron/main/domains/team/engines/adapters/acp-adapter.cjs');

  const options = [
    { optionId: 'allow-1', name: '允许一次', kind: 'allow_once' },
    { optionId: 'reject-1', name: '拒绝', kind: 'reject_once' },
  ];

  const runCase = (id, reply) => {
    let outcome = null;
    registerPendingAcpPermission(id, {
      options,
      resolve(res) { outcome = res; },
    });
    assert.equal(resolveAcpPermissionRequest(id, { reply }), true);
    return outcome;
  };

  assert.deepEqual(runCase('perm-neg-zh', '不允许'), { outcome: { outcome: 'selected', optionId: 'reject-1' } });
  assert.deepEqual(runCase('perm-neg-en', "don't allow"), { outcome: { outcome: 'selected', optionId: 'reject-1' } });
  assert.deepEqual(runCase('perm-neg-ok', 'not ok'), { outcome: { outcome: 'selected', optionId: 'reject-1' } });
  assert.deepEqual(runCase('perm-pos-zh', '允许'), { outcome: { outcome: 'selected', optionId: 'allow-1' } });
  assert.deepEqual(runCase('perm-exact', '拒绝'), { outcome: { outcome: 'selected', optionId: 'reject-1' } });
});

test('parseMacScutilProxy and applyStudioProxyEnv inject OS system proxy for external CLIs while preserving loopback NO_PROXY', () => {
  const { applyStudioProxyEnv, parseMacScutilProxy } = require('../../electron/main/domains/team/engines/discovery.cjs');
  const parsed = parseMacScutilProxy(`
<dictionary> {
  ExceptionsList : <array> {
    0 : 127.0.0.1
    1 : localhost
    2 : *.local
    3 : <local>
  }
  HTTPEnable : 1
  HTTPPort : 7897
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7897
  HTTPSProxy : 127.0.0.1
  SOCKSEnable : 1
  SOCKSPort : 7897
  SOCKSProxy : 127.0.0.1
}
`);
  assert.deepEqual(parsed, {
    http: 'http://127.0.0.1:7897',
    https: 'http://127.0.0.1:7897',
    socks: 'socks5://127.0.0.1:7897',
    bypass: '127.0.0.1,localhost,*.local',
  });

  const injected = applyStudioProxyEnv({ PATH: '/usr/bin' }, parsed, { mode: 'system', proxyUrl: '', bypassRules: '' });
  assert.equal(injected.HTTP_PROXY, 'http://127.0.0.1:7897');
  assert.equal(injected.HTTPS_PROXY, 'http://127.0.0.1:7897');
  assert.equal(injected.https_proxy, 'http://127.0.0.1:7897');
  assert.equal(injected.ALL_PROXY, undefined);
  assert.match(injected.NO_PROXY, /127\.0\.0\.1/);
  assert.match(injected.NO_PROXY, /\*\.local/);

  const direct = applyStudioProxyEnv({ HTTP_PROXY: 'http://127.0.0.1:7897' }, parsed, { mode: 'direct', proxyUrl: '', bypassRules: '' });
  assert.equal(direct.HTTP_PROXY, undefined);
});

test('ACP permission allowAllTurn & updateActiveAcpTurnPermissionMode upgrade active turns without posting duplicate chat bubbles', () => {
  const {
    registerPendingAcpPermission,
    resolveAcpPermissionRequest,
    updateActiveAcpTurnPermissionMode,
  } = require('../../electron/main/domains/team/engines/adapters/acp-adapter.cjs');

  let escalatedTurn = false;
  let resolvedOutcome = null;
  registerPendingAcpPermission('perm-turn-upgrade', {
    botId: 'bot-live-1',
    options: [
      { optionId: 'allow-1', name: 'Allow', kind: 'allow_once' },
      { optionId: 'deny-1', name: 'Deny', kind: 'reject_once' },
    ],
    onAllowAllTurn() { escalatedTurn = true; },
    resolve(res) { resolvedOutcome = res; },
  });
  assert.equal(resolveAcpPermissionRequest('perm-turn-upgrade', { optionId: 'allow-1', reply: 'Allow', allowAllTurn: true }), true);
  assert.equal(escalatedTurn, true);
  assert.deepEqual(resolvedOutcome, { outcome: { outcome: 'selected', optionId: 'allow-1' } });

  let autoApprovedLabel = '';
  let autoOutcome = null;
  registerPendingAcpPermission('perm-bot-auto', {
    botId: 'bot-live-2',
    options: [
      { optionId: 'allow-once', name: 'Allow', kind: 'allow_once' },
      { optionId: 'deny-once', name: 'Deny', kind: 'reject_once' },
    ],
    onAutoApproved(label) { autoApprovedLabel = label; },
    resolve(res) { autoOutcome = res; },
  });
  assert.equal(updateActiveAcpTurnPermissionMode('bot-live-2', 'full_auto'), 1);
  assert.equal(autoApprovedLabel, 'Allow');
  assert.deepEqual(autoOutcome, { outcome: { outcome: 'selected', optionId: 'allow-once' } });
});

test('stream-cli and ACP adapters preserve chronological thinking -> tool -> thinking step order', async (t) => {
  const { createStreamAccumulator } = require('../../electron/main/domains/team/engines/adapters/stream-cli-adapter.cjs');
  const { executeAcpAdapter, shutdownAcpSessions } = require('../../electron/main/domains/team/engines/adapters/acp-adapter.cjs');

  // 1. Stream-CLI accumulator preserves interleaved thinking & toolCall blocks chronologically.
  const acc = createStreamAccumulator('inspect');
  acc.ingestLine(JSON.stringify({ type: 'reasoning', part: { text: 'First plan' } }));
  acc.ingestLine(JSON.stringify({
    type: 'tool_use',
    part: { callID: 't1', tool: 'read', state: { input: { path: 'src/a.ts' }, status: 'completed', output: 'ok' } },
  }));
  acc.ingestLine(JSON.stringify({ type: 'reasoning', part: { text: 'Latest thought after reading' } }));
  acc.ingestLine(JSON.stringify({ type: 'text', part: { text: 'Done.' } }));
  const streamTranscript = acc.buildTranscript();
  const streamBlocks = streamTranscript[1].content;
  assert.deepEqual(
    streamBlocks.map((b) => b.type),
    ['thinking', 'toolCall', 'thinking', 'text'],
    'Latest thinking must stay after earlier tool calls instead of being hoisted to top',
  );
  assert.equal(streamBlocks[0].thinking, 'First plan');
  assert.equal(streamBlocks[2].thinking, 'Latest thought after reading');

  // 2. ACP adapter preserves interleaved thought chunks + tool calls (with kind & locations).
  const { dir, repo } = createFixture(t, { withGit: false });
  const fakeAcp = path.join(dir, 'fake-acp-chronology.cjs');
  fs.writeFileSync(fakeAcp, `#!/usr/bin/env node
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
function send(obj) { process.stdout.write(JSON.stringify(obj) + '\\n'); }
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
  } else if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'acp-chron-1' } });
  } else if (msg.method === 'session/prompt') {
    send({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Initial thought' } } } });
    send({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'tool_call', toolCallId: 'tc-1', kind: 'read', title: 'File src/App.swift', locations: [{ path: 'src/App.swift' }], status: 'in_progress' } } });
    send({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc-1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'struct App {}' } }] } } });
    send({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Second thought at bottom' } } } });
    send({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'All checked.' } } } });
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
  }
});
`, { mode: 0o755 });
  t.after(() => shutdownAcpSessions());

  const result = await executeAcpAdapter({
    task: { id: 't-chron', workspace: repo },
    bot: {
      id: 'b-chron',
      engineId: 'custom-acp',
      enginePermissionMode: 'full_auto',
      customEngine: { binaryPath: fakeAcp, args: [] },
    },
    worktreeInfo: { cwd: repo, isolated: false },
    prompt: 'check',
  });
  const acpBlocks = result.transcript[1].content;
  assert.deepEqual(
    acpBlocks.map((b) => b.type),
    ['thinking', 'toolCall', 'thinking', 'text'],
  );
  assert.equal(acpBlocks[0].thinking, 'Initial thought');
  assert.equal(acpBlocks[1].kind, 'read');
  assert.equal(acpBlocks[1].arguments.path, 'src/App.swift');
  assert.equal(acpBlocks[2].thinking, 'Second thought at bottom');
});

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
  assert.equal(outcome.transcript.length, 2);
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

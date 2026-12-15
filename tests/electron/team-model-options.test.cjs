const test = require('node:test');
const assert = require('node:assert/strict');
const { codexModelOptions, cliModelIds, configuredModelIds, rememberModels, engineModelIds } = require('../../electron/main/domains/team/engines/model-options.cjs');

test('engine catalogues expose only model IDs, with no hidden models or diagnostic output', () => {
  const models = [{ slug: 'alpha' }, { slug: 'beta', visibility: 'hide' }, { slug: 'alpha' }];
  assert.deepEqual(cliModelIds('codex', JSON.stringify({ models })), ['alpha']);
  assert.deepEqual(cliModelIds('opencode', 'warning: offline\nfoo/bar\nfoo/bar\n/no/file\n'), ['foo/bar']);
  assert.deepEqual(cliModelIds('antigravity-cli', 'Fetching available models\nmodel-a 1\nmodel-b'), ['model-a', 'model-b']);
});

test('CLI settings only contribute model identifiers from the selected engine', () => {
  assert.deepEqual(configuredModelIds('codex', 'model = "local-fast"\n[profile]\nmodel = "other"'), ['local-fast']);
  const settings = JSON.stringify({ model: 'auto', env: { ANTHROPIC_DEFAULT_SONNET_MODEL: 'my-model', OTHER: 'private' } });
  assert.deepEqual(configuredModelIds('claude-code', settings), ['auto', 'my-model']);
  assert.deepEqual(configuredModelIds('qwen-code', '{"modelProviders":{"demo":[{"id":"small","other":"secret"}]}}'), ['small']);
  assert.deepEqual(configuredModelIds('gemini-cli', '{"model":{"name":"selected"}}'), ['selected']);
});

test('ACP model suggestions are scoped to the workspace and engine, unsupported CLIs are never executed', async () => {
  rememberModels('demo', '/work', ['one', 'two', 'line\nbreak', 'one']);
  const probe = () => { throw new Error('Unexpected probe'); };
  assert.deepEqual(await engineModelIds('demo', '/work', probe), ['one', 'two']);
  assert.deepEqual(await engineModelIds('demo', '/other', probe), []);
  assert.deepEqual(await engineModelIds('pi-cli', '/work', probe), []);
});

test('CLI model capabilities expose normalized supported levels and no private cache fields', () => {
  const catalog = { models: [
    { slug: 'visible', default_reasoning_level: 'low', supported_reasoning_levels: [
      { effort: 'xhigh', description: 'private' }, { effort: 'low' }, { effort: 'unknown' }, { effort: 'none' },
    ], private: true },
    { slug: 'hidden', visibility: 'hide', supported_reasoning_levels: ['low'] },
  ] };
  assert.deepEqual(codexModelOptions(JSON.stringify(catalog)), [
    { id: 'visible', thinkingLevels: ['low', 'xhigh'], defaultThinkingLevel: 'low' },
  ]);
});

const { cliModelOptions, discoverEngineModels, probeModels } = require('../../electron/main/domains/team/engines/model-options.cjs');
const { engineModelCatalog } = require('../../electron/main/domains/team/engines/model-catalog.cjs');
const { MODEL_SOURCES } = require('../../electron/main/domains/team/engines/model-sources.cjs');
const { listEngineSpecs } = require('../../electron/main/domains/team/engines/catalog.cjs');

function discovery(entries = []) {
  return { ids: entries.map(item => item.id), options: new Map(entries.map(item => [item.id, item])) };
}

test('every registered engine has an explicit strategy; only built-in commands are probed', async () => {
  assert.deepEqual([...MODEL_SOURCES.keys()].sort(), listEngineSpecs().map(spec => spec.id).sort());
  for (const id of ['pi-cli', 'custom-acp', 'custom-cli', 'pi-studio', 'unknown']) {
    assert.deepEqual(await probeModels(id, '/no/executable'), []);
  }
});

test('OpenCode reads actual variants per model, ignores disabled values and never returns raw headers', () => {
  const raw = [
    'opencode-go/flash',
    JSON.stringify({ name: 'Flash', headers: { key: 'private' }, limit: { context: 1000, output: 200 },
      capabilities: { reasoning: true, input: { image: true } },
      variants: { max: {}, high: {}, medium: { disabled: true }, low: {}, internal: {} } }, null, 2),
    'opencode/broken', '{invalid',
    'opencode/fixed', '{"capabilities":{"reasoning":true},"variants":{}}',
    'opencode/opt', '{"variants":{"none":{},"high":{}}}',
  ].join('\n');
  const entries = cliModelOptions('opencode', raw);
  assert.deepEqual(entries[0], { id: 'opencode-go/flash', name: 'Flash', contextWindow: 1000, maxTokens: 200,
    reasoning: true, supportsImages: true, thinkingLevels: ['low', 'high', 'max'] });
  assert.deepEqual(entries[1], { id: 'opencode/broken' });
  assert.deepEqual(entries[2].thinkingLevels, []);
  assert.deepEqual(entries[3].thinkingLevels, ['off', 'high']);
  const catalog = engineModelCatalog('opencode', discovery(entries), [], { defaultModel: 'opencode-go/flash' }, {
    metadataCatalogs: [[{ id: 'opencode', name: 'Zen', models: [
      { id: 'fixed', thinkingLevels: ['low'] }, { id: 'broken', name: 'Recovered', thinkingLevels: ['medium'] },
      { id: 'unavailable' },
    ] }]],
  });
  assert.equal(catalog.models.length, 4);
  assert.equal(catalog.models[1].name, 'Recovered');
  assert.deepEqual(catalog.models[1].thinkingLevels, ['medium']);
  assert.deepEqual(catalog.models[2].thinkingLevels, []);
  assert.equal(catalog.defaultModel, 'opencode-go/flash');
});

test('Pi references join live and bundled directories only for known providers and preserve provider scope', () => {
  const runtime = {
    officialCatalog: [
      { id: 'a', name: 'A', models: [{ id: 'flash', reasoning: true, input: ['image'] }] },
      { id: 'b', name: 'B', models: [{ id: 'flash', reasoning: false }] },
    ],
    metadataCatalogs: [[{ id: 'a', models: [{ id: 'new', thinkingLevels: ['high'] }, { id: 'img', type: 'media' }] },
      { id: 'unknown', models: [{ id: 'no' }] }]],
    getSupportedThinkingLevels: () => ['low', 'max'],
  };
  const result = engineModelCatalog('pi-cli', discovery(), ['own/custom'], {}, runtime);
  const models = Object.fromEntries(result.models.map(m => [m.id, m]));
  assert.deepEqual(Object.keys(models).sort(), ['a/flash', 'a/new', 'b/flash', 'own/custom']);
  assert.equal(models['own/custom'].origin, 'configured');
  assert.equal(models['a/new'].origin, 'reference');
  assert.deepEqual(models['a/flash'].thinkingLevels, ['low', 'max']);
  assert.equal(models['b/flash'].reasoning, false);
  assert.equal(models['b/flash'].thinkingLevels, undefined);
  assert.deepEqual(engineModelCatalog('custom-cli', discovery(), [], {}, runtime).models, []);
});

test('ACP levels follow the active model and do not bleed into another workspace', async () => {
  rememberModels('custom-acp', '/workspace', ['one', 'two'], 'one', ['high', 'none']);
  rememberModels('custom-acp', '/workspace', ['one', 'two'], 'two', ['medium']);
  const result = await discoverEngineModels('custom-acp', '/workspace');
  assert.deepEqual(result.options.get('one').thinkingLevels, ['off', 'high']);
  assert.deepEqual(result.options.get('two').thinkingLevels, ['medium']);
  assert.equal((await discoverEngineModels('custom-acp', '/other')).options.size, 0);
});

test('additional engine formats filter diagnostics, aliases, credentials and ambiguous effort variants', () => {
  const agy = cliModelOptions('antigravity-cli', 'a-low\tA (Low)\na-high\tA (High)\nb-medium\tB (Medium)');
  assert.deepEqual(agy[0].thinkingModelIds, { low: 'a-low', high: 'a-high' });
  assert.deepEqual(agy[0].thinkingLevels, ['low', 'high']);
  assert.deepEqual(cliModelIds('cursor-agent', 'Available models\nfoo-v1 - Foo\nauto - Auto'), ['foo-v1', 'auto']);
  assert.deepEqual(cliModelOptions('kiro-cli', '{"models":[{"id":"foo","efforts":["medium","low"],"token":"private"}]}'),
    [{ id: 'foo', thinkingLevels: ['low', 'medium'] }]);
  assert.deepEqual(cliModelIds('aider', 'Models which match "/":\n- vendor/model\n- alias (vendor/model)'), ['vendor/model', 'alias']);
  assert.deepEqual(configuredModelIds('kimi-cli', 'default_model = "a/f"\n[models."a/f"]\napi_key = "private"\n[models.second]'), ['a/f', 'second']);
  assert.deepEqual(configuredModelIds('factory-droid', '{"customModels":[{"id":"custom:one","apiKey":"private"}]}'), ['custom:one']);
  assert.deepEqual(configuredModelIds('codebuddy-cli', '{"availableModels":["one"],"models":[{"id":"two"}]}'), ['one']);
  assert.deepEqual(configuredModelIds('copilot-cli', '{"model":"alpha","token":"private"}'), ['alpha']);
});

test('native catalog cache follows CLI upgrades and manual refresh even before its TTL', { skip: process.platform === 'win32' }, async t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'studio-model-probe-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'cli');
  fs.writeFileSync(file, '#!/bin/sh\necho "p/$REV"\n', { mode: 0o755 });
  const read = async (version, REV, force) => (await probeModels('opencode', file, { REV }, { version, force }))[0].id;
  assert.equal(await read('1', 'old'), 'p/old');
  assert.equal(await read('1', 'ignored'), 'p/old');
  assert.equal(await read('2', 'new'), 'p/new');
  assert.equal(await read('2', 'forced', true), 'p/forced');
  fs.appendFileSync(file, '# updated executable\n');
  assert.equal(await read('2', 'changed'), 'p/changed');
});

test('only adapters that forward an effort flag offer manual levels', () => {
  const { buildStreamCliInvocation } = require('../../electron/main/domains/team/engines/adapters/stream-cli-adapter.cjs');
  const { getEngineSpec, buildInteractiveCliInvocation } = require('../../electron/main/domains/team/engines/catalog.cjs');
  const flags = { 'claude-code': '--effort', opencode: '--variant', 'pi-cli': '--thinking',
    'copilot-cli': '--effort', 'factory-droid': '--reasoning-effort', 'antigravity-cli': '--effort' };
  for (const [engine, flag] of Object.entries(flags)) {
    const directory = engineModelCatalog(engine, discovery(), []);
    assert.ok(directory.engineLevels.includes('high'));
    const { args } = buildStreamCliInvocation(getEngineSpec(engine), { bot: { engineReasoning: 'high' }, prompt: 'test' });
    assert.equal(args[args.indexOf(flag) + 1], 'high', engine);
  }
  const kiro = buildInteractiveCliInvocation('kiro-cli', { bot: { engineModel: 'foo', engineReasoning: 'high' } });
  assert.deepEqual(kiro.args.slice(0, 5), ['chat', '--model', 'foo', '--effort', 'high']);
  assert.deepEqual(engineModelCatalog('gemini-cli', discovery(), []).engineLevels, []);
  const { args } = buildStreamCliInvocation(getEngineSpec('opencode'), { bot: { engineReasoning: 'off' }, prompt: 'test' });
  assert.equal(args[args.indexOf('--variant') + 1], 'none');
});

test('a changed workspace engine cannot reuse ACP levels from its previous version', { skip: process.platform === 'win32' }, async t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'studio-model-version-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binaryPath = path.join(dir, 'cursor');
  fs.writeFileSync(binaryPath, '#!/bin/sh\necho "agent-1 - Agent"\n', { mode: 0o755 });
  const read = version => discoverEngineModels('cursor-agent', dir, async () => ({ probe: { available: true, version, binaryPath } }));
  await read('v1');
  rememberModels('cursor-agent', dir, ['agent-1'], 'agent-1', ['high']);
  assert.deepEqual((await read('v1')).options.get('agent-1').thinkingLevels, ['high']);
  assert.equal((await read('v2')).options.get('agent-1').thinkingLevels, undefined);
});

test('a configured Codex ID missing from the native list borrows only exact OpenAI metadata', () => {
  const result = engineModelCatalog('codex', discovery([{ id: 'cli-model', thinkingLevels: ['low'] }]), [], {
    defaultModel: 'new-model',
  }, { metadataCatalogs: [[{ id: 'openai', models: [
    { id: 'new-model', name: 'New', thinkingLevels: ['low', 'high', 'max'] },
    { id: 'other-model' }, { id: 'cli-model', thinkingLevels: ['high'] },
  ] }]] });
  assert.equal(result.models.length, 2);
  assert.deepEqual(result.models[0].thinkingLevels, ['low', 'high', 'max']);
  assert.equal(result.models[0].origin, 'configured');
  assert.deepEqual(result.models[1].thinkingLevels, ['low']);
});

test('API-only levels are read-only when the CLI cannot send them', () => {
  const result = engineModelCatalog('gemini-cli', discovery(), [], {}, {
    metadataCatalogs: [[{ id: 'google', models: [{ id: 'gemini-demo', reasoning: true, thinkingLevels: ['low', 'high'] }] }]],
  });
  assert.deepEqual(result.models[0].referenceLevels, ['low', 'high']);
  assert.equal(result.models[0].thinkingLevels, undefined);
  assert.deepEqual(result.engineLevels, []);
});

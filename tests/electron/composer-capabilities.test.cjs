const assert = require('node:assert/strict');
const test = require('node:test');
const { extractReferencedPluginIds, readableCapabilityReferences, resolveCapabilityReferences } = require('../../electron/main/runtime/composer-capabilities.cjs');

test('explicit resource references bind by type and ID, reload on send and expand each resource once', () => {
  const skill = { type: 'skill', id: 'duplicate#abc', name: 'echo' };
  const mcp = { type: 'mcp', id: 'duplicate#abc', name: 'echo', server: 'manuals' };
  const server = { type: 'mcp-server', id: 'duplicate#abc', name: 'manuals' };
  const plugin = { type: 'plugin', id: 'studio.excalidraw', name: 'Excalidraw' };
  const token = option => '$[' + option.type + ':' + encodeURIComponent(option.id) + '|stale]';
  const filename = '@' + JSON.stringify('draft/' + token(skill) + '.md');
  const text = [token(plugin), token(skill), token(mcp), token(server), token(skill), filename].join(' ');
  let catalogReads = 0, skillReads = 0;
  const catalog = () => {
    catalogReads++;
    const skillRow = { option: skill, context: () => { skillReads++; return 'trusted skill body'; } };
    return [skillRow, { option: mcp, context: () => 'enabled method' }, { option: server, context: () => 'available service' },
      { option: plugin, context: () => 'available plugin', related: [skillRow] }];
  };
  const resolved = resolveCapabilityReferences(text, catalog);
  assert.equal(resolved.context, 'available plugin\n\ntrusted skill body\n\nenabled method\n\navailable service');
  assert.equal(readableCapabilityReferences(resolved.display), '$Excalidraw $echo $manuals/echo $manuals $echo ' + filename);
  assert.equal(skillReads, 1);
  assert.equal(catalogReads, 1);
  assert.throws(() => resolveCapabilityReferences(token(skill), () => []), /技能当前不可用/);
  assert.throws(() => resolveCapabilityReferences(token(mcp), () => []), /MCP 方法当前不可用/);
  assert.throws(() => resolveCapabilityReferences(token(plugin), () => []), /插件当前不可用/);
  assert.throws(() => resolveCapabilityReferences('$[skill:%ZZ|bad]', catalog), /格式无效/);
  assert.deepEqual(resolveCapabilityReferences(filename + ' $PATH', () => assert.fail()), { display: filename + ' $PATH', context: '' });
  const spaced = resolveCapabilityReferences('$[plugin:studio.excalidraw|PPT 工坊] 测试', catalog);
  assert.equal(spaced.context, 'available plugin\n\ntrusted skill body');
  assert.equal(readableCapabilityReferences('$[plugin:studio.excalidraw|PPT 工坊] 测试'), '$PPT 工坊 测试');
  assert.deepEqual(
    extractReferencedPluginIds('$[plugin:studio.ppt-studio|PPT 工坊] 和 $[plugin:studio.ppt-studio|重复] 以及 $[skill:foo|foo]'),
    ['studio.ppt-studio'],
  );
});

test('temporary capability catalog exposes only open plugins, MCP servers, and non-project skills', () => {
  const Module = require('node:module');
  const originalLoad = Module._load;
  const mockPlugins = [
    {
      id: 'studio.notes',
      name: '知识库',
      description: '本地笔记',
      publisher: 'Pi Studio',
      enabled: true,
      installPath: '/tmp/notes',
      provides: { extension: { path: 'ext', tools: ['notes_search'] }, skills: [{ name: 'notes-guide' }], mcp: [], cli: [] },
    },
    {
      id: 'studio.closed-plugin',
      name: '未开放插件',
      description: '仅项目线程可用',
      publisher: 'Pi Studio',
      enabled: true,
      installPath: '/tmp/closed',
      provides: { extension: { path: 'ext', tools: ['closed_run'] }, skills: [{ name: 'closed-guide' }], mcp: [], cli: [] },
    },
    {
      id: 'studio.pure-skill',
      name: '写作助手',
      description: '纯技能插件',
      publisher: 'Pi Studio',
      enabled: true,
      installPath: '/tmp/writing',
      provides: { extension: null, skills: [{ name: 'writing-style' }], mcp: [], cli: [] },
    },
    {
      id: 'studio.disabled',
      name: '已停用插件',
      description: '已停用',
      publisher: 'Pi Studio',
      enabled: false,
      installPath: '/tmp/disabled',
      provides: { extension: null, skills: [{ name: 'disabled-skill' }], mcp: [], cli: [] },
    },
  ];
  const mockExtensions = [
    { id: 'ext-notes', ownerPluginId: 'studio.notes' },
    { id: 'ext-closed', ownerPluginId: 'studio.closed-plugin' },
  ];
  const mockMcp = {
    servers: [
      { name: 'open-mcp', connected: true, description: '开放的 MCP' },
      { name: 'closed-mcp', connected: true, description: '未开放的 MCP' },
    ],
    tools: [
      { name: 'mcp__open-mcp__query', originalName: 'query', server: 'open-mcp', description: '查询', exposure: 'direct' },
      { name: 'mcp__closed-mcp__secret', originalName: 'secret', server: 'closed-mcp', description: '私密', exposure: 'direct' },
    ],
  };
  const mockSkills = [
    { name: 'personal-skill', description: '个人技能', scope: 'user', available: true, path: '/tmp/personal/SKILL.md' },
    { name: 'project-skill', description: '项目技能', scope: 'project', available: true, path: '/tmp/project/SKILL.md' },
    { name: 'notes-guide', description: '知识库用法', scope: 'user', available: true, ownerPluginId: 'studio.notes', path: '/tmp/notes/SKILL.md' },
    { name: 'closed-guide', description: '未开放用法', scope: 'user', available: true, ownerPluginId: 'studio.closed-plugin', path: '/tmp/closed/SKILL.md' },
    { name: 'writing-style', description: '写作风格', scope: 'user', available: true, ownerPluginId: 'studio.pure-skill', path: '/tmp/writing/SKILL.md' },
    { name: 'disabled-skill', description: '停用技能', scope: 'user', available: true, ownerPluginId: 'studio.disabled', path: '/tmp/disabled/SKILL.md' },
  ];
  const targetPath = require.resolve('../../electron/main/runtime/composer-capabilities.cjs');
  const cached = require.cache[targetPath];
  delete require.cache[targetPath];
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === '../core/studio-db.cjs') {
      return {
        getStudioDatabase: () => ({
          listPlugins: () => mockPlugins,
          listExtensions: () => mockExtensions,
        }),
      };
    }
    if (request === '../domains/mcp/index.cjs') {
      return { mcpSnapshot: () => mockMcp };
    }
    if (request === '../domains/plugins/index.cjs') {
      return { readPluginIcon: () => '' };
    }
    if (request === '../domains/extensions/index.cjs') {
      return { runtimeExtensionName: id => `ext:${id}` };
    }
    if (request === '../domains/skills/index.cjs') {
      return {
        discoverSkills: () => ({ skills: mockSkills }),
        readSkillBlock: skill => `<skill name="${skill.name}">body</skill>`,
        skillReferenceId: skill => `${skill.name}#id`,
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    const { composerCapabilityCatalog } = require(targetPath);
    const selection = {
      tools: [
        { name: 'notes_search' },
        { name: 'mcp__open-mcp__query' },
      ],
      toolEntries: [
        { extension: { name: 'ext:ext-notes' }, tool: { name: 'notes_search' } },
        { extension: { name: 'studio-mcp:open-mcp' }, tool: { name: 'mcp__open-mcp__query' } },
      ],
    };
    const options = composerCapabilityCatalog('', selection, { temporary: true }).map(row => `${row.option.type}:${row.option.name}`);
    assert.deepEqual(options.sort(), [
      'mcp-server:open-mcp',
      'mcp:query',
      'plugin:写作助手',
      'plugin:知识库',
      'skill:notes-guide',
      'skill:personal-skill',
      'skill:writing-style',
    ]);
    const withMountable = composerCapabilityCatalog('', selection, { temporary: true, includeMountablePlugins: true })
      .map(row => `${row.option.type}:${row.option.name}`);
    assert.ok(withMountable.includes('plugin:未开放插件'));
    assert.ok(!withMountable.includes('plugin:已停用插件'));
  } finally {
    Module._load = originalLoad;
    if (cached) require.cache[targetPath] = cached;
    else delete require.cache[targetPath];
  }
});

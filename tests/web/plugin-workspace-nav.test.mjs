import { studioIcons } from '../../web/src/shared/ui/studio-icons.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const sourcePath = new URL('../../web/src/shell/layout/app-shell-config.tsx', import.meta.url);

function loadConfig() {
  const source = fs.readFileSync(sourcePath, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  const context = {
    exports: {},
    module: { exports: {} },
    require(id) {
      if (id.endsWith('.png') || id.endsWith('.css')) return 'data:image/png;base64,';
      if (id === 'react/jsx-runtime' || id === 'react/jsx-dev-runtime') return require(id);
      if (id === 'react') return require('react');
      if (id === '../../shared/ui/studio-icons') return { studioIcons };
      return require(id);
    },
  };
  context.module.exports = context.exports;
  vm.runInNewContext(compiled, context);
  return context.module.exports;
}

const mod = loadConfig();

test('settings and capability links share their icons with page headers and empty states', () => {
  for (const { id, icon } of [...mod.settingsPages, ...mod.pluginMenu, ...mod.mobileMenu]) {
    assert.ok(icon, id);
    assert.equal(icon, studioIcons[id], id);
  }
});

test('settingsPages organize capabilities cleanly and move plugins ecosystem to permanent sidebar hub', () => {
  const ids = mod.settingsPages.map((page) => page.id);
  // Plugins ecosystem is hosted in the permanent sidebar hub, not duplicated in settings.
  assert.equal(ids.includes('plugins'), false);
  assert.equal(ids.includes('extensions'), false);
  assert.equal(ids.includes('mcp'), false);
  assert.equal(ids.includes('skills'), false);
  assert.deepEqual(Array.from(mod.pluginMenu, (item) => item.id), ['plugins', 'mcp', 'skills', 'extensions']);

  // Appearance & interaction settings split general behavior from visual appearance cleanly.
  assert.equal(mod.settingsPages.find((page) => page.id === 'general')?.group, '外观与交互');
  assert.equal(mod.settingsPages.find((page) => page.id === 'appearance')?.group, '外观与交互');
  assert.equal(mod.settingsPages.find((page) => page.id === 'shortcuts')?.group, '外观与交互');

  // Workbench capabilities are grouped together.
  assert.equal(mod.settingsPages.find((page) => page.id === 'terminal')?.group, '工作台能力');
  assert.equal(mod.settingsPages.find((page) => page.id === 'browser')?.group, '工作台能力');
  assert.equal(mod.settingsPages.find((page) => page.id === 'desktop-control')?.group, '工作台能力');
  assert.equal(mod.settingsPages.find((page) => page.id === 'git')?.group, '工作台能力');

  // Agent & security settings consolidate into 3 self-contained agent pages + secrets.
  assert.equal(mod.settingsPages.find((page) => page.id === 'agents')?.group, '智能体与安全');
  assert.equal(mod.settingsPages.find((page) => page.id === 'agent-profiles')?.group, '智能体与安全');
  assert.equal(mod.settingsPages.find((page) => page.id === 'agent-roles')?.group, '智能体与安全');
  assert.equal(mod.settingsPages.find((page) => page.id === 'secrets')?.group, '智能体与安全');
  assert.equal(ids.includes('team-engines'), false);
  assert.equal(ids.includes('subagents'), false);
  assert.equal(ids.includes('team-orchestration'), false);
  assert.equal(ids.includes('tools'), false);
  assert.equal(ids.includes('permissions'), false);
  assert.equal(ids.includes('harness'), false);
});

test('resolveSettingsDestination maps plugin ecosystem deep links and consolidated agent tabs', () => {
  const mcp = mod.resolveSettingsDestination('mcp');
  assert.equal(mcp.tab, 'plugins');
  assert.equal(mcp.pluginSection, 'mcp');
  const skills = mod.resolveSettingsDestination('skills');
  assert.equal(skills.tab, 'plugins');
  assert.equal(skills.pluginSection, 'skills');
  const extensions = mod.resolveSettingsDestination('extensions');
  assert.equal(extensions.tab, 'plugins');
  assert.equal(extensions.pluginSection, 'extensions');
  const plugins = mod.resolveSettingsDestination('plugins');
  assert.equal(plugins.tab, 'plugins');
  assert.equal(plugins.pluginSection, 'plugins');

  const engines = mod.resolveSettingsDestination('team-engines');
  assert.equal(engines.tab, 'agents');
  assert.equal(engines.agentSection, 'engines');
  const subagents = mod.resolveSettingsDestination('subagents');
  assert.equal(subagents.tab, 'agents');
  assert.equal(subagents.agentSection, 'orchestration');
  const worktrees = mod.resolveSettingsDestination('subagent-worktrees');
  assert.equal(worktrees.tab, 'agents');
  assert.equal(worktrees.agentSection, 'orchestration');
  assert.equal(worktrees.anchor, 'subagent-worktrees');
  const orch = mod.resolveSettingsDestination('team-orchestration');
  assert.equal(orch.tab, 'agents');
  assert.equal(orch.agentSection, 'orchestration');

  const roles = mod.resolveSettingsDestination('agent-roles');
  assert.equal(roles.tab, 'agent-roles');
  assert.equal(roles.rolesSection, 'bots');
  const templates = mod.resolveSettingsDestination('agent-templates');
  assert.equal(templates.tab, 'agent-roles');
  assert.equal(templates.rolesSection, 'templates');

  const tools = mod.resolveSettingsDestination('tools');
  assert.equal(tools.tab, 'agent-profiles');
  assert.equal(tools.profileSection, 'tools');
  const mainAgent = mod.resolveSettingsDestination('main-agent');
  assert.equal(mainAgent.tab, 'agent-profiles');
  assert.equal(mainAgent.profileSection, 'tools');
  const tempChat = mod.resolveSettingsDestination('temporary-chat');
  assert.equal(tempChat.tab, 'agent-profiles');
  assert.equal(tempChat.profileSection, 'tools');
  const permissions = mod.resolveSettingsDestination('permissions');
  assert.equal(permissions.tab, 'agent-profiles');
  assert.equal(permissions.profileSection, 'permissions');
  const harness = mod.resolveSettingsDestination('harness');
  assert.equal(harness.tab, 'agent-profiles');
  assert.equal(harness.profileSection, 'harness');

  const general = mod.resolveSettingsDestination('general');
  assert.equal(general.tab, 'general');
  assert.equal(general.pluginSection, undefined);

  const appearance = mod.resolveSettingsDestination('appearance');
  assert.equal(appearance.tab, 'appearance');
  assert.equal(appearance.pluginSection, undefined);
});

test('isPluginWorkspaceTab covers hub destinations', () => {
  assert.equal(mod.isPluginWorkspaceTab('plugins'), true);
  assert.equal(mod.isPluginWorkspaceTab('mcp'), true);
  assert.equal(mod.isPluginWorkspaceTab('skills'), true);
  assert.equal(mod.isPluginWorkspaceTab('extensions'), true);
  assert.equal(mod.isPluginWorkspaceTab('models'), false);
});

test('plugin deep links route to sidebar hub while settings close resets transient views', async () => {
  const settingsSource = fs.readFileSync(new URL('../../web/src/shell/hooks/useAppSettings.ts', import.meta.url), 'utf8');
  const tree = ts.createSourceFile('useAppSettings.ts', settingsSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const names = new Set([
    'resetTransientSettingsUi',
    'applySettingsDestination',
    'refreshSettingsSnapshot',
    'selectSettingsTab',
    'selectPluginSection',
    'selectAgentSection',
    'closeSettings',
    'openSettings',
  ]);
  const functions = [];
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && names.has(node.name?.text)) functions.push(node.getText(tree));
    else ts.forEachChild(node, visit);
  }
  visit(tree);
  assert.equal(functions.length, names.size);
  const code = ts.transpileModule(
    `${functions.join('\n')}\nObject.assign(globalThis, {${[...names].join(',')}});`,
    { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
  ).outputText;

  let skillClosed = 0;
  let mcpClosed = 0;
  const hubOpens = [];
  const h = {
    changeStudioPage: (_region, commit) => commit(),
    isPluginWorkspaceTab: mod.isPluginWorkspaceTab,
    resolveSettingsDestination: mod.resolveSettingsDestination,
    settingsOpen: false,
    settingsTab: 'general',
    settingsFocus: null,
    settingsFocusSeqRef: { current: 0 },
    pluginSection: 'plugins',
    agentSection: 'engines',
    agentRolesSection: 'bots',
    agentProfileSection: 'tools',
    modelView: 'all',
    modelQuery: '',
    expandedProvider: null,
    providerDiscovery: {},
    extensionDetail: null,
    extensionInstallerOpen: false,
    extensionInstallPreview: null,
    settingsReturnFocusRef: { current: null },
    settingsRequestRef: { current: 0 },
    providerDiscoveryRequestsRef: { current: new Map([['openai', 1]]) },
    modelRevisionRef: { current: new Map() },
    modelWritesRef: { current: new Set() },
    sessionLoadRef: { current: 0 },
    sessionRef: { current: null },
    defaultModelWorkspaceRef: { current: '/A' },
    workspace: '/A',
    workspaceRef: { current: '/A' },
    document: { activeElement: null },
    canLeaveSettings: async () => true,
    onOpenPluginHub: (section) => { hubOpens.push(section); },
    closeSkillDetail: () => { skillClosed += 1; },
    closeMcpDetail: () => { mcpClosed += 1; },
    errorText: (error) => String(error),
    window: {
      piApi: {
        settings: async () => ({ providers: [], mcp: [], skills: [], extensions: [] }),
        models: async () => ({ models: [], enabled: [], selection: { modelRef: '' }, defaultSelection: { modelRef: '' } }),
      },
    },
  };
  for (const field of [
    'SettingsOpen', 'SettingsTab', 'SettingsFocus', 'PluginSection', 'AgentSection',
    'AgentRolesSection', 'AgentProfileSection',
    'ModelView', 'ModelQuery', 'ExpandedProvider', 'ProviderDiscovery',
    'ExtensionDetail', 'ExtensionInstallerOpen', 'ExtensionInstallPreview',
    'SettingsError', 'SettingsData', 'Models', 'EnabledModels',
    'DefaultModelSelection', 'ModelSelection',
  ]) {
    const key = field[0].toLowerCase() + field.slice(1);
    h[`set${field}`] = (value) => {
      h[key] = typeof value === 'function' ? value(h[key]) : value;
    };
  }
  vm.runInNewContext(code, h);

  // Opening settings normally lands on general.
  await h.openSettings();
  assert.equal(h.settingsOpen, true);
  assert.equal(h.settingsTab, 'general');

  // Deep link to MCP closes settings and routes directly to sidebar plugin hub on mcp tab.
  await h.openSettings('mcp');
  assert.equal(h.settingsOpen, false);
  assert.equal(h.pluginSection, 'mcp');
  assert.deepEqual(hubOpens, ['mcp']);

  // Deep link to extensions routes to plugin hub extensions section.
  await h.openSettings('extensions');
  assert.equal(h.settingsOpen, false);
  assert.equal(h.pluginSection, 'extensions');
  assert.deepEqual(hubOpens, ['mcp', 'extensions']);

  // Subagents deep link lands on consolidated agents → orchestration tab.
  await h.openSettings('subagents');
  assert.equal(h.settingsOpen, true);
  assert.equal(h.settingsTab, 'agents');
  assert.equal(h.agentSection, 'orchestration');

  // Tools / Permissions / Harness / Temporary chat deep links land on agent-profiles sub-tabs.
  await h.selectSettingsTab('harness');
  assert.equal(h.settingsTab, 'agent-profiles');
  assert.equal(h.agentProfileSection, 'harness');

  await h.selectSettingsTab('temporary-chat');
  assert.equal(h.settingsTab, 'agent-profiles');
  assert.equal(h.agentProfileSection, 'tools');

  // Role templates deep link lands on agent-roles → templates tab.
  await h.selectSettingsTab('agent-templates');
  assert.equal(h.settingsTab, 'agent-roles');
  assert.equal(h.agentRolesSection, 'templates');

  // Closing settings resets all section states cleanly.
  h.extensionDetail = { id: 'demo' };
  await h.closeSettings();
  assert.equal(h.settingsOpen, false);
  assert.equal(h.settingsTab, 'general');
  assert.equal(h.agentSection, 'engines');
  assert.equal(h.agentRolesSection, 'bots');
  assert.equal(h.agentProfileSection, 'tools');
  assert.equal(h.extensionDetail, null);
  assert.equal(skillClosed, 1);
  assert.equal(mcpClosed, 1);

  // Model page transient view/filter/expansion resets when leaving page or closing settings.
  await h.openSettings('models');
  h.modelView = 'provider';
  h.modelQuery = 'gpt';
  h.expandedProvider = 'openai';
  h.providerDiscovery = { openai: { loading: false, models: [] } };
  const beforeClose = h.providerDiscoveryRequestsRef.current.get('openai');
  await h.closeSettings();
  assert.equal(h.modelView, 'all');
  assert.equal(h.modelQuery, '');
  assert.equal(h.expandedProvider, null);
  assert.equal(Object.keys(h.providerDiscovery).length, 0);
  assert.equal(h.providerDiscoveryRequestsRef.current.get('openai'), beforeClose + 1);
});

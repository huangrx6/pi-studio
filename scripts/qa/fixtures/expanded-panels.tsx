/** Real drawer components with inert, local desktop data. */
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import '../../../web/src/styles/tokens.css';
import '../../../web/src/styles/palette.css';
import '../../../web/src/styles/app.css';
import '../../../web/src/shell/styles/spatial.css';
import '../../../web/src/features/team/styles/team-threads.css';
import '../../../web/src/features/team/styles/board.css';
import '../../../web/src/features/usage/styles/request-events.css';
import '../../../web/src/features/plans/styles/plans-home.css';
import '../../../web/src/features/plans/styles/runs.css';
import '../../../web/src/features/remote-hosts/styles/remote-hosts.css';
import '../../../web/src/features/plugins/styles/plugin-settings.css';
import '../../../web/src/features/browser/styles/browser-settings.css';
import '../../../web/src/features/skills/styles/installed-skills.css';
import '../../../web/src/features/extensions/styles/extension-lists.css';
import '../../../web/src/features/plugins/styles/plugin-workspace.css';
import '../../../web/src/features/tools/styles/agent-tools-settings.css';
import { AppDialogs } from '../../../web/src/shell/layout/AppDialogs';
import { PublisherTrustSettings } from '../../../web/src/features/extensions/PublisherTrustSettings';
import { RemoteWorkspaceBrowserDrawer } from '../../../web/src/features/remote-hosts/RemoteWorkspaceBrowserDrawer';
import { ToolProfileEditor } from '../../../web/src/features/tools/ToolProfileEditor';
import { InstalledSkills } from '../../../web/src/features/skills/InstalledSkills';
import { SkillHub } from '../../../web/src/features/skills/SkillHub';
import WorktreesDialog from '../../../web/src/features/git/WorktreesDialog';
import { PanelProvider, PanelOutlet } from '../../../web/src/shared/ui/PanelDock';
import { ToastProvider } from '../../../web/src/shared/ui/Toast';
import GitCommitDiffDialog from '../../../web/src/features/git/GitCommitDiffDialog';
import '../../../web/src/features/git/styles/statusbar-git-chip.css';
import { SideDrawer } from '../../../web/src/shared/ui/SideDrawer';
import { TeamThreadDiffView } from '../../../web/src/features/team/TeamThreadDiffView';
import { TeamThreadInspector } from '../../../web/src/features/team/TeamThreadInspector';
import { TeamBotDetailDrawer, TeamTemplateDetailDrawer } from '../../../web/src/features/team/TeamPresetDrawer';
import { TeamTurnRequestsDrawer } from '../../../web/src/features/team/TeamTurnRequestsDialog';
import { NeedsYouModal } from '../../../web/src/features/team/NeedsYouModal';
import { BoardContextPicker } from '../../../web/src/features/team/BoardContextPicker';
import { WebSources } from '../../../web/src/features/conversation/transcript/WebSources';
import { RemoteHostDrawer } from '../../../web/src/features/remote-hosts/RemoteHostDrawer';
import { PlanDetailDrawer } from '../../../web/src/features/plans/PlanDetailDrawer';
import '../../../web/src/features/plans/styles/plans.css';
import { PlanEditor } from '../../../web/src/features/plans/PlanEditor';
import { PlanRuns } from '../../../web/src/features/plans/PlanRuns';
import { ThreadRequestEventsDrawer } from '../../../web/src/features/usage/ThreadRequestEventsDrawer';
import { RequestEventDetailDrawer } from '../../../web/src/features/usage/RequestEventDetailDrawer';
import { PluginDetail } from '../../../web/src/features/plugins/PluginDetails';
import { PluginSources } from '../../../web/src/features/plugins/PluginSources';
import { BrowserLibraryDialog } from '../../../web/src/features/browser/BrowserLibraryDialog';
import { UpdateDialog } from '../../../web/src/features/update/UpdateDialog';
import { SkillDetailDialog } from '../../../web/src/features/skills/SkillDetailDialog';
import { ExtensionDetailDialog } from '../../../web/src/features/extensions/ExtensionDetailDialog';
import { McpDetailDialog } from '../../../web/src/features/mcp/McpDetailDialog';
import { ProviderQuotaDialog } from '../../../web/src/features/models/ProviderQuotaView';

const noop = () => {};
const now = Date.now();
const workspace = '/demo/weave-studio';
const longPath = '/demo/workspace/projects/long-directory-name/team-platform/packages/shared-tools/knowledge-base/团队文档/skills';
const title = '统一任务分页参数与校验提示';
const thread = { id: 'demo', title, seqNo: 28, workspace, displayState: 'ready', isolation: 'worktree',
  branchName: 'pi-team/feature/long-branch-name-for-pagination-and-validation', baseBranch: 'main', inputKeys: ['analyze-pagination'] };
const results = [
  ['weave-integration', '已合并分页默认值和错误提示的修改。查询未指定每页任务数时，默认返回 32 条，保留两组单元测试。'],
  ['thread_4', '已完成实现并运行测试，8 项全部通过。当前工作树内的改动尚未提交。\n\n验证范围包括未设置分页参数、无效输入，以及到达上限时的返回值。'],
  ['impl-default-limit-32', '默认每页任务数已从 48 调整为 32。保留原有的上限校验和偏移量逻辑。'],
  ['analyze-pagination', '两处修改都涉及同一个分页入口，合并后需要同时检查默认值和错误提示。'],
];
const blackboard = results.map(([key, summary], i) => ({ key, summary, data: { limit: 32, offset: 0, tests: i + 2 },
  updatedAt: now - (i + 1) * 60000, codeRef: i === 1 ? { branch: thread.branchName } : undefined }));
const files = ['store.mjs', 'test/query-invalid-limit-message.test.mjs'].map((path, i) =>
  ({ path, status: i ? 'added' : 'modified', added: i ? 31 : 1, removed: i ? 0 : 1 }));
const manyFiles = Array.from({ length: 242 }, (_, i) => {
  const paths = ['electron/main/core/db/migrations.cjs', 'electron/main/core/db/models-repo.cjs',
    'electron/main/domains/browser/service/downloads.cjs', 'electron/main/domains/coding/filesystem/extension.cjs',
    'electron/main/domains/team/engines/adapters/acp-adapter.cjs', 'web/src/features/team/TeamThreadInspector.tsx',
    'web/src/features/team/styles/team-threads.css', 'tests/web/team-thread.test.mjs',
    'web/src/features/usage/styles/request-events.css', 'scripts/qa/qa-expanded-panels.mjs',
    'electron/main/domains/team/team-thread-orchestrator.cjs', 'package.json',
    'web/src/features/' + '路径/'.repeat(18) + '长文件名'.repeat(12) + '.tsx'];
  const path = paths[i] ?? `web/src/features/module-${i}/components/Section-${i}.tsx`;
  const status = i % 9 === 5 ? 'added' : i % 7 === 2 ? 'deleted' : 'modified';
  return { path, status, added: status === 'deleted' ? 0 : i % 13, removed: status === 'added' ? 0 : 1 + i % 7 };
});
const fileDiff = (files: typeof manyFiles) => ({
  files,
  changedFiles: files.length,
  totalAdded: files.reduce((sum, file) => sum + file.added, 0),
  totalRemoved: files.reduce((sum, file) => sum + file.removed, 0),
});
const rounds = blackboard.map(item => ({ id: item.key, prompt: item.key, source: item.summary }));
const event = { requestId: 'req_qa', displayName: 'Studio Mini', providerName: 'Studio', modelId: 'mini', providerId: 'studio',
  finishedAt: now, startedAt: now - 4800, durationMs: 4800, ttftMs: 620, tps: 88, cacheHitRatio: .75, costUsd: .024, inputTokens: 800,
  outputTokens: 320, cacheReadTokens: 2400, cacheWriteTokens: 0, outcome: 'done', status: 'done', costCurrency: 'USD',
  pricingStatus: 'catalog_exact', sourceKind: 'conversation', conversationTitle: title, workspace };
const run = { id: 'run', name: '每日工作区摘要', status: 'succeeded', trigger: 'scheduled', startedAt: now - 96000,
  finishedAt: now, queuedAt: now - 97000, dueAt: now - 98000, prompt: '汇总最近一天的变更。', workspace, workdir: longPath, outputDir: longPath + '/output',
  detail: '## 完成分页调整\n\n' + results.map(r => r[1]).join('\n\n'), artifacts: [{ name: 'summary.md', path: 'summary.md', size: 640 }] };
const host = { id: 'dev', name: '开发服务器', host: 'dev.example.org', port: 22, username: 'studio', lastStatus: 'reachable',
  lastLatencyMs: 28, riskTier: 'development', defaultWorkdir: longPath, authMethod: 'agent' };
const plugin = { id: 'notes', name: '工作笔记', description: '整理项目的笔记和任务。', version: '1.2.0', enabled: true,
  publisher: 'Studio', provides: { skills: [], mcp: [], cli: [], extension: true } };
const bot = { id: 'review', name: '代码审阅', description: '在合并前核对关键改动。', instructions: run.prompt, roleKind: 'reviewer' };
const tools = ['read', 'search', 'list', 'write'].map(name => ({ name, originalName: name, description: '工作区文件操作', enabled: true }));
const providers = ['Studio', 'Local', 'Custom'].map(name => ({ id: name, name }));
const sources = ['react.dev', 'developer.mozilla.org', 'nodejs.org', 'github.com'].map(host => ({ host, href: 'https://' + host + '/docs' }));
const paths = { userStudio: longPath + '/studio-tools', userAgents: longPath + '/shared/agents',
  projectStudio: workspace + '/skills', projectAgents: workspace + '/shared' };
const profile = { id: 'main', name: '开发', description: '', enabled: ['read'], sources: {}, mcpServers: [], extensionMode: 'all', mcpMode: 'all' };
const worktrees = ['main', 'feature', 'fix'].map(branch => ({ branch, path: longPath + '/' + branch }));
const fixture = window as any;
fixture.piApi = {
  extensionPublisherTrust: async () => ({ publishers: providers.map(p => ({ publisher: p.name, keys: [{keyId: 'sample-' + p.id, status: 'trusted'}] })) }),
  remoteWorkspaceListDir: async () => ({ ok: true, path: '', entries: [] }),
  gitWorkspaceStatus: async () => ({ available: true, worktrees, worktree: worktrees[0] }),
  skillHub: async () => ({ catalogs: [], sources: await fixture.piApi.pluginSources() }),
  planPreview: async () => now + 3600000,
  planHistory: async () => ({ items: [96, 52, 66, 117, 130, 36, 68, 70, 58, 96, 73, 49].map((seconds, index) => ({
    ...run, id: 'run-' + index, startedAt: now - index * 86400000 - seconds * 1000,
    finishedAt: now - index * 86400000, queuedAt: now - index * 86400000 - seconds * 1000 - 1000,
    status: index === 3 ? 'failed' : 'succeeded',
  })), cursor: null }),
  onRequestEventRecorded: () => noop,
  usageRequestEvents: async () => ({
    displayCurrency: 'USD', usdToCnyRate: 7.2, totalCount: 2,
    items: [event, { ...event, requestId: 'retry', sourceKind: 'subagent', attempt: 2, outcome: 'failed' }],
  }),
  usageTurnRequests: async () => ({ items: rounds.map(r => ({ ...event, requestId: r.id })) }),
  pluginSources: async () => providers.map(p => ({ ...p, location: longPath + '/' + p.id, type: 'directory', itemCount: 3, enabled: true })),
  browserDownloads: async () => ({ downloads: files.map(f => ({ id: f.path, filename: f.path, state: 'completed', url: 'https://example.org/' + f.path })) }),
  teamAttention: async () => ({
    readyForReview: [{ ...thread, threadId: thread.id, changedFiles: 2, addedLines: 32, removedLines: 1 }],
    needsYou: blackboard.map(entry => ({ id: entry.key, threadTitle: title, threadSeqNo: 28, workspace, kind: 'failed', content: entry.summary, payload: {} })),
  }),
  reviewListAnnotations: async () => [{ id: 'sample', filePath: manyFiles[1].path, status: 'draft' }],
  files: async () => ({ path: '', entries: ['references', 'guides'].map(name => ({ name, type: 'directory', path: name })) }),
  providerQuota: async () => ({ status: 'ready', updatedAt: now, metrics: [{ label: '剩余', value: '80%' }] }),
  onProviderQuotaInvalidated: () => noop,
};
const common: any = { onClose: noop, onRefresh: noop, workspaceName: () => 'weave-studio', onOpen: noop };
const cases = {
  editor: <PlanEditor {...common} initial={{name: run.name, prompt: run.prompt}} quick workspaces={[]} currentWorkspace={workspace} />,
  shortcuts: <AppDialogs {...common} confirmation={{}} extensions={{}} updates={{}} mcp={{}} skills={{}} shortcuts={{open: true, close: noop}} />,
  publishers: <PublisherTrustSettings />,
  commit: <GitCommitDiffDialog {...common} cwd={workspace} commit={{hash: 'abc1234def', message: '整理记录视图', author: 'Studio', date: new Date(now).toISOString(), files: files.map(file => ({code:'M', path: file.path}))}} />,
  worktrees: <WorktreesDialog {...common} cwd={workspace} activeCwd={worktrees[0].path} title="管理工作树" />,
  remotes: <RemoteWorkspaceBrowserDrawer {...common} workspace={{name: '项目文件', hostName: host.name, remotePath: workspace, id: 'test'}} />,
  directories: <InstalledSkills {...common} skills={[]} paths={paths} errors={[]} />,
  skills: <SkillHub {...common} workspace={workspace} onNotify={noop} />,
  tool: <ToolProfileEditor {...common} source={profile} snapshot={{ profiles: [profile], mainProfileId: 'main' }} cwd={workspace} mcpServers={[]}
    catalog={{ tools: tools.map(t => ({ ...t, source: { scope: 'global', kind: 'builtin', key: 'builtin', label: '内置工具', path: longPath + '/read.js', source: 'studio' } })), commands: [] }} />,
  diff: <TeamThreadDiffView {...common} thread={thread} diff={{ ...fileDiff(manyFiles), patch: '' }} />,
  inspector: <TeamThreadInspector {...common} thread={thread} children={[]} blackboard={blackboard} diff={fileDiff(files)} />,
  changes: <TeamThreadInspector {...common} thread={{...thread, title: '审查当前项目中未使用的文件和代码'}} children={[]} blackboard={[]} diff={fileDiff(manyFiles)} onJumpToFile={path => fixture.selectedPath = path} />,
  mixed: <TeamThreadInspector {...common} thread={thread} children={[]} blackboard={blackboard} diff={fileDiff(manyFiles)} />,
  requests: <TeamTurnRequestsDrawer {...common} target={{ eventId: 'e', conversationId: 'c' }} />,
  threadCalls: <ThreadRequestEventsDrawer {...common} threadId="demo" threadTitle="演示线程" />,
  request: <RequestEventDetailDrawer {...common} event={event} displayCurrency="USD" usdToCnyRate={7.2} />,
  decisions: <NeedsYouModal {...common} />,
  preset: <TeamBotDetailDrawer {...common} bot={bot} />,
  template: <TeamTemplateDetailDrawer {...common} template={bot} />,
  context: <BoardContextPicker {...common} rounds={rounds} completedRounds={rounds} pathRoundIds={[rounds[0].id]} />,
  sources: <WebSources sources={sources} />,
  host: <RemoteHostDrawer {...common} host={host} hosts={[host]} />,
  plan: <PlanDetailDrawer {...common} plan={{ ...run, readRoots: [longPath], retentionCount: 20, retentionDays: 30, retentionMaxMb: 512, schedule: { kind: 'interval', minutes: 60 }, nextAt: now + 3600000, status: 'active' }} index={0} total={2} />,
  report: <PlanRuns {...common} filter="" revision={1} />,
  plugin: <SideDrawer label="插件" title={plugin.name} layout="list" className="plugin-detail-drawer" onClose={noop}><PluginDetail {...common} item={plugin} installed={plugin} /></SideDrawer>,
  registry: <PluginSources {...common} />,
  downloads: <BrowserLibraryDialog {...common} view="downloads" />,
  history: <BrowserLibraryDialog {...common} view="history" />,
  update: <UpdateDialog {...common} snapshot={{ state: 'available', currentVersion: '1.0', latestVersion: '1.1', releaseNotes: run.detail }} />,
  skill: <SkillDetailDialog {...common} skill={{ name: 'project-review', description: run.prompt, path: longPath + '/project-review/SKILL.md', available: true }} />,
  extension: <ExtensionDetailDialog {...common} item={{ ...plugin, manifest: { description: plugin.description, contributes: { tools } } }} />,
  mcp: <McpDetailDialog {...common} server={{ name: 'Workspace', transport: 'stdio', target: longPath + '/server.mjs', cwd: longPath, connected: true, tools }} />,
  quota: <ProviderQuotaDialog {...common} id="Studio" name="Studio" providers={providers} />,
};
const root = createRoot(document.getElementById('root')!);
fixture.examples = Object.keys(cases);
// Commit before the runner measures the drawer, even when both cases have identical controls.
fixture.showPanel = (name: keyof typeof cases) => flushSync(() => root.render(
  <ToastProvider><PanelProvider key={name}><div className="app"><div className="spatial-shell">
    <div className="spatial-stage">
      <header className="spatial-header" />
      <div className="spatial-workspace">{cases[name]}</div>
      <PanelOutlet />
    </div>
  </div></div></PanelProvider></ToastProvider>,
));

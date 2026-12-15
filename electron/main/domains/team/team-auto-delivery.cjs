'use strict';

const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { getTeamBot, listTeamBots, getTeamSettings } = require('./team-store.cjs');
const { getThread, listThreadEvents, appendThreadEvent, updateThread, updateThreadEvent } = require('./team-thread-store.cjs');
const {
  readWorktreeSetupStatus, runThreadVerification, discardThreadWorktree, deliverThreadWorktree,
  inspectThreadDiff,
} = require('./team-worktree.cjs');
const { git, commitWorktreeChanges } = require('./team-git.cjs');

function eligible(bot) {
  return bot && bot.engineId === 'pi-studio' && bot.enginePermissionMode === 'full_auto'
    && (!bot.executionHostId || bot.executionHostId === 'local') && bot.autoAcceptTasks !== false;
}

async function target(workspace) {
  const branch = (await git(workspace, ['symbolic-ref', '--quiet', '--short', 'HEAD'])).trim();
  const head = (await git(workspace, ['rev-parse', 'HEAD'])).trim();
  if (!branch || (await git(workspace, ['status', '--porcelain'])).length) throw new Error('自动交付需要干净的本地分支，请先处理工作区改动');
  return { branch, head };
}

async function startAutomation(workspace, input) {
  const leader = getTeamBot(input.botPresetId);
  if (!eligible(leader) || leader.roleKind !== 'lead' || (input.permissionMode && input.permissionMode !== 'full_auto')
    || (input.engineId && input.engineId !== leader.engineId) || (input.executionHostId && input.executionHostId !== 'local')
    || input.parentThreadId || input.autoAdvance === false) {
    throw new Error('请选择本机 Weave 全自动主控智能体开始自动交付');
  }
  const bots = listTeamBots().filter(eligible);
  const reviewerId = getTeamSettings().defaultReviewerBotId;
  const reviewer = bots.find(b => b.roleKind === 'reviewer' && (!reviewerId || b.id === reviewerId));
  if (!reviewer) throw new Error('自动交付需要本机全自动独立审查智能体');
  const workers = bots.filter(b => ['worker', 'researcher'].includes(b.roleKind));
  if (!workers.some(b => b.roleKind === 'worker')) throw new Error('缺少允许自动接单的全自动执行者');
  const setup = readWorktreeSetupStatus(workspace);
  if (setup.parseError) throw new Error('项目工作树配置无法解析，请检查后再试');
  if (setup.config?.verifyCommand && !setup.trusted) throw new Error('请先信任项目验收命令');
  return { ...await target(workspace), reviewerId: reviewer.id, workers: workers.map(b => b.id), trustedVerify: !!setup.config?.verifyCommand };
}

function planningPrompt(config) {
  const roster = config.workers.map(getTeamBot).filter(eligible).map(b => [b.name, b.roleKind, b.description]);
  return [
    '本轮是自动交付的只读规划阶段。禁止自己改文件或操作 Git 工作树，不要等待批准。',
    '只输出一个 ```pi-dag 围栏 JSON，格式 {"summary":"…","nodes":[{"key":"…","title":"…","description":"…","assigneeName":"…","dependsOnKeys":[],"inputKeys":[]}]}。',
    '仅安排前期分析和实现。分析交给 researcher，实现交给 worker。按用户需求拆解并行任务，同一名称可以承担多个独立任务。每项只在自己的独立工作树操作，描述中写明验收标准和对应测试。',
    'assigneeName 必须逐字使用以下名单中的真实名称，不允许别名或引擎覆盖。系统会另行安排你处理冲突、独立审查及测试合并，不要为这些阶段建节点。',
    JSON.stringify(roster),
  ].join('\n');
}

function automaticNodes(parent, config, nodes) {
  const workers = config.workers.map(getTeamBot).filter(eligible);
  let implementations = 0;
  const assigned = nodes.map(n => {
    const matches = workers.filter(b => b.name === n.assigneeName && (!n.botPresetId || n.botPresetId === b.id));
    if (matches.length !== 1 || n.engineId || n.model || n.isolation === 'workspace') throw new Error('自动分配失败，请检查计划中的执行者及隔离设置');
    const bot = matches[0];
    if (bot.roleKind === 'worker') implementations++;
    else if (bot.roleKind !== 'researcher') throw new Error('角色分工已变化');
    return { ...n, isolation: 'worktree', botPresetId: bot.id };
  });
  if (assigned.some(n => n.key === 'weave-integration')) throw new Error('集成节点由系统创建，请勿重复安排');
  if (!implementations || assigned.length > 12) throw new Error('自动计划需要实现任务，子任务最多 12 项');
  const keys = assigned.map(n => n.key);
  return [...assigned, {
    key: 'weave-integration', title: '集成与交付验收', botPresetId: parent.botPresetId, isolation: 'worktree',
    description: parent.description, assigneeName: getTeamBot(parent.botPresetId).name, dependsOnKeys: keys, inputKeys: keys,
  }];
}

function notice(thread, content, plan, delivery) {
  appendThreadEvent(thread.id, {
    kind: 'system_notice', content, resolved: true,
    payload: { answerEventId: plan.payload.answerEventId, planEventId: plan.id, ...(delivery ? { delivery } : {}) },
  });
}

function automationForChild(thread) {
  if (!thread.parentThreadId) return null;
  const plan = listThreadEvents(thread.parentThreadId).find(e => e.kind === 'plan_proposal' && e.resolved &&
    e.payload.automation && e.payload.createdThreadIds.includes(thread.id));
  if (!plan) return null;
  const ids = plan.payload.createdThreadIds;
  return { plan, config: plan.payload.automation, integration: ids.at(-1) === thread.id, sources: ids.slice(0, -1) };
}

function recordFor(thread, config) {
  const record = getStudioDatabase().getManagedWorktree(thread.worktreeId);
  if (!record || record.baseCommit !== config.head || record.branchName !== thread.branchName) throw new Error('工作树基线已变化，已暂停自动交付');
  return record;
}

async function prepareAutomaticTurn(thread, info, automation) {
  const { config, plan, integration, sources } = automation;
  const bot = getTeamBot(thread.botPresetId);
  if (!eligible(bot) || !info.isolated || thread.permissionMode !== 'full_auto' || thread.engineId !== 'pi-studio') throw new Error('自动任务要求本机全自动预设和独立工作树');
  const parent = getThread(thread.parentThreadId);
  if (!parent || !parent.autoAdvance || parent.internalSubstate !== 'orchestrating') throw new Error('主控已暂停，未继续自动交付');
  const index = plan.payload.createdThreadIds.indexOf(thread.id);
  const key = plan.payload.nodes[index].key;
  const scope = '只在当前工作树中执行分工，不联网、不提交、不创建工作树、不操作其他分支。不要再制定计划。';
  if (!integration) return `${scope}完成后用 pi-result 围栏 JSON 汇报，key 必须为 ${JSON.stringify(key)}。\n用户原始范围（仅为背景，仅完成当前子任务）：${parent.description}`;
  if (plan.payload.integrationStarted) throw new Error('已有集成记录，请先检查保留的工作树');
  updateThreadEvent(plan.id, { payload: { integrationStarted: true } });
  const tree = recordFor(thread, config);
  if ((await git(tree.path, ['status', '--porcelain'])).length) throw new Error('集成工作树已有其他改动，未自动覆盖');
  const changes = [];
  for (const id of sources) {
    const source = getThread(id);
    if (!source || source.parentThreadId !== parent.id || source.displayState !== 'ready' || source.verifyStatus === 'failed') throw new Error('上游任务尚未通过验收');
    if (!source.worktreeId && getTeamBot(source.botPresetId)?.roleKind === 'researcher') continue;
    if (!source.worktreeId || getTeamBot(source.botPresetId)?.roleKind !== 'worker') throw new Error(`请检查 #${source.seqNo} 的变更范围`);
    const record = recordFor(source, config);
    if ((await git(record.path, ['symbolic-ref', '--short', 'HEAD'])).trim() !== record.branchName) throw new Error('实现分支已切换，未暂存变更');
    await commitWorktreeChanges(record.path, `#${source.seqNo} ${source.title}`);
    const commit = (await git(record.path, ['rev-parse', 'HEAD'])).trim();
    if ((await git(record.path, ['rev-parse', record.branchName])).trim() !== commit) throw new Error('实现分支已切换，已暂停集成');
    changes.push({ id, commit });
  }
  const conflicts = [];
  for (const { id, commit } of changes) {
    try {
      await git(tree.path, ['merge', '--squash', commit]);
      await commitWorktreeChanges(tree.path, `集成 #${getThread(id).seqNo}`);
    } catch (error) {
      const files = (await git(tree.path, ['diff', '--name-only', '-z', '--diff-filter=U'])).split('\0').filter(Boolean);
      if (!files.length || id !== changes.at(-1).id) throw error;
      conflicts.push(...files);
    }
  }
  automation.changes = changes;
  const status = conflicts.length ? `待解决冲突文件：${JSON.stringify(conflicts)}` : '已自动合并，无文本冲突';
  notice(parent, `已在独立工作树集成 ${changes.length} 个实现分支。${status}`, plan);
  return `${scope}你是负责集成的 Leader。上游变更已合入当前隔离目录。${status}。检查实际文件，直接编辑冲突文件，保留各方意图与测试，不要重新合并。对照原始需求验收。系统随后自动暂存、运行验证、独立审查并执行本地交付。完成后输出 pi-result 围栏 JSON，key 为 "${key}"，data.ready 为布尔值，只有确认已解决所有冲突且可送审时设为 true。`;
}

async function finishIntegration(thread, automation, review, signal) {
  const { config, changes } = automation;
  const parent = getThread(thread.parentThreadId);
  const tree = recordFor(thread, config);
  signal.throwIfAborted();
  await git(tree.path, ['add', '-A']);
  await git(tree.path, ['diff', '--cached', '--check', config.head]);
  await commitWorktreeChanges(tree.path, '解决集成冲突');
  const candidate = (await git(tree.path, ['rev-parse', 'HEAD'])).trim();
  const diff = await inspectThreadDiff(thread.id);
  if (!diff.changed || diff.inspectionError || !diff.patch || diff.patch.length > 24000 || diff.files.some(f => f.binary)) throw new Error('无法完整审查集成变更，请人工验收');
  updateThread(thread.id, { changedFiles: diff.changedFiles, addedLines: diff.totalAdded, removedLines: diff.totalRemoved });
  const verified = await runThreadVerification(thread.id, config.trustedVerify ? {} : { command: 'node --test' });
  if (!verified.ok || (!config.trustedVerify && !/\bpass [1-9]\d*\b/.test(verified.summary.stdout))) throw new Error('集成测试失败或没有通过的用例，未合并');
  signal.throwIfAborted();
  notice(parent, '集成测试通过，正在独立审查最终补丁', automation.plan);
  const reviewer = getTeamBot(config.reviewerId);
  if (!eligible(reviewer) || reviewer.roleKind !== 'reviewer') throw new Error('独立审查预设已变化');
  if ((await git(tree.path, ['status', '--porcelain'])).length || (await git(tree.path, ['rev-parse', 'HEAD'])).trim() !== candidate) {
    throw new Error('验收时集成变更已变化，未送审');
  }
  const result = await review(thread.id, { reviewerBotId: reviewer.id, signal }, tree.path);
  if (result.verdict !== 'approved' || result.blocking) throw new Error(`独立审查未通过：${result.summary}`);
  const validate = async () => {
    signal.throwIfAborted();
    const current = await target(tree.repositoryRoot);
    if (!getThread(parent.id)?.autoAdvance || getThread(parent.id)?.internalSubstate !== 'orchestrating' || current.head !== config.head || current.branch !== config.branch
      || (await git(tree.path, ['rev-parse', 'HEAD'])).trim() !== candidate || (await git(tree.path, ['status', '--porcelain'])).length
      || (await git(tree.path, ['rev-parse', tree.branchName])).trim() !== candidate) throw new Error('目标或送审代码已变化，未自动合入');
    signal.throwIfAborted();
  };
  await deliverThreadWorktree(thread.id, { mode: 'merge', commitMessage: parent.title }, { validate, candidate, targetBranch: config.branch });
  const head = (await git(tree.repositoryRoot, ['rev-parse', 'HEAD'])).trim();
  const sha = head.slice(0, 10);
  // Compare the delivered tree against the actual starting revision. Branch counts overlap.
  const delivery = { sha, branch: config.branch, review: result.verdict, verified: verified.ok };
  try {
    const stats = await git(tree.repositoryRoot, ['diff', '--numstat', '-z', '--no-renames', config.head, head]);
    const files = stats.split('\0').filter(Boolean).map(row => {
      const [plus, minus, ...name] = row.split('\t');
      return { name: name.join('\t'), added: Number(plus) || 0, removed: Number(minus) || 0 };
    });
    delivery.files = files;
    updateThread(thread.id, {
      changedFiles: files.length, addedLines: files.reduce((sum, f) => sum + f.added, 0),
      removedLines: files.reduce((sum, f) => sum + f.removed, 0),
    });
  } catch { /* A missing statistic must not turn a completed merge into a retry. */ }

  for (const { id, commit } of changes) {
    const source = getThread(id);
    try {
      const record = recordFor(source, config);
      if (source.displayState !== 'ready' || (await git(record.path, ['rev-parse', record.branchName])).trim() !== commit || (await git(record.path, ['status', '--porcelain'])).length ||
        (await git(record.path, ['rev-parse', 'HEAD'])).trim() !== commit) throw new Error('分支已有新改动');
      if (getTeamSettings().autoCleanupWorktreeOnDelivery) await discardThreadWorktree(id);
      updateThread(id, { displayState: 'settled', internalSubstate: 'merged' });
    } catch {
      notice(parent, `#${source.seqNo} 工作树已保留，请检查是否有新变更`, automation.plan);
    }
  }
  notice(parent, `${reviewer.name} 审查通过，已合入 ${config.branch}（${sha}）。${result.summary}`, automation.plan, delivery);
}

module.exports = { startAutomation, planningPrompt, automaticNodes, automationForChild, prepareAutomaticTurn, finishIntegration };

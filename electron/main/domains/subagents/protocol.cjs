/**
 * Durable-owned protocol shared by background subagents, their reporters, and
 * the supervisor channel.
 *
 * The parent conversation document is the durable registry of child
 * conversations. Each child also gets a conversation document written by the
 * host, never from model-supplied arguments, so supervisor and permission
 * flows can derive their true parent without trusting the child model.
 */

const {
  completeManagedWorktree,
  acquireManagedWorktree,
  reconcileManagedWorktreesForChildren,
} = require('./worktrees.cjs');
const { admitQueuedReporters, admitReporter } = require('./queue.cjs');

const { assignAvatar, legacyIds } = require('./avatars.cjs');
const { findSubagentProfile } = require('./profiles.cjs');
const { runDefaults, assertBudgetAvailable, refreshBackgroundRole } = require('./role-runtime.cjs');
const { beforeDeadline, expireSupervision, expiredSubmission, TASK_TIMEOUT } = require('./deadlines.cjs');
const contracts = new WeakMap();
const MAX_REPORTED_ANSWERS = 64;
const MAX_SUPERVISOR_REQUESTS = 200;
/** 检视卡片保留短预览，工具结果按本次提交读取回答。 */
const MAX_REPORT_CHARS = 8_000;
/** 回传给父智能体的单份报告安全上限，防止单条超长输出撑爆上下文。 */
const MAX_DELIVERED_REPORT_CHARS = 64_000;
/** 子会话最近一次回答的预览上限。 */
const MAX_LAST_ANSWER_CHARS = 8_000;

function boundReport(text, limit = MAX_DELIVERED_REPORT_CHARS) {
  if (!text || text.length <= limit) return text || '';
  return `${text.slice(0, limit)}\n\n[报告已截断，完整记录可在会话检视中查看，原长度 ${text.length} 字符]`;
}

function emptyRegistry() {
  return {
    agents: {},
    reporters: {},
    supervisorRequests: {},
  };
}

function emptyChildContext() {
  return {
    parentConversationId: 0,
    name: '',
    anchorTaskId: 0,
    workspace: '',
    worktreeId: '',
    isolation: 'workspace',
    supervisorEnabled: false,
    permissionProfileId: '',
    createdAt: 0,
    /** 子智能体本轮结束时的正文回答，由 AnswerCapture 任务在子会话内写入。 */
    lastAnswer: '',
    lastAnswerAt: 0,
  };
}

function textOfEntry(entry) {
  return (entry?.model || [])
    .flatMap((message) => (
      message?.role === 'assistant' && Array.isArray(message.content)
        ? message.content
        : []
    ))
    .filter((block) => block?.type === 'text')
    .map((block) => String(block.text || ''))
    .join('\n')
    .trim();
}

function pruneSupervisorRequests(requests) {
  const terminal = Object.entries(requests)
    .filter(([, request]) => request?.status && request.status !== 'pending')
    .sort((left, right) => (
      Number(right[1]?.updatedAt || 0) - Number(left[1]?.updatedAt || 0)
    ));
  for (const [key] of terminal.slice(MAX_SUPERVISOR_REQUESTS)) {
    delete requests[key];
  }
}

async function prepareBackgroundWorktree(durable, runtime, context, protocol, agent, child, parent, defaults) {
  if (agent.isolation !== 'worktree' && !agent.worktreeId) return '';
  const generation = (agent.worktreeGeneration || 0) + 1;
  // Concurrent messages and crash replays for this child reuse one reservation.
  const tree = await acquireManagedWorktree(agent.worktreeId, {
    id: `durable-${runtime.conversationId}-${child.id}-${generation}`, workspace: parent.cwd, name: agent.name,
    parentConversationId: String(runtime.conversationId), childConversationId: String(child.id),
    limit: defaults.worktreeLimit, worktreeParent: defaults.worktreeParent,
  });
  if (tree.id === agent.worktreeId) return tree.id;
  await runtime.commit(async tx => {
    await durable.configure(tx, child.id, { cwd: tree.path });
    const stored = await tx.doc(protocol.ChildContext, child.id);
    Object.assign(stored, { workspace: tree.path, worktreeId: tree.id, isolation: 'worktree' });
    const registry = await tx.doc(protocol.Subagents, runtime.conversationId);
    Object.assign(registry.agents[agent.name], { worktreeId: tree.id, worktreeGeneration: generation, isolation: 'worktree' });
  }, context);
  return tree.id;
}

function createProtocol(durable) {
  const cached = contracts.get(durable);
  if (cached) return cached;

  const Subagents = durable.defineDoc({
    kind: 'studio.subagents',
    version: 2,
    scope: 'conversation',
    history: 'latest',
    fork: 'initial',
    checkpointWhen: () => false,
    initial: emptyRegistry,
    migrate(value, version) {
      if (version !== 1) throw new Error('无法升级此版本的子智能体记录');
      const agents = {};
      for (const [name, agent] of Object.entries(value.agents)) {
        // Snapshot-only upgrades can replay before the next write.
        const avatarId = assignAvatar(agents, agent.conversationId, count => agent.conversationId % count, legacyIds);
        agents[name] = { ...agent, avatarId };
      }
      return { ...value, agents };
    },
  });

  const ChildContext = durable.defineDoc({
    kind: 'studio.subagent-child',
    version: 1,
    scope: 'conversation',
    history: 'latest',
    fork: 'initial',
    checkpointWhen: () => false,
    initial: emptyChildContext,
  });

  const SupervisorDeadline = durable.defineTask({
    name: 'studio.subagent-supervision-deadline', version: 1, initial: () => ({ phase: 'expire' }),
    phases: {
      expire: async (task, runtime, context) => {
        const { requestId, deadlineAt } = task.input;
        if (runtime.now() < deadlineAt) return runtime.sleepUntil(deadlineAt, { phase: 'expire' }, context);
        let tree;
        await runtime.commit(async tx => {
          const state = await tx.doc(Subagents, runtime.conversationId);
          const request = state.supervisorRequests[requestId];
          if (!request) return;
          expireSupervision(state, requestId, runtime.now());
          const agent = state.agents[request.childName];
          if (request.status === 'expired' && agent?.lastStatus === 'failed' && agent.worktreeId) {
            tree = { key: 'conversation:' + agent.conversationId, worktreeId: agent.worktreeId, updatedAt: agent.updatedAt, status: 'failed' };
          }
        }, context);
        if (tree) await reconcileManagedWorktreesForChildren([tree]);
        return runtime.commit(() => ({ status: 'terminal', outcome: { status: 'completed', result: null } }), context);
      },
    },
    abort: (_task, runtime, context) => runtime.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), context),
  });

  const Anchor = durable.defineTask({
    name: 'studio.subagent-anchor',
    version: 1,
    initial: () => ({ phase: 'done' }),
    phases: {
      done: (_task, runtime, context) => runtime.commit(() => ({
        status: 'terminal',
        outcome: { status: 'completed', result: null },
      }), context),
    },
    abort: (_task, runtime, context) => runtime.commit(() => ({
      status: 'terminal',
      outcome: { status: 'aborted' },
    }), context),
  });

  // Keep the latest answer preview for consumers of existing ChildContext documents.
  const AnswerCapture = durable.defineTask({
    name: 'studio.subagent-answer',
    version: 1,
    initial: () => ({ phase: 'capture' }),
    phases: {
      capture: async (task, runtime, context) => {
        const answerId = Number(task.input?.answer);
        const entry = Number.isSafeInteger(answerId)
          ? await runtime.entry(answerId, context)
          : undefined;
        const text = textOfEntry(entry).slice(0, MAX_LAST_ANSWER_CHARS);
        return runtime.commit(async (tx) => {
          const child = await tx.doc(ChildContext, runtime.conversationId);
          child.lastAnswer = text;
          child.lastAnswerAt = runtime.now();
          return {
            status: 'terminal',
            outcome: { status: 'completed', result: null },
          };
        }, context);
      },
    },
    abort: (_task, runtime, context) => runtime.commit(() => ({
      status: 'terminal',
      outcome: { status: 'aborted' },
    }), context),
  });

  const Reporter = durable.defineTask({
    name: 'studio.subagent-reporter',
    version: 1,
    initial: input => ({ phase: input.scheduled ? 'admit' : 'deliver' }),
    phases: {
      admit: (reporter, runtime, context) => admitReporter(reporter, runtime, context, Subagents),
      deliver: async (reporter, runtime, context) => {
        const { name, conversationId, message, followUp, requestKey, scheduled } = reporter.input;
        let worktreeId = reporter.input.worktreeId;
        let submitted = false;
        let budgetWarning;
        let submission;
        let deadline = reporter.input.deadlineAt;
        const child = await runtime.conversation(conversationId, context);
        let report;
        let answerId;
        let outcome = 'failed';
        if (!child) {
          report = `[subagent ${name} is unavailable] The child conversation no longer exists.`;
        } else {
          try {
            if (scheduled || worktreeId || reporter.input.refreshProfileId) {
              const state = await runtime.snapshot(Subagents, runtime.conversationId, context);
              const agent = state.agents[name];
              const record = state.reporters[requestKey];
              if (!agent || agent.conversationId !== conversationId || record?.stopRequested || (scheduled && !record?.active)) {
                throw new Error('子智能体已停止或已删除');
              }
              submitted = Boolean(record?.submitted);
              deadline ||= (record?.createdAt || runtime.now()) + runDefaults(reporter.input.workspace).taskTimeoutMs;
              const parent = await runtime.agent(context);
              const profileId = agent.profileId || reporter.input.refreshProfileId;
              const otherRunning = Object.values(state.reporters).some(other => (
                other.name === name && other.active && other.taskId !== reporter.id && other.submitted
              ));
              const otherReviewRunning = Object.values(state.reporters).some(other => (
                other.name === name && other.active && other.taskId !== reporter.id && other.submitted && other.reviewRequired
              ));
              if (!submitted && runtime.now() < deadline) {
                const profile = findSubagentProfile(profileId);
                const defaults = runDefaults(parent.cwd, profile);
                if (!defaults.backgroundEnabled) throw new Error('后台子智能体已在 Studio 设置中关闭');
                const usage = assertBudgetAvailable(runtime.conversationId, defaults, state, profile, runDefaults(parent.cwd));
                // This also handles old persisted sends and a reopen between
                // preparation and submission: only a live tree may become the child's cwd.
                worktreeId = await prepareBackgroundWorktree(durable, runtime, context, { ChildContext, Subagents },
                  agent, child, parent, defaults);
                if (!otherRunning) {
                  await refreshBackgroundRole(durable, runtime, child, parent, defaults, profile, ChildContext, context);
                }
                await runtime.commit(async tx => {
                  const childDoc = await tx.doc(ChildContext, child.id);
                  if (reporter.input.reviewRequired) childDoc.reviewRequired = true;
                  else if (!otherReviewRunning) childDoc.reviewRequired = false;
                }, context);
                await runtime.memo('prepared', { worktreeId, ...(usage.warning ? { warning: usage.warning } : {}) }, context);
                budgetWarning = usage.warning;
              } else {
                const prepared = await runtime.memo('prepared', context);
                worktreeId = agent.worktreeId || prepared?.worktreeId;
                budgetWarning = prepared?.warning;
              }
            }
            if (scheduled) {
              const registry = await runtime.snapshot(Subagents, runtime.conversationId, context);
              const current = registry.reporters[requestKey];
              if (!current?.active || current.stopRequested) throw new Error('子智能体已停止');
            }
            deadline ||= runtime.now() + runDefaults(reporter.input.workspace).taskTimeoutMs;
            const request = {
              type: 'input',
              content: message,
              whenBusy: followUp ? 'followUp' : 'steer',
              requestId: `subagent:${reporter.id}`,
            };
            let settled;
            if (runtime.now() >= deadline) settled = await expiredSubmission(runtime, context, child, request);
            else submission = await child.submit(request, context);
            if (scheduled && !submitted && submission) {
              let stopped;
              await runtime.commit(async tx => {
                const registry = await tx.doc(Subagents, runtime.conversationId);
                const record = registry.reporters[requestKey];
                stopped = !record?.active || record.stopRequested;
                if (record) record.submitted = true;
                admitQueuedReporters(registry, runDefaults(reporter.input.workspace).maxConcurrent, runtime.now());
              }, context);
              if (stopped) await child.abort(context, { background: true });
            }
            settled ??= await beforeDeadline(deadline, runtime, context, waiting => submission.wait(waiting));
            if (settled.status === 'done') {
              outcome = 'completed';
              if (settled.type === 'input') {
                answerId = settled.answer;
                // Read this submission's exact answer, even when the same child
                // already has another follow-up. The parent's history cannot supply it.
                let text = '';
                if (answerId !== undefined) {
                  await runtime.commit(async tx => {
                    const entry = await tx.entry(answerId);
                    if (entry?.conversationId === conversationId) text = textOfEntry(entry);
                  }, context);
                }
                report = text
                  ? `[subagent ${name} answered]\n${text}`
                  : `[subagent ${name} completed without a text answer]`;
              } else {
                report = `[subagent ${name} completed]`;
              }
            } else {
              const reason = String((typeof settled.detail === 'string' && settled.detail) || settled.reason || settled.status || 'unanswered');
              outcome = settled.reason === 'aborted' ? 'stopped' : 'failed';
              report = `[subagent ${name} ${outcome}: ${reason}]`;
            }
          } catch (error) {
            if (error.message === TASK_TIMEOUT && submission) {
              const result = await submission.abort(context);
              if (result === 'already_placed') await child.abort(context, { background: true });
            }
            report = `[subagent ${name} failed: ${error instanceof Error ? error.message : String(error)}]`;
          }
        }

        const boundedReport = report === undefined ? undefined : boundReport(report);
        if (worktreeId) {
          const state = await runtime.snapshot(Subagents, runtime.conversationId, context);
          const waitingForReply = Object.values(state?.supervisorRequests || {}).some((request) => (
            request.childConversationId === conversationId && request.status === 'pending'
          ));
          const hasOtherReporter = Object.values(state?.reporters || {}).some((registration) => (
            registration.name === name && registration.active && registration.taskId !== reporter.id
          ));
          // A completed model turn can still be waiting for a supervisor or a
          // queued follow-up. Keep its cwd alive until that work has settled.
          if (!waitingForReply && !hasOtherReporter) {
            await completeManagedWorktree(worktreeId, {
              status: outcome === 'completed' ? 'finished' : 'failed',
              error: outcome === 'completed' ? '' : (boundedReport || ''),
            }).catch((error) => {
              console.warn('Unable to settle managed worktree:', error);
            });
          }
        }

        await runtime.commit(async (tx) => {
          const registry = await tx.doc(Subagents, runtime.conversationId);
          const registration = registry.reporters[requestKey];
          if (scheduled && registration) {
            if (registration.stopRequested) {
              outcome = 'stopped';
              report = `[subagent ${name} stopped]`;
            }
            registration.active = false;
            registration.status = outcome;
            registration.endedAt = runtime.now();
            registration.report = (report || '').slice(0, MAX_REPORT_CHARS);
          }
          const finalReport = report === undefined ? undefined : boundReport(report);
          const agent = Object.hasOwn(registry.agents, name)
            ? registry.agents[name]
            : undefined;
          if (agent && answerId !== undefined && !agent.reported.includes(answerId)) {
            agent.reported.push(answerId);
            if (agent.reported.length > MAX_REPORTED_ANSWERS) {
              agent.reported.splice(0, agent.reported.length - MAX_REPORTED_ANSWERS);
            }
          }
          const siblingRunning = Object.values(registry.reporters || {}).find((row) => (
            row.name === name && row.active && row.taskId !== reporter.id && row.status !== 'queued'
          ));
          if (agent && siblingRunning) {
            agent.lastStatus = 'running';
            agent.lastReporterTaskId = siblingRunning.taskId;
            agent.updatedAt = runtime.now();
          } else if (agent && (!scheduled || agent.lastReporterTaskId === reporter.id)) {
            agent.lastStatus = outcome;
            agent.updatedAt = runtime.now();
            agent.lastReporterTaskId = reporter.id;
            // 回传内容同样落在注册表里：bg_wait / status 直接读它，父智能体
            // 不必再靠轮询状态或翻子会话文件来还原结果。
            if (finalReport) {
              agent.lastReport = finalReport.slice(0, MAX_REPORT_CHARS);
              agent.lastReportAt = runtime.now();
            }
            if (outcome === 'failed' && finalReport) {
              agent.lastError = finalReport.slice(0, 2_000);
            } else {
              delete agent.lastError;
            }
            if (budgetWarning) agent.budgetWarning = budgetWarning;
          }
          if (scheduled) admitQueuedReporters(registry, runDefaults(reporter.input.workspace).maxConcurrent, runtime.now());
          return {
            status: 'running',
            checkpoint: {
              phase: 'report',
              status: outcome,
              ...(finalReport === undefined ? {} : { report: finalReport }),
              ...(budgetWarning ? { warning: budgetWarning } : {}),
            },
          };
        }, context);
      },
      report: async (reporter, runtime, context) => {
        const { requestKey } = reporter.input;
        const report = reporter.state.checkpoint.report;
        const warning = reporter.state.checkpoint.warning;
        return runtime.commit(async (tx) => {
          const registry = await tx.doc(Subagents, runtime.conversationId);
          const registration = requestKey && Object.hasOwn(registry.reporters, requestKey)
            ? registry.reporters[requestKey]
            : undefined;
          if (registration?.active) {
            registration.active = false;
            registration.status = reporter.state.checkpoint.status || 'completed';
            registration.endedAt = runtime.now();
          }
          return {
            status: 'terminal',
            outcome: {
              status: 'completed',
              result: {
                report: report || '',
                status: registration?.status || reporter.state.checkpoint.status || 'completed',
                ...(warning ? { warning } : {}),
              },
            },
          };
        }, context);
      },
    },
    abort: async (reporter, runtime, context) => {
      let worktreeToSettle = '';
      const result = await runtime.commit(async (tx) => {
        const registry = await tx.doc(Subagents, runtime.conversationId);
        const requestKey = reporter.input.requestKey;
        const registration = requestKey && Object.hasOwn(registry.reporters, requestKey)
          ? registry.reporters[requestKey]
          : undefined;
        if (registration) {
          registration.active = false;
          registration.status = 'stopped';
          registration.endedAt = runtime.now();
          const agent = registry.agents[registration.name];
          const siblingRunning = Object.values(registry.reporters || {}).find((row) => (
            row.name === registration.name && row.active && row.taskId !== reporter.id && row.status !== 'queued'
          ));
          if (agent && siblingRunning) {
            agent.lastStatus = 'running';
            agent.lastReporterTaskId = siblingRunning.taskId;
          } else if (agent?.lastReporterTaskId === reporter.id) {
            agent.lastStatus = 'stopped';
          }
          const hasOtherActive = Object.values(registry.reporters || {}).some((row) => (
            row.name === registration.name && row.active && row.taskId !== reporter.id
          ));
          const waitingForReply = agent && Object.values(registry.supervisorRequests || {}).some((request) => (
            request.childConversationId === agent.conversationId && request.status === 'pending'
          ));
          if (agent?.worktreeId && !hasOtherActive && !waitingForReply) {
            worktreeToSettle = agent.worktreeId;
          }
          if (reporter.input.scheduled) admitQueuedReporters(registry, runDefaults(reporter.input.workspace).maxConcurrent, runtime.now());
        }
        return {
          status: 'terminal',
          outcome: { status: 'aborted' },
        };
      }, context);
      if (worktreeToSettle) {
        await completeManagedWorktree(worktreeToSettle, { status: 'finished', error: '' }).catch((error) => {
          console.warn('Unable to settle managed worktree:', error);
        });
      }
      return result;
    },
  });

  const contract = {
    Anchor,
    AnswerCapture,
    ChildContext,
    Reporter,
    SupervisorDeadline,
    Subagents,
    MAX_LAST_ANSWER_CHARS,
    MAX_REPORT_CHARS,
    emptyChildContext,
    emptyRegistry,
    pruneSupervisorRequests,
    textOfEntry,
  };
  contracts.set(durable, contract);
  return contract;
}

function pruneReporterRegistrations(state, maximum = 256) {
  const terminal = Object.entries(state.reporters || {})
    .filter(([, reporter]) => reporter?.active !== true)
    .sort((left, right) => (
      Number(right[1]?.endedAt || right[1]?.createdAt || 0)
      - Number(left[1]?.endedAt || left[1]?.createdAt || 0)
    ));
  for (const [requestKey] of terminal.slice(maximum)) {
    delete state.reporters[requestKey];
  }
}


async function createReporter({
  tx,
  durable,
  parentConversationId,
  requestKey,
  name,
  conversationId,
  message,
  followUp,
  now,
  maximum,
  turnId,
  taskDeadline,
  workspace = '',
  firstInput = false,
  worktreeId = '',
  humanOrigin = false,
}) {
  const protocol = createProtocol(durable);
  const registry = await tx.doc(protocol.Subagents, parentConversationId);
  if (turnId && turnId <= registry.stoppedThroughTurn) throw new Error('父会话本轮已停止');
  const existing = (Object.hasOwn(registry.reporters, requestKey) ? registry.reporters[requestKey] : undefined);
  if (existing) return { ...existing };
  const agent = Object.hasOwn(registry.agents, name) ? registry.agents[name] : undefined;
  const profile = findSubagentProfile(agent?.profileId);
  const deadlineAt = Math.min(taskDeadline ?? Infinity, now + runDefaults(workspace, profile).taskTimeoutMs);
  const reviewRequired = !humanOrigin
    && (requestKey.startsWith('supervisor-reply:') || Boolean(turnId && registry.reviewTurnId === turnId));
  const taskId = await tx.createTask(protocol.Reporter, {
    deadlineAt,
    name,
    conversationId,
    message,
    followUp: Boolean(followUp),
    scheduled: true,
    reviewRequired,
    workspace,
    requestKey,
    ...(worktreeId ? { worktreeId } : {}),
  }, { ownership: { kind: 'conversation' }, background: true });
  const record = {
    taskId,
    requestKey,
    name,
    ...(profile?.runtimeOverrides.waitTimeoutMs !== undefined ? { waitTimeoutMs: profile.runtimeOverrides.waitTimeoutMs } : {}),
    active: true,
    deadlineAt,
    status: 'queued',
    ...(reviewRequired ? { reviewRequired: true } : {}),
    ...(turnId ? { turnId } : {}),
    ...(firstInput ? { firstInput: true } : {}),
    createdAt: now,
    updatedAt: now,
  };
  const alreadyRunning = Object.values(registry.reporters || {}).some((row) => (
    row.name === name && row.active && row.status !== 'queued'
  ));
  registry.reporters[requestKey] = record;
  pruneReporterRegistrations(registry);
  if (agent) {
    agent.lastReporterTaskId = taskId;
    agent.updatedAt = now;
    if (!alreadyRunning) agent.lastStatus = 'queued';
  }
  admitQueuedReporters(registry, maximum, now);
  return { ...registry.reporters[requestKey] };
}

/** Check and mark the reply in the same commit that creates its reporter. */
async function queueSupervisorReply({ tx, durable, parentConversationId, replyTo, message, now, maximum, childConversationId, cwd, turnId, humanOrigin = false }) {
  const protocol = createProtocol(durable);
  const registry = await tx.doc(protocol.Subagents, parentConversationId);
  const current = Object.hasOwn(registry.supervisorRequests, replyTo) ? registry.supervisorRequests[replyTo] : undefined;
  if (!current || (childConversationId !== undefined && current.childConversationId !== childConversationId)) {
    throw new Error('监督请求不存在或不属于这个子智能体');
  }
  const agent = Object.hasOwn(registry.agents, current.childName) ? registry.agents[current.childName] : undefined;
  if (!agent || agent.conversationId !== current.childConversationId) throw new Error('监督请求对应的子智能体已失效');
  if (agent.mode && agent.mode !== 'background') throw new Error('只有后台子智能体支持监督回复');
  if (current.status === 'replied' && current.reply !== message) throw new Error('这个监督请求已经用其他内容回复');
  if (current.status === 'expired' || (current.status === 'pending' && current.deadlineAt <= now)) throw new Error('监督请求已超过回复期限');
  if (current.status === 'cancelled') throw new Error('该子智能体已停止，监督请求已取消');
  const requestKey = `supervisor-reply:${replyTo}`;
  // Even if the bounded reporter index has been pruned, never send the same reply twice.
  if (current.status === 'replied') return { taskId: current.reporterTaskId || registry.reporters[requestKey]?.taskId || 0 };
  const profile = findSubagentProfile(agent.profileId);
  const defaults = runDefaults(cwd, profile);
  if (!defaults.backgroundEnabled || !defaults.supervisorEnabled) throw new Error('已关闭后台运行或联系主智能体');
  assertBudgetAvailable(parentConversationId, defaults, registry, profile, runDefaults(cwd));
  const reporter = await createReporter({
    tx, durable, parentConversationId, requestKey, name: current.childName,
    conversationId: current.childConversationId,
    message: [`[supervisor reply to ${current.childName}]`, message,
      'Continue the task using this decision. Ask again only if a different decision is required.'].join('\n'),
    followUp: true, now, maximum, workspace: cwd, turnId: turnId || current.turnId, taskDeadline: current.taskDeadline,
    worktreeId: agent.worktreeId || '', humanOrigin,
  });
  current.status = 'replied';
  current.reply = message;
  current.reporterTaskId = reporter.taskId;
  current.updatedAt = now;
  return reporter;
}

// Include completed per-child anchors: their pending questions or active child
// generations can outlive the tool that originally created them.
async function stopParentWork(durable, harness, parent, context) {
  const { Subagents } = createProtocol(durable);
  const { stopBackgroundRequests } = require('./queue.cjs');
  const now = Date.now();
  const children = await parent.commit(async tx => {
    const state = await tx.doc(Subagents, parent.id);
    const { run } = await tx.doc(durable.LiveDoc, parent.id);
    const turn = run?.first || run?.inputs?.[0];
    if (turn) state.stoppedThroughTurn = Math.max(state.stoppedThroughTurn || 0, turn);
    const children = [];
    for (const agent of Object.values(state.agents)) {
      const foreground = agent.mode === 'foreground' && agent.lastStatus === 'running';
      const { stopped, running } = stopBackgroundRequests(state, agent.name, now);
      if (foreground || stopped) Object.assign(agent, { lastStatus: 'stopped', updatedAt: now });
      if (foreground || stopped) children.push({ id: agent.conversationId, abort: foreground || running,
        key: 'conversation:' + agent.conversationId, worktreeId: agent.worktreeId, updatedAt: now, status: 'stopped' });
    }
    return children;
  }, context);
  await Promise.all([parent.abort(context, { background: true }), ...children.filter(row => row.abort).map(async row => {
    const child = await harness.conversation(row.id, context);
    if (child) await child.abort(context, { background: true });
  })]);
  const trees = children.filter(row => row.worktreeId);
  if (trees.length) await reconcileManagedWorktreesForChildren(trees);
}

module.exports = {
  stopParentWork,
  createReporter,
  queueSupervisorReply,
  createProtocol,
  emptyChildContext,
  emptyRegistry,
};

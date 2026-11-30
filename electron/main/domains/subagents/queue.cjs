const { beforeDeadline, TASK_TIMEOUT } = require('./deadlines.cjs');
const { listSubagentProfiles } = require('./profiles.cjs');
const { runDefaults } = require('./role-runtime.cjs');

// Durable task IDs are allocated in submission order on the parent transaction line.
// Reserving all available slots together prevents a later worker from jumping the queue.
function admitQueuedReporters(registry, maximum, now) {
  const active = Object.values(registry.reporters).filter(record => record.active);
  const running = active.filter(record => record.status !== 'queued');
  if (running.length === active.length) return;
  const runningNames = new Set(running.map(record => record.name));
  const queued = active.filter(record => record.status === 'queued').sort((a, b) => a.taskId - b.taskId);
  const profileLimits = queued.some(record => registry.agents[record.name]?.profileId)
    ? new Map(listSubagentProfiles().map(profile => [profile.id, profile.runtimeOverrides.maxConcurrent]))
    : new Map();
  for (const record of queued) {
    const agent = registry.agents[record.name];
    if (!agent || running.some(other => other.name === record.name && !other.submitted)) continue;
    const roleLimit = profileLimits.get(agent.profileId);
    if (!runningNames.has(record.name)) {
      if (runningNames.size >= maximum) continue;
      if (roleLimit !== undefined && [...runningNames].filter(name => registry.agents[name]?.profileId === agent.profileId).length >= roleLimit) continue;
    }
    record.status = 'running';
    record.startedAt = now;
    if (agent.lastReporterTaskId === record.taskId) agent.lastStatus = 'running';
    running.push(record);
    runningNames.add(record.name);
  }
}

function stopBackgroundRequests(registry, name, now) {
  let running = false;
  let stopped = false;
  for (const record of Object.values(registry.reporters)) {
    if (record.name !== name || !record.active) continue;
    stopped = true;
    record.stopRequested = true;
    if (record.status === 'queued') {
      record.active = false;
      record.status = 'stopped';
      record.endedAt = now;
    } else running = true;
  }
  const agent = registry.agents[name];
  for (const request of Object.values(registry.supervisorRequests || {})) {
    if (request.childName !== name || request.status !== 'pending') continue;
    request.status = 'cancelled';
    request.updatedAt = now;
    stopped = true;
  }
  if (agent && stopped) {
    agent.lastStatus = 'stopped';
    agent.updatedAt = now;
  }
  return { stopped, running };
}

// Watch our reservation for promotion/cancellation. Also wait on actual Durable
// receipts so an interrupted or faulted older reporter cannot strand its slot.
async function waitForCapacity(runtime, token, key, context) {
  const watch = await runtime.watchDoc(token, runtime.conversationId, context);
  if (!watch) return;
  const controller = new AbortController();
  try {
    if (watch.value.reporters[key]?.status !== 'queued') return;
    const running = Object.values(watch.value.reporters).filter(record => record.active && record.status !== 'queued');
    if (!running.length) return;
    const changed = new Promise((resolve, reject) => {
      watch.start(async call => {
        if (call.kind === 'failed') reject(call.error);
        else if (call.retired || call.value.reporters[key]?.status !== 'queued') resolve();
      });
    });
    const { withAbortSignal } = await import('@earendil-works/chord/context');
    const signal = context.abortSignal ? AbortSignal.any([context.abortSignal, controller.signal]) : controller.signal;
    const waiting = withAbortSignal(signal, context);
    const releases = running.map(async record => {
      try {
        const settled = await runtime.waitForTask(record.taskId, waiting);
        return { id: record.taskId, outcome: settled.state.outcome.status };
      } catch (error) {
        if (signal.aborted || runtime.signal.aborted || await runtime.getTask(record.taskId, context)) throw error;
        // A deleted child can take its reporter receipt with it.
        return { id: record.taskId, outcome: 'orphaned' };
      }
    });
    return await Promise.race([changed, watch.closed.then(() => undefined), ...releases]);
  } finally {
    controller.abort();
    await watch.stop();
  }
}

async function admitReporter(reporter, runtime, context, token) {
  const key = reporter.input.requestKey;
  const { cwd } = await runtime.agent(context);
  const defaults = runDefaults(cwd);
  const maximum = defaults.maxConcurrent;
  const record = (await runtime.snapshot(token, runtime.conversationId, context)).reporters[key];
  const deadline = reporter.input.deadlineAt || (record?.createdAt || runtime.now()) + defaults.taskTimeoutMs;
  let receipt;
  try {
    receipt = await beforeDeadline(deadline, runtime, context, waiting => waitForCapacity(runtime, token, key, waiting));
  } catch (error) {
    if (error.message !== TASK_TIMEOUT) throw error;
  }
  return runtime.commit(async tx => {
    const registry = await tx.doc(token, runtime.conversationId);
    if (receipt) {
      const prior = Object.values(registry.reporters).find(record => record.taskId === receipt.id);
      if (prior?.active) {
        prior.active = false;
        prior.endedAt = runtime.now();
        const outcome = receipt.outcome;
        prior.status = outcome === 'completed' ? 'completed' : outcome === 'aborted' ? 'stopped' : 'failed';
        const agent = registry.agents[prior.name];
        if (agent?.lastReporterTaskId === prior.taskId) agent.lastStatus = prior.status;
      }
    }
    admitQueuedReporters(registry, maximum, runtime.now());
    const current = registry.reporters[key];
    if (!current?.active || current.stopRequested || !registry.agents[current.name]) {
      if (current) {
        current.active = false;
        current.status = 'stopped';
        current.endedAt = runtime.now();
      }
      return { status: 'terminal', outcome: { status: 'aborted' } };
    }
    if (deadline <= runtime.now()) {
      current.active = false;
      current.status = 'failed';
      current.report = TASK_TIMEOUT;
      current.endedAt = runtime.now();
      const agent = registry.agents[current.name];
      if (agent.lastReporterTaskId === reporter.id) Object.assign(agent, { lastStatus: 'failed', lastError: TASK_TIMEOUT });
      admitQueuedReporters(registry, maximum, runtime.now());
      return { status: 'terminal', outcome: { status: 'completed', result: { status: 'failed', report: TASK_TIMEOUT } } };
    }
    const checkpoint = current.status === 'queued'
      ? { phase: 'admit', revision: (reporter.state.checkpoint.revision || 0) + 1 }
      : { phase: 'deliver' };
    return { status: 'running', checkpoint };
  }, context);
}

module.exports = { admitQueuedReporters, admitReporter, stopBackgroundRequests };

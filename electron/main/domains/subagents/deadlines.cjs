const TASK_TIMEOUT = '子任务已超过截止时间';

async function beforeDeadline(at, api, context, operation) {
  const { withAbortSignal } = await import('@earendil-works/chord/context');
  const remaining = at - api.now();
  if (remaining <= 0) throw new Error(TASK_TIMEOUT);
  const timer = new AbortController();
  const signal = AbortSignal.any([context.abortSignal, timer.signal].filter(Boolean));
  const expire = () => timer.abort(new Error(TASK_TIMEOUT));
  const handle = setTimeout(expire, remaining);
  handle.unref?.();
  try {
    return await operation(withAbortSignal(signal, context));
  } catch (error) {
    if (timer.signal.aborted) throw timer.signal.reason;
    throw error;
  } finally { clearTimeout(handle); }
}

function expireSupervision(registry, requestId, now) {
  const request = registry.supervisorRequests[requestId];
  if (request?.status !== 'pending' || !Number.isFinite(request.deadlineAt) || now < request.deadlineAt) return false;
  request.status = 'expired';
  request.updatedAt = now;
  const agent = registry.agents[request.childName];
  if (agent && !Object.values(registry.reporters).some(row => row.name === agent.name && row.active)
    && !Object.values(registry.supervisorRequests).some(row => row.childName === agent.name && row.status === 'pending')) {
    agent.lastStatus = 'failed';
    agent.lastError = '监督请求已超过回复期限';
    agent.updatedAt = now;
  }
  return true;
}

// On recovery the provider may already have answered before the host stopped.
// Look up the idempotency key before expiring so an overdue replay never starts fresh work.
async function expiredSubmission(api, context, child, request) {
  let prior;
  await api.commit(async tx => { prior = await tx.submissionByRequest(child.id, request.requestId); }, context);
  if (prior?.status === 'done' || prior?.status === 'unanswered') return prior;
  if (prior) {
    const existing = await child.submit(request, context);
    if (await existing.abort(context) === 'already_placed') await child.abort(context, { background: true });
  }
  throw new Error(TASK_TIMEOUT);
}

module.exports = { beforeDeadline, expireSupervision, expiredSubmission, TASK_TIMEOUT };

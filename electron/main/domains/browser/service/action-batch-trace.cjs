'use strict';

const { OBSERVATION_FIELDS } = require('./action-batch-validation.cjs');
const { waitBrowserTimeout } = require('./action-runtime.cjs');

function batchFailureCode(error) {
  const code = error?.code;
  return typeof code === 'string' && /^(?:browser_[a-z_]+|site_policy_(?:ask|deny)|paused_by_user)$/.test(code)
    ? code
    : 'browser_action_failed';
}

function createBatchTrace(step, publish) {
  const started = performance.now();
  let kind = step.action === 'press' ? 'focused' : 'page';
  if (step.target) kind = 'semantic';
  else if (step.ref) kind = 'ref';
  else if (step.fields?.length) kind = 'fields';
  else if (step.selector) kind = 'selector';
  const diagnostic = {
    target: { kind },
    input: step.action === 'wait' || step.action === 'viewport' ? 'not_applicable' : 'not_dispatched',
    phases: [],
  };
  const describeCondition = condition => condition && {
    timeoutMs: condition.timeoutMs,
    checks: OBSERVATION_FIELDS.filter(field => Object.hasOwn(condition.checks, field)),
  };
  let wait = describeCondition(step.waitFor);
  if (!wait && step.action === 'wait') {
    wait = {
      timeoutMs: waitBrowserTimeout(step.timeoutMs),
      checks: [...OBSERVATION_FIELDS, 'ref', 'networkIdle'].filter(field => Boolean(step[field])),
    };
  } else if (!wait && step.target) {
    wait = { timeoutMs: 3_000, checks: [] };
  }
  const expect = describeCondition(step.expect);
  const finish = () => ({ ...diagnostic, durationMs: Math.round(performance.now() - started) });
  let scope = 'page';
  const notify = (status = 'running', code) => publish?.({ status, code, diagnostic: finish(), wait, expect, scope });
  return {
    diagnostic,
    notify,
    setInput(state) {
      diagnostic.input = state;
      notify();
    },
    setRef(ref) {
      if (typeof ref === 'string' && /^e\d{1,20}$/.test(ref)) diagnostic.target.ref = ref;
    },
    setScope(native) { scope = native?.isChild ? 'frame' : 'page'; },
    finish,
  };
}

async function traceBatchPhase(trace, phase, work) {
  if (!trace) return work();
  const started = performance.now();
  const record = { phase, status: 'running' };
  trace.diagnostic.phases.push(record);
  trace.notify();
  try {
    const result = await work();
    record.status = 'ok';
    return result;
  } catch (error) {
    record.status = 'failed';
    record.code = batchFailureCode(error);
    if (error?.waitReason) record.reason = error.waitReason;
    throw error;
  } finally {
    record.durationMs = Math.round(performance.now() - started);
    trace.notify();
  }
}

module.exports = {
  batchFailureCode,
  createBatchTrace,
  traceBatchPhase,
};

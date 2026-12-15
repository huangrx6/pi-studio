'use strict';

const BATCH_ACTIONS = new Set(['click', 'hover', 'type', 'select', 'press', 'scroll', 'wait', 'viewport']);
const BATCH_REF_ACTIONS = new Set(['click', 'hover', 'type', 'select', 'press', 'scroll', 'wait']);
const ENABLED_TARGET_ACTIONS = new Set(['click', 'type', 'select', 'press']);
const OBSERVATION_FIELDS = ['selector', 'textIncludes', 'textGone', 'urlIncludes'];

function normalizeLocatorText(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

function normalizeBatchTarget(target) {
  const role = normalizeLocatorText(target?.role).toLowerCase();
  const name = normalizeLocatorText(target?.name);
  if (!role || !name) throw new Error('target 需要 role 和 name');
  if (target.within === undefined) return { role, name };
  const within = {
    role: normalizeLocatorText(target.within?.role).toLowerCase(),
    name: normalizeLocatorText(target.within?.name),
    textIncludes: normalizeLocatorText(target.within?.textIncludes),
    selector: typeof target.within?.selector === 'string' ? target.within.selector.trim() : '',
  };
  if (!Object.values(within).some(Boolean)) throw new Error('target.within 至少需要一个范围条件');
  return { role, name, within };
}

function normalizeBatchCondition(condition, label, { requiresCondition, defaultTimeoutMs }) {
  if (!condition || typeof condition !== 'object' || Array.isArray(condition)) throw new Error(`${label} 需要条件对象`);
  const checks = Object.fromEntries(OBSERVATION_FIELDS.map(field => [
    field, typeof condition[field] === 'string' ? condition[field].trim() : '',
  ]).filter(([, value]) => value));
  if (requiresCondition && Object.keys(checks).length === 0) {
    throw new Error(`${label} 至少需要 selector、textIncludes、textGone 或 urlIncludes 之一`);
  }
  const timeoutMs = condition.timeoutMs ?? defaultTimeoutMs;
  if (!Number.isFinite(timeoutMs) || timeoutMs < 100 || timeoutMs > 60_000) {
    throw new Error(`${label}.timeoutMs 必须在 100 到 60000 毫秒之间`);
  }
  return { checks, timeoutMs };
}

function validateBatchSteps(steps) {
  if (!Array.isArray(steps) || steps.length === 0) {
    throw new Error('browser_batch 需要非空的 steps 数组');
  }
  if (steps.length > 15) {
    throw new Error('browser_batch 单次最多执行 15 步');
  }
  return steps.map((step, index) => {
    if (!step || typeof step !== 'object') {
      throw new Error(`第 ${index + 1} 步参数无效`);
    }
    const action = String(step.action || '').trim().toLowerCase();
    if (!BATCH_ACTIONS.has(action)) {
      throw new Error(`第 ${index + 1} 步不支持的 action：${step.action}（支持 ${[...BATCH_ACTIONS].join('/')}）`);
    }
    const supported = { ...step, action };
    try {
      if (step.target !== undefined) {
        if (!BATCH_REF_ACTIONS.has(action) || step.ref || step.fields?.length || (action === 'scroll' && step.selector)) {
          throw new Error('target 只用于支持元素定位的步骤，且不能与其他定位参数一起使用');
        }
        supported.target = normalizeBatchTarget(step.target);
      }
      if (step.waitFor !== undefined) {
        supported.waitFor = normalizeBatchCondition(step.waitFor, 'waitFor', {
          requiresCondition: !supported.target && !step.ref, defaultTimeoutMs: 3_000,
        });
      }
      if (step.expect !== undefined) {
        supported.expect = normalizeBatchCondition(step.expect, 'expect', { requiresCondition: true, defaultTimeoutMs: 5_000 });
      }
    } catch (error) {
      throw new Error(`第 ${index + 1} 步参数无效：${error.message}`);
    }
    return supported;
  });
}

module.exports = {
  ENABLED_TARGET_ACTIONS,
  OBSERVATION_FIELDS,
  validateBatchSteps,
};

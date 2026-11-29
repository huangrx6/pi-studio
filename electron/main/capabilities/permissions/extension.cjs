const { getStudioDatabase } = require('../../core/studio-db.cjs');
const {
  MANUAL_PLAN_CONFIRM_TIMEOUT_MS,
  evaluateUnattendedScheduledGuard,
} = require('../../core/unattended-plan-guard.cjs');
const { requestPolicyConfirmation } = require('../../services/confirmations.cjs');
const {
  redactToolSecrets,
  resolveToolSecrets,
} = require('../../services/secret-vault.cjs');
const { createProtocol } = require('../subagents/index.cjs');
const {
  evaluateToolCall,
  rememberApproval,
} = require('./mode.cjs');

function activePlanRunForHook(sessionId, parentConversationId) {
  try {
    const db = getStudioDatabase();
    if (parentConversationId) {
      const parentRun = db.activePlanRunForConversation(String(parentConversationId));
      if (parentRun) return parentRun;
    }
    return db.activePlanRunForConversation(String(sessionId));
  } catch {
    return null;
  }
}

function stricterPermission(left, right) {
  const rank = { allow: 0, ask: 1, deny: 2 };
  return rank[right.decision] > rank[left.decision] ? right : left;
}

function createPermissionsExtension(durable) {
  const protocol = createProtocol(durable);
  return durable.defineExtension({
    name: 'studio-permissions',
    hooks: [
      durable.hook(durable.ToolTask, {
        async beforeTool(call, api, context) {
          const secrets = await resolveToolSecrets(call.arguments || {});
          const evaluatedCall = secrets.expanded
            ? { ...call, arguments: secrets.arguments }
            : call;
          const sessionId = String(api.conversationId);
          const child = await api.snapshot(protocol.ChildContext, api.conversationId, context);
          const childEvaluation = await evaluateToolCall({
            sessionId,
            call: evaluatedCall,
            ...(child?.workspace ? { cwd: child.workspace } : {}),
            ...(child?.permissionProfileId ? { profileId: child.permissionProfileId } : {}),
          });
          // A child may run in a subdirectory while its parent policy is keyed
          // to the owning workspace. Evaluate both frames: omitting cwd resolves
          // the parent conversation workspace, while the explicit child cwd
          // catches boundaries introduced by a narrower child directory.
          const parentEvaluations = child?.parentConversationId
            ? await Promise.all([
              evaluateToolCall({
                sessionId: String(child.parentConversationId),
                call: evaluatedCall,
              }),
              evaluateToolCall({
                sessionId: String(child.parentConversationId),
                call: evaluatedCall,
                ...(child.workspace ? { cwd: child.workspace } : {}),
              }),
            ])
            : [];
          const parentEvaluation = parentEvaluations.length
            ? parentEvaluations.reduce(stricterPermission)
            : undefined;
          const evaluation = parentEvaluation
            ? stricterPermission(childEvaluation, parentEvaluation)
            : childEvaluation;
          if (evaluation.decision === 'deny') {
            return {
              block: secrets.redact(
                `${evaluation.hardProtection?.title || '操作被权限策略拒绝'}：${evaluation.explanation}`,
              ),
            };
          }
          const activePlanRun = activePlanRunForHook(sessionId, child?.parentConversationId);
          if (activePlanRun?.trigger === 'scheduled') {
            const guarded = evaluateUnattendedScheduledGuard(evaluatedCall);
            if (guarded) {
              return { block: secrets.redact(guarded.block) };
            }
          }
          if (evaluation.decision === 'allow') return;
          const targetSessionId = child?.parentConversationId ? String(child.parentConversationId) : sessionId;
          if (activePlanRun?.trigger === 'scheduled') {
            const detail = evaluation.explanation || '当前权限策略未预先授权此操作';
            return {
              block: secrets.redact(
                `无人值守定时计划已自动拒绝需要人工确认的工具调用（${call.name}）：${detail}`,
              ),
            };
          }
          const confirmOptions = activePlanRun?.trigger === 'manual'
            ? { timeoutMs: MANUAL_PLAN_CONFIRM_TIMEOUT_MS }
            : undefined;
          const response = await requestPolicyConfirmation(secrets.redact({
            sessionId: targetSessionId,
            cwd: evaluation.cwd,
            tool: call.name,
            decision: evaluation.decision,
            explanation: evaluation.explanation,
            risk: evaluation.risk,
            rememberScopes: evaluation.rememberScopes,
            title: evaluation.risk?.title || '允许执行这个工具？',
            message: call.name === 'bash'
              ? `执行命令 · ${String(call.arguments?.command || '')}${secrets.expanded ? `\n\n使用凭据：${secrets.referenced.join('、')}` : ''}`
              : call.arguments?.path
                ? `${call.name} → ${String(call.arguments.path)}${secrets.expanded ? `\n\n使用凭据：${secrets.referenced.join('、')}` : ''}`
                : `${call.name}\n\n${JSON.stringify(call.arguments, null, 2).slice(0, 4_000)}${secrets.expanded ? `\n\n使用凭据：${secrets.referenced.join('、')}` : ''}`,
          }), context?.abortSignal, confirmOptions);
          if (!response.accepted) {
            return {
              block: response.timedOut
                ? '等待人工确认超时，已自动拒绝这次工具调用。'
                : '用户拒绝了这次工具调用。',
            };
          }
          if (response.remember) {
            try {
              rememberApproval({
                sessionId,
                cwd: evaluation.cwd,
                remember: response.remember,
                call,
                label: secrets.redact(`${call.name}：${evaluation.risk?.detail || '已批准'}`),
              });
            } catch (error) {
              // The tool was approved for this call. A failed convenience rule
              // must not turn the approved action into a denial.
              try {
                require('../../services/app-logger.cjs').getAppLogger().warn('permissions', 'permissions.approval_save_failed', 'Unable to remember tool approval', {
                  ctx: { sessionId: String(sessionId ?? '') },
                  err: error,
                });
              } catch { /* best effort */ }
            }
          }
          // Durable checkpoints hook arguments. Expansion belongs exclusively
          // to the execution wrapper, after that checkpoint has been written.
        },
        async afterTool(_call, result) {
          return redactToolSecrets(result);
        },
      }),
    ],
  });
}

module.exports = {
  createPermissionsExtension,
  stricterPermission,
};

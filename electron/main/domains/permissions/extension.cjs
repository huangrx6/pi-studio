const path = require('node:path');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const {
  MANUAL_PLAN_CONFIRM_TIMEOUT_MS,
  beginPlanActionAudit,
  checkPlanActionLock,
  completePlanActionAudit,
  evaluateUnattendedPlanPolicy,
  extractRedactedActionTarget,
  isAuditedExternalAction,
  recordBlockedPlanAction,
  validatePlanToolPathCall,
} = require('../plans/index.cjs');
const { requestPolicyConfirmation } = require('./confirmations.cjs');
const {
  redactToolSecrets,
  resolveToolSecrets,
} = require('../secrets/index.cjs');
const { createProtocol } = require('../subagents/index.cjs');
const { createLongTaskContract } = require('../coding/long-task/index.cjs');
const { mayHaveExternalEffect, findUncertainTool } = require('../tools/index.cjs');
const {
  evaluateToolCall,
  rememberApproval,
} = require('./mode.cjs');

async function reviewReason(durable, protocol, call, child, api, context) {
  if (!mayHaveExternalEffect(call.name)) return '';
  if (child?.reviewRequired) return '这项子任务收到了子智能体报告或监督回复，执行此操作需要你确认。';
  if (typeof api?.snapshot !== 'function') return '';
  const live = await api.snapshot(durable.LiveDoc, api.conversationId, context);
  const first = live?.run?.first || live?.run?.inputs?.[0];
  if (!first) return '';
  const registry = await api.snapshot(protocol.Subagents, api.conversationId, context);
  if (registry?.reviewTurnId === first) return '本轮已收到子智能体提供的材料，请核对此次操作。';
  const goal = await api.snapshot(createLongTaskContract(durable).LongTask, api.conversationId, context);
  if (goal?.status === 'active') {
    const tool = await findUncertainTool(api, first, context, goal);
    if (tool) return '恢复后无法确认先前的 ' + tool + ' 是否已执行，请核对实际结果。';
  }
  return '';
}

async function resolveActivePlanRun(db, api, protocol, context, initialChild) {
  if (!db || api?.conversationId === undefined || api?.conversationId === null) return null;
  try {
    const direct = db.activePlanRunForConversation(String(api.conversationId));
    if (direct) return direct;
    const visited = new Set([String(api.conversationId)]);
    let child = initialChild;
    if (child === undefined && typeof api.snapshot === 'function') {
      child = await api.snapshot(protocol.ChildContext, api.conversationId, context).catch(() => undefined);
    }
    let parentId = child?.parentConversationId;
    for (let depth = 0; parentId && depth < 16; depth += 1) {
      const key = String(parentId);
      if (visited.has(key)) break;
      visited.add(key);
      const found = db.activePlanRunForConversation(key);
      if (found) return found;
      if (typeof api.snapshot !== 'function') break;
      const nextChild = await api.snapshot(protocol.ChildContext, parentId, context).catch(() => undefined);
      parentId = nextChild?.parentConversationId;
    }
    return null;
  } catch {
    return null;
  }
}

function extractResultDetail(result) {
  const diagnostics = Array.isArray(result?.diagnostics) ? result.diagnostics : [];
  const diagMessages = diagnostics.map((item) => item?.message).filter(Boolean);
  if (diagMessages.length) return diagMessages.join('; ');
  if (result?.isError === true && Array.isArray(result?.output)) {
    const text = result.output
      .filter((item) => item?.type === 'text' && typeof item.text === 'string')
      .map((item) => item.text)
      .join('\n')
      .trim();
    if (text) return text;
  }
  return '';
}

function stricterPermission(left, right) {
  const rank = { allow: 0, ask: 1, deny: 2 };
  return rank[right.decision] > rank[left.decision] ? right : left;
}

function createPermissionsExtension(durable, { getDatabase = getStudioDatabase } = {}) {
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
          let db = null;
          try { db = getDatabase(); }
          catch { db = null; }
          const activePlanRun = await resolveActivePlanRun(db, api, protocol, context, child);
          const runContext = activePlanRun && db?.getPlanRunExecutionContext
            ? db.getPlanRunExecutionContext(activePlanRun.id)
            : null;
          const frozenSnapshot = runContext?.configSnapshot && typeof runContext.configSnapshot === 'object'
            ? runContext.configSnapshot
            : (runContext
                ? {
                    projectCwd: runContext.projectCwd ?? null,
                    workdir: runContext.workdir || '',
                    outputDir: runContext.outputDir || '',
                    readRoots: [],
                    permissionPolicy: { mode: 'safe' },
                  }
                : null);
          const effectiveOutputDir = runContext?.outputDir
            || (runContext?.runDir ? path.join(runContext.runDir, 'files') : '');
          const auditInfo = activePlanRun ? isAuditedExternalAction(evaluatedCall) : { audited: false, category: 'local_read', summary: '' };
          const redactedSummary = auditInfo.audited ? secrets.redact(auditInfo.summary) : '';
          const redactedTarget = activePlanRun
            ? secrets.redact(extractRedactedActionTarget(evaluatedCall, {
                workdir: frozenSnapshot?.workdir || '',
                outputDir: effectiveOutputDir,
              }))
            : '';

          const blockAndAudit = (message, { skipRecord = false, recordPolicyBlock = false } = {}) => {
            const redacted = secrets.redact(message);
            if (!skipRecord && db && activePlanRun && (auditInfo.audited || recordPolicyBlock)) {
              recordBlockedPlanAction(db, {
                runId: activePlanRun.id,
                conversationId: sessionId,
                toolCallId: call.id,
                toolName: call.name,
                category: auditInfo.category || 'unknown',
                target: redactedTarget,
                summary: redactedSummary || secrets.redact(`${call.name} [${auditInfo.category || 'blocked'}]`),
                detail: redacted,
              });
            }
            return { block: redacted };
          };

          // Hard invariant: once a run is locked for review, has an unknown action,
          // or retries a previously audited toolCallId (Breakpoint A), immediately
          // block any external action across parent and all nested subagent levels.
          if (db && activePlanRun && auditInfo.audited) {
            const lock = checkPlanActionLock(db, {
              runId: activePlanRun.id,
              toolCallId: call.id,
            });
            if (lock.blocked) {
              return blockAndAudit(lock.message, {
                skipRecord: lock.reason === 'duplicate_tool_call_id',
              });
            }
          }

          const childEvaluation = await evaluateToolCall({
            sessionId,
            call: evaluatedCall,
            ...(child?.workspace ? { cwd: child.workspace } : {}),
            ...(child?.permissionProfileId ? { profileId: child.permissionProfileId } : {}),
          });
          // Primary Weave agents also have a role policy in ChildContext,
          // even though they have a Studio conversation row.
          const parentChild = child?.parentConversationId
            ? await api.snapshot(protocol.ChildContext, child.parentConversationId, context)
            : undefined;
          const parentWorkspace = child?.parentConversationId
            ? db?.getConversation(String(child.parentConversationId))?.workspace || parentChild?.workspace
            : '';
          // A child may run in a subdirectory while its parent policy is keyed
          // to the owning workspace. Evaluate both frames: omitting cwd resolves
          // the parent conversation workspace, while the explicit child cwd
          // catches boundaries introduced by a narrower child directory.
          const parentEvaluations = child?.parentConversationId
            ? await Promise.all([
              evaluateToolCall({
                sessionId: String(child.parentConversationId),
                ...(parentChild?.permissionProfileId ? { profileId: parentChild.permissionProfileId } : {}),
                call: evaluatedCall,
                ...(parentWorkspace ? { cwd: parentWorkspace } : {}),
              }),
              evaluateToolCall({
                sessionId: String(child.parentConversationId),
                ...(parentChild?.permissionProfileId ? { profileId: parentChild.permissionProfileId } : {}),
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
            return blockAndAudit(
              `${evaluation.hardProtection?.title || '操作被权限策略拒绝'}：${evaluation.explanation}`,
              { recordPolicyBlock: true },
            );
          }
          if (activePlanRun?.trigger === 'scheduled') {
            const availableTools = typeof api?.agent === 'function'
              ? await api.agent(context).then((agent) => agent?.tools || []).catch(() => [])
              : [];
            const verdict = evaluateUnattendedPlanPolicy({
              call: evaluatedCall,
              configSnapshot: frozenSnapshot || { permissionPolicy: { mode: 'safe' } },
              effectiveOutputDir,
              availableTools,
            });
            if (!verdict.allowed) {
              return blockAndAudit(verdict.block, { recordPolicyBlock: true });
            }
            const pathBlocked = validatePlanToolPathCall(evaluatedCall, {
              configSnapshot: frozenSnapshot || { permissionPolicy: { mode: 'safe' } },
              effectiveOutputDir,
            });
            if (pathBlocked) {
              return blockAndAudit(pathBlocked.block, { recordPolicyBlock: true });
            }
          }
          const reason = await reviewReason(durable, protocol, call, child, api, context)
            || (secrets.expanded ? '工具将收到密钥原文，请核对用途和接收方。' : '');
          if (reason || evaluation.decision !== 'allow') {
            const targetSessionId = child?.parentConversationId ? String(child.parentConversationId) : sessionId;
            if (activePlanRun?.trigger === 'scheduled') {
              const detail = reason || evaluation.explanation || '当前权限策略未预先授权此操作';
              return blockAndAudit(
                `无人值守定时计划已自动拒绝需要人工确认的工具调用（${call.name}）：${detail}`,
                { recordPolicyBlock: true },
              );
            }
            const confirmOptions = activePlanRun?.trigger === 'manual'
              ? { timeoutMs: MANUAL_PLAN_CONFIRM_TIMEOUT_MS }
              : undefined;
            const response = await requestPolicyConfirmation(secrets.redact({
              sessionId: targetSessionId,
              cwd: evaluation.cwd,
              tool: call.name,
              decision: reason ? 'ask' : evaluation.decision,
              explanation: reason || evaluation.explanation,
              risk: evaluation.risk,
              rememberScopes: reason ? [] : evaluation.rememberScopes,
              title: evaluation.risk?.title || '允许执行这个工具？',
              message: call.name === 'bash'
                ? `执行命令 · ${String(call.arguments?.command || '')}${secrets.expanded ? `\n\n使用凭据：${secrets.referenced.join('、')}` : ''}`
                : call.arguments?.path
                  ? `${call.name} → ${String(call.arguments.path)}${secrets.expanded ? `\n\n使用凭据：${secrets.referenced.join('、')}` : ''}`
                  : `${call.name}\n\n${JSON.stringify(call.arguments, null, 2).slice(0, 4_000)}${secrets.expanded ? `\n\n使用凭据：${secrets.referenced.join('、')}` : ''}`,
            }), context?.abortSignal, confirmOptions);
            if (!response.accepted) {
              return blockAndAudit(
                response.timedOut
                  ? '等待人工确认超时，已自动拒绝这次工具调用。'
                  : '用户拒绝了这次工具调用。',
              );
            }
            if (!reason && response.remember) {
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
                  require('../logs/index.cjs').getAppLogger().warn('permissions', 'permissions.approval_save_failed', 'Unable to remember tool approval', {
                    ctx: { sessionId: String(sessionId ?? '') },
                    err: error,
                  });
                } catch { /* best effort */ }
              }
            }
          }

          // Two-phase audit Phase 1: commit `pending` synchronously to SQLite
          // before Durable commits `intent` and executes the tool.
          if (db && activePlanRun && auditInfo.audited) {
            const started = beginPlanActionAudit(db, {
              runId: activePlanRun.id,
              conversationId: sessionId,
              toolCallId: call.id,
              toolName: call.name,
              category: auditInfo.category,
              target: redactedTarget,
              summary: redactedSummary,
            });
            if (started.blocked) {
              return blockAndAudit(started.message, {
                skipRecord: started.reason === 'duplicate_tool_call_id',
              });
            }
          }
          // Durable checkpoints hook arguments. Expansion belongs exclusively
          // to the execution wrapper, after that checkpoint has been written.
        },
        async afterTool(call, result, api, context) {
          const redacted = await redactToolSecrets(result);
          if (api?.conversationId !== undefined && api?.conversationId !== null) {
            let db = null;
            try { db = getDatabase(); }
            catch { db = null; }
            if (db) {
              const auditInfo = isAuditedExternalAction(call);
              if (auditInfo.audited) {
                const activePlanRun = await resolveActivePlanRun(db, api, protocol, context);
                if (activePlanRun) {
                  const diagnostics = Array.isArray(redacted?.diagnostics) ? redacted.diagnostics : [];
                  const codes = new Set(diagnostics.map((item) => item?.code).filter(Boolean));
                  const summary = await redactToolSecrets(auditInfo.summary);
                  const detail = await redactToolSecrets(extractResultDetail(redacted));
                  const runCtx = db?.getPlanRunExecutionContext?.(activePlanRun.id) || null;
                  const target = await redactToolSecrets(extractRedactedActionTarget(call, {
                    workdir: runCtx?.workdir || '',
                    outputDir: runCtx?.outputDir || (runCtx?.runDir ? path.join(runCtx.runDir, 'files') : ''),
                  }));
                  if (
                    codes.has('blocked')
                    || codes.has('invalid_arguments')
                    || codes.has('tool_unavailable')
                    || codes.has('abandoned')
                  ) {
                    recordBlockedPlanAction(db, {
                      runId: activePlanRun.id,
                      conversationId: String(api.conversationId),
                      toolCallId: call.id,
                      toolName: call.name,
                      category: auditInfo.category,
                      target,
                      summary,
                      detail,
                    });
                  } else if (codes.has('interrupted') || codes.has('restart_limit')) {
                    completePlanActionAudit(db, {
                      runId: activePlanRun.id,
                      conversationId: String(api.conversationId),
                      toolCallId: call.id,
                      toolName: call.name,
                      category: auditInfo.category,
                      target,
                      summary,
                      interrupted: true,
                      detail,
                    });
                  } else if (codes.has('aborted')) {
                    completePlanActionAudit(db, {
                      runId: activePlanRun.id,
                      conversationId: String(api.conversationId),
                      toolCallId: call.id,
                      toolName: call.name,
                      category: auditInfo.category,
                      target,
                      summary,
                      status: 'unknown',
                      detail: detail || '外部动作在执行中被中止，结果未知，需人工核对',
                    });
                  } else {
                    completePlanActionAudit(db, {
                      runId: activePlanRun.id,
                      conversationId: String(api.conversationId),
                      toolCallId: call.id,
                      toolName: call.name,
                      category: auditInfo.category,
                      target,
                      summary,
                      status: redacted?.isError === true ? 'failed' : 'succeeded',
                      detail,
                    });
                  }
                }
              }
            }
          }
          return redacted;
        },
      }),
    ],
  });
}

module.exports = {
  createPermissionsExtension,
  stricterPermission,
};

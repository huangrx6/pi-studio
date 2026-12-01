/**
 * Remote Approval Risk Classifier & Atomic Multi-Client Bridge (Section 10.2).
 *
 * Enforces strict risk-category boundaries:
 * - `read_only`: remotely approvable when device has `approve` scope.
 * - `workspace_edit`: remotely approvable ONLY when device has `approve` scope
 *   AND desktop explicitly opted in (`allowWorkspaceEditApprove === true`).
 * - `shell`, `network`, `outside_workspace`, `credential`, `mode_change`:
 *   PERMANENTLY FORBIDDEN from remote approval (desktop-only).
 * - Never grants `always` / `remember` rules from remote; only `allow_once` | `deny`.
 */

const path = require('node:path');

const READ_ONLY_TOOLS = new Set([
  'read',
  'ls',
  'find',
  'grep',
  'glob',
  'search',
  'view',
  'outline',
  'git_status',
  'git_diff',
  'git_log',
]);

const WORKSPACE_EDIT_TOOLS = new Set(['write', 'edit', 'patch', 'apply_patch', 'multi_edit']);
const SHELL_TOOLS = new Set(['bash', 'shell', 'exec', 'terminal', 'run_command']);
const NETWORK_TOOLS = new Set(['web_fetch', 'web_search', 'fetch', 'http', 'browser', 'browser_act']);

const CREDENTIAL_PATH_RE = /(?:^|[/\\])(?:\.ssh|\.aws|\.gnupg|\.npmrc|\.netrc|\.env(?:\.[^/\\]+)?|id_rsa|id_ed25519|credentials|secrets?\.json|auth\.json|keychain)(?:$|[/\\])/i;

function extractToolName(confirmation) {
  if (typeof confirmation?.tool === 'string') return confirmation.tool.trim();
  if (confirmation?.tool && typeof confirmation.tool.name === 'string') {
    return confirmation.tool.name.trim();
  }
  return '';
}

function extractTargetDetail(confirmation) {
  const args = confirmation?.tool?.arguments && typeof confirmation.tool.arguments === 'object'
    ? confirmation.tool.arguments
    : {};
  if (typeof args.command === 'string' && args.command.trim()) return args.command;
  if (typeof args.path === 'string' && args.path.trim()) return args.path;
  if (typeof args.url === 'string' && args.url.trim()) return args.url;
  if (typeof confirmation?.risk?.detail === 'string' && confirmation.risk.detail.trim()) {
    return confirmation.risk.detail;
  }
  return String(confirmation?.message || '');
}

function isOutsideWorkspace(targetPath, cwd) {
  if (!targetPath || !cwd) return true;
  try {
    const resolvedCwd = path.resolve(cwd);
    const resolvedTarget = path.isAbsolute(targetPath)
      ? path.resolve(targetPath)
      : path.resolve(resolvedCwd, targetPath);
    const rel = path.relative(resolvedCwd, resolvedTarget);
    return rel.startsWith('..') || path.isAbsolute(rel);
  } catch {
    return true;
  }
}

/**
 * Classifies a pending policy confirmation into one of the Section 10.2 risk categories.
 */
function classifyConfirmationRisk(confirmation) {
  const toolName = extractToolName(confirmation).toLowerCase();
  const detail = extractTargetDetail(confirmation);

  if (confirmation?.kind === 'mode_change' || toolName.includes('permission') || toolName.includes('mode')) {
    return 'mode_change';
  }
  if (CREDENTIAL_PATH_RE.test(detail) || toolName.includes('secret') || toolName.includes('credential')) {
    return 'credential';
  }
  if (SHELL_TOOLS.has(toolName) || confirmation?.risk?.level === 'high') {
    return 'shell';
  }
  if (NETWORK_TOOLS.has(toolName) || toolName.startsWith('mcp__') || toolName.startsWith('browser')) {
    return 'network';
  }
  if (WORKSPACE_EDIT_TOOLS.has(toolName)) {
    const targetPath = confirmation?.tool?.arguments?.path || confirmation?.risk?.detail || '';
    if (isOutsideWorkspace(targetPath, confirmation?.cwd)) {
      return 'outside_workspace';
    }
    return 'workspace_edit';
  }
  if (READ_ONLY_TOOLS.has(toolName)) {
    const targetPath = confirmation?.tool?.arguments?.path || '';
    if (targetPath && CREDENTIAL_PATH_RE.test(targetPath)) {
      return 'credential';
    }
    if (targetPath && confirmation?.cwd && isOutsideWorkspace(targetPath, confirmation.cwd)) {
      return 'outside_workspace';
    }
    return 'read_only';
  }
  // Fail-closed: unknown tools are treated as high-risk desktop-only (`shell`).
  return 'shell';
}

function canDeviceApproveCategory(device, category) {
  if (!device || !Array.isArray(device.scopes) || !device.scopes.includes('approve')) {
    return false;
  }
  if (category === 'read_only') return true;
  if (category === 'workspace_edit') return Boolean(device.allowWorkspaceEditApprove);
  return false;
}

function toRemoteApprovalDto(confirmation, device = null) {
  const category = classifyConfirmationRisk(confirmation);
  const remoteApprovable = device ? canDeviceApproveCategory(device, category) : false;
  const toolName = extractToolName(confirmation);
  const detail = extractTargetDetail(confirmation);
  return {
    requestId: confirmation.id,
    convId: confirmation.sessionId || '',
    cwd: confirmation.cwd || '',
    toolName,
    title: confirmation.title || confirmation.risk?.title || toolName || '工具权限确认',
    detail, // Full untruncated command or path per Section 10.2
    explanation: confirmation.explanation || confirmation.message || '',
    category,
    remoteApprovable,
    desktopOnlyReason: remoteApprovable
      ? ''
      : category === 'workspace_edit'
        ? '需在桌面端为该设备开启「允许远程审批工作区写入」'
        : category === 'read_only'
          ? '该设备未开启远程审批（approve）权限'
          : '高危操作仅允许在桌面端确认',
  };
}

function createApprovalBridge({ confirmations } = {}) {
  const conf = confirmations || require('../permissions/confirmations.cjs');

  function listForDevice(device) {
    const pending = conf.listPendingConfirmations();
    return pending.map((c) => toRemoteApprovalDto(c, device));
  }

  function respondForDevice(device, { requestId, decision }) {
    if (decision !== 'allow_once' && decision !== 'deny') {
      return { ok: false, code: 'invalid_params', message: 'decision must be allow_once or deny' };
    }
    const pending = conf.listPendingConfirmations();
    const target = pending.find((c) => c.id === requestId);
    if (!target) {
      return { ok: false, code: 'conflict', message: 'Approval request already resolved or expired' };
    }
    const category = classifyConfirmationRisk(target);
    if (!canDeviceApproveCategory(device, category)) {
      return {
        ok: false,
        code: 'scope_denied',
        message: `Category "${category}" cannot be approved remotely by this device`,
      };
    }
    const res = conf.resolveConfirmation(requestId, {
      accepted: decision === 'allow_once',
      source: 'remote',
      deviceId: device.id,
    });
    if (!res.resolved) {
      return { ok: false, code: 'conflict', message: 'Approval request already resolved by another client' };
    }
    return {
      ok: true,
      result: {
        requestId,
        decision,
        category,
        resolvedBy: 'remote',
      },
    };
  }

  function subscribe(onEvent) {
    return conf.subscribeConfirmations((evt) => {
      if (evt.type === 'requested' && evt.confirmation) {
        onEvent({
          type: 'permission.requested',
          confirmation: evt.confirmation,
          category: classifyConfirmationRisk(evt.confirmation),
        });
      } else if (evt.type === 'resolved') {
        onEvent({
          type: 'permission.resolved',
          requestId: evt.id,
          convId: evt.sessionId || '',
          accepted: Boolean(evt.accepted),
          source: evt.source || 'desktop',
        });
      }
    });
  }

  return {
    listForDevice,
    respondForDevice,
    subscribe,
    toRemoteApprovalDto,
    classifyConfirmationRisk,
    canDeviceApproveCategory,
  };
}

module.exports = {
  classifyConfirmationRisk,
  canDeviceApproveCategory,
  toRemoteApprovalDto,
  createApprovalBridge,
};

export const PROTOCOL_VERSION = 1;
export const RELAY_SUBPROTOCOL = 'pi-relay.v1';

export const REMOTE_SCOPES = Object.freeze(['read', 'write', 'approve', 'control']);
export const DEFAULT_DEVICE_SCOPES = Object.freeze(['read', 'write']);

export const RISK_CATEGORIES = Object.freeze([
  'read_only',
  'workspace_edit',
  'shell',
  'network',
  'outside_workspace',
  'credential',
  'mode_change',
]);

export const NEVER_REMOTE_APPROVABLE_RISKS = Object.freeze([
  'shell',
  'network',
  'outside_workspace',
  'credential',
  'mode_change',
]);

export const REMOTE_ERROR_CODES = Object.freeze({
  UNAUTHORIZED: 'unauthorized',
  SCOPE_DENIED: 'scope_denied',
  NOT_FOUND: 'not_found',
  CONFLICT: 'conflict',
  BUSY: 'busy',
  INVALID_PARAMS: 'invalid_params',
  UNSUPPORTED_METHOD: 'unsupported_method',
  RATE_LIMITED: 'rate_limited',
  HOST_BUSY: 'host_busy',
  SNAPSHOT_REQUIRED: 'snapshot_required',
  INTERNAL: 'internal',
});

export const RELAY_CLOSE_CODES = Object.freeze({
  REPLACED: 4001,
  REVOKED: 4002,
});

export * from './bytes.js';
export * from './sanitize.js';
export * from './noise.js';
export * from './framing.js';
export * from './pairing.js';

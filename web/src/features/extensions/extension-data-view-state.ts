import type { ExtensionDataViewSnapshot } from '../../types/extension-types';

export type OwnedExtensionDataViewSnapshot = Readonly<{
  subscriptionId: string;
  snapshot: ExtensionDataViewSnapshot;
}>;

export function extensionDataViewRequestKey(
  sourceId: string,
  cwd?: string,
  sessionId?: string,
  modelRef?: string,
): string {
  return JSON.stringify([sourceId, cwd ?? null, sessionId ?? null, modelRef ?? null]);
}

export function acceptsExtensionDataViewSnapshot(
  current: OwnedExtensionDataViewSnapshot | null,
  subscriptionId: string,
  next: ExtensionDataViewSnapshot,
): boolean {
  if (!current || current.subscriptionId !== subscriptionId) return true;
  return current.snapshot.revision <= next.revision;
}

export const EXTENSION_DATA_VIEW_RETRY_DELAYS_MS = [400, 1200, 3000] as const;

function extractErrorMessage(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object' && 'message' in error) {
    return String(error.message || '');
  }
  return String(error || '');
}

export function isClosedExtensionViewInvokeError(error: unknown): boolean {
  const code = error && typeof error === 'object' && 'code' in error
    ? String((error as { code?: unknown }).code || '')
    : '';
  if (code === 'DATA_VIEW_CLOSED' || code === 'DATA_VIEW_CANCELLED') return true;
  const message = extractErrorMessage(error);
  return /DATA_VIEW_CLOSED|DATA_VIEW_CANCELLED|插件视图连接已失效|实时数据视图已关闭/i.test(message);
}

export function isTransientExtensionDataViewError(error: unknown): boolean {
  const message = extractErrorMessage(error);
  if (/未声明\s*ui\.data\s*权限|不能为空|无效/.test(message)) return false;
  return /实时数据源不存在或所属扩展不可用|实时数据源当前不可用|实时数据视图已关闭|插件视图连接已失效|DATA_SOURCE_FORBIDDEN|DATA_SOURCE_UNAVAILABLE|DATA_VIEW_CANCELLED|DATA_VIEW_CLOSED|超时|timeout|timed\s*out/i.test(message);
}

export function nextExtensionDataViewRetryDelay(error: unknown, autoRetries: number): number | null {
  if (autoRetries < 0 || autoRetries >= EXTENSION_DATA_VIEW_RETRY_DELAYS_MS.length) return null;
  if (!isTransientExtensionDataViewError(error)) return null;
  return EXTENSION_DATA_VIEW_RETRY_DELAYS_MS[autoRetries];
}

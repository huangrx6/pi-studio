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

export function isTransientExtensionDataViewError(error: unknown): boolean {
  const message = typeof error === 'string'
    ? error
    : error instanceof Error
      ? error.message
      : error && typeof error === 'object' && 'message' in error
        ? String(error.message || '')
        : String(error || '');
  if (/未声明\s*ui\.data\s*权限|不能为空|无效/.test(message)) return false;
  return /实时数据源不存在或所属扩展不可用|实时数据源当前不可用|实时数据视图已关闭|DATA_SOURCE_FORBIDDEN|DATA_SOURCE_UNAVAILABLE|DATA_VIEW_CANCELLED|超时|timeout|timed\s*out/i.test(message);
}

export function nextExtensionDataViewRetryDelay(error: unknown, autoRetries: number): number | null {
  if (autoRetries < 0 || autoRetries >= EXTENSION_DATA_VIEW_RETRY_DELAYS_MS.length) return null;
  if (!isTransientExtensionDataViewError(error)) return null;
  return EXTENSION_DATA_VIEW_RETRY_DELAYS_MS[autoRetries];
}

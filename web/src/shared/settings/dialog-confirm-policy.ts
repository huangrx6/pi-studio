export type SettingsDialogSaveConfirmOptions = {
  title?: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
};

export type SettingsDialogDiscardConfirmOptions = {
  title?: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
};

const SAVE_ACTION_RE = /(保存|创建|添加|更新|应用|修改|提交)/u;
const ALREADY_CONFIRM_ACTION_RE = /^(确认|删除|移除|卸载|中止|回滚|解除|信任|放弃|丢弃|使用此模板|安装)/u;

/**
 * Determines whether a SettingsDialog submit action represents a configuration
 * save/modify write that should ask for secondary confirmation by default.
 * Confirmation/preview dialogs (e.g., "删除…？", "确认强推") opt out automatically.
 */
export function shouldConfirmSettingsSave(
  title: string,
  action: string,
  override?: boolean | SettingsDialogSaveConfirmOptions,
): boolean {
  if (override === false) return false;
  if (override === true || (override && typeof override === 'object')) return true;
  const cleanTitle = (title || '').trim();
  const cleanAction = (action || '').trim();
  if (!cleanAction) return false;
  if (cleanTitle.endsWith('？') || cleanTitle.endsWith('?')) return false;
  if (ALREADY_CONFIRM_ACTION_RE.test(cleanAction)) return false;
  return SAVE_ACTION_RE.test(cleanAction);
}

export function buildSaveConfirmCopy(
  title: string,
  action: string,
  override?: boolean | SettingsDialogSaveConfirmOptions,
): { title: string; description: string; confirmLabel: string; cancelLabel: string } {
  const custom = override && typeof override === 'object' ? override : undefined;
  const cleanAction = (action || '保存').trim();
  const cleanTitle = (title || '当前配置').trim();
  return {
    title: custom?.title || `确认${cleanAction}？`,
    description: custom?.description || `确认后将应用「${cleanTitle}」中的最新配置。`,
    confirmLabel: custom?.confirmLabel || `确认${cleanAction}`,
    cancelLabel: custom?.cancelLabel || '返回修改',
  };
}

export function buildDiscardConfirmCopy(
  title: string,
  override?: boolean | SettingsDialogDiscardConfirmOptions,
): { title: string; description: string; confirmLabel: string; cancelLabel: string } {
  const custom = override && typeof override === 'object' ? override : undefined;
  const cleanTitle = (title || '当前面板').trim();
  return {
    title: custom?.title || `放弃对「${cleanTitle}」的修改？`,
    description: custom?.description || '关闭后，当前尚未保存的更改将会丢失。',
    confirmLabel: custom?.confirmLabel || '放弃修改',
    cancelLabel: custom?.cancelLabel || '继续编辑',
  };
}

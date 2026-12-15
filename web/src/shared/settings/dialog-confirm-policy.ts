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

// The caller knows the impact of the operation. Localized button labels are not a risk signal.
export function shouldConfirmSettingsSave(
  _title: string,
  _action: string,
  override?: boolean | SettingsDialogSaveConfirmOptions,
): boolean {
  return override === true || (!!override && typeof override === 'object');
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

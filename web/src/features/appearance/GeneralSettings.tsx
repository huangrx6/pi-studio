import { PreferenceGroup } from '../../shared/settings/PreferenceGroup';
import { desktopPlatform } from '../../shared/lib/desktop-platform';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import { Select } from '../../shared/ui/Select';
import { useToast } from '../../shared/ui/Toast';
import { TOAST_POSITIONS, type Preferences, type ToastPosition } from '../../shared/lib/preferences';
import { ConversationTitleSettings } from './ConversationTitleSettings';
import { SegmentedOptions, SettingRow, type AppearanceSettingsProps } from './appearance-controls';
import './styles/general-settings.css';

const STEP_DISPLAY_OPTIONS = [
  { value: 'compact', label: '精简' },
  { value: 'standard', label: '标准' },
  { value: 'detailed', label: '详细' },
] as const;

const INSPECTOR_DEFAULT_OPTIONS = [
  { value: 'hidden', label: '隐藏' },
  { value: 'compact', label: '收起' },
  { value: 'expanded', label: '展开' },
] as const;

/** Preference persistence and native tray operations remain owned by App. */
export function GeneralSettings({
  preferences,
  onChange,
  menuBar,
  menuBarBusy,
  onMenuBarChange,
  models,
}: Pick<
  AppearanceSettingsProps,
  'preferences' | 'onChange' | 'menuBar' | 'menuBarBusy' | 'onMenuBarChange' | 'models'
>) {
  const toast = useToast();
  const windows = desktopPlatform() === 'win32';
  const trayLabel = windows ? '系统托盘图标' : '菜单栏图标';
  const stepDisplay = STEP_DISPLAY_OPTIONS.find(option => option.value === preferences.stepDisplay)?.label ?? '标准';
  const inspectorDefaultLabel = INSPECTOR_DEFAULT_OPTIONS.find(option => option.value === preferences.inspectorDefaultMode)?.label ?? '收起';
  const toastPositionLabel = TOAST_POSITIONS.find(option => option.id === preferences.toastPosition)?.label ?? '右下角';

  function handleToastPositionChange(next: ToastPosition) {
    onChange('toastPosition', next);
    const label = TOAST_POSITIONS.find(option => option.id === next)?.label ?? next;
    toast.info(`提示位置已设为${label}`);
  }

  return <div className="settings-preference-page general-settings-page">
    <SettingsPageHeader
      className="general-page-header"
      iconPosition="end"
      iconName="general"
      title="通用"
      meta="对话展示、自动命名与桌面驻留。"
    />
    <div className="settings-preference-groups general-settings">
      <PreferenceGroup title="对话展示" summary={`${stepDisplay}步骤 · 进展默认${inspectorDefaultLabel} · ${preferences.showCodeView ? '显示代码视图' : '隐藏代码视图'}`} defaultOpen>
        <SettingRow label="工作步骤">
          <SegmentedOptions
            label="工作步骤展示"
            value={preferences.stepDisplay}
            onChange={(value) => onChange('stepDisplay', value)}
            options={STEP_DISPLAY_OPTIONS}
          />
        </SettingRow>
        <SettingRow label="步骤收起">
          <Select
            label="工作步骤收起时机"
            value={preferences.stepCollapse}
            onChange={(value) => onChange('stepCollapse', value as Preferences['stepCollapse'])}
            options={[
              { value: 'after-answer', label: '回答结束后' },
              { value: 'keep-open', label: '保持展开' },
              { value: 'manual', label: '手动控制' },
            ]}
          />
        </SettingRow>
        <SettingRow label="会话进展浮卡" description="打开会话时右上角进展浮卡的默认状态">
          <SegmentedOptions
            label="会话进展浮卡默认状态"
            value={preferences.inspectorDefaultMode}
            onChange={(value) => onChange('inspectorDefaultMode', value)}
            options={INSPECTOR_DEFAULT_OPTIONS}
          />
        </SettingRow>
        <SettingRow label="代码工作视图" description="展示本轮文件变更差异">
          <button
            type="button"
            className={`switch ${preferences.showCodeView ? 'is-on' : ''}`}
            role="switch"
            aria-checked={preferences.showCodeView}
            aria-label="显示代码工作视图"
            title={preferences.showCodeView ? '隐藏本轮代码差异' : '显示本轮代码差异'}
            onClick={() => onChange('showCodeView', !preferences.showCodeView)}
          >
            <span />
          </button>
        </SettingRow>
      </PreferenceGroup>

      <ConversationTitleSettings models={models} />

      <PreferenceGroup
        title="桌面与提示"
        summary={`${toastPositionLabel}提示 · ${menuBar.available ? `${trayLabel}${menuBar.enabled ? '已开启' : '已关闭'}` : '托盘不可用'}`}
        defaultOpen
      >
        <SettingRow label="消息提示位置" description="错误、保存与状态通知在窗口中的停靠方向">
          <SegmentedOptions
            label="消息提示位置"
            value={preferences.toastPosition}
            onChange={(value) => handleToastPositionChange(value)}
            options={TOAST_POSITIONS.map((item) => ({ value: item.id, label: item.label }))}
          />
        </SettingRow>
        <SettingRow
          label={trayLabel}
          description={windows ? '开启后，关闭主窗口会收起到托盘，后台任务可继续运行。' : '在菜单栏显示 Studio 图标，便于快速回到会话。'}
        >
          <button
            type="button"
            className={`switch ${menuBar.enabled ? 'is-on' : ''}`}
            role="switch"
            aria-checked={menuBar.enabled}
            disabled={!menuBar.available || menuBarBusy}
            aria-label={`${menuBar.enabled ? '隐藏' : '显示'}${trayLabel}`}
            title={menuBar.available ? undefined : `当前平台不支持${trayLabel}`}
            onClick={() => onMenuBarChange(!menuBar.enabled)}
          >
            <span />
          </button>
        </SettingRow>
      </PreferenceGroup>
    </div>
  </div>;
}

import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react';
import { InfoHint } from '../../shared/ui/InfoHint';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import type { PluginWorkspaceSection } from '../../shell/layout/app-shell-config';
import './styles/plugin-workspace.css';

const SECTIONS: ReadonlyArray<{
  value: PluginWorkspaceSection;
  title: string;
  description: string;
  hint?: string;
}> = [
  { value: 'plugins', title: '插件', description: '安装与管理插件包。' },
  { value: 'mcp', title: 'MCP 服务器', description: '连接外部工具服务。',
    hint: '打开服务器详情可启停单个方法，默认按需发现。' },
  { value: 'skills', title: '技能', description: '管理已安装技能与技能源。',
    hint: '项目技能需信任后生效，目录变化后需重新信任。' },
  { value: 'extensions', title: '扩展', description: '管理已安装与内置能力扩展。',
    hint: '全局扩展默认信任，项目扩展需手动信任后加载。' },
];

export function PluginWorkspaceHeader({
  section,
  actions,
  actionsRef,
}: {
  section: PluginWorkspaceSection;
  actions?: ReactNode;
  actionsRef?: Ref<HTMLDivElement>;
}) {
  const { title, description, hint } = SECTIONS.find(item => item.value === section) ?? SECTIONS[0];
  return (
    <SettingsPageHeader
      className="hub-page-header"
      title={title}
      meta={<><span>{description}</span>{hint && <InfoHint label={hint} />}</>}
      actions={(actions || actionsRef) ? (
        <div ref={actionsRef} className="plugin-workspace-actions" role="group" aria-label={`${title}操作`}>
          {actions}
        </div>
      ) : undefined}
    />
  );
}

export function PluginWorkspaceAction({ label, ariaLabel = label, icon, primary, ...buttonProps }: {
  label: string;
  ariaLabel?: string;
  icon: ReactNode;
  primary?: boolean;
} & Pick<ButtonHTMLAttributes<HTMLButtonElement>, 'disabled' | 'onClick' | 'aria-haspopup' | 'aria-expanded'>) {
  return <button type="button" className={primary ? 'settings-add-button' : 'settings-outline'}
    title={ariaLabel} aria-label={ariaLabel} {...buttonProps}>
    {icon}<span>{label}</span>
  </button>;
}

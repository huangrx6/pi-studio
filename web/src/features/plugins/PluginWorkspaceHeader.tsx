import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react';
import { InfoHint } from '../../shared/ui/InfoHint';
import { CapabilityHeader } from '../../shared/ui/CapabilityHeader';
import type { PluginWorkspaceSection } from '../../shell/layout/app-shell-config';
import './styles/plugin-workspace.css';

const PLUGIN_SECTION_META: Record<
  PluginWorkspaceSection,
  { title: string; description: string; splitLabel?: string; hint?: string }
> = {
  plugins: {
    title: '插件目录',
    description: '查找、安装和更新插件。',
  },
  mcp: {
    title: 'MCP 工具',
    splitLabel: '服务器',
    description: '连接本地或远程服务，选择 AI 可以使用的工具。',
  },
  skills: {
    title: '技能管理',
    splitLabel: '已安装技能',
    description: '让 AI 按预设步骤处理常见任务。',
    hint: '项目里的技能需要你确认信任。内容改动后需要再确认一次。',
  },
  extensions: {
    title: '扩展管理',
    splitLabel: '扩展列表',
    description: '',
  },
};

export type PluginWorkspaceHeaderProps = {
  section: PluginWorkspaceSection;
  statusPill?: ReactNode;
  actions?: ReactNode;
  actionsRef?: Ref<HTMLDivElement>;
};

export function PluginWorkspaceHeader({ section, statusPill, actions, actionsRef }: PluginWorkspaceHeaderProps) {
  const meta = PLUGIN_SECTION_META[section];
  return (
    <CapabilityHeader
      title={meta.title}
      splitLabel={statusPill ? undefined : meta.splitLabel}
      status={statusPill}
      description={section !== 'plugins' && !!meta.description && <>
        <span>{meta.description}</span>
        {meta.hint && <InfoHint label={meta.hint} />}
      </>}
      actions={actions}
      actionsRef={actionsRef}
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

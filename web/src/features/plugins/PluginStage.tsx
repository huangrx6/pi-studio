import type { ReactNode, Ref } from 'react';
import { InfoHint } from '../../shared/ui/InfoHint';
import type { PluginWorkspaceSection } from '../../shell/layout/app-shell-config';
import './styles/plugin-stage.css';

const PLUGIN_SECTION_META: Record<
  PluginWorkspaceSection,
  { title: string; description: string; hint?: string }
> = {
  plugins: {
    title: '插件目录',
    description: '查找、安装和更新插件。',
  },
  mcp: {
    title: 'MCP工具',
    description: '连接本地或远程服务，选择 AI 可以使用的工具。',
  },
  skills: {
    title: '技能管理',
    description: '让 AI 按预设步骤处理常见任务。',
    hint: '项目里的技能需要你确认信任。内容改动后需要再确认一次。',
  },
  extensions: {
    title: '扩展管理',
    description: '管理扩展提供的工具、命令和面板。',
  },
};

export function PluginWorkspaceShell({
  section,
  statusPill,
  actions,
  actionsRef,
  children,
}: {
  section: PluginWorkspaceSection;
  statusPill?: ReactNode;
  actions?: ReactNode;
  actionsRef?: Ref<HTMLDivElement>;
  children: ReactNode;
}) {
  const meta = PLUGIN_SECTION_META[section];
  return (
    <div className="plg-workspace plugin-workspace" data-section={section}>
      <div className="plg-workspace-shell">
        <header className="plg-workspace-hero">
          <div className="plg-workspace-hero-left">
            <div className="plg-workspace-title-row">
              <h1>{meta.title}</h1>
              {statusPill}
            </div>
            <div className="plg-workspace-sub">
              <span>{meta.description}</span>
              {meta.hint && <InfoHint label={meta.hint} />}
            </div>
          </div>
          {(actions || actionsRef) && (
            <div
              ref={actionsRef}
              className="plg-workspace-actions plugin-workspace-actions"
              role="group"
              aria-label={`${meta.title}操作`}
            >
              {actions}
            </div>
          )}
        </header>

        <div className="plg-workspace-body">{children}</div>
      </div>
    </div>
  );
}

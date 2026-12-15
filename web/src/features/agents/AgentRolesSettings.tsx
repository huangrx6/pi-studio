import { useId } from 'react';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import { SettingsTabs } from '../../shared/settings/SettingsTabs';
import type { AgentRolesSection, SettingsTab } from '../../shell/layout/app-shell-config';
import type { PiWorkspace } from '../../shell/layout/app-types';
import { TeamMembersView } from '../team/TeamMembersView';
import { TeamTemplatesView } from '../team/TeamTemplatesView';
import '../team/styles/team-canvas.css';
import '../team/styles/team-threads.css';
import './styles/agents-settings.css';

const ROLE_SECTIONS: ReadonlyArray<{ value: AgentRolesSection; label: string }> = [
  { value: 'bots', label: '角色预设' },
  { value: 'templates', label: '角色模板' },
];

export function AgentRolesSettings({
  section,
  onSectionChange,
  workspaces,
  onOpenSettings,
}: {
  section: AgentRolesSection;
  onSectionChange: (section: AgentRolesSection) => void;
  workspaces: PiWorkspace[];
  onOpenSettings?: (page?: SettingsTab) => void;
}) {
  const tabsId = useId();
  const tabsSlot = (
    <SettingsTabs
      id={tabsId}
      label="角色与模板视图"
      tabs={ROLE_SECTIONS}
      value={section}
      onChange={onSectionChange}
    />
  );

  return (
    <div className="settings-preference-page agents-settings agent-roles-settings">
      <SettingsPageHeader
        title="角色管理"
        iconPosition="end"
        iconName="subagents"
        meta="管理智能体角色与可复用模板，在对话框输入 # 即可随时调用。"
      />
      <div
        key={section}
        id={`${tabsId}-panel`}
        role="tabpanel"
        aria-labelledby={`${tabsId}-${section}`}
        className="agents-workspace-panel"
      >
        {section === 'templates' ? (
          <TeamTemplatesView
            embedded
            tabsSlot={tabsSlot}
            workspaces={workspaces}
            onOpenMembers={() => onSectionChange('bots')}
          />
        ) : (
          <TeamMembersView
            embedded
            tabsSlot={tabsSlot}
            workspaces={workspaces}
            onOpenTemplates={() => onSectionChange('templates')}
            onOpenSettings={onOpenSettings}
          />
        )}
      </div>
    </div>
  );
}

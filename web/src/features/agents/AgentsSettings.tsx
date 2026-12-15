import { useId } from 'react';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import { SettingsTabs } from '../../shared/settings/SettingsTabs';
import type { AgentConfigSection, SettingsTab } from '../../shell/layout/app-shell-config';
import type { PiWorkspace } from '../../shell/layout/app-types';
import { SubagentSettings } from '../subagents/SubagentSettings';
import { TeamEnginesSettings } from '../team/TeamEnginesSettings';
import { TeamOrchestrationSettings } from '../team/TeamOrchestrationSettings';
import './styles/agents-settings.css';

const EXECUTION_SECTIONS: ReadonlyArray<{ value: AgentConfigSection; label: string }> = [
  { value: 'engines', label: '执行引擎' },
  { value: 'orchestration', label: '多任务与画板' },
];

export function AgentsSettings({
  section,
  onSectionChange,
  cwd,
  workspaces,
  enabledAgentTools,
  focusWorktreesToken,
  onOpenTab,
}: {
  section: AgentConfigSection;
  onSectionChange: (section: AgentConfigSection) => void;
  cwd: string;
  workspaces: PiWorkspace[];
  enabledAgentTools?: string[];
  focusWorktreesToken?: number;
  onOpenTab: (tab: SettingsTab) => void;
}) {
  const tabsId = useId();
  const activeSection: AgentConfigSection = section === 'orchestration' ? 'orchestration' : 'engines';

  return (
    <div className="settings-preference-page agents-settings">
      <SettingsPageHeader
        title="执行与协作"
        iconPosition="end"
        iconName="terminal"
        meta="管理默认执行引擎与本机命令行 AI 工具，以及多任务并发、画板图解与代码交付策略。"
      />

      <div className="agents-subtabs">
        <SettingsTabs
          id={tabsId}
          label="执行与协作视图"
          tabs={EXECUTION_SECTIONS}
          value={activeSection}
          onChange={onSectionChange}
        />
      </div>

      <div
        key={activeSection}
        id={`${tabsId}-panel`}
        role="tabpanel"
        aria-labelledby={`${tabsId}-${activeSection}`}
        className="agents-workspace-panel"
      >
        {activeSection === 'engines' ? (
          <TeamEnginesSettings
            embedded
            onOpenOrchestration={() => onSectionChange('orchestration')}
          />
        ) : (
          <TeamOrchestrationSettings
            embedded
            onOpenEngines={() => onSectionChange('engines')}
            subagentSlot={
              <SubagentSettings
                embedded
                cwd={cwd}
                workspaces={workspaces}
                enabledAgentTools={enabledAgentTools}
                onOpenAgentTools={() => onOpenTab('tools')}
                focusWorktreesToken={focusWorktreesToken}
              />
            }
          />
        )}
      </div>
    </div>
  );
}

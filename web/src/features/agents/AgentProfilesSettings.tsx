import { useEffect, useId, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { errorText } from '../../shared/lib/error-text';
import { runtimeRefreshFailure } from '../../shared/lib/runtime-refresh';
import { PageLoading } from '../../shared/ui/PageLoading';
import { Select, type SelectOption } from '../../shared/ui/Select';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import { SettingsTabs } from '../../shared/settings/SettingsTabs';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import type { AgentProfilesSection, PermissionMode } from '../../shell/layout/app-shell-config';
import type { PiWorkspace, SettingsSnapshot } from '../../shell/layout/app-types';
import { AgentToolsSettings } from '../tools/AgentToolsSettings';
import { PermissionPolicySettings } from '../permissions/PermissionPolicySettings';
import { HarnessSettings } from '../harness/HarnessSettings';
import './styles/agents-settings.css';

const PROFILE_SECTIONS: ReadonlyArray<{ value: AgentProfilesSection; label: string }> = [
  { value: 'tools', label: '工具方案' },
  { value: 'permissions', label: '权限策略' },
  { value: 'harness', label: '提示词与运行' },
];

function toOptions(profiles: ReadonlyArray<{ id: string; name: string }> = []): SelectOption[] {
  return profiles.map((item) => ({ value: item.id, label: item.name }));
}

export function AgentProfilesSettings({
  section,
  onSectionChange,
  cwd,
  workspaces,
  data,
  permission,
  onOpenMcp,
  onOpenExtensions,
  onRetrySnapshot,
  onUpdateData,
}: {
  section: AgentProfilesSection;
  onSectionChange: (section: AgentProfilesSection) => void;
  cwd: string;
  workspaces: PiWorkspace[];
  data: SettingsSnapshot | null;
  permission: {
    cwd: string;
    sessionId?: string;
    onPolicyChanged: (state: { available: boolean; mode: PermissionMode }) => void;
  };
  onOpenMcp: () => void;
  onOpenExtensions: () => void;
  onRetrySnapshot: () => void;
  onUpdateData: (update: (current: SettingsSnapshot) => SettingsSnapshot) => void;
}) {
  const showToast = useSettingsToast();
  const tabsId = useId();
  const [mainScope, setMainScope] = useState<'workspace' | 'global'>(cwd ? 'workspace' : 'global');
  const [busyKey, setBusyKey] = useState('');

  useEffect(() => {
    if (!cwd && mainScope === 'workspace') setMainScope('global');
  }, [cwd, mainScope]);

  const workspaceName = workspaces.find((item) => item.cwd === cwd)?.name || cwd;

  async function selectToolBinding(id: string, scope: 'global' | 'workspace' | 'inherit' | 'temporary') {
    setBusyKey(`tools:${scope}`);
    try {
      const result = await window.piApi.selectToolProfile({ cwd, id, scope });
      onUpdateData((current) => {
        const main = result.toolProfiles.profiles.find((p) => p.id === result.toolProfiles.activeMainProfileId);
        return {
          ...current,
          toolProfiles: result.toolProfiles,
          ...(main ? { agentTools: { enabled: main.enabled, sources: main.sources } } : {}),
          ...(result.temporaryCapabilities ? { temporaryCapabilities: result.temporaryCapabilities } : {}),
        };
      });
      const warning = runtimeRefreshFailure(result.runtimeRefresh);
      showToast(
        (scope === 'temporary'
          ? '已更新临时对话默认工具方案。'
          : scope === 'inherit'
            ? '当前工作区已恢复继承全局工具方案。'
            : '已更新项目线程默认工具方案。') + (warning || ''),
        warning ? 'error' : 'success',
      );
    } catch (cause) {
      showToast(errorText(cause), 'error');
    } finally {
      setBusyKey('');
    }
  }

  async function selectPermissionBinding(id: string, scope: 'global' | 'workspace' | 'inherit' | 'temporary') {
    setBusyKey(`permissions:${scope}`);
    try {
      const next = await window.piApi.selectPermissionProfile({ cwd, id, scope });
      onUpdateData((current) => ({ ...current, permissionProfiles: next }));
      showToast(
        scope === 'temporary'
          ? '已更新临时对话默认权限策略。'
          : scope === 'inherit'
            ? '当前工作区已恢复继承全局权限策略。'
            : '已更新项目线程默认权限策略。',
      );
    } catch (cause) {
      showToast(errorText(cause), 'error');
    } finally {
      setBusyKey('');
    }
  }

  async function selectHarnessBinding(id: string, scope: 'global' | 'workspace' | 'inherit' | 'temporary') {
    setBusyKey(`harness:${scope}`);
    try {
      const next = await window.piApi.selectHarnessProfile({ cwd, id, scope });
      onUpdateData((current) => ({ ...current, harness: next }));
      const warning = runtimeRefreshFailure(next.runtimeRefresh);
      showToast(
        (scope === 'temporary'
          ? '已更新临时对话默认提示词方案。'
          : scope === 'inherit'
            ? '当前工作区已恢复继承全局提示词方案。'
            : '已更新项目线程默认提示词方案。') + (warning || ''),
        warning ? 'error' : 'success',
      );
    } catch (cause) {
      showToast(errorText(cause), 'error');
    } finally {
      setBusyKey('');
    }
  }

  const activeBinding = (() => {
    if (!data) return null;
    if (section === 'tools' && data.toolProfiles) {
      const tp = data.toolProfiles;
      return {
        label: '工具方案',
        options: toOptions(tp.profiles),
        mainValue: mainScope === 'workspace' ? (tp.workspaceProfileId || tp.mainProfileId || '') : (tp.mainProfileId || ''),
        workspaceOverridden: Boolean(tp.workspaceProfileId),
        tempValue: tp.temporaryProfileId || '',
        onChangeMain: (value: string) => void selectToolBinding(value, mainScope),
        onResetWorkspace: () => void selectToolBinding(tp.mainProfileId, 'inherit'),
        onChangeTemp: (value: string) => void selectToolBinding(value, 'temporary'),
      };
    }
    if (section === 'permissions' && data.permissionProfiles) {
      const pp = data.permissionProfiles;
      return {
        label: '权限策略',
        options: toOptions(pp.profiles),
        mainValue: mainScope === 'workspace' ? (pp.workspaceProfileId || pp.mainProfileId || '') : (pp.mainProfileId || ''),
        workspaceOverridden: Boolean(pp.workspaceProfileId),
        tempValue: pp.temporaryProfileId || '',
        onChangeMain: (value: string) => void selectPermissionBinding(value, mainScope),
        onResetWorkspace: () => void selectPermissionBinding(pp.mainProfileId, 'inherit'),
        onChangeTemp: (value: string) => void selectPermissionBinding(value, 'temporary'),
      };
    }
    if (section === 'harness' && data.harness) {
      const hp = data.harness;
      return {
        label: '提示词方案',
        options: toOptions(hp.profiles),
        mainValue: mainScope === 'workspace' ? (hp.workspaceProfileId || hp.globalProfileId || '') : (hp.globalProfileId || ''),
        workspaceOverridden: Boolean(hp.workspaceProfileId),
        tempValue: hp.temporaryProfileId || 'studio-temporary',
        onChangeMain: (value: string) => void selectHarnessBinding(value, mainScope),
        onResetWorkspace: () => void selectHarnessBinding(hp.globalProfileId, 'inherit'),
        onChangeTemp: (value: string) => void selectHarnessBinding(value, 'temporary'),
      };
    }
    return null;
  })();

  return (
    <div className="settings-preference-page agents-settings agent-profiles-settings">
      <SettingsPageHeader
        title="工具与权限"
        iconPosition="end"
        iconName="tools"
        meta="指定项目线程与临时对话的默认生效方案，并在下方直接编辑或新建可复用方案。"
      />
      <div className="agents-subtabs">
        <SettingsTabs
          id={tabsId}
          label="工具与权限类别"
          tabs={PROFILE_SECTIONS}
          value={section}
          onChange={onSectionChange}
        />
      </div>

      <div
        key={section}
        id={`${tabsId}-panel`}
        role="tabpanel"
        aria-labelledby={`${tabsId}-${section}`}
        className="agents-workspace-panel agents-profiles-stack"
      >
        {activeBinding && (
          <section className="settings-preference-card profiles-binding-bar" aria-label={`当前生效${activeBinding.label}`}>
            <div className="profiles-binding-slot">
              <div className="profiles-binding-head">
                <span className="agents-rig-kicker">
                  <i aria-hidden="true" />
                  项目线程
                </span>
                {cwd ? (
                  <div className="profiles-scope-pills" role="group" aria-label="项目线程生效范围">
                    <button
                      type="button"
                      aria-pressed={mainScope === 'workspace'}
                      title={workspaceName}
                      onClick={() => setMainScope('workspace')}
                    >
                      当前工作区
                    </button>
                    <button
                      type="button"
                      aria-pressed={mainScope === 'global'}
                      onClick={() => setMainScope('global')}
                    >
                      全局默认
                    </button>
                  </div>
                ) : (
                  <span className="profiles-binding-note">全局默认</span>
                )}
              </div>
              <div className="profiles-binding-control">
                <Select
                  label={`项目线程${activeBinding.label}`}
                  disabled={Boolean(busyKey)}
                  value={activeBinding.mainValue}
                  options={activeBinding.options}
                  onChange={activeBinding.onChangeMain}
                />
                {mainScope === 'workspace' && activeBinding.workspaceOverridden && (
                  <button
                    type="button"
                    className="agents-row-reset"
                    title="恢复继承全局默认"
                    aria-label="恢复继承全局默认"
                    disabled={Boolean(busyKey)}
                    onClick={activeBinding.onResetWorkspace}
                  >
                    <RotateCcw aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>

            <div className="profiles-binding-slot is-ephemeral">
              <div className="profiles-binding-head">
                <span className="agents-sandbox-kicker">
                  <i aria-hidden="true" />
                  临时对话
                </span>
                <span className="profiles-binding-note">独立无盘会话</span>
              </div>
              <div className="profiles-binding-control">
                <Select
                  label={`临时对话${activeBinding.label}`}
                  disabled={Boolean(busyKey)}
                  value={activeBinding.tempValue}
                  options={activeBinding.options}
                  onChange={activeBinding.onChangeTemp}
                />
              </div>
            </div>
          </section>
        )}

        {section === 'tools' && (
          data ? (
            <AgentToolsSettings
              embedded
              cwd={cwd}
              initialProfiles={data.toolProfiles}
              mcpServers={data.mcp}
              onOpenMcp={onOpenMcp}
              onOpenExtensions={onOpenExtensions}
              onSaved={(snapshot) => onUpdateData((current) => ({
                ...current,
                ...(snapshot.agentTools ? { agentTools: snapshot.agentTools } : {}),
                toolProfiles: snapshot.toolProfiles,
                ...(snapshot.temporaryCapabilities ? { temporaryCapabilities: snapshot.temporaryCapabilities } : {}),
              }))}
            />
          ) : (
            <PageLoading onRetry={onRetrySnapshot}>正在加载工具方案…</PageLoading>
          )
        )}

        {section === 'permissions' && (
          <PermissionPolicySettings
            embedded
            cwd={permission.cwd}
            sessionId={permission.sessionId}
            initialProfiles={data?.permissionProfiles}
            onPolicyChanged={permission.onPolicyChanged}
            onProfilesUpdated={(permissionProfiles) => onUpdateData((current) => ({ ...current, permissionProfiles }))}
          />
        )}

        {section === 'harness' && (
          data ? (
            <HarnessSettings
              embedded
              key={cwd}
              cwd={cwd}
              initial={data.harness}
              enabledTools={[
                ...data.agentTools.enabled.filter((name) => !name.startsWith('mcp__')),
                ...(data.mcp || []).flatMap((server) => server.tools?.filter((tool) => tool.enabled).map((tool) => tool.name) || []),
              ]}
              onUpdated={(harness) => onUpdateData((current) => ({ ...current, harness }))}
            />
          ) : (
            <PageLoading onRetry={onRetrySnapshot}>正在加载提示词与运行配置…</PageLoading>
          )
        )}
      </div>
    </div>
  );
}

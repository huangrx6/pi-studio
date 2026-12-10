/**
 * MCP 服务器与技能资源的 CRUD、OAuth 与状态刷新动作。
 */
import type { ModalDismiss } from "../../shared/ui/useModalDialog";
import type { SettingsSnapshot } from "../layout/app-types";
import { errorText } from "../../shared/lib/error-text";
import type { AppSettingsDependencies } from "./useAppSettings";
import type { ResourceCoordination } from "./useResourceCoordination";

export function useMcpSkillResourceActions(deps: AppSettingsDependencies, coord: ResourceCoordination) {
  const {
    workspace,
    workspaceRef,
    workspaces,
    settingsRequestRef,
    setSettingsData,
    editor,
    setEditorError,
    editorLoading,
    editorSaveRef,
    editorRecoveryRef,
    editorRequestRef,
    skillWorkspace,
    mcpDraft,
    setMcpTestResult,
    setMcpTesting,
    setMcpRefreshError,
    setMcpRefreshSummary,
    setMcpRefreshBusy,
    setSkillRefreshError,
    setSkillRefreshBusy,
    skillRefreshRequestRef,
    skillRefreshLockRef,
    skillRefreshTargetsRef,
    mcpRefreshRequestRef,
    mcpRefreshLockRef,
    resourceWriteRef,
    resourceCommitRef,
    resourcePendingRef,
    setMcpDetailState,
    mcpDetailRef,
    mcpDetailGenerationRef,
    skillDetailRef,
    skillDetailGenerationRef,
    setSkillDetail,
    closeSkillDetail,
    showToast,
    originalMcpArgsRef,
    mcpTestRequestRef,
    mcpTestLockRef,
  } = deps;
  const {
    editorOwner,
    runEditorWrite,
    invalidateMcpRefresh,
    invalidateResourceReads,
    acceptMcpResources,
    runResourceWrite,
    reportSkillRefresh,
    acceptSkillResources,
  } = coord;

  async function refreshSavedMcpConfiguration() {
    if (mcpRefreshLockRef.current || resourceWriteRef.current || resourceCommitRef.current || editorSaveRef.current) return;
    mcpRefreshLockRef.current = true;
    const request = ++mcpRefreshRequestRef.current;
    const cwd = workspaceRef.current;
    setMcpRefreshBusy(true);
    try {
      const snapshot = await window.piApi.refreshMcp(cwd);
      if (request === mcpRefreshRequestRef.current && cwd === workspaceRef.current) {
        acceptMcpResources(snapshot);
        showToast('MCP 状态已刷新');
      }
    } catch (error) {
      if (request === mcpRefreshRequestRef.current && cwd === workspaceRef.current) setMcpRefreshError(errorText(error));
    } finally {
      if (request === mcpRefreshRequestRef.current) { mcpRefreshLockRef.current = false; setMcpRefreshBusy(false); }
    }
  }

  async function refreshSavedSkillConfiguration() {
    if (skillRefreshLockRef.current || resourceWriteRef.current || resourceCommitRef.current || editorSaveRef.current) return;
    skillRefreshLockRef.current = true;
    const request = ++skillRefreshRequestRef.current;
    const cwd = workspaceRef.current;
    const current = () => request === skillRefreshRequestRef.current && cwd === workspaceRef.current;
    const detailGeneration = skillDetailGenerationRef.current;
    setSkillRefreshBusy(true);
    try {
      let snapshot: SettingsSnapshot | undefined;
      const targets = [...skillRefreshTargetsRef.current];
      for (const target of targets.length ? targets : [cwd]) {
        const result = await window.piApi.refreshSkills(target);
        if (!current()) return;
        skillRefreshTargetsRef.current.delete(target);
        if (target === cwd) snapshot = result;
      }
      snapshot ??= await window.piApi.settings(cwd);
      if (!current()) return;
      acceptSkillResources(snapshot);
      if (skillDetailGenerationRef.current === detailGeneration && skillDetailRef.current) {
        const updated = snapshot.skills.find(item => item.path === skillDetailRef.current?.path);
        if (updated) setSkillDetail(updated);
        else closeSkillDetail();
      }
      showToast('技能状态已刷新');
    } catch (error) {
      if (current()) setSkillRefreshError(errorText(error));
    } finally {
      if (current()) { skillRefreshLockRef.current = false; setSkillRefreshBusy(false); }
    }
  }

  async function deleteMcp(name: string) {
    await runResourceWrite('mcp', {
      summary: `MCP「${name}」已删除`,
      confirm: {
        title: '删除 MCP 服务器？',
        description: `「${name}」的连接配置、工具覆盖和已保存凭据都会被删除，此操作不可撤销。`,
        confirmLabel: '删除服务器', tone: 'danger',
      },
      write: cwd => window.piApi.removeMcp(name, cwd),
      apply: acceptMcpResources,
      onCommitted: () => setSettingsData(current => current ? { ...current, mcp: current.mcp.filter(server => server.name !== name) } : current),
    });
  }

  /**
   * 保存 MCP 服务器。
   * 编辑时如果参数文本没有改动就沿用原始数组，参数里的空格不会被重新切分。
   */
  function currentMcpPayload() {
    const originalArgs = originalMcpArgsRef.current;
    const args = originalArgs && mcpDraft.args === originalArgs.join('\n')
      ? originalArgs
      : mcpDraft.args.split('\n').filter((arg) => arg.length > 0);
    const toolExposure = Object.fromEntries(mcpDraft.toolExposure
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const index = line.indexOf('=');
        if (index <= 0) throw new Error(`工具暴露规则格式无效：${line}`);
        const pattern = line.slice(0, index).trim();
        const exposure = line.slice(index + 1).trim();
        if (!pattern || !['direct', 'deferred', 'hidden'].includes(exposure)) {
          throw new Error(`工具暴露规则格式无效：${line}`);
        }
        return [pattern, exposure as 'direct' | 'deferred' | 'hidden'];
      }));
    return {
        name: mcpDraft.name,
        transport: mcpDraft.transport as 'stdio' | 'http',
        command: mcpDraft.command,
        args,
        mcpCwd: mcpDraft.cwd,
        url: mcpDraft.url,
        description: mcpDraft.description,
        env: mcpDraft.env,
        headers: mcpDraft.headers,
        clearEnv: mcpDraft.clearEnv,
        clearHeaders: mcpDraft.clearHeaders,
        exposure: mcpDraft.exposure as 'direct' | 'deferred' | 'hidden',
        timeoutSeconds: Number(mcpDraft.timeoutSeconds) || 60,
        toolExposure,
        originalName: editor?.editId,
        cwd: workspace,
    };
  }

  async function testCurrentMcp() {
    if (editor?.kind !== 'mcp' || editorLoading || mcpTestLockRef.current || editorSaveRef.current || editorRecoveryRef.current) return;
    const owner = editorOwner();
    if (!owner.current()) return;
    const request = ++mcpTestRequestRef.current;
    mcpTestLockRef.current = true;
    setMcpTesting(true);
    setMcpTestResult(null);
    setEditorError(null);
    const current = () => owner.current() && request === mcpTestRequestRef.current;
    try {
      const result = await window.piApi.testMcp(currentMcpPayload());
      if (current()) setMcpTestResult(result);
    } catch (error) {
      if (current()) setEditorError(errorText(error));
    } finally {
      if (current()) { mcpTestLockRef.current = false; setMcpTesting(false); }
    }
  }

  async function saveMcp(dismiss?: ModalDismiss) {
    await runEditorWrite(async owner => {
      invalidateMcpRefresh();
      mcpTestRequestRef.current += 1;
      mcpTestLockRef.current = false;
      setMcpTesting(false);
      const result = await window.piApi.addMcp({ ...currentMcpPayload(), cwd: owner.cwd });
      let needsRefresh = result.projection.status === 'error';
      let initialError = result.projection.status === 'error' ? result.projection.message : null;
      if (owner.current()) {
        if (result.projection.status === 'ready') acceptMcpResources(result.projection.value);
        else {
          setMcpRefreshSummary('MCP 配置已保存');
          setMcpRefreshError(result.projection.message);
          resourcePendingRef.current.mcp = true;
        }
      } else {
        invalidateResourceReads();
        resourcePendingRef.current.mcp = true;
        setMcpRefreshSummary('MCP 配置已保存');
        setMcpRefreshError('请刷新当前 MCP 状态。');
      }
      return async () => {
        if (initialError) { const message = initialError; initialError = null; throw new Error(message); }
        if (!owner.current()) return;
        if (needsRefresh) {
          const snapshot = await window.piApi.refreshMcp(owner.cwd);
          if (!owner.current()) return;
          acceptMcpResources(snapshot);
          needsRefresh = false;
        }
      };
    }, dismiss);
  }

  /** Cancelled folder selection is not a committed import. */
  async function importSkillResource(scope: 'user' | 'project', dismiss?: ModalDismiss) {
    const targetCwd = scope === 'project' ? skillWorkspace : workspaceRef.current;
    if (scope === 'project' && !targetCwd) { setEditorError('请选择要添加项目技能的工作区。'); return; }
    await runEditorWrite(async owner => {
      const result = await window.piApi.addSkill({ scope, cwd: targetCwd });
      if (!result) return null;
      const targetName = workspaces.find(item => item.cwd === targetCwd)?.name || targetCwd;
      const summary = scope === 'project' ? `技能已添加到「${targetName}」` : '技能已添加';
      let snapshot = result.projection.status === 'ready' ? result.projection.value : null;
      let initialError = result.projection.status === 'error' ? result.projection.message : null;
      if (owner.current() && initialError) reportSkillRefresh(targetCwd, summary, initialError);
      if (!owner.current()) {
        invalidateResourceReads();
        reportSkillRefresh(targetCwd, summary, '请刷新当前技能状态。');
      }
      return async () => {
        if (initialError) { const message = initialError; initialError = null; throw new Error(message); }
        if (!owner.current()) return;
        try {
          if (!snapshot) snapshot = await window.piApi.refreshSkills(targetCwd);
          if (!owner.current()) return;
          const currentSnapshot = targetCwd === owner.cwd ? snapshot : await window.piApi.settings(owner.cwd);
          if (!owner.current()) return;
          acceptSkillResources(currentSnapshot, targetCwd);
          showToast(summary, 'success');
        } catch (error) {
          if (owner.current()) reportSkillRefresh(targetCwd, summary, errorText(error));
          throw error;
        }
      };
    }, dismiss);
  }

  async function toggleMcp(name: string, enabled: boolean) {
    await runResourceWrite('mcp', {
      summary: `MCP「${name}」已${enabled ? '启用' : '停用'}`,
      write: cwd => window.piApi.setMcpEnabled({ name, enabled, cwd }),
      apply: acceptMcpResources,
      onCommitted: () => setSettingsData(current => current ? { ...current, mcp: current.mcp.map(server => server.name === name ? { ...server, enabled } : server) } : current),
    });
  }

  async function refreshMcpDetail(name: string, ownerGeneration: number, ownerWorkspace: string) {
    const revision = settingsRequestRef.current;
    const isCurrent = () => mcpDetailGenerationRef.current === ownerGeneration
      && mcpDetailRef.current?.name === name && workspaceRef.current === ownerWorkspace && revision === settingsRequestRef.current;
    if (!isCurrent()) return;
    const snapshot = await window.piApi.settings(ownerWorkspace).catch(error => {
      if (isCurrent()) throw error;
      return null;
    });
    if (!snapshot) return;
    if (!isCurrent()) return;
    setSettingsData(current => current ? { ...current, mcp: snapshot.mcp } : snapshot);
    const next = snapshot.mcp.find((server) => server.name === name) || null;
    mcpDetailRef.current = next;
    setMcpDetailState(next);
    return true;
  }

  function reportMcpOAuthCommitted(summary: string) {
    invalidateResourceReads();
    resourcePendingRef.current.mcp = true;
    setMcpRefreshSummary(summary);
    setMcpRefreshError('请刷新当前 MCP 状态。');
  }

  async function refreshMcpEditorOAuth(ownerWorkspace: string, ownerRequestId: number) {
    const revision = settingsRequestRef.current;
    const isCurrent = () => editorRequestRef.current === ownerRequestId
      && workspaceRef.current === ownerWorkspace
      && revision === settingsRequestRef.current;
    if (!isCurrent()) return false;
    const snapshot = await window.piApi.settings(ownerWorkspace).catch(error => {
      if (isCurrent()) throw error;
      return null;
    });
    if (!snapshot || !isCurrent()) return false;
    acceptMcpResources(snapshot);
    return true;
  }

  return {
    refreshSavedMcpConfiguration,
    refreshSavedSkillConfiguration,
    deleteMcp,
    currentMcpPayload,
    testCurrentMcp,
    saveMcp,
    importSkillResource,
    toggleMcp,
    refreshMcpDetail,
    reportMcpOAuthCommitted,
    refreshMcpEditorOAuth,
  };
}

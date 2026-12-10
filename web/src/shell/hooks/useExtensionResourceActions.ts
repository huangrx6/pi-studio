/**
 * 官方扩展目录与已安装扩展的启停、信任、重载、回滚与删除动作。
 */
import type { ActionConfirmOptions } from "../../shared/ui/ConfirmDialog";
import type { SettingsSnapshot } from "../layout/app-types";
import type {
  ExtensionHostItem,
  ExtensionMutationResult,
  OfficialExtensionCatalogItem,
} from "../../types/extension-types";
import { errorText } from "../../shared/lib/error-text";
import type { AppSettingsDependencies } from "./useAppSettings";

export function useExtensionResourceActions(
  deps: AppSettingsDependencies,
  {
    acceptRuntimeSnapshot,
    invalidateResourceReads,
  }: {
    acceptRuntimeSnapshot: (snapshot: SettingsSnapshot, successMessage?: string) => void;
    invalidateResourceReads: () => void;
  },
) {
  const {
    workspace,
    workspaceRef,
    settingsRequestRef,
    setSettingsData,
    setSettingsError,
    actionConfirmation,
    setExtensionDetail,
    setOfficialExtensions,
    setOfficialExtensionsBusy,
    setOfficialExtensionsError,
    officialExtensionBusyId,
    setOfficialExtensionBusyId,
    setExtensionInstallerOpen,
    setExtensionInstallPreview,
    editorSaveRef,
    extensionMutationReceiptsRef,
    extensionRefreshRequestRef,
    extensionRefreshLockRef,
    setExtensionRefreshError,
    setExtensionRefreshBusy,
    resourceWriteRef,
    resourceCommitRef,
    setResourceWriteBusy,
    showToast,
    officialCatalogRequestRef,
  } = deps;

  async function loadOfficialExtensions() {
    const request = ++officialCatalogRequestRef.current;
    setOfficialExtensionsBusy(true);
    setOfficialExtensionsError(null);
    try {
      const snapshot = await window.piApi.officialExtensions({ cwd: workspace || undefined });
      if (request !== officialCatalogRequestRef.current) return;
      if (!snapshot) throw new Error('官方扩展目录没有返回数据。');
      setOfficialExtensions(snapshot);
      if (snapshot.autoUpdate?.updated.length) {
        const next = await window.piApi.settings(workspace);
        if (request !== officialCatalogRequestRef.current) return;
        acceptRuntimeSnapshot(
          next,
          `${snapshot.autoUpdate.updated.length} 个官方扩展已在安全边界内自动更新。`,
        );
      }
    } catch (error) {
      if (request === officialCatalogRequestRef.current) {
        setOfficialExtensionsError(errorText(error));
      }
    } finally {
      if (request === officialCatalogRequestRef.current) setOfficialExtensionsBusy(false);
    }
  }

  async function previewOfficialExtension(item: OfficialExtensionCatalogItem) {
    if (officialExtensionBusyId) return;
    setOfficialExtensionBusyId(item.id);
    setOfficialExtensionsError(null);
    try {
      const preview = await window.piApi.prepareOfficialExtension(item.id);
      setExtensionInstallPreview(preview);
      setExtensionInstallerOpen(true);
    } catch (error) {
      setOfficialExtensionsError(errorText(error));
    } finally {
      setOfficialExtensionBusyId(null);
    }
  }

  async function toggleOfficialAutoUpdate(
    item: OfficialExtensionCatalogItem,
    enabled: boolean,
  ) {
    if (!item.officialManaged || officialExtensionBusyId) return;
    setOfficialExtensionBusyId(item.id);
    setOfficialExtensionsError(null);
    try {
      const updated = await window.piApi.setOfficialExtensionAutoUpdate({
        id: item.id,
        enabled,
      });
      setOfficialExtensions((current) => current ? {
        ...current,
        extensions: current.extensions.map((entry) => entry.id === updated.id ? updated : entry),
      } : current);
      showToast('自动更新设置已保存');
    } catch (error) {
      showToast(errorText(error), 'error');
    } finally {
      setOfficialExtensionBusyId(null);
    }
  }

  function acceptExtensionResources(snapshot: SettingsSnapshot) {
    settingsRequestRef.current += 1;
    setSettingsData(current => current ? { ...current, extensions: snapshot.extensions, extensionErrors: snapshot.extensionErrors } : snapshot);
    setExtensionDetail(current => current ? snapshot.extensions.find(item => item.id === current.id) || null : null);
  }

  async function runExtensionWrite(options: {
    summary: string;
    confirm?: ActionConfirmOptions;
    write: (cwd: string) => Promise<ExtensionMutationResult>;
    onCommitted?: () => void;
  }) {
    if (resourceWriteRef.current || resourceCommitRef.current || editorSaveRef.current
      || extensionRefreshLockRef.current || extensionMutationReceiptsRef.current.size) return;
    const owner = { cwd: workspaceRef.current };
    resourceWriteRef.current = owner;
    setResourceWriteBusy(true);
    const current = () => resourceWriteRef.current === owner && workspaceRef.current === owner.cwd;
    let committed = false;
    try {
      if (options.confirm && !await actionConfirmation.confirm(options.confirm)) return;
      if (!current()) return;
      invalidateResourceReads();
      setSettingsError(null);
      resourceCommitRef.current = owner;
      const result = await options.write(owner.cwd);
      committed = true;
      invalidateResourceReads();
      extensionMutationReceiptsRef.current.set(result.recoveryToken, { result, cwd: owner.cwd, summary: options.summary });
      if (current()) options.onCommitted?.();
      if (result.projection.status === 'ready' && current()) {
        acceptExtensionResources(result.projection.value);
        extensionMutationReceiptsRef.current.delete(result.recoveryToken);
        void window.piApi.disposeExtensionMutationRecovery(result.recoveryToken).catch(() => {});
        setExtensionRefreshError(null);
        showToast(options.summary, 'success');
      } else {
        setExtensionRefreshError(`${options.summary}。${result.projection.status === 'error' ? result.projection.message : '请刷新当前扩展状态。'}`);
      }
    } catch (error) {
      if (committed) setExtensionRefreshError(`${options.summary}，页面更新未完成。请重试刷新。`);
      else if (current()) showToast(errorText(error), 'error');
    } finally {
      if (resourceCommitRef.current === owner) resourceCommitRef.current = null;
      if (resourceWriteRef.current === owner) resourceWriteRef.current = null;
      setResourceWriteBusy(Boolean(resourceWriteRef.current || resourceCommitRef.current));
    }
  }

  async function refreshSavedExtensionConfiguration() {
    if (extensionRefreshLockRef.current || resourceWriteRef.current || resourceCommitRef.current || editorSaveRef.current) return;
    extensionRefreshLockRef.current = true;
    const request = ++extensionRefreshRequestRef.current;
    const cwd = workspaceRef.current;
    const current = () => request === extensionRefreshRequestRef.current && cwd === workspaceRef.current;
    const receipts = [...extensionMutationReceiptsRef.current.entries()];
    setExtensionRefreshBusy(true);
    try {
      for (const [, record] of receipts) {
        if (record.result.projection.status === 'error') record.result = await window.piApi.refreshExtensionMutation(record.result.recoveryToken);
        if (!current()) return;
        if (record.result.projection.status === 'error') throw new Error(record.result.projection.message);
      }
      // Receipts prove post-processing finished; their cached snapshots may be
      // from another workspace or predate newer changes. Always read current data.
      const snapshot = await window.piApi.settings(cwd);
      if (!current()) return;
      acceptExtensionResources(snapshot);
      for (const [token] of receipts) {
        extensionMutationReceiptsRef.current.delete(token);
        void window.piApi.disposeExtensionMutationRecovery(token).catch(() => {});
      }
      setExtensionRefreshError(null);
      showToast('扩展状态已刷新');
    } catch (error) {
      if (current()) setExtensionRefreshError(errorText(error));
    } finally {
      // Keep the physical read lock until completion even if its presentation
      // was superseded by a different domain's write.
      extensionRefreshLockRef.current = false;
      setExtensionRefreshBusy(false);
    }
  }

  async function deleteExtension(id: string, name: string) {
    let preserveData = true;
    await runExtensionWrite({
      summary: `已卸载扩展「${name}」`,
      confirm: {
        title: '卸载扩展？',
        description: `默认保留「${name}」的数据，重新安装后可继续使用。`,
        checkbox: { label: '同时永久删除扩展数据', onChange: checked => { preserveData = !checked; } },
        confirmLabel: '卸载扩展',
        tone: 'danger',
      },
      write: cwd => window.piApi.removeExtension({ id, cwd, preserveData }),
      onCommitted: () => {
        setSettingsData(current => current ? { ...current, extensions: current.extensions.filter(item => item.id !== id) } : current);
        setExtensionDetail(current => current?.id === id ? null : current);
      },
    });
  }

  async function toggleExtension(item: ExtensionHostItem, enabled: boolean) {
    await runExtensionWrite({
      summary: `${item.name} 已${enabled ? '启用' : '停用'}`,
      write: cwd => window.piApi.setExtensionEnabled({ id: item.id, enabled, cwd }),
    });
  }

  async function trustExtension(item: ExtensionHostItem, trusted: boolean) {
    const verb = trusted ? '信任' : '撤销信任';
    await runExtensionWrite({
      summary: `${item.name} 已${verb}`,
      confirm: trusted ? undefined : {
        title: `${verb}扩展？`,
        description: `撤销后，后续请求将停止使用「${item.name}」。`,
        confirmLabel: '撤销信任', tone: 'danger',
      },
      write: cwd => window.piApi.setExtensionTrusted({ id: item.id, trusted, cwd }),
    });
  }

  async function reloadExtensions() {
    if (extensionMutationReceiptsRef.current.size) return refreshSavedExtensionConfiguration();
    if (resourceWriteRef.current || resourceCommitRef.current || extensionRefreshLockRef.current) return;
    const cwd = workspaceRef.current;
    const request = ++extensionRefreshRequestRef.current;
    extensionRefreshLockRef.current = true;
    setExtensionRefreshBusy(true);
    try {
      await window.piApi.reloadExtensions(cwd);
      const snapshot = await window.piApi.settings(cwd);
      if (cwd !== workspaceRef.current || request !== extensionRefreshRequestRef.current) return;
      acceptExtensionResources(snapshot);
      showToast('扩展已重新加载');
    } catch (error) {
      if (cwd === workspaceRef.current && request === extensionRefreshRequestRef.current) showToast(errorText(error), 'error');
    } finally { extensionRefreshLockRef.current = false; setExtensionRefreshBusy(false); }
  }

  async function rollbackExtension(item: ExtensionHostItem) {
    if (!item.installation?.canRollback) return;
    await runExtensionWrite({
      summary: `扩展「${item.name}」已回滚`,
      confirm: { title: '回滚扩展版本？', description: `「${item.name}」将切换到上一个保留版本。扩展运行数据会继续保留，项目扩展的内容信任可能需要重新确认。`, confirmLabel: '回滚版本' },
      write: cwd => window.piApi.rollbackExtension({ id: item.id, scope: item.scope === 'project' ? 'project' : 'user', cwd }),
    });
  }

  return {
    loadOfficialExtensions,
    previewOfficialExtension,
    toggleOfficialAutoUpdate,
    acceptExtensionResources,
    runExtensionWrite,
    refreshSavedExtensionConfiguration,
    deleteExtension,
    toggleExtension,
    trustExtension,
    reloadExtensions,
    rollbackExtension,
  };
}

/**
 * 模型来源、自定义模型、目录发现与默认模型选择的设置动作。
 */
import type { ProviderEditorDraft as ProviderDraft } from "../../features/models/ProviderEditorFields";
import type { ModalDismiss } from "../../shared/ui/useModalDialog";
import type { MutationProjection } from "../../types/mutation-types";
import type { ModelResourceSnapshot } from "../../types/global.d";
import type { SettingsSnapshot } from "../layout/app-types";
import type { ModelSelection, ThinkingLevel } from "../../types/model-types";
import type { DiscoveredModel, ProviderModelInfo } from "../../features/models/model-settings-types";
import { errorText } from "../../shared/lib/error-text";
import { tokenInputAsInteger } from "../../shared/lib/token-units";
import type { AppSettingsDependencies } from "./useAppSettings";
import type { ResourceCoordination } from "./useResourceCoordination";

export function useModelResourceActions(deps: AppSettingsDependencies, coord: ResourceCoordination) {
  const {
    workspace,
    workspaceRef,
    sessionRef,
    sessionLoadRef,
    setModelSelection,
    setDefaultModelSelection,
    models,
    setModels,
    setEnabledModels,
    modelRevisionRef,
    modelWritesRef,
    modelWriteResultsRef,
    defaultModelWorkspaceRef,
    settingsRequestRef,
    catalogRequestRef,
    setSettingsData,
    setSettingsError,
    editor,
    setEditorError,
    editorSaveRef,
    setDefaultModelBusy,
    providerDraft,
    setProviderDraft,
    setModelQuery,
    setExpandedProvider,
    providerModels,
    setProviderModels,
    setModelRefreshError,
    setModelRefreshBusy,
    setModelRefreshSummary,
    resourceWriteRef,
    resourceCommitRef,
    resourcePendingRef,
    modelRefreshLockRef,
    modelRefreshRequestRef,
    providerCatalogState,
    setProviderCatalogState,
    providerCatalogRequestsRef,
    providerDiscoveryRequestsRef,
    setProviderDiscovery,
    customModel,
    tokenUnits,
    turnActiveRef,
    transcriptCacheRef,
    showToast,
  } = deps;
  const {
    editorOwner,
    runEditorWrite,
    refreshProviderModels,
    invalidateResourceReads,
    invalidateProviderCatalog,
    runResourceWrite,
    invalidateModelRefresh,
    modelProjectionOwner,
    acceptModelResources,
  } = coord;

  /** 选中并加载某个来源下的模型列表；同一来源只请求一次。 */
  async function loadProviderModels(providerId: string) {
    setExpandedProvider(providerId);
    setModelQuery('');
    if (!providerModels[providerId] || providerCatalogState[providerId]?.loading || providerCatalogState[providerId]?.error) {
      try {
        await refreshProviderModels(providerId);
      } catch { /* The local directory keeps its error and retry action. */ }
    }
  }

  async function setEnabled(next: string[]) {
    await runResourceWrite('models', {
      summary: '模型启用状态已更新',
      write: cwd => window.piApi.setEnabledModels({ models: next, cwd }),
      apply: acceptModelResources,
      onCommitted: () => {
        setEnabledModels(next);
        const selected = new Set(next);
        setProviderModels(current => Object.fromEntries(Object.entries(current).map(([id, list]) => [id, list.map(model => ({ ...model, enabled: selected.has(model.id) }))])));
      },
    });
  }

  /** This remains available after dismissing a committed editor. It never writes config. */
  async function refreshSavedModelConfiguration() {
    if (modelRefreshLockRef.current || resourceWriteRef.current || resourceCommitRef.current || editorSaveRef.current) return;
    modelRefreshLockRef.current = true;
    const request = ++modelRefreshRequestRef.current;
    const cwd = workspaceRef.current;
    setModelRefreshBusy(true);
    try {
      const selectionOwner = modelProjectionOwner(cwd);
      const value = await window.piApi.refreshModels(cwd);
      if (request !== modelRefreshRequestRef.current || cwd !== workspaceRef.current) return;
      acceptModelResources(value, selectionOwner);
      for (const [id, revision] of providerCatalogRequestsRef.current) providerCatalogRequestsRef.current.set(id, revision + 1);
      setProviderModels({});
      setProviderCatalogState({});
      setExpandedProvider(null);
      showToast('模型配置已刷新');
    } catch (error) {
      if (request === modelRefreshRequestRef.current && cwd === workspaceRef.current) setModelRefreshError(errorText(error));
    } finally {
      if (request === modelRefreshRequestRef.current) { modelRefreshLockRef.current = false; setModelRefreshBusy(false); }
    }
  }

  function modelEditorRecovery(owner: ReturnType<typeof editorOwner>, providerId: string,
    projection: MutationProjection<ModelResourceSnapshot>, selectionOwner: ReturnType<typeof modelProjectionOwner>, revealProvider = false) {
    let needsRuntime = projection.status === 'error';
    let initialError = projection.status === 'error' ? projection.message : null;
    if (owner.current()) {
      providerCatalogRequestsRef.current.set(providerId, (providerCatalogRequestsRef.current.get(providerId) ?? 0) + 1);
      if (projection.status === 'ready') acceptModelResources(projection.value, selectionOwner);
      else {
        resourcePendingRef.current.models = true;
        setModelRefreshSummary('配置已保存');
        setModelRefreshError(projection.message);
      }
    } else {
      invalidateResourceReads();
      defaultModelWorkspaceRef.current = '';
      resourcePendingRef.current.models = true;
      setModelRefreshSummary('配置已保存');
      setModelRefreshError('请刷新当前模型配置。');
    }
    return async () => {
      // Report the actual failed phase before any user-requested retry.
      if (initialError) { const message = initialError; initialError = null; throw new Error(message); }
      if (!owner.current()) return;
      if (needsRuntime) {
        const selectionOwner = modelProjectionOwner(owner.cwd);
        const value = await window.piApi.refreshModels(owner.cwd);
        if (!owner.current()) return;
        acceptModelResources(value, selectionOwner);
        needsRuntime = false;
      }
      const request = (providerCatalogRequestsRef.current.get(providerId) ?? 0) + 1;
      providerCatalogRequestsRef.current.set(providerId, request);
      setProviderCatalogState(current => ({ ...current, [providerId]: { loading: true } }));
      try {
        const result = await window.piApi.providerModels(providerId);
        if (!owner.current() || providerCatalogRequestsRef.current.get(providerId) !== request) return;
        setProviderModels(current => ({ ...current, [providerId]: result.models }));
        setProviderCatalogState(current => ({ ...current, [providerId]: { loading: false } }));
        if (revealProvider) { setExpandedProvider(providerId); setModelQuery(''); }
      } catch (error) {
        if (owner.current() && providerCatalogRequestsRef.current.get(providerId) === request) {
          setProviderCatalogState(current => ({ ...current, [providerId]: { loading: false, error: errorText(error) } }));
        }
        throw error;
      } finally {
        if (!owner.current() && providerCatalogRequestsRef.current.get(providerId) === request) {
          invalidateProviderCatalog(providerId);
          setExpandedProvider(current => current === providerId ? null : current);
        }
      }
    };
  }

  /** 保存自定义模型，并刷新设置快照与模型目录。 */
  async function saveCustomModel(dismiss?: ModalDismiss) {
    if (customModel.reasoning && customModel.thinkingLevels.length === 0) {
      setEditorError('推理模型至少需要选择一个可用等级。');
      return;
    }
    await runEditorWrite(async owner => {
      invalidateModelRefresh();
      const providerId = customModel.providerId;
      const selectionOwner = modelProjectionOwner(owner.cwd);
      const pricing = customModel.pricingMode === 'inherit'
        ? null
        : customModel.pricingMode === 'auto'
          ? {
              billingMode: 'auto' as const,
              currency: customModel.pricingCurrency,
              input: Math.max(0, Number(customModel.pricingInput) || 0),
              output: Math.max(0, Number(customModel.pricingOutput) || 0),
              cacheRead: Math.max(0, Number(customModel.pricingCacheRead) || 0),
              cacheWrite: Math.max(0, Number(customModel.pricingCacheWrite) || 0),
            }
          : {
              billingMode: customModel.pricingMode,
              currency: customModel.pricingCurrency,
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
            };
      const result = await window.piApi.addCustomModel({
        editing: Boolean(editor?.editId), providerId,
        modelId: customModel.modelId, name: customModel.name || customModel.modelId,
        contextWindow: tokenInputAsInteger(String(customModel.contextWindow), tokenUnits.contextWindow),
        maxTokens: tokenInputAsInteger(String(customModel.maxTokens), tokenUnits.maxTokens),
        supportsImages: customModel.supportsImages, reasoning: customModel.reasoning,
        thinkingLevels: customModel.reasoning ? customModel.thinkingLevels : [],
        pricing,
        origin: customModel.origin, cwd: owner.cwd,
      });
      return modelEditorRecovery(owner, providerId, result.projection, selectionOwner);
    }, dismiss);
  }

  async function deleteCustomModel(providerId: string, model: ProviderModelInfo) {
    const restoring = model.origin === 'override';
    await runResourceWrite('models', {
      summary: restoring ? `「${model.name}」已恢复内置参数` : `模型「${model.name}」已删除`,
      confirm: {
        title: restoring ? '恢复内置模型参数？' : '删除模型？',
        description: restoring ? `移除「${model.name}」的自定义配置，并恢复 Pi 内置参数？` : `从「${providerId}」删除模型「${model.name}」？`,
        confirmLabel: restoring ? '恢复参数' : '删除模型', tone: 'danger',
      },
      write: cwd => window.piApi.removeCustomModel({ providerId, modelId: model.model, cwd }),
      apply: acceptModelResources,
      onCommitted: (projection) => {
        invalidateProviderCatalog(providerId);
        if (!restoring) {
          setModels(current => current.filter(item => item.id !== model.id));
          setEnabledModels(current => current.filter(id => id !== model.id));
        }
        if (projection.status === 'ready') {
          void refreshProviderModels(providerId).catch(() => {});
        } else {
          setExpandedProvider(current => current === providerId ? null : current);
        }
      },
    });
  }

  async function discoverProviderModels(providerId: string) {
    const cwd = workspaceRef.current;
    const request = (providerDiscoveryRequestsRef.current.get(providerId) ?? 0) + 1;
    providerDiscoveryRequestsRef.current.set(providerId, request);
    const current = () => cwd === workspaceRef.current && providerDiscoveryRequestsRef.current.get(providerId) === request;
    setProviderDiscovery(state => ({ ...state, [providerId]: { loading: true } }));
    try {
      const result = await window.piApi.discoverProviderModels(providerId);
      if (current()) setProviderDiscovery(state => ({ ...state, [providerId]: { endpoint: result.endpoint, models: result.models, selected: [] } }));
    } catch (error) {
      if (current()) setProviderDiscovery(state => ({ ...state, [providerId]: { error: errorText(error) } }));
    }
  }

  async function importProviderModels(providerId: string, discovered: DiscoveredModel[]) {
    if (!discovered.length) return;
    await runResourceWrite('models', {
      summary: `已添加 ${discovered.length} 个模型`,
      write: cwd => window.piApi.importProviderModels({ providerId, models: discovered, cwd }),
      apply: acceptModelResources,
      onCommitted: projection => {
        invalidateProviderCatalog(providerId);
        setProviderDiscovery(current => { const next = { ...current }; delete next[providerId]; return next; });
        if (projection.status === 'ready') {
          // Keep the current source and search in place. The catalog owns its read error and retry.
          void refreshProviderModels(providerId).catch(() => {});
        } else {
          setExpandedProvider(current => current === providerId ? null : current);
        }
      },
    });
  }

  /** 保存模型来源（新建或编辑），完成后重建模型目录。 */
  async function saveProvider(dismiss?: ModalDismiss) {
    await runEditorWrite(async owner => {
      invalidateModelRefresh();
      const providerId = providerDraft.providerId.trim();
      const selectionOwner = modelProjectionOwner(owner.cwd);
      const parsedMultiplier = Number(providerDraft.pricingMultiplier);
      const result = await window.piApi.addProvider({
        ...providerDraft,
        pricingMultiplier: Number.isFinite(parsedMultiplier) && parsedMultiplier > 0 ? parsedMultiplier : 1,
        quota: providerDraft.quota,
        editing: Boolean(editor?.editId),
        cwd: owner.cwd,
      });
      if (owner.current()) {
        setProviderDraft(current => ({ ...current, apiKey: '' }));
        setProviderModels(current => { const next = { ...current }; delete next[providerId]; return next; });
        setProviderDiscovery(current => { const next = { ...current }; delete next[providerId]; return next; });
      }
      return modelEditorRecovery(owner, providerId, result.projection, selectionOwner, !editor?.editId);
    }, dismiss);
  }

  /** 内联保存模型来源的连接、计费与额度配置。 */
  async function saveProviderInline(draft: ProviderDraft) {
    const providerId = draft.providerId.trim();
    const parsedMultiplier = Number(draft.pricingMultiplier);
    await runResourceWrite('models', {
      summary: `已保存「${draft.name.trim() || providerId}」配置`,
      write: cwd => window.piApi.addProvider({
        ...draft,
        pricingMultiplier: Number.isFinite(parsedMultiplier) && parsedMultiplier > 0 ? parsedMultiplier : 1,
        quota: draft.quota,
        editing: true,
        cwd,
      }),
      apply: acceptModelResources,
      onCommitted: (projection) => {
        invalidateProviderCatalog(providerId);
        setProviderDiscovery(current => { const next = { ...current }; delete next[providerId]; return next; });
        if (projection.status === 'ready') {
          void refreshProviderModels(providerId).catch(() => {});
        } else {
          setExpandedProvider(current => current === providerId ? null : current);
        }
      },
    });
  }

  async function toggleProvider(provider: SettingsSnapshot['providers'][number], enabled: boolean) {
    await runResourceWrite('models', {
      summary: `模型来源「${provider.name}」已${enabled ? '启用' : '停用'}`,
      write: cwd => window.piApi.setProviderEnabled({ providerId: provider.id, enabled, cwd }),
      apply: acceptModelResources,
      onCommitted: (projection) => {
        invalidateProviderCatalog(provider.id);
        setSettingsData(current => current ? { ...current, providers: current.providers.map(item => item.id === provider.id ? { ...item, enabled } : item) } : current);
        if (projection.status === 'ready') {
          void refreshProviderModels(provider.id).catch(() => {});
        } else {
          setExpandedProvider(current => current === provider.id ? null : current);
        }
      },
    });
  }

  async function deleteProvider(provider: SettingsSnapshot['providers'][number]) {
    await runResourceWrite('models', {
      summary: `模型来源「${provider.name}」已删除`,
      confirm: {
        title: '删除模型来源？',
        description: `「${provider.name}」的来源连接、${provider.models} 个模型配置和加密保存的凭据都会被删除，此操作不可撤销。`,
        confirmLabel: '删除来源', tone: 'danger',
      },
      write: cwd => window.piApi.removeProvider({ providerId: provider.id, cwd }),
      apply: acceptModelResources,
      onCommitted: () => {
        invalidateProviderCatalog(provider.id);
        setSettingsData(current => current ? { ...current, providers: current.providers.filter(item => item.id !== provider.id) } : current);
        setModels(current => current.filter(item => item.provider !== provider.id));
        setEnabledModels(current => current.filter(id => !id.startsWith(`${provider.id}/`)));
        setProviderDiscovery(current => { const next = { ...current }; delete next[provider.id]; return next; });
        setExpandedProvider(current => current === provider.id ? null : current);
      },
    });
  }

  /** 供模型选择器使用：拉取目录并同步到本地状态。 */
  async function loadModelCatalog(cwd = workspaceRef.current) {
    const request = ++catalogRequestRef.current;
    const generation = sessionLoadRef.current;
    const scope = `default:${cwd}`;
    const revision = modelRevisionRef.current.get(scope) ?? 0;
    const result = await window.piApi.models(cwd);
    if (cwd !== workspaceRef.current || request !== catalogRequestRef.current) return result;
    setModels(result.models);
    setEnabledModels(result.enabled ?? []);
    if (revision === (modelRevisionRef.current.get(scope) ?? 0) && !modelWritesRef.current.has(scope)) {
      const nextDefault = result.defaultSelection ?? result.selection;
      defaultModelWorkspaceRef.current = cwd;
      setDefaultModelSelection(nextDefault);
      if (!sessionRef.current && generation === sessionLoadRef.current) setModelSelection(nextDefault);
    }
    return result;
  }

  // Lock the authoritative scope across picker/settings entry points. A view
  // transition invalidates presentation, but must not launch concurrent writes.
  async function writeModelSelection(
    change: { modelRef: string } | { thinkingLevel: ThinkingLevel },
    defaults = false,
  ) {
    const cwd = workspaceRef.current;
    const id = defaults ? undefined : sessionRef.current?.id;
    const scope = id ? `session:${id}` : `default:${cwd}`;
    if (modelWritesRef.current.has(scope)) throw new Error('模型设置正在保存，请稍后再试。');
    modelWritesRef.current.add(scope);
    modelRevisionRef.current.set(scope, (modelRevisionRef.current.get(scope) ?? 0) + 1);
    if (id) transcriptCacheRef.current.delete(id);
    try {
      const result = id
        ? await window.piApi.conversationConfigure({ id, ...change })
        : 'modelRef' in change
          ? await window.piApi.setDefaultModel(change.modelRef, cwd)
          : await window.piApi.setDefaultThinkingLevel({ level: change.thinkingLevel, cwd });
      modelWriteResultsRef.current.set(scope, { revision: modelRevisionRef.current.get(scope) ?? 0, selection: result });
      if (cwd !== workspaceRef.current) return;
      if (!id) {
        defaultModelWorkspaceRef.current = cwd;
        setDefaultModelSelection(result);
      }
      if ((sessionRef.current?.id ?? undefined) !== id) return;
      setModelSelection(id ? { ...result, pending: turnActiveRef.current } : result);
    } finally {
      if (id) transcriptCacheRef.current.delete(id);
      modelWritesRef.current.delete(scope);
      modelRevisionRef.current.set(scope, (modelRevisionRef.current.get(scope) ?? 0) + 1);
    }
  }

  /** Settings always writes this workspace's defaults, never the open session. */
  async function saveDefaultSelection(change: { modelRef: string } | { thinkingLevel: ThinkingLevel }) {
    if (modelWritesRef.current.has(`default:${workspaceRef.current}`)) return;
    const cwd = workspaceRef.current;
    const request = settingsRequestRef.current;
    setDefaultModelBusy(true);
    setSettingsError(null);
    try {
      await writeModelSelection(change, true);
      if (cwd === workspaceRef.current && request === settingsRequestRef.current) showToast('默认模型设置已保存');
    } catch (error) {
      if (cwd === workspaceRef.current && request === settingsRequestRef.current) showToast(errorText(error), 'error');
    } finally {
      setDefaultModelBusy(modelWritesRef.current.has(`default:${workspaceRef.current}`));
    }
  }

  async function selectDefaultModel(next: string) {
    await saveDefaultSelection({ modelRef: next });
  }

  async function selectDefaultThinking(level: ThinkingLevel) {
    await saveDefaultSelection({ thinkingLevel: level });
  }

  return {
    loadProviderModels,
    setEnabled,
    refreshSavedModelConfiguration,
    modelEditorRecovery,
    saveCustomModel,
    deleteCustomModel,
    discoverProviderModels,
    importProviderModels,
    saveProvider,
    saveProviderInline,
    toggleProvider,
    deleteProvider,
    loadModelCatalog,
    writeModelSelection,
    saveDefaultSelection,
    selectDefaultModel,
    selectDefaultThinking,
  };
}

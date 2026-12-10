/**
 * 资源读写协调、投影失效与统一编辑器生命周期。
 *
 * 供模型、MCP、技能设置动作共享同一把写锁与编辑器事务语义。
 */
import { emptyProviderQuota } from "../../types/provider-quota";
import type { ActionConfirmOptions } from "../../shared/ui/ConfirmDialog";
import type { ModalDismiss } from "../../shared/ui/useModalDialog";
import type { CommittedProjection, MutationProjection } from "../../types/mutation-types";
import type { ModelResourceSnapshot } from "../../types/global.d";
import type { SettingsEditor, SettingsSnapshot } from "../layout/app-types";
import type { ConcreteThinkingLevel } from "../../types/model-types";
import { concreteThinkingLevels } from "../../types/model-types";
import {
  DEFAULT_MODEL_THINKING_LEVELS,
  emptyCustomModelConfig,
  emptyMediaModels,
  type ProviderModelInfo,
} from "../../features/models/model-settings-types";
import { errorText } from "../../shared/lib/error-text";
import {
  automaticTokenUnit,
  convertTokenInput,
  tokenInputValue,
  type TokenField,
  type TokenUnit,
} from "../../shared/lib/token-units";
import type { AppSettingsDependencies } from "./useAppSettings";

export function useResourceCoordination(deps: AppSettingsDependencies) {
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
    defaultModelWorkspaceRef,
    settingsRequestRef,
    catalogRequestRef,
    settingsData,
    setSettingsData,
    setSettingsError,
    settingsLeaveConfirmation,
    actionConfirmation,
    editor,
    setEditor,
    setEditorError,
    editorLoading,
    setEditorLoading,
    setEditorSaving,
    setEditorCommitted,
    editorSaveRef,
    editorRecoveryRef,
    editorScopeRef,
    editorBaselineRef,
    editorDirtyRef,
    editorCloseRef,
    editorRequestRef,
    setResourceScope,
    setSkillWorkspace,
    setProviderDraft,
    mcpDraftRef,
    setMcpDraft,
    setMcpDraftState,
    setMcpTestResult,
    setMcpTesting,
    providerModels,
    setProviderModels,
    setModelRefreshError,
    setModelRefreshBusy,
    setModelRefreshSummary,
    setMcpRefreshError,
    setMcpRefreshSummary,
    setMcpRefreshBusy,
    setSkillRefreshError,
    setSkillRefreshSummary,
    setSkillRefreshBusy,
    skillRefreshRequestRef,
    skillRefreshLockRef,
    skillRefreshTargetsRef,
    extensionRefreshRequestRef,
    mcpRefreshRequestRef,
    mcpRefreshLockRef,
    resourceWriteRef,
    resourceCommitRef,
    resourcePendingRef,
    setResourceWriteBusy,
    modelRefreshLockRef,
    modelRefreshRequestRef,
    setProviderCatalogState,
    providerCatalogRequestsRef,
    providerDiscoveryRequestsRef,
    setCustomModel,
    tokenUnits,
    setTokenUnits,
    showToast,
    originalMcpArgsRef,
    mcpTestRequestRef,
    mcpTestLockRef,
  } = deps;

  function discardEditor() {
    editorRequestRef.current += 1;
    editorSaveRef.current = false;
    setEditorSaving(false);
    mcpTestRequestRef.current += 1;
    mcpTestLockRef.current = false;
    editorRecoveryRef.current = null;
    editorBaselineRef.current = null;
    editorDirtyRef.current = false;
    setEditor(null);
    setEditorError(null);
    setEditorCommitted(false);
    setMcpTesting(false);
    setMcpTestResult(null);
    // Drop entered secrets when their editor no longer owns a visible form.
    setProviderDraft(current => ({ ...current, apiKey: '' }));
    setMcpDraftState(current => {
      const next = { ...current, env: '', headers: '' };
      mcpDraftRef.current = next;
      return next;
    });
  }

  async function closeEditor(dismiss?: ModalDismiss) {
    if (editorSaveRef.current || editorCloseRef.current) return;
    const owner = editorRequestRef.current;
    editorCloseRef.current = true;
    try {
      if (editorDirtyRef.current && !await settingsLeaveConfirmation.confirm({
        title: '丢弃未保存的更改？', description: '关闭后将丢弃本次编辑。',
        confirmLabel: '丢弃更改', cancelLabel: '继续编辑', tone: 'danger',
      })) return;
      const finish = () => {
        if (owner === editorRequestRef.current && !editorSaveRef.current) discardEditor();
      };
      if (dismiss) await dismiss(finish); else finish();
    } finally { editorCloseRef.current = false; }
  }

  function editorOwner() {
    const generation = editorRequestRef.current;
    const cwd = editorScopeRef.current;
    return { cwd, current: () => generation === editorRequestRef.current && cwd === workspaceRef.current };
  }

  async function finishEditorRefresh(owner: ReturnType<typeof editorOwner>, refresh: () => Promise<void>, dismiss?: ModalDismiss) {
    try {
      await refresh();
      if (!owner.current()) return;
      const finish = () => {
        if (!owner.current()) return;
        if (editor?.kind !== 'skill') showToast('已保存');
        discardEditor();
      };
      if (dismiss) await dismiss(finish); else finish();
    } catch (error) {
      if (owner.current()) setEditorError(`保存已完成，但列表刷新失败。${errorText(error)}`);
    }
  }

  async function runEditorWrite(write: (owner: ReturnType<typeof editorOwner>) => Promise<(() => Promise<void>) | null>, dismiss?: ModalDismiss) {
    if (!editor || editorLoading || editorSaveRef.current || editorRecoveryRef.current || resourceWriteRef.current || resourceCommitRef.current) return;
    const owner = editorOwner();
    if (!owner.current()) return;
    editorSaveRef.current = true;
    invalidateResourceReads();
    setEditorSaving(true);
    setEditorError(null);
    const commitOwner = { cwd: owner.cwd };
    resourceCommitRef.current = commitOwner;
    setResourceWriteBusy(true);
    try {
      let refresh: (() => Promise<void>) | null;
      try { refresh = await write(owner); }
      finally {
        if (resourceCommitRef.current === commitOwner) resourceCommitRef.current = null;
        setResourceWriteBusy(Boolean(resourceWriteRef.current || resourceCommitRef.current));
      }
      if (!owner.current() || !refresh) return;
      editorRecoveryRef.current = refresh;
      setEditorCommitted(true);
      editorDirtyRef.current = false;
      await finishEditorRefresh(owner, refresh, dismiss);
    } catch (error) {
      if (owner.current()) setEditorError(errorText(error));
    } finally {
      if (owner.current()) { editorSaveRef.current = false; setEditorSaving(false); }
    }
  }

  async function retryEditorRefresh(dismiss?: ModalDismiss) {
    const refresh = editorRecoveryRef.current;
    if (!refresh || editorSaveRef.current) return;
    const owner = editorOwner();
    if (!owner.current()) return;
    editorSaveRef.current = true;
    setEditorSaving(true);
    setEditorError(null);
    try { await finishEditorRefresh(owner, refresh, dismiss); }
    finally { if (owner.current()) { editorSaveRef.current = false; setEditorSaving(false); } }
  }

  /**
   * 打开某个资源的编辑弹窗。
   * 用 request id 防竞态：用户在加载完成前关掉弹窗，旧请求的结果会被丢弃。
   */
  async function openEditor(kind: SettingsEditor['kind'], editId?: string, providerId?: string, reload = false) {
    if (editorSaveRef.current || resourceWriteRef.current || resourceCommitRef.current) return;
    const request = ++editorRequestRef.current;
    const scope = workspaceRef.current;
    editorScopeRef.current = scope;
    const current = () => request === editorRequestRef.current && scope === workspaceRef.current;
    editorBaselineRef.current = null;
    editorRecoveryRef.current = null;
    setEditorCommitted(false);
    setEditor({ kind, editId, providerId });
    setEditorError(null);
    setEditorLoading(Boolean(editId && kind !== 'skill'));
    setResourceScope('user');
    setSkillWorkspace(workspace);
    setMcpTestResult(null);
    setMcpTesting(false);
    originalMcpArgsRef.current = null;
    setProviderDraft({
      providerId: '',
      name: '',
      baseUrl: '',
      api: 'openai-completions',
      apiKey: '',
      icon: '',
      modelsUrl: '',
      quota: emptyProviderQuota(),
      mediaModels: emptyMediaModels(),
      billingMode: 'auto',
      pricingMultiplier: '1',
      pricingCurrency: '',
      allowInferredPricing: true,
    });
    setMcpDraft({
      name: '',
      transport: 'stdio',
      command: '',
      args: '',
      cwd: '',
      url: '',
      description: '',
      env: '',
      headers: '',
      exposure: 'deferred',
      timeoutSeconds: '60',
      toolExposure: '',
      clearEnv: false,
      clearHeaders: false,
    });
    setCustomModel({ ...emptyCustomModelConfig(), providerId: providerId || '' });
    setTokenUnits({ contextWindow: 'k', maxTokens: 'k' });
    try {
      if (kind === 'provider' && editId) {
        const config = await window.piApi.providerConfig(editId);
        if (current()) setProviderDraft({
          ...config,
          apiKey: '',
          quota: config.quota ?? emptyProviderQuota(),
          mediaModels: config.mediaModels ?? emptyMediaModels(),
          billingMode: config.billingMode ?? 'auto',
          pricingMultiplier: String(config.pricingMultiplier ?? 1),
          pricingCurrency: config.pricingCurrency ?? '',
          allowInferredPricing: config.allowInferredPricing ?? true,
        });
      }
      if (kind === 'mcp' && editId) {
        const config = await window.piApi.mcpConfig(editId);
        if (current()) {
          originalMcpArgsRef.current = config.args;
          setMcpDraft({
            name: config.name,
            transport: config.transport,
            command: config.command,
            args: config.args.join('\n'),
            cwd: config.cwd || '',
            url: config.url,
            description: config.description,
            env: config.env,
            headers: config.headers,
            exposure: config.exposure,
            timeoutSeconds: String(config.timeoutSeconds),
            toolExposure: Object.entries(config.toolExposure || {})
              .map(([pattern, exposure]) => `${pattern}=${exposure}`)
              .join('\n'),
            clearEnv: false,
            clearHeaders: false,
          });
        }
      }
      if (kind === 'model' && editId && providerId) {
        const modelsForProvider = (!reload && providerModels[providerId])
          || await refreshProviderModels(providerId);
        const model = modelsForProvider.find((item) => item.model === editId);
        const config = settingsData?.customModels?.find((item) => item.providerId === providerId && item.modelId === editId);
        const effective = model || config;
        if (!effective) throw new Error('模型配置已不可用，请刷新模型列表后重试。');
        if (effective) {
          const contextUnit = automaticTokenUnit(effective.contextWindow);
          const maxUnit = automaticTokenUnit(effective.maxTokens);
          if (current()) {
            setTokenUnits({ contextWindow: contextUnit, maxTokens: maxUnit });
            const existingPricing = model?.pricing ?? null;
            setCustomModel({
              providerId,
              modelId: editId,
              name: effective.name || editId,
              contextWindow: tokenInputValue(effective.contextWindow, contextUnit),
              maxTokens: tokenInputValue(effective.maxTokens, maxUnit),
              supportsImages: Boolean(effective.supportsImages),
              reasoning: Boolean(effective.reasoning),
              thinkingLevels: effective.thinkingLevels?.length
                ? effective.thinkingLevels
                : effective.reasoning
                  ? [...DEFAULT_MODEL_THINKING_LEVELS]
                  : [],
              origin: model?.origin || config?.origin || 'builtin',
              pricingMode: existingPricing ? existingPricing.billingMode : 'inherit',
              pricingCurrency: existingPricing?.currency || 'USD',
              pricingInput: existingPricing ? String(existingPricing.input ?? '') : '',
              pricingOutput: existingPricing ? String(existingPricing.output ?? '') : '',
              pricingCacheRead: existingPricing ? String(existingPricing.cacheRead ?? '') : '',
              pricingCacheWrite: existingPricing ? String(existingPricing.cacheWrite ?? '') : '',
            });
          }
        }
      }
    } catch (error) {
      if (current()) setEditorError(errorText(error));
    } finally { if (current()) setEditorLoading(false); }
  }

  function openModelEditor(providerId: string, model?: ProviderModelInfo) {
    void openEditor('model', model?.model, providerId);
  }

  /** 切换单位时同步换算当前值，避免用户切换后还要重新抄一遍数字。 */
  function changeTokenUnit(field: TokenField, unit: TokenUnit) {
    const previousUnit = tokenUnits[field];
    if (previousUnit === unit) return;
    setCustomModel((current) => ({
      ...current,
      [field]: convertTokenInput(String(current[field] ?? ''), previousUnit, unit),
    }));
    setTokenUnits((current) => ({ ...current, [field]: unit }));
  }

  async function refreshProviderModels(providerId: string) {
    const cwd = workspaceRef.current;
    const request = (providerCatalogRequestsRef.current.get(providerId) ?? 0) + 1;
    providerCatalogRequestsRef.current.set(providerId, request);
    setProviderCatalogState((current) => ({ ...current, [providerId]: { loading: true } }));
    try {
      const result = await window.piApi.providerModels(providerId);
      if (cwd === workspaceRef.current && providerCatalogRequestsRef.current.get(providerId) === request) {
        setProviderModels((current) => ({ ...current, [providerId]: result.models }));
        setProviderCatalogState((current) => ({ ...current, [providerId]: { loading: false } }));
      }
      return result.models;
    } catch (error) {
      if (cwd === workspaceRef.current && providerCatalogRequestsRef.current.get(providerId) === request) {
        setProviderCatalogState((current) => ({ ...current, [providerId]: { loading: false, error: errorText(error) } }));
      }
      throw error;
    }
  }

  function toggleModelReasoning(reasoning: boolean) {
    setCustomModel((current) => ({
      ...current,
      reasoning,
      thinkingLevels: reasoning
        ? current.thinkingLevels.length > 0
          ? current.thinkingLevels
          : [...DEFAULT_MODEL_THINKING_LEVELS]
        : [],
    }));
  }

  function toggleModelThinkingLevel(level: ConcreteThinkingLevel) {
    setCustomModel((current) => {
      const selected = current.thinkingLevels.includes(level);
      if (selected && current.thinkingLevels.length === 1) {
        setEditorError('推理模型至少需要保留一个可用等级。');
        return current;
      }
      setEditorError(null);
      return {
        ...current,
        thinkingLevels: selected
          ? current.thinkingLevels.filter((item) => item !== level)
          : concreteThinkingLevels.filter((item) => item === level || current.thinkingLevels.includes(item)),
      };
    });
  }

  function invalidateMcpRefresh() {
    mcpRefreshRequestRef.current += 1;
    mcpRefreshLockRef.current = false;
    setMcpRefreshBusy(false);
  }

  function invalidateResourceReads() {
    extensionRefreshRequestRef.current += 1;
    invalidateModelRefresh();
    invalidateMcpRefresh();
    skillRefreshRequestRef.current += 1;
    skillRefreshLockRef.current = false;
    setSkillRefreshBusy(false);
    settingsRequestRef.current += 1;
    catalogRequestRef.current += 1;
  }

  function invalidateProviderCatalog(providerId: string) {
    providerDiscoveryRequestsRef.current.set(providerId, (providerDiscoveryRequestsRef.current.get(providerId) ?? 0) + 1);
    providerCatalogRequestsRef.current.set(providerId, (providerCatalogRequestsRef.current.get(providerId) ?? 0) + 1);
    setProviderModels(current => { const next = { ...current }; delete next[providerId]; return next; });
    setProviderCatalogState(current => { const next = { ...current }; delete next[providerId]; return next; });
  }

  function acceptMcpResources(snapshot: SettingsSnapshot) {
    settingsRequestRef.current += 1;
    setSettingsData(current => current ? { ...current, mcp: snapshot.mcp } : snapshot);
    resourcePendingRef.current.mcp = false;
    setMcpRefreshError(null);
  }

  /** One lock covers confirmation and mutation. A committed error only enables read recovery. */
  async function runResourceWrite<T>(domain: 'models' | 'mcp' | 'skills', options: {
    summary: string;
    confirm?: ActionConfirmOptions;
    write: (cwd: string) => Promise<CommittedProjection<T>>;
    apply: (value: T, owner: ReturnType<typeof modelProjectionOwner>) => void;
    onCommitted?: (projection: MutationProjection<T>) => void;
  }) {
    if (resourceWriteRef.current || resourceCommitRef.current || editorSaveRef.current || resourcePendingRef.current[domain]) return;
    const owner = { cwd: workspaceRef.current };
    resourceWriteRef.current = owner;
    setResourceWriteBusy(true);
    const current = () => resourceWriteRef.current === owner && workspaceRef.current === owner.cwd;
    let committed = false;
    const report = (message: string) => {
      resourcePendingRef.current[domain] = true;
      if (domain === 'models') { setModelRefreshSummary(options.summary); setModelRefreshError(message); }
      else if (domain === 'mcp') { setMcpRefreshSummary(options.summary); setMcpRefreshError(message); }
      else reportSkillRefresh(owner.cwd, options.summary, message);
    };
    try {
      if (options.confirm && !await actionConfirmation.confirm(options.confirm)) return;
      if (!current()) return;
      invalidateResourceReads();
      setSettingsError(null);
      const modelOwner = modelProjectionOwner(owner.cwd);
      resourceCommitRef.current = owner;
      const result = await options.write(owner.cwd);
      if (!current()) {
        invalidateResourceReads();
        if (domain === 'skills') reportSkillRefresh(owner.cwd, options.summary, '请刷新当前技能状态。');
        else {
          resourcePendingRef.current[domain] = true;
          if (domain === 'models') { setModelRefreshSummary(options.summary); setModelRefreshError('请刷新当前模型配置。'); defaultModelWorkspaceRef.current = ''; }
          else { setMcpRefreshSummary(options.summary); setMcpRefreshError('请刷新当前 MCP 状态。'); }
        }
        return;
      }
      committed = true;
      settingsRequestRef.current += 1;
      if (domain === 'models') { catalogRequestRef.current += 1; defaultModelWorkspaceRef.current = ''; }
      options.onCommitted?.(result.projection);
      if (result.projection.status === 'error') report(result.projection.message);
      else { options.apply(result.projection.value, modelOwner); showToast(options.summary, 'success'); }
    } catch (error) {
      if (!current()) return;
      if (committed) report('操作已完成，列表暂时无法更新。请重试刷新。');
      else showToast(errorText(error), 'error');
    } finally {
      if (resourceCommitRef.current === owner) resourceCommitRef.current = null;
      if (resourceWriteRef.current === owner) resourceWriteRef.current = null;
      setResourceWriteBusy(Boolean(resourceWriteRef.current || resourceCommitRef.current));
    }
  }

  function reportSkillRefresh(cwd: string, summary: string, message: string) {
    skillRefreshTargetsRef.current.add(cwd);
    resourcePendingRef.current.skills = true;
    setSkillRefreshSummary(summary);
    setSkillRefreshError(message);
  }

  function acceptSkillResources(snapshot: SettingsSnapshot, completedCwd = workspaceRef.current) {
    settingsRequestRef.current += 1;
    setSettingsData(current => current ? { ...current, skills: snapshot.skills, skillErrors: snapshot.skillErrors } : snapshot);
    skillRefreshTargetsRef.current.delete(completedCwd);
    if (!skillRefreshTargetsRef.current.size) {
      resourcePendingRef.current.skills = false;
      setSkillRefreshError(null);
    }
  }

  function invalidateModelRefresh() {
    modelRefreshRequestRef.current += 1;
    modelRefreshLockRef.current = false;
    setModelRefreshBusy(false);
  }

  function modelProjectionOwner(cwd = workspaceRef.current) {
    const scope = `default:${cwd}`;
    return { cwd, scope, revision: modelRevisionRef.current.get(scope) ?? 0, generation: sessionLoadRef.current };
  }

  function acceptModelResources(value: ModelResourceSnapshot, owner: ReturnType<typeof modelProjectionOwner>) {
    settingsRequestRef.current += 1;
    catalogRequestRef.current += 1;
    setSettingsData(current => current ? { ...current, providers: value.settings.providers, customModels: value.settings.customModels, enabledModels: value.settings.enabledModels, model: value.settings.model } : value.settings);
    setModels(value.models.models);
    setEnabledModels(value.models.enabled ?? value.settings.enabledModels);
    if (owner.cwd === workspaceRef.current && owner.revision === (modelRevisionRef.current.get(owner.scope) ?? 0) && !modelWritesRef.current.has(owner.scope)) {
      const selection = value.models.defaultSelection ?? value.models.selection;
      defaultModelWorkspaceRef.current = owner.cwd;
      setDefaultModelSelection(selection);
      if (!sessionRef.current && owner.generation === sessionLoadRef.current) setModelSelection(selection);
    }
    setModelRefreshError(null);
    resourcePendingRef.current.models = false;
  }

  return {
    discardEditor,
    closeEditor,
    editorOwner,
    finishEditorRefresh,
    runEditorWrite,
    retryEditorRefresh,
    openEditor,
    openModelEditor,
    changeTokenUnit,
    refreshProviderModels,
    toggleModelReasoning,
    toggleModelThinkingLevel,
    invalidateMcpRefresh,
    invalidateResourceReads,
    invalidateProviderCatalog,
    acceptMcpResources,
    runResourceWrite,
    reportSkillRefresh,
    acceptSkillResources,
    invalidateModelRefresh,
    modelProjectionOwner,
    acceptModelResources,
  };
}

export type ResourceCoordination = ReturnType<typeof useResourceCoordination>;

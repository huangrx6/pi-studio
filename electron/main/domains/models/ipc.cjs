/**
 * Model-source IPC backed entirely by Studio SQLite.
 *
 * Mutations rebuild the live pi-ai Models instance. Durable reads that
 * instance through a getter, so newly saved keys and catalogs are available to
 * the next request without reopening the harness.
 */

const { ipcMain } = require('electron');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { encryptValueAsync, providerCredential, resolveProviderCredential } = require('../secrets/index.cjs');
const { getRuntimePolicy } = require('../../core/app-settings.cjs');
const { autoCompactReserveTokens } = require('../harness/index.cjs');
const {
  getStudioModelsRuntime,
  rebuildStudioModels,
  withProviderCredentialLock,
  invalidateProviderCredentials,
} = require('./studio-models.cjs');
const {
  availableModels,
  persistDefaultModel,
  persistDefaultThinkingLevel,
  resolveProviderApiKey,
  supportedThinkingLevels,
} = require('./models.cjs');
const { normalizeProviderQuota, previewQuota } = require('./provider-quota-config.cjs');
const { isMediaModel, normalizeMediaModels } = require('./media-model-config.cjs');
const { createProviderQuotaMonitor } = require('./provider-quota.cjs');
const { settingsSnapshot } = require('../../services/settings.cjs');
const { DEFAULT_CWD, getWindow } = require('../../core/state.cjs');
const { fetchProviderModelDiscovery, httpUrl } = require('./model-discovery.cjs');
const {
  effectiveThinkingLevels,
} = require('./thinking-levels.cjs');
const {
  getModelsDevCacheInfo,
  loadCachedModelsDevCatalog,
  loadModelsDevCatalog,
  mergeDiscoveredModelMetadata,
  automaticThinking,
  modelSources,
  storedModelMetadata,
  validModelApi,
} = require('./model-metadata.cjs');
const {
  normalizeModelPricingConfig,
  normalizeProviderBillingConfig,
  resolveModelPricing,
} = require('../usage/index.cjs');
const {
  readUsageCurrencySettings,
  recalculateModelCosts,
} = require('../usage/index.cjs');

function modelPricingInput(input) {
  if (input === null) return null;
  const pricing = normalizeModelPricingConfig(input);
  if (!pricing || (input?.pricingMultiplier !== undefined && pricing.pricingMultiplier === undefined)) {
    throw new Error('请选择模型计费方式，倍率须在 0.0001 到 1000 之间，且不能与手填单价同时使用。');
  }
  return pricing;
}

function pricingSummary({ pricingStatus, currency, rates, providerMultiplier, modelMultiplier, inferred, matchedRef }) {
  return {
    pricingStatus, currency, rates, providerMultiplier, matchedRef,
    ...(modelMultiplier !== undefined ? { modelMultiplier } : {}),
    ...(inferred ? { inferred } : {}),
  };
}

function normalizeUrl(value, label = '模型列表地址') {
  const url = typeof value === 'string' ? value.trim() : '';
  if (url && !httpUrl(url)) throw new Error(`${label}必须是有效的 HTTP 或 HTTPS 地址`);
  return url;
}

function providerIdOf(value) {
  const id = typeof value === 'string' ? value.trim() : '';
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(id)) throw new Error('模型来源 ID 格式无效');
  return id;
}

async function setDefaultModel(modelRef) {
  const runtime = await getStudioModelsRuntime();
  return persistDefaultModel(runtime, modelRef);
}

async function setDefaultThinkingLevel(level) {
  const runtime = await getStudioModelsRuntime();
  return persistDefaultThinkingLevel(runtime, level);
}

async function rebuildAndRefresh(cwd = DEFAULT_CWD) {
  await rebuildStudioModels();
  return {
    models: await availableModels(),
    settings: await settingsSnapshot(cwd),
  };
}

const MODEL_REFRESH_ERROR = '模型运行时或设置列表刷新失败，请重试刷新。';

async function refreshModelsProjection(cwd) {
  try {
    return await rebuildAndRefresh(cwd);
  } catch {
    // Runtime/provider errors can contain connection details. Never return the
    // raw cause, credentials, or a failed projection as though the write failed.
    throw new Error(MODEL_REFRESH_ERROR);
  }
}

async function committedModelsProjection(cwd) {
  try {
    return { committed: true, projection: { status: 'ready', value: await refreshModelsProjection(cwd) } };
  } catch {
    return { committed: true, projection: { status: 'error', message: MODEL_REFRESH_ERROR } };
  }
}

function thinkingMetadataSource(source, fallback) {
  if (source === 'provider') return 'provider';
  if (source === 'imported') return 'resolved';
  if (['catalog', 'auto', 'unknown'].includes(source)) return 'auto';
  return fallback;
}

function registerModelsIpc() {
  const quotaMonitor = createProviderQuotaMonitor({
    getProvider: id => getStudioDatabase().getProvider(id),
    readKey: resolveProviderApiKey,
    async readReference(reference) {
      const db = getStudioDatabase();
      return (await resolveProviderCredential(providerCredential(reference, db), db)).key;
    },
  });
  function invalidateQuota(id) {
    quotaMonitor.invalidate(id);
    const window = getWindow();
    if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return;
    try {
      window.webContents.send('pi:provider-quota-invalidated', id);
    } catch {
      // The provider change has already committed even if the window closed.
    }
  }

  ipcMain.handle('pi:provider-quota', (_event, { providerId, refresh } = {}) =>
    quotaMonitor.read(providerIdOf(providerId), refresh === true));
  ipcMain.handle('pi:provider-quota-fields', (_event, input = {}) =>
    quotaMonitor.inspect(providerIdOf(input.providerId), input));
  ipcMain.handle('pi:preview-quota-mapping', (_event, input) => previewQuota(input));
  ipcMain.handle('pi:models', async () => availableModels());
  ipcMain.handle('pi:models-refresh', async (_event, cwd, refreshCatalog) => {
    if (refreshCatalog === true) await loadModelsDevCatalog({ force: true }).catch(() => []);
    return refreshModelsProjection(cwd);
  });
  ipcMain.handle('pi:set-model', async (_event, modelRef) => setDefaultModel(modelRef));
  ipcMain.handle('pi:set-default-model', async (_event, modelRef) => setDefaultModel(modelRef));
  ipcMain.handle('pi:set-thinking-level', async (_event, { level } = {}) => setDefaultThinkingLevel(level));
  ipcMain.handle('pi:set-default-thinking-level', async (_event, { level } = {}) => setDefaultThinkingLevel(level));

  ipcMain.handle('pi:model-pricing-overview', async (_event, { forceRefresh = false } = {}) => {
    const db = getStudioDatabase();
    let remoteCatalog = [];
    if (forceRefresh === true) {
      remoteCatalog = await loadModelsDevCatalog({ force: true });
      await rebuildStudioModels().catch(() => {});
    } else {
      remoteCatalog = loadCachedModelsDevCatalog();
      if (remoteCatalog.length === 0) {
        remoteCatalog = await loadModelsDevCatalog().catch(() => []);
      }
    }
    const runtime = await getStudioModelsRuntime();
    const metadataCatalogs = [
      remoteCatalog,
      runtime.officialCatalog,
    ];
    const currency = readUsageCurrencySettings(db);
    const cacheInfo = getModelsDevCacheInfo();
    const providers = db.listProviders();
    const defaultModelRef = db.getSetting('default_model') || '';
    const items = [];
    for (const provider of providers) {
      const models = db.listModels(provider.id);
      for (const model of models) {
        const sources = modelSources(metadataCatalogs, {
          providerId: provider.id,
          baseUrl: provider.baseUrl,
          modelId: model.modelId,
        });
        const metadata = storedModelMetadata(model, sources);
        const runtimeModel = runtime.models.getModel(model.providerId, model.modelId);
        const effectivePricing = resolveModelPricing({
          provider,
          modelId: model.modelId,
          modelRow: model,
          exactCatalogSources: sources,
          allCatalogs: metadataCatalogs,
          fxRate: currency.usdToCnyRate,
        });
        const standardPricing = resolveModelPricing({
          provider: {
            ...provider,
            billingMode: 'auto',
            pricingMultiplier: 1,
            pricingCurrency: '',
            allowInferredPricing: true,
          },
          modelId: model.modelId,
          modelRow: { ...model, pricing: null },
          exactCatalogSources: sources,
          allCatalogs: metadataCatalogs,
          fxRate: currency.usdToCnyRate,
        });
        const ref = `${model.providerId}/${model.modelId}`;
        items.push({
          id: ref,
          providerId: provider.id,
          providerName: provider.name,
          providerIcon: provider.icon || '',
          providerEnabled: provider.enabled !== false,
          providerBillingMode: provider.billingMode || 'auto',
          providerMultiplier: Number(provider.pricingMultiplier) || 1,
          modelId: model.modelId,
          name: metadata.name,
          enabled: Boolean(model.enabled) && provider.enabled !== false,
          isDefault: ref === defaultModelRef,
          contextWindow: metadata.contextWindow,
          maxTokens: metadata.maxTokens,
          supportsImages: Boolean(metadata.supportsImages),
          reasoning: Boolean(runtimeModel?.reasoning ?? metadata.reasoning),
          thinkingLevels: runtimeModel && metadata.reasoning
            ? supportedThinkingLevels(runtimeModel, runtime)
            : effectiveThinkingLevels(metadata.thinkingLevels, metadata.reasoning),
          pricing: model.pricing ?? null,
          effectivePricing: pricingSummary(effectivePricing),
          standardPricing: pricingSummary(standardPricing),
          origin: model.source === 'builtin' ? 'builtin' : model.source === 'override' ? 'override' : 'configured',
        });
      }
    }
    items.sort((a, b) => Number(b.enabled) - Number(a.enabled)
      || a.providerName.localeCompare(b.providerName)
      || a.name.localeCompare(b.name)
      || a.id.localeCompare(b.id));
    return {
      currency,
      catalogUpdatedAt: cacheInfo.fetchedAt,
      providers: providers.map((provider) => ({
        id: provider.id,
        name: provider.name,
        icon: provider.icon || '',
        enabled: provider.enabled !== false,
        billingMode: provider.billingMode || 'auto',
        pricingMultiplier: Number(provider.pricingMultiplier) || 1,
        pricingCurrency: provider.pricingCurrency || '',
        allowInferredPricing: provider.allowInferredPricing !== false,
      })),
      items,
    };
  });

  ipcMain.handle('pi:provider-models', async (_event, providerId) => {
    const db = getStudioDatabase();
    const provider = db.getProvider(providerId);
    if (!provider) throw new Error('模型来源不存在');
    const runtime = await getStudioModelsRuntime();
    const metadataCatalogs = [
      loadCachedModelsDevCatalog(),
      runtime.officialCatalog,
    ];
    return {
      billingMode: provider.billingMode || 'auto',
      pricingMultiplier: provider.pricingMultiplier ?? 1,
      models: db.listModels(providerId).map((model) => {
        const sources = modelSources(metadataCatalogs, {
          providerId: provider.id,
          baseUrl: provider.baseUrl,
          modelId: model.modelId,
        });
        const metadata = storedModelMetadata(model, sources);
        const runtimeModel = runtime.models.getModel(model.providerId, model.modelId);
        const { usdToCnyRate } = readUsageCurrencySettings(db);
        const effectivePricing = resolveModelPricing({
          provider,
          modelId: model.modelId,
          modelRow: model,
          exactCatalogSources: sources,
          allCatalogs: metadataCatalogs,
          fxRate: usdToCnyRate,
        });
        return {
          id: `${model.providerId}/${model.modelId}`,
          model: model.modelId,
          name: metadata.name,
          enabled: model.enabled,
          contextWindow: metadata.contextWindow,
          maxTokens: metadata.maxTokens,
          supportsImages: Boolean(metadata.supportsImages),
          thinkingSource: metadata.thinkingSource,
          reasoning: Boolean(runtimeModel?.reasoning ?? metadata.reasoning),
          thinkingLevels: runtimeModel && metadata.reasoning
            ? supportedThinkingLevels(runtimeModel, runtime)
            : effectiveThinkingLevels(metadata.thinkingLevels, metadata.reasoning),
          pricing: model.pricing ?? null,
          effectivePricing: pricingSummary(effectivePricing),
          origin: model.source === 'builtin' ? 'builtin' : model.source === 'override' ? 'override' : 'configured',
          deletable: model.source !== 'builtin',
        };
      }).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
    };
  });

  ipcMain.handle('pi:context-policy', async (_event, { modelRef } = {}) => {
    const ref = typeof modelRef === 'string' ? modelRef.trim() : '';
    const slash = ref.indexOf('/');
    const providerId = slash > 0 ? ref.slice(0, slash) : '';
    const modelId = slash > 0 ? ref.slice(slash + 1) : '';
    const model = providerId && modelId
      ? getStudioDatabase().getModel(providerId, modelId)
      : undefined;
    const policy = getRuntimePolicy().compaction;
    const contextWindow = Math.max(0, Number(model?.contextWindow) || 0);
    return {
      modelRef: ref,
      contextWindow,
      autoCompactPercent: policy.autoCompactPercent,
      // 当前模型实际生效的自动压缩阈值；未知窗口或阈值关闭时为 null。
      compactAtTokens: contextWindow > 0 && policy.enabled && policy.autoCompactPercent > 0
        ? contextWindow - autoCompactReserveTokens(contextWindow, policy.autoCompactPercent)
        : null,
    };
  });

  ipcMain.handle('pi:provider-config', async (_event, providerId) => {
    const db = getStudioDatabase();
    const provider = db.getProvider(providerId);
    if (!provider) throw new Error('模型来源不存在');
    const credential = await db.readCredentialAsync(providerId);
    return {
      providerId: provider.id,
      savedSecretName: credential?.type === 'api_key' ? credential.secretName : undefined,
      name: provider.name,
      baseUrl: provider.baseUrl,
      api: provider.api,
      icon: provider.icon,
      modelsUrl: provider.modelsUrl,
      quota: provider.quota,
      mediaModels: provider.mediaModels,
      billingMode: provider.billingMode,
      pricingMultiplier: provider.pricingMultiplier,
      pricingCurrency: provider.pricingCurrency,
      allowInferredPricing: provider.allowInferredPricing,
      builtin: provider.builtin,
      enabled: provider.enabled,
    };
  });

  ipcMain.handle('pi:add-provider', async (_event, input = {}) => {
    const id = providerIdOf(input.providerId);
    const db = getStudioDatabase();
    const baseUrl = normalizeUrl(input.baseUrl, 'Base URL');
    const modelsUrl = normalizeUrl(input.modelsUrl);
    const mediaModels = input.mediaModels === undefined ? undefined : normalizeMediaModels(input.mediaModels);
    const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
    if (input.pricingMultiplier != null && (
      !Number.isFinite(input.pricingMultiplier) || input.pricingMultiplier < 0.0001 || input.pricingMultiplier > 1000
    )) throw new Error('来源默认倍率须在 0.0001 到 1000 之间。');
    const turnOffQuota = input.quota?.enabled === false;
    const quota = input.quota === undefined || turnOffQuota ? undefined : normalizeProviderQuota(input.quota);
    const credential = apiKey ? providerCredential(apiKey, db) : null;
    try {
      const syncWriter = Object.hasOwn(db, 'writeCredential');
      const encryptedCredential = credential && !syncWriter ? await encryptValueAsync(credential) : undefined;
      await withProviderCredentialLock(id, async () => {
        if (input.unlinkSecret === true) {
          const saved = await db.readCredentialAsync(id);
          if (credential || !saved?.secretName || saved.secretName !== input.savedSecretName) {
            throw new Error('密钥引用已变更，请重新打开来源配置。');
          }
        }
        db.transaction(() => {
          if (credential?.secretName) providerCredential(apiKey, db);
          const existing = db.getProvider(id);
          const api = validModelApi(input.api) || validModelApi(existing?.api) || 'openai-completions';
          const billing = normalizeProviderBillingConfig({
            billingMode: input.billingMode ?? existing?.billingMode,
            pricingMultiplier: input.pricingMultiplier ?? existing?.pricingMultiplier,
            pricingCurrency: input.pricingCurrency ?? existing?.pricingCurrency,
            allowInferredPricing: input.allowInferredPricing ?? existing?.allowInferredPricing,
          });
          db.upsertProvider({
            id,
            name: String(input.name || existing?.name || id).trim(),
            baseUrl,
            api,
            icon: String(input.icon || existing?.icon || ''),
            modelsUrl,
            mediaModels,
            quota: turnOffQuota ? (existing?.quota ? { ...existing.quota, enabled: false } : null) : quota,
            ...billing,
            builtin: existing?.builtin ?? false,
            enabled: input.enabled ?? existing?.enabled ?? true,
          });
          // Both rows share one synchronous SQLite transaction. Encryption failure
          // rolls back the provider too; empty input intentionally retains its key.
          if (input.unlinkSecret === true) {
            db.deleteCredential(id);
          } else if (encryptedCredential) {
            db.writeCredentialEnvelope(id, encryptedCredential, Date.now(), credential);
          } else if (credential && syncWriter) {
            db.writeCredential(id, credential);
          }
        });
      });
    } catch (error) {
      throw new Error(error?.code === 'SECURE_STORAGE_UNAVAILABLE'
        ? '系统安全存储不可用，模型来源与凭据均未更改。'
        : '模型来源保存失败，配置与凭据均未更改。请重试。');
    }
    invalidateQuota(id);
    return committedModelsProjection(input.cwd);
  });

  ipcMain.handle('pi:set-provider-enabled', async (_event, { providerId, enabled, cwd } = {}) => {
    const id = providerIdOf(providerId);
    const db = getStudioDatabase();
    if (!db.getProvider(id)) throw new Error('模型来源不存在');
    try { db.transaction(() => db.setProviderEnabled(id, enabled !== false)); }
    catch { throw new Error('模型来源启停失败，配置未更改。请重试。'); }
    invalidateQuota(id);
    return committedModelsProjection(cwd);
  });

  ipcMain.handle('pi:remove-provider', async (_event, { providerId, cwd } = {}) => {
    const id = providerIdOf(providerId);
    const db = getStudioDatabase();
    try {
      // deleteProvider owns its synchronous transaction. Queue it behind an
      // in-flight credential refresh; later modify calls check provider existence.
      await withProviderCredentialLock(id, () => {
        db.deleteProvider(id);
        invalidateProviderCredentials(id);
        invalidateQuota(id);
      });
    } catch { throw new Error('模型来源删除失败，配置与凭据均未更改。请重试。'); }
    return committedModelsProjection(cwd);
  });

  ipcMain.handle('pi:add-custom-model', async (_event, input = {}) => {
    const providerId = providerIdOf(input.providerId);
    const db = getStudioDatabase();
    const provider = db.getProvider(providerId);
    if (!provider) throw new Error('请先创建或选择模型来源');
    const modelId = typeof input.modelId === 'string' ? input.modelId.trim() : '';
    if (!modelId) throw new Error('模型 ID 不能为空');
    const existing = db.getModel(providerId, modelId);
    const pricing = input.pricing === undefined ? existing?.pricing ?? null : modelPricingInput(input.pricing);
    const reasoning = input.reasoning ?? existing?.reasoning ?? false;
    const thinkingLevels = effectiveThinkingLevels(
      input.thinkingLevels ?? existing?.thinkingLevels,
      reasoning,
    );
    try {
      db.transaction(() => db.upsertModel({
        providerId,
        modelId,
        name: String(input.name || existing?.name || modelId).trim(),
        api: validModelApi(input.api) || validModelApi(existing?.api) || validModelApi(provider.api) || 'openai-completions',
        contextWindow: Number(input.contextWindow) || existing?.contextWindow,
        maxTokens: Number(input.maxTokens) || existing?.maxTokens,
        supportsImages: input.supportsImages ?? existing?.supportsImages ?? false,
        reasoning,
        thinkingLevels,
        metadataSource: thinkingMetadataSource(input.thinkingSource, 'manual'),
        pricing,
        enabled: input.enabled ?? existing?.enabled ?? true,
        source: existing?.source === 'builtin' ? 'override' : existing?.source || 'custom',
      }));
    } catch {
      throw new Error('模型保存失败，配置未更改。请重试。');
    }
    return committedModelsProjection(input.cwd);
  });

  ipcMain.handle('pi:save-model-pricing', async (_event, input = {}) => {
    const providerId = providerIdOf(input.providerId);
    const modelId = typeof input.modelId === 'string' ? input.modelId.trim() : '';
    if (!modelId) throw new Error('模型 ID 不能为空');
    const db = getStudioDatabase();
    const provider = db.getProvider(providerId);
    if (!provider) throw new Error('模型来源不存在');
    const existing = db.getModel(providerId, modelId);
    const pricing = modelPricingInput(input.pricing);
    db.transaction(() => {
      if (existing) {
        db.upsertModel({
          ...existing,
          pricing,
          source: existing.source === 'builtin' ? 'override' : existing.source,
        });
      } else {
        db.upsertModel({
          providerId,
          modelId,
          name: modelId,
          api: validModelApi(provider.api) || 'openai-completions',
          pricing,
          metadataSource: 'manual',
          enabled: false,
          source: 'custom',
        });
      }
    });
    await rebuildStudioModels().catch(() => {});
    let recalculatedCount = 0;
    if (input.recalculate === 'unpriced' || input.recalculate === 'all') {
      recalculatedCount = recalculateModelCosts({
        providerId,
        modelId,
        onlyUnpriced: input.recalculate === 'unpriced',
      }).updatedCount;
    }
    return { ok: true, pricing, recalculatedCount };
  });

  ipcMain.handle('pi:remove-custom-model', async (_event, { providerId, modelId, cwd } = {}) => {
    const db = getStudioDatabase();
    try {
      db.transaction(() => {
        const model = db.getModel(providerId, modelId);
        if (!model) return;
        if (model.source === 'builtin') db.upsertModel({ ...model, enabled: false });
        else db.deleteModel(providerId, modelId);
      });
    } catch { throw new Error('模型移除失败，配置未更改。请重试。'); }
    return committedModelsProjection(cwd);
  });

  ipcMain.handle('pi:set-enabled-models', async (_event, { models, cwd } = {}) => {
    const refs = models;
    if (!Array.isArray(refs)) throw new Error('模型列表无效');
    try { getStudioDatabase().setEnabledModels(refs); }
    catch { throw new Error('模型启停失败，配置未更改。请重试。'); }
    return committedModelsProjection(cwd);
  });

  ipcMain.handle('pi:discover-provider-models', async (_event, { providerId } = {}) => {
    const id = providerIdOf(providerId);
    const provider = getStudioDatabase().getProvider(id);
    if (!provider) throw new Error('模型来源不存在');
    const apiKey = await resolveProviderApiKey(id);
    const runtime = await getStudioModelsRuntime();
    const remoteCatalogPromise = loadModelsDevCatalog();
    const discovery = await fetchProviderModelDiscovery({
      providerId: provider.id,
      baseUrl: provider.baseUrl,
      modelsUrl: provider.modelsUrl,
      api: provider.api,
      apiKey,
      officialCatalog: runtime.officialCatalog,
    });
    const remoteCatalog = await remoteCatalogPromise;
    const chatIds = new Set(getStudioDatabase().listModels(id).map(model => model.modelId));
    return {
      ...discovery,
      // Bulk importing a mixed upstream catalog must not enroll media-only IDs for chat.
      models: mergeDiscoveredModelMetadata(discovery.models.filter(model => !isMediaModel(provider, model.id) || chatIds.has(model.id)), {
        providerId: provider.id,
        baseUrl: provider.baseUrl,
        catalogs: [remoteCatalog, runtime.officialCatalog],
      }).map((model) => ({
        ...model,
        ...automaticThinking(model, modelSources([remoteCatalog, runtime.officialCatalog], {
          providerId: provider.id, baseUrl: provider.baseUrl, modelId: model.id,
        })),
      })),
    };
  });

  ipcMain.handle('pi:import-provider-models', async (_event, { providerId, models, cwd } = {}) => {
    const provider = getStudioDatabase().getProvider(providerId);
    if (!provider) throw new Error('模型来源不存在');
    if (!Array.isArray(models)) throw new Error('模型列表无效');
    const db = getStudioDatabase();
    try {
      db.transaction(() => {
        for (const item of models) {
          const modelId = typeof item?.id === 'string' ? item.id.trim() : '';
          if (!modelId) continue;
          const existing = db.getModel(providerId, modelId);
          if (!existing && isMediaModel(provider, modelId)) continue;
          const reasoning = item.reasoning ?? existing?.reasoning ?? false;
          const metadataSource = thinkingMetadataSource(item.thinkingSource, 'resolved');
          if (item.syncThinking) {
            if (!existing || !['auto', 'provider', 'resolved'].includes(existing.metadataSource)
              || !['provider', 'catalog'].includes(item.thinkingSource)) continue;
            db.upsertModel({
              ...existing, metadataSource, reasoning,
              thinkingLevels: effectiveThinkingLevels(item.thinkingLevels, reasoning),
            });
            continue;
          }
          db.upsertModel({
            providerId,
            modelId,
            name: String(item.name || existing?.name || modelId),
            api: validModelApi(item.api) || validModelApi(existing?.api) || validModelApi(provider.api) || 'openai-completions',
            contextWindow: item.contextWindow ?? existing?.contextWindow,
            maxTokens: item.maxTokens ?? existing?.maxTokens,
            supportsImages: item.supportsImages ?? existing?.supportsImages ?? false,
            reasoning,
            thinkingLevels: effectiveThinkingLevels(
              item.thinkingLevels ?? existing?.thinkingLevels,
              reasoning,
            ),
            metadataSource,
            // The renderer only submits models explicitly selected by the user.
            // Newly imported models therefore enter the picker immediately;
            // re-importing an existing row keeps its current enabled state.
            enabled: existing?.enabled ?? true,
            source: existing?.source === 'builtin' ? 'builtin' : existing?.source || 'custom',
          });
        }
      });
    } catch { throw new Error('模型导入失败，所选模型均未更改。请重试。'); }
    return committedModelsProjection(cwd);
  });

  ipcMain.handle('pi:set-key', async (_event, { providerId, apiKey, cwd } = {}) => {
    const id = providerIdOf(providerId);
    if (!getStudioDatabase().getProvider(id)) throw new Error('模型来源不存在');
    const value = typeof apiKey === 'string' ? apiKey.trim() : '';
    if (!value) throw new Error('API Key 不能为空');
    const credential = providerCredential(value, getStudioDatabase());
    try {
      const runtime = await getStudioModelsRuntime();
      await runtime.credentials.modify(id, () => credential);
    } catch (error) {
      // Only fixed ownership errors may cross IPC. Storage/runtime causes can
      // contain credentials; neither failure has committed a credential change.
      const message = error?.message;
      if (message === '模型来源不存在，凭据未写入。' || message === '模型来源已变化，凭据未写入。') throw new Error(message);
      throw new Error('凭据保存失败，凭据未更改。请重试。');
    }
    invalidateQuota(id);
    return committedModelsProjection(typeof cwd === 'string' ? cwd : DEFAULT_CWD);
  });

  ipcMain.handle('pi:delete-key', async (_event, { providerId, cwd } = {}) => {
    const id = providerIdOf(providerId);
    try {
      const runtime = await getStudioModelsRuntime();
      await runtime.credentials.delete(id);
    } catch (error) {
      if (error?.message === '模型来源已变化，凭据未清除。') throw new Error(error.message);
      throw new Error('凭据清除失败，凭据未更改。请重试。');
    }
    invalidateQuota(id);
    return committedModelsProjection(typeof cwd === 'string' ? cwd : DEFAULT_CWD);
  });
}

module.exports = {
  registerModelsIpc,
  setDefaultModel,
  setDefaultThinkingLevel,
};

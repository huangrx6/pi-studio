/**
 * Studio-owned model runtime.
 *
 * Pi ships provider definitions, while Studio persists only the sources and
 * models the user explicitly configures. Enablement, overrides, defaults, and
 * encrypted credentials all live in Studio SQLite. This module never reads
 * ~/.pi, settings.json, models.json, auth.json, shell API-key variables, or
 * pi-coding-agent.
 */

const { resolveProviderCredential } = require('../secrets/index.cjs');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { thinkingLevelMapForLevels } = require('./thinking-levels.cjs');
const {
  createOfficialCatalog,
  loadCachedModelsDevCatalog,
  modelSources,
  storedModelMetadata,
  validModelApi,
} = require('./model-metadata.cjs');
const {
  DEFAULT_USD_TO_CNY_RATE,
  normalizeFxRate,
  resolveModelPricing,
} = require('../usage/index.cjs');
const CATALOG_REVISION_KEY = 'studio.models.catalogRevision';
// v1 copied every bundled provider and model into SQLite as enabled. v2 keeps
// the bundled definitions as a lookup catalog and requires explicit setup.
const CATALOG_REVISION = 2;

const API_FACTORIES = Object.freeze({
  'openai-completions': ['@earendil-works/pi-ai/api/openai-completions.lazy', 'openAICompletionsApi'],
  'openai-responses': ['@earendil-works/pi-ai/api/openai-responses.lazy', 'openAIResponsesApi'],
  'openai-codex-responses': ['@earendil-works/pi-ai/api/openai-codex-responses.lazy', 'openAICodexResponsesApi'],
  'anthropic-messages': ['@earendil-works/pi-ai/api/anthropic-messages.lazy', 'anthropicMessagesApi'],
  'google-generative-ai': ['@earendil-works/pi-ai/api/google-generative-ai.lazy', 'googleGenerativeAIApi'],
  'google-vertex': ['@earendil-works/pi-ai/api/google-vertex.lazy', 'googleVertexApi'],
  'mistral-conversations': ['@earendil-works/pi-ai/api/mistral-conversations.lazy', 'mistralConversationsApi'],
  'bedrock-converse-stream': ['@earendil-works/pi-ai/api/bedrock-converse-stream.lazy', 'bedrockConverseStreamApi'],
  'azure-openai-responses': ['@earendil-works/pi-ai/api/azure-openai-responses.lazy', 'azureOpenAIResponsesApi'],
  'pi-messages': ['@earendil-works/pi-ai/api/pi-messages.lazy', 'piMessagesApi'],
});

let current;
let initialization;
let latestBuild;
let buildGeneration = 0;
let revision = 0;
const lockTails = new Map();
const credentialGenerations = new Map();

function importCached(specifier) {
  return import(specifier);
}

// Shared by credential refresh and atomic provider/configuration saves. Keep
// the lock outside a runtime instance: rebuilding Models must not split queues.
async function withProviderCredentialLock(providerId, task) {
  const previous = lockTails.get(providerId) || Promise.resolve();
  const run = previous.catch(() => {}).then(task);
  const tail = run.catch(() => {});
  lockTails.set(providerId, tail);
  try {
    return await run;
  } finally {
    if (lockTails.get(providerId) === tail) lockTails.delete(providerId);
  }
}

// Call only after a provider deletion commits, while holding its credential
// lock. Operations queued before deletion must not attach to a recreated ID.
function invalidateProviderCredentials(providerId) {
  credentialGenerations.set(providerId, (credentialGenerations.get(providerId) || 0) + 1);
}

function createCredentialStore(db) {
  const readCredential = (providerId) => Object.hasOwn(db, 'readCredential')
    ? db.readCredential(providerId)
    : db.readCredentialAsync(providerId);
  const listCredentials = () => Object.hasOwn(db, 'listCredentials')
    ? db.listCredentials()
    : db.listCredentialsAsync();
  const writeCredential = (providerId, credential) => Object.hasOwn(db, 'writeCredential')
    ? db.writeCredential(providerId, credential)
    : db.writeCredentialAsync(providerId, credential);
  return {
    async read(providerId, options) {
      options?.signal?.throwIfAborted();
      return resolveProviderCredential(await readCredential(providerId), db);
    },
    async list(options) {
      options?.signal?.throwIfAborted();
      return (await listCredentials()).flatMap(({ providerId, credential }) => {
        return credential?.type ? [{ providerId, type: credential.type }] : [];
      });
    },
    modify(providerId, callback, options) {
      const generation = credentialGenerations.get(providerId) || 0;
      const checkProvider = () => {
        if (!db.getProvider(providerId)) throw new Error('模型来源不存在，凭据未写入。');
        if (generation !== (credentialGenerations.get(providerId) || 0)) throw new Error('模型来源已变化，凭据未写入。');
      };
      return withProviderCredentialLock(providerId, async () => {
        options?.signal?.throwIfAborted();
        checkProvider();
        const currentCredential = await readCredential(providerId);
        const next = await callback(currentCredential);
        options?.signal?.throwIfAborted();
        checkProvider();
        if (next === undefined) return currentCredential;
        await writeCredential(providerId, next);
        return next;
      });
    },
    delete(providerId, options) {
      const generation = credentialGenerations.get(providerId) || 0;
      return withProviderCredentialLock(providerId, async () => {
        options?.signal?.throwIfAborted();
        if (generation !== (credentialGenerations.get(providerId) || 0)) throw new Error('模型来源已变化，凭据未清除。');
        db.deleteCredential(providerId);
      });
    },
  };
}

const OPENCODE_SESSION_HEADER = 'x-opencode-session';

function isOpenCodeProvider(provider, baseUrl) {
  if (provider?.id === 'opencode' || provider?.id === 'opencode-go') return true;
  try {
    const host = new URL(String(baseUrl || '').trim()).hostname.toLowerCase();
    return host === 'opencode.ai' || host.endsWith('.opencode.ai');
  } catch {
    return false;
  }
}

function hasHeaderCaseInsensitive(headers, name) {
  const expected = name.toLowerCase();
  return Object.keys(headers || {}).some((key) => key.toLowerCase() === expected);
}

function withOpenCodeSessionHeader(streams) {
  const inject = (options) => {
    if (!options?.sessionId || hasHeaderCaseInsensitive(options.headers, OPENCODE_SESSION_HEADER)) {
      return options;
    }
    return {
      ...options,
      headers: {
        ...options.headers,
        [OPENCODE_SESSION_HEADER]: options.sessionId,
      },
    };
  };
  return {
    ...streams,
    stream: (model, context, options) => streams.stream(model, context, inject(options)),
    streamSimple: (model, context, options) => streams.streamSimple(model, context, inject(options)),
  };
}

async function apiMapForModels(models, { openCodeSessionHeader = false } = {}) {
  const apiNames = [...new Set(models.map((model) => model.api).filter(Boolean))];
  const entries = await Promise.all(apiNames.map(async (api) => {
    const definition = API_FACTORIES[api];
    if (!definition) throw new Error(`暂不支持模型 API 类型：${api}`);
    const [specifier, exportName] = definition;
    const module = await importCached(specifier);
    const streams = module[exportName]();
    return [api, openCodeSessionHeader ? withOpenCodeSessionHeader(streams) : streams];
  }));
  return Object.fromEntries(entries);
}

function customAuth(baseUrl) {
  return {
    apiKey: {
      name: 'Pi Studio API Key',
      async resolve({ credential }) {
        if (!credential?.key) return undefined;
        return {
          auth: {
            apiKey: credential.key,
            ...(baseUrl ? { baseUrl } : {}),
          },
          env: credential.env,
          source: 'Studio SQLite',
        };
      },
    },
  };
}

function providerBaseUrl(provider) {
  return provider?.baseUrl || provider?.getModels?.()[0]?.baseUrl || '';
}

function estimatedCost(model) {
  return model?.cost || { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
}

function databaseModel(provider, row, metadataCatalogs = [], options = {}) {
  const sources = modelSources(metadataCatalogs, {
    providerId: provider.id,
    baseUrl: provider.baseUrl,
    modelId: row.modelId,
  });
  const resolved = storedModelMetadata(row, sources);
  const officialMap = sources.find((source) => source?.thinkingLevelMap)?.thinkingLevelMap;
  const officialCompat = sources.find((source) => source?.compat && typeof source.compat === 'object')?.compat;
  const officialInputLimits = sources.find((source) => source?.inputLimits && typeof source.inputLimits === 'object')?.inputLimits;
  const officialHeaders = sources.find((source) => source?.headers && typeof source.headers === 'object')?.headers;
  const pricing = resolveModelPricing({
    provider,
    modelId: row.modelId,
    modelRow: row,
    exactCatalogSources: sources,
    allCatalogs: metadataCatalogs,
    credentialType: options.credentialType,
    fxRate: options.fxRate,
  });
  const model = {
    id: resolved.id,
    name: resolved.name || resolved.id,
    api: validModelApi(resolved.api) || validModelApi(provider.api) || 'openai-completions',
    provider: provider.id,
    baseUrl: provider.baseUrl,
    reasoning: Boolean(resolved.reasoning),
    input: ['text', ...(resolved.supportsImages ? ['image'] : [])],
    cost: pricing.usdCost || estimatedCost(),
    contextWindow: resolved.contextWindow || 128_000,
    maxTokens: resolved.maxTokens || 16_384,
    ...(officialCompat ? { compat: { ...officialCompat } } : {}),
    ...(officialInputLimits ? { inputLimits: officialInputLimits } : {}),
    ...(officialHeaders ? { headers: { ...officialHeaders } } : {}),
  };
  if (resolved.reasoning) {
    model.thinkingLevelMap = thinkingLevelMapForLevels(
      resolved.thinkingLevels,
      officialMap,
    );
  }
  return model;
}

function applyModelRow(model, row, provider, metadataCatalogs = [], options = {}) {
  const sources = [
    model,
    ...modelSources(metadataCatalogs, {
      providerId: provider?.id || row.providerId,
      baseUrl: provider?.baseUrl || model.baseUrl,
      modelId: row.modelId,
    }),
  ];
  const pricing = resolveModelPricing({
    provider: provider || { id: row.providerId, baseUrl: model.baseUrl, builtin: true },
    modelId: row.modelId,
    modelRow: row,
    exactCatalogSources: sources,
    allCatalogs: metadataCatalogs,
    credentialType: options.credentialType,
    fxRate: options.fxRate,
  });
  const capabilities = row.metadataSource === 'auto'
    ? storedModelMetadata(row, [...sources.slice(1), model])
    : row;
  const next = {
    ...model,
    name: row.name || model.name,
    api: validModelApi(row.api) || validModelApi(model.api) || validModelApi(provider?.api) || 'openai-completions',
    reasoning: capabilities.reasoning ?? model.reasoning,
    input: row.supportsImages === undefined
      ? model.input
      : ['text', ...(row.supportsImages ? ['image'] : []), ...(model.input || []).filter((item) => item !== 'text' && item !== 'image')],
    cost: pricing.pricingStatus === 'unpriced' ? estimatedCost(model) : pricing.usdCost,
    contextWindow: row.contextWindow || model.contextWindow,
    maxTokens: row.maxTokens || model.maxTokens,
  };
  if (capabilities.thinkingLevels !== undefined) {
    next.thinkingLevelMap = thinkingLevelMapForLevels(capabilities.thinkingLevels, model.thinkingLevelMap);
  }
  return next;
}

function needsCustomProvider(provider, baseProvider, rows) {
  if (!provider.builtin || !baseProvider) return true;
  const nativeBase = providerBaseUrl(baseProvider);
  if (provider.baseUrl && nativeBase && provider.baseUrl !== nativeBase) return true;
  if (provider.billingMode && provider.billingMode !== 'auto') return true;
  if (Number.isFinite(provider.pricingMultiplier) && provider.pricingMultiplier !== 1) return true;
  return rows.some((row) => row.source !== 'builtin' || ['auto', 'provider'].includes(row.metadataSource) || Boolean(row.pricing));
}

async function hasStudioApiKey(db, providerId) {
  const credential = await db.readCredentialAsync(providerId);
  return credential?.type === 'api_key'
    && (Boolean(credential.secretName) || (typeof credential.key === 'string' && credential.key.trim().length > 0));
}

function isPristineSeededProvider(provider, builtin, providerModels, credentialIds) {
  if (!provider.builtin || !builtin || credentialIds.has(provider.id) || !provider.enabled) {
    return false;
  }
  const expectedName = builtin.name || builtin.id;
  const expectedBaseUrl = providerBaseUrl(builtin) || builtin.getModels?.()[0]?.baseUrl || '';
  if (provider.name !== expectedName) return false;
  if ((provider.baseUrl || '') !== expectedBaseUrl) return false;
  if (provider.modelsUrl || provider.mediaModels?.speech.length || provider.mediaModels?.image.length) return false;
  return providerModels.every((model) => model.source === 'builtin' && model.enabled);
}

/**
 * Retire the v1 bulk seed without touching a provider the user configured.
 *
 * It is intentionally conservative: credentials, disabled providers or models,
 * custom/override rows, and edited connection details all protect a provider
 * from cleanup. Only the exact untouched catalog copied by v1 is removed.
 */
function retireAutoSeededCatalog(db, models) {
  const storedRevision = Number(db.getSetting(CATALOG_REVISION_KEY, 0));
  if (storedRevision >= CATALOG_REVISION) return;
  if (storedRevision === 1) {
    const baseProviders = new Map(models.getProviders().map((provider) => [provider.id, provider]));
    const credentialIds = new Set(db.listCredentials().map(({ providerId }) => providerId));
    for (const provider of db.listProviders()) {
      const builtin = baseProviders.get(provider.id);
      if (isPristineSeededProvider(provider, builtin, db.listModels(provider.id), credentialIds)) {
        db.deleteProvider(provider.id);
      }
    }
    const defaultRef = db.getSetting('studio.models.defaultModelRef', '');
    if (defaultRef && !db.listEnabledModels().some(
      (model) => `${model.providerId}/${model.modelId}` === defaultRef,
    )) db.deleteSetting('studio.models.defaultModelRef');
  }
  db.setSetting(CATALOG_REVISION_KEY, CATALOG_REVISION);
}

async function retireAutoSeededCatalogAsync(db, models) {
  const storedRevision = Number(db.getSetting(CATALOG_REVISION_KEY, 0));
  if (storedRevision >= CATALOG_REVISION) return;

  if (storedRevision === 1) {
    const baseProviders = new Map(models.getProviders().map((provider) => [provider.id, provider]));
    const credentialIds = new Set((await db.listCredentialsAsync()).map(({ providerId }) => providerId));
    for (const provider of db.listProviders()) {
      const builtin = baseProviders.get(provider.id);
      if (isPristineSeededProvider(
        provider,
        builtin,
        db.listModels(provider.id),
        credentialIds,
      )) {
        db.deleteProvider(provider.id);
      }
    }

    const defaultRef = db.getSetting('studio.models.defaultModelRef', '');
    if (defaultRef && !db.listEnabledModels().some(
      (model) => `${model.providerId}/${model.modelId}` === defaultRef,
    )) {
      db.deleteSetting('studio.models.defaultModelRef');
    }
  }

  db.setSetting(CATALOG_REVISION_KEY, CATALOG_REVISION);
}

async function buildRuntime(db) {
  await db.migrateSecureValuesAsync();
  const [{ createProvider, getSupportedThinkingLevels }, { builtinModels }] = await Promise.all([
    import('@earendil-works/pi-ai'),
    import('@earendil-works/pi-ai/providers/all'),
  ]);
  const credentials = createCredentialStore(db);
  const models = builtinModels({
    credentials,
    authContext: {
      async env() {
        return undefined;
      },
      async fileExists() {
        return false;
      },
    },
    identity: {
      userAgent: 'detailed',
      attribution: {
        name: 'Weave',
        url: 'https://github.com/huangrx6/weave',
        categories: ['desktop-agent'],
      },
    },
  });
  const officialCatalog = createOfficialCatalog(models.getProviders());
  const metadataCatalogs = [loadCachedModelsDevCatalog(), officialCatalog];
  await retireAutoSeededCatalogAsync(db, models);

  const fxRate = normalizeFxRate(db.getSetting('studio.usage.usdToCnyRate', DEFAULT_USD_TO_CNY_RATE));
  const credentialTypes = new Map(
    (await db.listCredentialsAsync()).map(({ providerId, credential }) => [providerId, credential?.type || '']),
  );
  const baseProviders = new Map(models.getProviders().map((provider) => [provider.id, provider]));
  for (const provider of db.listProviders().filter((item) => item.enabled)) {
    const providerModels = db.listModels(provider.id);
    const builtin = baseProviders.get(provider.id);
    const baseCatalog = builtin?.getModels() || [];
    const byId = new Map(baseCatalog.map((model) => [model.id, model]));
    const pricingOptions = {
      credentialType: credentialTypes.get(provider.id) || '',
      fxRate,
    };
    let catalog;
    if (provider.builtin && baseCatalog.length > 0) {
      catalog = baseCatalog.map((model) => {
        const row = providerModels.find((item) => item.modelId === model.id);
        return row ? applyModelRow(model, row, provider, metadataCatalogs, pricingOptions) : model;
      });
      for (const row of providerModels) {
        if (!byId.has(row.modelId)) {
          catalog.push(databaseModel(provider, row, metadataCatalogs, pricingOptions));
        }
      }
    } else {
      catalog = providerModels.map((row) => databaseModel(provider, row, metadataCatalogs, pricingOptions));
    }
    // A source may be configured before its first model. Keep it in Studio
    // SQLite, but Pi AI providers require at least one API implementation.
    if (catalog.length === 0) continue;
    // Built-in pi-ai providers normally resolve credentials from environment
    // variables. A key saved in Studio must replace that resolver even when
    // the catalog and endpoint are otherwise unchanged.
    if (!needsCustomProvider(provider, builtin, providerModels)
      && !(await hasStudioApiKey(db, provider.id))) continue;
    catalog = catalog.map((model) => ({
      ...model,
      provider: provider.id,
      baseUrl: provider.baseUrl || model.baseUrl,
    }));
    const effectiveBaseUrl = provider.baseUrl || providerBaseUrl(builtin);
    models.setProvider(createProvider({
      id: provider.id,
      name: provider.name,
      baseUrl: effectiveBaseUrl,
      auth: customAuth(effectiveBaseUrl),
      models: catalog,
      api: await apiMapForModels(catalog, {
        openCodeSessionHeader: isOpenCodeProvider(provider, effectiveBaseUrl),
      }),
    }));
  }

  return {
    db,
    models,
    officialCatalog,
    metadataCatalogs,
    credentials,
    getSupportedThinkingLevels,
    providerBaseUrl,
  };
}

function buildAndPublishRuntime() {
  const generation = ++buildGeneration;
  const superseded = () => {
    if (latestBuild) return latestBuild;
    throw new Error('模型运行时已关闭，请重新读取。');
  };
  const pending = (async () => {
    let runtime;
    try {
      runtime = await buildRuntime(getStudioDatabase());
    } catch (error) {
      if (generation !== buildGeneration) return superseded();
      throw error;
    }
    // API imports can complete out of order. Only the latest requested catalog
    // may publish; older callers follow that result, including its failure.
    if (generation !== buildGeneration) return superseded();
    current = runtime;
    revision += 1;
    return runtime;
  })();
  latestBuild = pending;
  initialization = pending;
  const clearPending = () => { if (initialization === pending) initialization = undefined; };
  void pending.then(clearPending, clearPending);
  return pending;
}

async function initializeStudioModels() {
  if (current?.db?.isOpen()) return current;
  if (current) current = undefined;
  return initialization || buildAndPublishRuntime();
}

function closeStudioModelsRuntime() {
  buildGeneration += 1;
  current = undefined;
  initialization = undefined;
  latestBuild = undefined;
}

async function getStudioModelsRuntime() {
  return initializeStudioModels();
}

function getStudioModelsRuntimeSync() {
  return current;
}

async function rebuildStudioModels() {
  return (await buildAndPublishRuntime()).models;
}

function studioModelsRevision() {
  return revision;
}

module.exports = {
  closeStudioModelsRuntime,
  getStudioModelsRuntime,
  getStudioModelsRuntimeSync,
  initializeStudioModels,
  invalidateProviderCredentials,
  providerBaseUrl,
  rebuildStudioModels,
  retireAutoSeededCatalog,
  studioModelsRevision,
  withProviderCredentialLock,
};

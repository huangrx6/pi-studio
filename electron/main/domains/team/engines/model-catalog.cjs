'use strict';

const { normalizeThinkingLevels, modelSources } = require('../../models/index.cjs');
const { getEngineSpec } = require('./catalog.cjs');
const { modelIds } = require('./model-options.cjs');
const { MODEL_SOURCES } = require('./model-sources.cjs');

function engineModelCatalog(engine, discovery, configured, preference = {}, runtime = {}) {
  const spec = getEngineSpec(engine);
  const source = MODEL_SOURCES.get(engine) || {};
  const engineLevels = source.effort ? normalizeThinkingLevels(spec.reasoningLevels) : [];
  const official = runtime.officialCatalog || [];
  const publicProviders = source.providers || [];
  const providers = new Map(official.map(p => [p.id, p]));
  const publicCatalogs = (runtime.metadataCatalogs || []).filter(catalog => catalog !== official);
  const cache = new Map(publicCatalogs.flat().map(p => [p.id, p]));
  const defaultModel = preference.defaultModel || discovery.defaultModel || '';
  const ids = new Set(modelIds([defaultModel, ...configured, ...discovery.ids]));
  const explicit = new Set(ids);
  const configuredOptions = new Map((discovery.configuredOptions || []).map(item => [item.id, item]));
  const providerForId = new Map();
  // Native discovery defines availability. Never pad a real CLI list with
  // unrelated public models, or combine two providers' capabilities by name.
  const namespaces = source.bundled ? [...providers.keys()] : publicProviders;
  for (const providerId of namespaces) {
    for (const directory of [cache.get(providerId), providers.get(providerId)]) {
      for (const model of directory?.models || []) {
        if (model.type && model.type !== 'chat') continue;
        if (source.prefix && !model.id.startsWith(source.prefix)) continue;
        const namespace = source.qualified ? providerId : source.namespace;
        const id = namespace ? namespace + '/' + model.id : model.id;
        if (!modelIds([id]).length) continue;
        if (!providerForId.has(id)) providerForId.set(id, providerId);
        if (!discovery.options.size && !discovery.restricted) ids.add(id);
      }
    }
  }
  const models = [];
  for (const id of ids) {
    const local = discovery.options.get(id) || configuredOptions.get(id);
    const slash = source.qualified || source.namespace ? id.indexOf('/') : -1;
    const provider = providerForId.get(id) || (slash > 0 ? id.slice(0, slash)
      : publicProviders.length === 1 ? publicProviders[0] : engine);
    const model = slash > 0 ? id.slice(slash + 1) : id;
    const bundled = providers.get(provider);
    const cached = cache.get(provider);
    const query = { providerId: provider, modelId: model };
    const [pi] = modelSources([official], query);
    // Codex uses OpenAI IDs but can expose fewer models than the API.
    // The alias supplies metadata for existing IDs only, never extra rows.
    const metadata = modelSources(publicCatalogs, query)[0] ?? (source.metadataProvider
      ? modelSources(publicCatalogs, { ...query, providerId: source.metadataProvider })[0] : undefined);
    const info = engine === 'pi-cli' ? pi || metadata : metadata || pi;
    const reasoning = local?.thinkingLevels?.length ? true : local?.reasoning ?? info?.reasoning ?? pi?.reasoning;
    let levels = local?.thinkingLevels;
    let referenceLevels;
    if (levels === undefined && reasoning !== false) {
      const piLevels = pi?.reasoning && (source.bundled || pi.thinkingLevelMap)
        ? runtime.getSupportedThinkingLevels(pi) : [];
      const known = source.bundled && pi ? piLevels
        : metadata?.thinkingLevels?.length ? metadata.thinkingLevels : piLevels;
      if (known.length && engineLevels.length) {
        levels = known.filter(level => engineLevels.includes(level) && !(engine === 'opencode' && level === 'off'));
      } else if (metadata?.thinkingLevels?.length) {
        // Report documented API levels without implying that this CLI can send them.
        referenceLevels = metadata.thinkingLevels;
      }
    }
    const preferred = !local?.thinkingModelIds && preference.defaultReasoning && preference.defaultReasoning !== 'default'
      ? preference.defaultReasoning : local?.defaultThinkingLevel;
    const contextWindow = local?.contextWindow ?? info?.contextWindow ?? pi?.contextWindow;
    const maxTokens = local?.maxTokens ?? info?.maxTokens ?? pi?.maxTokens;
    const supportsImages = local?.supportsImages ?? info?.input?.includes('image');
    models.push({
      id, model, provider, providerName: bundled?.name || cached?.name || (provider === engine && spec.id === engine ? spec.name : provider),
      name: local?.name || info?.name || model,
      origin: discovery.options.has(id) ? 'cli' : explicit.has(id) ? 'configured' : 'reference',
      ...(Number.isSafeInteger(contextWindow) && contextWindow > 0 && { contextWindow }),
      ...(Number.isSafeInteger(maxTokens) && maxTokens > 0 && { maxTokens }),
      ...(typeof supportsImages === 'boolean' && { supportsImages }),
      ...(typeof reasoning === 'boolean' && { reasoning }),
      ...(levels !== undefined && { thinkingLevels: levels }),
      ...(referenceLevels && { referenceLevels }),
      ...(local?.thinkingModelIds && { thinkingModelIds: local.thinkingModelIds }),
      ...(levels?.includes(preferred) && { defaultThinkingLevel: preferred }),
    });
  }
  return { models, engineLevels, defaultModel: ids.has(defaultModel) ? defaultModel : '', unavailable: !!discovery.unavailable };
}

module.exports = { engineModelCatalog };

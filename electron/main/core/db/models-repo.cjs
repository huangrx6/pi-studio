/**
 * 模型来源、自定义模型、启用列表与加密凭据仓库（从 studio-db.cjs 拆分）。
 */
const {
  encryptValue,
  encryptValueAsync,
} = require("../secure-value.cjs");
const { normalizeThinkingLevels } = require("../settings/thinking-levels.cjs");
const {
  normalizeModelPricingConfig,
  normalizeProviderBillingConfig,
} = require("../settings/pricing.cjs");
const {
  decryptValueForRead,
  decryptValueForReadAsync,
  encode,
  json,
  normalizeModelRow,
  normalizeProviderRow,
} = require("./db-helpers.cjs");

class ModelsRepo {
  listProviders() {
    return this.db.prepare('SELECT * FROM weave_model_providers ORDER BY builtin DESC, name COLLATE NOCASE, id').all().map(normalizeProviderRow);
  }

  getProvider(id) {
    return normalizeProviderRow(this.db.prepare('SELECT * FROM weave_model_providers WHERE id = ?').get(id));
  }

  upsertProvider(input) {
    const at = Date.now();
    const current = this.getProvider(input.id);
    const billing = normalizeProviderBillingConfig({
      billingMode: input.billingMode ?? current?.billingMode,
      pricingMultiplier: input.pricingMultiplier ?? current?.pricingMultiplier,
      pricingCurrency: input.pricingCurrency ?? current?.pricingCurrency,
      allowInferredPricing: input.allowInferredPricing ?? current?.allowInferredPricing,
    });
    const next = {
      id: input.id,
      name: input.name || current?.name || input.id,
      baseUrl: input.baseUrl ?? current?.baseUrl ?? '',
      api: input.api || current?.api || 'openai-completions',
      icon: input.icon ?? current?.icon ?? '',
      modelsUrl: input.modelsUrl ?? current?.modelsUrl ?? '',
      quota: input.quota === undefined ? current?.quota : input.quota,
      mediaModels: input.mediaModels ?? current?.mediaModels,
      billingMode: billing.billingMode,
      pricingMultiplier: billing.pricingMultiplier,
      pricingCurrency: billing.pricingCurrency,
      allowInferredPricing: billing.allowInferredPricing,
      builtin: input.builtin ?? current?.builtin ?? false,
      enabled: input.enabled ?? current?.enabled ?? true,
    };
    this.db.prepare(`
      INSERT INTO weave_model_providers(
        id, name, base_url, api, icon, models_url, quota_config, media_models,
        billing_mode, pricing_multiplier, pricing_currency, allow_inferred_pricing,
        builtin, enabled, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        base_url = excluded.base_url,
        api = excluded.api,
        icon = excluded.icon,
        models_url = excluded.models_url,
        quota_config = excluded.quota_config,
        media_models = excluded.media_models,
        billing_mode = excluded.billing_mode,
        pricing_multiplier = excluded.pricing_multiplier,
        pricing_currency = excluded.pricing_currency,
        allow_inferred_pricing = excluded.allow_inferred_pricing,
        builtin = excluded.builtin,
        enabled = excluded.enabled,
        updated_at = excluded.updated_at
    `).run(
      next.id,
      next.name,
      next.baseUrl,
      next.api,
      next.icon,
      next.modelsUrl,
      next.quota ? encode(next.quota) : null,
      next.mediaModels?.speech.length || next.mediaModels?.image.length ? encode(next.mediaModels) : null,
      next.billingMode,
      next.pricingMultiplier,
      next.pricingCurrency,
      next.allowInferredPricing ? 1 : 0,
      next.builtin ? 1 : 0,
      next.enabled ? 1 : 0,
      current?.createdAt || at,
      at,
    );
    return this.getProvider(input.id);
  }

  deleteProvider(id) {
    this.transaction(() => {
      // Keep source deletion atomic even when an older database was opened
      // before SQLite foreign-key enforcement was enabled.
      this.db.prepare('DELETE FROM weave_model_catalog WHERE provider_id = ?').run(id);
      this.db.prepare('DELETE FROM weave_credentials WHERE provider_id = ?').run(id);
      this.db.prepare('DELETE FROM weave_model_providers WHERE id = ?').run(id);

      const defaultRef = this.getSetting('studio.models.defaultModelRef', '');
      if (typeof defaultRef === 'string' && defaultRef.startsWith(`${id}/`)) {
        this.deleteSetting('studio.models.defaultModelRef');
      }
      const thinkingByModel = this.getSetting('studio.models.thinkingByModel', {});
      if (thinkingByModel && typeof thinkingByModel === 'object' && !Array.isArray(thinkingByModel)) {
        const next = Object.fromEntries(
          Object.entries(thinkingByModel).filter(([modelRef]) => !modelRef.startsWith(`${id}/`)),
        );
        if (Object.keys(next).length !== Object.keys(thinkingByModel).length) {
          this.setSetting('studio.models.thinkingByModel', next);
        }
      }
    });
  }

  listModels(providerId) {
    const rows = providerId
      ? this.db.prepare('SELECT * FROM weave_model_catalog WHERE provider_id = ? ORDER BY name COLLATE NOCASE, model_id').all(providerId)
      : this.db.prepare('SELECT * FROM weave_model_catalog ORDER BY provider_id, name COLLATE NOCASE, model_id').all();
    return rows.map(normalizeModelRow);
  }

  getModel(providerId, modelId) {
    return normalizeModelRow(this.db.prepare(`
      SELECT * FROM weave_model_catalog WHERE provider_id = ? AND model_id = ?
    `).get(providerId, modelId));
  }

  upsertModel(input) {
    const at = Date.now();
    const current = this.getModel(input.providerId, input.modelId);
    const reasoning = input.reasoning ?? current?.reasoning ?? false;
    const thinkingLevels = input.thinkingLevels === undefined
      ? current?.thinkingLevels
      : normalizeThinkingLevels(input.thinkingLevels, reasoning);
    const pricing = input.pricing === undefined
      ? current?.pricing ?? null
      : normalizeModelPricingConfig(input.pricing);
    const next = {
      providerId: input.providerId,
      modelId: input.modelId,
      name: input.name || current?.name || input.modelId,
      api: input.api || current?.api || this.getProvider(input.providerId)?.api || 'openai-completions',
      contextWindow: input.contextWindow ?? current?.contextWindow,
      maxTokens: input.maxTokens ?? current?.maxTokens,
      supportsImages: input.supportsImages ?? current?.supportsImages ?? false,
      reasoning,
      thinkingLevels,
      metadataSource: input.metadataSource || current?.metadataSource || 'manual',
      pricing,
      enabled: input.enabled ?? current?.enabled ?? true,
      source: input.source || current?.source || 'custom',
    };
    this.db.prepare(`
      INSERT INTO weave_model_catalog(
        provider_id, model_id, name, api, context_window, max_tokens,
        supports_images, reasoning, thinking_levels, metadata_source, pricing_json, enabled, source,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(provider_id, model_id) DO UPDATE SET
        name = excluded.name,
        api = excluded.api,
        context_window = excluded.context_window,
        max_tokens = excluded.max_tokens,
        supports_images = excluded.supports_images,
        reasoning = excluded.reasoning,
        thinking_levels = excluded.thinking_levels,
        metadata_source = excluded.metadata_source,
        pricing_json = excluded.pricing_json,
        enabled = excluded.enabled,
        source = excluded.source,
        updated_at = excluded.updated_at
    `).run(
      next.providerId,
      next.modelId,
      next.name,
      next.api,
      next.contextWindow ?? null,
      next.maxTokens ?? null,
      next.supportsImages ? 1 : 0,
      next.reasoning ? 1 : 0,
      next.thinkingLevels === undefined ? null : encode(next.thinkingLevels),
      next.metadataSource,
      next.pricing ? encode(next.pricing) : '',
      next.enabled ? 1 : 0,
      next.source,
      current?.createdAt || at,
      at,
    );
    return this.getModel(input.providerId, input.modelId);
  }

  deleteModel(providerId, modelId) {
    this.db.prepare('DELETE FROM weave_model_catalog WHERE provider_id = ? AND model_id = ?').run(providerId, modelId);
  }

  setEnabledModels(modelRefs) {
    const enabled = new Set(Array.isArray(modelRefs) ? modelRefs.filter((value) => typeof value === 'string') : []);
    return this.transaction(() => {
      const rows = this.db.prepare('SELECT provider_id, model_id FROM weave_model_catalog').all();
      const update = this.db.prepare(`
        UPDATE weave_model_catalog SET enabled = ?, updated_at = ?
        WHERE provider_id = ? AND model_id = ?
      `);
      const at = Date.now();
      for (const row of rows) {
        update.run(enabled.has(`${row.provider_id}/${row.model_id}`) ? 1 : 0, at, row.provider_id, row.model_id);
      }
      return this.listEnabledModels();
    });
  }

  setProviderEnabled(providerId, enabled) {
    this.db.prepare(`
      UPDATE weave_model_providers SET enabled = ?, updated_at = ? WHERE id = ?
    `).run(enabled ? 1 : 0, Date.now(), providerId);
    return this.getProvider(providerId);
  }

  listEnabledModels() {
    return this.listModels().filter((model) => model.enabled && this.getProvider(model.providerId)?.enabled);
  }

  readCredential(providerId) {
    const row = this.db.prepare('SELECT value FROM weave_credentials WHERE provider_id = ?').get(providerId);
    if (!row) return undefined;
    return decryptValueForRead(json(row.value, undefined));
  }

  async readCredentialAsync(providerId) {
    const row = this.db.prepare('SELECT value FROM weave_credentials WHERE provider_id = ?').get(providerId);
    if (!row) return undefined;
    return decryptValueForReadAsync(json(row.value, undefined));
  }

  listCredentials() {
    return this.db.prepare('SELECT provider_id, value FROM weave_credentials ORDER BY provider_id').all()
      .map((row) => {
        return {
          providerId: row.provider_id,
          credential: decryptValueForRead(json(row.value, undefined)),
        };
      })
      .filter((row) => row.credential !== undefined);
  }

  async listCredentialsAsync({ strict = false } = {}) {
    const rows = this.db.prepare('SELECT provider_id, value FROM weave_credentials ORDER BY provider_id').all();
    const values = await Promise.all(rows.map(async (row) => ({
      providerId: row.provider_id,
      credential: await decryptValueForReadAsync(json(row.value, undefined)),
    })));
    if (strict && values.some(row => !row.credential)) throw new Error('无法检查模型凭据，请检查系统安全存储。');
    return values.filter((row) => row.credential !== undefined);
  }

  writeCredential(providerId, credential) {
    const at = Date.now();
    const encrypted = encryptValue(credential);
    this.db.prepare(`
      INSERT INTO weave_credentials(provider_id, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(provider_id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run(providerId, encode(encrypted), at);
    return credential;
  }

  async writeCredentialAsync(providerId, credential) {
    const at = Date.now();
    const encrypted = await encryptValueAsync(credential);
    return this.writeCredentialEnvelope(providerId, encrypted, at, credential);
  }

  writeCredentialEnvelope(providerId, encrypted, at = Date.now(), credential) {
    this.db.prepare(`
      INSERT INTO weave_credentials(provider_id, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(provider_id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run(providerId, encode(encrypted), at);
    return credential;
  }

  deleteCredential(providerId) {
    this.db.prepare('DELETE FROM weave_credentials WHERE provider_id = ?').run(providerId);
  }

}

module.exports = { modelsRepoPrototype: ModelsRepo.prototype };

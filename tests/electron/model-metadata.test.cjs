const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  automaticThinking,
  createModelsDevCatalog,
  fetchModelsDevCatalog,
  loadOfficialCatalog,
  mergeDiscoveredModelMetadata,
  resolveOfficialModel,
  storedModelMetadata,
} = require('../../electron/main/domains/models/model-metadata.cjs');
const {
  normalizeDiscoveredModels,
} = require('../../electron/main/domains/models/model-discovery.cjs');

test('official metadata resolves a custom provider by its base URL', async () => {
  const catalog = await loadOfficialCatalog();
  const resolved = resolveOfficialModel(catalog, {
    providerId: 'zhipu',
    baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4/',
    modelId: 'glm-5.3-flash',
  });

  assert.equal(resolved.provider.id, 'zai-coding-cn');
  assert.equal(resolved.model.contextWindow, 1_000_000);
  assert.equal(resolved.model.maxTokens, 131_072);
  assert.deepEqual(resolved.model.input, ['text', 'image']);
  assert.equal(resolved.model.reasoning, true);
});

test('discovery fills sparse Z.AI model data from the official catalog', async () => {
  const catalog = await loadOfficialCatalog();
  const [model] = mergeDiscoveredModelMetadata(
    normalizeDiscoveredModels({ data: [{ id: 'glm-5.3-flash', object: 'model' }] }),
    {
      providerId: 'zhipu',
      baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4',
      officialCatalog: catalog,
    },
  );

  assert.deepEqual(model, {
    id: 'glm-5.3-flash',
    name: 'GLM-5.3-Flash',
    api: 'openai-completions',
    supportsImages: true,
    reasoning: true,
    thinkingLevels: ['low', 'high', 'max'],
    contextWindow: 1_000_000,
    maxTokens: 131_072,
  });
});

test('the same fallback works across other official providers', async () => {
  const catalog = await loadOfficialCatalog();
  const [model] = mergeDiscoveredModelMetadata(
    normalizeDiscoveredModels({ data: [{ id: 'deepseek-flash' }] }),
    {
      providerId: 'deepseek-custom',
      baseUrl: 'https://api.deepseek.com/v1',
      officialCatalog: catalog,
    },
  );

  assert.equal(model.name, 'DeepSeek V4.1 Flash');
  assert.equal(model.supportsImages, true);
  assert.equal(model.reasoning, true);
  assert.equal(model.contextWindow, 1_000_000);
  assert.equal(model.maxTokens, 384_000);
  assert.deepEqual(model.thinkingLevels, ['off', 'low', 'high', 'max']);
});

test('models.dev metadata overrides stale Pi catalog values', async () => {
  const remoteCatalog = createModelsDevCatalog({
    zhipuai: {
      id: 'zhipuai',
      name: 'Zhipu AI',
      api: 'https://open.bigmodel.cn/api/coding/paas/v4',
      models: {
        'glm-5.3-flash': {
          id: 'glm-5.3-flash',
          name: 'GLM-5.3-Flash',
          attachment: true,
          reasoning: true,
          reasoning_options: [{ type: 'effort', values: ['low', 'high', 'max'] }],
          modalities: { input: ['text', 'image'] },
          limit: { context: 1_000_000, output: 131_072 },
        },
      },
    },
  });
  const stalePiCatalog = [{
    id: 'zai-coding-cn',
    name: 'Z.AI Coding CN',
    baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4',
    models: [{
      id: 'glm-5.3-flash',
      name: 'GLM-5.3-Flash',
      api: 'openai-completions',
      input: ['text'],
      reasoning: false,
      contextWindow: 128_000,
      maxTokens: 32_768,
    }],
  }];
  const [model] = mergeDiscoveredModelMetadata(
    normalizeDiscoveredModels({ data: [{ id: 'glm-5.3-flash' }] }),
    {
      providerId: 'zhipu',
      baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4',
      catalogs: [remoteCatalog, stalePiCatalog],
    },
  );

  assert.equal(model.supportsImages, true);
  assert.equal(model.reasoning, true);
  assert.deepEqual(model.thinkingLevels, ['low', 'high', 'max']);
  assert.equal(model.contextWindow, 1_000_000);
  assert.equal(model.maxTokens, 131_072);
});

test('models.dev catalog is cached locally and reused', async () => {
  const cacheDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-models-dev-'));
  let requests = 0;
  const fetcher = async () => {
    requests += 1;
    return new Response(JSON.stringify({
      zhipuai: {
        id: 'zhipuai',
        name: 'Zhipu AI',
        api: 'https://open.bigmodel.cn/api/paas/v4',
        models: {
          'glm-fixture': {
            id: 'glm-fixture',
            name: 'GLM Fixture',
            limit: { context: 64_000, output: 8_192 },
          },
        },
      },
    }), {
      status: 200,
      headers: { 'content-type': 'application/json', etag: 'fixture' },
    });
  };
  try {
    const first = await fetchModelsDevCatalog({ cacheDirectory, fetcher });
    const second = await fetchModelsDevCatalog({ cacheDirectory, fetcher });
    assert.equal(first[0].models[0].id, 'glm-fixture');
    assert.equal(second[0].models[0].contextWindow, 64_000);
    assert.equal(requests, 1);
  } finally {
    fs.rmSync(cacheDirectory, { recursive: true, force: true });
  }
});

test('explicit API capabilities and limits remain authoritative', async () => {
  const catalog = await loadOfficialCatalog();
  const [model] = mergeDiscoveredModelMetadata(
    normalizeDiscoveredModels({
      data: [{
        id: 'glm-5.3-flash',
        display_name: 'Private GLM',
        supports_images: false,
        reasoning: false,
        context_length: 64_000,
        max_output_tokens: 8_192,
      }],
    }),
    {
      providerId: 'zhipu',
      baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4',
      officialCatalog: catalog,
    },
  );

  assert.equal(model.name, 'Private GLM');
  assert.equal(model.supportsImages, false);
  assert.equal(model.reasoning, false);
  assert.deepEqual(model.thinkingLevels, []);
  assert.equal(model.contextWindow, 64_000);
  assert.equal(model.maxTokens, 8_192);
});

test('unknown third-party models are not assigned unrelated official metadata', async () => {
  const catalog = await loadOfficialCatalog();
  const [model] = mergeDiscoveredModelMetadata(
    normalizeDiscoveredModels({ data: [{ id: 'tenant-private-model' }] }),
    {
      providerId: 'custom-gateway',
      baseUrl: 'https://gateway.example.test/v1',
      officialCatalog: catalog,
    },
  );

  assert.deepEqual(model, {
    id: 'tenant-private-model',
    name: 'tenant-private-model',
    supportsImages: false,
    reasoning: false,
    thinkingLevels: [],
  });
});

test('legacy stored rows can be repaired when official metadata is available', async () => {
  const catalog = await loadOfficialCatalog();
  const official = resolveOfficialModel(catalog, {
    providerId: 'zhipu',
    baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4',
    modelId: 'glm-5.3-flash',
  })?.model;
  const metadata = storedModelMetadata({
    providerId: 'zhipu',
    modelId: 'glm-5.3-flash',
    name: 'glm-5.3-flash',
    api: 'openai-completions',
    supportsImages: false,
    reasoning: false,
    thinkingLevels: [],
  }, official);

  assert.equal(metadata.name, 'GLM-5.3-Flash');
  assert.equal(metadata.supportsImages, true);
  assert.equal(metadata.reasoning, true);
  assert.deepEqual(metadata.thinkingLevels, ['low', 'high', 'max']);
  assert.equal(metadata.contextWindow, 1_000_000);
  assert.equal(metadata.maxTokens, 131_072);
});

test('explicit discovery values stay authoritative after they are stored', async () => {
  const catalog = await loadOfficialCatalog();
  const official = resolveOfficialModel(catalog, {
    providerId: 'zhipu',
    baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4',
    modelId: 'glm-5.3-flash',
  })?.model;
  const metadata = storedModelMetadata({
    providerId: 'zhipu',
    modelId: 'glm-5.3-flash',
    name: 'Private GLM',
    api: 'openai-completions',
    contextWindow: 64_000,
    maxTokens: 8_192,
    supportsImages: false,
    reasoning: false,
    thinkingLevels: [],
    metadataSource: 'resolved',
  }, official);

  assert.equal(metadata.name, 'Private GLM');
  assert.equal(metadata.supportsImages, false);
  assert.equal(metadata.reasoning, false);
  assert.deepEqual(metadata.thinkingLevels, []);
  assert.equal(metadata.contextWindow, 64_000);
  assert.equal(metadata.maxTokens, 8_192);
});

test('automatic thinking trusts declared efforts and never promotes a bare reasoning flag to five levels', () => {
  const discover = row => normalizeDiscoveredModels({ data: [{ id: 'fixture', ...row }] })[0];
  const source = { reasoning: true, thinkingLevels: ['low', 'medium', 'high', 'xhigh', 'max'] };
  assert.deepEqual(automaticThinking(discover({ reasoning: true }), []), {
    thinkingSource: 'unknown', reasoning: false, thinkingLevels: [],
  });
  assert.deepEqual(automaticThinking(discover({ reasoning: false }), [source]), {
    thinkingSource: 'provider', reasoning: false, thinkingLevels: [],
  });
  assert.deepEqual(automaticThinking(discover({
    supported_reasoning_levels: [{ effort: 'high' }, { effort: 'low' }, { value: 'medium' }, true, false],
  }), [source]), { thinkingSource: 'provider', reasoning: true, thinkingLevels: ['low', 'medium', 'high'] });
  assert.deepEqual(automaticThinking(discover({ reasoning_options: [{ values: ['high', 'xhigh'] }] }), []).thinkingLevels, ['high', 'xhigh']);
  assert.deepEqual(automaticThinking(discover({ reasoning: true }), [source]).thinkingLevels, source.thinkingLevels);
  const [{ models }] = createModelsDevCatalog({ example: { models: { example: { name: 'Unspecified' } } } });
  assert.equal(automaticThinking(null, models).thinkingSource, 'unknown');
  assert.deepEqual(automaticThinking(null, [...models, source]).thinkingLevels, source.thinkingLevels);
  const disabled = { off: null, minimal: null, low: null, medium: null, high: null };
  assert.deepEqual(automaticThinking(null, [{ reasoning: true, thinkingLevelMap: disabled }]).thinkingLevels, []);
});

test('automatic catalog rows follow changed levels while explicit provider and manual overrides stay stable', () => {
  const row = { modelId: 'test', name: 'Mine', reasoning: true, thinkingLevels: ['low', 'high'], metadataSource: 'auto' };
  const source = { reasoning: true, thinkingLevelMap: { off: null, minimal: null, xhigh: 'extra' } };
  const resolved = storedModelMetadata(row, [source]);
  assert.equal(resolved.name, row.name);
  assert.deepEqual(resolved.thinkingLevels, ['low', 'medium', 'high', 'xhigh']);
  assert.deepEqual(storedModelMetadata(row, []).thinkingLevels, row.thinkingLevels);
  for (const metadataSource of ['manual', 'provider', 'resolved']) {
    assert.deepEqual(storedModelMetadata({ ...row, metadataSource }, [source]).thinkingLevels, row.thinkingLevels);
  }
  assert.deepEqual(storedModelMetadata(row, [{ reasoning: false }]).thinkingLevels, []);
});

test('forced model catalog refresh picks up changed efforts and keeps the last good snapshot offline', async t => {
  const cacheDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-catalog-refresh-'));
  t.after(() => fs.rmSync(cacheDirectory, { recursive: true, force: true }));
  const read = (values, force = true) => fetchModelsDevCatalog({ cacheDirectory, force, fetcher: async () => {
    if (!values) throw new Error('offline');
    return new Response(JSON.stringify({ demo: { models: {
      flash: { reasoning_options: [{ type: 'effort', values }] },
      paint: { modalities: { output: ['image'] } },
    } } }));
  } });
  const initial = await read(['low']);
  assert.equal(initial[0].models[1].type, 'media');
  assert.deepEqual((await read(['high'], false))[0].models[0].thinkingLevels, ['low']);
  assert.deepEqual((await read(['high']))[0].models[0].thinkingLevels, ['high']);
  assert.deepEqual((await read(null))[0].models[0].thinkingLevels, ['high']);
});

test('models.dev never leaks endpoint URLs into model.api and self-heals corrupted stored rows', () => {
  const remoteCatalog = createModelsDevCatalog({
    'opencode-go': {
      id: 'opencode-go',
      name: 'OpenCode Go',
      npm: '@ai-sdk/openai-compatible',
      api: 'https://opencode.ai/inference/go/openai/v1',
      models: {
        'beam-contributor': {
          id: 'beam-contributor',
          name: 'Beam Contributor',
          provider: { api: 'https://opencode.ai/inference/go/openai/v1' },
          limit: { context: 1_048_576, output: 131_072 },
        },
        'subq-savant-1.4-free': {
          id: 'subq-savant-1.4-free',
          name: 'SubQ Savant 1.4 Free',
          provider: { npm: '@ai-sdk/openai', api: 'https://opencode.ai/inference/go/openai/v1' },
          limit: { context: 4_194_304, output: 4_194_304 },
        },
      },
    },
  });
  const byId = new Map(remoteCatalog[0].models.map(m => [m.id, m]));
  assert.equal(byId.get('beam-contributor').api, 'openai-completions');
  assert.equal(byId.get('subq-savant-1.4-free').api, 'openai-responses');

  const repaired = storedModelMetadata({
    providerId: 'opencode-go',
    modelId: 'subq-savant-1.4-free',
    name: 'SubQ Savant 1.4 Free',
    api: 'https://opencode.ai/inference/go/openai/v1',
    metadataSource: 'auto',
  }, [byId.get('subq-savant-1.4-free')]);
  assert.equal(repaired.api, 'openai-responses');
});

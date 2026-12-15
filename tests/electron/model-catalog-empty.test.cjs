const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { installElectronSafeStorage } = require('./helpers/electron-safe-storage.cjs');

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-empty-models-'));
process.env.PI_STUDIO_DB = path.join(temporary, 'studio.sqlite');
installElectronSafeStorage(test);

const {
  closeStudioDatabase,
  getStudioDatabase,
} = require('../../electron/main/core/studio-db.cjs');
const {
  getStudioModelsRuntime,
  rebuildStudioModels,
} = require('../../electron/main/domains/models/studio-models.cjs');
const {
  availableModels,
  modelInfo,
  resolveProviderApiKey,
} = require('../../electron/main/domains/models/models.cjs');

test.after(() => {
  closeStudioDatabase();
  fs.rmSync(temporary, { recursive: true, force: true });
});

test('a fresh Studio database starts with no providers or enabled models', async () => {
  await getStudioModelsRuntime();
  const db = getStudioDatabase();

  assert.deepEqual(db.listProviders(), []);
  assert.deepEqual(db.listModels(), []);
  assert.equal(db.getSetting('studio.models.defaultModelRef', ''), '');
  assert.equal(db.getSetting('studio.models.catalogRevision'), 2);

  const catalog = await availableModels();
  assert.deepEqual(catalog.models, []);
  assert.deepEqual(catalog.enabled, []);
  assert.equal(catalog.current, '');
  assert.equal(catalog.defaultSelection.modelRef, '');
  assert.equal((await modelInfo()).modelRef, '');
});

test('an empty custom provider stays configurable until its first model is added', async () => {
  const db = getStudioDatabase();
  db.upsertProvider({
    id: 'zhipu',
    name: 'Zhipu',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    api: 'openai-completions',
    builtin: false,
    enabled: true,
  });
  db.writeCredential('zhipu', { type: 'api_key', key: 'studio-test-key' });

  await rebuildStudioModels();

  assert.equal(db.getProvider('zhipu').name, 'Zhipu');
  assert.equal(await resolveProviderApiKey('zhipu'), 'studio-test-key');
  assert.deepEqual(await availableModels(), {
    models: [],
    enabled: [],
    quotaProviders: [],
    current: '',
    selection: {
      modelRef: '',
      label: '未选择模型',
      thinkingLevel: 'off',
      thinkingLevels: ['off'],
      effectiveThinkingLevel: 'off',
      defaultThinkingLevel: 'off',
      supportsImages: false,
      source: 'default',
    },
    defaultSelection: {
      modelRef: '',
      label: '未选择模型',
      thinkingLevel: 'off',
      thinkingLevels: ['off'],
      effectiveThinkingLevel: 'off',
      defaultThinkingLevel: 'off',
      supportsImages: false,
      source: 'default',
    },
  });

  db.upsertModel({
    providerId: 'zhipu',
    modelId: 'glm-studio-test',
    name: 'GLM Studio Test',
    api: 'openai-completions',
    enabled: true,
    source: 'custom',
  });
  await rebuildStudioModels();

  const catalog = await availableModels();
  assert.deepEqual(catalog.enabled, ['zhipu/glm-studio-test']);
  assert.equal(catalog.models.length, 1);
  assert.equal(catalog.models[0].id, 'zhipu/glm-studio-test');
  assert.equal(catalog.models[0].providerName, 'Zhipu');

  db.upsertProvider({
    ...db.getProvider('zhipu'),
    quota: { enabled: true, endpoint: 'https://fixture.invalid/quota', auth: 'none',
      fields: [{ label: '余额', path: 'remaining', format: 'number' }] },
  });
  assert.deepEqual((await availableModels()).quotaProviders, [{ id: 'zhipu', name: 'Zhipu' }]);
});

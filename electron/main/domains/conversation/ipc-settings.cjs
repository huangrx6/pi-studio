const { ipcMain } = require('electron');
const {
  getConversationExtensionUiPreferences,
  getConversationTitleSettings,
  saveConversationExtensionUiPreferences,
  saveConversationTitleSettings,
} = require('../../core/app-settings.cjs');
const {
  enabledRuntimeModel,
  getStudioModelsRuntime,
  modelInfo,
  runtimeModelFor,
} = require('../models/index.cjs');
const { testConversationTitle } = require('./conversation-title.cjs');

function registerConversationSettingsIpc() {
  ipcMain.handle('pi:conversation-extension-ui-preferences', () => (
    getConversationExtensionUiPreferences()
  ));

  ipcMain.handle('pi:save-conversation-extension-ui-preferences', (_event, payload = {}) => (
    saveConversationExtensionUiPreferences(payload)
  ));

  ipcMain.handle('pi:conversation-title-settings', () => (
    getConversationTitleSettings()
  ));

  ipcMain.handle('pi:save-conversation-title-settings', (_event, payload = {}) => (
    saveConversationTitleSettings(payload)
  ));

  ipcMain.handle('pi:test-conversation-title', async (_event, payload = {}) => {
    const input = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    const saved = getConversationTitleSettings();
    const modelRef = typeof input.modelRef === 'string' ? input.modelRef.trim() : saved.modelRef;
    const customPrompt = typeof input.customPrompt === 'string' ? input.customPrompt : saved.customPrompt;
    const modelRuntime = await getStudioModelsRuntime();
    let model;
    if (modelRef) {
      model = enabledRuntimeModel(modelRuntime.models, modelRef);
      if (!model) {
        return { ok: false, title: '', modelRef, modelName: '', error: '所选命名模型已停用或不可用，请重新选择。' };
      }
    } else {
      const current = await modelInfo();
      model = current?.modelRef ? runtimeModelFor(modelRuntime.models, current.modelRef) : undefined;
      if (!model) {
        return { ok: false, title: '', modelRef: '', modelName: '', error: '当前没有可用的默认模型，请先在「模型」中启用模型。' };
      }
    }
    const result = await testConversationTitle({
      question: typeof input.question === 'string' ? input.question : undefined,
      model,
      customPrompt,
      complete: (selectedModel, context, requestOptions) => (
        modelRuntime.models.completeSimple(selectedModel, context, requestOptions)
      ),
    });
    return {
      ...result,
      modelRef: `${model.provider}/${model.id}`,
      modelName: model.name || model.id,
    };
  });
}

module.exports = { registerConversationSettingsIpc };

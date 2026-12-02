'use strict';

/**
 * 语音听写主进程 IPC 注册与下载进度推送。
 */

const { BrowserWindow, ipcMain } = require('electron');
const {
  addVocabularyEntry,
  appendSpeechAudioChunk,
  cancelLocalSpeechModelDownload,
  cancelSpeechSession,
  deleteLocalSpeechModel,
  deleteVocabularyEntry,
  downloadLocalSpeechModel,
  exportWorkspaceVocabularyToProject,
  finishSpeechSession,
  getMicrophonePermissionStatus,
  getSpeechState,
  openMicrophonePrivacySettings,
  requestMicrophonePermission,
  saveSpeechSettings,
  skipActiveSpeechCleanup,
  startSpeechSession,
  subscribeDownloadProgress,
  subscribeSpeechRuntimeEvents,
  testCloudSpeechConnection,
  unloadLocalModel,
  updateVocabularyEntry,
} = require('./index.cjs');

let broadcastInstalled = false;

function broadcastSpeechEvent(payload) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send('pi:speech-event', payload);
    }
  }
}

function registerSpeechIpc() {
  if (!broadcastInstalled) {
    broadcastInstalled = true;
    subscribeDownloadProgress(broadcastSpeechEvent);
    subscribeSpeechRuntimeEvents(broadcastSpeechEvent);
  }

  ipcMain.handle('pi:speech-state', (_event, payload) => getSpeechState(payload || {}));

  ipcMain.handle('pi:speech-save-settings', async (_event, payload) => {
    const patch = payload && typeof payload === 'object' ? payload.patch || payload : {};
    const workspacePath = typeof payload?.workspacePath === 'string' ? payload.workspacePath : '';
    saveSpeechSettings(patch);
    // 切换本地模型、GPU、语言、切到云端、关闭听写或设为空闲立即卸载时，主动释放本地推理子进程内存
    if (
      patch.localModelId !== undefined
      || patch.useGpu !== undefined
      || patch.language !== undefined
      || patch.engine === 'cloud'
      || patch.enabled === false
      || patch.keepLoadedMinutes === 0
    ) {
      unloadLocalModel();
    }
    return getSpeechState({ workspacePath });
  });

  ipcMain.handle('pi:speech-vocab-add', async (_event, payload) => {
    const entry = addVocabularyEntry(payload || {});
    const state = await getSpeechState({ workspacePath: payload?.workspacePath || '' });
    return { entry, state };
  });

  ipcMain.handle('pi:speech-vocab-update', async (_event, payload) => {
    const entry = updateVocabularyEntry(payload || {});
    const state = await getSpeechState({ workspacePath: payload?.workspacePath || '' });
    return { entry, state };
  });

  ipcMain.handle('pi:speech-vocab-delete', async (_event, payload) => {
    const deleted = deleteVocabularyEntry(payload?.id);
    const state = await getSpeechState({ workspacePath: payload?.workspacePath || '' });
    return { deleted, state };
  });

  ipcMain.handle('pi:speech-vocab-export', (_event, payload) => (
    exportWorkspaceVocabularyToProject(payload?.workspacePath || '')
  ));

  ipcMain.handle('pi:speech-permission-status', () => getMicrophonePermissionStatus());
  ipcMain.handle('pi:speech-permission-request', () => requestMicrophonePermission());
  ipcMain.handle('pi:speech-permission-open-settings', () => openMicrophonePrivacySettings());

  ipcMain.handle('pi:speech-cloud-test', (_event, payload) => testCloudSpeechConnection(payload || {}));

  ipcMain.handle('pi:speech-local-download', (_event, payload) => downloadLocalSpeechModel(payload || {}));
  ipcMain.handle('pi:speech-local-cancel', (_event, payload) => cancelLocalSpeechModelDownload(payload || {}));
  ipcMain.handle('pi:speech-local-delete', (_event, payload) => deleteLocalSpeechModel(payload || {}));

  ipcMain.handle('pi:speech-session-start', (event, payload) => {
    const started = startSpeechSession({
      ...(payload || {}),
      ownerWindowId: event.sender.id,
    });
    // 若所属渲染进程在录音中途意外关闭/刷新，立即清零并释放主进程 PCM 缓冲
    event.sender.once('destroyed', () => {
      cancelSpeechSession({ sessionId: started.sessionId });
    });
    return started;
  });

  ipcMain.handle('pi:speech-session-chunk', (_event, payload) => appendSpeechAudioChunk(payload || {}));

  ipcMain.handle('pi:speech-session-finish', (_event, payload) => finishSpeechSession(payload || {}));

  ipcMain.handle('pi:speech-skip-cleanup', () => skipActiveSpeechCleanup());

  ipcMain.handle('pi:speech-session-cancel', (_event, payload) => cancelSpeechSession(payload || {}));
}

module.exports = { registerSpeechIpc };

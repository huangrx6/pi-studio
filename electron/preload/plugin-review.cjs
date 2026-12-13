const { contextBridge, ipcRenderer } = require('electron');

if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('pluginReviewApi', {
    read: () => ipcRenderer.invoke('pi:plugin-review-read'),
    ready: () => ipcRenderer.invoke('pi:plugin-review-ready'),
    respond: accepted => ipcRenderer.invoke('pi:plugin-review-respond', accepted === true),
  });
}

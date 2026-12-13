const { contextBridge, ipcRenderer } = require('electron');

if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('extensionConsentApi', {
    read: () => ipcRenderer.invoke('pi:extension-consent-read'),
    ready: () => ipcRenderer.invoke('pi:extension-consent-ready'),
    respond: accepted => ipcRenderer.invoke('pi:extension-consent-respond', accepted === true),
  });
}

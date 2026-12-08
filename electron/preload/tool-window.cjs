const { contextBridge, ipcRenderer, webUtils } = require('electron');

// The tool host is trusted local UI. Guest pages and extension iframes get no bridge.
if (process.isMainFrame) {
  const subscribe = channel => listener => {
    const handler = (_event, value) => listener(value);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  };
  const invoke = channel => (...args) => ipcRenderer.invoke(channel, ...args);
  const api = {
    platform: process.platform,
    terminalShells: invoke('pi:terminal-shells'),
    terminalWorkspaceScripts: invoke('pi:terminal-workspace-scripts'),
    terminalExportLog: invoke('pi:terminal-export-log'),
    terminalCreate: invoke('pi:terminal-create'),
    terminalWrite: (id, data) => ipcRenderer.send('pi:terminal-write', { id, data }),
    terminalResize: (id, cols, rows) => ipcRenderer.send('pi:terminal-resize', { id, cols, rows }),
    terminalClose: invoke('pi:terminal-close'),
    onTerminalEvent: subscribe('pi:terminal-event'),
    remoteHostsList: invoke('pi:remote-hosts-list'),
    remoteHostTrustFingerprint: invoke('pi:remote-host-trust-fingerprint'),
    filePathOf: file => webUtils.getPathForFile(file),
    readClipboardText: invoke('pi:clipboard-read-text'),
    writeClipboardText: invoke('pi:clipboard-write-text'),
    openLink: invoke('pi:tool-window-external'),
    openExternal: invoke('pi:tool-window-external'),
    extensionsUi: invoke('pi:extensions-ui'),
    openExtensionDataView: invoke('pi:extension-data-view-open'),
    closeExtensionDataView: invoke('pi:extension-data-view-close'),
    invokeExtensionView: invoke('pi:extension-view-invoke'),
    onExtensionDataView: subscribe('pi:extension-data-view'),
    onExtensionsChanged: subscribe('pi:extensions-changed'),
    runExtensionCommand: invoke('pi:extensions-command'),
    onBrowserCommand: subscribe('pi:browser-command'),
    onBrowserEvent: subscribe('pi:browser-event'),
    reportTerminalBell: (payload) => ipcRenderer.send('pi:notifications-terminal-bell', payload),
    reportBrowserTabsState: (payload) => ipcRenderer.send('pi:notifications-browser-tabs-state', payload),
    setNotificationActiveContext: (ctx) => ipcRenderer.send('pi:notifications-active-context', ctx),
    logsReport: invoke('pi:logs-report'),
  };
  for (const [name, channel] of Object.entries({
    browserDownloads: 'downloads', browserDownloadCancel: 'download-cancel',
    browserDownloadClear: 'download-clear', browserDownloadReveal: 'download-reveal',
    browserDownloadOpen: 'download-open', browserDownloadsFolder: 'downloads-folder',
    browserClearData: 'clear-data', browserPreparePartition: 'partition-prepare',
    browserAdvancedSettings: 'advanced-settings',
    browserExternalSessions: 'external-sessions', browserExternalDetach: 'external-detach',
    browserTabRegister: 'tab-register', browserTabUnregister: 'tab-unregister',
    browserTabUpdate: 'tab-update',
    browserBatchTimeline: 'batch-timeline',
    browserControlState: 'control-state',
    browserControlPause: 'control-pause', browserSitePolicies: 'site-policies',
    browserSitePolicyUpsert: 'site-policy-upsert', browserSitePolicyRemove: 'site-policy-remove',
  })) api[name] = invoke('pi:browser-' + channel);
  contextBridge.exposeInMainWorld('piApi', api);
  contextBridge.exposeInMainWorld('toolWindowApi', {
    // QA-only: lets an isolated test run trigger a real toast. Off unless PI_STUDIO_QA=1.
    qaToast: process.env.PI_STUDIO_QA === '1',
    drag: invoke('pi:tool-window-drag'),
    stageAnchor: invoke('pi:tool-window-stage-anchor'),
    stageFrozen: invoke('pi:tool-window-stage-frozen'),
    onStageFreeze: subscribe('pi:tool-window-stage-freeze'),
    state: invoke('pi:tool-window-state'),
    onState: subscribe('pi:tool-window-state-changed'),
    command: invoke('pi:tool-window-command'),
  });
}

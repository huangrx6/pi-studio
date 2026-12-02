'use strict';

/**
 * 麦克风系统权限探测与引导（macOS TCC / 其他平台）。
 */

function electronModules() {
  try {
    return require('electron');
  } catch {
    return {};
  }
}

function getMicrophonePermissionStatus() {
  const platform = process.platform;
  if (platform !== 'darwin') {
    return { status: 'granted', platform, canPrompt: false };
  }
  const { systemPreferences } = electronModules();
  if (typeof systemPreferences?.getMediaAccessStatus !== 'function') {
    return { status: 'not-determined', platform, canPrompt: false };
  }
  const raw = String(systemPreferences.getMediaAccessStatus('microphone') || 'not-determined');
  return {
    status: raw,
    platform,
    canPrompt: raw === 'not-determined',
  };
}

async function requestMicrophonePermission() {
  const platform = process.platform;
  if (platform !== 'darwin') {
    return { granted: true, status: 'granted', platform };
  }
  const { systemPreferences } = electronModules();
  if (typeof systemPreferences?.askForMediaAccess !== 'function') {
    const current = getMicrophonePermissionStatus();
    return { granted: current.status === 'granted', status: current.status, platform };
  }
  const current = getMicrophonePermissionStatus();
  if (current.status === 'granted') {
    return { granted: true, status: 'granted', platform };
  }
  if (current.status === 'denied' || current.status === 'restricted') {
    return { granted: false, status: current.status, platform };
  }
  const granted = Boolean(await systemPreferences.askForMediaAccess('microphone'));
  const after = getMicrophonePermissionStatus();
  return { granted, status: after.status, platform };
}

async function openMicrophonePrivacySettings() {
  if (process.platform !== 'darwin') return false;
  const { shell } = electronModules();
  if (typeof shell?.openExternal !== 'function') return false;
  await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone');
  return true;
}

module.exports = {
  getMicrophonePermissionStatus,
  openMicrophonePrivacySettings,
  requestMicrophonePermission,
};

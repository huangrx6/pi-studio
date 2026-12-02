/**
 * 跨平台通知音效目录与安全播放。
 *
 * macOS 使用不可变的 `/usr/bin/afplay` 播放系统 `/System/Library/Sounds/*.aiff`
 *（绕开系统警报音量被单独调为静音时 `shell.beep()` 无声的问题）；
 * 非 macOS 平台优雅降级为系统默认通知音或 `shell.beep()`。
 */

const fs = require('node:fs');
const { spawn } = require('node:child_process');

const MACOS_AFPLAY = '/usr/bin/afplay';
const MACOS_SOUNDS_DIR = '/System/Library/Sounds';
const SOUND_MIN_GAP_MS = 600;

const MACOS_SOUND_CATALOG = Object.freeze([
  { id: 'Glass', label: 'Glass（清脆玻璃）', description: '轻快通透，适合任务完成提示' },
  { id: 'Ping', label: 'Ping（清晰叮声）', description: '辨识度高，适合审批与输入等待' },
  { id: 'Pop', label: 'Pop（气泡轻弹）', description: '短促克制，低打扰感' },
  { id: 'Tink', label: 'Tink（微响轻敲）', description: '极轻提示，适合安静环境' },
  { id: 'Hero', label: 'Hero（明朗和弦）', description: '饱满愉悦，适合长任务完成' },
  { id: 'Submarine', label: 'Submarine（深沉声呐）', description: '低频沉稳，适合异常与重要提醒' },
  { id: 'Purr', label: 'Purr（柔和震音）', description: '温润低打扰，适合后台通知' },
  { id: 'Bottle', label: 'Bottle（瓶口空鸣）', description: '柔和木质共鸣' },
  { id: 'Funk', label: 'Funk（节拍低音）', description: '节奏感强，适合终端响铃' },
  { id: 'Basso', label: 'Basso（警示低音）', description: '低沉醒目，适合出错警报' },
]);

const MACOS_SOUND_FILES = new Map(
  MACOS_SOUND_CATALOG.map((item) => [item.id, `${MACOS_SOUNDS_DIR}/${item.id}.aiff`]),
);

let lastPlayedAt = 0;

function listNotificationSounds({ platform = process.platform, existsSync = fs.existsSync } = {}) {
  const base = [
    { id: 'system', label: '系统默认', description: '跟随操作系统默认通知提示音', previewable: true },
    { id: 'none', label: '静音', description: '仅显示通知横幅，不播放声音', previewable: false },
  ];
  if (platform !== 'darwin') return base;

  const availableMac = MACOS_SOUND_CATALOG
    .filter((item) => {
      const file = MACOS_SOUND_FILES.get(item.id);
      try { return Boolean(file && existsSync(file)); } catch { return false; }
    })
    .map((item) => ({ ...item, previewable: true }));

  return [...base, ...availableMac];
}

function playNotificationSound(
  soundId,
  {
    platform = process.platform,
    spawnProcess = spawn,
    existsSync = fs.existsSync,
    beep,
    now = () => Date.now(),
    force = false,
  } = {},
) {
  if (!soundId || soundId === 'none') return false;
  const current = now();
  if (!force && current - lastPlayedAt < SOUND_MIN_GAP_MS) return false;
  lastPlayedAt = current;

  const useBeep = () => {
    if (typeof beep !== 'function') return false;
    try {
      beep();
      return true;
    } catch {
      return false;
    }
  };

  if (soundId === 'system') {
    return useBeep();
  }

  if (platform !== 'darwin') {
    return useBeep();
  }

  const filePath = MACOS_SOUND_FILES.get(soundId);
  if (!filePath) return useBeep();
  try {
    if (!existsSync(filePath)) return useBeep();
  } catch {
    return useBeep();
  }

  try {
    let fellBack = false;
    const child = spawnProcess(MACOS_AFPLAY, [filePath], {
      stdio: 'ignore',
      windowsHide: true,
    });
    child.on?.('error', () => {
      if (fellBack) return;
      fellBack = true;
      useBeep();
    });
    child.unref?.();
    return true;
  } catch {
    return useBeep();
  }
}

function resetSoundThrottleForTests() {
  lastPlayedAt = 0;
}

module.exports = {
  MACOS_AFPLAY,
  MACOS_SOUND_CATALOG,
  listNotificationSounds,
  playNotificationSound,
  resetSoundThrottleForTests,
};

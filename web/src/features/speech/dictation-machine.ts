/**
 * 语音听写快捷键三态纯函数状态机（自动 / 保持 / 切换）。
 *
 * 设计要点：
 *  - 自动模式（auto）：按下立即进入 arming 并开始预缓冲录音；< 350ms 松手切为 toggle，
 *    按住 >= 350ms 切为 hold（松手即停）。
 *  - 组合键任一侧先松（例如 ⌘+E 先松 ⌘ 或先松 E）均视为释放，绝不卡死在录音态。
 *  - 严格忽略 event.repeat 与 IME 组合输入态。
 */

export type DictationTriggerMode = 'auto' | 'hold' | 'toggle';

export type DictationPhase =
  | 'idle'
  | 'arming'
  | 'listening_hold'
  | 'listening_toggle'
  | 'transcribing'
  | 'cleaning';

export type DictationMachineState = {
  phase: DictationPhase;
  mode: DictationTriggerMode;
  pressedAt: number;
  startedAt: number;
  activeCombo: string;
};

export type DictationMachineEffect =
  | { type: 'none' }
  | { type: 'start_capture'; holdThresholdMs: number }
  | { type: 'commit_capture' }
  | { type: 'cancel_capture'; preserveIfLong: boolean };

export const HOLD_THRESHOLD_MS = 350;
export const MIN_HOLD_DURATION_MS = 250;

export function createDictationMachineState(mode: DictationTriggerMode = 'auto'): DictationMachineState {
  return {
    phase: 'idle',
    mode,
    pressedAt: 0,
    startedAt: 0,
    activeCombo: '',
  };
}

/** 判断某次 keyup 是否释放了触发组合键中的任意一侧（主键或修饰键）。 */
export function isComboReleaseKey(
  combo: string,
  event: { key: string; code?: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean },
  platform: 'mac' | 'other' = 'mac',
): boolean {
  if (!combo) return false;
  const parts = combo.split('+').map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return false;
  const mainKey = parts[parts.length - 1].toLowerCase();
  const mods = new Set(parts.slice(0, -1).map((m) => m.toLowerCase()));
  const released = String(event.key || '').toLowerCase();
  const code = String(event.code || '');

  if (mods.has('mod')) {
    if (platform === 'mac' && (released === 'meta' || event.metaKey === false)) return true;
    if (platform !== 'mac' && (released === 'control' || event.ctrlKey === false)) return true;
  }
  if (mods.has('alt') && (released === 'alt' || event.altKey === false)) return true;
  if (mods.has('shift') && (released === 'shift' || event.shiftKey === false)) return true;

  if (released === mainKey) return true;
  if (mainKey === 'space' && (released === ' ' || released === 'spacebar' || code === 'Space')) return true;
  if (mainKey.length === 1 && code.toLowerCase() === `key${mainKey}`) return true;
  return false;
}

export function onDictationTriggerDown(
  state: DictationMachineState,
  { mode, combo, now = Date.now(), isRepeat = false, isComposing = false }: {
    mode: DictationTriggerMode;
    combo: string;
    now?: number;
    isRepeat?: boolean;
    isComposing?: boolean;
  },
): { state: DictationMachineState; effect: DictationMachineEffect } {
  if (isRepeat || isComposing) return { state, effect: { type: 'none' } };

  if (state.phase === 'idle') {
    const nextPhase: DictationPhase =
      mode === 'toggle' ? 'listening_toggle'
        : mode === 'hold' ? 'listening_hold'
          : 'arming';
    return {
      state: {
        phase: nextPhase,
        mode,
        pressedAt: now,
        startedAt: now,
        activeCombo: combo,
      },
      effect: { type: 'start_capture', holdThresholdMs: mode === 'auto' ? HOLD_THRESHOLD_MS : 0 },
    };
  }

  if (state.phase === 'listening_toggle') {
    return {
      state: { ...state, phase: 'transcribing' },
      effect: { type: 'commit_capture' },
    };
  }

  return { state, effect: { type: 'none' } };
}

export function onDictationHoldTimerElapsed(
  state: DictationMachineState,
): DictationMachineState {
  if (state.phase !== 'arming') return state;
  return { ...state, phase: 'listening_hold' };
}

export function onDictationTriggerUp(
  state: DictationMachineState,
  { now = Date.now() }: { now?: number } = {},
): { state: DictationMachineState; effect: DictationMachineEffect } {
  if (state.phase === 'arming') {
    const heldMs = now - state.pressedAt;
    if (heldMs < HOLD_THRESHOLD_MS) {
      return {
        state: { ...state, phase: 'listening_toggle' },
        effect: { type: 'none' },
      };
    }
    return {
      state: { ...state, phase: 'transcribing' },
      effect: { type: 'commit_capture' },
    };
  }

  if (state.phase === 'listening_hold') {
    const heldMs = now - state.startedAt;
    if (heldMs < MIN_HOLD_DURATION_MS) {
      return {
        state: createDictationMachineState(state.mode),
        effect: { type: 'cancel_capture', preserveIfLong: false },
      };
    }
    return {
      state: { ...state, phase: 'transcribing' },
      effect: { type: 'commit_capture' },
    };
  }

  return { state, effect: { type: 'none' } };
}

export function onDictationEscape(
  state: DictationMachineState,
  { now = Date.now() }: { now?: number } = {},
): { state: DictationMachineState; effect: DictationMachineEffect } {
  if (state.phase === 'arming' || state.phase === 'listening_hold' || state.phase === 'listening_toggle') {
    const elapsedMs = now - state.startedAt;
    return {
      state: createDictationMachineState(state.mode),
      effect: { type: 'cancel_capture', preserveIfLong: elapsedMs >= 5_000 },
    };
  }
  return { state, effect: { type: 'none' } };
}

export function onDictationWindowBlur(
  state: DictationMachineState,
): { state: DictationMachineState; effect: DictationMachineEffect } {
  // 按住说话时窗口失焦：安全收尾并保留已说内容，避免丢话或卡死录音态
  if (state.phase === 'arming' || state.phase === 'listening_hold') {
    return {
      state: { ...state, phase: 'transcribing' },
      effect: { type: 'commit_capture' },
    };
  }
  return { state, effect: { type: 'none' } };
}

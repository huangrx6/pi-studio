import test from 'node:test';
import assert from 'node:assert/strict';

import {
  HOLD_THRESHOLD_MS,
  createDictationMachineState,
  isComboReleaseKey,
  onDictationEscape,
  onDictationHoldTimerElapsed,
  onDictationTriggerDown,
  onDictationTriggerUp,
  onDictationWindowBlur,
} from '../../web/src/features/speech/dictation-machine.ts';
import {
  captureDictationTarget,
  describeDictationTarget,
  registerPrimaryComposerFallback,
  sanitizeTerminalDictation,
  smartJoinInsertion,
} from '../../web/src/shared/lib/dictation/target-router.ts';

test('auto mode distinguishes quick tap (toggle) from long press (hold)', () => {
  // Quick tap (< 350ms) switches into listening_toggle
  let s = createDictationMachineState('auto');
  let res = onDictationTriggerDown(s, { mode: 'auto', combo: 'Mod+E', now: 1000 });
  assert.equal(res.state.phase, 'arming');
  assert.equal(res.effect.type, 'start_capture');
  assert.equal(res.effect.holdThresholdMs, HOLD_THRESHOLD_MS);

  res = onDictationTriggerUp(res.state, { now: 1120 });
  assert.equal(res.state.phase, 'listening_toggle');
  assert.equal(res.effect.type, 'none');

  // Second tap commits
  res = onDictationTriggerDown(res.state, { mode: 'auto', combo: 'Mod+E', now: 3000 });
  assert.equal(res.state.phase, 'transcribing');
  assert.equal(res.effect.type, 'commit_capture');

  // Long hold (>= 350ms) transitions to listening_hold and commits on keyup
  s = createDictationMachineState('auto');
  res = onDictationTriggerDown(s, { mode: 'auto', combo: 'Mod+E', now: 5000 });
  s = onDictationHoldTimerElapsed(res.state);
  assert.equal(s.phase, 'listening_hold');

  res = onDictationTriggerUp(s, { now: 6200 });
  assert.equal(res.state.phase, 'transcribing');
  assert.equal(res.effect.type, 'commit_capture');
});

test('hold mode cancels accidental ultra-short taps and ignores repeat / IME composition', () => {
  const s = createDictationMachineState('hold');
  const repeated = onDictationTriggerDown(s, { mode: 'hold', combo: 'Mod+E', now: 1000, isRepeat: true });
  assert.equal(repeated.effect.type, 'none');

  const composing = onDictationTriggerDown(s, { mode: 'hold', combo: 'Mod+E', now: 1000, isComposing: true });
  assert.equal(composing.effect.type, 'none');

  const down = onDictationTriggerDown(s, { mode: 'hold', combo: 'Mod+E', now: 1000 });
  assert.equal(down.state.phase, 'listening_hold');

  const shortUp = onDictationTriggerUp(down.state, { now: 1100 });
  assert.equal(shortUp.state.phase, 'idle');
  assert.equal(shortUp.effect.type, 'cancel_capture');
});

test('combo release detects releasing either modifier or main key and blur commits hold safely', () => {
  assert.equal(isComboReleaseKey('Mod+E', { key: 'e', metaKey: true }, 'mac'), true);
  assert.equal(isComboReleaseKey('Mod+E', { key: 'Meta', metaKey: false }, 'mac'), true);
  assert.equal(isComboReleaseKey('Mod+E', { key: 'Control', ctrlKey: false }, 'other'), true);
  assert.equal(isComboReleaseKey('Mod+E', { key: 'a', metaKey: true }, 'mac'), false);

  const down = onDictationTriggerDown(createDictationMachineState('hold'), { mode: 'hold', combo: 'Mod+E', now: 1000 });
  const blurred = onDictationWindowBlur(down.state);
  assert.equal(blurred.state.phase, 'transcribing');
  assert.equal(blurred.effect.type, 'commit_capture');

  // Escape preserves long recordings (>= 5s)
  const longToggle = onDictationTriggerDown(createDictationMachineState('toggle'), { mode: 'toggle', combo: 'Mod+E', now: 1000 }).state;
  const escShort = onDictationEscape(longToggle, { now: 3000 });
  assert.deepEqual(escShort.effect, { type: 'cancel_capture', preserveIfLong: false });
  const escLong = onDictationEscape(longToggle, { now: 7500 });
  assert.deepEqual(escLong.effect, { type: 'cancel_capture', preserveIfLong: true });
});

test('target router helpers enforce smart spacing and terminal safety', () => {
  assert.equal(smartJoinInsertion('a', 'world', 'b'), ' world ');
  assert.equal(smartJoinInsertion('你', '好', '吗'), '好');
  assert.equal(smartJoinInsertion(' ', 'test', ''), 'test');
  assert.equal(sanitizeTerminalDictation('git status\r\n\n'), 'git status');
  assert.equal(sanitizeTerminalDictation('echo 1\r\necho 2\n'), 'echo 1\necho 2');
});

test('target router describes destinations and falls back to visible composer only when visible', () => {
  assert.equal(describeDictationTarget({ kind: 'readonly' }), '剪贴板');
  assert.equal(
    describeDictationTarget({
      kind: 'adapter',
      adapterKind: 'composer',
      handle: { kind: 'composer', insert: () => ({ inserted: true }) },
    }),
    '对话输入框',
  );
  assert.equal(
    describeDictationTarget({
      kind: 'adapter',
      adapterKind: 'terminal',
      handle: { kind: 'terminal', insert: () => ({ inserted: true }) },
    }),
    '终端',
  );

  // Simulate Node environment without document.activeElement writable target
  const prevDoc = globalThis.document;
  globalThis.document = { activeElement: null, querySelector: () => null };
  try {
    let visible = true;
    const unregister = registerPrimaryComposerFallback({
      kind: 'composer',
      isVisible: () => visible,
      insert: () => ({ inserted: true }),
    });
    try {
      const whenVisible = captureDictationTarget();
      assert.equal(whenVisible.kind, 'adapter');
      assert.equal(describeDictationTarget(whenVisible), '对话输入框');

      visible = false;
      const whenHidden = captureDictationTarget();
      assert.equal(whenHidden.kind, 'readonly');
      assert.equal(describeDictationTarget(whenHidden), '剪贴板');
    } finally {
      unregister();
    }
  } finally {
    globalThis.document = prevDoc;
  }
});

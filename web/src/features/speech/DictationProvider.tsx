import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type {
  SpeechSettings,
  SpeechStateSnapshot,
  SpeechTranscriptResult,
} from '../../types/speech-types';
import {
  DEFAULT_SHORTCUTS,
  formatShortcut,
  matchesShortcut,
  normalizeShortcuts,
  resolvePlatform,
} from '../../shared/lib/shortcuts';
import { errorText } from '../../shared/lib/error-text';
import { startMicrophoneCapture, type ActiveAudioCapture } from './audio-capture';
import {
  createDictationMachineState,
  isComboReleaseKey,
  onDictationEscape,
  onDictationHoldTimerElapsed,
  onDictationTriggerDown,
  onDictationTriggerUp,
  onDictationWindowBlur,
  type DictationMachineState,
  type DictationPhase,
} from './dictation-machine';
import {
  captureDictationTarget,
  deliverDictatedText,
  describeDictationTarget,
  getDictationTargetElement,
  insertIntoPrimaryComposerFallback,
  type DictationDeliveryOutcome,
  type DictationTargetSnapshot,
} from '../../shared/lib/dictation/target-router';
import { DictationHud } from './DictationHud';

export type DictationBanner = {
  tone: 'info' | 'success' | 'error';
  message: string;
  previewText?: string;
  copied?: boolean;
  canUseRaw?: boolean;
  canUndo?: boolean;
  canInsertToComposer?: boolean;
  canCopy?: boolean;
  canOpenSettings?: boolean;
  canOpenMacPrivacy?: boolean;
  rawText?: string;
  finalText?: string;
};

export type DictationContextValue = {
  phase: DictationPhase;
  isActive: boolean;
  enabled: boolean;
  ready: boolean;
  shortcutLabel: string;
  targetLabel: string;
  activeTargetElement: HTMLElement | null;
  hasInlineHost: boolean;
  claimInlineHost: () => () => void;
  speechState: SpeechStateSnapshot | null;
  elapsedMs: number;
  levels: number[];
  banner: DictationBanner | null;
  refreshState: () => Promise<SpeechStateSnapshot | null>;
  saveSettings: (patch: Partial<SpeechSettings>) => Promise<SpeechStateSnapshot | null>;
  toggleFromButton: (options?: { preferElement?: HTMLElement | null; preferPrimaryComposer?: boolean }) => void;
  stopAndCommit: (options?: { skipAiCleanup?: boolean }) => void;
  skipAiCleanup: () => void;
  cancelDictation: () => void;
  dismissBanner: () => void;
  pauseBannerDismiss: () => void;
  resumeBannerDismiss: () => void;
  copyBannerText: () => void;
  useRawText: () => void;
  undoLastInsertion: () => void;
  insertFallbackToComposer: () => void;
  openSpeechSettings: () => void;
  openMacPrivacySettings: () => void;
};

const DictationContext = createContext<DictationContextValue | null>(null);

const EMPTY_LEVELS = Array.from({ length: 12 }, () => 0.08);
const SILENCE_RMS_THRESHOLD = 0.012;

export function DictationProvider({
  workspace,
  shortcuts,
  onOpenSpeechSettings,
  onInsertToConversation,
  children,
}: {
  workspace: string;
  shortcuts?: Record<string, string>;
  onOpenSpeechSettings: () => void;
  onInsertToConversation?: (text: string) => boolean | Promise<boolean>;
  children: ReactNode;
}) {
  const [speechState, setSpeechState] = useState<SpeechStateSnapshot | null>(null);
  const [phase, setPhase] = useState<DictationPhase>('idle');
  const [elapsedMs, setElapsedMs] = useState(0);
  const [levels, setLevels] = useState<number[]>(EMPTY_LEVELS);
  const [banner, setBanner] = useState<DictationBanner | null>(null);
  const [targetLabel, setTargetLabel] = useState<string>('对话输入框');
  const [activeTargetElement, setActiveTargetElement] = useState<HTMLElement | null>(null);
  const [inlineHostCount, setInlineHostCount] = useState(0);

  const claimInlineHost = useCallback(() => {
    setInlineHostCount((n) => n + 1);
    return () => {
      setInlineHostCount((n) => Math.max(0, n - 1));
    };
  }, []);

  const normalizedShortcuts = useMemo(() => normalizeShortcuts(shortcuts), [shortcuts]);
  const combo = normalizedShortcuts.speechDictation || DEFAULT_SHORTCUTS.speechDictation || 'Mod+E';
  const shortcutLabel = useMemo(() => formatShortcut(combo), [combo]);

  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  const speechStateRef = useRef<SpeechStateSnapshot | null>(null);
  speechStateRef.current = speechState;
  const comboRef = useRef(combo);
  comboRef.current = combo;
  const onInsertToConversationRef = useRef(onInsertToConversation);
  onInsertToConversationRef.current = onInsertToConversation;

  const machineRef = useRef<DictationMachineState>(createDictationMachineState('auto'));
  const captureRef = useRef<ActiveAudioCapture | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const targetSnapshotRef = useRef<DictationTargetSnapshot | null>(null);
  const holdTimerRef = useRef<number | null>(null);
  const elapsedTimerRef = useRef<number | null>(null);
  const bannerTimerRef = useRef<number | null>(null);
  const bannerDurationRef = useRef<number>(5500);
  const lastVoiceAtRef = useRef<number>(0);
  const lastDeliveryRef = useRef<{ outcome: DictationDeliveryOutcome; result: SpeechTranscriptResult } | null>(null);
  const finishingRef = useRef(false);
  const chunkQueueRef = useRef<Promise<unknown>>(Promise.resolve());

  const syncPhase = useCallback((next: DictationMachineState) => {
    machineRef.current = next;
    setPhase(next.phase);
    if (next.phase === 'idle') {
      setActiveTargetElement(null);
    }
  }, []);

  const clearBannerTimer = useCallback(() => {
    if (bannerTimerRef.current !== null) {
      window.clearTimeout(bannerTimerRef.current);
      bannerTimerRef.current = null;
    }
  }, []);

  const scheduleBannerDismiss = useCallback((durationMs: number) => {
    clearBannerTimer();
    bannerDurationRef.current = durationMs;
    if (durationMs > 0) {
      bannerTimerRef.current = window.setTimeout(() => {
        setBanner(null);
        bannerTimerRef.current = null;
      }, durationMs);
    }
  }, [clearBannerTimer]);

  const showBanner = useCallback((next: DictationBanner, durationMs = 5500) => {
    setBanner(next);
    scheduleBannerDismiss(durationMs);
  }, [scheduleBannerDismiss]);

  const pauseBannerDismiss = useCallback(() => {
    clearBannerTimer();
  }, [clearBannerTimer]);

  const resumeBannerDismiss = useCallback(() => {
    if (bannerDurationRef.current > 0) {
      scheduleBannerDismiss(Math.min(bannerDurationRef.current, 4500));
    }
  }, [scheduleBannerDismiss]);

  const refreshState = useCallback(async () => {
    if (typeof window.piApi?.speechState !== 'function') return null;
    try {
      const snapshot = await window.piApi.speechState({ workspacePath: workspaceRef.current });
      setSpeechState(snapshot);
      return snapshot;
    } catch {
      return null;
    }
  }, []);

  const saveSettings = useCallback(async (patch: Partial<SpeechSettings>) => {
    if (typeof window.piApi?.speechSaveSettings !== 'function') return null;
    const snapshot = await window.piApi.speechSaveSettings({
      patch,
      workspacePath: workspaceRef.current,
    });
    setSpeechState(snapshot);
    return snapshot;
  }, []);

  useEffect(() => {
    void refreshState();
  }, [workspace, refreshState]);

  const clearRuntimeTimers = useCallback(() => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    if (elapsedTimerRef.current !== null) {
      window.clearInterval(elapsedTimerRef.current);
      elapsedTimerRef.current = null;
    }
  }, []);

  const teardownCapture = useCallback(async () => {
    clearRuntimeTimers();
    const active = captureRef.current;
    captureRef.current = null;
    if (active) await active.stop();
    setLevels(EMPTY_LEVELS);
    setElapsedMs(0);
  }, [clearRuntimeTimers]);

  const resetToIdle = useCallback(() => {
    const mode = speechStateRef.current?.settings.triggerMode || 'auto';
    syncPhase(createDictationMachineState(mode));
    sessionIdRef.current = null;
    targetSnapshotRef.current = null;
    finishingRef.current = false;
  }, [syncPhase]);

  const commitSession = useCallback(async ({ skipAiCleanup = false }: { skipAiCleanup?: boolean } = {}) => {
    if (finishingRef.current) return;
    finishingRef.current = true;
    const sessionId = sessionIdRef.current;
    const snapshot = targetSnapshotRef.current || { kind: 'readonly' as const };

    await teardownCapture();
    // 确保所有在途 PCM 分片（含 stop flush 出的尾音）全部写入主进程后再结束转写
    await chunkQueueRef.current.catch(() => {});

    if (!sessionId) {
      resetToIdle();
      return;
    }

    // 总是先进入 transcribing；待主进程 ASR 完成真正开始 AI 整理时，通过 session-phase 事件再切到 cleaning
    syncPhase({
      ...machineRef.current,
      phase: 'transcribing',
    });

    try {
      const result = await window.piApi.speechSessionFinish({ sessionId, skipAiCleanup });
      if (result.empty || !result.text) {
        showBanner({
          tone: 'info',
          message: result.reason === 'filtered_hallucination'
            ? '未检测到清晰语音，已自动过滤静音噪声。'
            : '未检测到语音内容。',
        }, 3000);
        return;
      }

      const outcome = await deliverDictatedText(snapshot, result.text);
      lastDeliveryRef.current = { outcome, result };

      if (outcome.delivered) {
        const canUseRaw = Boolean(
          result.aiCleaned
          && result.postProcessedText
          && result.postProcessedText !== result.text
          && outcome.replaceWithRaw,
        );
        const canUndo = Boolean(outcome.undo);
        if (canUseRaw || canUndo) {
          showBanner({
            tone: 'success',
            message: result.aiCleaned ? '已插入（AI 已整理）' : '已插入语音听写',
            canUseRaw,
            canUndo,
            rawText: result.postProcessedText,
            finalText: result.text,
          }, 4200);
        }
      } else {
        showBanner({
          tone: outcome.fallbackCopied ? 'success' : 'info',
          message: outcome.fallbackCopied ? '已复制到剪贴板' : '语音转写结果',
          previewText: result.text,
          copied: outcome.fallbackCopied,
          canInsertToComposer: true,
          canCopy: true,
          finalText: result.text,
        }, 14_000);
      }
      void refreshState();
    } catch (error) {
      showBanner({
        tone: 'error',
        message: errorText(error) || '语音转写失败，请重试。',
        canOpenSettings: true,
      }, 6000);
    } finally {
      resetToIdle();
    }
  }, [refreshState, resetToIdle, showBanner, syncPhase, teardownCapture]);

  const cancelSession = useCallback(async ({ preserveIfLong = false }: { preserveIfLong?: boolean } = {}) => {
    const sessionId = sessionIdRef.current;
    if (preserveIfLong && sessionId) {
      // 超过 5 秒按 Esc：转为后台转写并放入剪贴板，防止手滑丢掉长段口述
      const fallbackSnapshot: DictationTargetSnapshot = { kind: 'readonly' };
      targetSnapshotRef.current = fallbackSnapshot;
      setTargetLabel(describeDictationTarget(fallbackSnapshot));
      await commitSession({ skipAiCleanup: true });
      return;
    }
    await teardownCapture();
    if (sessionId) {
      void window.piApi.speechSessionCancel({ sessionId }).catch(() => {});
    }
    resetToIdle();
  }, [commitSession, resetToIdle, teardownCapture]);

  const beginCapture = useCallback(async (holdThresholdMs: number) => {
    clearBannerTimer();
    setBanner(null);

    const latest = speechStateRef.current || await refreshState();
    if (!latest) {
      resetToIdle();
      return;
    }

    if (!latest.settings.enabled) {
      resetToIdle();
      showBanner({
        tone: 'info',
        message: '语音听写尚未开启，请先在「设置 → 语音」中启用。',
        canOpenSettings: true,
      }, 5000);
      return;
    }

    if (!latest.ready) {
      resetToIdle();
      showBanner({
        tone: 'info',
        message: latest.settings.engine === 'local'
          ? '请先在「设置 → 语音」下载并启用一个本地语音模型。'
          : '请先在「设置 → 语音」选择一个已配置密钥的云端模型来源。',
        canOpenSettings: true,
      }, 6000);
      return;
    }

    // 1. 检查并申请麦克风权限（macOS TCC）
    try {
      const perm = await window.piApi.speechPermissionRequest();
      if (!perm.granted) {
        resetToIdle();
        showBanner({
          tone: 'error',
          message: '需要麦克风权限才能使用语音听写。',
          canOpenMacPrivacy: perm.platform === 'darwin',
          canOpenSettings: true,
        }, 7000);
        return;
      }
    } catch {
      // 非 macOS 或跳过检查
    }

    // 2. 启动主进程听写会话
    let started;
    try {
      started = await window.piApi.speechSessionStart({
        workspacePath: workspaceRef.current,
        sampleRate: 16_000,
      });
    } catch (error) {
      resetToIdle();
      showBanner({
        tone: 'error',
        message: errorText(error) || '无法启动语音听写会话。',
        canOpenSettings: true,
      }, 6000);
      return;
    }

    // 如果在异步初始化期间用户已经取消或释放，则立即收尾
    if (machineRef.current.phase === 'idle') {
      void window.piApi.speechSessionCancel({ sessionId: started.sessionId }).catch(() => {});
      return;
    }

    sessionIdRef.current = started.sessionId;
    chunkQueueRef.current = Promise.resolve();
    lastVoiceAtRef.current = Date.now();

    // 3. 开启同源 Web Audio 采集
    try {
      const capture = await startMicrophoneCapture({
        deviceId: latest.settings.microphoneDeviceId,
        onLevel: (rms) => {
          if (rms >= SILENCE_RMS_THRESHOLD) {
            lastVoiceAtRef.current = Date.now();
          }
          const normalized = Math.min(1, Math.max(0.08, rms * 8.5));
          setLevels((prev) => [...prev.slice(1), normalized]);
        },
        onPcmChunk: (chunk) => {
          const activeId = sessionIdRef.current;
          if (!activeId) return;
          chunkQueueRef.current = chunkQueueRef.current
            .then(() => window.piApi.speechSessionChunk({ sessionId: activeId, chunk }))
            .then((res) => {
              if (res?.capped) {
                void commitSession();
              }
            })
            .catch(() => {});
        },
        onDeviceEnded: () => {
          showBanner({ tone: 'info', message: '麦克风已断开，正在转写已录制的语音…' }, 3500);
          void commitSession();
        },
      });
      // 若在等待 getUserMedia 期间用户已按 Esc 取消，立即释放麦克风硬件，绝不泄漏系统橙点
      if ((machineRef.current.phase as DictationPhase) === 'idle' || sessionIdRef.current !== started.sessionId) {
        await capture.stop();
        void window.piApi.speechSessionCancel({ sessionId: started.sessionId }).catch(() => {});
        return;
      }
      captureRef.current = capture;
    } catch (error) {
      void window.piApi.speechSessionCancel({ sessionId: started.sessionId }).catch(() => {});
      resetToIdle();
      showBanner({
        tone: 'error',
        message: `无法访问麦克风：${errorText(error)}`,
        canOpenMacPrivacy: latest.permission.platform === 'darwin',
      }, 6000);
      return;
    }

    // 若在等待 getUserMedia 期间用户已松键进入 transcribing，则立刻提交
    if (machineRef.current.phase === 'transcribing') {
      void commitSession();
      return;
    }

    if (holdThresholdMs > 0 && machineRef.current.phase === 'arming') {
      holdTimerRef.current = window.setTimeout(() => {
        holdTimerRef.current = null;
        syncPhase(onDictationHoldTimerElapsed(machineRef.current));
      }, holdThresholdMs);
    }

    const silenceTimeoutMs = started.silenceTimeoutSec > 0 ? started.silenceTimeoutSec * 1000 : 0;
    const maxDurationMs = started.maxDurationMs || 10 * 60 * 1000;
    elapsedTimerRef.current = window.setInterval(() => {
      const now = Date.now();
      const elapsed = Math.max(0, now - machineRef.current.startedAt);
      setElapsedMs(elapsed);

      if (elapsed >= maxDurationMs) {
        showBanner({ tone: 'info', message: '已达到单次 10 分钟上限，自动完成转写。' }, 4000);
        void commitSession();
        return;
      }

      if (
        silenceTimeoutMs > 0
        && machineRef.current.phase === 'listening_toggle'
        && now - lastVoiceAtRef.current >= silenceTimeoutMs
      ) {
        void commitSession();
      }
    }, 200);
  }, [clearBannerTimer, commitSession, refreshState, resetToIdle, showBanner, syncPhase]);

  const applyEffect = useCallback((effect: ReturnType<typeof onDictationTriggerDown>['effect']) => {
    if (effect.type === 'start_capture') {
      void beginCapture(effect.holdThresholdMs);
    } else if (effect.type === 'commit_capture') {
      void commitSession();
    } else if (effect.type === 'cancel_capture') {
      void cancelSession({ preserveIfLong: effect.preserveIfLong });
    }
  }, [beginCapture, cancelSession, commitSession]);

  // 全局键盘事件监听（三态状态机 + Esc / Enter / Blur 防护）
  useEffect(() => {
    const platform = resolvePlatform();

    const handleKeyDown = (event: KeyboardEvent) => {
      const currentPhase = machineRef.current.phase;

      // 正在录音时支持 Esc 取消、Enter 立即结束提交
      if (currentPhase === 'arming' || currentPhase === 'listening_hold' || currentPhase === 'listening_toggle') {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          const res = onDictationEscape(machineRef.current);
          syncPhase(res.state);
          applyEffect(res.effect);
          return;
        }
        if (event.key === 'Enter' && currentPhase === 'listening_toggle' && !event.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          syncPhase({ ...machineRef.current, phase: 'transcribing' });
          void commitSession();
          return;
        }
      }

      // 录制快捷键弹窗/按钮时不拦截
      const activeEl = document.activeElement as HTMLElement | null;
      if (activeEl?.dataset?.shortcutRecording === 'true') return;

      if (!matchesShortcut(event, comboRef.current, platform)) return;

      // 若用户根本没启用听写且当前处于 idle，不劫持其他界面可能的组合键；
      // 但若未开启也希望用户感知？仅在语音设置开启时拦截全局快捷键，避免误伤习惯。
      const latest = speechStateRef.current;
      if (currentPhase === 'idle' && latest && !latest.settings.enabled) return;

      event.preventDefault();
      event.stopPropagation();

      if (currentPhase === 'idle') {
        const captured = captureDictationTarget();
        targetSnapshotRef.current = captured;
        setTargetLabel(describeDictationTarget(captured));
        setActiveTargetElement(getDictationTargetElement(captured));
      }
      const mode = latest?.settings.triggerMode || 'auto';
      const res = onDictationTriggerDown(machineRef.current, {
        mode,
        combo: comboRef.current,
        isRepeat: event.repeat,
        isComposing: event.isComposing || event.keyCode === 229,
      });
      syncPhase(res.state);
      applyEffect(res.effect);
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      const current = machineRef.current;
      if (current.phase !== 'arming' && current.phase !== 'listening_hold') return;
      if (!isComboReleaseKey(current.activeCombo || comboRef.current, event, platform)) return;
      const res = onDictationTriggerUp(current);
      syncPhase(res.state);
      applyEffect(res.effect);
    };

    const handleBlur = () => {
      const res = onDictationWindowBlur(machineRef.current);
      if (res.effect.type !== 'none') {
        syncPhase(res.state);
        applyEffect(res.effect);
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('keyup', handleKeyUp, true);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('keyup', handleKeyUp, true);
      window.removeEventListener('blur', handleBlur);
    };
  }, [applyEffect, commitSession, syncPhase]);

  useEffect(() => () => {
    clearBannerTimer();
    void teardownCapture();
  }, [clearBannerTimer, teardownCapture]);

  const toggleFromButton = useCallback((options?: {
    preferElement?: HTMLElement | null;
    preferPrimaryComposer?: boolean;
  }) => {
    const currentPhase = machineRef.current.phase;
    if (currentPhase === 'idle') {
      const latest = speechStateRef.current;
      if (latest && (!latest.settings.enabled || !latest.ready)) {
        onOpenSpeechSettings();
        return;
      }
      const captured = captureDictationTarget(options);
      targetSnapshotRef.current = captured;
      setTargetLabel(describeDictationTarget(captured));
      setActiveTargetElement(getDictationTargetElement(captured));
      const res = onDictationTriggerDown(machineRef.current, {
        mode: 'toggle',
        combo: comboRef.current,
      });
      syncPhase(res.state);
      applyEffect(res.effect);
      return;
    }
    if (currentPhase === 'arming' || currentPhase === 'listening_hold' || currentPhase === 'listening_toggle') {
      syncPhase({ ...machineRef.current, phase: 'transcribing' });
      void commitSession();
    }
  }, [applyEffect, commitSession, onOpenSpeechSettings, syncPhase]);

  const skipAiCleanup = useCallback(() => {
    if (machineRef.current.phase !== 'cleaning') return;
    void window.piApi?.speechSkipCleanup?.().catch(() => {});
  }, []);

  useEffect(() => {
    const onCommandToggle = () => {
      toggleFromButton();
    };
    window.addEventListener('pi-speech:toggle-dictation', onCommandToggle);
    return () => window.removeEventListener('pi-speech:toggle-dictation', onCommandToggle);
  }, [toggleFromButton]);

  useEffect(() => {
    if (typeof window.piApi?.onSpeechEvent !== 'function') return;
    return window.piApi.onSpeechEvent((event) => {
      if (event?.type === 'session-phase' && event.phase === 'cleaning') {
        if (sessionIdRef.current === event.sessionId && machineRef.current.phase === 'transcribing') {
          syncPhase({ ...machineRef.current, phase: 'cleaning' });
        }
      }
    });
  }, [syncPhase]);

  const useRawText = useCallback(() => {
    const last = lastDeliveryRef.current;
    if (!last?.outcome.replaceWithRaw || !last.result.postProcessedText) return;
    if (last.outcome.replaceWithRaw(last.result.postProcessedText)) {
      showBanner({ tone: 'info', message: '已切换为未整理原文。' }, 2500);
    }
  }, [showBanner]);

  const undoLastInsertion = useCallback(() => {
    const last = lastDeliveryRef.current;
    if (!last?.outcome.undo) return;
    if (last.outcome.undo()) {
      showBanner({ tone: 'info', message: '已撤销本次听写插入。' }, 2500);
    }
  }, [showBanner]);

  const copyBannerText = useCallback(() => {
    const text = banner?.finalText || banner?.previewText || lastDeliveryRef.current?.result.text || '';
    if (!text) return;
    void navigator.clipboard.writeText(text).then(() => {
      setBanner((prev) => (prev ? { ...prev, tone: 'success', message: '已复制到剪贴板', copied: true } : prev));
    }).catch(() => {});
  }, [banner?.finalText, banner?.previewText]);

  const insertFallbackToComposer = useCallback(() => {
    const text = banner?.finalText || banner?.previewText || lastDeliveryRef.current?.result.text || '';
    if (!text) return;
    void (async () => {
      const customInsert = onInsertToConversationRef.current;
      const ok = customInsert
        ? await customInsert(text)
        : insertIntoPrimaryComposerFallback(text);
      if (ok) {
        setBanner(null);
        clearBannerTimer();
      } else {
        showBanner({ tone: 'error', message: '当前页面没有可用的对话输入框，文本已在剪贴板中。' }, 3000);
      }
    })();
  }, [banner?.finalText, banner?.previewText, clearBannerTimer, showBanner]);

  const openMacPrivacySettings = useCallback(() => {
    void window.piApi?.speechPermissionOpenSettings?.();
  }, []);

  const value = useMemo<DictationContextValue>(() => ({
    phase,
    isActive: phase !== 'idle',
    enabled: Boolean(speechState?.settings.enabled),
    ready: Boolean(speechState?.ready),
    shortcutLabel,
    targetLabel,
    activeTargetElement,
    hasInlineHost: inlineHostCount > 0,
    claimInlineHost,
    speechState,
    elapsedMs,
    levels,
    banner,
    refreshState,
    saveSettings,
    toggleFromButton,
    stopAndCommit: (opts) => { void commitSession(opts); },
    skipAiCleanup,
    cancelDictation: () => { void cancelSession({ preserveIfLong: false }); },
    dismissBanner: () => { clearBannerTimer(); setBanner(null); },
    pauseBannerDismiss,
    resumeBannerDismiss,
    copyBannerText,
    useRawText,
    undoLastInsertion,
    insertFallbackToComposer,
    openSpeechSettings: onOpenSpeechSettings,
    openMacPrivacySettings,
  }), [
    phase, speechState, shortcutLabel, targetLabel, activeTargetElement, inlineHostCount, claimInlineHost, elapsedMs, levels, banner,
    refreshState, saveSettings, toggleFromButton, commitSession, skipAiCleanup, cancelSession,
    clearBannerTimer, pauseBannerDismiss, resumeBannerDismiss, copyBannerText, useRawText,
    undoLastInsertion, insertFallbackToComposer, onOpenSpeechSettings, openMacPrivacySettings,
  ]);

  return (
    <DictationContext.Provider value={value}>
      {children}
      <DictationHud />
    </DictationContext.Provider>
  );
}

export function useDictation(): DictationContextValue | null {
  return useContext(DictationContext);
}

import { ArrowRight, Check, Copy, Mic, RotateCcw, Settings, Sparkles, Square, X } from 'lucide-react';
import { LoadingIndicator } from '../../shared/ui/LoadingState';
import { useDictation } from './DictationProvider';
import './styles/dictation-hud.css';

function formatElapsed(ms: number) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export function DictationHud() {
  const dictation = useDictation();
  if (!dictation) return null;

  const {
    phase,
    shortcutLabel,
    targetLabel,
    hasInlineHost,
    elapsedMs,
    levels,
    banner,
    stopAndCommit,
    skipAiCleanup,
    cancelDictation,
    dismissBanner,
    pauseBannerDismiss,
    resumeBannerDismiss,
    copyBannerText,
    useRawText,
    undoLastInsertion,
    insertFallbackToComposer,
    openSpeechSettings,
    openMacPrivacySettings,
  } = dictation;

  const isListening = phase === 'arming' || phase === 'listening_hold' || phase === 'listening_toggle';
  const isBusy = phase === 'transcribing' || phase === 'cleaning';
  const showFloatingPill = (isListening || isBusy) && !hasInlineHost;

  if (!showFloatingPill && !banner) return null;

  return (
    <div className="speech-hud-layer" role="status" aria-live="polite">
      {showFloatingPill && (
        <div className={`speech-hud-pill ${isListening ? 'is-listening' : 'is-processing'}`}>
          <span className="speech-hud-status-dot" aria-hidden="true">
            {isListening ? <Mic size={13} /> : <LoadingIndicator />}
          </span>

          {isListening ? (
            <>
              <div className="speech-hud-waveform" aria-hidden="true">
                {levels.map((level, index) => (
                  <span
                    key={index}
                    className="speech-hud-bar"
                    style={{ transform: `scaleY(${level.toFixed(2)})` }}
                  />
                ))}
              </div>
              <span className="speech-hud-timer">{formatElapsed(elapsedMs)}</span>
              <span className="speech-hud-target" title={`转写后将写入：${targetLabel}`}>
                <ArrowRight size={11} aria-hidden="true" />
                {targetLabel}
              </span>
              {phase === 'listening_hold' ? (
                <span className="speech-hud-hint">松开结束</span>
              ) : (
                <div className="speech-hud-actions">
                  <button
                    type="button"
                    className="speech-hud-btn is-primary"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => stopAndCommit()}
                    title={`结束录音（${shortcutLabel} 或 Enter）`}
                  >
                    <Square size={10} fill="currentColor" aria-hidden="true" />
                    完成
                  </button>
                  <button
                    type="button"
                    className="speech-hud-btn is-icon"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={cancelDictation}
                    title="取消听写（Esc）"
                    aria-label="取消听写"
                  >
                    <X size={13} aria-hidden="true" />
                  </button>
                </div>
              )}
            </>
          ) : (
            <>
              <span className="speech-hud-label">
                {phase === 'cleaning' ? (
                  <>
                    <Sparkles size={13} aria-hidden="true" />
                    AI 整理中…
                  </>
                ) : '正在转写…'}
              </span>
              <span className="speech-hud-target">
                <ArrowRight size={11} aria-hidden="true" />
                {targetLabel}
              </span>
              {phase === 'cleaning' && (
                <button
                  type="button"
                  className="speech-hud-btn"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={skipAiCleanup}
                >
                  直接用原文
                </button>
              )}
            </>
          )}
        </div>
      )}

      {!isListening && !isBusy && banner && banner.previewText && (
        <div
          className={`speech-hud-card is-${banner.tone}`}
          onMouseEnter={pauseBannerDismiss}
          onMouseLeave={resumeBannerDismiss}
        >
          <div className="speech-hud-card-head">
            <span className="speech-hud-banner-text">
              {banner.tone === 'success' && <Check size={13} aria-hidden="true" />}
              {banner.message}
            </span>
            <button
              type="button"
              className="speech-hud-btn is-icon"
              onClick={dismissBanner}
              aria-label="关闭结果卡片"
              title="关闭"
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>
          <div className="speech-hud-card-body">{banner.previewText}</div>
          <div className="speech-hud-card-foot">
            {banner.canInsertToComposer && (
              <button
                type="button"
                className="speech-hud-btn is-primary"
                onClick={insertFallbackToComposer}
              >
                填入对话
              </button>
            )}
            {banner.canCopy && (
              <button
                type="button"
                className="speech-hud-btn"
                onClick={copyBannerText}
              >
                {banner.copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                {banner.copied ? '已复制' : '复制'}
              </button>
            )}
          </div>
        </div>
      )}

      {!isListening && !isBusy && banner && !banner.previewText && (
        <div
          className={`speech-hud-banner is-${banner.tone}`}
          onMouseEnter={pauseBannerDismiss}
          onMouseLeave={resumeBannerDismiss}
        >
          <span className="speech-hud-banner-text">
            {banner.tone === 'success' && <Check size={13} aria-hidden="true" />}
            {banner.message}
          </span>
          <div className="speech-hud-actions">
            {banner.canUseRaw && (
              <button type="button" className="speech-hud-btn" onClick={useRawText}>
                改用原文
              </button>
            )}
            {banner.canUndo && (
              <button type="button" className="speech-hud-btn" onClick={undoLastInsertion}>
                <RotateCcw size={12} aria-hidden="true" />
                撤销
              </button>
            )}
            {banner.canInsertToComposer && (
              <button type="button" className="speech-hud-btn is-primary" onClick={insertFallbackToComposer}>
                填入对话
              </button>
            )}
            {banner.canOpenMacPrivacy && (
              <button type="button" className="speech-hud-btn is-primary" onClick={openMacPrivacySettings}>
                前往系统设置
              </button>
            )}
            {banner.canOpenSettings && (
              <button type="button" className="speech-hud-btn" onClick={openSpeechSettings}>
                <Settings size={12} aria-hidden="true" />
                语音设置
              </button>
            )}
            <button
              type="button"
              className="speech-hud-btn is-icon"
              onClick={dismissBanner}
              aria-label="关闭提示"
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

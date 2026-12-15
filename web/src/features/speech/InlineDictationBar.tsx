import { useEffect, useMemo } from 'react';
import { Check, Mic, Sparkles, X } from 'lucide-react';
import { LoadingIndicator } from '../../shared/ui/LoadingState';
import { useDictation } from './DictationProvider';
import './styles/inline-dictation.css';

function formatElapsed(ms: number) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

// Interpolate the 12-band audio levels into a balanced 28-bar symmetrical waveform
// so the inline voice stage feels responsive and organic across the composer width.
function expandWaveBars(levels: number[]): number[] {
  const src = levels.length > 0 ? levels : [0.08];
  const half = 14;
  const side: number[] = [];
  for (let i = 0; i < half; i++) {
    const pos = (i / (half - 1)) * (src.length - 1);
    const lo = Math.floor(pos);
    const hi = Math.min(src.length - 1, lo + 1);
    const t = pos - lo;
    const raw = src[lo] * (1 - t) + src[hi] * t;
    // Gentle center-weighted envelope so outer edges taper naturally.
    const centerWeight = 0.52 + 0.48 * Math.sin(((i + 0.5) / half) * (Math.PI / 2));
    side.push(Math.max(0.14, Math.min(1, raw * centerWeight)));
  }
  return [...side, ...side.slice().reverse()];
}

export function InlineDictationBar({
  hasExistingText = false,
}: {
  hasExistingText?: boolean;
}) {
  const dictation = useDictation();

  useEffect(() => {
    if (!dictation) return;
    return dictation.claimInlineHost();
  }, [dictation]);

  const bars = useMemo(() => expandWaveBars(dictation?.levels ?? []), [dictation?.levels]);

  if (!dictation) return null;

  const {
    phase,
    shortcutLabel,
    elapsedMs,
    stopAndCommit,
    skipAiCleanup,
    cancelDictation,
  } = dictation;

  const isListening = phase === 'arming' || phase === 'listening_hold' || phase === 'listening_toggle';
  const isCleaning = phase === 'cleaning';

  const statusTitle = phase === 'arming'
    ? '正在连接麦克风'
    : phase === 'listening_hold'
      ? '按住说话'
      : isListening
        ? '正在聆听'
        : isCleaning
          ? 'AI 正在整理表达'
          : '正在转写语音';

  const subHint = isListening
    ? (hasExistingText ? '将追加到当前内容' : (phase === 'listening_hold' ? '松开结束' : 'Enter 完成 · Esc 取消'))
    : '完成后自动填入输入框';

  return (
    <div
      className={`inline-dictation-bar ${isListening ? 'is-listening' : 'is-processing'}`}
      role="status"
      aria-live="polite"
    >
      <div className="inline-dictation-lead">
        <span className="inline-dictation-orb" aria-hidden="true">
          {isListening ? (
            <Mic size={15} />
          ) : isCleaning ? (
            <Sparkles size={14} />
          ) : (
            <LoadingIndicator />
          )}
        </span>
        <div className="inline-dictation-meta">
          <div className="inline-dictation-title-row">
            <strong className="inline-dictation-title">{statusTitle}</strong>
            {isListening && (
              <span className="inline-dictation-timer">{formatElapsed(elapsedMs)}</span>
            )}
          </div>
          <span className="inline-dictation-sub">{subHint}</span>
        </div>
      </div>

      <div className="inline-dictation-stage" aria-hidden="true">
        {isListening ? (
          <div className="inline-dictation-waveform">
            {bars.map((level, index) => (
              <span
                key={index}
                className="inline-dictation-bar-tick"
                style={{ transform: `scaleY(${level.toFixed(2)})` }}
              />
            ))}
          </div>
        ) : (
          <div className="inline-dictation-progress">
            <span className="inline-dictation-progress-sweep" />
          </div>
        )}
      </div>

      <div className="inline-dictation-actions">
        {isListening ? (
          phase === 'listening_hold' ? (
            <span className="inline-dictation-hold-pill">松开结束</span>
          ) : (
            <>
              <button
                type="button"
                className="inline-dictation-cancel"
                onMouseDown={(event) => event.preventDefault()}
                onClick={cancelDictation}
                title="取消录音（Esc）"
                aria-label="取消录音"
              >
                <X size={15} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="inline-dictation-commit"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => stopAndCommit()}
                title={`完成录音并转写（${shortcutLabel} 或 Enter）`}
              >
                <Check size={14} strokeWidth={2.4} aria-hidden="true" />
                <span>完成</span>
              </button>
            </>
          )
        ) : isCleaning ? (
          <button
            type="button"
            className="inline-dictation-ghost"
            onMouseDown={(event) => event.preventDefault()}
            onClick={skipAiCleanup}
          >
            直接用原文
          </button>
        ) : null}
      </div>
    </div>
  );
}

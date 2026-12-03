import { useEffect, useState } from 'react';
import {
  DEFAULT_PREFERENCES,
  LIVE_INDICATOR_STYLES,
  type LiveIndicatorStyle,
} from '../../../shared/lib/preferences';
import '../styles/live-indicator.css';

const VALID_STYLES = new Set<string>(LIVE_INDICATOR_STYLES.map((item) => item.id));

function readDocumentLiveIndicatorStyle(): LiveIndicatorStyle {
  if (typeof document === 'undefined') return DEFAULT_PREFERENCES.liveIndicatorStyle;
  const raw = document.documentElement.dataset.liveIndicatorStyle;
  return raw && VALID_STYLES.has(raw)
    ? raw as LiveIndicatorStyle
    : DEFAULT_PREFERENCES.liveIndicatorStyle;
}

export function useLiveIndicatorStyle(override?: LiveIndicatorStyle): LiveIndicatorStyle {
  const [active, setActive] = useState<LiveIndicatorStyle>(() => override ?? readDocumentLiveIndicatorStyle());

  useEffect(() => {
    if (override) {
      setActive(override);
      return;
    }
    setActive(readDocumentLiveIndicatorStyle());
    if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return;
    const observer = new MutationObserver(() => {
      setActive(readDocumentLiveIndicatorStyle());
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-live-indicator-style'],
    });
    return () => observer.disconnect();
  }, [override]);

  return override ?? active;
}

/** 3×3 像素点阵的对角波浪层级（0..4）。 */
const MATRIX_WAVES = [0, 1, 2, 1, 2, 3, 2, 3, 4] as const;

export function LiveIndicatorGlyph({ style }: { style?: LiveIndicatorStyle }) {
  const resolved = useLiveIndicatorStyle(style);

  if (resolved === 'spark') {
    return (
      <span className="live-glyph live-glyph--spark" aria-hidden="true">
        <svg viewBox="0 0 16 16" fill="none">
          <path
            className="live-glyph-star"
            d="M7.2 1.2C7.55 4.85 9.15 6.45 12.8 6.8C9.15 7.15 7.55 8.75 7.2 12.4C6.85 8.75 5.25 7.15 1.6 6.8C5.25 6.45 6.85 4.85 7.2 1.2Z"
            fill="currentColor"
          />
          <circle className="live-glyph-satellite" cx="13.1" cy="12.7" r="1.35" fill="currentColor" />
        </svg>
      </span>
    );
  }

  if (resolved === 'orbit') {
    return (
      <span className="live-glyph live-glyph--orbit" aria-hidden="true">
        <svg viewBox="0 0 18 18" fill="none">
          <ellipse
            className="live-glyph-orbit-track"
            cx="9"
            cy="9"
            rx="6.2"
            ry="2.9"
            transform="rotate(-28 9 9)"
            stroke="currentColor"
            strokeWidth="1.1"
          />
        </svg>
        <i className="live-glyph-orbit-dot is-primary" />
        <i className="live-glyph-orbit-dot is-secondary" />
      </span>
    );
  }

  if (resolved === 'bars') {
    return (
      <span className="live-glyph live-glyph--bars" aria-hidden="true">
        <i />
        <i />
        <i />
        <i />
      </span>
    );
  }

  if (resolved === 'beam') {
    return (
      <span className="live-glyph live-glyph--beam" aria-hidden="true">
        <i />
      </span>
    );
  }

  if (resolved === 'ring') {
    return <span className="live-glyph live-glyph--ring" aria-hidden="true" />;
  }

  return (
    <span className="live-glyph live-glyph--matrix" aria-hidden="true">
      {MATRIX_WAVES.map((wave, index) => (
        <i key={index} data-wave={wave} />
      ))}
    </span>
  );
}

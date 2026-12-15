import { useCanvasStyle } from './useCanvasStyle';

export type BoardThumbnailNode = {
  kind: 'intent' | 'plan' | 'adopted' | 'rejected' | 'gate' | 'worker';
  label?: string;
  done?: boolean;
};

export type BoardThumbnailData = {
  state: 'pending' | 'running' | 'needs_you' | 'ready' | 'settled';
  hasWinner?: boolean;
  childCount?: number;
  completedChildren?: number;
  nodes?: BoardThumbnailNode[];
};

/**
 * Lightweight pure-SVG board thumbnail (~2KB DOM footprint) for Folder previews
 * and Project Gallery cards.
 */
export function BoardThumbnailSvg({
  data,
  className = '',
}: {
  data: BoardThumbnailData;
  className?: string;
}) {
  const canvasStyle = useCanvasStyle();
  const isSketch = canvasStyle === 'sketch';
  const showFork = (data.childCount ?? 0) > 1;
  const isGate = data.state === 'needs_you';
  const isReady = data.state === 'ready' || data.state === 'settled';
  const isRunning = data.state === 'running';

  return (
    <svg
      className={`board-thumb-svg${isSketch ? ' is-sketch' : ' is-minimal'} ${className}`.trim()}
      viewBox="0 0 240 132"
      fill="none"
      aria-hidden="true"
    >
      {/* Top intent node */}
      <path
        d={isSketch
          ? 'M54 13.5 C100 12.6, 146 14.2, 186 13.1 L186.5 34.4 C142 35.1, 96 33.8, 53.6 34.6 Z'
          : 'M54 13 H186 A5 5 0 0 1 191 18 V30 A5 5 0 0 1 186 35 H54 A5 5 0 0 1 49 30 V18 A5 5 0 0 1 54 13 Z'}
        fill="var(--sketch-card-bg)"
        stroke="var(--sketch-ink)"
        strokeWidth={isSketch ? 1.2 : 1}
      />
      <line x1="68" y1="22" x2="146" y2="22" stroke="var(--sketch-ink)" strokeWidth="2" strokeLinecap="round" opacity="0.55" />
      <line x1="68" y1="28" x2="118" y2="28" stroke="var(--sketch-ink-muted)" strokeWidth="1.6" strokeLinecap="round" opacity="0.5" />

      {/* Spine down */}
      <path
        d={isSketch ? 'M120 35 C119.4 42, 120.6 47, 120 53' : 'M120 35 L120 53'}
        stroke="var(--sketch-ink)"
        strokeWidth="1.15"
        strokeLinecap="round"
      />

      {showFork ? (
        <>
          {/* Fork connectors */}
          <path
            d="M120 48 C96 50, 74 52, 64 60"
            stroke="var(--sketch-ink-muted)"
            strokeWidth="1.1"
            strokeDasharray="3.5 3"
            strokeLinecap="round"
          />
          <path
            d="M120 48 C144 50, 166 52, 176 60"
            stroke="var(--sketch-ink)"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
          {/* Left rejected / sibling branch */}
          <path
            d={isSketch
              ? 'M22 61.5 C52 60.8, 82 62.1, 108 61.2 L108.4 91.6 C80 92.3, 50 91.1, 21.6 91.8 Z'
              : 'M26 61 H104 A5 5 0 0 1 109 66 V87 A5 5 0 0 1 104 92 H26 A5 5 0 0 1 21 87 V66 A5 5 0 0 1 26 61 Z'}
            fill="var(--sketch-card-bg)"
            stroke="var(--sketch-ink-muted)"
            strokeWidth="1.1"
            strokeDasharray={data.hasWinner ? "4 3" : undefined}
          />
          <line x1="34" y1="73" x2="88" y2="73" stroke="var(--sketch-ink-muted)" strokeWidth="1.8" strokeLinecap="round" opacity="0.5" />
          {data.hasWinner && <line x1="28" y1="84" x2="100" y2="68" stroke="var(--sketch-ink-muted)" strokeWidth="1.1" strokeLinecap="round" opacity="0.7" />}

          {/* Right adopted / active branch */}
          <path
            d={isSketch
              ? 'M128 61.3 C158 60.6, 188 62.0, 218 61.2 L218.5 91.7 C188 92.2, 158 91.1, 127.6 91.8 Z'
              : 'M132 61 H214 A5 5 0 0 1 219 66 V87 A5 5 0 0 1 214 92 H132 A5 5 0 0 1 127 87 V66 A5 5 0 0 1 132 61 Z'}
            fill={isReady ? 'var(--sketch-adopt-bg)' : 'var(--sketch-card-bg)'}
            stroke={isReady ? 'var(--sketch-adopt-border)' : isRunning ? 'var(--accent)' : 'var(--sketch-ink)'}
            strokeWidth="1.3"
          />
          <line x1="140" y1="73" x2="196" y2="73" stroke="var(--sketch-ink)" strokeWidth="2" strokeLinecap="round" opacity="0.65" />
          <line x1="140" y1="82" x2="178" y2="82" stroke={isReady ? 'var(--sketch-adopt-border)' : 'var(--accent)'} strokeWidth="2" strokeLinecap="round" opacity="0.8" />
        </>
      ) : (
        <>
          {/* Single main plan/execution card */}
          <path
            d={isSketch
              ? 'M42 54.4 C94 53.5, 148 55.1, 198 54.1 L198.5 91.6 C146 92.4, 92 91.0, 41.6 91.8 Z'
              : 'M46 54 H194 A5 5 0 0 1 199 59 V87 A5 5 0 0 1 194 92 H46 A5 5 0 0 1 41 87 V59 A5 5 0 0 1 46 54 Z'}
            fill={isReady ? 'var(--sketch-adopt-bg)' : 'var(--sketch-card-bg)'}
            stroke={isReady ? 'var(--sketch-adopt-border)' : isRunning ? 'var(--accent)' : 'var(--sketch-ink)'}
            strokeWidth="1.25"
          />
          <circle cx="56" cy="67" r="3" fill={isReady ? 'var(--success)' : 'var(--accent)'} />
          <line x1="65" y1="67" x2="162" y2="67" stroke="var(--sketch-ink)" strokeWidth="2" strokeLinecap="round" opacity="0.6" />
          <circle cx="56" cy="79" r="3" fill={isReady ? 'var(--success)' : 'var(--sketch-ink-muted)'} />
          <line x1="65" y1="79" x2="142" y2="79" stroke="var(--sketch-ink-muted)" strokeWidth="1.8" strokeLinecap="round" opacity="0.55" />
        </>
      )}

      {/* Bottom gate / completion anchor */}
      <path
        d={isSketch ? 'M120 92 C119.5 97, 120.5 101, 120 105' : 'M120 92 L120 105'}
        stroke={isGate ? 'var(--sketch-gate-border)' : 'var(--sketch-ink-muted)'}
        strokeWidth="1.15"
        strokeLinecap="round"
      />
      <path
        d={isSketch
          ? 'M68 106.4 C104 105.7, 138 107.0, 172 106.2 L172.4 123.5 C138 124.1, 102 123.0, 67.6 123.7 Z'
          : 'M72 106 H168 A4 4 0 0 1 172 110 V120 A4 4 0 0 1 168 124 H72 A4 4 0 0 1 68 120 V110 A4 4 0 0 1 72 106 Z'}
        fill={isGate ? 'var(--sketch-gate-bg)' : isReady ? 'var(--sketch-adopt-bg)' : 'var(--surface-subtle)'}
        stroke={isGate ? 'var(--sketch-gate-border)' : isReady ? 'var(--sketch-adopt-border)' : 'var(--border-strong)'}
        strokeWidth="1.2"
      />
      <line
        x1="86"
        y1="115"
        x2="154"
        y2="115"
        stroke={isGate ? 'var(--warning)' : isReady ? 'var(--success)' : 'var(--sketch-ink-muted)'}
        strokeWidth="2"
        strokeLinecap="round"
        opacity="0.8"
      />
    </svg>
  );
}

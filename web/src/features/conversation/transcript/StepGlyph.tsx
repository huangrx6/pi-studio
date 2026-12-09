import type { StepIconKind } from './narrative-stream-model.ts';

export type StepGlyphKind = StepIconKind | 'summary';

/**
 * Crisp 16x16 filled/layered step glyphs calibrated to sit alongside
 * `material-icon-theme` file icons with matching visual weight and luminance.
 * All foreground and cutout hues come from CSS semantic tokens in palette.css.
 */
export function StepGlyph({ kind }: { kind: StepGlyphKind }) {
  switch (kind) {
    case 'command':
      // Material-inspired solid terminal window with crisp `>_` cutout.
      return (
        <svg className="step-glyph" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect className="step-glyph-body" x="1.25" y="2" width="13.5" height="12" rx="2.4" fill="currentColor" />
          <path
            d="M4.25 6.1 6.65 8.2 4.25 10.3"
            stroke="var(--step-icon-cutout)"
            strokeWidth="1.65"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M8.1 10.3h3.65"
            stroke="var(--step-icon-cutout)"
            strokeWidth="1.65"
            strokeLinecap="round"
          />
        </svg>
      );

    case 'thinking':
      // Luminous filled four-point star with bright satellite glint.
      return (
        <svg className="step-glyph" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            className="step-glyph-body"
            d="M6.8 1.5c.35 3.1 1.7 4.45 4.8 4.8-3.1.35-4.45 1.7-4.8 4.8-.35-3.1-1.7-4.45-4.8-4.8 3.1-.35 4.45-1.7 4.8-4.8Z"
            fill="currentColor"
          />
          <path
            className="step-glyph-body"
            d="M12.3 9.2c.2 1.55.85 2.2 2.4 2.4-1.55.2-2.2.85-2.4 2.4-.2-1.55-.85-2.2-2.4-2.4 1.55-.2 2.2-.85 2.4-2.4Z"
            fill="currentColor"
            opacity="0.78"
          />
        </svg>
      );

    case 'search':
      // Solid lens + handle with crisp bright lens cutout.
      return (
        <svg className="step-glyph" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle className="step-glyph-body" cx="7.1" cy="7.1" r="5.35" fill="currentColor" />
          <circle cx="7.1" cy="7.1" r="2.7" fill="var(--step-icon-cutout)" />
          <path
            d="M11.15 11.15 14.3 14.3"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
          />
        </svg>
      );

    case 'edit':
      // Solid diagonal stylus with subtle nib break.
      return (
        <svg className="step-glyph" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            className="step-glyph-body"
            d="M11.45 1.95a1.55 1.55 0 0 1 2.2 0l.4.4a1.55 1.55 0 0 1 0 2.2L6.3 12.3l-3.7.95.95-3.7 7.9-7.6Z"
            fill="currentColor"
          />
          <path
            d="m9.65 3.75 2.6 2.6"
            stroke="var(--step-icon-cutout)"
            strokeWidth="1.25"
            strokeLinecap="round"
          />
        </svg>
      );

    case 'read':
      // Solid folded-corner document with crisp text lines cutout.
      return (
        <svg className="step-glyph" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            className="step-glyph-body"
            d="M3.2 1.6h6.15L13 5.25v9.15a1.1 1.1 0 0 1-1.1 1.1H4.3a1.1 1.1 0 0 1-1.1-1.1V1.6Z"
            fill="currentColor"
          />
          <path d="M9.2 1.6v3.7h3.8" fill="var(--step-icon-cutout)" opacity="0.38" />
          <path
            d="M5.3 8.3h5.4M5.3 11.1h3.8"
            stroke="var(--step-icon-cutout)"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
        </svg>
      );

    case 'web':
      // Solid globe with clean equatorial and meridian cutouts.
      return (
        <svg className="step-glyph" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle className="step-glyph-body" cx="8" cy="8" r="6.4" fill="currentColor" />
          <ellipse
            cx="8"
            cy="8"
            rx="2.65"
            ry="6.1"
            stroke="var(--step-icon-cutout)"
            strokeWidth="1.2"
          />
          <path
            d="M2 8h12"
            stroke="var(--step-icon-cutout)"
            strokeWidth="1.2"
          />
        </svg>
      );

    case 'verify':
      // Solid visual snapshot tile with crisp landscape/sun cutout.
      return (
        <svg className="step-glyph" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect className="step-glyph-body" x="1.4" y="2.2" width="13.2" height="11.6" rx="2.3" fill="currentColor" />
          <circle cx="5.4" cy="6" r="1.35" fill="var(--step-icon-cutout)" />
          <path
            d="M3.1 12.1 6.7 8.4l2.25 2.15 1.85-1.9 2.1 3.45H3.1Z"
            fill="var(--step-icon-cutout)"
          />
        </svg>
      );

    case 'agent':
      // Solid rounded bot head with antenna and luminous cutout eyes.
      return (
        <svg className="step-glyph" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M8 1.5v2.3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          <circle className="step-glyph-body" cx="8" cy="1.8" r="1.05" fill="currentColor" />
          <rect className="step-glyph-body" x="2" y="4.2" width="12" height="9.4" rx="2.8" fill="currentColor" />
          <circle cx="5.75" cy="8.7" r="1.2" fill="var(--step-icon-cutout)" />
          <circle cx="10.25" cy="8.7" r="1.2" fill="var(--step-icon-cutout)" />
          <path
            d="M6.2 11.45h3.6"
            stroke="var(--step-icon-cutout)"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
        </svg>
      );

    case 'summary':
      // Clean architectural layered stack glyph for collapsed execution groups.
      return (
        <svg className="step-glyph" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path className="step-glyph-body" d="M8 1.7 14.3 5 8 8.3 1.7 5 8 1.7Z" fill="currentColor" />
          <path
            d="M2.4 8.2 8 11.15l5.6-2.95"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity="0.9"
          />
          <path
            d="M2.4 11.2 8 14.15l5.6-2.95"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity="0.68"
          />
        </svg>
      );

    case 'other':
    default:
      // Solid precision gear / tool emblem with crisp core cutout.
      return (
        <svg className="step-glyph" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            className="step-glyph-body"
            d="M6.7 1.6h2.6l.42 1.7c.42.14.81.32 1.18.54l1.56-.88 1.84 1.84-.88 1.56c.22.37.4.76.54 1.18l1.7.42v2.6l-1.7.42c-.14.42-.32.81-.54 1.18l.88 1.56-1.84 1.84-1.56-.88c-.37.22-.76.4-1.18.54l-.42 1.7H6.7l-.42-1.7a5.4 5.4 0 0 1-1.18-.54l-1.56.88-1.84-1.84.88-1.56a5.4 5.4 0 0 1-.54-1.18l-1.7-.42v-2.6l1.7-.42c.14-.42.32-.81.54-1.18l-.88-1.56L3.54 3l1.56.88c.37-.22.76-.4 1.18-.54l.42-1.7Z"
            fill="currentColor"
          />
          <circle cx="8" cy="8.25" r="2.25" fill="var(--step-icon-cutout)" />
        </svg>
      );
  }
}

import { useId } from 'react';

export type PatternName = 'dots' | 'grid' | 'diagonal' | 'topo' | 'circuit' | 'waves' | 'cross' | 'paper';

/**
 * Lightweight, 100% offline monochrome SVG background patterns inspired by
 * Hero Patterns & Pattern Monster. Colored exclusively via CSS theme tokens.
 */
export function KitPattern({ name, className }: { name?: string; className?: string }) {
  const rawId = useId().replace(/[^a-zA-Z0-9]/g, '');
  if (!name) return null;
  const id = `kit-pat-${name}-${rawId}`;

  return (
    <svg className={className ? `kit-pattern ${className}` : 'kit-pattern'} aria-hidden="true">
      <defs>
        {name === 'dots' && (
          <pattern id={id} width="16" height="16" patternUnits="userSpaceOnUse">
            <circle cx="3" cy="3" r="1.2" fill="currentColor" />
          </pattern>
        )}
        {name === 'grid' && (
          <pattern id={id} width="20" height="20" patternUnits="userSpaceOnUse">
            <path d="M20 0H0V20" fill="none" stroke="currentColor" strokeWidth="0.8" />
          </pattern>
        )}
        {name === 'diagonal' && (
          <pattern id={id} width="14" height="14" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="14" stroke="currentColor" strokeWidth="1.2" />
          </pattern>
        )}
        {name === 'topo' && (
          <pattern id={id} width="48" height="48" patternUnits="userSpaceOnUse">
            <path d="M0 16 Q12 6 24 16 T48 16 M0 34 Q12 24 24 34 T48 34" fill="none" stroke="currentColor" strokeWidth="0.9" />
            <circle cx="24" cy="24" r="7" fill="none" stroke="currentColor" strokeWidth="0.8" />
          </pattern>
        )}
        {name === 'circuit' && (
          <pattern id={id} width="36" height="36" patternUnits="userSpaceOnUse">
            <path d="M0 18H12L18 12H36 M18 36V24L24 18" fill="none" stroke="currentColor" strokeWidth="0.9" />
            <circle cx="12" cy="18" r="2" fill="none" stroke="currentColor" strokeWidth="0.9" />
            <circle cx="24" cy="18" r="2" fill="currentColor" />
          </pattern>
        )}
        {name === 'waves' && (
          <pattern id={id} width="32" height="18" patternUnits="userSpaceOnUse">
            <path d="M0 9 Q8 2 16 9 T32 9" fill="none" stroke="currentColor" strokeWidth="1" />
          </pattern>
        )}
        {name === 'cross' && (
          <pattern id={id} width="22" height="22" patternUnits="userSpaceOnUse">
            <path d="M11 7V15 M7 11H15" fill="none" stroke="currentColor" strokeWidth="1" strokeLinecap="round" />
          </pattern>
        )}
        {name === 'paper' && (
          <pattern id={id} width="24" height="24" patternUnits="userSpaceOnUse">
            <line x1="0" y1="23.5" x2="24" y2="23.5" stroke="currentColor" strokeWidth="0.8" />
          </pattern>
        )}
      </defs>
      <rect width="100%" height="100%" fill={`url(#${id})`} />
    </svg>
  );
}
